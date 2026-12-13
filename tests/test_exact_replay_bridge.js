// Exact replay, the bridge's side (docs/exact-replay-spec.md §2, §4, package B): the engine's journals read (CRC lines,
// torn tail), which saved game is offered and why the others aren't, the rotation, the vote, the seats rebuilt from the
// sidecar and started in the saved seat order (replayGame, then StartGame), and the node's replay events as table
// messages: progress, done (one resend, no new-game effects), refused (one line, no generic "game ended" or "engine
// stopped" after it). The engine side is faked: relay frames delivered to the seats' sockets (tests/bridge-harness.js).
// The table messages of a scripted run are compared with tests/golden/exact_replay_messages.json (--capture writes it).
//   node tests/test_exact_replay_bridge.js [--capture]
const fs = require("fs");
const os = require("os");
const path = require("path");
const harness = require("./bridge-harness");

const FIX = path.join(__dirname, "fixtures", "replay");
const GOLDEN = path.join(__dirname, "golden", "exact_replay_messages.json");
const BUILD = "eb-test-1";
const DAY = 24 * 3600 * 1000;
const NOW = 1792500000000; // (the harness's frozen clock: a file's age is counted from it)
const OPEN = "20261202-100000-open";
const NEW_ID = "20261213-120000-new";
const SIX = ["White", "Brown", "Red", "Yellow", "Teal", "Blue"];
const capture = process.argv.includes("--capture");

let failed = 0, passed = 0;
const ok = (name, cond, why) => { if (cond) passed++; else { failed++; process.stdout.write(`FAIL ${name}${why !== undefined ? `: ${String(why).slice(0, 500)}` : ""}\n`); } };
const same = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
const frame = (ws, msg) => ws.emit("message", JSON.stringify(msg));
const tts = (h, from = 0) => h.effects.slice(from).filter((e) => e.tts).map((e) => e.tts);
const chats = (h, from = 0) => tts(h, from).filter((m) => m.t === "chat").map((m) => m.text);
const relay = (h, from = 0) => h.effects.slice(from).filter((e) => e.relay).map((e) => e.relay);
const kinds = (h, t, from = 0) => tts(h, from).filter((m) => m.t === t);

// the real file writes, before the harness stubs them: the journal folder's files are real (a later scan reads them)
const realFs = { writeFile: fs.writeFile, writeFileSync: fs.writeFileSync, rename: fs.rename, unlink: fs.unlink, mkdir: fs.mkdir };
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "mtg-replay-test-"));
process.once("exit", () => { try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* best effort */ } });
let dirs = 0;
// a journal folder holding these fixtures; ages: id -> days old (the journal's mtime)
function journalDir(ids, ages = {}) {
  const d = path.join(ROOT, `j${++dirs}`);
  fs.mkdirSync(d);
  for (const id of ids) for (const ext of [".mtgj", ".bridge.json"]) {
    const src = path.join(FIX, `${id}${ext}`);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(d, `${id}${ext}`));
  }
  for (const [id, days] of Object.entries(ages)) { const t = new Date(NOW - days * DAY); fs.utimesSync(path.join(d, `${id}.mtgj`), t, t); }
  return d;
}
function load(dir) {
  const h = harness.load();
  Object.assign(h.B._saves, { dir, build: () => BUILD, offer: null, seated: null });
  const inDir = (p) => path.resolve(String(p)).startsWith(dir);
  const stub = { writeFile: fs.writeFile, writeFileSync: fs.writeFileSync, rename: fs.rename, unlink: fs.unlink, mkdir: fs.mkdir };
  fs.writeFile = (p, ...a) => (inDir(p) ? realFs.writeFile(p, ...a) : stub.writeFile(p, ...a));
  fs.writeFileSync = (p, ...a) => (inDir(p) ? realFs.writeFileSync(p, ...a) : stub.writeFileSync(p, ...a));
  fs.rename = (p, q, cb) => (inDir(p) ? realFs.rename(p, q, cb) : stub.rename(p, q, cb));
  fs.unlink = (p, cb) => (inDir(p) ? realFs.unlink(p, cb) : stub.unlink(p, cb));
  fs.mkdir = (p, o, cb) => (inDir(p) ? realFs.mkdir(p, o, cb) : stub.mkdir(p, o, cb));
  return h;
}
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };
const closedOf = (dir, id) => readJson(path.join(dir, `${id}.closed.json`));
// real file I/O done through callbacks (the sidecar's write and rename)
const say = async (h, m) => { h.B.onTTS(m); await h.settle(); };
async function ioSettle() { for (let k = 0; k < 5; k++) await new Promise((r) => require("timers").setTimeout(r, 20)); }

