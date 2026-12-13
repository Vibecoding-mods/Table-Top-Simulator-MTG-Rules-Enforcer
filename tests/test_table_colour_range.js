// No colour over range in any script of the table, and the original counters at their own size (2026-12-13, the "giant
// 0" glitch: twice the original table's life counters, commander-damage trackers and tax labels showed as huge glowing
// numbers; over-range colour alphas, 100 where TTS takes 0..1, are the one oddity found in their scripts).
// Over every script in the save (the Global, and every object's, inside bags and alternate states too):
//   - a literal {r, g, b, a} whose r, g, b are 0..1 and a over 1 (the percent alpha: {1,1,1,100}, {0.1,0.1,0.1,95});
//   - a literal of 3 or 4 numbers, one over 1, given to a colour: after a name with color/colour/tint (font_color =,
//     bcolor =, hover_color =), or as the last argument of setColorTint, highlightOn, broadcast*, print*;
//   - {r = , g = , b = , a = } with a number over 1; <name with colour>[4] = n and <...>.a = n with n over 1.
// And each life counter, tax label and commander-damage tracker of the table's profile is in the save at the scale the
// Workshop table gives it (a tracker the six-seat build makes: the four-seat table's tracker's).
// Fails by object: "FAIL colours in range, <save>: <name> (<GUID>): <what>". The detector is this file's own (not
// tools/colour-range.js, the fixer), and is shown first to find each shape and to pass positions and sizes.
//   node tests/test_table_colour_range.js              the four-seat build, and the six-seat one when its table is here
//   TABLE_SAVE=<save.json> node tests/test_table_colour_range.js     that save only (tools/deploy.js: the patched save)
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const WS = process.env.MTG_WORKSHOP_DIR || path.join(process.env.USERPROFILE || process.env.HOME || "", "Documents", "My Games", "Tabletop Simulator", "Mods", "Workshop");
const FOUR = process.env.MTG_TABLE_JSON || path.join(WS, "2296042369.json"), SIX = path.join(WS, "2293586471.json");
let failed = 0, passed = 0;
const ok = (name, cond, why) => { if (cond) passed++; else { failed++; console.log(`FAIL ${name}${why !== undefined ? `: ${String(why).slice(0, 600)}` : ""}`); } };

// ── the detector ──
const N = "-?(?:\\d+(?:\\.\\d+)?|\\.\\d+)";
const TUPLE = new RegExp(`\\{\\s*(${N})\\s*,\\s*(${N})\\s*,\\s*(${N})\\s*(?:,\\s*(${N})\\s*)?\\}`, "g");
const KEYED = new RegExp(`\\{\\s*r\\s*=\\s*(${N})\\s*,\\s*g\\s*=\\s*(${N})\\s*,\\s*b\\s*=\\s*(${N})\\s*(?:,\\s*a\\s*=\\s*(${N})\\s*)?\\}`, "g");
const INDEXED = new RegExp(`\\b(\\w*(?:colou?r|tint)\\w*)\\s*(?:\\[\\s*4\\s*\\]|\\.a)\\s*=\\s*(${N})(?![\\d.])`, "gi");
const NAMED = /(?:colou?r|tint)\w*\s*=\s*$/i;
const CALL = /\b(?:setColorTint|highlightOn|broadcast\w*|print\w*)\s*\(/;
// what in one script is a colour over range: [snippet]
function overRange(src) {
  const s = String(src || "");
  const out = [];
  for (const m of s.matchAll(TUPLE)) {
    const v = [m[1], m[2], m[3], m[4]].filter((x) => x !== undefined).map(Number);
    if (!v.some((x) => x > 1)) continue;
    const before = s.slice(Math.max(0, m.index - 300), m.index);
    const after = s.slice(m.index + m[0].length, m.index + m[0].length + 3);
    // (the statement the literal is in, back to its call's open bracket: a colour as a call's last argument)
    const lastArg = /^\s*\)/.test(after) && CALL.test(before.slice(Math.max(before.lastIndexOf("\n"), before.lastIndexOf(";")) + 1));
    const percentAlpha = v.length === 4 && v.slice(0, 3).every((x) => x >= 0 && x <= 1) && v[3] > 1;
    if (percentAlpha || NAMED.test(before) || lastArg) out.push(`${before.slice(-30).replace(/\s+/g, " ")}${m[0]}`);
  }
  for (const m of s.matchAll(KEYED)) if ([m[1], m[2], m[3], m[4]].filter((x) => x !== undefined).some((x) => Number(x) > 1)) out.push(m[0]);
  for (const m of s.matchAll(INDEXED)) if (Number(m[2]) > 1) out.push(m[0]);
  return out;
}
// every script of a save: { who, src }
function scripts(save) {
  const out = [{ who: "Global", src: save.LuaScript || "" }];
  const walk = (list) => { for (const o of list || []) { if (o.LuaScript) out.push({ who: `${String(o.Nickname || o.Name).replace(/\[\/?[a-z0-9]+\]/gi, "").trim().split("\n")[0]} (${o.GUID})`, src: o.LuaScript }); walk(o.ContainedObjects); walk(Object.values(o.States || {})); } };
  walk(save.ObjectStates);
  return out;
}

