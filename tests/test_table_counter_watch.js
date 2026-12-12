// The counter watcher and the counters' text colours (2026-12-12, after the original table's counters showed as giant
// glowing numbers on one player's screen for the second time, with nothing found that resizes them).
// Watcher (engine-renderer.lua engineWatchCheck): the life counters, commander-damage trackers and command zones' tax
// labels are compared with how they first looked; a change of size, tilt or button size goes to the table log once a
// minute per object and is put back; a move alone (Standard puts the trackers under the table) is not a change; nothing
// is watched with engine mode off. Colours (make-engine-copy): their text alphas 15..100 read as percent of 1.
//   node tests/test_table_counter_watch.js
const { simulate } = require("./lua/run-sim");
const { buildSave } = require("./golden/table-run");

const save = process.env.TABLE_SAVE ? JSON.parse(require("fs").readFileSync(process.env.TABLE_SAVE, "utf8")) : buildSave();
let failed = 0, passed = 0;
const ok = (name, cond, why) => { if (cond) passed++; else { failed++; console.log(`FAIL ${name}${why !== undefined ? `: ${String(why).slice(0, 500)}` : ""}`); } };
const q = (lua, mark) => ({ lua, mark });
const valueOf = (r, mark) => (r.steps.find((s) => s.step === mark) || {}).value;
const json = (r, mark) => { try { return JSON.parse(String(valueOf(r, mark))); } catch (e) { return null; } };

const LIFE = "23e485"; // White's life counter
const CMD = Object.values(require("../tools/profiles/2296042369.json").cmdDamage.White || {})[0];
// what the watcher logged since the last read, and one object's scale and its buttons' scales
const SEEN = `local out = {} for _, l in ipairs(engineTLog) do if l:find("counter watch", 1, true) then out[#out + 1] = l end end engineTLog = {}`;
const LOOK = (g) => `local o = getObjectFromGUID("${g}") local s = o.getScale() local b = {} for i, x in ipairs(o.getButtons() or {}) do local v = x.scale or {} b[i] = v.x or v[1] or 1 end`;
const STEP = (lua, mark) => q(`${SEEN} ${lua} engineWatchCheck() ${SEEN} return JSON.encode({ logged = out })`, mark);
const STATE = (g, mark) => q(`${LOOK(g)} return JSON.encode({ s = { s.x, s.y, s.z }, b = b })`, mark);

ok("precondition: a White commander-damage tracker in the profile", typeof CMD === "string" && CMD.length === 6, String(CMD));
const r = simulate({ save, steps: [
  // (engine mode on as a game sets it; the sim runs no object scripts, so the tracker gets its two kinds of button
  // here: the [R] at 0.5, the number at 1.65, as its own script makes them)
  q(`ENGINE_MODE = true local o = getObjectFromGUID("${CMD}") o.clearButtons()
    for _, sc in ipairs({ 0.5, 0.5, 1.65, 1.65 }) do o.createButton({ click_function = "null", label = "0", scale = { sc, sc, sc }, width = 0, height = 0, font_size = 600 }) end
    getObjectFromGUID("${LIFE}").createButton({ click_function = "null", label = "40", scale = { 1, 1, 1 }, width = 950, height = 750, font_size = 1000 })
    return tostring(ENGINE_MODE)`, "on"),
  q(`engineWatchBase = {} engineTLog = {} engineWatchCheck() local n = 0 for _ in pairs(engineWatchBase) do n = n + 1 end return tostring(n) .. " " .. tostring(#engineWatchList())`, "first look"),
  STATE(LIFE, "life before"), STATE(CMD, "cmd before"),
  STEP("", "unchanged"),
  // (a counter first seen with no buttons, then given them by its script: not a change)
  STEP(`local o = getObjectFromGUID("${CMD}") local keep = o.getButtons() o.clearButtons() engineWatchBase["${CMD}"] = nil engineWatchCheck()
    for _, b in ipairs(keep) do o.createButton({ click_function = "null", label = b.label, scale = b.scale, width = 0, height = 0, font_size = 600 }) end`, "buttons built later"),
  STEP(`getObjectFromGUID("${CMD}").setPosition(getObjectFromGUID("${CMD}").getPosition() + Vector(0, -15, 0))`, "moved only"),
  STEP(`getObjectFromGUID("${LIFE}").setScale({ 6, 6, 6 })`, "life giant"), STATE(LIFE, "life after"),
  STEP(`getObjectFromGUID("${LIFE}").setScale({ 6, 6, 6 })`, "life giant again"), STATE(LIFE, "life after again"),
  STEP(`getObjectFromGUID("${CMD}").editButton({ index = 0, scale = { 9, 9, 9 } })`, "cmd button giant"), STATE(CMD, "cmd after"),
  STEP(`engineWatchSaid = {} getObjectFromGUID("${CMD}").setRotation({ 90, 0, 0 })`, "cmd tilted"),
  STEP(`ENGINE_MODE = false getObjectFromGUID("${CMD}").setScale({ 7, 7, 7 })`, "engine off"), STATE(CMD, "cmd off"),
] });
ok("no script errors", !r.errors.length, r.errors.slice(0, 3).join(" | "));
ok("precondition: engine mode on", valueOf(r, "on") === "true", valueOf(r, "on"));
const first = String(valueOf(r, "first look") || "").split(" ").map(Number);
ok("every life counter, tax label and commander-damage tracker is watched (4 + 8 + 12 on the four-seat table)", first[0] === 24 && first[1] === 24, valueOf(r, "first look"));
const logged = (mark) => (json(r, mark) || {}).logged;
ok("nothing changed: nothing logged", Array.isArray(logged("unchanged")) && logged("unchanged").length === 0, JSON.stringify(logged("unchanged")));
ok("a counter seen before its buttons were built, then built: not a change", Array.isArray(logged("buttons built later")) && logged("buttons built later").length === 0, JSON.stringify(logged("buttons built later")));
ok("a tracker moved under the table (as Standard does) is not a change", Array.isArray(logged("moved only")) && logged("moved only").length === 0, JSON.stringify(logged("moved only")));
const giant = logged("life giant") || [];
ok("a life counter grown to 6: logged once, naming it, its new and its old size", giant.length === 1 && /counter watch: life counter White \(23e485\) changed: scale 6\.000,6\.000,6\.000/.test(giant[0]) && / was scale /.test(giant[0]), JSON.stringify(giant));
const lb = json(r, "life before"), la = json(r, "life after");
ok("... and put back to its size", lb && la && la.s.every((v, i) => Math.abs(v - lb.s[i]) < 1e-6) && Math.abs(lb.s[0] - 6) > 0.1, JSON.stringify([lb && lb.s, la && la.s]));
ok("the same again within a minute: put back, not logged again", (logged("life giant again") || []).length === 0
  && json(r, "life after again").s.every((v, i) => Math.abs(v - lb.s[i]) < 1e-6), JSON.stringify([logged("life giant again"), json(r, "life after again")]));
