// Break-it for the PC bracket on the table (docs/bracket-engine-spec.md §5) and the stack-hold More time fix: each
// mutation changes one piece in a COPY and runs the test that covers it, which must fail by the named check.
//   bridge/bracket-local.js, bracket-worker.js, bridge.js -> bridge/*.mutant.js (git-ignored), tests by their *_PATH
//   tools/bracket-links.lua                               -> a temp copy, tests/test_bracket_links.js by BRACKET_LUA
//   the built table's Global (engine-renderer.lua, make-engine-copy.js's patches, bracket-links.lua) -> a temp save,
//   tests/test_table_deckcheck.js / test_table_turn_timer.js by TABLE_SAVE
// The live files are never written; at the end the copies are deleted and the sources checked unchanged by sha256.
// Prints a caught/escaped table and a grade.
//   node tools/mutate-bracket-local.js [label pattern]
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const sha = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
const L = "bridge/bracket-local.js", W = "bridge/bracket-worker.js", B = "bridge/bridge.js", LUA = "tools/bracket-links.lua", G = "GLOBAL";
const T = { local: "tests/test_bracket_local.js", links: "tests/test_bracket_links.js", claims: "tests/test_bridge_claims.js", deck: "tests/test_table_deckcheck.js", timer: "tests/test_table_turn_timer.js" };
const SOURCES = [L, W, B, LUA, "bridge/bracket-engine.js", "bridge/bracket-data.js", "tools/engine-renderer.lua", "tools/make-engine-copy.js"];
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "mutate-bracket-local-"));

