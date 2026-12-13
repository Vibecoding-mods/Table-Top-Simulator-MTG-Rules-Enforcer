// The counter watcher and the counters' text colours (2026-12-12, after the original table's counters showed as giant
// glowing numbers on one player's screen for the second time, with nothing found that resizes them).
// Watcher (engine-renderer.lua engineWatchCheck): the life counters, commander-damage trackers and command zones' tax
// labels are compared with how they first looked; a change of size, tilt or button size goes to the table log once a
// minute per object and is put back; a move alone (Standard puts the trackers under the table) is not a change; nothing
// is watched with engine mode off. Colours (make-engine-copy): their text alphas 15..100 read as percent of 1.
// 2026-12-13: a level counter is level whichever side of 0 its tilt reads; liveness (a game's start: one line from the
// watcher's own timer, "counter watch: watching N counters (...)", each kind counted, what it can't watch named; a
// failing check said once); "mtg counters" (the host's: each counter as it is now, to the table log and the chat).
// Every colour in the save: tests/test_table_colour_range.js. Break-it: tools/mutate-counter-watch.js.
//   node tests/test_table_counter_watch.js     (TABLE_SAVE=<save.json>: that save instead of a build)
const { simulate } = require("./lua/run-sim");
const { buildSave } = require("./golden/table-run");

const save = process.env.TABLE_SAVE ? JSON.parse(require("fs").readFileSync(process.env.TABLE_SAVE, "utf8")) : buildSave();
let failed = 0, passed = 0;
const ok = (name, cond, why) => { if (cond) passed++; else { failed++; console.log(`FAIL ${name}${why !== undefined ? `: ${String(why).slice(0, 500)}` : ""}`); } };
const q = (lua, mark) => ({ lua, mark });
const valueOf = (r, mark) => (r.steps.find((s) => s.step === mark) || {}).value;
const json = (r, mark) => { try { return JSON.parse(String(valueOf(r, mark))); } catch (e) { return null; } };
const fxOf = (r, mark) => (r.steps.find((s) => s.step === mark) || {}).fx || [];
const logged2 = (r, mark) => (json(r, mark) || {}).logged;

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
  // (a counter already seen, caught mid-rebuild by its own script, its buttons cleared and not yet made again: not a change)
  STEP(`local o = getObjectFromGUID("${CMD}") local keep = o.getButtons() o.clearButtons() engineWatchCheck()
    for _, b in ipairs(keep) do o.createButton({ click_function = "null", label = b.label, scale = b.scale, width = 0, height = 0, font_size = 600 }) end`, "being rebuilt"),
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
ok("a counter already seen, caught with no buttons while its script rebuilds them: not a change", Array.isArray(logged("being rebuilt")) && logged("being rebuilt").length === 0, JSON.stringify(logged("being rebuilt")));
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

// (2026-12-13) a level counter is level whichever side of 0 TTS reports its tilt: 359.99999 then 0.00001 is not a change
{
  const r2 = simulate({ save, steps: [
    q(`ENGINE_MODE = true local o = getObjectFromGUID("${LIFE}") o.createButton({ click_function = "null", label = "40", scale = { 1, 1, 1 }, width = 0, height = 0, font_size = 1000 })
      o.setRotation({ -0.00001, 180, 0.00002 }) engineWatchBase = {} engineWatchCheck() return "ok"`, "base"),
    STEP(`getObjectFromGUID("${LIFE}").setRotation({ 0.00001, 180, 359.99998 })`, "level again"),
    STEP(`getObjectFromGUID("${LIFE}").setRotation({ 0.4, 180, 0 })`, "under a degree"),
    STEP(`getObjectFromGUID("${LIFE}").setRotation({ 2, 180, 0 })`, "two degrees"),
  ] });
  ok("tilt: no script errors", !r2.errors.length, r2.errors.slice(0, 3).join(" | "));
  ok("tilt: -0.00001 then 359.99998 (level both times) is not a change", Array.isArray(logged2(r2, "level again")) && logged2(r2, "level again").length === 0, JSON.stringify(logged2(r2, "level again")));
  ok("tilt: under half a degree is not a change", (logged2(r2, "under a degree") || [null]).length === 0, JSON.stringify(logged2(r2, "under a degree")));
  ok("tilt: two degrees is a change, said as tilt 2 0, was tilt 0 0", (logged2(r2, "two degrees") || []).length === 1 && /tilt 2 0 buttons .* was scale .* tilt 0 0 /.test(logged2(r2, "two degrees")[0]), JSON.stringify(logged2(r2, "two degrees")));
}

