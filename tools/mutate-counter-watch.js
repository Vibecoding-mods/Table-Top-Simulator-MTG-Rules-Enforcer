// Break-it for the "giant 0" checks (2026-12-13): the counter watcher, its liveness line and "mtg counters"
// (tests/test_table_counter_watch.js), and no colour over range with the counters at their size
// (tests/test_table_colour_range.js). Each rule broken once; the named checks must fail BY NAME.
//   lua:  a change to the built table's Global, in a COPY of the save (TABLE_SAVE); the sources are not touched
//   save: a change to the built save's objects, in a COPY (TABLE_SAVE)
//   file: a change to a tool's file in place, then `git checkout -- <file>` and its sha256 checked (commit first: the
//         tool refuses to run with those files changed)
//   node tools/mutate-counter-watch.js        (MUT_ONLY=<pattern> for some)
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFileSync } = require("child_process");
const { buildSave } = require("../tests/golden/table-run");

const ROOT = path.join(__dirname, "..");
const SAVE_FILE = path.join(ROOT, "tmp", "table-build", "mutant-counter-watch.json");
const LABEL = path.basename(SAVE_FILE);
const WATCH = "tests/test_table_counter_watch.js", COLOUR = "tests/test_table_colour_range.js", DEPLOY = "tests/test_deploy.js";
const FILES = ["tools/colour-range.js", "tools/patch-save.js", "tools/make-engine-copy.js", "tools/deploy.js"];
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");
const git = (...a) => execFileSync("git", a, { cwd: ROOT, encoding: "utf8" });
if (git("status", "--porcelain", "--", ...FILES).trim()) { console.error(`commit ${FILES.join(", ")} first: a file mutation is undone with git checkout`); process.exit(2); }
const FILE_SHA = Object.fromEntries(FILES.map((f) => [f, sha(fs.readFileSync(path.join(ROOT, f)))]));
fs.mkdirSync(path.dirname(SAVE_FILE), { recursive: true });
const save = buildSave();
const pristine = save.LuaScript;
const four = JSON.parse(fs.readFileSync(process.env.MTG_TABLE_JSON || path.join(process.env.USERPROFILE || process.env.HOME || "", "Documents", "My Games", "Tabletop Simulator", "Mods", "Workshop", "2296042369.json"), "utf8"));
const objs = (s) => { const out = []; const w = (l) => { for (const o of l || []) { out.push(o); w(o.ContainedObjects); w(Object.values(o.States || {})); } }; w(s.ObjectStates); return out; };
const obj = (s, g) => objs(s).find((o) => o.GUID === g);
const copy = () => JSON.parse(JSON.stringify(save));
const inBag = objs(save).find((o) => o !== save && save.ObjectStates.every((t) => t !== o) && !o.LuaScript);
const C = (g) => `colours in range, ${LABEL}: ${String(obj(save, g).Nickname || obj(save, g).Name).replace(/\[\/?[a-z0-9]+\]/gi, "").trim().split("\n")[0]} (${g})`;