// A replay set up through the vote and driven on the fake relay up to GameStarted. Returns the seats' sockets by colour.
async function toStarted(h, { seated = ["White", "Red", "Blue"] } = {}) {
  await say(h, { t: "hello", seated });
  for (const c of seated) await say(h, { t: "saveVote", color: c, id: OPEN, accept: true });
  await h.settle();
  const g = h.B._getGame();
  const sock = {};
  for (const s of g.seats.values()) {
    const ws = s.ws;
    sock[s.color] = ws;
    ws.emit("open");
    frame(ws, { type: "AuthResult", success: true });
    frame(ws, { type: "RoomList", rooms: [{ room_name: "tts-commander", status: "Lobby", room_id: "room-new" }] });
  }
  const users = ["tts-Red-r1", "tts-White-w1", "tts-Blue-b1", "tts-Yellow-y1"];
  const room = { room_id: "room-new", status: "Lobby", format: "Any", max_players: 4, players: users.map((u) => ({ username: u, ready: true, connected: true, is_bot: false })) };
  for (const ws of Object.values(sock)) frame(ws, { type: "RoomUpdate", room });
  for (const s of g.harmless || []) { s.ws.emit("open"); frame(s.ws, { type: "AuthResult", success: true }); frame(s.ws, { type: "RoomList", rooms: [{ room_name: "tts-commander", status: "Lobby", room_id: "room-new" }] }); frame(s.ws, { type: "RoomUpdate", room }); sock.Yellow = s.ws; }
  await h.settle();
  const mark = h.effects.length;
  for (const ws of Object.values(sock)) frame(ws, { type: "GameStarted", player_order: users, game_id: "g-replay", starting_life: 40 });
  await h.settle();
  return { sock, mark, users };
}
const display = (sock, event) => { for (const c of ["White", "Red", "Blue"]) frame(sock[c], { type: "StateUpdate", state: { kind: "display", event } }); };

