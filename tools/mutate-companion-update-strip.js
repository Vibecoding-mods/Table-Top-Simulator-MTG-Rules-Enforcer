// Break-it for the update strip, the hourly and on-open checks, the tray's gold dot and the bridge's update note
// (docs/companion-app-spec.md §11.4; companion/src Update.cs, Controller.cs, WebUi.cs, StatusForm.cs, WebPage.cs;
// companion-node logic.js, web.js, controller.js). Each mutation changes one rule and needs the check it names to fail:
//  - companion/src/*.cs: the companion folder is copied to a temp folder, the copy is changed and built (build.cmd with
//    COMPANION_OUT), and that exe's --selftest runs. The real sources are never written.
//  - companion/src/WebPage.cs: the changed copy goes to tests/test_companion_page.js as its file argument.
//  - companion-node/*.js: changed in place for one run of companion-node/selftest.js, then the original bytes are written
//    back and checked by sha256 (never put back by an inverse replace).
// A mutation whose check doesn't fail is printed as SURVIVED. Windows only (build.cmd).
//   node tools/mutate-companion-update-strip.js [label pattern]
require("./restore-on-interrupt"); // (the in-place source file is put back on exit or Ctrl+C)
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const sha = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
const U = "companion/src/Update.cs", C = "companion/src/Controller.cs", W = "companion/src/WebUi.cs", S = "companion/src/StatusForm.cs", P = "companion/src/WebPage.cs";
const NL = "companion-node/logic.js", NW = "companion-node/web.js", NC = "companion-node/controller.js";
// [label, file, from, to, the check that must fail]: `from` must occur exactly once
const MUTATIONS = [
  // the tray's dot and tooltip
  ["the dot left off a failed install of an offered release", U, "u.Status == \"ready\" || u.Status == \"failed\" ? u.Available : null", "u.Status == \"ready\" ? u.Available : null", "tray dot: available, ready, and a failed install of an offered release"],
  ["the dot shown in observe", U, "if (!friend || observe || u == null || string.IsNullOrEmpty(u.Available)) return null;", "if (!friend || u == null || string.IsNullOrEmpty(u.Available)) return null;", "tray dot: none when up to date"],
  ["the tooltip's update on the same line", U, "+ \"\\n\" + upd;", "+ \" \" + upd;", "tray tip:"],
  ["the tooltip one character over", U, "int room = 63 - upd.Length - 1;", "int room = 64 - upd.Length - 1;", "tray tip:"],
  ["one icon for the light with and without the dot", S, "int key = (int)l * 2 + (updateDot ? 1 : 0);", "int key = (int)l;", "tray icon: the gold dot is a different icon from the plain one"],
  // the offer popup
  ["the popup during a game", U, "tag != alreadyOffered && !gameLocked; }", "tag != alreadyOffered; }", "auto offer:"],
  ["the popup every hour for the same release", U, "return tag != null && tag != alreadyOffered && ", "return tag != null && ", "auto offer:"],
  // when a check is due
  ["an hour to the second not due", U, "return since >= every || since < TimeSpan.Zero;", "return since > every || since < TimeSpan.Zero;", "check due: exactly an hour ago yes"],
  ["the check on opening after 5 minutes", U, "OpenCheckEvery = TimeSpan.FromMinutes(10);", "OpenCheckEvery = TimeSpan.FromMinutes(5);", "check on open: 9 min ago no"],
  ["the background check in home mode", C, "return upd != null && pendingM == null && !UpdateBusy", "return pendingM == null && !UpdateBusy", "background check: never in home mode or observe"],
  ["the check on opening ignores the time", C, "if (!Updates.OpenCheckDue(Update.LastCheck, DateTime.UtcNow)) return \"Checked less than 10 minutes ago.\";", "", "check on open: a check 5 minutes ago: not again"],
  ["the check on opening while an update runs", C, "if (UpdateBusy || pendingM != null || PendingRevert) return \"An update is already being checked", "if (pendingM != null || PendingRevert) return \"An update is already being checked", "check on open: never while an update is under way"],
  ["the popup's game lock not passed", C, "Updates.AutoOffer(r.Available ? r.Manifest.Version : null, autoOffered, IsLocked)", "Updates.AutoOffer(r.Available ? r.Manifest.Version : null, autoOffered, false)", "check: an automatic check's popup"],
  ["a check that threw not stamped", C, "s.Status = \"failed\"; s.LastCheck = DateTime.UtcNow.ToString(\"o\");", "s.Status = \"failed\";", "check: a check that threw"],
  ["two update jobs at once", C, "bool TakeBusy() { lock (busyGate) { if (updateBusy) return false; updateBusy = true; return true; } }", "bool TakeBusy() { lock (busyGate) { updateBusy = true; return true; } }", "busy: one update job at a time"],
  ["a stopped bridge not told again", C, "internal void BridgeStopped() { lock (updGate) bridgeAnswered = false; }", "internal void BridgeStopped() { }", "bridge: stopped by the companion, then up: told again"],
  ["the page's open check taken as Check now", W, "var res = opened && id == \"update-check\" ? OpenCheck() : Route(id, confirmLocked);", "var res = Route(id, confirmLocked);", "page: update-check opened: the 10 minutes apply"],
  ["the page's open check ignores the time (node)", NW, "if (opened && !L.openCheckDue(c.update && c.update.lastCheck, Date.now())) return no(\"Checked less than 10 minutes ago.\");", "", "page: update-check opened: the 10 minutes apply"],
  // the bridge's note
  ["six what's-new items", U, "if (news.Count >= BridgeNewsMax) break;", "if (news.Count > BridgeNewsMax) break;", "bridge note: available, current, at most 5"],
  ["an item cut to 121 characters", U, "t.Substring(0, BridgeNewsChars - 1) + \"…\"", "t.Substring(0, BridgeNewsChars) + \"…\"", "bridge note: an item is cut to 120 characters"],
  ["blank items kept", U, "if (t.Length == 0) continue;", "", "bridge note: available, current, at most 5"],
  ["what's new sent with nothing offered", U, "if (available != null && whatsNew != null)", "if (whatsNew != null)", "bridge note: nothing offered"],
  ["current keeps its 'Version ' word", U, "if (current != null && current.StartsWith(\"Version \")) current = current.Substring(8);", "", "bridge note: available, current, at most 5"],
  ["a refusal (200, ok false) taken", U, "if (J.Has(b, \"ok\") && !J.Bool(b, \"ok\")) return", "if (false) return", "bridge answer:"],
  ["home mode tells the bridge", C, "if (updState.Available != bridgeTag && L.Friend && !Observe)", "if (updState.Available != bridgeTag && !Observe)", "bridge: observe and home mode never tell the bridge"],
  ["the bridge told at every answer", C, "bool cameUp = ok && !bridgeAnswered;", "bool cameUp = ok;", "bridge: a bridge that comes up is told again, once"],
  ["a superseded note still sent", C, "if (seq != newest) return;", "", "bridge: one post at a time"],
  ["posts not one at a time", C, "                lock (postGate)\n", "                lock (new object())\n", "bridge: one post at a time"],
  // the page's strip fields
  ["the next check at the last one", W, "(object)((long)lastMs + (long)Updates.CheckEvery.TotalMilliseconds)", "lastMs", "strip: up to date: its title, the last check and the next"],
  ["the friend strip without openEveryMin", W, "{ \"openEveryMin\", (int)Updates.OpenCheckEvery.TotalMinutes }, // (the page's own check as it opens)", "", "strip: the muted strip has exactly the friend strip's fields"],
  ["epoch ms 0 for garbage", U, "DateTimeStyles.RoundtripKind, out t)) return null;", "DateTimeStyles.RoundtripKind, out t)) return 0L;", "epoch ms:"],
  // the page
  ["the page ignores a clock set back", P, "return typeof last !== 'number' || now - last >= every || now < last;", "return typeof last !== 'number' || now - last >= every;", "open check: 9 min no"],
  ["the page's 10 minutes not due at 10", P, "return typeof last !== 'number' || now - last >= every || now < last;", "return typeof last !== 'number' || now - last > every || now < last;", "open check: the server's openEveryMin"],
  ["the page ignores openEveryMin", P, "typeof u.openEveryMin === 'number' && u.openEveryMin > 0 ? u.openEveryMin : OPEN_CHECK_MIN", "OPEN_CHECK_MIN", "open check: the server's openEveryMin"],
  ["the page checks at every poll", P, "if (data && !st.opened) { st.opened = true;", "if (data) {", "shell: later polls never check again"],
  ["a failed install of an offer red, not gold", P, "if (u.status === 'failed') return u.available ? 'avail' : 'bad';", "if (u.status === 'failed') return 'bad';", "strip: the other states' looks"],
  ["Check now beside Update now", P, "return !(status === 'available' && hasNow && m.id === 'update-check');", "return true;", "vm: an offered update"],
  ["What's new can't be hidden", P, "var open = news.length > 0 && newsHidden !== str(u.available);", "var open = news.length > 0;", "strip: the list hidden for this release"],
  // Linux and macOS
  ["observe tells the bridge (node)", NC, "if (tag === this.bridgeTag || !this.L.friend || this.observe) return;", "if (tag === this.bridgeTag || !this.L.friend) return;", "bridge: observe never tells the bridge"],
  ["posts not one at a time (node)", NC, "if (this.notePosting) { this.notePending = body; return; }", "", "bridge: one post at a time"],
  ["a refusal taken (node)", NL, "\"ok\" in b && b.ok !== true", "false", "bridge: a refusal (200 with ok false)"],
  ["an hour to the ms not due (node)", NL, "return since >= every || since < 0;", "return since > every || since < 0;", "check due: exactly an hour ago yes"],
  ["the muted strip without openEveryMin (node)", NW, "everyMin: L.Updates.CheckEveryMs / 60000, openEveryMin: L.Updates.OpenCheckEveryMs / 60000,\n      actions: []", "everyMin: L.Updates.CheckEveryMs / 60000,\n      actions: []", "strip: the muted strip has exactly the friend strip's fields"],
];

