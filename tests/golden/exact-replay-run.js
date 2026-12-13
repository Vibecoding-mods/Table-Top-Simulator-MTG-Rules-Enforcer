// Golden-master runner for the exact-replay section of bridge/bridge.js (docs/exact-replay-spec.md, package B): what it
// does on a grid heavy on the ugly end, recorded rather than asserted. The journal reader (CRC, torn tail, CRLF, line
// separators, wrong JSON), the facts (stopAt: transport tail, engine error), every "why not offered" reason, the rotation
// on both sides of its 14-day and 50-file limits, the seat order, the refusal texts, and whole flows through onTTS and a
// fake relay: offer, vote, decline, Start, "mtg saves | continue | discard | retry", the replay's start, progress, done,
// refusal, a fatal or an abort during it, and the recording side (the board's journal, the sidecar, the markers). Side
// effects are outputs: table messages, relay frames, chat, the saves log lines, and the journal folder's files after
// each case (closed markers with their content). Shared by tools/capture_exact_replay_golden.js and
// tests/test_exact_replay_golden.js. Needs the decks the replay readies (MTG_HOME, as tests/test_exact_replay_bridge.js).
// Blind to: the real engine and relay (every frame is a fixture), timing and concurrency (one thread, timers in order),
// a crash mid-write of a sidecar or marker, the table's Lua, and whether the recorded behaviour was RIGHT.
const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");
const harness = require("../bridge-harness");

const FIX = path.join(__dirname, "..", "fixtures", "replay");
const BUILD = "eb-test-1";
const DAY = 24 * 3600 * 1000;
const NOW = 1792500000000; // (the harness's frozen clock at load)
const OPEN = "20261202-100000-open";

const line = (o) => { const j = JSON.stringify(o); return `${zlib.crc32(Buffer.from(j, "utf8")).toString(16).padStart(8, "0")} ${j}\n`; };
const rawLine = (j) => `${zlib.crc32(Buffer.from(j, "utf8")).toString(16).padStart(8, "0")} ${j}\n`;
const fixture = (id, ext = ".mtgj") => fs.readFileSync(path.join(FIX, `${id}${ext}`), "utf8");
const header = (id, o = {}) => ({ t: "H", v: 1, journalId: id, gameId: "g", engineBuild: BUILD, replayable: true, why: null,
  request: { seed: 1, players: ["Red", "White", "Blue", "Yellow"].map((name) => ({ name })) }, continues: null, ...o });
const inp = (n, turn, origin = "player") => ({ t: "I", n, seq: n + 1, turn, phase: "main1", seat: n % 4, origin, a: { kind: "pass" }, d: "0123456789abcdef", p: {} });
const PLAYED = [1, 1, 2, 3, 4, 5, 6, 7].map((turn, n) => inp(n, turn));
const side4 = () => JSON.parse(fixture(OPEN, ".bridge.json"));

// a thrown error is an output too
const tryRun = (fn) => { try { return { value: fn() }; } catch (e) { return { threw: { type: e?.constructor?.name, message: String(e?.message).slice(0, 200) } }; } };

// the real file calls, before the harness records them instead: the journal folder's files are real
const realFs = { writeFile: fs.writeFile, writeFileSync: fs.writeFileSync, rename: fs.rename, unlink: fs.unlink, mkdir: fs.mkdir };
let ROOT = null, dirs = 0;
function newDir(files = {}) {
  const d = path.join(ROOT, `j${++dirs}`);
  fs.mkdirSync(d);
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(d, name), text);
  return d;
}
const age = (dir, name, days) => { const t = new Date(NOW - days * DAY); fs.utimesSync(path.join(dir, name), t, t); };
function load(dir, build = BUILD) {
  const h = harness.load();
  Object.assign(h.B._saves, { dir, build: () => build, offer: null, seated: null });
  const inDir = (p) => path.resolve(String(p)).startsWith(dir);
  const stub = { writeFile: fs.writeFile, writeFileSync: fs.writeFileSync, rename: fs.rename, unlink: fs.unlink, mkdir: fs.mkdir };
  fs.writeFile = (p, ...a) => (inDir(p) ? realFs.writeFile(p, ...a) : stub.writeFile(p, ...a));
  fs.writeFileSync = (p, ...a) => (inDir(p) ? realFs.writeFileSync(p, ...a) : stub.writeFileSync(p, ...a));
  fs.rename = (p, q, cb) => (inDir(p) ? realFs.rename(p, q, cb) : stub.rename(p, q, cb));
  fs.unlink = (p, cb) => (inDir(p) ? realFs.unlink(p, cb) : stub.unlink(p, cb));
  fs.mkdir = (p, o, cb) => (inDir(p) ? realFs.mkdir(p, o, cb) : stub.mkdir(p, o, cb));
  return h;
}
// the folder after a case: every file's name; a marker's content (its time left out); a sidecar's journalId and seats
function dirState(dir) {
  let names;
  try { names = fs.readdirSync(dir).sort(); } catch { return "no folder"; }
  return names.map((n) => {
    if (fs.statSync(path.join(dir, n)).isDirectory()) return `${n}/`;
    const text = fs.readFileSync(path.join(dir, n), "utf8");
    if (n.endsWith(".closed.json")) { const j = tryRun(() => JSON.parse(text)).value; if (j && typeof j === "object") delete j.at; return [n, j ?? "unreadable"]; }
    if (n.endsWith(".bridge.json")) { const j = tryRun(() => JSON.parse(text)).value; return [n, j ? { journalId: j.journalId ?? null, seats: Array.isArray(j.seats) ? j.seats.map((s) => s?.color) : j.seats ?? null, tableSeats: j.game?.tableSeats ?? null } : "unreadable"]; }
    return n;
  });
}
// what a case did: table messages, relay frames, and the log lines of this section (paths made relative)
function effectsOf(h, from, dir) {
  const norm = (s) => String(s).split(dir).join("<DIR>").split(ROOT).join("<ROOT>");
  return h.effects.slice(from).flatMap((e) => {
    if (e.tts) return [{ tts: e.tts }];
    if (e.relay) return [{ relay: e.relay }];
    if (e.log && /saves|replay|journal|resum|game stopped|engine fatal|aborted|continuing/i.test(e.log)) return [{ log: norm(e.log) }];
    return [];
  });
}
const settle = async (h) => { await h.settle(); for (let k = 0; k < 4; k++) await new Promise((r) => require("timers").setTimeout(r, 15)); await h.settle(); };
const frame = (ws, msg) => ws.emit("message", JSON.stringify(msg));

