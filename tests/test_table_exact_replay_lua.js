// Saved games continued exactly, the table's side (docs/exact-replay-spec.md 5, package C; tools/engine-renderer.lua
// engineSaves, engineStarted; tools/make-engine-copy.js engineChat and the help): the "Continue the saved game from
// turn N?" pop-up (the bridge's saveOffer) shown to the saved game's seated colours only, its Continue / New game
// buttons per colour and their saveVote payloads, drawn only when it changed, shut by saveOffer none; the replay banner
// (the bridge's replay: starting, progress, done, refused) shown and cleared; "started" with replay a jump (no effects
// for the next board); the host's chat commands. On the fake TTS with the table built from the current sources.
//   node tests/test_table_exact_replay_lua.js
// (TABLE_SAVE=<save.json> runs a given save instead: tools/mutate-exact-replay-table.js breaks a copy so a check fails by name)
const fs = require("fs");
const path = require("path");
const { simulate } = require("./lua/run-sim");
const { buildSave } = require("./golden/table-run");

const save = process.env.TABLE_SAVE ? JSON.parse(fs.readFileSync(process.env.TABLE_SAVE, "utf8")) : buildSave();
const COPY = fs.readFileSync(process.env.ENGINE_COPY_JS || path.join(__dirname, "..", "tools", "make-engine-copy.js"), "utf8");
let failed = 0, passed = 0;
const ok = (name, cond, why) => { if (cond) passed++; else { failed++; console.log(`FAIL ${name}${why !== undefined ? `: ${String(why).slice(0, 500)}` : ""}`); } };
// (objects compared with their keys in order)
const canon = (v) => JSON.stringify(v, (k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((y) => [y, x[y]])) : x));
const same = (name, got, want) => ok(name, canon(got) === canon(want), `got ${canon(got)}, want ${canon(want)}`);