const failsOf = (r, name) => {
  const failed = [];
  for (const line of String(r.stdout).split("\n")) if (/^FAIL /.test(line)) failed.push(line.slice(5));
  if (r.status !== 0 && !failed.length) failed.push(`${name} exit ${r.status} ${String(r.stderr).slice(0, 300)}`);
  return failed;
};
const run = (cmd, args) => spawnSync(cmd, args, { cwd: ROOT, encoding: "utf8", timeout: 600000, maxBuffer: 1 << 26 });
const selftest = (exe) => failsOf(run(exe, ["--selftest"]), "--selftest");
const pageTest = (file) => failsOf(run(process.execPath, [path.join(ROOT, "tests", "test_companion_page.js"), file]), "test_companion_page");
const nodeSelftest = () => failsOf(run(process.execPath, [path.join(ROOT, "companion-node", "selftest.js")]), "companion-node/selftest");
function build(dir) {
  const out = path.join(dir, "out");
  fs.mkdirSync(out, { recursive: true });
  const r = spawnSync("cmd", ["/c", path.join(dir, "build.cmd")], { encoding: "utf8", timeout: 300000, env: { ...process.env, COMPANION_OUT: out } });
  return r.status === 0 ? { exe: path.join(out, "MTG Companion.exe") } : { why: `build.cmd: ${r.stdout}${r.stderr}` };
}