// the detector, shown to find each shape (and to leave positions, turns, sizes and in-range colours alone)
{
  const bad = {
    "percent alpha": "b.font_color = {1,1,1,100}", "a shadow's 95": "s_color = {0.1, 0.1, 0.1, 95}", "alpha 2": "x({ font_color = {1, 1, 1, 2} })",
    "a decimal alpha": "local c = {0.5,0.5,0.5,1.5}", "rgb 255 after color": "color = {255, 0, 0}", "hover_color": "hover_color={1, 1, 1.2, 1}",
    "setColorTint": "self.setColorTint({ 200, 0, 0 })", "broadcast's colour": 'broadcastToAll("x", {1, 0.6, 30})', "printToColor's": 'printToColor("x", c, {0, 128, 0})',
    "keyed alpha": "font_color = {r=1, g=1, b=1, a=100}", "an indexed alpha": "  bcolor[4] = 100\r\n", "a .a alpha": "myColor.a = 50",
  };
  const fine = {
    "a position": "position= {0, 3.32, -2.55}", "a rotation": "rotation = {25, 180, 0}", "a scale": "scale= {1.65, 1.65, 1.65}", "font sizes": "fonts = 0.55, -2, { 175, 150, 135, 120 }",
    "in-range colours": "font_color = {1, 1, 1, 0.95} color={0,0,0,0} bcolor[4] = 1", "a setScale": "self.setScale( {1,1,2.2})", "spots": "SPOTS_R = { 15.2, 13.1, -15.2, -13.1 }",
    "a call's position": 'o.setPosition({0, 5, 0})', "an alpha expression": "color={0.1,0.1,0.1,1/50}",
  };
  ok("detector: finds every over-range shape", Object.entries(bad).every(([, s]) => overRange(s).length === 1), Object.entries(bad).filter(([, s]) => overRange(s).length !== 1).map(([k, s]) => `${k}: ${JSON.stringify(overRange(s))}`).join(" | "));
  ok("detector: leaves positions, turns, sizes and colours in range alone", Object.values(fine).every((s) => overRange(s).length === 0), Object.entries(fine).filter(([, s]) => overRange(s).length).map(([k, s]) => `${k}: ${JSON.stringify(overRange(s))}`).join(" | "));
}