// [label, file, from, to, test, check that must fail (a prefix of its name), note]: `from` must occur exactly once
const MUTATIONS = [
  // bracket-local.js: the label, the flag, the alarm
  ["one above flagged", L, "if (Math.abs(site.bracket - pc.bracket) >= 2) return \"apart\";", "if (Math.abs(site.bracket - pc.bracket) >= 1) return \"apart\";", T.local, "flag: PC 3, site 4 (one above: normal)"],
  ["below read against the shown bracket, not the floor", L, "if (site.bracket < pc.floor) return \"below\";", "if (site.bracket < pc.bracket) return \"below\";", T.local, "flag: PC 2 or lower, site 1"],
  ["below never flagged", L, "if (site.bracket < pc.floor) return \"below\";", "", T.local, "flag: PC 3, site 2 (below)"],
  ["site out of 1-5 accepted", L, "b < 1 || b > 5", "b < 0 || b > 6", T.local, "site: only a whole 1-5"],
  ["any site name accepted", L, " || !SITES.has(raw.source)) return null;", ") return null;", T.local, "site: only a whole 1-5"],
  ["the alarm at every READY", L, "if (said.get(color) !== key) {", "if (true) {", T.local, "alarm: said once"],
  ["an agreement doesn't reset the alarm", L, "} else said.delete(color);", "}", T.local, "alarm: a changed disagreement is said again"],
  ["no '!' in the label", L, "short: `PC ${words}${flag ? \" !\" : \"\"}`", "short: `PC ${words}`", T.local, "flag: PC 3, site 5 (2 above)"],
  ["'2 or lower' shown as 2", L, "r.orLower ? \"2 or lower\"", "r.orLower ? \"2\"", T.local, "label: nothing raises it"],
  ["reasons not highest first", L, ".sort((a, b) => b.bracket - a.bracket);", ";", T.local, "top: the floor's reason first"],
  ["a warning not marked", L, "${r.warning ? \"! \" : \"\"}", "", T.local, "reason line: a chain's words"],
  ["a chain's cards listed twice", L, "r.kind === \"extraTurnChain\" || r.kind === \"extraTurnRepeat\" ? [] : ", "", T.local, "reason line: a chain's words"],
  // the 2026-12-14 update: categories in the Game Changer line; old site numbers (spec §4b G2)
  ["Game Changer categories not shown", L, ": r.shown || r.cards || [];", ": r.cards || [];", T.local, "reason line: the Game Changer line names each card's category"],
  ["old site numbers rule off", L, "const SITE_OLD_FOUR = true;", "const SITE_OLD_FOUR = false;", T.local, "flag: PC 5, site 4 (an old 4 covers 5)"],
  ["old site 4 covers every bracket", L, "if (SITE_OLD_FOUR && site.bracket === 4 && pc.bracket === 5) return null;", "if (SITE_OLD_FOUR && site.bracket === 4) return null;", T.local, "flag: PC 2 or lower, site 4 (2 above)"],
  ["no card cap", L, "const CARDS_SHOWN = 6;", "const CARDS_SHOWN = 60;", T.local, "reason line: six cards"],
  ["no hover cap line", L, "if (lines.length > TIP_REASONS) tipLines.push(", "if (false) tipLines.push(", T.local, "hover: at most 8"],
  ["hover not ASCII", L, "tip: ascii(tip)", "tip", T.local, "ASCII: a name"],
  ["ready line not ASCII", L, "readyLine: ascii(readyLine)", "readyLine", T.local, "ASCII: the ready line and the alarm too"],
  ["alarm not ASCII", L, "alarm: alarm && ascii(alarm)", "alarm", T.local, "ASCII: the ready line and the alarm too"],
  ["not legal: no card named", L, "const why = first ? reasonLine(first) : null;", "const why = null;", T.local, "ready line: not legal"],
  ["the host's file read without start()", L, "return cfg.enabled ? BD.loadIndex(cfg.dir || BD.defaultDir()) : null;", "return BD.loadIndex(cfg.dir || BD.defaultDir());", T.local, "no index: a bridge never started",
    "caught only on a PC that has the index (%APPDATA%\\MTG-TTS\\bracket-data)"],
  // bracket-local.js: the refresh
  ["refresh while a game runs", L, "if (!cfg.enabled || running || cfg.busy()) return null;", "if (!cfg.enabled || running) return null;", T.local, "refresh: never while a game runs"],
  ["two refreshes at once", L, "if (!cfg.enabled || running || cfg.busy()) return null;", "if (!cfg.enabled || cfg.busy()) return null;", T.local, "refresh: one at a time"],
  ["a failure not logged", L, "else if (m && !m.ok) cfg.log(", "else if (false) cfg.log(", T.local, "refresh: a failure is logged"],
  ["not warmed after a look", L, ".then(() => { running = null; if (!cfg.busy()) warm(); });", ".then(() => { running = null; });", T.local, "refresh: after it, the index is read"],
  ["a game start doesn't stop it", L, "if (busy()) cut(\"stopped: a game started\");", "", T.local, "worker: a game starting stops it"],
  ["another process's lock removed", L, "  if (!mine) return;\n", "", T.local, "worker: another process's lock"],
  ["no time limit", L, "const timer = setTimeout(() => cut(\"stopped: it took too long\"), limitMs);", "const timer = null;", T.local, "worker: one that takes too long"],
  ["the stopped refresh's lock kept", L, "w.terminate().catch(() => {}).then(() => { dropOwnLock(job.dir);", "w.terminate().catch(() => {}).then(() => {", T.local, "worker: a game starting stops it"],
  // bracket-worker.js
  ["the worker's answer drops 'skipped'", W, "skipped: r.skipped || null", "skipped: null", T.local, "worker: in-process"],
  // bridge.js: the wiring
  ["no PC bracket at READY", B, "const pc = !std && (!fr || BRACKET_FORMATS.has(fr.format)) ? noteBracket(color, cards, commanders, entry.site) : null;", "const pc = null;", T.local, "bridge: the deck report carries"],
  ["a throwing bracket stops the READY", B, "try { b = bracketLocal.deckBracket({ cards, commanders }, site, color); } catch (e) { log(`bracket: ${color}: ${e && e.message || e}`); }", "b = bracketLocal.deckBracket({ cards, commanders }, site, color);", T.local, "bridge: a bracket that throws never stops a READY"],
  ["Duel Commander gets one", B, "(!fr || BRACKET_FORMATS.has(fr.format))", "(true)", T.local, "bridge: Duel Commander has no bracket"],
  ["Standard gets one", B, "const pc = !std && (", "const pc = (", T.local, "bridge: Standard has none"],
  ["the site not passed", B, "noteBracket(color, cards, commanders, entry.site)", "noteBracket(color, cards, commanders, null)", T.local, "bridge: the deck report carries"],
  ["the alarm not said", B, "  pcAlarm();\n  log(`${color} deck ready: ", "  log(`${color} deck ready: ", T.local, "bridge: a disagreement is said"],
  ["no ready line", B, "const pcLine = pc ? `\\n${pc.readyLine}` : \"\";", "const pcLine = \"\";", T.local, "bridge: the ready line names"],
  ["brackets key even without data", B, "...(pcs.length ? { brackets: Object.fromEntries(pcs) } : {})", "brackets: Object.fromEntries(pcs)", T.local, "bridge: no index"],
  ["a stack hold not marked", B, ", ...(s.clockRun.kind === \"grace\" ? { hold: true } : {})", "", T.claims, "stack hold: the clock sent to the table marks the hold"],
  // tools/bracket-links.lua (headless)
  ["site: DeckCheck not first", LUA, "if deckcheckLabel(dc) ~= nil then", "if false then", T.links, "site: DeckCheck's wins"],
  ["site: Moxfield's estimate not used", LUA, "local b = bracketLinkNum(info.bracket) or bracketLinkNum(info.auto)", "local b = bracketLinkNum(info.bracket)", T.links, "site: Moxfield with no owner's"],
  ["PC label without its separator", LUA, "return site .. \" | \" .. pc", "return site .. \" \" .. pc", T.links, "PC label: after the site's"],
  ["ASCII guard keeps every byte", LUA, "if b == 10 or (b >= 32 and b <= 126) then", "if true then", T.links, "ASCII: printable bytes"],
  // the built table's Global (fake TTS)
  ["PC part on a deck that isn't READY", G, "if pc ~= nil and engineReadyState[c] == \"ready\" then\n      label = bracketPcLabel", "if pc ~= nil then\n      label = bracketPcLabel", T.deck, "PC bracket: gone when the READY button is pressed again"],
  ["the deck report's brackets not kept", G, "local b = type(m.brackets) == \"table\" and ok[c] and m.brackets[c] or nil", "local b = nil", T.deck, "PC bracket: after the site's label"],
  ["an old PC bracket kept", G, "    else\n      SETUP.pc[c] = nil\n    end", "    end", T.deck, "PC bracket: a READY with no bracket data"],
  ["the table's ASCII guard gone", G, "tip = bracketAscii(type(b.tip) == \"string\" and b.tip or \"\")", "tip = type(b.tip) == \"string\" and b.tip or \"\"", T.deck, "PC bracket: hover: ASCII only"],
  ["mtg bracket not handled", G, "if engineBracketChat ~= nil and engineBracketChat(cmd, pl) then return false end", "", T.deck, "mtg bracket: before any READY"],
  ["mtg bracket said to everyone", G, "pl.broadcast(\"[MTG] \" .. c .. \": \" .. pc.short", "broadcastToAll(\"[MTG] \" .. c .. \": \" .. pc.short", T.deck, "mtg bracket: only to the one who asked"],
  ["the site's bracket not sent", G, "if deckLinkSite ~= nil then entry.site = deckLinkSite(tostring(deck.getGMNotes())) end", "", T.deck, "PC bracket: the decks sent carry"],
  ["More time on a stack hold", G, "if low(r.left) and not r.hold then", "if low(r.left) then", T.timer, "more time: hidden on a stack hold"],
];

