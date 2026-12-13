// Writes the exact-replay journal fixtures (tests/test_exact_replay_bridge.js; docs/exact-replay-spec.md §2.3, §2.4):
// engine journals (.mtgj, "<crc32> <json>" lines) of each kind the bridge's offer must tell apart, and the bridge's
// sidecars for the 4- and 6-seat tables. Run again after changing them:  node tests/fixtures/replay/make-fixtures.js
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const DIR = __dirname;
const BUILD = "eb-test-1";
const line = (o) => { const j = JSON.stringify(o); return `${zlib.crc32(Buffer.from(j, "utf8")).toString(16).padStart(8, "0")} ${j}\n`; };
const header = (id, players, o = {}) => ({ t: "H", v: 1, journalId: id, gameId: id.split("-").slice(2).join("-"), createdAt: "2026-12-01T10:00:00Z",
  engineBuild: o.build || BUILD, replayable: o.replayable ?? true, why: o.why ?? null,
  request: { seed: 12345, players: players.map((name) => ({ name, deck: { cards: [] } })), variant: o.variant || "commander", startingLife: 40 },
  idBase: { "SpellAbility.maxId": 0 }, deckDigest: players.map(() => "0000"), continues: null });
// inputs: [turn, seat, origin?] each
const inputs = (list) => list.map(([turn, seat, origin], n) => ({ t: "I", n, seq: n + 1, turn, phase: "main1", seat, origin: origin || "player", a: { kind: "pass" }, d: "0123456789abcdef", p: {} }));
const PLAYERS4 = ["Red", "White", "Blue", "Yellow"];
const PLAYED = inputs([[1, 0], [1, 1], [2, 1], [3, 2], [4, 3], [5, 0], [6, 1], [7, 2]]);
// The 4-seat table's sidecar: Red, White, Blue people, Yellow a harmless bot; engine seats Red, White, Blue, Yellow
const side4 = (id, savedAt) => ({ savedAt, journalId: id,
  game: { bots: 1, total: 4, playerOrder: ["tts-Red-r1", "tts-White-w1", "tts-Blue-b1", "tts-Yellow-y1"],
    slotNames: { "player-0": "Red", "player-1": "White", "player-2": "Blue", "player-3": "AI 1" },
    slotColor: { "player-0": "Red", "player-1": "White", "player-2": "Blue", "player-3": "Yellow" },
    fromTable: true, roomId: "room-old", deckNames: [], turnOwners: { 7: "player-2" }, friendly: 0, pictures: {},
    seatColors: ["White", "Red", "Yellow", "Blue"], tableSeats: ["White", "Red", "Yellow", "Blue"], journalId: id },
  seats: [{ color: "White", deckId: "neheb_minotaur_commander", username: "tts-White-w1", slot: "player-1", roomId: "room-old", mullsTaken: 0 },
    { color: "Red", deckId: "neheb_minotaur_commander", username: "tts-Red-r1", slot: "player-0", roomId: "room-old", mullsTaken: 1 },
    { color: "Blue", deckId: "neheb_minotaur_commander", username: "tts-Blue-b1", slot: "player-2", roomId: "room-old", mullsTaken: 0 }],
  harmless: [{ color: "Yellow", username: "tts-Yellow-y1", slot: "player-3", roomId: "room-old" }] });
const SIX = ["White", "Brown", "Red", "Yellow", "Teal", "Blue"];
// The 6-seat table's sidecar (Three-Headed Giant): six people, engine seats in the table's order from Brown
const side6 = (id, savedAt) => {
  const order = ["Brown", "Red", "Yellow", "Teal", "Blue", "White"];
  return { savedAt, journalId: id,
    game: { bots: 0, total: 6, playerOrder: order.map((c) => `tts-${c}-x`), slotNames: Object.fromEntries(order.map((c, i) => [`player-${i}`, c])),
      slotColor: Object.fromEntries(order.map((c, i) => [`player-${i}`, c])), fromTable: true, roomId: "room-six", deckNames: [], teamMode: "3hg",
      seatColors: SIX, tableSeats: SIX, journalId: id },
    seats: SIX.map((c) => ({ color: c, deckId: "neheb_minotaur_commander", username: `tts-${c}-x`, slot: `player-${order.indexOf(c)}`, roomId: "room-six", mullsTaken: 0 })) };
};