(async () => {
  const golden = [];
  // ── 1. reading the journals ──
  {
    const h = load(journalDir([]));
    const B = h.B;
    same("crc: the IEEE CRC-32 of the JSON, 8 lowercase hex", B.crc32hex("abc"), "352441c2");
    const torn = B.readJournalText(fs.readFileSync(path.join(FIX, "20261207-100000-torn.mtgj"), "utf8"));
    ok("read: a torn last line ends the file there", torn.torn && torn.records.length === 8, `${torn.torn} ${torn.records.length}`);
    const bad = B.readJournalText(fs.readFileSync(path.join(FIX, "20261208-100000-badcrc.mtgj"), "utf8"));
    ok("read: a bad CRC in the middle ends the file at the line before", bad.torn && bad.records.length === 5 && bad.records.at(-1).n === 3, `${bad.torn} ${bad.records.length}`);
    const crlf = B.readJournalText(fs.readFileSync(path.join(FIX, `${OPEN}.mtgj`), "utf8").replace(/\n/g, "\r\n"));
    ok("read: CRLF line ends read the same", !crlf.torn && crlf.records.length === 9, `${crlf.torn} ${crlf.records.length}`);
    const tr = B.journalFacts(fs.readFileSync(path.join(FIX, "20261203-100000-transport.mtgj"), "utf8"));
    same("facts: a transport tail is dropped (turn shown before it)", [tr.turn, tr.transportTail, tr.inputs], [7, 2, 8]);
    const ee = B.journalFacts(fs.readFileSync(path.join(FIX, "20261204-100000-engineerror.mtgj"), "utf8"));
    same("facts: an engine error's input and after are dropped", [ee.turn, ee.step, ee.inputs], [4, 4, 5]);
    harness.restore();
  }
  // ── 2. offer choice and reasons ──
  {
    const all = fs.readdirSync(FIX).filter((f) => f.endsWith(".mtgj")).map((f) => f.slice(0, -5));
    const dir = journalDir(all);
    realFs.writeFileSync(path.join(dir, "20261206-100000-otherbuild.closed.json"), "{}"); // (overwritten below: a closed one)
    fs.copyFileSync(path.join(FIX, `${OPEN}.mtgj`), path.join(dir, "20261211-100000-closed.mtgj"));
    fs.copyFileSync(path.join(FIX, `${OPEN}.bridge.json`), path.join(dir, "20261211-100000-closed.bridge.json"));
    realFs.writeFileSync(path.join(dir, "20261211-100000-closed.closed.json"), JSON.stringify({ at: "x", why: "discarded" }));
    fs.unlinkSync(path.join(dir, "20261206-100000-otherbuild.closed.json"));
    // (a sidecar with a Forge AI player: the harmless bot's entry gone, its colour is no seat the bridge plays)
    const ai = readJson(path.join(FIX, `${OPEN}.bridge.json`)); delete ai.harmless;
    fs.copyFileSync(path.join(FIX, `${OPEN}.mtgj`), path.join(dir, "20261212-100000-forgeai.mtgj"));
    realFs.writeFileSync(path.join(dir, "20261212-100000-forgeai.bridge.json"), JSON.stringify(ai));
    const h = load(dir);
    const by = Object.fromEntries(h.B.scanSaves().map((e) => [e.id, e]));
    const why = (id) => by[id]?.why;
    same("offer: an open game is offered, its last turn shown", [by[OPEN]?.offer, by[OPEN]?.facts?.turn], [true, 7]);
    same("offer: a finished game is not (the game finished)", why("20261201-100000-finished"), "the game finished");
    same("offer: a gameOver with a transport tail is", [by["20261203-100000-transport"]?.offer, by["20261203-100000-transport"]?.facts?.turn], [true, 7]);
    same("offer: an engine error is, from before it", [by["20261204-100000-engineerror"]?.offer, by["20261204-100000-engineerror"]?.facts?.turn], [true, 4]);
    same("offer: a game with Forge AI seats is not (header)", why("20261205-100000-ai"), "it has Forge AI seats");
    same("offer: a game with Forge AI seats is not (sidecar)", why("20261212-100000-forgeai"), "it has Forge AI seats");
    same("offer: another engine build's is not", why("20261206-100000-otherbuild"), "the engine was updated since this game was saved (saved with eb-old, now eb-test-1)");
    same("offer: a closed one is not", why("20261211-100000-closed"), "closed (discarded)");
    same("offer: a torn journal is, to its last whole line", [by["20261207-100000-torn"]?.offer, by["20261207-100000-torn"]?.facts?.turn], [true, 6]);
    same("offer: a bad CRC journal is, to the line before", [by["20261208-100000-badcrc"]?.offer, by["20261208-100000-badcrc"]?.facts?.turn], [true, 3]);
    same("offer: a 6-seat table's game is not on the 4-seat table", why("20261209-100000-six"), "it was saved on the 6-seat table");
    same("offer: a journal with no sidecar is not", why("20261210-100000-nosidecar"), "the bridge has no table snapshot for it");
    // the "mtg saves" list says why
    const m0 = h.effects.length;
    await say(h, { t: "saves", color: "White", text: "" });
    const list = chats(h, m0).join("\n");
    ok("mtg saves: lists each with why it isn't offered", list.includes("20261206-100000-otherbuild: turn 7, not offered: the engine was updated") && list.includes(`${OPEN}: turn 7, can be continued`), list);
    harness.restore();
  }
  {
    // the newest that can be continued; newer ones that can't are skipped
    const dir = journalDir([OPEN, "20261201-100000-finished", "20261205-100000-ai", "20261206-100000-otherbuild", "20261210-100000-nosidecar"]);
    const h = load(dir);
    const m0 = h.effects.length;
    await say(h, { t: "hello", seated: ["White", "Red", "Blue"] });
    const offers = kinds(h, "saveOffer", m0);
    same("offer: the newest that can be continued, sent on hello", offers.map((o) => o.id), [OPEN]);
    same("offer: the message (saveOffer)", offers[0], { t: "saveOffer", id: OPEN, turn: 7, savedAt: new Date(1796200000000).toISOString(), mode: "commander",
      seats: [{ color: "White", name: "White" }, { color: "Red", name: "Red" }, { color: "Blue", name: "Blue" }], waiting: ["White", "Red", "Blue"], accepted: [], note: null });
    golden.push(["offer", offers[0]]);
    await say(h, { t: "hello", again: true, seated: ["White", "Red", "Blue"] });
    same("offer: a second hello sends the same offer again", kinds(h, "saveOffer", m0).map((o) => o.id), [OPEN, OPEN]);
    harness.restore();
  }
  {
    const dir = journalDir(["20261204-100000-engineerror"]);
    const h = load(dir);
    await say(h, { t: "hello" });
    const o = kinds(h, "saveOffer")[0];
    same("offer: an engine error's says from before it", [o?.turn, o?.note], [4, "From just before the engine's error."]);
    harness.restore();
  }
  {
    const dir = journalDir(["20261209-100000-six"]);
    const h = load(dir);
    await say(h, { t: "hello", tableSeats: SIX });
    const o = kinds(h, "saveOffer")[0];
    same("offer: the 6-seat table's game on the 6-seat table", [o?.id, o?.seats?.map((s) => s.color)], ["20261209-100000-six", SIX]);
    harness.restore();
  }
  {
    // no journal folder at all: nothing said, nothing logged
    const h = load(path.join(ROOT, "none"));
    const m0 = h.effects.length;
    await say(h, { t: "hello" });
    ok("offer: no folder, no offer and no saves log line", !kinds(h, "saveOffer", m0).length && !h.effects.slice(m0).some((e) => e.log && /saves/.test(e.log)), JSON.stringify(h.effects.slice(m0)).slice(0, 300));
    harness.restore();
  }
  // ── 3. rotation ──
  {
    const dir = journalDir([OPEN, "20261201-100000-finished", "20261204-100000-engineerror"], { [OPEN]: 30, "20261201-100000-finished": 15, "20261204-100000-engineerror": 20 });
    const young = "20261201-110000-finished";
    fs.copyFileSync(path.join(FIX, "20261201-100000-finished.mtgj"), path.join(dir, `${young}.mtgj`));
    const h = load(dir);
    h.B.offerSaves("test");
    const left = fs.readdirSync(dir).sort();
    ok("rotation: an open journal 30 days old is kept", left.includes(`${OPEN}.mtgj`) && left.includes(`${OPEN}.bridge.json`), left.join(" "));
    ok("rotation: an engine error's journal 20 days old is kept", left.includes("20261204-100000-engineerror.mtgj"), left.join(" "));
    ok("rotation: a finished journal 15 days old goes, with its sidecar", !left.some((f) => f.startsWith("20261201-100000-finished")), left.join(" "));
    ok("rotation: a finished journal of today stays", left.includes(`${young}.mtgj`), left.join(" "));
    harness.restore();
  }
  {
    const dir = journalDir([OPEN]);
    for (let k = 0; k < 52; k++) {
      const id = `20261101-${String(100000 + k)}-done`;
      fs.copyFileSync(path.join(FIX, "20261201-100000-finished.mtgj"), path.join(dir, `${id}.mtgj`));
      const t = new Date(NOW - (60 - k) * 60000); fs.utimesSync(path.join(dir, `${id}.mtgj`), t, t);
    }
    const old = new Date(NOW - 5 * DAY); fs.utimesSync(path.join(dir, `${OPEN}.mtgj`), old, old);
    const h = load(dir);
    h.B.offerSaves("test");
    const left = fs.readdirSync(dir).filter((f) => f.endsWith(".mtgj"));
    ok("rotation: at most 50 journals, the oldest finished first, the open one kept", left.length === 50 && left.includes(`${OPEN}.mtgj`) && !left.includes("20261101-100000-done.mtgj") && !left.includes("20261101-100001-done.mtgj") && !left.includes("20261101-100002-done.mtgj"), `${left.length}: ${left.slice(0, 3).join(" ")}`);
    harness.restore();
  }
  // ── 4. seat mapping ──
  {
    const h = load(journalDir([]));
    const side4 = readJson(path.join(FIX, `${OPEN}.bridge.json`));
    const userOf = Object.fromEntries([...side4.seats, ...side4.harmless].map((s) => [s.color, s.username]));
    same("seats: the 4-seat sidecar's engine order (Red, White, Blue, the harmless Yellow)", h.B.replaySeatOrder(side4.game.slotColor, userOf), ["tts-Red-r1", "tts-White-w1", "tts-Blue-b1", "tts-Yellow-y1"]);
    const twoHg = { "player-0": "White", "player-1": "Yellow", "player-2": "Red", "player-3": "Blue" };
    same("seats: a 2HG sidecar (team partners apart in the engine order)", h.B.replaySeatOrder(twoHg, { White: "w", Red: "r", Yellow: "y", Blue: "b" }), ["w", "y", "r", "b"]);
    const side6 = readJson(path.join(FIX, "20261209-100000-six.bridge.json"));
    same("seats: the 6-seat sidecar", h.B.replaySeatOrder(side6.game.slotColor, Object.fromEntries(side6.seats.map((s) => [s.color, s.username]))), ["Brown", "Red", "Yellow", "Teal", "Blue", "White"].map((c) => `tts-${c}-x`));
    same("seats: a colour with no seat now: none", h.B.replaySeatOrder(side4.game.slotColor, { Red: "r", White: "w", Blue: "b" }), null);
    same("seats: a gap in the engine seats: none", h.B.replaySeatOrder({ "player-0": "Red", "player-2": "Blue" }, { Red: "r", Blue: "b" }), null);
    harness.restore();
  }
  // ── 5. the vote ──
  {
    const dir = journalDir([OPEN]);
    const h = load(dir);
    await say(h, { t: "hello", seated: ["White", "Red", "Blue"] });
    const m0 = h.effects.length;
    await say(h, { t: "saveVote", color: "White", id: OPEN, accept: true });
    const o = kinds(h, "saveOffer", m0).at(-1);
    same("vote: one Continue: the others still waited for", [o?.accepted, o?.waiting], [["White"], ["Red", "Blue"]]);
    golden.push(["vote", o]);
    ok("vote: no replay before every seated save colour said Continue", !h.B._getGame());
    await say(h, { t: "saveVote", color: "Yellow", id: OPEN, accept: true });
    ok("vote: a colour not in the saved game doesn't vote", chats(h, m0).some((t) => /Only the players of the saved game vote/.test(t)) && !h.B._getGame(), chats(h, m0).join(" | "));
    await say(h, { t: "saveVote", color: "Red", id: "20261202-100000-other", accept: true });
    same("vote: a vote for another id is not counted", [...h.B._saves.offer.accepted], ["White"]);
    await say(h, { t: "saveVote", color: "Red", id: OPEN, accept: true });
    ok("vote: all seated save colours needed (Blue still waits)", !h.B._getGame());
    await say(h, { t: "saveVote", color: "Blue", id: OPEN, accept: true });
    ok("vote: all three said Continue: the replay starts", h.B._getGame()?.replay?.id === OPEN, JSON.stringify(h.B._getGame()?.replay));
    for (const s of h.B._getGame().seats.values()) s.close();
    harness.restore();
  }
  {
    const dir = journalDir([OPEN]);
    const h = load(dir);
    await say(h, { t: "hello", seated: ["White", "Red"] });
    await say(h, { t: "saveVote", color: "White", id: OPEN, accept: true });
    await say(h, { t: "saveVote", color: "Red", id: OPEN, accept: true });
    ok("vote: a save colour nobody sits in (Blue) doesn't block", h.B._getGame()?.replay?.id === OPEN);
    for (const s of h.B._getGame()?.seats.values() || []) s.close();
    harness.restore();
  }
  {
    const dir = journalDir([OPEN]);
    const h = load(dir);
    await say(h, { t: "hello", seated: ["White", "Red", "Blue"] });
    await say(h, { t: "saveVote", color: "White", id: OPEN, accept: true });
    const m0 = h.effects.length;
    await say(h, { t: "saveVote", color: "Red", id: OPEN, accept: false });
    same("vote: one New game closes it (marker: discarded)", closedOf(dir, OPEN)?.why, "discarded");
    ok("vote: ... the pop-up closed everywhere", kinds(h, "saveOffer", m0).some((m) => m.none === true));
    golden.push(["declined", kinds(h, "saveOffer", m0).at(-1)]);
    ok("vote: ... no replay, nothing offered again", !h.B._getGame() && h.B.offerSaves("again") === null);
    await say(h, { t: "saves", color: "White", text: `retry ${OPEN}` });
    ok("mtg saves retry: the marker goes and it is offered again", !closedOf(dir, OPEN) && h.B._saves.offer?.id === OPEN);
    harness.restore();
  }
  {
    const dir = journalDir([OPEN]);
    const h = load(dir);
    await say(h, { t: "hello", seated: ["White", "Red", "Blue"] });
    const m0 = h.effects.length;
    await say(h, { t: "start", seats: ["White", "Red"] });
    same("vote: Start with an offer open declines it (marker: new game)", closedOf(dir, OPEN)?.why, "new game");
    ok("vote: ... the pop-up closed", kinds(h, "saveOffer", m0).some((m) => m.none === true) && !h.B._saves.offer);
    harness.restore();
  }
  // ── 6. the replay on a fake relay: seats, start, progress, done ──
  {
    const dir = journalDir([OPEN]);
    const h = load(dir);
    const v0 = h.effects.length;
    const { sock, mark, users } = await toStarted(h);
    const g = h.B._getGame();
    golden.push(["starting", kinds(h, "replay", v0)[0]]);
    same("start: the seats log in under their saved usernames", relay(h, v0).filter((m) => m.type === "Authenticate").map((m) => m.username).sort(), ["tts-Blue-b1", "tts-Red-r1", "tts-White-w1", "tts-Yellow-y1"]);
    const sent = relay(h, v0).filter((m) => m.type === "StartGame" || (m.type === "BroadcastState" && m.state?.kind === "roomRelay"));
    same("start: replayGame with the saved seat order, then StartGame in that order", sent.map((m) => m.type === "StartGame" ? ["StartGame", m.seat_order] : [m.state.payload.type, m.state.payload.journalId, m.state.payload.seatOrder]),
      [["replayGame", OPEN, users], ["StartGame", users]]);
    const started = kinds(h, "started", mark);
    same("started: replay mode, the sidecar's colours and names", started.map((m) => [m.replay, m.colors, m.names]), [[true, { "player-0": "Red", "player-1": "White", "player-2": "Blue", "player-3": "Yellow" }, { "player-0": "Red", "player-1": "White", "player-2": "Blue", "player-3": "AI 1" }]]);
    golden.push(["started", started[0]]);
    ok("started: the game log not reset, no 'Game started!'", !kinds(h, "gamelog", v0).some((m) => m.reset) && !chats(h, v0).some((t) => /Game started/.test(t)), chats(h, v0).join(" | "));
    h.B.saveResume();
    ok("save: nothing saved while replaying", !h.effects.slice(mark).some((e) => e.writeFile && /mtg-bridge-game-test/.test(e.writeFile)));
    // progress x3, each to every seat
    const p0 = h.effects.length;
    for (const step of [100, 200, 300]) display(sock, { type: "replayProgress", journalId: OPEN, step, total: 812, turn: 2 });
    await h.settle();
    const prog = kinds(h, "replay", p0);
    same("progress: three events to three seats: three table messages", prog.map((m) => [m.state, m.step, m.total, m.turn]), [["progress", 100, 812, 2], ["progress", 200, 812, 2], ["progress", 300, 812, 2]]);
    golden.push(["progress", prog[0]]);
    // an answer while replaying: the node's "replaying" error is not said
    const e0 = h.effects.length;
    frame(sock.Red, { type: "StateUpdate", state: { kind: "error", forPlayer: "player-0", error: { code: "replaying" } } });
    frame(sock.Red, { type: "Error", code: "replaying", message: "replaying" });
    await h.settle();
    ok("replaying: the node's 'replaying' refusal is not said in chat", !chats(h, e0).length, chats(h, e0).join(" | "));
    // done
    const d0 = h.effects.length;
    display(sock, { type: "replayDone", journalId: OPEN, step: 812, turn: 7, newJournalId: NEW_ID });
    await h.settle();
    const done = kinds(h, "replay", d0);
    same("done: one table message", done, [{ t: "replay", state: "done", turn: 7 }]);
    golden.push(["done", done[0]]);
    same("done: one resend (one started)", kinds(h, "started", d0).length, 1);
    ok("done: as a jump, no new-game effects (no log reset, no game-start chat)", g.fxJump === true && !kinds(h, "gamelog", d0).some((m) => m.reset) && !chats(h, d0).some((t) => /Game started/.test(t)), JSON.stringify(chats(h, d0)));
    ok("done: game.replay cleared, the new journal noted", g.replay === null && g.journalId === NEW_ID, JSON.stringify([g.replay, g.journalId]));
    same("done: the old journal closed (continued)", closedOf(dir, OPEN)?.why, "continued");
    ok("done: the sidecar copied to the new id", !!readJson(path.join(dir, `${NEW_ID}.bridge.json`))?.seats);
    ok("done: said once in chat", chats(h, d0).filter((t) => /The saved game is back: turn 7/.test(t)).length === 1, chats(h, d0).join(" | "));
    const s0 = h.effects.length;
    h.B.saveResume();
    ok("save: after done the game is saved again", h.effects.slice(s0).some((e) => e.writeFile && /mtg-bridge-game-test/.test(e.writeFile)), JSON.stringify(h.effects.slice(s0)).slice(0, 200));
    await ioSettle();
    for (const s of [...g.seats.values(), ...(g.harmless || [])]) s.close();
    harness.restore();
  }
  {
    // the relay still holds a saved username in the dead game's room (a crash within its grace): out, and in again, once
    const dir = journalDir([OPEN]);
    const h = load(dir);
    await say(h, { t: "hello", seated: ["White"] });
    await say(h, { t: "saveVote", color: "White", id: OPEN, accept: true });
    const ws = h.B._getGame().seats.get("White").ws;
    ws.emit("open");
    frame(ws, { type: "AuthResult", success: true });
    frame(ws, { type: "RoomList", rooms: [{ room_name: "tts-commander", status: "Lobby", room_id: "room-new" }] });
    await h.settle();
    const a0 = h.effects.length;
    for (let k = 0; k < 2; k++) frame(ws, { type: "Error", code: "already_in_room", message: "Already in room: room-old" });
    await h.settle();
    same("start: a saved username still in the old room leaves it and joins again (once)", relay(h, a0).map((m) => [m.type, m.room_id ?? null]), [["LeaveRoom", null], ["JoinRoom", "room-new"]]);
    same("start: ... the first refusal not said in chat", chats(h, a0).length, 1);
    for (const s of h.B._getGame().seats.values()) s.close();
    harness.restore();
  }
  // ── 7. refused ──
  {
    const dir = journalDir([OPEN]);
    const h = load(dir);
    const { sock } = await toStarted(h);
    const g = h.B._getGame();
    g.turnOwners = { 4: "player-0" };
    const r0 = h.effects.length;
    const where = { step: 5, total: 8, turn: 4, phase: "main1", seat: 2, prompt: "Choose targets", parts: ["rng", "z1"], input: "choose_targets [card 214]" };
    display(sock, { type: "replayRefused", journalId: OPEN, reason: "diverged", where });
    for (const c of ["White", "Red", "Blue"]) frame(sock[c], { type: "GameAborted", room_id: "room-new" });
    frame(sock.Red, { type: "StateUpdate", state: { kind: "fatal", forPlayer: "player-0", message: "java.lang.IllegalStateException: replay" } });
    await h.settle();
    const said = chats(h, r0);
    const want = "[MTG] The saved game could not be continued exactly: at step 5 of 8 (turn 4, Red's first main phase, Blue's \"Choose targets\") the engine's game differed from the saved one (the random numbers, White's cards). Nothing was changed. Press Start for a new game.";
    same("refused: exactly one line, the refusal", said, [want]);
    ok("refused: no generic 'game ended' or 'engine stopped' line", !said.some((t) => /Game over|has ended|engine stopped/.test(t)));
    const rep = kinds(h, "replay", r0);
    same("refused: one table message", rep.map((m) => [m.state, m.reason]), [["refused", "diverged"]]);
    golden.push(["refused", rep[0]]);
    const mk = closedOf(dir, OPEN);
    same("refused: the marker, with where", [mk?.why, mk?.detail?.step, mk?.detail?.parts], ["refused", 5, ["rng", "z1"]]);
    ok("refused: not offered again", h.B.offerSaves("again") === null);
    for (const s of [...g.seats.values(), ...(g.harmless || [])]) s.close();
    harness.restore();
  }
  {
    // refused before any GameStarted (the node's pre-checks): the same one line
    const dir = journalDir([OPEN]);
    const h = load(dir);
    await say(h, { t: "hello", seated: ["White"] });
    await say(h, { t: "saveVote", color: "White", id: OPEN, accept: true });
    const g = h.B._getGame();
    const ws = g.seats.get("White").ws;
    const r0 = h.effects.length;
    frame(ws, { type: "StateUpdate", state: { kind: "display", event: { type: "replayRefused", journalId: OPEN, reason: "engineBuild", want: "eb-test-1", got: "eb-2" } } });
    frame(ws, { type: "GameAborted" });
    await h.settle();
    same("refused (before the start): one line", chats(h, r0), ["[MTG] The saved game could not be continued: the engine was updated since it was saved (saved with eb-test-1, now eb-2). Nothing was changed. Press Start for a new game."]);
    for (const s of g.seats.values()) s.close();
    harness.restore();
  }
  // ── 8. recording: the journal from the boards, the sidecar, the markers ──
  {
    const dir = journalDir([]);
    const h = load(dir);
    const seat = new h.B.Seat("White", "neheb_minotaur_commander", { username: "tts-White-w1", slot: "player-0", roomId: "room-1" });
    h.B._setGame({ seats: new Map([["White", seat]]), bots: 0, total: 2, playerOrder: ["tts-White-w1", "tts-Red-r1"], slotNames: { "player-0": "White", "player-1": "Red" },
      slotColor: { "player-0": "White", "player-1": "Red" }, started: true, closing: false, fromTable: true, sentStatic: {}, sentZones: {}, deckNames: new Set() });
    const m0 = h.effects.length;
    h.B.noteJournal({ journal: { journalId: "20261213-130000-rec", replayable: true, why: null, step: 3 } });
    same("record: the board's journal noted", h.B._getGame().journalId, "20261213-130000-rec");
    h.B.saveResume();
    await ioSettle();
    const side = readJson(path.join(dir, "20261213-130000-rec.bridge.json"));
    same("record: the sidecar written beside it (journalId, tableSeats, the seats)", [side?.journalId, side?.game?.tableSeats, side?.seats?.[0]?.username], ["20261213-130000-rec", ["White", "Red", "Yellow", "Blue"], "tts-White-w1"]);
    h.B.noteJournal({ journal: { journalId: "20261213-130000-rec", replayable: false, why: "ai" } });
    h.B.noteJournal({ journal: { journalId: "20261213-130000-rec", replayable: false, why: "ai" } });
    await h.settle();
    same("record: a game with AI seats said once", chats(h, m0).filter((t) => /can't be continued after a crash: it has AI seats/.test(t)).length, 1);
    h.B.noteJournal({ journal: { journalId: "../evil", replayable: true } });
    same("record: a journal id that is a path is ignored", h.B._getGame().journalId, "20261213-130000-rec");
    h.B.resetGame("Reset.");
    same("record: mtg reset closes the running game's journal", closedOf(dir, "20261213-130000-rec")?.why, "reset");
    harness.restore();
  }
  // ── the table messages' golden ──
  if (capture) { fs.writeFileSync(GOLDEN, `[\n${golden.map((g) => JSON.stringify(g)).join(",\n")}\n]\n`); process.stdout.write(`captured ${golden.length} messages to ${path.relative(process.cwd(), GOLDEN)}\n`); }
  else {
    const want = readJson(GOLDEN) || [];
    same("golden: the saveOffer/replay/started.replay messages (tests/golden/exact_replay_messages.json)", golden, want);
  }
  process.stdout.write(failed ? `${failed} failed (${passed} passed)\n` : `all ${passed} exact replay bridge checks pass\n`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { process.stdout.write(`FAIL test_exact_replay_bridge: ${e.stack}\n`); process.exit(1); });
