// The turn timer on the table (tools/engine-renderer.lua engineOnClock, engineClockTag, engineClockVoteDraw;
// docs/turn-timer-spec.md): on the fake TTS, the recorded 4-player game up to its first boards, then the bridge's
// "clock" messages. The phase bar shows the turn player's m:ss after whose turn it is (grey stopped, white running, in
// the last minute red and white swapping each second while it runs and red while it waits; PAUSED, TIME UP, +1 MIN?
// while voting) and each responder's clock (yellow, red from 0:10); the extra-minute
// vote borrows the rewind vote's pop-up: buttons for the players asked, a line for the one who ran out; none: all gone.
//   node tests/test_table_turn_timer.js
const { simulate } = require("./lua/run-sim");
const { buildSave: buildFresh, scenarios } = require("./golden/table-run");
// (TABLE_SAVE=<save.json>: a given save instead of a fresh build, e.g. a mutated copy: tools/mutate-bracket-local.js)
const buildSave = () => (process.env.TABLE_SAVE ? JSON.parse(require("fs").readFileSync(process.env.TABLE_SAVE, "utf8")) : buildFresh());

let failed = 0, passed = 0;
const ok = (name, cond, why) => { if (cond) passed++; else { failed++; console.log(`FAIL ${name}${why !== undefined ? `: ${String(why).slice(0, 500)}` : ""}`); } };