// the deploy's fix of the installed save's object scripts (tools/patch-save.js colourScripts): every object with an
// over-range colour, inside a bag and in a second state too, put in range; every other byte as it was; a script also
// found elsewhere in the file (so not replaceable by its text alone) left alone and named
{
  const { colourScripts } = require("../tools/patch-save");
  const BAD = "function onLoad()\r\n  bcolor = {1,1,1}\r\n  bcolor[4] = 100\r\n  self.createButton({ font_color = {0.1, 0.1, 0.1, 95} })\r\nend";
  const OK = "function onLoad() self.createButton({ font_color = {1, 1, 1, 1} }) end";
  const ODD = "x = {1,1,1,50}";
  const save = { SaveName: "t", LuaScript: "-- the Global {1,1,1,100}", ObjectStates: [
    { GUID: "aaa111", Name: "Custom_Token", Nickname: "Life Tracker", LuaScript: BAD, Transform: { posX: 1.5 } },
    { GUID: "bbb222", Name: "Custom_Token", Nickname: "Life Tracker", LuaScript: BAD },
    { GUID: "ccc333", Name: "Bag", LuaScript: OK, ContainedObjects: [{ GUID: "ddd444", Name: "Custom_Token", LuaScript: BAD }] },
    { GUID: "eee555", Name: "Custom_Model", LuaScript: OK, States: { 2: { GUID: "fff666", Name: "Custom_Model", LuaScript: ODD } } },
    { GUID: "ggg777", Name: "Note", LuaScript: "y = {0,0,0,20}", LuaScriptState: "y = {0,0,0,20}" },
  ] };
  const raw = JSON.stringify(save, null, 2);
  let r;
  try { r = colourScripts(raw); } catch (e) { r = { raw, updated: [], skipped: [], threw: e.message }; }
  const back = JSON.parse(r.raw);
  const all = []; const walk = (l) => { for (const o of l || []) { all.push(o); walk(o.ContainedObjects); walk(Object.values(o.States || {})); } }; walk(back.ObjectStates);
  const by = (g) => all.find((o) => o.GUID === g) || {};
  ok("patch-save colourScripts: no error", !r.threw, r.threw);
  ok("patch-save colourScripts: every object with one, in a bag and a second state too, now has none", ["aaa111", "bbb222", "ddd444", "fff666"].every((g) => overRange(by(g).LuaScript).length === 0)
    && /bcolor\[4\] = 1\b/.test(by("aaa111").LuaScript) && by("aaa111").LuaScript.includes("{0.1, 0.1, 0.1, 0.95}") && by("fff666").LuaScript === "x = {1,1,1,0.5}", JSON.stringify(["aaa111", "fff666"].map((g) => by(g).LuaScript)));
  ok("patch-save colourScripts: named, each object once", JSON.stringify([...r.updated].sort()) === JSON.stringify(["Custom_Model (fff666)", "Custom_Token (ddd444)", "Life Tracker (aaa111)", "Life Tracker (bbb222)"]), JSON.stringify(r.updated));
  ok("patch-save colourScripts: the Global, a script in range and every other field as they were", back.LuaScript === save.LuaScript && by("ccc333").LuaScript === OK && by("aaa111").Transform.posX === 1.5
    && JSON.stringify({ ...back, ObjectStates: null }) === JSON.stringify({ ...save, ObjectStates: null }), back.LuaScript);
  ok("patch-save colourScripts: a script also found elsewhere in the file is left alone and named", by("ggg777").LuaScript === "y = {0,0,0,20}" && r.skipped.includes("Note (ggg777)"), JSON.stringify(r.skipped));
  let none;
  try { none = colourScripts(JSON.stringify({ ObjectStates: [{ GUID: "a", LuaScript: OK }] })); } catch (e) { none = { threw: e.message }; }
  ok("patch-save colourScripts: nothing to put right: the file as it was", none.raw === JSON.stringify({ ObjectStates: [{ GUID: "a", LuaScript: OK }] }) && none.updated.length === 0, JSON.stringify(none));
}

// ── the saves ──
const PROFILES = ["2296042369", "2293586471"].map((id) => require(path.join(ROOT, "tools", "profiles", `${id}.json`)));
const guidsOf = (p) => {
  const out = [];
  for (const c of p.seats) {
    out.push(["life counter", p.seat[c].lifeTracker.guid]);
    for (const z of p.seat[c].commandZones || []) out.push(["tax label", z.guid]);
  }
  for (const row of Object.values(p.cmdDamage || {})) for (const g of Object.values(row)) out.push(["commander damage tracker", g]);
  return out;
};
const byGuid = (save) => { const m = new Map(); const walk = (l) => { for (const o of l || []) { m.set(o.GUID, o); walk(o.ContainedObjects); } }; walk(save.ObjectStates); return m; };
const scaleOf = (o) => (o && o.Transform ? [o.Transform.scaleX, o.Transform.scaleY, o.Transform.scaleZ].map((v) => Math.round(v * 10000) / 10000).join(",") : null);

