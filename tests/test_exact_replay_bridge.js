// Exact replay, the bridge's side (docs/exact-replay-spec.md §2, §4, package B): the engine's journals read (CRC lines,
// torn tail), which saved game is offered and why the others aren't, the rotation, the vote, the seats rebuilt from the
// sidecar and started in the saved seat order (replayGame, then StartGame), and the node's replay events as table
// messages: progress, done (one resend, no new-game effects), refused (one line, no generic "game ended" or "engine
// stopped" after it), the engine stopping (closed) or the room ending (offered again) during a replay, and a game the
// engine stopped offered at once. The engine side is faked: relay frames delivered to the seats' sockets
// (tests/bridge-harness.js). The section's recorded behaviour on a wider grid: tests/test_exact_replay_golden.js.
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
// a journal line as the engine writes it: "<crc32> <json>\n"
const crcLine = (o) => { const j = JSON.stringify(o); return `${require("zlib").crc32(Buffer.from(j, "utf8")).toString(16).padStart(8, "0")} ${j}\n`; };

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
const tryCall = (fn) => { try { return { value: fn() }; } catch (e) { return { threw: `${e?.constructor?.name}: ${e?.message}` }; } };
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };
const closedOf = (dir, id) => readJson(path.join(dir, `${id}.closed.json`));
// real file I/O done through callbacks (the sidecar's write and rename)
const say = async (h, m) => { h.B.onTTS(m); await h.settle(); };
const closeAll = (h) => { const g = h.B._getGame(); if (g) for (const s of [...g.seats.values(), ...(g.harmless || [])]) s.close(); };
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
    ok("read: CRLF line ends read the same", !crlf.torn && crlf.records.length === 10, `${crlf.torn} ${crlf.records.length}`);
    // (JSON may carry U+2028/U+2029 unescaped: a reader matching "." stopped there and cut the game short)
    const sep = B.readJournalText(fs.readFileSync(path.join(FIX, `${OPEN}.mtgj`), "utf8") + crcLine({ t: "I", n: 8, turn: 8, note: "a\u2028b\u2029c" }) + crcLine({ t: "I", n: 9, turn: 8 }));
    ok("read: a line separator inside a JSON string is read, not a torn tail", !sep.torn && sep.records.length === 12 && sep.records[10].note === "a\u2028b\u2029c", `${sep.torn} ${sep.records.length}`);
    // (the engine writes S records, a snapshot taken while waiting for an input, §2.3: read, and no input)
    const withS = B.readJournalText(fs.readFileSync(path.join(FIX, `${OPEN}.mtgj`), "utf8"));
    ok("read: the open fixture carries an S record, read whole", !withS.torn && withS.records.some((r) => r.t === "S"), withS.records.map((r) => r.t).join(""));
    const sf = B.journalFacts(fs.readFileSync(path.join(FIX, `${OPEN}.mtgj`), "utf8"));
    same("facts: an S record is skipped (no input, the turn and step the last input's)", [sf.inputs, sf.turn, sf.step, sf.torn], [8, 7, 7, false]);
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
    // (a header that doesn't say replayable: true; a marker cut off mid-write; a sidecar the seat order can't be made from)
    const open = fs.readFileSync(path.join(FIX, `${OPEN}.mtgj`), "utf8").split("\n");
    const hdr = JSON.parse(open[0].slice(9)); delete hdr.replayable;
    realFs.writeFileSync(path.join(dir, "20261212-110000-nosay.mtgj"), [crcLine(hdr).trimEnd(), ...open.slice(1)].join("\n"));
    fs.copyFileSync(path.join(FIX, `${OPEN}.bridge.json`), path.join(dir, "20261212-110000-nosay.bridge.json"));
    fs.copyFileSync(path.join(FIX, `${OPEN}.mtgj`), path.join(dir, "20261212-120000-tornmarker.mtgj"));
    fs.copyFileSync(path.join(FIX, `${OPEN}.bridge.json`), path.join(dir, "20261212-120000-tornmarker.bridge.json"));
    realFs.writeFileSync(path.join(dir, "20261212-120000-tornmarker.closed.json"), "{\"at\":\"2026-");
    const gap = readJson(path.join(FIX, `${OPEN}.bridge.json`)); gap.game.slotColor = { "player-0": "Red", "player-1": "White", "player-3": "Blue" };
    fs.copyFileSync(path.join(FIX, `${OPEN}.mtgj`), path.join(dir, "20261212-130000-slotgap.mtgj"));
    realFs.writeFileSync(path.join(dir, "20261212-130000-slotgap.bridge.json"), JSON.stringify(gap));
    const three = { ...hdr, replayable: true, request: { ...hdr.request, players: hdr.request.players.slice(0, 3) } };
    realFs.writeFileSync(path.join(dir, "20261212-140000-threeseats.mtgj"), [crcLine(three).trimEnd(), ...open.slice(1)].join("\n"));
    fs.copyFileSync(path.join(FIX, `${OPEN}.bridge.json`), path.join(dir, "20261212-140000-threeseats.bridge.json"));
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
    same("offer: a header that doesn't say replayable: true is not", why("20261212-110000-nosay"), "its header doesn't say it can be continued");
    same("offer: a marker that can't be read still closes it", [by["20261212-120000-tornmarker"]?.offer, why("20261212-120000-tornmarker")], [false, "closed (?)"]);
    same("offer: a save whose seat count isn't the snapshot's is not (no seats refusal later)", why("20261212-140000-threeseats"), "the save has 3 seats and the bridge's snapshot 4");
    same("offer: a sidecar the seat order can't be made from is not (no seats refusal later)", why("20261212-130000-slotgap"), "the bridge's table snapshot doesn't say who sat where");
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
    const m = tryCall(() => h.B.offerMessage({ ...h.B._saves.offer, side: { ...h.B._saves.offer.side, savedAt: "soon" } }));
    same("offer: a sidecar time that is no time is the journal's (no throw)", m.threw ?? m.value?.savedAt, new Date(h.B._saves.offer.entry.mtime).toISOString());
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
    // a table that reconnects after the game ended (over, stopped): offered, as with no game at all
    const dir = journalDir([OPEN]);
    const h = load(dir);
    h.B._setGame({ seats: new Map(), journalId: "20261201-100000-finished", over: true });
    await say(h, { t: "hello", seated: ["White", "Red", "Blue"] });
    same("offer: sent on hello after the game ended", kinds(h, "saveOffer").map((o) => o.id), [OPEN]);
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
    // an open journal with no sidecar can never be offered (a restore that crashed leaves its new journal so): it ages
    // like a finished one; one of today stays
    const dir = journalDir(["20261210-100000-nosidecar"], { "20261210-100000-nosidecar": 15 });
    const fresh = "20261210-110000-nosidecar";
    fs.copyFileSync(path.join(FIX, "20261210-100000-nosidecar.mtgj"), path.join(dir, `${fresh}.mtgj`));
    const h = load(dir);
    const e = h.B.scanSaves().find((x) => x.id === "20261210-100000-nosidecar");
    ok("rotation: (a no-sidecar journal reads as open)", e?.open === true && !e.side, JSON.stringify(e && { open: e.open, why: e.why }));
    h.B.offerSaves("test");
    const left = fs.readdirSync(dir).sort();
    ok("rotation: an open journal with no sidecar 15 days old goes", !left.includes("20261210-100000-nosidecar.mtgj"), left.join(" "));
    ok("rotation: an open journal with no sidecar of today stays", left.includes(`${fresh}.mtgj`), left.join(" "));
    harness.restore();
  }
  {
    // the cap too: an open journal with no sidecar, the oldest, goes before any finished one
    const dir = journalDir(["20261210-100000-nosidecar"]);
    const old = new Date(NOW - 2 * DAY); fs.utimesSync(path.join(dir, "20261210-100000-nosidecar.mtgj"), old, old);
    for (let k = 0; k < 50; k++) {
      const id = `20261101-${String(100000 + k)}-done`;
      fs.copyFileSync(path.join(FIX, "20261201-100000-finished.mtgj"), path.join(dir, `${id}.mtgj`));
      const t = new Date(NOW - (60 - k) * 60000); fs.utimesSync(path.join(dir, `${id}.mtgj`), t, t);
    }
    const h = load(dir);
    h.B.rotateSaves(h.B.scanSaves());
    const left = fs.readdirSync(dir).filter((f) => f.endsWith(".mtgj"));
    ok("rotation: the cap drops an open journal with no sidecar like a finished one", left.length === 50 && !left.includes("20261210-100000-nosidecar.mtgj") && left.includes("20261101-100000-done.mtgj"), `${left.length}`);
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
  {
    // since: a journal put aside today is kept 14 days from today; a game with AI seats that never ended goes; the running
    // game's journal is never deleted, whatever it says
    const dir = journalDir([OPEN, "20261205-100000-ai", "20261201-100000-finished"], { [OPEN]: 30, "20261205-100000-ai": 30, "20261201-100000-finished": 30 });
    realFs.writeFileSync(path.join(dir, `${OPEN}.closed.json`), JSON.stringify({ at: "x", why: "discarded" }));
    const t = new Date(NOW - DAY); fs.utimesSync(path.join(dir, `${OPEN}.closed.json`), t, t);
    const h = load(dir);
    h.B._setGame({ seats: new Map(), journalId: "20261201-100000-finished", over: true });
    h.B.rotateSaves(h.B.scanSaves());
    const left = fs.readdirSync(dir).sort();
    ok("rotation: a journal put aside yesterday is kept (its age counts from the marker)", left.includes(`${OPEN}.mtgj`) && left.includes(`${OPEN}.closed.json`), left.join(" "));
    ok("rotation: an AI game's journal that never ended goes after 14 days", !left.includes("20261205-100000-ai.mtgj"), left.join(" "));
    ok("rotation: the running game's journal is never deleted", left.includes("20261201-100000-finished.mtgj"), left.join(" "));
    harness.restore();
  }
  {
    // the cap: the running game's journal is not among the oldest dropped
    const dir = journalDir([]);
    for (let k = 0; k < 51; k++) {
      const id = `20261101-${String(100000 + k)}-done`;
      fs.copyFileSync(path.join(FIX, "20261201-100000-finished.mtgj"), path.join(dir, `${id}.mtgj`));
      const t = new Date(NOW - (60 - k) * 60000); fs.utimesSync(path.join(dir, `${id}.mtgj`), t, t);
    }
    const h = load(dir);
    h.B._setGame({ seats: new Map(), journalId: "20261101-100000-done", over: true });
    h.B.rotateSaves(h.B.scanSaves());
    const left = fs.readdirSync(dir);
    ok("rotation: the cap skips the running game's journal (the next oldest goes)", left.length === 50 && left.includes("20261101-100000-done.mtgj") && !left.includes("20261101-100001-done.mtgj"), `${left.length}`);
    harness.restore();
  }
  {
    // a replay's journal is the running one too: never deleted while it plays, though old and finished-looking
    const dir = journalDir(["20261201-100000-finished"], { "20261201-100000-finished": 30 });
    const h = load(dir);
    h.B._setGame({ seats: new Map(), replay: { id: "20261201-100000-finished", state: "progress" } });
    h.B.rotateSaves(h.B.scanSaves());
    ok("rotation: the journal a replay plays is never deleted", fs.existsSync(path.join(dir, "20261201-100000-finished.mtgj")));
    harness.restore();
  }
  {
    // a journal's facts are read once while its size and time stay; the deployed build is read once a scan
    const dir = journalDir([OPEN, "20261201-100000-finished"], { [OPEN]: 1 }); // (a whole-ms time, set again below)
    const h = load(dir);
    let builds = 0;
    h.B._saves.build = () => { builds++; return BUILD; };
    h.B.scanSaves();
    same("scan: the deployed build read once a scan, not once a journal", builds, 1);
    const f = path.join(dir, `${OPEN}.mtgj`);
    const st = fs.statSync(f);
    const lines = fs.readFileSync(f, "utf8").split("\n");
    // (the last input's turn changed, its CRC with it: the same size, then the same time again)
    const withTurn = (turn) => [...lines.slice(0, -2), crcLine({ ...JSON.parse(lines.at(-2).slice(9)), turn }).trimEnd(), ""].join("\n");
    realFs.writeFileSync(f, withTurn(9));
    fs.utimesSync(f, new Date(NOW - DAY), new Date(NOW - DAY));
    same("scan: (setup) the same size", fs.statSync(f).size, st.size);
    const again = h.B.scanSaves().find((e) => e.id === OPEN);
    same("scan: an unchanged size and time is not read again (the cached turn)", again?.facts?.turn, 7);
    realFs.writeFileSync(f, withTurn(19));
    same("scan: ... a changed size is read again", h.B.scanSaves().find((e) => e.id === OPEN)?.facts?.turn, 19);
    harness.restore();
  }
  {
    // a resumed game the engine no longer has (its room gone): its journal offered (§4.2 "a rejoin that failed")
    const dir = journalDir([OPEN]);
    const h = load(dir);
    const white = new h.B.Seat("White", "neheb_minotaur_commander", { username: "tts-White-w1", slot: "player-1", roomId: "room-old" });
    h.B._setGame({ seats: new Map([["White", white]]), bots: 0, total: 3, slotNames: {}, slotColor: {}, started: true, closing: false, fromTable: true, sentStatic: {}, sentZones: {}, deckNames: new Set(),
      resumed: true, journalId: OPEN });
    const a0 = h.effects.length;
    frame(white.ws, { type: "GameAborted", room_id: "room-old" });
    await h.settle();
    same("offer: a resumed game the relay aborted: its journal offered", kinds(h, "saveOffer", a0).map((m) => m.id), [OPEN]);
    closeAll(h);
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
  {
    // a table reloaded after the game ended is told the game again ("started"), then the offer: the pop-up comes last
    const dir = journalDir([OPEN]);
    const h = load(dir);
    h.B._setGame({ seats: new Map(), journalId: "20261201-100000-finished", started: true, fromTable: true, over: true, slotColor: {}, slotNames: {}, log: [] });
    const m0 = h.effects.length;
    await say(h, { t: "hello", seated: ["White", "Red", "Blue"] });
    const order = tts(h, m0).map((m) => m.t).filter((t) => t === "started" || t === "saveOffer");
    same("offer: on hello, sent after the game's \"started\"", order, ["started", "saveOffer"]);
    harness.restore();
  }
  {
    // a save colour that sits down after the offer is asked to vote when the table next says who sits, even in a vote
    // that doesn't count
    const dir = journalDir([OPEN]);
    const h = load(dir);
    await say(h, { t: "hello", seated: ["White", "Red"] });
    let m0 = h.effects.length;
    await say(h, { t: "saveVote", color: "Yellow", id: OPEN, accept: true, seated: ["White", "Red", "Blue", "Yellow"] });
    same("offer: Blue sat down (a non-player's vote said so): the offer again, Blue waited for", kinds(h, "saveOffer", m0).map((o) => o.waiting), [["White", "Red", "Blue"]]);
    m0 = h.effects.length;
    await say(h, { t: "saveVote", color: "Red", id: "20261202-100000-other", accept: true, seated: ["White", "Red", "Blue", "Yellow"] });
    same("offer: nobody new seated: not sent again", kinds(h, "saveOffer", m0).length, 0);
    await say(h, { t: "hello", seated: ["White", "Red"] });
    m0 = h.effects.length;
    await say(h, { t: "saveVote", color: "Red", id: "20261202-100000-other", accept: true, seated: ["White", "Red", "Blue"] });
    same("offer: Blue sat down (a vote for another id said so): the offer again", kinds(h, "saveOffer", m0).map((o) => o.waiting), [["White", "Red", "Blue"]]);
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
  {
    // the engine stops while playing the journal back: the replay's refusal, once, and the journal closed
    const dir = journalDir([OPEN]);
    const h = load(dir);
    const { sock } = await toStarted(h);
    const g = h.B._getGame();
    display(sock, { type: "replayProgress", journalId: OPEN, step: 3, total: 8, turn: 2 });
    await h.settle();
    const r0 = h.effects.length;
    frame(sock.Red, { type: "StateUpdate", state: { kind: "fatal", forPlayer: "player-0", message: "java.lang.NullPointerException\n\tat x" } });
    for (const c of ["White", "Red", "Blue"]) frame(sock[c], { type: "GameAborted", room_id: "room-new" });
    await h.settle();
    same("fatal while replaying: one line, the replay's", chats(h, r0), ["[MTG] The saved game could not be continued: the engine stopped with an error while restoring it (java.lang.NullPointerException). Nothing was changed. Press Start for a new game."]);
    same("fatal while replaying: the table told (replay refused), the journal closed", [kinds(h, "replay", r0).map((m) => [m.state, m.reason]), closedOf(dir, OPEN)?.why], [[["refused", "engineError"]], "refused"]);
    for (const s of [...g.seats.values(), ...(g.harmless || [])]) s.close();
    harness.restore();
  }
  {
    // the room ends while playing it back: said as the replay's end, the journal left open and offered again
    const dir = journalDir([OPEN]);
    const h = load(dir);
    const { sock } = await toStarted(h);
    const g = h.B._getGame();
    display(sock, { type: "replayProgress", journalId: OPEN, step: 3, total: 8, turn: 2 });
    await h.settle();
    const r0 = h.effects.length;
    for (const c of ["White", "Red", "Blue"]) frame(sock[c], { type: "GameAborted", room_id: "room-new" });
    await h.settle();
    const said = chats(h, r0);
    ok("aborted while replaying: the replay's end said, no generic 'game has ended'", said[0]?.includes("the engine's room ended while it was being restored") && !said.some((t) => /has ended|Game over/.test(t)), said.join(" | "));
    ok("aborted while replaying: no marker, and offered again at once", !closedOf(dir, OPEN) && h.B._saves.offer?.id === OPEN && kinds(h, "saveOffer", r0).some((m) => m.id === OPEN), JSON.stringify([closedOf(dir, OPEN), h.B._saves.offer?.id]));
    await say(h, { t: "saveVote", color: "White", id: OPEN, accept: true, seated: ["White"] });
    ok("aborted while replaying: Continue again sets it up again (the cut-off replay closes nothing)", h.B._getGame()?.replay?.state === "starting" && !closedOf(dir, OPEN), JSON.stringify([h.B._getGame()?.replay, closedOf(dir, OPEN)]));
    for (const s of [...g.seats.values(), ...(g.harmless || [])]) s.close();
    closeAll(h);
    harness.restore();
  }
  {
    // done: the other seats' copies of the event are not logged as "no replay running"
    const dir = journalDir([OPEN]);
    const h = load(dir);
    const { sock } = await toStarted(h);
    const g = h.B._getGame();
    const d0 = h.effects.length;
    display(sock, { type: "replayDone", journalId: OPEN, step: 8, turn: 7, newJournalId: NEW_ID });
    await h.settle();
    ok("done: the other seats' copies are quiet", !h.effects.slice(d0).some((e) => e.log && /with no replay running/.test(e.log)));
    display(sock, { type: "replayDone", journalId: "20261202-100000-other", turn: 7 });
    await h.settle();
    ok("done: ... but another journal's is still logged", h.effects.slice(d0).some((e) => e.log && /replayDone with no replay running/.test(e.log)));
    await ioSettle();
    for (const s of [...g.seats.values(), ...(g.harmless || [])]) s.close();
    harness.restore();
  }
  {
    // the engine stops a game (not a replay): its journal is offered at once, from before the error
    const dir = journalDir(["20261204-100000-engineerror"]);
    const h = load(dir);
    const white = new h.B.Seat("White", "neheb_minotaur_commander", { username: "tts-White-w1", slot: "player-1", roomId: "room-old" });
    h.B._setGame({ seats: new Map([["White", white]]), bots: 0, total: 3, slotNames: {}, slotColor: {}, started: true, closing: false, fromTable: true, sentStatic: {}, sentZones: {}, deckNames: new Set(),
      journalId: "20261204-100000-engineerror", journalClosed: false });
    const f0 = h.effects.length;
    frame(white.ws, { type: "StateUpdate", state: { kind: "fatal", forPlayer: "player-1", message: "java.lang.IllegalStateException" } });
    await h.settle();
    const o = kinds(h, "saveOffer", f0).at(-1);
    same("engine error: its journal offered at once, from before the error", [o?.id, o?.note], ["20261204-100000-engineerror", "From just before the engine's error."]);
    for (const c of ["White", "Red", "Blue"]) await say(h, { t: "saveVote", color: c, id: "20261204-100000-engineerror", accept: true });
    ok("engine error: Continue sets it up without closing it", h.B._getGame()?.replay?.id === "20261204-100000-engineerror" && !closedOf(dir, "20261204-100000-engineerror"), JSON.stringify(closedOf(dir, "20261204-100000-engineerror")));
    closeAll(h);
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
  // ── 9. relations (§2c): rules over two runs that need no recorded answer ──
  {
    const B = load(journalDir([])).B;
    // prefix: a journal cut at any line end reads as that many records of the whole; a line broken anywhere reads as
    // the records before it (the CRC rule and the torn tail are the same rule)
    const whole = fs.readFileSync(path.join(FIX, `${OPEN}.mtgj`), "utf8");
    const all = B.readJournalText(whole);
    ok("relation precondition: the whole open journal reads 10 records (an S among them), not torn", all.records.length === 10 && !all.torn);
    const lines = whole.split("\n").slice(0, -1);
    let prefixBad = [], breakBad = [];
    for (let k = 0; k <= lines.length; k++) {
      const cut = B.readJournalText(lines.slice(0, k).map((l) => `${l}\n`).join(""));
      if (JSON.stringify(cut.records) !== JSON.stringify(all.records.slice(0, k)) || cut.torn) prefixBad.push(k);
      if (k < lines.length) {
        const broken = B.readJournalText([...lines.slice(0, k), lines[k].replace(/^.{8}/, "00000000"), ...lines.slice(k + 1)].map((l) => `${l}\n`).join(""));
        if (JSON.stringify(broken.records) !== JSON.stringify(all.records.slice(0, k)) || !broken.torn) breakBad.push(k);
      }
    }
    same("relation: a cut at any line end reads that prefix", prefixBad, []);
    same("relation: a line broken anywhere reads the records before it", breakBad, []);
    harness.restore();
  }
  {
    // equivalence: CRLF line ends, and an unknown field in a sidecar, change no journal's verdict
    const all = fs.readdirSync(FIX).filter((f) => f.endsWith(".mtgj")).map((f) => f.slice(0, -5));
    const verdicts = (dir) => { const h = load(dir); const v = h.B.scanSaves().map((e) => [e.id, e.offer, e.why, e.facts?.turn ?? null]); harness.restore(); return v; };
    const base = verdicts(journalDir(all));
    ok("relation precondition: some journals offered, some not", base.some((v) => v[1]) && base.some((v) => !v[1]));
    const crlf = journalDir(all);
    for (const id of all) { const f = path.join(crlf, `${id}.mtgj`); realFs.writeFileSync(f, fs.readFileSync(f, "utf8").replace(/\n/g, "\r\n")); }
    same("relation: CRLF journals, the same verdicts", verdicts(crlf), base);
    const extra = journalDir(all);
    for (const id of all) { const f = path.join(extra, `${id}.bridge.json`); const j = readJson(f); if (j) realFs.writeFileSync(f, JSON.stringify({ ...j, unknown: 1, game: { ...j.game, unknown: [1] } })); }
    same("relation: an unknown sidecar field, the same verdicts", verdicts(extra), base);
    // absence read as evidence: a header or sidecar field whose garbage value is refused is refused when absent too
    const lines = fs.readFileSync(path.join(FIX, `${OPEN}.mtgj`), "utf8").split("\n");
    const hdr = JSON.parse(lines[0].slice(9));
    const withHeader = (h) => [crcLine(h).trimEnd(), ...lines.slice(1)].join("\n");
    const one = (journal, side) => {
      const d = journalDir([]);
      realFs.writeFileSync(path.join(d, `${OPEN}.mtgj`), journal);
      realFs.writeFileSync(path.join(d, `${OPEN}.bridge.json`), JSON.stringify(side));
      // (a throw is a named failure of the check that asked, never a crash of the file: offer "threw" is not a refusal)
      const h = load(d); try { return h.B.saveEntry(OPEN); } catch (err) { return { offer: "threw", why: String(err?.message) }; } finally { harness.restore(); }
    };
    const side = readJson(path.join(FIX, `${OPEN}.bridge.json`));
    ok("relation precondition: the open journal as is is offered", one(withHeader(hdr), side).offer === true);
    for (const f of ["v", "replayable", "engineBuild", "request"]) {
      const garbage = one(withHeader({ ...hdr, [f]: "!!!" }), side), absent = one(withHeader((({ [f]: _, ...x }) => x)(hdr)), side);
      ok(`relation: a garbage header ${f} is refused`, !garbage.offer, garbage.why);
      ok(`relation: an absent header ${f} is refused too, since garbage is`, !absent.offer, `absent ${f} offered while garbage ${f} was refused`);
    }
    for (const f of ["seats", "slotColor"]) {
      const at = (v) => (f === "seats" ? { ...side, seats: v } : { ...side, game: { ...side.game, slotColor: v } });
      const garbage = one(withHeader(hdr), at("!!!")), absent = one(withHeader(hdr), f === "seats" ? (({ seats, ...x }) => x)(side) : { ...side, game: (({ slotColor, ...x }) => x)(side.game) });
      ok(`relation: a garbage sidecar ${f} is refused`, !garbage.offer, garbage.why);
      ok(`relation: an absent sidecar ${f} is refused too, since garbage is`, !absent.offer, `absent ${f} offered while garbage ${f} was refused`);
    }
    // equality and subset: the offer is "mtg saves"' first "can be continued", and taking away any journal that is not
    // the offered one leaves the offer as it was
    const dir = journalDir(all);
    const h = load(dir);
    const offered = () => { h.B._saves.offer = null; return h.B.offerSaves("relation")?.id ?? null; };
    const first = h.B.scanSaves().find((e) => e.offer)?.id;
    const best = offered();
    ok("relation: the offer is the list's first that can be continued", best && best === first, `${best} ${first}`);
    const moved = [];
    for (const id of all.filter((x) => x !== best)) {
      const f = path.join(dir, `${id}.mtgj`), tmp = `${f}.away`;
      fs.renameSync(f, tmp);
      if (offered() !== best) moved.push(id);
      fs.renameSync(tmp, f);
    }
    same("relation: taking away a journal that isn't offered never changes the offer", moved, []);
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