const lua = (code, mark, frames) => ({ lua: code, mark, ...(frames != null ? { frames } : {}) });
const msg = (m, mark, frames) => ({ msg: { t: m.t, json: JSON.stringify(m) }, mark, ...(frames != null ? { frames } : {}) });
const valueOf = (r, mark) => (r.steps.find((s) => s.step === mark) || {}).value;
const fxOf = (r, mark) => (r.steps.find((s) => s.step === mark) || {}).fx || [];
const json = (r, mark) => { try { return JSON.parse(String(valueOf(r, mark))); } catch (e) { return { unreadable: String(valueOf(r, mark)) }; } };
// what the table sent the bridge in a step: [{ t, ...payload }]
// (a recorded call is its arguments as Lua's %q strings: the body is the last one)
const sentIn = (r, mark) => fxOf(r, mark).filter((l) => l.includes('"WebRequest.custom"')).map((l) => {
  try {
    const q = /"POST" "(.*)"$/s.exec(l)[1].replace(/\\\n/g, "\n").replace(/\\(["\\])/g, "$1");
    const body = JSON.parse(q);
    return { t: body.t, ...JSON.parse(body.json) };
  } catch (e) { return { unreadable: l }; }
});
// screen UI calls in a step (set, sets, value)
const uiCalls = (r, mark) => fxOf(r, mark).filter((l) => /"UI\.set(Attribute|Attributes|Value)"/.test(l));

// the pop-up as each colour sees it
const POP = (colors) => `return JSON.encode({ ${colors.map((c) => `${c} = { on = tostring(engineUI.getAttribute("eng_vote_${c}", "active")),
  text = tostring(engineUI.getValue("eng_votetext_${c}")),
  yes = tostring(engineUI.getAttribute("eng_voteyes_${c}", "active")), yesText = tostring(engineUI.getAttribute("eng_voteyes_${c}", "text")),
  no = tostring(engineUI.getAttribute("eng_voteno_${c}", "active")), noText = tostring(engineUI.getAttribute("eng_voteno_${c}", "text")),
  go = tostring(engineUI.getAttribute("eng_votego_${c}", "active")) }`).join(", ")}, draws = engineSaves.draws })`;
const BANNER = (colors) => `return JSON.encode({ ${colors.map((c) => `${c} = { on = tostring(engineUI.getAttribute("eng_result_${c}", "active")), text = tostring(engineUI.getValue("eng_result_${c}")), size = tostring(engineUI.getAttribute("eng_result_${c}", "fontSize")) }`).join(", ")} })`;

// the sim's clock: os.time() is 1792500000 plus its seconds, so 12 minutes before that is "saved 12 min ago"
const savedAt = new Date((1792500000 - 12 * 60) * 1000).toISOString().replace(/\.\d+Z$/, "Z");
const OFFER = { t: "saveOffer", id: "20261213-201502-AbC", turn: 7, savedAt, mode: "commander",
  seats: [{ color: "White", name: "White" }, { color: "Red", name: "Red" }, { color: "Yellow", name: "Yellow" }],
  waiting: ["White", "Red", "Yellow"], accepted: [], note: null };
const SEATED = ["White", "Red", "Blue"];

// ── 1. the pop-up: who sees what, the buttons, the votes, the redraws, none ──
{
  const r = simulate({ save, seated: SEATED, host: "Blue", steps: [
    msg(OFFER, "offer"), lua(POP(SEATED), "pop1"),
    msg(OFFER, "offer again"), lua(POP(SEATED), "pop2"),
    lua('onMtgVote(Player.Blue, nil, "eng_voteyes_Blue") return "ok"', "blue presses"),
    lua('onMtgVote(Player.White, nil, "eng_voteyes_Red") return "ok"', "white presses red's"),
    lua('onMtgVote(Player.White, nil, "eng_voteyes_White") return "ok"', "white continues"), lua(POP(SEATED), "pop3"),
    lua('onMtgVote(Player.White, nil, "eng_voteyes_White") return "ok"', "white again"),
    lua('onMtgVote(Player.Red, nil, "eng_voteno_Red") return "ok"', "red new game"),
    msg({ ...OFFER, waiting: ["Red", "Yellow"], accepted: ["White"], note: "from just before the error" }, "offer 2"), lua(POP(SEATED), "pop4"),
    msg({ t: "saveOffer", none: true }, "none"), lua(POP(SEATED), "pop5"),
    msg({ t: "saveOffer", none: true }, "none again"),
  ] });
  ok("offer: no script errors", !r.errors.length, r.errors.slice(0, 3).join(" | "));
  const p = json(r, "pop1");
  same("offer: White, a save colour still to vote, sees the question with Continue / New game",
    [p.White && p.White.on, p.White && p.White.yes, p.White && p.White.yesText, p.White && p.White.no, p.White && p.White.noText, p.White && p.White.go],
    ["true", "true", "Continue", "true", "New game", "false"]);
  same("offer: White's words: the turn, the seats, when it was saved, who else it waits for", p.White && p.White.text,
    "Continue the saved game from turn 7?\nWhite, Red, Yellow - saved 12 min ago\nWaiting for Red, Yellow...");
  same("offer: Red, a save colour still to vote, has its own buttons", [p.Red && p.Red.on, p.Red && p.Red.yes, p.Red && p.Red.no], ["true", "true", "true"]);
  same("offer: Red's words name White and Yellow as waited for", p.Red && p.Red.text,
    "Continue the saved game from turn 7?\nWhite, Red, Yellow - saved 12 min ago\nWaiting for White, Yellow...");
  same("offer: Blue, seated but not in the saved game, sees one line and no buttons",
    [p.Blue && p.Blue.on, p.Blue && p.Blue.text, p.Blue && p.Blue.yes, p.Blue && p.Blue.no], ["true", "A saved game can be continued: the players vote.", "false", "false"]);
  const p2 = json(r, "pop2");
  ok("redraw: the same offer again draws nothing (no screen UI call, the draw count the same)", uiCalls(r, "offer again").length === 0 && p2.draws === p.draws,
    `${uiCalls(r, "offer again").length} UI calls, draws ${p.draws} -> ${p2.draws}`);
  same("vote: Blue's press (not a save colour) sends no saveVote", sentIn(r, "blue presses").filter((m) => m.t === "saveVote"), []);
  same("vote: White pressing Red's button sends nothing", sentIn(r, "white presses red's").filter((m) => m.t === "saveVote"), []);
  same("vote: White's Continue sends saveVote { color White, the offer's id, accept true, the seated colours }", sentIn(r, "white continues"),
    [{ t: "saveVote", color: "White", id: OFFER.id, accept: true, seated: SEATED }]);
  const p3 = json(r, "pop3");
  same("vote: after pressing, White's buttons go, the words stay", [p3.White && p3.White.on, p3.White && p3.White.yes, p3.White && p3.White.no, p3.White && p3.White.text],
    ["true", "false", "false", p.White && p.White.text]);
  same("vote: a second press sends nothing", sentIn(r, "white again"), []);
  same("vote: Red's New game sends saveVote { color Red, accept false }", sentIn(r, "red new game"), [{ t: "saveVote", color: "Red", id: OFFER.id, accept: false, seated: SEATED }]);
  const p4 = json(r, "pop4");
  same("offer 2: White voted: no buttons, waiting for Red and Yellow, and the bridge's note", [p4.White && p4.White.yes, p4.White && p4.White.text],
    ["false", "Continue the saved game from turn 7?\nWhite, Red, Yellow - saved 12 min ago\nfrom just before the error\nWaiting for Red, Yellow..."]);
  same("offer 2: Red still to vote keeps its buttons (its press hid them only until the bridge's next offer)", [p4.Red && p4.Red.yes, p4.Red && p4.Red.no], ["true", "true"]);
  const p5 = json(r, "pop5");
  same("none: the pop-up shuts everywhere, no buttons", SEATED.map((c) => [p5[c] && p5[c].on, p5[c] && p5[c].yes, p5[c] && p5[c].no]),
    SEATED.map(() => ["false", "false", "false"]));
  ok("none: a second none draws nothing", uiCalls(r, "none again").length === 0, uiCalls(r, "none again").join(" | "));
}

// ── 2. someone sits down while the offer is open (the screen UI is rebuilt): drawn again, for them too ──
{
  const r = simulate({ save, seated: SEATED, host: "Blue", steps: [
    msg(OFFER, "offer"),
    lua('__sim.seated.Yellow = true onPlayerChangeColor("Yellow") return "ok"', "yellow sits", 30),
    lua(POP([...SEATED, "Yellow"]), "pop"),
  ] });
  ok("rebuild: no script errors", !r.errors.length, r.errors.slice(0, 3).join(" | "));
  const p = json(r, "pop");
  same("rebuild: Yellow (a save colour) sees the question and its buttons", [p.Yellow && p.Yellow.on, p.Yellow && p.Yellow.yes, p.Yellow && p.Yellow.no], ["true", "true", "true"]);
  same("rebuild: White's pop-up is back, with its buttons", [p.White && p.White.on, p.White && p.White.yes], ["true", "true"]);
  same("rebuild: Blue's line is back", [p.Blue && p.Blue.on, p.Blue && p.Blue.text], ["true", "A saved game can be continued: the players vote."]);
}

// ── 2b. "started" without replay (the bridge's resend to a reloaded table, after the offer it sends again): the offer
// stays; and with a game running the pop-up's buttons are the rewind vote's, never a saveVote ──
{
  const STARTED = { t: "started", colors: { "player-0": "White", "player-1": "Red" }, names: { "player-0": "White", "player-1": "Red" }, ai: [] };
  // (a board of that game, running or over: what the table's lastTable is)
  const board = (over) => ({ t: "table", json: JSON.stringify({ t: "table", turn: 3, step: "main1", active: "White", activeTurnNo: 3, priority: "White", gameOver: over, winner: over ? "White" : null,
    players: ["White", "Red"].map((c, i) => ({ color: c, slot: `player-${i}`, name: c, ai: false, life: 40, status: "playing", pool: {}, poison: 0, energy: 0, cmdDamage: {}, tax: [0], library: 50, handCount: 0, hand: [], battlefield: [], graveyard: [], exile: [], command: [] })),
    stack: [], cards: {} }) });
  const r = simulate({ save, seated: SEATED, host: "Blue", steps: [
    msg(OFFER, "offer"), msg(STARTED, "resent started"), lua(POP(SEATED), "pop"), lua("return tostring(engineSaves.offer ~= nil and engineSaves.offer.id)", "offer kept"),
    { msg: board(false), frames: 30 }, lua('onMtgVote(Player.White, nil, "eng_voteyes_White") return "ok"', "press in a game"),
    { msg: board(true), frames: 30 }, lua('onMtgVote(Player.White, nil, "eng_voteyes_White") return "ok"', "press after it"),
  ] });
  ok("resend: no script errors", !r.errors.length, r.errors.slice(0, 3).join(" | "));
  const p = json(r, "pop");
  // (the offer itself, not only its drawing: a pop-up left drawn over a closed offer would send nothing)
  same("resend: a started without replay leaves the offer open, White's buttons with it", [valueOf(r, "offer kept"), p.White && p.White.on, p.White && p.White.yes, p.White && p.White.text && p.White.text.slice(0, 35)],
    [OFFER.id, "true", "true", "Continue the saved game from turn 7"]);
  same("in a game: White's press is not a saveVote", sentIn(r, "press in a game").filter((m) => m.t === "saveVote"), []);
  same("after the game: White's press is the saveVote", sentIn(r, "press after it").filter((m) => m.t === "saveVote").map((m) => [m.color, m.accept]), [["White", true]]);
}

// ── 3. the replay banner: starting, progress, done (then gone), refused (15 s, then gone) ──
{
  const REFUSAL = "The saved game could not be continued exactly: at step 812 of 2210 (turn 7, Red's first main phase, Blue's \"Choose targets\") the engine's game differed from the saved one (Red's library, the random numbers). Nothing was changed. Press Start for a new game.";
  const r = simulate({ save, seated: SEATED, host: "Blue", steps: [
    msg(OFFER, "offer"),
    msg({ t: "replay", state: "starting", id: OFFER.id, turn: 7 }, "starting"), lua(BANNER(SEATED), "b0"), lua(POP(SEATED), "pop after starting"),
    msg({ t: "replay", state: "progress", step: 812, total: 2210, turn: 7 }, "p1"), lua(BANNER(SEATED), "b1"),
    msg({ t: "replay", state: "progress", step: 1650, total: 2210, turn: 11 }, "p2"), lua(BANNER(SEATED), "b2"),
    msg({ t: "replay", state: "done", turn: 15 }, "done"), lua(BANNER(SEATED), "b3"),
    lua("return 'ok'", "wait done", 4 * 60), lua(BANNER(SEATED), "b4"),
    msg({ t: "replay", state: "refused", reason: "diverged", text: REFUSAL }, "refused"), lua(BANNER(SEATED), "b5"),
    lua("return 'ok'", "wait 10 s", 10 * 60), lua(BANNER(SEATED), "b6"),
    lua("return 'ok'", "wait 6 s more", 6 * 60), lua(BANNER(SEATED), "b7"),
  ] });
  ok("banner: no script errors", !r.errors.length, r.errors.slice(0, 3).join(" | "));
  const b = (mark) => json(r, mark);
  same("banner: starting: every seated player sees Restoring the saved game... and the turn", SEATED.map((c) => [b("b0")[c].on, b("b0")[c].text]), SEATED.map(() => ["true", "Restoring the saved game... turn 7"]));
  same("banner: the replay starting shuts the offer", SEATED.map((c) => json(r, "pop after starting")[c].on), SEATED.map(() => "false"));
  same("banner: progress: the turn and the step", [b("b1").Red.on, b("b1").Red.text], ["true", "Restoring the saved game... turn 7 (812/2210)"]);
  same("banner: progress follows", b("b2").Blue.text, "Restoring the saved game... turn 11 (1650/2210)");
  same("banner: done: Restored: turn 15", SEATED.map((c) => [b("b3")[c].on, b("b3")[c].text]), SEATED.map(() => ["true", "Restored: turn 15"]));
  same("banner: done: cleared after a few seconds", SEATED.map((c) => b("b4")[c].on), SEATED.map(() => "false"));
  same("refused: the bridge's text in the result box, small enough to fit", SEATED.map((c) => [b("b5")[c].on, b("b5")[c].text, b("b5")[c].size]), SEATED.map(() => ["true", REFUSAL, "28"]));
  ok("refused: not said in the chat again (the bridge has said it)", !fxOf(r, "refused").some((l) => /broadcast/.test(l) && l.includes("could not be continued")), fxOf(r, "refused").filter((l) => /broadcast/.test(l)).join(" | "));
  same("refused: still up after 10 s", b("b6").White.on, "true");
  same("refused: cleared after 15 s", SEATED.map((c) => b("b7")[c].on), SEATED.map(() => "false"));
}

// ── 4. "started" with replay: a jump, not a new game (no effects for the next board); the banner says Restoring ──
{
  const cards = {};
  const card = (id, name, ty) => { cards[id] = { n: name, f: "https://example.invalid/" + id + ".jpg", b: "", tl: ty.join(" "), ty }; return id; };
  const bears = Array.from({ length: 5 }, (_, i) => card(`b${i + 1}`, `Bear ${i + 1}`, ["Creature"]));
  const board = (turn, bf, gy, life) => JSON.stringify({ t: "table", turn, step: "main1", active: "Blue", activeTurnNo: turn, priority: "Blue", gameOver: false, winner: null,
    players: [
      { color: "Blue", slot: "player-0", name: "Blue", ai: false, life, status: "playing", pool: {}, poison: 0, energy: 0, cmdDamage: {}, tax: [0], library: 50, handCount: 0, hand: [],
        battlefield: bf.map((id) => ({ s: 1, id, ctl: "Blue", p: "2", t: "2", dmg: 0, ctr: {} })), graveyard: gy.map((id) => ({ s: 1, id, ctl: "Blue" })), exile: [], command: [] },
      { color: "White", slot: "player-1", name: "AI 1", ai: true, life: 40, status: "playing", pool: {}, poison: 0, energy: 0, cmdDamage: {}, tax: [0], library: 50, handCount: 0, hand: null,
        battlefield: [], graveyard: [], exile: [], command: [] }],
    stack: [], cards });
  const STARTED = { t: "started", colors: { "player-0": "Blue", "player-1": "White" }, names: { "player-0": "Blue", "player-1": "AI 1" }, ai: ["White"] };
  const LAST = 'return JSON.encode({ jump = tostring(engineFxLast and engineFxLast.jump), died = engineFxLast and engineFxLast.died or {}, mode = tostring(engineRunningMode) })';
  const pre = lua('engineSounds = {} engineAutoPace.Blue = false engineChat("mtg start ai 1", Player.Blue) return "ok"', "prelude");
  const before = { msg: { t: "table", json: board(7, bears, [], 40) }, frames: 30 };
  const after = { msg: { t: "table", json: board(15, bears.slice(3), bears.slice(0, 3), 31) }, frames: 30 };
  const run = (replay) => simulate({ save, seated: ["Blue"], host: "Blue", steps: [pre, msg(STARTED, "started"), before,
    msg({ ...STARTED, ...(replay === null ? {} : { replay }), ...(replay ? { mode: "standard" } : {}) }, "started again"), lua(BANNER(["Blue"]), "banner"),
    after, lua(LAST, "last")] });
  // (the control: the same two boards with no "started" between them that is a jump would show deaths)
  const control = simulate({ save, seated: ["Blue"], host: "Blue", steps: [pre, msg(STARTED, "started"), before, after, lua(LAST, "last")] });
  const c = json(control, "last");
  ok("started.replay: (control) the same boards with nothing between them show three deaths", !control.errors.length && c.jump !== "true" && c.died && c.died.Blue === 3, `${control.errors[0] || ""} ${valueOf(control, "last")}`);
  const r = run(true);
  ok("started.replay: no script errors", !r.errors.length, r.errors.slice(0, 3).join(" | "));
  const v = json(r, "last");
  ok("started.replay: the next board is a jump, no deaths and no effects", v.jump === "true" && Object.keys(v.died || {}).length === 0, valueOf(r, "last"));
  same("started.replay: the saved game's mode", v.mode, "standard");
  same("started.replay: every seated player is told the saved game is being restored", [json(r, "banner").Blue.on, json(r, "banner").Blue.text], ["true", "Restoring the saved game..."]);
  ok("started.replay: no game-start line or sound from the table", !fxOf(r, "started again").some((l) => /broadcast|MusicPlayer/.test(l) && !/engine mode/i.test(l)), fxOf(r, "started again").filter((l) => /broadcast|MusicPlayer/.test(l)).join(" | "));
  const plain = simulate({ save, seated: ["Blue"], host: "Blue", steps: [pre, msg(STARTED, "started"), lua(BANNER(["Blue"]), "banner")] });
  ok("started without replay: no Restoring banner", json(plain, "banner").Blue.on !== "true", valueOf(plain, "banner"));
}

// ── 5. the host's chat, and the help ──
{
  const r = simulate({ save, seated: ["White", "Blue"], host: "Blue", steps: [
    lua('engineChat("mtg saves", Player.Blue) return "ok"', "saves"),
    lua('engineChat("mtg saves retry 20261213-201502-AbC", Player.Blue) return "ok"', "retry"),
    lua('engineChat("mtg saves continue", Player.Blue) return "ok"', "continue"),
    lua('engineChat("mtg saves discard", Player.Blue) return "ok"', "discard"),
    lua('engineChat("mtg saves continue", Player.White) return "ok"', "not host"),
    lua('engineChat("mtg continue", Player.White) return "ok"', "typed continue"),
    lua('engineChat("mtg discard", Player.Blue) return "ok"', "typed discard"),
    lua('engineChat("mtg discard", Player.White) return "ok"', "typed discard, not host"),
    lua('engineHello(true) return "ok"', "hello"),
  ] });
  ok("chat: no script errors", !r.errors.length, r.errors.slice(0, 3).join(" | "));
  same("chat: mtg saves (host) asks the bridge", sentIn(r, "saves"), [{ t: "saves", color: "Blue", text: "" }]);
  same("chat: mtg saves retry <id> keeps the id as typed", sentIn(r, "retry"), [{ t: "saves", color: "Blue", text: "retry 20261213-201502-AbC" }]);
  same("chat: mtg saves continue / mtg saves discard", [...sentIn(r, "continue"), ...sentIn(r, "discard")], [{ t: "saves", color: "Blue", text: "continue" }, { t: "saves", color: "Blue", text: "discard" }]);
  same("hello: carries the seated colours", (sentIn(r, "hello").find((m) => m.t === "hello") || {}).seated, ["White", "Blue"]);
  ok("chat: not the host: nothing sent, told why (and that mtg continue is theirs)", sentIn(r, "not host").length === 0 && fxOf(r, "not host").some((l) => /Only the host can list or discard saved games .*mtg continue/.test(l)), fxOf(r, "not host").join(" | "));
  // (the bridge's chat line about an offer tells each of its players to type "mtg continue": the vote typed, anyone's)
  same("chat: mtg continue (any player) is that colour's Continue: saves { text continue }", sentIn(r, "typed continue"), [{ t: "saves", color: "White", text: "continue" }]);
  same("chat: mtg discard (host) is mtg saves discard", sentIn(r, "typed discard"), [{ t: "saves", color: "Blue", text: "discard" }]);
  ok("chat: mtg discard, not the host: nothing sent", sentIn(r, "typed discard, not host").length === 0 && fxOf(r, "typed discard, not host").some((l) => /Only the host/.test(l)), fxOf(r, "typed discard, not host").join(" | "));
  ok("help: the mtg help text has the MTG saves line", /" mtg saves \(host\) - the saved games a crash left/.test(COPY), "make-engine-copy.js help");
}

console.log(`${failed ? "FAIL" : "PASS"} test_table_exact_replay_lua: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
