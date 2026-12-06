// The turn timer on the table (tools/engine-renderer.lua engineOnClock, engineClockTag, engineClockVoteDraw;
// docs/turn-timer-spec.md): on the fake TTS, the recorded 4-player game up to its first boards, then the bridge's
// "clock" messages. The phase bar shows the turn player's m:ss after whose turn it is (grey stopped, white running,
// yellow from 0:30, red from 0:10; PAUSED, TIME UP, +1 MIN? while voting) and each responder's 10 s; the extra-minute
// vote borrows the rewind vote's pop-up: buttons for the players asked, a line for the one who ran out; none: all gone.
//   node tests/test_table_turn_timer.js
const { simulate } = require("./lua/run-sim");
const { buildSave, scenarios } = require("./golden/table-run");

let failed = 0, passed = 0;
const ok = (name, cond, why) => { if (cond) passed++; else { failed++; console.log(`FAIL ${name}${why !== undefined ? `: ${String(why).slice(0, 500)}` : ""}`); } };

const clock = (m) => ({ msg: { t: "clock", json: JSON.stringify({ t: "clock", ...m }) } });
// the phase bar and vote pop-up of the seat with a phase bar (the recording has one person seated), as "a|b|c|..."
const look = (mark) => ({ mark, lua: `
local cs = {}
for c in pairs(enginePhaseParts) do cs[#cs + 1] = c end
table.sort(cs)
local a = cs[1] or "Blue" -- (none after a game over clears them)
local b = a
local function v(id) return tostring(UI.getValue(id)) end
local function at(id, k) return tostring(UI.getAttribute(id, k)) end
return table.concat({ tostring(a), tostring(b), v("eng_phase_" .. a),
  at("eng_vote_" .. a, "active"), at("eng_voteyes_" .. a, "active"), v("eng_votetext_" .. a),
  at("eng_vote_" .. b, "active"), at("eng_voteyes_" .. b, "active"), at("eng_voteno_" .. b, "active"), v("eng_votetext_" .. b), at("eng_voteyes_" .. b, "text") }, "\\n|")` });