const files = {};
const journal = (id, records, tail = "") => { files[`${id}.mtgj`] = records.map(line).join("") + tail; };
const sidecar = (id, s) => { files[`${id}.bridge.json`] = JSON.stringify(s); };

// a finished game (no transport tail): never offered
let id = "20261201-100000-finished";
journal(id, [header(id, PLAYERS4), ...PLAYED, { t: "E", n: 8, reason: "gameOver", transportTail: 0 }]);
sidecar(id, side4(id, 1796100000000));
// an open game (the engine went down): offered, turn 7 (with an engine snapshot record, S, which the bridge skips)
id = "20261202-100000-open";
journal(id, [header(id, PLAYERS4), ...PLAYED.slice(0, 7), { t: "S", n: 7, w: 3, v: 1 }, PLAYED[7]]);
sidecar(id, side4(id, 1796200000000));
// a game the relay ended by forfeiting two seats that were away: offered from before them (turn 7, not 9)
id = "20261203-100000-transport";
journal(id, [header(id, PLAYERS4), ...PLAYED, ...inputs([[9, 1, "transport"], [9, 2, "transport"]]).map((r, k) => ({ ...r, n: 8 + k })), { t: "E", n: 10, reason: "gameOver", transportTail: 2 }]);
sidecar(id, side4(id, 1796300000000));
// an engine error at input 5: offered from just before it (turn 4)
id = "20261204-100000-engineerror";
journal(id, [header(id, PLAYERS4), ...PLAYED, { t: "E", n: 5, reason: "engineError" }]);
sidecar(id, side4(id, 1796400000000));
// a game with a Forge AI seat: the header says so, no inputs
id = "20261205-100000-ai";
journal(id, [header(id, PLAYERS4, { replayable: false, why: "ai" })]);
sidecar(id, side4(id, 1796500000000));
// another engine build's
id = "20261206-100000-otherbuild";
journal(id, [header(id, PLAYERS4, { build: "eb-old" }), ...PLAYED]);
sidecar(id, side4(id, 1796600000000));
// a torn last write: read to the last whole line (turn 6)
id = "20261207-100000-torn";
journal(id, [header(id, PLAYERS4), ...PLAYED.slice(0, 7)], line(PLAYED[7]).slice(0, 40));
sidecar(id, side4(id, 1796700000000));
// a CRC broken in the middle (input 4): read to the line before it (turn 3)
id = "20261208-100000-badcrc";
{
  const recs = [header(id, PLAYERS4), ...PLAYED].map(line);
  recs[5] = recs[5].replace(/^[0-9a-f]{8}/, "deadbeef");
  files[`${id}.mtgj`] = recs.join("");
}
sidecar(id, side4(id, 1796800000000));
// the 6-seat table's open game
id = "20261209-100000-six";
journal(id, [header(id, ["Brown", "Red", "Yellow", "Teal", "Blue", "White"], { variant: "3hg" }), ...inputs([[1, 0], [2, 1], [3, 2], [4, 3]])]);
sidecar(id, side6(id, 1796900000000));
// an open game the bridge has no sidecar for (a replay's new journal cut off mid-replay): not offered
id = "20261210-100000-nosidecar";
journal(id, [header(id, PLAYERS4), ...PLAYED]);

for (const f of fs.readdirSync(DIR)) if (/\.(mtgj|json)$/.test(f)) fs.unlinkSync(path.join(DIR, f));
for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(DIR, name), text);
console.log(`wrote ${Object.keys(files).length} fixtures`);