if (process.platform !== "win32") { console.log("Windows only: it builds the companion with build.cmd"); process.exit(1); }
const pattern = process.argv.slice(2).find((a) => !a.startsWith("--"));
const only = pattern ? new RegExp(pattern, "i") : null;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "mutate-strip-"));
const pristine = Object.fromEntries([...new Set(MUTATIONS.map((m) => m[1]))].map((f) => [f, sha(path.join(ROOT, f))]));
const checkPristine = () => {
  for (const [f, h] of Object.entries(pristine)) if (sha(path.join(ROOT, f)) !== h) { console.log(`REAL FILE CHANGED: ${f}`); process.exit(100); }
};
process.on("exit", () => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} });

// the tests must pass on the real files first: a test that fails by itself proves nothing
{
  const dir = path.join(TMP, "base");
  fs.cpSync(path.join(ROOT, "companion"), dir, { recursive: true, filter: (p) => !p.includes(`${path.sep}bin`) });
  const b = build(dir);
  if (b.why) { console.log(`BASELINE DOESN'T BUILD: ${b.why.slice(0, 300)}`); process.exit(1); }
  for (const [name, fails] of [["selftest", selftest(b.exe)], ["page", pageTest(path.join(ROOT, P))], ["node selftest", nodeSelftest()]])
    if (fails.length) { console.log(`BASELINE FAILS (${name}): ${fails.slice(0, 3).join(" | ")}`); process.exit(1); }
  fs.rmSync(dir, { recursive: true, force: true });
}
let survived = 0, caught = 0, n = 0;
for (const [label, file, from, to, want] of MUTATIONS) {
  if (only && !only.test(label)) continue;
  const real = path.join(ROOT, file), src = fs.readFileSync(real, "utf8");
  const count = src.split(from).length - 1;
  if (count !== 1) { console.log(`NOT APPLIED (${count} matches) ${label}`); survived++; continue; }
  const mutant = src.replace(from, () => to);
  let failed;
  if (file.startsWith("companion-node/")) {
    const original = fs.readFileSync(real);
    try { fs.writeFileSync(real, mutant); failed = nodeSelftest(); }
    finally { fs.writeFileSync(real, original); checkPristine(); }
  } else {
    const dir = path.join(TMP, `c${n++}`);
    fs.cpSync(path.join(ROOT, "companion"), dir, { recursive: true, filter: (p) => !p.includes(`${path.sep}bin`) });
    const copy = path.join(dir, path.relative(path.join(ROOT, "companion"), real));
    fs.writeFileSync(copy, mutant);
    if (file === P) failed = pageTest(copy);
    else {
      const b = build(dir);
      if (b.why) { console.log(`DOESN'T BUILD ${label}: ${b.why.slice(0, 300)}`); survived++; continue; }
      failed = selftest(b.exe);
    }
    fs.rmSync(dir, { recursive: true, force: true });
    checkPristine();
  }
  if (failed.some((f) => f.startsWith(want))) { caught++; console.log(`caught   ${label}: ${want}${failed.length > 1 ? ` (+${failed.length - 1})` : ""}`); }
  else { survived++; console.log(`SURVIVED ${label}${failed.length ? ` (failed instead: ${failed.slice(0, 2).join(" | ")})` : ""}`); }
}
console.log(`${caught} caught, ${survived} survived; the real files unchanged (sha256)`);
process.exit(survived ? 1 : 0);
