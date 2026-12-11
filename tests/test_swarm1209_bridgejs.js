// The 2026-12-09 swarm's bridge.js fixes (group bridgejs): each one a check that goes red when the fix is taken out.
//   node tests/test_swarm1209_bridgejs.js
const harness = require("./bridge-harness");
let failed = 0, passed = 0;
const ok = (name, cond, why) => { if (cond) passed++; else { failed++; process.stdout.write(`FAIL ${name}${why ? `: ${why}` : ""}\n`); } };
const same = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
const clone = (x) => JSON.parse(JSON.stringify(x));
const D2 = require("./golden/fixtures/dump2.json");
const chats = (h) => h.effects.filter((e) => e.tts?.t === "chat").map((e) => e.tts.text);
const responses = (h) => h.effects.map((e) => e.relay).filter(Boolean).filter((r) => r.state?.kind === "response").map((r) => r.state.action?.output ?? r.state.action);
const run = async (fn) => { const h = harness.load(); try { return await fn(h); } finally { harness.restore(); } };

function started(h, extra = {}) {
  const seat = new h.B.Seat("Blue", "neheb_minotaur_commander");
  seat.slot = "player-0";
  seat.board = { state: clone(D2.board), fingerprint: null };
  Object.assign(seat.board.state.gameView, { stack: [] });
  h.B._setGame({ seats: new Map([["Blue", seat]]), bots: 1, total: 2, playerOrder: [], slotNames: { "player-0": "Blue", "player-1": "AI 1" },
    slotColor: { "player-0": "Blue", "player-1": "White" }, started: true, closing: false, fromTable: true, sentStatic: {}, sentZones: {}, ...extra });
  return seat;
}