function checkSave(label, save, source, four) {
  const list = scripts(save);
  ok(`precondition, ${label}: the save has its Global and 40 or more object scripts`, list.length > 40 && list[0].src.length > 10000, `${list.length} scripts`);
  for (const { who, src } of list) {
    const hits = overRange(src);
    ok(`colours in range, ${label}: ${who}`, hits.length === 0, `${hits.length}: ${[...new Set(hits)].slice(0, 4).join(" | ")}`);
  }
  // (in range the way the author meant: a percent alpha as that share, one a bit over full as full, 0..255 parts /255)
  const objs = byGuid(save), srcObjs = byGuid(source), sc = (g) => (objs.get(g) || {}).LuaScript || "";
  ok(`meant, ${label}: the commander damage trackers' shadow at 95% ({0.1, 0.1, 0.1, 0.95})`, [...objs.values()].some((o) => (o.LuaScript || "").includes("s_color = {0.1, 0.1, 0.1, 0.95}")));
  ok(`meant, ${label}: πMenu's text at half (50 -> 0.5)`, !srcObjs.has("c369d7") || /font_color=\{0,0,0,0\.5\}/.test(sc("c369d7")), (sc("c369d7").match(/font_color=\{[^}]*\}/g) || []).join(" "));
  ok(`meant, ${label}: the Table Instructions tile's text full (2 -> 1, not 0.02)`, !srcObjs.has("e40450") || /font_color=\{1,1,1,1\}/.test(sc("e40450")), (sc("e40450").match(/font_color=\{[^}]*\}/g) || []).join(" "));
  ok(`meant, ${label}: the original Global's chat colour {r=0, g=123, b=255} as 0..1 (blue)`, (four.LuaScript.match(/\{r=0, g=123, b=255\}/g) || []).length <= (save.LuaScript.match(/\{r=0, g=0\.482, b=1\}/g) || []).length,
    `${(four.LuaScript.match(/\{r=0, g=123, b=255\}/g) || []).length} in the Workshop's, ${(save.LuaScript.match(/\{r=0, g=0\.482, b=1\}/g) || []).length} as 0..1 here`);
  // the counters at the Workshop table's scale
  const profile = PROFILES.find((p) => guidsOf(p).every(([, g]) => byGuid(save).has(g)));
  ok(`counters, ${label}: every life counter, tax label and commander damage tracker of one table's profile is in the save`, !!profile,
    PROFILES.map((p) => `${p.id}: ${guidsOf(p).filter(([, g]) => !byGuid(save).has(g)).length} missing`).join(", "));
  if (!profile) return;
  const have = byGuid(save), src = byGuid(source), fourTracker = four ? byGuid(four).get(Object.values(Object.values(PROFILES[0].cmdDamage)[0])[0]) : null;
  const made = new Set((profile.cmdDamageMade || []).map((t) => t.guid));
  const wrong = [];
  for (const [kind, g] of guidsOf(profile)) {
    const want = made.has(g) ? scaleOf(fourTracker) : scaleOf(src.get(g));
    if (want === null || scaleOf(have.get(g)) !== want) wrong.push(`${kind} ${g}: ${scaleOf(have.get(g))}, the table's ${want}`);
  }
  ok(`counters, ${label}: each at the Workshop table's scale (${guidsOf(profile).length})`, wrong.length === 0, wrong.slice(0, 4).join(" | "));
}

const read = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
if (!fs.existsSync(FOUR)) { console.log(`SKIP: the Workshop table isn't at ${FOUR} (subscribe to 2296042369, or set MTG_TABLE_JSON)`); process.exit(0); }
const four = read(FOUR);
// (the relation that keeps this from passing by absence: the Workshop table itself has them, the build has none)
ok("precondition: the Workshop table's own scripts have colours over range (what the build puts right)", scripts(four).filter((x) => overRange(x.src).length).length >= 20,
  `${scripts(four).filter((x) => overRange(x.src).length).length} scripts`);
if (process.env.TABLE_SAVE) checkSave(path.basename(process.env.TABLE_SAVE), read(process.env.TABLE_SAVE), four, four);
else {
  // (a build that stops, a patch not applying, fails here by name rather than crashing the checks after it)
  let built = null, why = "";
  try { built = require("./golden/table-run").buildSave(); } catch (e) { why = String(e.stdout || e.message).split("\n").filter((l) => /^FAIL/.test(l)).join(" | ") || String(e.message).split("\n")[0]; }
  ok("four-seat build: made", built !== null, why);
  if (built) checkSave("four-seat build", built, four, four);
  if (fs.existsSync(SIX)) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mtg-colour-six-"));
    const out = path.join(tmp, "six.json");
    const r = spawnSync(process.execPath, [path.join(ROOT, "tools", "make-engine-copy.js"), SIX, out, "--profile", path.join(ROOT, "tools", "profiles", "2293586471.json"), "--tracker-source", FOUR], { encoding: "utf8", maxBuffer: 1 << 26 });
    ok("six-seat build: made", r.status === 0, (r.stdout.split("\n").filter((l) => /^FAIL/.test(l)).join(" | ") || r.stderr).slice(0, 300));
    if (r.status === 0) checkSave("six-seat build", read(out), read(SIX), four);
    fs.rmSync(tmp, { recursive: true, force: true });
  } else console.log(`(the six-seat table isn't at ${SIX}: its build not checked)`);
}

console.log(`${failed ? `${failed} failed, ` : "all "}${passed} passed`);
process.exit(failed ? 1 : 0);