// [name, kind, change, the test, the checks that must fail]
const M = [
  // the watcher (as it was 2026-12-12)
  ["scale not put back", "lua", ["          o.setScale({ bs[1], bs[2], bs[3] })\n", ""], WATCH, ["... and put back to its size"]],
  ["logged every check", "lua", ["        if (engineWatchSaid[w.g] or -1e9) + ENGINE_WATCH.quiet <= os.clock() then", "        if true then"], WATCH, ["the same again within a minute"]],
  ["no buttons is a first look (truthiness)", "lua", ["      if base == nil or base.n == 0 then", "      if base == nil then"], WATCH, ["a counter seen before its buttons were built"]],
  ["watched with engine mode off", "lua", ["  if ENGINE_MODE ~= true then return end\n  local list", "  local list"], WATCH, ["engine mode off"]],
  ["a counter being rebuilt (no buttons) is a change", "lua", ["      elseif look.n > 0 and base.key ~= look.key then", "      elseif base.key ~= look.key then"], WATCH, ["a counter already seen, caught with no buttons"]],
  ["button sizes not put back", "lua", ["              pcall(function() o.editButton({ index = i - 1, scale = { v[1], v[2], v[3] } }) end)\n", ""], WATCH, ["... and that button put back"]],
  // the tilt (2026-12-13)
  ["tilt as it was (% 360, %.0f)", "lua", ['look.tilt = string.format("%d %d", ENGINE_WATCH.deg(r.x), ENGINE_WATCH.deg(r.z))', 'look.tilt = string.format("%.0f %.0f", (r.x or 0) % 360, (r.z or 0) % 360)'], WATCH, ["tilt: -0.00001 then 359.99998"]],
  ["tilt floored, not rounded", "lua", ["% 360 - 180 + 0.5) end", "% 360 - 180) end"], WATCH, ["tilt: -0.00001 then 359.99998"]],
  ["tilt not watched", "lua", ['tilt %s buttons %s", s.x, s.y, s.z, look.tilt,', 'tilt %s buttons %s", s.x, s.y, s.z, "",'], WATCH, ["a tracker turned on its side", "tilt: two degrees"]],
  // liveness (2026-12-13)
  ["no liveness line (not armed)", "lua", ["  if lastTable == nil and ENGINE_WATCH ~= nil then ENGINE_WATCH.armed = true end\n", ""], WATCH, ["liveness: a game's start"]],
  ["armed by every started (a resend too)", "lua", ["  if lastTable == nil and ENGINE_WATCH ~= nil then ENGINE_WATCH.armed = true end", "  if ENGINE_WATCH ~= nil then ENGINE_WATCH.armed = true end"], WATCH, ["liveness: the bridge's started again"]],
  ["never disarmed", "lua", ["    ENGINE_WATCH.armed = false\n", ""], WATCH, ["liveness: the bridge's started again"]],
  ["said at the start, not by the watcher's check", "lua", ["  if lastTable == nil and ENGINE_WATCH ~= nil then ENGINE_WATCH.armed = true end", '  if lastTable == nil and ENGINE_WATCH ~= nil then engineTableLog("-", ENGINE_WATCH.said(engineWatchList())) end'], WATCH, ["liveness: a game's start"]],
  ["the watcher's timer runs once (a dead watcher)", "lua", ["end, ENGINE_WATCH.every, -1)", "end, ENGINE_WATCH.every, 1)"], WATCH, ["liveness: the watcher keeps checking"]],
  ["a counter with no buttons counted as watched", "lua", ["        elseif base ~= nil and base.n > 0 then have = have + 1", "        elseif base ~= nil then have = have + 1"], WATCH, ["liveness: the next game says it again"]],
  ["a counter not on the table not named", "lua", ['    .. (#missing > 0 and ("; not on the table: " .. table.concat(missing, ", ")) or "")\n', ""], WATCH, ["liveness: the next game says it again"]],
  ["a kind counted into the next", "lua", ["    local have, of = 0, 0\n", "    local have, of = n, 0\n"], WATCH, ["liveness: a game's start"]],
  ["a failing check not said", "lua", ["  if not ok and not ENGINE_WATCH.failSaid then", "  if false then"], WATCH, ["liveness: a check that fails is said"]],
  ["a failing check said every time", "lua", ["    ENGINE_WATCH.failSaid = true\n", ""], WATCH, ["liveness: a check that fails is said, once"]],
  // mtg counters (2026-12-13)
  ["mtg counters anyone's", "lua", ['  if not isHost then\n    pl.broadcast("[MTG] Only the host can list the counters', '  if false then\n    pl.broadcast("[MTG] Only the host can list the counters'], WATCH, ["mtg counters: not the host"]],
  ["mtg counters not in the table log", "lua", ['    engineTableLog(pl.color, "counter watch: now " .. line)\n', ""], WATCH, ["mtg counters: one table-log line a counter"]],
  ["mtg counters not in the chat", "lua", ['  pl.print("[MTG] Counters (also in the table log):', '  print("[MTG] Counters (also in the table log):'], WATCH, ["mtg counters: the host's chat has them too"]],
  ["mtg counters without the fonts", "lua", ['look.n > 0 and table.concat(look.font, "/") or "-")', '"-")'], WATCH, ["mtg counters: the tracker grown to 5"]],
  ["mtg counters says as first seen always", "lua", ['(base.key == look.key and "; as first seen" or ("; first seen " .. base.key))', '"; as first seen"'], WATCH, ["mtg counters: the tracker grown to 5"]],
  ["mtg counters not routed from the chat", "lua", ["  if engineCountersChat ~= nil and engineCountersChat(cmd, pl, isHost) then return false end\n", ""], WATCH, ["mtg counters: one table-log line a counter"]],
  // colours and sizes in the save
  ["a life counter's script as the Workshop's", "save", (s) => { obj(s, "23e485").LuaScript = obj(four, "23e485").LuaScript; }, COLOUR, [C("23e485")]],
  ["the engine's own status count at 95 again", "save", (s) => { s.LuaScript = s.LuaScript.replace("{ 0.1, 0.1, 0.1, 0.95 }", "{ 0.1, 0.1, 0.1, 95 }"); }, COLOUR, [`colours in range, ${LABEL}: Global`]],
  ["πMenu's text at 50 again", "save", (s) => { obj(s, "c369d7").LuaScript = obj(s, "c369d7").LuaScript.replace("font_color={0,0,0,0.5}", "font_color={0,0,0,50}"); }, COLOUR, [C("c369d7")]],
  ["πMenu's text at 0.05", "save", (s) => { obj(s, "c369d7").LuaScript = obj(s, "c369d7").LuaScript.replace("font_color={0,0,0,0.5}", "font_color={0,0,0,0.05}"); }, COLOUR, [`meant, ${LABEL}: πMenu's text at half`]],
  ["Table Instructions' 2 as 0.02", "save", (s) => { obj(s, "e40450").LuaScript = obj(s, "e40450").LuaScript.replace("font_color={1,1,1,1}", "font_color={1,1,1,0.02}"); }, COLOUR, [`meant, ${LABEL}: the Table Instructions tile's text full`]],
  ["the Global's chat colour 0..255 again", "save", (s) => { s.LuaScript = s.LuaScript.replace("{r=0, g=0.482, b=1}", "{r=0, g=123, b=255}"); }, COLOUR, [`colours in range, ${LABEL}: Global`, `meant, ${LABEL}: the original Global's chat colour`]],
  ["a colour in a bag", "save", (s) => { obj(s, inBag.GUID).LuaScript = "function onLoad() self.createButton({ font_color = {1, 1, 1, 100} }) end"; }, COLOUR, [C(inBag.GUID)]],
  ["an rgb 255 colour", "save", (s) => { obj(s, "e40450").LuaScript += "\nself.setColorTint({ 255, 255, 255 })"; }, COLOUR, [C("e40450")]],
  ["a tracker at another scale", "save", (s) => { obj(s, "b748df").Transform.scaleX = 0.35; }, COLOUR, [`counters, ${LABEL}: each at the Workshop table's scale`]],
  ["a life counter twice as big", "save", (s) => { Object.assign(obj(s, "23e485").Transform, { scaleX: 2.5, scaleZ: 2.5 }); }, COLOUR, [`counters, ${LABEL}: each at the Workshop table's scale`]],
  ["a tax label gone", "save", (s) => { s.ObjectStates = s.ObjectStates.filter((o) => o.GUID !== "908f60"); }, COLOUR, [`counters, ${LABEL}: every life counter, tax label and commander damage tracker`]],
  // the fixer, the deploy's fix of the save, the build, the deploy's step (the sources, put back by git)
  ["the fixer: every alpha as percent (2 -> 0.02)", "file", ["tools/colour-range.js", "const inRange = (n) => (n >= 10 ? Math.min(n / 100, 1) : 1);", "const inRange = (n) => Math.min(n / 100, 1);"], COLOUR, ["meant, four-seat build: the Table Instructions tile's text full"]],
  ["the fixer: no 0..255 colours", "file", ["tools/colour-range.js", "    if ((!big && !(Number(a) > 1)) || rgb.some((x) => x > 255)) return m;", "    return m;"], COLOUR, ["colours in range, four-seat build: Global", "meant, four-seat build: the original Global's chat colour"]],
  ["the fixer: tuples with rgb out of range too", "file", ["tools/colour-range.js", "    if (!(Number(n) > 1) || !rgbOk(head)) return m;", "    if (!(Number(n) > 1)) return m;"], COLOUR, []],
  ["the fixer: no indexed alphas", "file", ["tools/colour-range.js", "      if (!(Number(n) > 1)) return m;\n      hit = true;", "      return m;\n      hit = true;"], COLOUR, ["colours in range, four-seat build: Commander Zone (908f60)"]],
  ["the build: the original Global not fixed", "file", ["tools/make-engine-copy.js", "  if (at >= 0) save.LuaScript = head.script + save.LuaScript.slice(at);\n", ""], COLOUR, ["colours in range, four-seat build: Global"]],
  ["the build: objects not fixed", "file", ["tools/make-engine-copy.js", "    const { script, changed } = fixColours(o.LuaScript);\n", "    const { script, changed } = { script: o.LuaScript, changed: [] };\n"], COLOUR, ["four-seat build: made"]],
  ["patch-save: objects in bags not fixed", "file", ["tools/patch-save.js", "  const walk = (list) => { for (const o of list || []) { all.push(o); walk(o.ContainedObjects); walk(Object.values(o.States || {})); } };\n  walk(save.ObjectStates);\n  const holders", "  const walk = (list) => { for (const o of list || []) { all.push(o); } };\n  walk(save.ObjectStates);\n  const holders"], COLOUR, ["patch-save colourScripts: every object with one"]],
  ["patch-save: a script found elsewhere replaced too", "file", ["tools/patch-save.js", "    if (out.split(old).length - 1 !== objs.length) { skipped.push(...objs.map(name)); continue; }", "    if (out.split(old).length - 1 < objs.length) { skipped.push(...objs.map(name)); continue; }"], COLOUR, ["patch-save colourScripts: no error"]],
  ["patch-save: colourScripts not called", "file", ["tools/patch-save.js", "  const col = colourScripts(imp.raw);", "  const col = { raw: imp.raw, updated: [], skipped: [] };"], null, []],
  ["deploy: the patched save's colours not checked", "file", ["tools/deploy.js", '  d.run(process.execPath, ["tests/test_table_colour_range.js"], { TABLE_SAVE: trialFile });\n', ""], DEPLOY, ["order: the patched save's colours and counters checked too"]],
];