const cb = json(r, "cmd before"), ca = json(r, "cmd after");
ok("a commander-damage tracker's button grown to 9: logged, naming it", (logged("cmd button giant") || []).length === 1 && /commander damage White from \w+ \(/.test(logged("cmd button giant")[0]), JSON.stringify(logged("cmd button giant")));
ok("... and that button put back to its own size, the others as they were", cb && ca && cb.b.length > 1 && ca.b.length === cb.b.length && ca.b.every((v, i) => Math.abs(v - cb.b[i]) < 1e-6), JSON.stringify([cb && cb.b, ca && ca.b]));
ok("a tracker turned on its side: a change", (logged("cmd tilted") || []).length === 1 && /tilt 90 0/.test(logged("cmd tilted")[0]), JSON.stringify(logged("cmd tilted")));
ok("engine mode off: nothing watched (the table works as before)", (logged("engine off") || []).length === 0 && Math.abs(json(r, "cmd off").s[0] - 7) < 1e-6, JSON.stringify([logged("engine off"), json(r, "cmd off")]));

// the colours in the built table: no text alpha over 1 left in these three scripts, and the life counter's three
// brightnesses kept (100 / 50 / 20 percent for a seated player)
{
  const all = [];
  const walk = (l) => { for (const o of l || []) { all.push(o); walk(o.ContainedObjects); } };
  walk(save.ObjectStates);
  const KINDS = [["commander damage", "s_color = {0.1, 0.1, 0.1,"], ["life counter", "ref_type = 'life'"], ["command zone tax", "bcolor[4] ="]];
  const over = /\{\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*(?:[2-9]|\d{2,})(?:\.\d+)?\s*\}|bcolor\[4\]\s*=\s*100/;
  for (const [kind, mark] of KINDS) {
    const objs = all.filter((o) => (o.LuaScript || "").includes(mark));
    ok(`colours, ${kind}: present, none over range`, objs.length > 0 && objs.every((o) => !over.test(o.LuaScript)), `${objs.length} objects`);
  }
  const life = all.find((o) => (o.LuaScript || "").includes("ref_type = 'life'"));
  ok("colours, life counter: number full, arrows half, [R] a fifth (seated)", life && /font1=\{1,1,1,1\}\s*\n\s*font2=\{1,1,1,0\.5\}\s*\n\s*font3=\{1,1,1,0\.2\}/.test(life.LuaScript), life && (life.LuaScript.match(/font\d=\{[^}]*\}/g) || []).join(" "));
}

console.log(`${failed ? failed + " failed, " : ""}${failed ? "" : "all "}${passed} passed`);
process.exit(failed ? 1 : 0);
