// A player's token and back pictures ("mtg art token|back") are kept in a file by Steam ID and come back after a
// bridge restart (bridge.js loadSavedArt / saveArt); "mtg art token A <link>; B <link>" sets several at once.
//   node tests/test_bridge_token_art_saved.js
const fs = require("fs");
const os = require("os");
const path = require("path");
const realWrite = fs.writeFileSync; // (the harness stubs writes; the art file is let through)
const harness = require("./bridge-harness");

let failed = 0, passed = 0;
const ok = (name, cond, why) => { if (cond) passed++; else { failed++; process.stdout.write(`FAIL ${name}${why ? `: ${why}` : ""}\n`); } };
const same = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
const clone = (x) => JSON.parse(JSON.stringify(x));
const D2 = require("./golden/fixtures/dump2.json");

const BIRD = "https://cards.scryfall.io/large/front/e/0/e0796ccd-b8ba-49c9-b76b-4fce55c242dc.jpg?1";
const SOLDIER = "https://cards.scryfall.io/large/front/3/7/37da5b54-ec55-46e3-9f0b-565cbbe1ac7a.jpg?1";
const ANNE = "76561190000000001", BEN = "76561190000000002";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mtg-token-art-"));
const FILE = path.join(dir, "token-art.json");

function game(h) {
  const seat = new h.B.Seat("Blue", "neheb_minotaur_commander");
  seat.slot = "player-0";
  seat.board = { state: clone(D2.board), fingerprint: null };
  h.B._setGame({ seats: new Map([["Blue", seat]]), bots: 1, total: 2, playerOrder: ["tts-Blue-ab12", "self-hosted-node-77-bot"],
    slotNames: { "player-0": "Blue", "player-1": "AI 1" }, slotColor: { "player-0": "Blue", "player-1": "Red" },
    started: true, closing: false, fromTable: true, sentStatic: {}, sentZones: {} });
}
const token = (id, name) => ({ id, identity: { name, isToken: true }, types: ["Creature"], subtypes: [name], colors: ["W"], power: 1, toughness: 1, controllerId: "player-0", ownerId: "player-0" });
const art = async (h, color, text, steam) => { h.B.onTTS({ t: "artset", color, text, ...(steam ? { steam } : {}) }); await h.flush(); };
const face = (h, id, name) => h.B.tableCard(token(id, name)).f;
const run = async (fn) => { process.env.MTG_TOKEN_ART = FILE; const h = harness.load({}); const stub = fs.writeFileSync; fs.writeFileSync = (p, d, ...a) => (String(p).startsWith(FILE) ? realWrite(p, d, ...a) : stub(p, d, ...a)); try { return await fn(h); } finally { harness.restore(); delete process.env.MTG_TOKEN_ART; } };

(async () => {
  ok("no file at first", !fs.existsSync(FILE));
  // the first bridge: Anne sets two tokens in one line
  await run(async (h) => {
    game(h);
    await art(h, "Blue", `token Bird ${BIRD}; Soldier ${SOLDIER};`, ANNE);
    same("several at once: Bird", face(h, "engine-card-801", "Bird"), BIRD);
    same("several at once: Soldier", face(h, "engine-card-802", "Soldier"), SOLDIER);
  });
  const saved = fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, "utf8")) : {};
  same("the file holds her two, by Steam ID", Object.keys(saved[`steam:${ANNE}`]?.tokens || {}).sort(), ["bird", "soldier"]);
  ok("the file holds no seat-keyed entries", Object.keys(saved).every((k) => k.startsWith("steam:")), Object.keys(saved).join());
  // a second bridge (a restart): her pictures are back when her Steam ID is seen; Ben's tokens are not hers
  await run(async (h) => {
    game(h);
    h.B.onTTS({ t: "start", json: JSON.stringify({ seats: ["Blue"], bots: 1, steam: { Blue: ANNE } }) });
    await h.flush();
    game(h);
    same("after a restart: Anne's Bird picture is back", face(h, "engine-card-803", "Bird"), BIRD);
    h.B.onTTS({ t: "start", json: JSON.stringify({ seats: ["Blue"], bots: 1, steam: { Blue: BEN } }) });
    await h.flush();
    game(h);
    ok("after a restart: Ben doesn't wear Anne's picture", face(h, "engine-card-804", "Bird") !== BIRD, face(h, "engine-card-804", "Bird"));
    // clearing is kept too
    await art(h, "Blue", "token clear", ANNE);
  });
  same("clear is saved", JSON.parse(fs.readFileSync(FILE, "utf8")), {});
  // a damaged / edited file: bad links and keys skipped, nothing thrown
  fs.writeFileSync(FILE, JSON.stringify({ [`steam:${ANNE}`]: { tokens: { bird: BIRD, evil: "javascript:alert(1)", http: "http://example.com/a.png" }, backs: {}, names: { bird: "Bird" } }, "seat:Blue": { tokens: { bird: BIRD }, backs: {}, names: {} }, junk: 5 }));
  await run(async (h) => {
    game(h);
    h.B.onTTS({ t: "start", json: JSON.stringify({ seats: ["Blue"], bots: 1, steam: { Blue: ANNE } }) });
    await h.flush();
    game(h);
    same("a bad link in the file is skipped, the good one kept", face(h, "engine-card-805", "Bird"), BIRD);
    ok("a bad link in the file isn't used", face(h, "engine-card-806", "Evil") !== "javascript:alert(1)");
  });
  fs.writeFileSync(FILE, "not json {");
  await run(async (h) => { ok("a damaged file doesn't stop the bridge", !!h.B); });
  fs.rmSync(dir, { recursive: true, force: true });
  process.stdout.write(`${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