(async () => {
  // c07-2: "colorless" is no plural: the restriction line about colorless spells applies to a colorless card only
  await run(async (h) => {
    const colored = { types: ["Creature"], color: "R" }, plain = { types: ["Artifact"], color: "" };
    same("describesCard: colorless words, a red card", h.B._describesCard("colorless", colored), false);
    same("describesCard: colorless words, a colorless card", h.B._describesCard("colorless", plain), true);
  });
  // c05-1: the attack-tax sum accepts its own output (a mixed mana-and-life tax paid by two attackers)
  await run(async (h) => {
    same("attackCostSum: two attackers' '{2} and 2 life'", h.B._attackCostSum(["{2} and 2 life", "{2} and 2 life"]), "{4} and 4 life");
    same("attackCostSum: raw parts as before", h.B._attackCostSum(["{2}", "3 life", "{1}{W}"]), "{3}{W} and 3 life");
  });
  // c08-2: one meaning of "a game is on": started and not over
  await run(async (h) => {
    same("gameIsOn: no game", h.B._gameIsOn(), false);
    started(h);
    same("gameIsOn: running", h.B._gameIsOn(), true);
    h.B._getGame().over = true;
    same("gameIsOn: a finished game left on the table is not one", h.B._gameIsOn(), false);
  });
  // c08-7: "mtg hand Off" is the keyword, not a card name
  await run(async (h) => {
    h.B.setDebugTools(true);
    started(h);
    h.B.onTTS({ t: "hand", json: JSON.stringify({ color: "Blue", text: "Lightning Bolt" }) }); await h.flush();
    same("hand: a card is waiting", h.B.toolsState().hand.seats.find((s) => s.color === "Blue").waiting, ["Lightning Bolt"]);
    h.B.onTTS({ t: "hand", json: JSON.stringify({ color: "Blue", text: "Off" }) }); await h.flush();
    same("hand: 'Off' (capitalised) clears it", h.B.toolsState().hand.seats.find((s) => s.color === "Blue").waiting, null);
  });
  // c07-1: a blocker picked on two attackers is declared on both (one assignment per picked pair)
  await run(async (h) => {
    const seat = started(h);
    h.B.onPrompt(seat, { promptId: 901, decidingPlayerId: "player-0", input: { type: "chooseBlockers", availableBlockerIds: ["engine-card-31"],
      attackers: [{ attackerId: "engine-card-29", minBlockers: 1, validBlockerIds: ["engine-card-31"] }, { attackerId: "engine-card-30", minBlockers: 1, validBlockerIds: ["engine-card-31"] }] } });
    await h.flush();
    h.B.onTTS({ t: "answer", json: JSON.stringify({ color: "Blue", promptId: 901, choice: ["engine-card-31|engine-card-29", "engine-card-31|engine-card-30"] }) }); await h.flush();
    const out = responses(h).find((o) => o?.type === "declareBlockers");
    same("blockers: both pairs declared", out?.assignments, [{ blockerId: "engine-card-31", attackerId: "engine-card-29" }, { blockerId: "engine-card-31", attackerId: "engine-card-30" }]);
  });
  // c07-3: a new timer setting does not lift a pause
  await run(async (h) => {
    started(h);
    h.B._getGame().timer = { on: true, seconds: 60, paused: true };
    h.B.onTTS({ t: "timer", json: JSON.stringify({ on: true, seconds: 90 }) }); await h.flush();
    same("timer: still paused after a new setting", h.B._getGame().timer.paused, true);
    h.B.onTTS({ t: "timer", json: JSON.stringify({ pause: false }) }); await h.flush();
    same("timer: resume lifts it", !!h.B._getGame().timer.paused, false);
  });
  // c03-1: the roll sentence only when no first player was named
  await run(async (h) => {
    const seat = started(h), g = h.B._getGame();
    seat.username = "blue-user"; g.started = false; g.colorOfUser = {};
    g.seatColors = ["Blue", "White"]; g.firstNamed = true;
    h.B.onGameStarted({ player_order: ["blue-user", "bot-77"], starting_life: 40, game_id: "g1" }); await h.flush();
    ok("first named: no dice-roll sentence", !chats(h).some((t) => /dice roll/.test(t)), JSON.stringify(chats(h)));
    g.firstNamed = false; g.started = false;
    h.B.onGameStarted({ player_order: ["blue-user", "bot-77"], starting_life: 40, game_id: "g1" }); await h.flush();
    ok("first not named: the dice-roll sentence", chats(h).some((t) => /dice roll/.test(t)), JSON.stringify(chats(h)));
  });
  // c03-3: four copies of one card with the same custom link are one picture, not four entries
  // (Dragon's Approach, a red card any number of copies of which a deck may hold, in place of four Sol Rings, and the deck
  // padded to 100 by Mountains with no picture: Casual Commander blocks a second Sol Ring and a deck that isn't 100 since
  // 2026-12-10)
  await run(async (h) => {
    const SOL = "https://i.imgur.com/MySolRing.png";
    const lib = [...[1, 2, 3, 4].map(() => ({ n: "Dragon's Approach", f: SOL })), ...Array.from({ length: 95 }, () => ({ n: "Mountain", f: null }))];
    h.B.onTTS({ t: "decks", json: JSON.stringify({ seats: { Blue: { deckName: "Art", commander: [{ n: "Neheb, the Eternal", f: "https://img.klrmngr.com/display/front/4/4/44444444-0000-0000-0000-000000000004.webp" }], library: lib } } }) }); await h.flush();
    const imgs = h.B._readyDecks.Blue?.images?.["Dragon's Approach"] || [];
    same("custom art: four copies, one entry", imgs.filter((i) => i.face === SOL).length, 1);
  });
  // 'Until my turn' stops only in a LATER turn than the one it was set in, and only in the player's own
  await run(async (h) => {
    const gv = (turn, active) => ({ turn, step: 'upkeep', activePlayerId: active });
    const skip = { phase: 'mine', turn: 3, step: 'main1' };
    same('skip mine: same turn, own', h.B._skipStopsHere(skip, gv(3, 'player-0'), 'player-0'), false);
    same('skip mine: later turn, other player', h.B._skipStopsHere(skip, gv(4, 'player-1'), 'player-0'), false);
    same('skip mine: later turn, own', h.B._skipStopsHere(skip, gv(5, 'player-0'), 'player-0'), true);
  });
  // c08-3: a custom-bans request that throws still gets the tab an answer
  await run(async (h) => {
    h.B._customBans.handle = async () => { throw new Error("disk full"); };
    await h.B._onCustomBans({ t: "custombans", color: "Blue", host: true }); await h.flush();
    ok("custom bans: said it failed", chats(h).some((t) => t.includes("Custom bans: that failed (disk full)")), JSON.stringify(chats(h)));
    ok("custom bans: the tab is answered", h.effects.some((e) => e.tts?.t === "customBans" && /disk full/.test(e.tts.said || "")), "no customBans reply");
  });

  process.stdout.write(`${failed ? "FAILED" : "PASSED"}: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log(`FAIL crashed: ${e && e.stack}`); process.exit(1); });
