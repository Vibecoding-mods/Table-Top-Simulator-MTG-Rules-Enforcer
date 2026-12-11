// What upstream Forge 2026-12 (the up1209 port, tmp/eb-up-REBASE-NOTES.md) asks or sends that the bridge must answer:
// - chooseStartingPlayer: the roll's winner is asked who starts; the winner plays (the table's rule), or a game stalls
// - a foretell and a suspend arrive as a "cast" with a mode: the log says "foretells a card" / "suspends", never "casts <the card>"
//   node tests/test_bridge_upstream_prompts.js
const harness = require("./bridge-harness");
let failed = 0, passed = 0;
const ok = (name, cond, why) => { if (cond) passed++; else { failed++; process.stdout.write(`FAIL ${name}${why ? `: ${why}` : ""}\n`); } };
const same = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
const clone = (x) => JSON.parse(JSON.stringify(x));
const D2 = require("./golden/fixtures/dump2.json");
const responses = (h) => h.effects.map((e) => e.relay).filter(Boolean).filter((r) => r.state?.kind === "response").map((r) => r.state.action?.output ?? r.state.action);
const run = async (fn) => { const h = harness.load(); try { return await fn(h); } finally { harness.restore(); } };

function started(h, slot = "player-1") {
  const seat = new h.B.Seat("Blue", "neheb_minotaur_commander");
  seat.slot = slot;
  seat.board = { state: clone(D2.board), fingerprint: null };
  Object.assign(seat.board.state.gameView, { stack: [] });
  h.B._setGame({ seats: new Map([["Blue", seat]]), bots: 1, total: 2, playerOrder: [], slotNames: { "player-0": "AI 1", "player-1": "Blue" },
    slotColor: { "player-0": "White", "player-1": "Blue" }, started: true, closing: false, fromTable: true, sentStatic: {}, sentZones: {} });
  return seat;
}
const startQ = (ids, promptId = 901) => ({ promptId, decidingPlayerId: "player-1", input: { type: "chooseStartingPlayer", playerIds: ids } });

(async () => {
  // the roll's winner (this seat, not first in the list) plays
  await run(async (h) => {
    const seat = started(h);
    h.B.onPrompt(seat, startQ(["player-0", "player-1"])); await h.flush();
    same("chooseStartingPlayer: the asking seat (the roll's winner) goes first", responses(h), [{ type: "chooseStartingPlayerDecision", playerId: "player-1" }]);
  });
  // a list without the asker (no seat yet): the first one, and still an answer
  await run(async (h) => {
    const seat = started(h, "player-5");
    h.B.onPrompt(seat, startQ(["player-0", "player-1"])); await h.flush();
    same("chooseStartingPlayer: an asker not in the list answers the first player, not nothing", responses(h), [{ type: "chooseStartingPlayerDecision", playerId: "player-0" }]);
  });
  // a harmless (away) seat answers it too
  await run(async (h) => {
    same("harmlessAnswer: chooseStartingPlayer", h.B.harmlessAnswer({ type: "chooseStartingPlayer", playerIds: ["player-2", "player-0"] }), { type: "chooseStartingPlayerDecision", playerId: "player-2" });
    same("harmlessAnswer: chooseStartingPlayer with no players has no answer", h.B.harmlessAnswer({ type: "chooseStartingPlayer", playerIds: [] }), null);
  });
  // a foretell and a suspend as upstream sends them: type cast, a mode, "Activate <card>"
  const playOf = (h, act, name) => { const seat = started(h); h.B.notePlay(seat, act, name, 0); return h.B._getGame().pendingPlays.slice(-1)[0]; };
  await run(async (h) => {
    const p = playOf(h, { type: "cast", cardId: "engine-card-777", label: "Activate Saw It Coming", mode: { type: "foretellExile" } }, "Saw It Coming");
    same("notePlay: an upstream foretell is a foretell (said \"foretells a card\", the card unnamed)", p?.kind, "foretell");
  });
  await run(async (h) => {
    const p = playOf(h, { type: "cast", cardId: "engine-card-778", label: "Activate Rift Bolt", mode: { type: "alternative", cost: "SUSPEND" } }, "Rift Bolt");
    same("notePlay: an upstream suspend is a suspend", p?.kind, "suspend");
  });
  // controls: a plain cast and another alternative cast stay casts
  await run(async (h) => {
    same("notePlay: a plain cast stays a cast", playOf(h, { type: "cast", cardId: "engine-card-779", label: "Cast Lightning Bolt" }, "Lightning Bolt")?.kind, "cast");
    const fb = playOf(h, { type: "cast", cardId: "engine-card-780", label: "Cast Faithless Looting", mode: { type: "alternative", cost: "flashback" } }, "Faithless Looting");
    same("notePlay: a flashback cast stays a cast (flashback)", [fb?.kind, fb?.name], ["cast", "Faithless Looting (flashback)"]);
    same("notePlay: the old engine's foretell (an ability) is still a foretell", playOf(h, { type: "activateAbility", cardId: "engine-card-781", label: "Foretell" }, "Saw It Coming")?.kind, "foretell");
  });
  console.log(failed ? `FAIL test_bridge_upstream_prompts: ${failed} failed, ${passed} passed` : `PASS test_bridge_upstream_prompts: ${passed} passed, 0 failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log(`FAIL test_bridge_upstream_prompts: crashed: ${e.stack}`); process.exit(1); });