// (2026-12-13) liveness: a game's start makes the watcher's next check, on its own timer, log one line saying how many
// counters it watches; a resend of "started" (the bridge's, mid-game) says nothing more; a check that fails says so once
{
  // (every line the watcher gives the table log, whatever flushes engineTLog to the bridge meanwhile)
  const CAPTURE = `__tl = {} local f = engineTableLog engineTableLog = function(c, t) __tl[#__tl + 1] = tostring(t) return f(c, t) end return "ok"`;
  const TL = `local out = {} for _, l in ipairs(__tl) do if l:find("counter watch", 1, true) then out[#out + 1] = l end end __tl = {} return JSON.encode(out)`;
  const STARTED = { t: "started", colors: { "player-0": "Blue", "player-1": "White" }, names: { "player-0": "Blue", "player-1": "AI 1" }, ai: ["White"] };
  const BOARD = JSON.stringify({ t: "table", turn: 1, step: "main1", active: "Blue", activeTurnNo: 1, priority: "Blue", gameOver: false, winner: null,
    players: ["Blue", "White"].map((c, i) => ({ color: c, slot: `player-${i}`, name: c, ai: i === 1, life: 40, status: "playing", pool: {}, poison: 0, energy: 0, cmdDamage: {}, tax: [0], library: 50, handCount: 0, hand: i ? null : [], battlefield: [], graveyard: [], exile: [], command: [] })),
    stack: [], cards: {} });
  // (the trackers' and tax labels' buttons as their own scripts make them: the sim runs no object scripts)
  const BUTTONS = `for _, w in ipairs(engineWatchList()) do local o = getObjectFromGUID(w.g) if o ~= nil and #(o.getButtons() or {}) == 0 then o.createButton({ click_function = "null", label = "0", scale = { 1, 1, 1 }, width = 0, height = 0, font_size = 600 }) end end return "ok"`;
  const r3 = simulate({ save, steps: [
    q(CAPTURE, "capture"), q(BUTTONS, "buttons"),
    q('engineSounds = {} engineAutoPace.Blue = false engineChat("mtg start ai 1", Player.Blue) return "ok"', "start"),
    { msg: { t: "started", json: JSON.stringify(STARTED) }, frames: 6 * 60, mark: "started, 6 s" }, q(TL, "after start"),
    { msg: { t: "table", json: BOARD }, frames: 30 },
    { msg: { t: "started", json: JSON.stringify(STARTED) }, frames: 11 * 60, mark: "resent, 11 s" }, q(TL, "after resend"),
    { lua: `getObjectFromGUID("${LIFE}").setScale({ 6, 6, 6 }) return "ok"`, mark: "grown later", frames: 6 * 60 }, q(TL, "after grown later"),
    q('engineChat("mtg reset", Player.Blue) return "ok"', "reset", 60),
    q(`getObjectFromGUID("${LIFE}").clearButtons() engineWatchBase["${LIFE}"] = nil local gone = getObjectFromGUID("${CMD}") gone.destruct() return "ok"`, "one bare, one gone"),
    { msg: { t: "started", json: JSON.stringify(STARTED) }, frames: 6 * 60, mark: "second game" }, q(TL, "after second"),
    q(`__keep = engineWatchList engineWatchList = function() error("boom") end return "ok"`, "break"), { frames: 11 * 60, mark: "broken, 11 s" }, q(TL, "after broken"),
    q(`engineWatchList = __keep return "ok"`, "mend"),
  ] });
  ok("liveness: no script errors", !r3.errors.length, r3.errors.slice(0, 3).join(" | "));
  const tl = (mark) => { try { return JSON.parse(String(valueOf(r3, mark))); } catch (e) { return null; } };
  const first = tl("after start") || [];
  ok("liveness: a game's start: one line from the watcher's own timer, every counter counted by kind", first.length === 1
    && first[0] === "counter watch: watching 24 counters (life counters 4 of 4, commander tax labels 8 of 8, commander damage trackers 12 of 12)", JSON.stringify(first));
  ok("liveness: the bridge's started again mid-game (a resend): no second line", Array.isArray(tl("after resend")) && tl("after resend").length === 0, JSON.stringify(tl("after resend")));
  const later = tl("after grown later") || [];
  ok("liveness: the watcher keeps checking after its first look (a life counter grown later is caught)", later.length === 1 && /^counter watch: life counter White \(23e485\) changed: scale 6\.000/.test(later[0]), JSON.stringify(later));
  const second = tl("after second") || [];
  ok("liveness: the next game says it again, naming a counter with no buttons and one not on the table", second.length === 1
    && /^counter watch: watching 22 counters \(life counters 3 of 4, commander tax labels 8 of 8, commander damage trackers 11 of 12\); not on the table: commander damage White from \w+ \(/.test(second[0])
    && new RegExp(`; no buttons yet: life counter White \\(${LIFE}\\)$`).test(second[0]), JSON.stringify(second));
  const broken = tl("after broken") || [];
  ok("liveness: a check that fails is said, once (two checks failed)", broken.length === 1 && /^counter watch: failed: .*boom/.test(broken[0]), JSON.stringify(broken));
}

// (2026-12-13) "mtg counters" (the host): each counter as it is now, in the chat and the table log
{
  const r4 = simulate({ save, seated: ["Blue", "White"], host: "Blue", steps: [
    q(`ENGINE_MODE = true local o = getObjectFromGUID("${CMD}") o.clearButtons()
      for _, sc in ipairs({ 0.5, 1.65 }) do o.createButton({ click_function = "null", label = "0", scale = { sc, sc, sc }, width = 0, height = 0, font_size = sc == 0.5 and 600 or 800 }) end
      engineWatchBase = {} engineWatchCheck() o.setScale({ 5, 5, 5 }) engineTLog = {} return "ok"`, "base, then giant"),
    q('engineChat("mtg counters", Player.Blue) local out = {} for _, l in ipairs(engineTLog) do if l:find("counter watch: now", 1, true) then out[#out + 1] = l end end engineTLog = {} return JSON.encode(out)', "host"),
    q('engineChat("mtg counters", Player.White) return tostring(#engineTLog)', "not host"),
  ] });
  ok("mtg counters: no script errors", !r4.errors.length, r4.errors.slice(0, 3).join(" | "));
  const lines = json(r4, "host") || [];
  const cmdLine = lines.find((l) => l.includes(`(${CMD})`)) || "";
  ok("mtg counters: one table-log line a counter (24), by the host's colour", lines.length === 24 && lines.every((l) => / Blue counter watch: now /.test(l)), `${lines.length}: ${lines[0]}`);
  ok("mtg counters: the tracker grown to 5 says its scale, tilt, buttons, fonts, and how it first looked", new RegExp(`commander damage White from \\w+ \\(${CMD}\\): scale 5\\.000,5\\.000,5\\.000 tilt 0 0 buttons 0\\.500/0\\.500/0\\.500 1\\.650/1\\.650/1\\.650, 2 buttons, font 600/800; first seen scale 0\\.321,`).test(cmdLine), cmdLine);
  ok("mtg counters: one unchanged says so", lines.some((l) => new RegExp(`\\(${LIFE}\\): .*; (as first seen|no first look yet)$`).test(l)), lines.find((l) => l.includes(LIFE)));
  const chat = fxOf(r4, "host").filter((l) => /Player\.print/.test(l)).join(" ");
  ok("mtg counters: the host's chat has them too", chat.includes("[MTG] Counters") && chat.includes(`(${CMD}): scale 5.000`), chat.slice(0, 300));
  ok("mtg counters: not the host: nothing listed, told why", valueOf(r4, "not host") === "0" && fxOf(r4, "not host").some((l) => /Only the host can list the counters/.test(l)), fxOf(r4, "not host").join(" | "));
}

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