const sc = scenarios()[0];
const base = sc.steps.slice(0, 14);
// the seats' colours first (a board has drawn their phase bars)
const pre = simulate({ save: buildSave(), steps: base.concat([look("seats")]), prelude: "engineFxBundle = { fx = nil, sounds = nil }\n" });
const [A, B] = String((pre.steps.find((s) => s.step === "seats") || {}).value || "").split("\n|");
ok("timer: a seat has a phase bar", A && A !== "nil", `${A} ${JSON.stringify(pre.errors).slice(0, 300)}`);
const O = A === "Red" ? "Blue" : "Red"; // (another player: the one asked, or the one who ran out)
const steps = base.concat([
  look("before"),
  clock({ turn: { color: A, left: 102, running: true } }), look("running"),
  base[11], look("board"), // (a board drawn while the clock shows: engineUpdateCorner puts it in the same place)
  clock({ turn: { color: A, left: 102, running: false } }), look("stopped"),
  clock({ turn: { color: A, left: 25, running: true } }), look("yellow"),
  clock({ turn: { color: A, left: 8, running: true } }), look("red"),
  // (both sides of each colour's edge: 0:31 white, 0:30 yellow, 0:11 yellow, 0:10 red; a responder red from 0:03)
  clock({ turn: { color: A, left: 31, running: true } }), look("31"), clock({ turn: { color: A, left: 30, running: true } }), look("30"),
  clock({ turn: { color: A, left: 11, running: true } }), look("11"), clock({ turn: { color: A, left: 10, running: true } }), look("10"),
  clock({ turn: { color: A, left: 90, running: false }, resp: [{ color: O, left: 4 }] }), look("resp4"), clock({ turn: { color: A, left: 90, running: false }, resp: [{ color: O, left: 3 }] }), look("resp3"),
  clock({ turn: { color: A, left: 90, running: false }, resp: [{ color: O, left: 7 }] }), look("resp"),
  clock({ turn: { color: A, left: 90, running: false }, paused: true }), look("paused"),
  clock({ turn: { color: O, left: 0, running: false }, vote: { color: O, waiting: [A], yes: 0 } }), look("vote"),
  clock({ turn: { color: A, left: 0, running: false }, vote: { color: A, waiting: [O], yes: 0 } }), look("ranout"),
  clock({ turn: { color: A, left: 0, running: false, out: true } }), look("out"),
  clock({ none: true }), look("none"),
  // a rewind vote under way keeps the pop-up; the extra-minute vote takes it once that ends (engineRewindUpdate)
  { lua: `engineRewindUpdate({ points = {}, vote = { id = 1, status = "pending", by = "${O}", byColor = "${O}", to = "turn 3", waiting = { "${A}" } } }, false)`, mark: "rewind open" },
  clock({ turn: { color: O, left: 0, running: false }, vote: { color: O, waiting: [A], yes: 0 } }), look("both"),
  { lua: "engineRewindUpdate({ points = {} }, false)", mark: "rewind over" }, look("after rewind"),
]);
const r = simulate({ save: buildSave(), steps, prelude: "engineFxBundle = { fx = nil, sounds = nil }\n" });
const got = (m) => String((r.steps.find((s) => s.step === m) || {}).value || "").split("\n|");
// (the table writes <color=x> as <textcolor color="x">, engineXmlRich: read back in the Lua's own words)
const bar = (m) => (got(m)[2] || "").replace(/<textcolor color="(#[0-9A-Fa-f]+)">/g, "<color=$1>").replace(/<\/textcolor>/g, "</color>");
ok("timer: no clock before one is sent", !/\d:\d\d/.test(bar("before").replace(/TURN \d+/g, "")), bar("before"));
ok("timer: running shows 1:42 in white", /<b><color=#FFFFFF>1:42<\/color><\/b>/.test(bar("running")), bar("running"));
ok("timer: stopped shows 1:42 in grey", /<b><color=#B8C0CC>1:42<\/color><\/b>/.test(bar("stopped")), bar("stopped"));
ok("timer: 0:25 is yellow", /<b><color=#FFD27A>0:25<\/color><\/b>/.test(bar("yellow")), bar("yellow"));
ok("timer: 0:08 is red", /<b><color=#FF6B6B>0:08<\/color><\/b>/.test(bar("red")), bar("red"));
ok("timer: the colour edges: 0:31 white, 0:30 yellow, 0:11 yellow, 0:10 red", /<color=#FFFFFF>0:31</.test(bar("31")) && /<color=#FFD27A>0:30</.test(bar("30")) && /<color=#FFD27A>0:11</.test(bar("11")) && /<color=#FF6B6B>0:10</.test(bar("10")), ["31", "30", "11", "10"].map(bar).join(" / "));
ok("timer: a responder is red from 0:03", /<color=#FFD27A>0:04</.test(bar("resp4")) && /<color=#FF6B6B>0:03</.test(bar("resp3")), bar("resp4") + " / " + bar("resp3"));
// (and before the phases: "RED'S TURN 1:42 ... Upkeep > Draw", not at the end of the bar)
ok("timer: the clock comes after whose turn it is, before the phases", bar("running").indexOf("TURN") < bar("running").indexOf("1:42") && bar("running").indexOf("1:42") < bar("running").indexOf("›")
  && bar("board").indexOf("TURN") < bar("board").indexOf("1:42") && bar("board").indexOf("1:42") < bar("board").indexOf("›"), bar("running") + " / " + bar("board"));
ok("timer: a responder's 10 s shows with their name", /<b><color=#FFD27A>0:07<\/color><\/b>/.test(bar("resp")) && /1:30/.test(bar("resp")), bar("resp"));
ok("timer: paused says PAUSED", /PAUSED/.test(bar("paused")) && !/1:30/.test(bar("paused")), bar("paused"));
ok("timer: a vote says +1 MIN?", /\+1 MIN\?/.test(bar("vote")), bar("vote"));
ok("timer: a played-out turn says TIME UP", /TIME UP/.test(bar("out")), bar("out"));
ok("timer: none takes the clock away", !/1:42|0:\d\d|PAUSED|TIME UP|MIN\?/.test(bar("none")), bar("none"));
const v = got("vote");
ok("timer vote: the player asked sees the pop-up with its buttons", v[6] === "true" && v[7] === "true" && v[8] === "true", v.slice(6, 9).join(","));
ok("timer vote: the buttons say One more minute", v[10] === "One more minute", v[10]);
ok("timer vote: the question names the player", (v[9] || "").includes("time ran out") && (v[9] || "").includes("Everyone must say yes"), v[9]);
const ro = got("ranout");
ok("timer vote: the player who ran out sees a line, no buttons", ro[3] === "true" && ro[4] !== "true" && (ro[5] || "").includes("voting on one more minute for you"), ro.slice(3, 6).join(" / "));
const n = got("none");
ok("timer vote: gone when the vote is", n[3] !== "true" && n[6] !== "true", `${n[3]} ${n[6]}`);
const both = got("both"), after = got("after rewind");
ok("timer vote: a rewind vote keeps the pop-up", both[6] === "true" && (both[9] || "").includes("asks to rewind") && both[10] === "Rewind", both.slice(6, 11).join(" / "));
ok("timer vote: the minute's vote shows once the rewind vote is over", after[6] === "true" && (after[9] || "").includes("time ran out") && after[10] === "One more minute", after.slice(6, 11).join(" / "));
ok("timer: no script errors", (r.errors || []).length === 0, (r.errors || []).join(" | "));

// a reset (the bridge's "clear") forgets the clock and the phase bars it was drawn on: the next game's first board drew
// the last game's clock until its own came
const rc = simulate({ save: buildSave(), prelude: "engineFxBundle = { fx = nil, sounds = nil }\n",
  steps: base.concat([clock({ turn: { color: A, left: 102, running: true } }),
    { lua: "return tostring(engineClock ~= nil) .. '|' .. tostring(next(enginePhaseParts) ~= nil)", mark: "set" },
    { lua: "engineClear()", mark: "clear" },
    { lua: "return tostring(engineClock ~= nil) .. '|' .. tostring(next(enginePhaseParts) ~= nil)", mark: "cleared" }]) });
const val = (m) => String((rc.steps.find((s) => s.step === m) || {}).value);
ok("timer: a reset forgets the clock", val("set") === "true|true" && val("cleared") === "false|false", `${val("set")} -> ${val("cleared")} ${JSON.stringify(rc.errors).slice(0, 300)}`);

// the 1v1 recording to its game-over board: a clock before it, the bridge's "none" after it, and GAME OVER stays
const one = scenarios()[1];
const end = one.steps.findIndex((s) => s.msg && /"gameOver":true/.test(s.msg.json || ""));
const r2 = simulate({ save: buildSave(), prelude: "engineFxBundle = { fx = nil, sounds = nil }\n",
  steps: one.steps.slice(0, end).concat([clock({ turn: { color: "Blue", left: 50, running: true } }), one.steps[end], clock({ none: true }), look("over")]) });
const over = String((r2.steps.find((s) => s.step === "over") || {}).value || "").split("\n|")[2] || "";
ok("timer: game over keeps GAME OVER (the clock's last message doesn't redraw the turn)", end > 0 && /GAME OVER/.test(over) && !/TURN/.test(over), over || JSON.stringify(r2.errors).slice(0, 300));
console.log(`${failed ? "FAIL" : "PASS"} test_table_turn_timer: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