const only = process.argv[2] ? new RegExp(process.argv[2], "i") : null;
const MUT = { [L]: "bridge/bracket-local.mutant.js", [W]: "bridge/bracket-worker.mutant.js", [B]: "bridge/bridge.mutant.js" };
const before = Object.fromEntries(SOURCES.map((f) => [f, sha(path.join(ROOT, f))]));
let save = null; // the built table, once (tests/golden/table-run.js buildSave)
const rows = [];
// every test must be green on the live files first, or every red below means nothing (a test that cannot start would
// otherwise read as 'caught' on every row). With a label pattern: only the tests the chosen mutations run
for (const t of [...new Set(MUTATIONS.filter((m) => !only || only.test(m[0])).map((m) => m[4]))]) {
  const b = spawnSync(process.execPath, [t], { cwd: ROOT, encoding: "utf8", timeout: 900000, maxBuffer: 1 << 26, env: { ...process.env, LIVE: "0" } });
  if (b.status !== 0) { console.error(`${t} is red on the live files (status ${b.status}); nothing below would mean anything:\n${((b.stdout || "") + (b.stderr || "")).slice(0, 1500)}`); process.exit(2); }
}
try {
  for (const [label, file, from, to, test, mustFail, note] of MUTATIONS) {
    if (only && !only.test(label)) continue;
    if (file === G && !save) save = require("../tests/golden/table-run").buildSave();
    const src = file === G ? save.LuaScript : fs.readFileSync(path.join(ROOT, file), "utf8");
    const n = src.split(from).length - 1;
    if (n !== 1) { rows.push([label, "BAD", `pattern found ${n} times`]); process.stdout.write(`BAD      ${label} (pattern found ${n} times)\n`); continue; }
    const mutated = src.replace(from, () => to);
    const env = { ...process.env, LIVE: "0" };
    if (file === G) {
      const f = path.join(TMP, "save.json");
      fs.writeFileSync(f, JSON.stringify({ ...save, LuaScript: mutated }));
      env.TABLE_SAVE = f;
    } else if (file === LUA) {
      const f = path.join(TMP, "bracket-links.lua");
      fs.writeFileSync(f, mutated);
      env.BRACKET_LUA = f;
    } else {
      fs.writeFileSync(path.join(ROOT, MUT[file]), mutated);
      if (file === L) env.BRACKET_LOCAL_PATH = MUT[L];
      if (file === W) env.BRACKET_WORKER_PATH = MUT[W];
      if (file === B) env.BRIDGE_PATH = MUT[B];
    }
    const r = spawnSync(process.execPath, [test], { cwd: ROOT, encoding: "utf8", env, maxBuffer: 64 * 1024 * 1024, timeout: 900000 });
    for (const m of Object.values(MUT)) fs.rmSync(path.join(ROOT, m), { force: true });
    const out = (r.stdout || "") + (r.stderr || "");
    const caughtByName = out.split("\n").some((l) => l.startsWith("FAIL " + mustFail));
    const anyFail = /^FAIL/m.test(out);
    // a crash, a timeout or an exit with no FAIL line is no check catching the mutant
    const crashed = !anyFail && r.status !== 0;
    rows.push([label, caughtByName ? "caught" : anyFail ? "caught (other check)" : crashed ? "CRASHED" : "ESCAPED", note || ""]);
    process.stdout.write(`${caughtByName ? "caught " : anyFail ? "caught*" : crashed ? "CRASHED" : "ESCAPED"}  ${label}\n`);
  }
} finally {
  for (const m of Object.values(MUT)) try { fs.rmSync(path.join(ROOT, m), { force: true }); } catch (_) { /* gone */ }
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) { /* gone */ }
}
const after = Object.fromEntries(SOURCES.map((f) => [f, sha(path.join(ROOT, f))]));
const intact = SOURCES.every((f) => before[f] === after[f]);
const caught = rows.filter((r) => r[1].startsWith("caught")).length;
const byName = rows.filter((r) => r[1] === "caught").length;
console.log("\n| # | mutation | result | note |\n|---|---|---|---|");
rows.forEach((r, i) => console.log(`| ${i + 1} | ${r[0]} | ${r[1]} | ${r[2]} |`));
const pct = rows.length ? Math.round((100 * caught) / rows.length) : 0;
const grade = pct >= 95 ? "A" : pct >= 85 ? "B" : pct >= 70 ? "C" : "D";
console.log(`\n${caught}/${rows.length} caught (${byName} by the named check) = ${pct}% -> grade ${grade}`);
console.log(`live files ${intact ? "unchanged (sha256 checked)" : "CHANGED: restore them from git"}`);
process.exit(intact && caught === rows.length ? 0 : 1);