const only = process.env.MUT_ONLY ? new RegExp(process.env.MUT_ONLY) : null;
let named = 0, applied = 0, stale = 0, other = 0, escaped = 0, unchecked = 0;
const runTest = (test, withSave) => {
  try { execFileSync(process.execPath, [path.join(ROOT, test)], { cwd: ROOT, env: { ...process.env, ...(withSave ? { TABLE_SAVE: SAVE_FILE } : {}) }, stdio: "pipe", timeout: 1800000, maxBuffer: 1 << 26 }); return []; }
  catch (e) { const f = String(e.stdout).split("\n").filter((l) => /^FAIL /.test(l) && !/^FAIL test_/.test(l)); return f.length ? f : [`(crashed) ${String(e.stderr).split("\n").find((l) => l.trim()) || ""}`]; }
};
// each test green on what isn't broken first, or a "caught" below could be a check that was red already
fs.writeFileSync(SAVE_FILE, JSON.stringify(save));
for (const [t, withSave] of [[WATCH, true], [COLOUR, true], [COLOUR, false], [DEPLOY, false]]) {
  const f = runTest(t, withSave);
  if (f.length) { try { fs.unlinkSync(SAVE_FILE); } catch {} console.error(`${t} is red unbroken:\n${f.slice(0, 5).join("\n")}`); process.exit(2); }
}
try {
  for (const [name, kind, change, test, wants] of M.filter(([n]) => !only || only.test(n))) {
    let fails;
    if (kind === "lua") {
      const n = pristine.split(change[0]).length - 1;
      if (n !== 1) { console.log(`NOT APPLIED (found ${n}x)  ${name}`); stale++; continue; }
      fs.writeFileSync(SAVE_FILE, JSON.stringify({ ...save, LuaScript: pristine.replace(change[0], () => change[1]) }));
      fails = runTest(test, true);
    } else if (kind === "save") {
      const s = copy();
      change(s);
      fs.writeFileSync(SAVE_FILE, JSON.stringify(s));
      fails = runTest(test, true);
    } else {
      const [file, from, to] = change;
      const full = path.join(ROOT, file), was = fs.readFileSync(full, "utf8");
      const n = was.split(from).length - 1;
      if (n !== 1) { console.log(`NOT APPLIED (found ${n}x)  ${name}`); stale++; continue; }
      try {
        fs.writeFileSync(full, was.replace(from, () => to));
        fails = test ? runTest(test, false) : [];
      } finally {
        git("checkout", "--", file);
        if (sha(fs.readFileSync(full)) !== FILE_SHA[file]) throw new Error(`${file} not put back (sha256)`);
      }
    }
    applied++;
    if (!wants.length) { unchecked++; console.log(`(no check)  ${name}${fails.length ? `   red: ${fails[0].slice(0, 140)}` : "   green"}`); continue; }
    const missed = wants.filter((w) => !fails.some((l) => l.startsWith(`FAIL ${w}`)));
    if (!missed.length) named++; else if (fails.length) other++; else escaped++;
    console.log(`${!missed.length ? "caught " : fails.length ? "OTHER  " : "ESCAPED"}  ${name}${missed.length ? `   missed "${missed.join('", "')}"${fails.length ? `, got ${fails[0].slice(0, 160)}` : ""}` : ""}`);
  }
} finally { try { fs.unlinkSync(SAVE_FILE); } catch {} }
if (sha(buildSave().LuaScript) !== sha(pristine)) throw new Error("the table's sources changed during the run");
for (const f of FILES) if (sha(fs.readFileSync(path.join(ROOT, f))) !== FILE_SHA[f]) throw new Error(`${f} changed during the run`);
console.log(`\n${applied} applied, ${named} caught by name, ${other} caught by another check, ${escaped} escaped, ${unchecked} with no check of their own (argued in the commit), ${stale} not applied (stale); sources unchanged (sha256)`);
process.exit(stale || other || escaped || applied === 0 ? 1 : 0);