// The vote passed and the replay driven on the fake relay to GameStarted; returns the sockets by colour
async function toStarted(h, seated = ["White", "Red", "Blue"]) {
  h.B.onTTS({ t: "hello", seated });
  for (const c of seated) h.B.onTTS({ t: "saveVote", color: c, id: OPEN, accept: true, seated });
  await settle(h);
  const g = h.B._getGame();
  if (!g) return { sock: {}, g: null };
  const sock = {};
  const users = ["tts-Red-r1", "tts-White-w1", "tts-Blue-b1", "tts-Yellow-y1"];
  const room = { room_id: "room-new", status: "Lobby", format: "Any", max_players: 4, players: users.map((u) => ({ username: u, ready: true, connected: true, is_bot: false })) };
  const join = (ws) => { ws.emit("open"); frame(ws, { type: "AuthResult", success: true }); frame(ws, { type: "RoomList", rooms: [{ room_name: "tts-commander", status: "Lobby", room_id: "room-new" }] }); };
  for (const s of g.seats.values()) { sock[s.color] = s.ws; join(s.ws); }
  for (const ws of Object.values(sock)) frame(ws, { type: "RoomUpdate", room });
  for (const s of g.harmless || []) { join(s.ws); frame(s.ws, { type: "RoomUpdate", room }); sock[s.color] = s.ws; }
  await settle(h);
  for (const ws of Object.values(sock)) frame(ws, { type: "GameStarted", player_order: users, game_id: "g-replay", starting_life: 40 });
  await settle(h);
  return { sock, g };
}
const people = (sock) => ["White", "Red", "Blue"].filter((c) => sock[c]);
const display = (sock, event, who = people(sock)) => { for (const c of who) frame(sock[c], { type: "StateUpdate", state: { kind: "display", event } }); };
const closeAll = (h) => { const g = h.B._getGame(); if (g) for (const s of [...g.seats.values(), ...(g.harmless || [])]) s.close(); };