const clock = (m) => ({ msg: { t: "clock", json: JSON.stringify({ t: "clock", ...m }) } });
// the phase bar and vote pop-up of the seat with a phase bar (the recording has one person seated), as "a|b|c|..."
const look = (mark) => ({ mark, lua: `
local cs = {}
for c in pairs(enginePhaseParts) do cs[#cs + 1] = c end
table.sort(cs)
local a = cs[1] or "Blue" -- (none after a game over clears them)
local b = a -- (the same seat: the recording seats one person, so fields 3-5 and 6-10 read one seat's vote line twice; kept as two groups so the indices the checks use stay put)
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
  clock({ turn: { color: A, left: 25, running: true } }), look("25"), clock({ turn: { color: A, left: 45, running: false } }), look("waitlast"),
  clock({ turn: { color: A, left: 8, running: true } }), look("red"),
  // (both sides of the last minute's edge: 1:01 white, 1:00 red, 0:59 white, 0:58 red, flickering a swap a second; a
  // responder red from 0:10)
  clock({ turn: { color: A, left: 62, running: true } }), look("62"), clock({ turn: { color: A, left: 61, running: false } }), look("61 waiting"),
  clock({ turn: { color: A, left: 61, running: true } }), look("31"), clock({ turn: { color: A, left: 60, running: true } }), look("30"),
  clock({ turn: { color: A, left: 59, running: true } }), look("11"), clock({ turn: { color: A, left: 58, running: true } }), look("10"),
  clock({ turn: { color: A, left: 90, running: false }, resp: [{ color: O, left: 11 }] }), look("resp4"), clock({ turn: { color: A, left: 90, running: false }, resp: [{ color: O, left: 10 }] }), look("resp3"),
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
ok("timer: 0:25 running is white (the flicker's odd second)", /<b><color=#FFFFFF>0:25<\/color><\/b>/.test(bar("25")), bar("25"));
ok("timer: the last minute waiting (a choice open) is red, not flickering", /<b><color=#FF6B6B>0:45<\/color><\/b>/.test(bar("waitlast")), bar("waitlast"));
ok("timer: 0:08 is red (an even second of the last minute's flicker)", /<b><color=#FF6B6B>0:08<\/color><\/b>/.test(bar("red")), bar("red"));
ok("timer: the last minute flickers: 1:01 white, 1:00 red, 0:59 white, 0:58 red", /<color=#FFFFFF>1:01</.test(bar("31")) && /<color=#FF6B6B>1:00</.test(bar("30")) && /<color=#FFFFFF>0:59</.test(bar("11")) && /<color=#FF6B6B>0:58</.test(bar("10")), ["31", "30", "11", "10"].map(bar).join(" / "));
ok("timer: above the last minute no flicker: 1:02 running white, 1:01 waiting grey", /<color=#FFFFFF>1:02</.test(bar("62")) && /<color=#B8C0CC>1:01</.test(bar("61 waiting")), bar("62") + " / " + bar("61 waiting"));
ok("timer: a responder is red from 0:10", /<color=#FFD27A>0:11</.test(bar("resp4")) && /<color=#FF6B6B>0:10</.test(bar("resp3")), bar("resp4") + " / " + bar("resp3"));
// (and before the phases: "RED'S TURN 1:42 ... Upkeep > Draw", not at the end of the bar)
ok("timer: the clock comes after whose turn it is, before the phases", bar("running").indexOf("TURN") < bar("running").indexOf("1:42") && bar("running").indexOf("1:42") < bar("running").indexOf("›")
  && bar("board").indexOf("TURN") < bar("board").indexOf("1:42") && bar("board").indexOf("1:42") < bar("board").indexOf("›"), bar("running") + " / " + bar("board"));
ok("timer: a responder's 30 s shows with their name", /<b><color=#FF6B6B>0:07<\/color><\/b>/.test(bar("resp")) && /1:30/.test(bar("resp")), bar("resp"));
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

// More time (the owner, 2026-12-06): one shared button right of Auto-resolve, shown to the player whose own clock runs
// and shows 0:20 or less (their turn clock, or their response clock); its list of 1 / 2 / 3 minutes sends "moretime".
// The vote it opens uses the time-up vote's pop-up, in its own words; the phase bar says +N MIN?.
{
  const mt = (mark) => ({ mark, lua: `return tostring(UI.getAttribute("eng_moretime", "active")) .. "|" .. tostring(UI.getAttribute("eng_moretime", "visibility")) .. "|" .. tostring(UI.getAttribute("eng_timelist", "active")) .. "|" .. tostring(UI.getAttribute("eng_timelist", "visibility"))` });
  const steps2 = base.concat([
    { lua: `moreSent = {} engineSend = function(t, m) moreSent[#moreSent + 1] = tostring(t) .. ":" .. tostring(m.color) .. ":" .. tostring(m.minutes) end` },
    mt("mt before"),
    clock({ turn: { color: A, left: 21, running: true } }), mt("mt 21"),
    clock({ turn: { color: A, left: 20, running: true } }), mt("mt 20"),
    clock({ turn: { color: A, left: 20, running: false } }), mt("mt stopped"),
    clock({ turn: { color: O, left: 90, running: false }, resp: [{ color: A, left: 7 }] }), mt("mt resp"),
    clock({ turn: { color: O, left: 90, running: false }, resp: [{ color: A, left: 25 }] }), mt("mt resp 25"),
    // (the turn player's stack hold, sent in resp with hold: the bridge refuses More time on it, so no button)
    clock({ turn: { color: A, left: 90, running: false }, resp: [{ color: A, left: 8, hold: true }] }), mt("mt hold"),
    clock({ turn: { color: A, left: 90, running: false }, resp: [{ color: A, left: 8, hold: true }, { color: O, left: 8 }] }), mt("mt hold and responder"),
    clock({ turn: { color: A, left: 12, running: true }, paused: true }), mt("mt paused"),
    clock({ turn: { color: A, left: 0, running: false, out: true } }), mt("mt out"),
    clock({ turn: { color: A, left: 12, running: true } }), mt("mt again"),
    // (a press opens the list for that player only; a pick sends the request and closes it)
    { lua: `onMtgMoreTime(Player["${O}"], nil, "eng_moretime")`, mark: "other press" }, mt("mt other"),
    { lua: `onMtgMoreTime(Player["${A}"], nil, "eng_moretime")`, mark: "press" }, mt("mt open"),
    { lua: `onMtgTimePick(Player["${A}"], nil, "eng_time_2")`, mark: "pick" }, mt("mt picked"),
    { lua: "return table.concat(moreSent, ',')", mark: "sent" },
    // (the list closes when the button goes: a vote opened)
    { lua: `onMtgMoreTime(Player["${A}"], nil, "eng_moretime")` },
    clock({ turn: { color: A, left: 12, running: false }, vote: { color: A, waiting: [O], yes: 0, ask: 2 } }), mt("mt vote"), look("asker"),
    clock({ turn: { color: O, left: 15, running: false }, vote: { color: O, waiting: [A], yes: 0, ask: 2 } }), look("asked"),
    clock({ turn: { color: O, left: 60, running: false }, vote: { color: A, waiting: [O], yes: 0, ask: 3 } }), look("resp vote"),
    // (another player low on their own clock while someone's vote is open: still hidden, one vote at a time)
    clock({ turn: { color: O, left: 15, running: true }, resp: [{ color: A, left: 8 }], vote: { color: O, waiting: [A], yes: 0, ask: 1 } }), mt("mt vote other"),
    clock({ none: true }), mt("mt none"),
    { lua: "return __sim.longXml()", mark: "xml" },
  ]);
  const r3 = simulate({ save: buildSave(), steps: steps2, prelude: "engineFxBundle = { fx = nil, sounds = nil }\n" });
  const val3 = (m) => String((r3.steps.find((s) => s.step === m) || {}).value);
  const btn = (m) => val3(m).split("|");
  ok("more time: hidden before any clock", btn("mt before")[0] !== "true", val3("mt before"));
  ok("more time: hidden at 0:21, shown at 0:20 for the turn player only", btn("mt 21")[0] === "false" && btn("mt 20")[0] === "true" && btn("mt 20")[1] === A, `${val3("mt 21")} / ${val3("mt 20")}`);
  ok("more time: hidden while the turn clock is stopped", btn("mt stopped")[0] === "false", val3("mt stopped"));
  ok("more time: shown to a responder on their 10 s, for them only", btn("mt resp")[0] === "true" && btn("mt resp")[1] === A, val3("mt resp"));
  ok("more time: a response clock over 0:20 (given more time) hides it", btn("mt resp 25")[0] === "false", val3("mt resp 25"));
  ok("more time: hidden on a stack hold (the bridge refuses it there)", btn("mt hold")[0] === "false", val3("mt hold"));
  ok("more time: a stack hold hides only the holder's: a low responder beside it still gets it", btn("mt hold and responder")[0] === "true" && btn("mt hold and responder")[1] === O, val3("mt hold and responder"));
  ok("more time: hidden when paused and when the time ran out", btn("mt paused")[0] === "false" && btn("mt out")[0] === "false", `${val3("mt paused")} / ${val3("mt out")}`);
  ok("more time: a player whose clock doesn't show it can't open the list", btn("mt other")[2] !== "true", val3("mt other"));
  ok("more time: a press opens the 1 / 2 / 3 minutes list for that player", btn("mt open")[2] === "true" && btn("mt open")[3] === A, val3("mt open"));
  const asks = val3("sent").split(",").filter((s) => s.startsWith("moretime:")).join(",");
  ok("more time: a pick sends the request to the bridge and closes the list", asks === `moretime:${A}:2` && btn("mt picked")[2] === "false", `${val3("sent")} / ${val3("mt picked")}`);
  ok("more time: a vote open hides the button and its list", btn("mt vote")[0] === "false" && btn("mt vote")[2] === "false", val3("mt vote"));
  ok("more time: a vote open hides it from everyone, a low running clock too", btn("mt vote other")[0] === "false", val3("mt vote other"));
  ok("more time: none (game over, reset) hides it", btn("mt none")[0] === "false", val3("mt none"));
  const g3 = (m) => val3(m).split("\n|");
  const bar3 = (m) => (g3(m)[2] || "").replace(/<textcolor color="(#[0-9A-Fa-f]+)">/g, "<color=$1>").replace(/<\/textcolor>/g, "</color>");
  ok("more time vote: the asker sees a line, no buttons", g3("asker")[3] === "true" && g3("asker")[4] !== "true" && (g3("asker")[5] || "").includes("You asked for 2 more minutes"), g3("asker").slice(3, 6).join(" / "));
  ok("more time vote: the phase bar says +2 MIN?", /\+2 MIN\?/.test(bar3("asker")), bar3("asker"));
  ok("more time vote: the player asked sees its words and Give 2 min / No", g3("asked")[6] === "true" && g3("asked")[7] === "true" && (g3("asked")[9] || "").includes("asks for 2 more minutes") && g3("asked")[10] === "Give 2 min", g3("asked").slice(6, 11).join(" / "));
  ok("more time vote: a responder's request is said after the turn's clock, the turn's own word unchanged", /\+3 MIN\?/.test(bar3("resp vote")) && /<color=#FF6B6B>1:00</.test(bar3("resp vote")), bar3("resp vote"));
  // the row (the owner, 2026-12-06): the dock, Auto-resolve, More time, Fix and Taxes side by side at y -166 (26 px under
  // the -140 it had, clear of the turn bar and the name plate and Scoop button, which end at 158 px), the window at -202
  const xml = val3("xml");
  const tagOf = (id) => (xml.match(new RegExp(`<\\w+ id="${id}"[^>]*>`)) || [""])[0];
  const cls = (tag) => { const m = /class="(\w+)"/.exec(tag); return m ? (xml.match(new RegExp(`<\\w+ class="${m[1]}"[^>]*>`)) || [""])[0] : ""; };
  const lookX = (id) => tagOf(id) + " " + cls(tagOf(id));
  for (const [id, x] of [[`eng_dock_${A}`, 96], ["eng_moretime", 884]]) {
    ok(`row: ${id} at x ${x}, y -166`, /rectAlignment="UpperLeft"/.test(lookX(id)) && lookX(id).includes(`offsetXY="${x} -166"`), lookX(id).slice(0, 300) || "not found");
  }
  ok("row: the window hangs under it, at -202; the lists at -200", lookX(`eng_panel_${A}`).includes('offsetXY="96 -202"') && lookX("eng_autolist").includes('offsetXY="404 -200"') && lookX("eng_timelist").includes('offsetXY="884 -200"'), [lookX(`eng_panel_${A}`), lookX("eng_autolist"), lookX("eng_timelist")].map((s) => s.slice(0, 160)).join(" / "));
  // (2026-12-08: Auto-resolve, Fix and Taxes are in the dock after Log; the dock is wide enough for every button at its
  // widest, Fix 96 and Taxes 160, and More time starts 6 px past its end)
  const pw = (id) => Number((/ preferredWidth="(\d+)"/.exec(lookX(id)) || [])[1]);
  const dockW = Number((/ width="(\d+)"/.exec(lookX(`eng_dock_${A}`)) || [])[1]);
  const tabs = [76, 92, 56, 76, 48].reduce((a, b) => a + b, 0);
  const widest = tabs + pw(`eng_autores_${A}`) + 96 + 160 + 7 * 4;
  ok("row: the dock fits every button at its widest, More time just past it", pw(`eng_autores_${A}`) === 150 && pw(`eng_fixcall_${A}`) === 64 && pw(`eng_tax_${A}`) === 132 && dockW === widest && 96 + dockW + 6 === 884, [dockW, widest, pw(`eng_autores_${A}`), pw(`eng_fixcall_${A}`), pw(`eng_tax_${A}`)].join(","));
  ok("more time: no script errors", (r3.errors || []).length === 0, (r3.errors || []).join(" | "));
}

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