async function runAll() {
  ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "mtg-replay-golden-"));
  dirs = 0;
  const out = [];
  const row = (name, result) => out.push({ name, ...result });
  try {
    // ── the surface ──
    {
      const h = load(newDir());
      const names = ["crc32hex", "readJournalText", "journalFacts", "saveEntry", "scanSaves", "rotateSaves", "replaySeatOrder", "offerSaves", "onSaveVote", "onSavesCommand", "beginReplay", "onReplayEvent", "refusalText", "offerMessage", "noteJournal", "writeClosed", "sendStart", "resetGame"];
      row("surface", { value: names.map((n) => [n, typeof h.B[n], typeof h.B[n] === "function" ? h.B[n].length : null]).concat([["_saves keys", Object.keys(h.B._saves).sort().join(",")]]) });
      // ── the CRC: zlib's, and the table fallback where zlib has none ──
      const texts = ["", "abc", "é☃ unicode", "x".repeat(5000), "line sep", "{\"t\":\"H\"}", "\0"];
      row("crc32hex (zlib)", { value: texts.map((t) => h.B.crc32hex(t)) });
      const had = zlib.crc32;
      zlib.crc32 = undefined;
      try { row("crc32hex (fallback table)", { value: texts.map((t) => h.B.crc32hex(t)) }); } finally { zlib.crc32 = had; }
      row("crc32hex (non-strings)", tryRun(() => [h.B.crc32hex(123), h.B.crc32hex(null)]));
      // ── reading a journal's text ──
      const hdr = line(header("x"));
      const reads = {
        "empty": "", "a newline only": "\n", "header only, whole": hdr, "header only, no newline": hdr.slice(0, -1),
        "the open fixture": fixture(OPEN), "the torn fixture": fixture("20261207-100000-torn"), "the bad-CRC fixture": fixture("20261208-100000-badcrc"),
        "CRLF": fixture(OPEN).replace(/\n/g, "\r\n"), "a lone CR mid-line": hdr + rawLine("{\"t\":\"I\",\"n\":0,\"x\":\"a\rb\"}"),
        "uppercase CRC hex": hdr.replace(/^[0-9a-f]{8}/, (m) => m.toUpperCase()) + line(PLAYED[0]),
        "CRC right, JSON broken": hdr + rawLine("{\"t\":\"I\",") + line(PLAYED[1]),
        "JSON null": hdr + rawLine("null") + line(PLAYED[1]), "JSON number": hdr + rawLine("5"), "JSON array": hdr + rawLine("[1,2]") + line(PLAYED[1]),
        "JSON string": hdr + rawLine("\"s\""),
        "a U+2028 inside a string": hdr + rawLine("{\"t\":\"I\",\"n\":0,\"turn\":1,\"note\":\"a b\"}") + line(PLAYED[1]),
        "a U+2029 inside a string": hdr + rawLine("{\"t\":\"I\",\"n\":0,\"turn\":1,\"note\":\"a b\"}") + line(PLAYED[1]),
        "tab not space after the CRC": hdr.replace(" ", "\t"), "two spaces after the CRC": hdr.replace(" ", "  "),
        "a blank line in the middle": hdr + "\n" + line(PLAYED[0]), "7-digit CRC": hdr.slice(1),
        "a BOM before the first line": "﻿" + hdr + line(PLAYED[0]),
        "garbage after a whole file": fixture(OPEN) + "zz",
      };
      for (const [k, text] of Object.entries(reads)) row(`readJournalText: ${k}`, tryRun(() => { const r = h.B.readJournalText(text); return { torn: r.torn, records: r.records.map((x) => (x && typeof x === "object" ? [x.t ?? null, x.n ?? null] : x)) }; }));
      row("readJournalText: not a string", tryRun(() => { const r = h.B.readJournalText(undefined); return { torn: r.torn, n: r.records.length }; }));
      // ── the facts a journal gives the offer ──
      const j = (recs, tail = "") => recs.map(line).join("") + tail;
      const facts = {
        "open": fixture(OPEN), "finished": fixture("20261201-100000-finished"), "transport": fixture("20261203-100000-transport"),
        "engine error": fixture("20261204-100000-engineerror"), "ai header": fixture("20261205-100000-ai"), "six": fixture("20261209-100000-six"),
        "no header": j(PLAYED), "header only": j([header("x")]),
        "engine error n not a number": j([header("x"), ...PLAYED, { t: "E", reason: "engineError", n: "5" }]),
        "engine error n 0": j([header("x"), ...PLAYED, { t: "E", reason: "engineError", n: 0 }]),
        "engine error n past the inputs": j([header("x"), ...PLAYED, { t: "E", reason: "engineError", n: 99 }]),
        "transport in the middle only": j([header("x"), inp(0, 1), inp(1, 2, "transport"), inp(2, 3)]),
        "all inputs transport": j([header("x"), inp(0, 1, "transport"), inp(1, 2, "transport")]),
        "trailer tail larger than counted": j([header("x"), ...PLAYED, { t: "E", n: 8, reason: "gameOver", transportTail: 3 }]),
        "trailer tail a string": j([header("x"), ...PLAYED, { t: "E", n: 8, reason: "gameOver", transportTail: "2" }]),
        "two trailers, last wins": j([header("x"), ...PLAYED, { t: "E", n: 8, reason: "engineError" }, { t: "E", n: 8, reason: "continued", next: "y" }]),
        "a turn of 0": j([header("x"), inp(0, 0)]), "a turn missing": j([header("x"), { t: "I", n: 0 }]),
        "engine error then transport": j([header("x"), inp(0, 1), inp(1, 2, "transport"), inp(2, 3), { t: "E", n: 2, reason: "engineError" }]),
        "header not first": j([inp(0, 1), header("x")]),
      };
      for (const [k, text] of Object.entries(facts)) row(`journalFacts: ${k}`, tryRun(() => { const f = h.B.journalFacts(text); return { ...f, header: f.header ? f.header.journalId : null }; }));
      // ── the seat order ──
      const s4 = side4();
      const userOf = Object.fromEntries([...s4.seats, ...s4.harmless].map((s) => [s.color, s.username]));
      const orders = {
        "the 4-seat sidecar": [s4.game.slotColor, userOf], "slots out of order in the object": [{ "player-2": "Blue", "player-0": "Red", "player-1": "White" }, userOf],
        "a gap": [{ "player-0": "Red", "player-2": "Blue" }, userOf], "no player-0": [{ "player-1": "Red" }, userOf], "empty": [{}, userOf], "null": [null, userOf],
        "a slot named player-01": [{ "player-0": "Red", "player-01": "White" }, userOf], "other keys ignored": [{ "player-0": "Red", spectator: "White" }, userOf],
        "a colour with no seat": [{ "player-0": "Red", "player-1": "Green" }, userOf], "a null colour": [{ "player-0": "Red", "player-1": null }, userOf],
        "two slots one colour": [{ "player-0": "Red", "player-1": "Red" }, userOf], "two colours one username": [{ "player-0": "Red", "player-1": "White" }, { Red: "u", White: "u" }],
        "an empty username": [{ "player-0": "Red" }, { Red: "" }], "10 seats (player-10 after player-9)": [Object.fromEntries([...Array(11).keys()].map((i) => [`player-${i}`, `C${i}`])), Object.fromEntries([...Array(11).keys()].map((i) => [`C${i}`, `u${i}`]))],
      };
      for (const [k, [sc, u]] of Object.entries(orders)) row(`replaySeatOrder: ${k}`, tryRun(() => h.B.replaySeatOrder(sc, u)));
      // ── the refusal texts ──
      h.B._setGame({ seats: new Map(), slotColor: { "player-0": "Red", "player-1": "White", "player-2": "Blue" }, slotNames: {}, turnOwners: { 4: "player-0", 5: "player-9" } });
      const where = { step: 5, total: 8, turn: 4, phase: "main1", seat: 2, prompt: "Choose targets", parts: ["rng", "z1"], input: "x" };
      const refusals = {
        "diverged, everything": { reason: "diverged", where }, "diverged, no where": { reason: "diverged" }, "diverged, where not an object": { reason: "diverged", where: "step 5" },
        "diverged, every part": { reason: "diverged", where: { ...where, parts: ["rng", "ids", "turn", "stack", "prompt", "pl0", "z2", "pl9", "z", "q1", 7] } },
        "diverged, step 0 seat 0": { reason: "diverged", where: { step: 0, total: 0, turn: 0, seat: 0, phase: "upkeep", prompt: "" } },
        "diverged, a turn whose owner has no colour": { reason: "diverged", where: { step: 1, turn: 5, phase: "draw" } },
        "diverged, an unknown phase": { reason: "diverged", where: { turn: 4, phase: "weird" } }, "diverged, a long prompt": { reason: "diverged", where: { prompt: "p".repeat(200), seat: 1 } },
        "engineBuild": { reason: "engineBuild", want: "a", got: "b" }, "engineBuild, none said": { reason: "engineBuild" },
        "notReplayable": { reason: "notReplayable" }, "seats": { reason: "seats" }, "busy": { reason: "busy" }, "unreadable": { reason: "unreadable" }, "deck": { reason: "deck" },
        "unknown": { reason: "x".repeat(100) }, "no reason": {}, "engineError": { reason: "engineError" }, "aborted": { reason: "aborted" },
      };
      for (const [k, ev] of Object.entries(refusals)) row(`refusalText: ${k}`, tryRun(() => h.B.refusalText(ev)));
      h.B._setGame(null);
      row("refusalText: no game", tryRun(() => h.B.refusalText({ reason: "diverged", where })));
      // ── the offer message ──
      const entry = (o = {}) => ({ facts: { turn: 7, end: null, ...o.facts }, mtime: NOW - DAY });
      const msgs = {
        "plain": { id: OPEN, entry: entry(), side: { savedAt: NOW - 2 * DAY, game: { mode: "standard" } }, colors: ["White", "Red"], accepted: new Set() },
        "one accepted": { id: OPEN, entry: entry(), side: { savedAt: NOW, game: {} }, colors: ["White", "Red"], accepted: new Set(["Red"]) },
        "savedAt missing: the journal's time": { id: OPEN, entry: entry(), side: { game: {} }, colors: ["White"], accepted: new Set() },
        "savedAt 0": { id: OPEN, entry: entry(), side: { savedAt: 0, game: {} }, colors: ["White"], accepted: new Set() },
        "savedAt garbage": { id: OPEN, entry: entry(), side: { savedAt: "soon", game: {} }, colors: ["White"], accepted: new Set() },
        "engine error note": { id: OPEN, entry: entry({ facts: { end: { reason: "engineError" } } }), side: { savedAt: NOW, game: {} }, colors: ["White"], accepted: new Set() },
        "turn null": { id: OPEN, entry: entry({ facts: { turn: null } }), side: { savedAt: NOW, game: {} }, colors: [], accepted: new Set() },
      };
      for (const [k, o] of Object.entries(msgs)) row(`offerMessage: ${k}`, tryRun(() => h.B.offerMessage(o)));
      h.B._saves.seated = new Set(["White"]);
      row("offerMessage: an unseated colour is not waited for", tryRun(() => h.B.offerMessage({ ...msgs.plain, accepted: new Set() })));
      harness.restore();
    }

    // ── which journal is offered, and why the others are not ──
    {
      const files = {};
      for (const f of fs.readdirSync(FIX)) if (/\.(mtgj|bridge\.json)$/.test(f)) files[f] = fs.readFileSync(path.join(FIX, f), "utf8");
      const add = (id, recs, side = side4(), tail = "") => { files[`${id}.mtgj`] = recs.map(line).join("") + tail; if (side) files[`${id}.bridge.json`] = typeof side === "string" ? side : JSON.stringify(side); };
      add("20261101-000000-v2", [header("v2", { v: 2 }), ...PLAYED]);
      add("20261101-000001-noreplayable", [(({ replayable, ...x }) => x)(header("a")), ...PLAYED]);
      add("20261101-000002-replayablestring", [header("a", { replayable: "yes" }), ...PLAYED]);
      add("20261101-000003-nojournaldir", [header("a", { replayable: false, why: "noJournalDir" }), ...PLAYED]);
      add("20261101-000004-botplayer", [header("a", { request: { players: [{ name: "a" }, { name: "b", bot: true }] } }), ...PLAYED]);
      add("20261101-000005-aiplayer", [header("a", { request: { players: [{ name: "a", ai: true }] } }), ...PLAYED]);
      add("20261101-000006-botwhy", [header("a", { replayable: false, why: "bot" })]);
      add("20261101-000007-continued", [header("a"), ...PLAYED, { t: "E", n: 8, reason: "continued", next: "z" }]);
      add("20261101-000008-diverged", [header("a"), ...PLAYED, { t: "E", n: 8, reason: "replayDiverged" }]);
      add("20261101-000009-closedreason", [header("a"), ...PLAYED, { t: "E", n: 8, reason: "closed" }]);
      add("20261101-000010-tailintrailer", [header("a"), ...PLAYED, { t: "E", n: 8, reason: "gameOver", transportTail: 1 }]);
      add("20261101-000011-noinputs", [header("a")]);
      add("20261101-000012-nothingbutbad", [], side4(), "zzzz\n");
      add("20261101-000013-emptyseats", [header("a"), ...PLAYED], { ...side4(), seats: [] });
      add("20261101-000014-noslotcolor", [header("a"), ...PLAYED], (() => { const s = side4(); delete s.game.slotColor; return s; })());
      add("20261101-000015-slotgap", [header("a"), ...PLAYED], (() => { const s = side4(); s.game.slotColor = { "player-0": "Red", "player-1": "White", "player-3": "Blue" }; return s; })());
      add("20261101-000016-sidecarbroken", [header("a"), ...PLAYED], "{not json");
      add("20261101-000017-notableseats", [header("a"), ...PLAYED], (() => { const s = side4(); delete s.game.tableSeats; return s; })());
      add("20261101-000018-nobuild", [(({ engineBuild, ...x }) => x)(header("a")), ...PLAYED]);
      add("20261101-000019-nullseat", [header("a"), ...PLAYED], (() => { const s = side4(); s.game.slotColor["player-3"] = null; return s; })());
      add("20261101-000020-emptyfile", [], side4(), "");
      add("20261101-000025-norequest", [(({ request, ...x }) => x)(header("a")), ...PLAYED]);
      add("20261101-000027-threeplayers", [header("a", { request: { players: [{ name: "a" }, { name: "b" }, { name: "c" }] } }), ...PLAYED]);
      files["bad id.mtgj"] = line(header("a")) + PLAYED.map(line).join("");
      files["20261101-000021-tmp.mtgj.tmp"] = line(header("a"));
      const dir = newDir(files);
      fs.mkdirSync(path.join(dir, "20261101-000022-adir.mtgj"));
      fs.writeFileSync(path.join(dir, "20261101-000023-closedbad.mtgj"), files[`${OPEN}.mtgj`]);
      fs.writeFileSync(path.join(dir, "20261101-000023-closedbad.bridge.json"), files[`${OPEN}.bridge.json`]);
      fs.writeFileSync(path.join(dir, "20261101-000023-closedbad.closed.json"), "{broken");
      fs.writeFileSync(path.join(dir, "20261101-000024-closednowhy.mtgj"), files[`${OPEN}.mtgj`]);
      fs.writeFileSync(path.join(dir, "20261101-000024-closednowhy.bridge.json"), files[`${OPEN}.bridge.json`]);
      fs.writeFileSync(path.join(dir, "20261101-000024-closednowhy.closed.json"), "{}");
      for (const build of [BUILD, null, "eb-old"]) {
        const h = load(dir, build);
        row(`scanSaves (build ${build})`, tryRun(() => h.B.scanSaves().map((e) => [e.id, e.offer, e.open, e.why, e.facts?.turn ?? null, e.facts?.inputs ?? null, e.facts?.torn ?? null])));
        const m0 = h.effects.length;
        const said = tryRun(() => h.B.onTTS({ t: "saves", color: "White", text: "" }));
        if (said.threw) row(`mtg saves list threw (build ${build})`, said);
        await settle(h);
        row(`mtg saves list (build ${build})`, { effects: effectsOf(h, m0, dir) });
        harness.restore();
      }
      const h = load(dir);
      const hello = tryRun(() => h.B.onTTS({ t: "hello", tableSeats: ["White", "Brown", "Red", "Yellow", "Teal", "Blue"] }));
      await settle(h);
      row("scanSaves on the 6-seat table", hello.threw ? hello : tryRun(() => h.B.scanSaves().filter((e) => e.offer).map((e) => e.id)));
      harness.restore();
      row("the folder after the scans (nothing deleted: all young)", { value: dirState(dir) });
      // sidecars whose lists are not lists, alone in a folder (a throw here took the whole scan with it)
      for (const [k, sc] of [["seats a string", { ...side4(), seats: "White" }], ["slotColor a string", (() => { const x = side4(); x.game.slotColor = "Red"; return x; })()], ["harmless an object", { ...side4(), harmless: { color: "Yellow" } }]]) {
        const d = newDir({ [`${OPEN}.mtgj`]: fixture(OPEN), [`${OPEN}.bridge.json`]: JSON.stringify(sc) });
        const h2 = load(d);
        row(`scanSaves: a sidecar with ${k}`, tryRun(() => h2.B.scanSaves().map((e) => [e.id, e.offer, e.why])));
        harness.restore();
      }
    }

    // ── the rotation, both sides of each limit ──
    {
      const SIDE = fixture(OPEN, ".bridge.json");
      const fin = fixture("20261201-100000-finished");
      const files = {
        "20261001-000000-fin13d.mtgj": fin, "20261001-000001-fin14dless.mtgj": fin, "20261001-000002-fin14dmore.mtgj": fin, "20261001-000002-fin14dmore.bridge.json": "{}", "20261001-000011-fin14dexact.mtgj": fin,
        "20261001-000003-open100d.mtgj": fixture(OPEN), "20261001-000004-err30d.mtgj": fixture("20261204-100000-engineerror"),
        "20261001-000005-ai30d.mtgj": fixture("20261205-100000-ai"), "20261001-000006-tail30d.mtgj": fixture("20261203-100000-transport"),
        // (the open ones with their sidecars; nosidecar100d: open, but never offerable)
        "20261001-000003-open100d.bridge.json": SIDE, "20261001-000004-err30d.bridge.json": SIDE, "20261001-000006-tail30d.bridge.json": SIDE,
        "20261001-000012-nosidecar100d.mtgj": fixture(OPEN),
        "20261001-000007-closed30d.mtgj": fixture(OPEN), "20261001-000007-closed30d.closed.json": JSON.stringify({ at: "x", why: "discarded" }),
        "20261001-000008-closedtoday.mtgj": fixture(OPEN), "20261001-000008-closedtoday.closed.json": JSON.stringify({ at: "x", why: "discarded" }),
        "20261001-000009-cont20d.mtgj": fixture(OPEN) + line({ t: "E", n: 8, reason: "continued" }), "20261001-000010-unreadable20d.mtgj": "zz\n",
      };
      const dir = newDir(files);
      const days = { fin14dexact: 14, fin13d: 13, fin14dless: 14 - 1 / 86400000, fin14dmore: 14 + 1 / 86400000, open100d: 100, nosidecar100d: 100, err30d: 30, ai30d: 30, tail30d: 30, closed30d: 30, closedtoday: 30, cont20d: 20, unreadable20d: 20 };
      for (const n of fs.readdirSync(dir)) { const k = n.split("-")[2].split(".")[0]; if (days[k] != null) age(dir, n, k === "closedtoday" && n.endsWith(".closed.json") ? 0 : days[k]); }
      const h = load(dir);
      const m0 = h.effects.length;
      const left = h.B.rotateSaves(h.B.scanSaves(NOW), NOW);
      row("rotateSaves: 14 days, open, engine error, AI, closed, continued", { value: { returned: left.map((e) => e.id), files: dirState(dir) }, effects: effectsOf(h, m0, dir) });
      harness.restore();
      // the 50-file cap: 49, 50, 51 and 53 finished young journals beside one open one
      for (const n of [49, 50, 51, 53]) {
        const fl = { [`${OPEN}.mtgj`]: fixture(OPEN), [`${OPEN}.bridge.json`]: SIDE };
        for (let k = 0; k < n; k++) fl[`20261101-${String(100000 + k)}-done.mtgj`] = fin;
        const d = newDir(fl);
        for (let k = 0; k < n; k++) age(d, `20261101-${String(100000 + k)}-done.mtgj`, (n - k) / 1440);
        age(d, `${OPEN}.mtgj`, 5);
        const h2 = load(d);
        h2.B.rotateSaves(h2.B.scanSaves(NOW), NOW);
        const names = fs.readdirSync(d).filter((x) => x.endsWith(".mtgj"));
        row(`rotateSaves: cap with ${n} finished + 1 open`, { value: { count: names.length, open: names.includes(`${OPEN}.mtgj`), gone: Array.from({ length: n }, (_, k) => `20261101-${String(100000 + k)}-done.mtgj`).filter((x) => !names.includes(x)) } });
        harness.restore();
      }
      // the cap when every journal is open: nothing goes
      const fl = {};
      for (let k = 0; k < 52; k++) { fl[`20261101-${String(100000 + k)}-open.mtgj`] = fixture(OPEN); fl[`20261101-${String(100000 + k)}-open.bridge.json`] = SIDE; }
      const d = newDir(fl);
      const h3 = load(d);
      h3.B.rotateSaves(h3.B.scanSaves(NOW), NOW);
      row("rotateSaves: 52 open journals, none deleted", { value: fs.readdirSync(d).filter((x) => x.endsWith(".mtgj")).length });
      harness.restore();
    }

    // ── the offer, the vote, the commands (through onTTS) ──
    const flow = async (name, ids, steps, opts = {}) => {
      const files = {};
      for (const id of ids) for (const ext of [".mtgj", ".bridge.json"]) { const p = path.join(FIX, `${id}${ext}`); if (fs.existsSync(p)) files[`${id}${ext}`] = fs.readFileSync(p, "utf8"); }
      const dir = opts.dir || newDir(files);
      const h = load(dir);
      const m0 = h.effects.length;
      for (const s of steps) { if (typeof s === "function") await s(h); else h.B.onTTS(s); await settle(h); }
      row(name, { effects: effectsOf(h, m0, dir), value: { files: dirState(dir), offer: h.B._saves.offer ? { id: h.B._saves.offer.id, accepted: [...h.B._saves.offer.accepted] } : null, game: h.B._getGame() ? { replay: h.B._getGame().replay ?? null, seats: [...h.B._getGame().seats.keys()] } : null } });
      closeAll(h);
      harness.restore();
    };
    const seated = ["White", "Red", "Blue"];
    await flow("hello: offered", [OPEN], [{ t: "hello", seated }]);
    await flow("hello: no folder", [], [{ t: "hello" }], { dir: path.join(ROOT, "missing") });
    await flow("hello again: the same offer again", [OPEN], [{ t: "hello", seated }, { t: "hello", again: true, seated }]);
    await flow("hello: an engine error's offer", ["20261204-100000-engineerror"], [{ t: "hello" }]);
    await flow("vote: all three", [OPEN], [{ t: "hello", seated }, ...seated.map((c) => ({ t: "saveVote", color: c, id: OPEN, accept: true }))]);
    await flow("vote: seated said with the vote", [OPEN], [{ t: "hello" }, { t: "saveVote", color: "White", id: OPEN, accept: true, seated: ["White"] }]);
    await flow("vote: seated never said: every save colour", [OPEN], [{ t: "hello" }, { t: "saveVote", color: "White", id: OPEN, accept: true }, { t: "saveVote", color: "Red", id: OPEN, accept: true }]);
    await flow("vote: twice by one colour", [OPEN], [{ t: "hello", seated }, { t: "saveVote", color: "White", id: OPEN, accept: true }, { t: "saveVote", color: "White", id: OPEN, accept: true }]);
    await flow("vote: no id counts for the offer", [OPEN], [{ t: "hello", seated: ["White"] }, { t: "saveVote", color: "White", accept: true }]);
    await flow("vote: another id", [OPEN], [{ t: "hello", seated }, { t: "saveVote", color: "White", id: "zz", accept: true }]);
    await flow("vote: a colour not in the save", [OPEN], [{ t: "hello", seated }, { t: "saveVote", color: "Yellow", id: OPEN, accept: true }]);
    await flow("vote: no colour", [OPEN], [{ t: "hello", seated }, { t: "saveVote", id: OPEN, accept: true }]);
    await flow("vote: accept \"true\" (a string) declines", [OPEN], [{ t: "hello", seated }, { t: "saveVote", color: "Red", id: OPEN, accept: "true" }]);
    await flow("vote: accept missing declines", [OPEN], [{ t: "hello", seated }, { t: "saveVote", color: "Red", id: OPEN }]);
    await flow("vote: with no offer", [], [{ t: "saveVote", color: "Red", id: OPEN, accept: true }]);
    await flow("start: declines the offer", [OPEN], [{ t: "hello", seated }, { t: "saveVote", color: "White", id: OPEN, accept: true }, { t: "start", seats: ["White", "Red"] }]);
    await flow("mtg continue: offers and votes", [OPEN], [{ t: "saves", color: "White", text: "continue" }]);
    await flow("mtg continue: nothing to continue", ["20261201-100000-finished"], [{ t: "saves", color: "White", text: "continue" }]);
    await flow("mtg continue: no colour (the host)", [OPEN], [{ t: "hello", seated }, { t: "saves", text: "Continue " }]);
    await flow("mtg discard", [OPEN], [{ t: "hello", seated }, { t: "saves", color: "Red", text: "discard" }]);
    await flow("mtg discard: nothing offered", [], [{ t: "saves", color: "Red", text: "discard" }]);
    await flow("mtg saves retry: after a discard", [OPEN], [{ t: "hello", seated }, { t: "saves", color: "Red", text: "discard" }, { t: "saves", color: "Red", text: `saves retry ${OPEN}` }]);
    await flow("mtg saves retry: a path is refused", [OPEN], [{ t: "saves", color: "Red", text: "retry ../../x" }]);
    await flow("mtg saves retry: an unknown id", [OPEN], [{ t: "saves", color: "Red", text: "retry 20990101-000000-none" }]);
    await flow("mtg saves retry: a finished one", ["20261201-100000-finished"], [{ t: "saves", color: "Red", text: "retry 20261201-100000-finished" }]);
    await flow("mtg saves: empty folder", [], [{ t: "saves", color: "Red", text: "" }]);
    await flow("mtg saves: more than 20", [], [async (h) => { for (let k = 0; k < 23; k++) fs.writeFileSync(path.join(h.B._saves.dir, `20261101-${String(100000 + k)}-x.mtgj`), fixture("20261201-100000-finished")); }, { t: "saves", color: "Red", text: "" }]);
    await flow("mtg saves: the old discard, 30 days on, then retry", [], [async (h) => {
      const d = h.B._saves.dir;
      fs.writeFileSync(path.join(d, `${OPEN}.mtgj`), fixture(OPEN)); fs.writeFileSync(path.join(d, `${OPEN}.bridge.json`), fixture(OPEN, ".bridge.json"));
      age(d, `${OPEN}.mtgj`, 30);
    }, { t: "hello", seated }, { t: "saves", color: "Red", text: "discard" }, { t: "hello", again: true, seated }, { t: "saves", color: "Red", text: `retry ${OPEN}` }]);

    // ── the replay on the fake relay ──
    const replay = async (name, drive, opts = {}) => {
      const files = {};
      for (const ext of [".mtgj", ".bridge.json"]) files[`${OPEN}${ext}`] = fixture(OPEN, ext);
      const dir = newDir(files);
      const h = load(dir);
      const m0 = h.effects.length;
      const r = await toStarted(h, opts.seated);
      const m1 = h.effects.length;
      if (drive) await drive(h, r);
      await settle(h);
      const g = h.B._getGame();
      row(name, { effects: effectsOf(h, opts.all ? m0 : m1, dir), value: { files: dirState(dir), game: g ? { replay: g.replay ?? null, replayedFrom: g.replayedFrom ?? null, journalId: g.journalId ?? null, over: !!g.over, stopped: g.stopped ?? null, started: !!g.started, fxJump: g.fxJump ?? null } : null, offer: h.B._saves.offer?.id ?? null } });
      closeAll(h);
      harness.restore();
    };
    await replay("replay: set up and started", null, { all: true });
    await replay("replay: set up with two seated (Blue away)", null, { all: true, seated: ["White", "Red"] });
    await replay("replay: progress, repeats, another id, garbage", async (h, { sock }) => {
      for (const step of [100, 100, 200]) display(sock, { type: "replayProgress", journalId: OPEN, step, total: 812, turn: 2 });
      display(sock, { type: "replayProgress", journalId: "other", step: 300, total: 812, turn: 2 });
      display(sock, { type: "replayProgress", step: 400, total: 812, turn: 3 }); // (no id: taken)
      display(sock, { type: "replayDance", journalId: OPEN });
      display(sock, null);
      display(sock, "text");
    });
    await replay("replay: done", async (h, { sock }) => { display(sock, { type: "replayDone", journalId: OPEN, step: 812, turn: 7, newJournalId: "20261213-120000-new" }); });
    await replay("replay: done, no new id", async (h, { sock }) => { display(sock, { type: "replayDone", journalId: OPEN, step: 812, turn: 7 }); });
    await replay("replay: done, a new id that is a path", async (h, { sock }) => { display(sock, { type: "replayDone", journalId: OPEN, step: 812, turn: 7, newJournalId: "../x" }); });
    await replay("replay: done then GameAborted later", async (h, { sock }) => { display(sock, { type: "replayDone", journalId: OPEN, turn: 7, newJournalId: "20261213-120000-new" }); await h.settle(); frame(sock.Red, { type: "GameAborted", room_id: "room-new" }); });
    await replay("replay: refused (diverged), then the abort and a fatal", async (h, { sock, g }) => {
      g.turnOwners = { 4: "player-0" };
      display(sock, { type: "replayRefused", journalId: OPEN, reason: "diverged", where: { step: 5, total: 8, turn: 4, phase: "main1", seat: 2, prompt: "Choose targets", parts: ["rng", "z1"] } });
      for (const c of people(sock)) frame(sock[c], { type: "GameAborted", room_id: "room-new" });
      frame(sock.Red, { type: "StateUpdate", state: { kind: "fatal", forPlayer: "player-0", message: "x" } });
    });
    await replay("replay: refused (busy)", async (h, { sock }) => { display(sock, { type: "replayRefused", journalId: OPEN, reason: "busy" }); });
    await replay("replay: refused for another id", async (h, { sock }) => { display(sock, { type: "replayRefused", journalId: "other", reason: "busy" }); });
    await replay("replay: a fatal while replaying", async (h, { sock }) => {
      display(sock, { type: "replayProgress", journalId: OPEN, step: 100, total: 812, turn: 2 });
      frame(sock.Red, { type: "StateUpdate", state: { kind: "fatal", forPlayer: "player-0", message: "java.lang.NullPointerException\n at x" } });
      for (const c of people(sock)) frame(sock[c], { type: "GameAborted", room_id: "room-new" });
    });
    await replay("replay: the room aborted while replaying", async (h, { sock }) => {
      display(sock, { type: "replayProgress", journalId: OPEN, step: 100, total: 812, turn: 2 });
      for (const c of people(sock)) frame(sock[c], { type: "GameAborted", room_id: "room-new" });
    });
    await replay("replay: the node's replaying error", async (h, { sock }) => {
      frame(sock.Red, { type: "StateUpdate", state: { kind: "error", forPlayer: "player-0", error: { code: "replaying" } } });
      frame(sock.Red, { type: "Error", code: "replaying", message: "replaying" });
    });
    await replay("replay: mtg reset while replaying", async (h) => { h.B.onTTS({ t: "reset", color: "White" }); h.B.resetGame("Reset."); });
    await replay("replay: Start while replaying", async (h) => { h.B.onTTS({ t: "start", seats: ["White", "Red"] }); });
    await replay("replay: events with no replay running", async (h, { sock }) => {
      display(sock, { type: "replayDone", journalId: OPEN, turn: 7, newJournalId: "20261213-120000-new" });
      await h.settle();
      display(sock, { type: "replayProgress", journalId: OPEN, step: 1 });
      display(sock, { type: "replayRefused", journalId: OPEN, reason: "busy" });
    });
    // the seat order can't be made (a sidecar's slot gone): refused by the bridge itself
    {
      const s = side4(); s.game.slotColor = { "player-0": "Red", "player-1": "White", "player-2": "Blue", "player-3": "Green" }; s.harmless = [{ color: "Green", username: "tts-Green-g1" }];
      const dir = newDir({ [`${OPEN}.mtgj`]: fixture(OPEN), [`${OPEN}.bridge.json`]: JSON.stringify(s) });
      const h = load(dir);
      const m0 = h.effects.length;
      h.B.onTTS({ t: "hello", seated });
      await settle(h);
      row("offer: a sidecar whose harmless bot sits at a colour off the table", { effects: effectsOf(h, m0, dir), value: { offer: h.B._saves.offer?.id ?? null, why: h.B.scanSaves().map((e) => e.why) } });
      harness.restore();
    }

    // ── the recording side: the board's journal, the sidecar, the markers; the engine stopping ──
    const recording = async (name, drive) => {
      const dir = newDir();
      const h = load(dir);
      const seat = new h.B.Seat("White", "neheb_minotaur_commander", { username: "tts-White-w1", slot: "player-0", roomId: "room-1" });
      const red = new h.B.Seat("Red", "neheb_minotaur_commander", { username: "tts-Red-r1", slot: "player-1", roomId: "room-1" });
      h.B._setGame({ seats: new Map([["White", seat], ["Red", red]]), bots: 0, total: 2, playerOrder: ["tts-White-w1", "tts-Red-r1"], slotNames: { "player-0": "White", "player-1": "Red" },
        slotColor: { "player-0": "White", "player-1": "Red" }, started: true, closing: false, fromTable: true, sentStatic: {}, sentZones: {}, deckNames: new Set() });
      const m0 = h.effects.length;
      await drive(h, seat, dir);
      await settle(h);
      const g = h.B._getGame();
      row(name, { effects: effectsOf(h, m0, dir), value: { files: dirState(dir), game: g ? { journalId: g.journalId ?? null, journalClosed: g.journalClosed ?? null, journalReplayable: g.journalReplayable ?? null, stopped: g.stopped ?? null } : null, offer: h.B._saves.offer?.id ?? null } });
      closeAll(h);
      harness.restore();
    };
    const J = (o) => ({ journal: { journalId: "20261213-130000-rec", replayable: true, why: null, step: 3, ...o } });
    await recording("record: journal noted, sidecar written", async (h) => { h.B.noteJournal(J()); h.B.saveResume(); });
    await recording("record: AI seats said once, no sidecar", async (h) => { h.B.noteJournal(J({ replayable: false, why: "ai" })); h.B.noteJournal(J({ replayable: false, why: "ai" })); h.B.saveResume(); });
    await recording("record: a journal view that doesn't say replayable", async (h) => { h.B.noteJournal({ journal: { journalId: "20261213-130000-rec", step: 1 } }); h.B.saveResume(); });
    await recording("record: not replayable for another reason: not said", async (h) => { h.B.noteJournal(J({ replayable: false, why: "noJournalDir" })); });
    await recording("record: bad ids ignored", async (h) => { for (const id of ["../evil", "", "a b", "x".repeat(81), 5, null]) h.B.noteJournal({ journal: { journalId: id } }); h.B.noteJournal({}); h.B.noteJournal(null); });
    await recording("record: the journal changes, the closed flag resets", async (h) => { h.B.noteJournal(J()); h.B._getGame().journalClosed = true; h.B.noteJournal(J({ journalId: "20261213-140000-two" })); h.B.resetGame("Reset."); });
    await recording("record: mtg reset closes it (reset)", async (h) => { h.B.noteJournal(J()); h.B.resetGame("Reset."); });
    await recording("record: reset with no closedWhy leaves it", async (h) => { h.B.noteJournal(J()); h.B.resetGame("Reset.", null); });
    await recording("record: reset twice writes once", async (h) => { h.B.noteJournal(J()); h.B.resetGame("Reset."); h.B.resetGame("Reset."); });
    await recording("record: an engine fatal (not replaying)", async (h, seat, dir) => {
      h.B.noteJournal(J());
      fs.writeFileSync(path.join(dir, "20261213-130000-rec.mtgj"), [header("rec"), ...PLAYED, { t: "E", n: 5, reason: "engineError" }].map(line).join(""));
      h.B.saveResume();
      await settle(h);
      seat.ws.emit("message", JSON.stringify({ type: "StateUpdate", state: { kind: "fatal", forPlayer: "player-0", message: "java.lang.IllegalStateException: x" } }));
    });
    await recording("record: the relay's abort of a running game", async (h, seat) => {
      h.B.noteJournal(J());
      seat.ws.emit("message", JSON.stringify({ type: "GameAborted", room_id: "room-1" }));
    });
    await recording("record: a stopped game, then Start", async (h, seat) => {
      h.B.noteJournal(J());
      seat.ws.emit("message", JSON.stringify({ type: "StateUpdate", state: { kind: "fatal", forPlayer: "player-0", message: "boom" } }));
      await settle(h);
      h.B.onTTS({ t: "start", seats: ["White", "Red"] });
    });
  } finally {
    try { harness.restore(); } catch { /* restored */ }
    try { fs.rmSync(ROOT, { recursive: true, force: true }); } catch { /* best effort */ }
  }
  return out;
}

module.exports = { runAll };
