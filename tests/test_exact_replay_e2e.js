// Exact replay end to end (docs/exact-replay-spec.md): the real bridge (bridge/bridge.js, a child process) against a
// private engine stack (mtg-relay:<tag> + mtg-forge-node:<tag>, own network, own names, own localhost port) whose node
// writes its journals into a temp folder the bridge reads (SELF_HOSTED_NODE_JOURNAL_DIR bind-mounted, MTG_JOURNAL_DIR).
// A scripted table (a TCP server where the bridge sends, and messages to the bridge's TTS port) plays the game.
//   main      hello, decks, Start, a few dozen answers in a 2-player human game; then the node container is killed and
//             the bridge too, its resume file aged past the 50 s rejoin window; a fresh node and bridge on the same
//             folder. The table must be offered the save (its turn, its seats), Continue from both colours must replay it
//             (replay progress, done, started.replay) and the board after must be the board before the kill: life,
//             zones by card name, turn, step, active player, priority, the open question.
//   refusal   the same save with one input's digest spoiled (CRC made valid again): the refusal text names that step,
//             no question is asked, the journal is left as it was, a closed marker says "refused" with the step.
//   declined  the same save, New game from one colour: closed marker "discarded", and a fresh bridge offers nothing.
// Gates don't need Docker: this one is in tools/deploy.js NOT_GATES. Break-it: tools/mutate-exact-replay-e2e.js.
//   ENGINE_TAG=<tag> node tmp/slot.js node tests/test_exact_replay_e2e.js [--only main|refusal|declined] [--answers N]
// (default tag eb-replay; ENGINE_RELAY=<tag> for another relay image; E2E_KEEP=1 keeps the temp folder and its logs)
require("./no-live-ports");
const fs = require("fs");
const os = require("os");
const path = require("path");
const net = require("net");
const http = require("http");
const zlib = require("zlib");
const crypto = require("crypto");
const { spawn, spawnSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const TAG = process.env.ENGINE_TAG || "eb-replay";
const NODE_IMAGE = `mtg-forge-node:${TAG}`, RELAY_IMAGE = `mtg-relay:${process.env.ENGINE_RELAY || TAG}`;
const BRIDGE = path.resolve(process.env.BRIDGE_PATH || path.join(ROOT, "bridge", "bridge.js"));
const argOf = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const ONLY = argOf("only", null);
const ANSWERS = Number(argOf("answers", 40));
const ROOM = "tts-commander";
const SEATED = ["White", "Red"];
const DECKS = { White: "kykar_winds_fury", Red: "miles_spider_verse_commander" };
const ZONES = ["hand", "battlefield", "graveyard", "exile", "command"];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

let failed = 0, passed = 0;
const ok = (name, cond, why) => {
  if (cond) { passed++; console.log(`ok   ${name}`); } else { failed++; console.log(`FAIL ${name}${why !== undefined ? `: ${String(why).slice(0, 900)}` : ""}`); }
  return !!cond;
};
const same = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
const want = (cond, why) => { if (!cond) throw new Error(why); };

// ───── docker: a private relay + node; the node can be killed and started again on a journal folder ─────
const dq = (args) => spawnSync("docker", args, { encoding: "utf8", env: { ...process.env, MSYS_NO_PATHCONV: "1" } });
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
class Stack {
  constructor() {
    const id = `${process.pid}-${Date.now().toString(36)}`;
    Object.assign(this, { net: `mtg-e2e-replay-net-${id}`, relay: `mtg-e2e-replay-relay-${id}`, node: `mtg-e2e-replay-node-${id}`, nodeStarts: 0 });
  }
  async up() {
    this.port = await freePort();
    want(dq(["network", "create", this.net]).status === 0, `network ${this.net} not made`);
    const r = dq(["run", "-d", "--name", this.relay, "--network", this.net, "-p", `127.0.0.1:${this.port}:9443`, "-e", "MANABREW_SERVER_KEY=tts-local", RELAY_IMAGE]);
    want(r.status === 0, `relay did not start: ${r.stderr}`);
    await sleep(1500);
  }
  // a fresh node on this journal folder (the one before it is removed); resolves once its room is made
  async startNode(jdir) {
    dq(["rm", "-f", this.node]);
    this.nodeStarts++;
    const r = dq(["run", "-d", "--name", this.node, "--network", this.net, "--cpus", "2", "-v", `${jdir}:/j`,
      "-e", `SELF_HOSTED_NODE_RELAY_URL=ws://${this.relay}:9443`, "-e", "SELF_HOSTED_NODE_SERVER_KEY=tts-local",
      "-e", `SELF_HOSTED_NODE_ROOM_NAME=${ROOM}`, "-e", "SELF_HOSTED_NODE_ENGINE_BACKEND=forge", "-e", "SELF_HOSTED_NODE_FORMAT=commander",
      "-e", "SELF_HOSTED_NODE_MAX_PLAYERS=4", "-e", "SELF_HOSTED_NODE_AUTO_START=true", "-e", `SELF_HOSTED_NODE_ENGINE_BUILD=${TAG}`,
      "-e", "SELF_HOSTED_NODE_JOURNAL_DIR=/j", "-e", "RUST_LOG=self_hosted_node=info", NODE_IMAGE]);
    want(r.status === 0, `node did not start: ${r.stderr}`);
    const t0 = Date.now();
    for (;;) {
      const l = dq(["logs", this.node]);
      // (the room of THIS start: a node started again logs from scratch, its container being new)
      if (/room created/.test(l.stdout + l.stderr)) break;
      if (Date.now() - t0 > 150000) throw new Error(`the node made no room in 150 s: ${(l.stdout + l.stderr).slice(-1500)}`);
      await sleep(1000);
    }
    await sleep(1000);
  }
  killNode() { dq(["kill", this.node]); }
  logs() { const l = dq(["logs", this.node]); return `${l.stdout}${l.stderr}`; }
  down() { dq(["rm", "-f", this.relay, this.node]); dq(["network", "rm", this.net]); }
}

// ───── the table: where the bridge sends (its --tts-out), and messages to the bridge (its --tts-in) ─────
class Table {
  constructor() { this.msgs = []; this.board = new Board(); this.prompts = {}; this.seq = 0; this.bridgePort = null; }
  listen() {
    return new Promise((resolve) => {
      this.server = net.createServer((sock) => {
        const chunks = [];
        sock.on("data", (c) => chunks.push(c));
        sock.on("end", () => { this.take(Buffer.concat(chunks).toString("utf8")); sock.end(); });
        sock.on("error", () => {});
      });
      this.server.listen(0, "127.0.0.1", () => { this.port = this.server.address().port; resolve(); });
    });
  }
  take(text) {
    let m;
    try { const o = JSON.parse(text); m = { ...JSON.parse(o.customMessage.json), t: o.customMessage.t }; } catch { return; }
    m.seq = ++this.seq; m.at = Date.now();
    this.msgs.push(m);
    if (m.t === "table") this.board.apply(m);
    else if (m.t === "clear") { this.board.reset(); this.prompts = {}; }
    else if (m.t === "prompt" && m.color) {
      if (m.promptId == null) delete this.prompts[m.color];
      else this.prompts[m.color] = m;
    }
  }
  send(m) {
    return new Promise((resolve) => {
      const sock = net.connect(this.bridgePort, "127.0.0.1", () => sock.end(JSON.stringify({ messageID: 4, customMessage: m })));
      sock.on("close", resolve);
      sock.on("error", resolve);
    });
  }
  since(seq, t) { return this.msgs.filter((m) => m.seq > seq && (!t || m.t === t)); }
  chats(seq) { return this.since(seq, "chat").map((m) => m.text); }
  async waitFor(what, pred, ms) {
    const t0 = Date.now();
    for (;;) {
      const m = this.msgs.find(pred);
      if (m) return m;
      if (Date.now() - t0 > ms) throw new Error(`no ${what} in ${Math.round(ms / 1000)} s`);
      await sleep(100);
    }
  }
  // no message but the clocks for this long (the board and the questions have settled)
  async quiet(ms, limit = 60000) {
    const t0 = Date.now();
    for (;;) {
      const last = [...this.msgs].reverse().find((m) => m.t !== "clock");
      if (!last || Date.now() - last.at >= ms) return;
      if (Date.now() - t0 > limit) return;
      await sleep(100);
    }
  }
  close() { try { this.server.close(); } catch {} }
}

// The board as the table holds it: each card's details come once (cards), a zone left out is named in keep
class Board {
  constructor() { this.reset(); }
  reset() { this.names = {}; this.players = {}; this.top = null; this.count = 0; }
  apply(m) {
    this.count++;
    for (const [id, st] of Object.entries(m.cards || {})) if (st?.n) this.names[id] = st.n;
    this.top = { turn: m.turn, step: m.step, active: m.active, priority: m.priority, gameOver: !!m.gameOver, jump: !!m.jump };
    for (const pl of m.players || []) {
      const z = (this.players[pl.color] ??= {});
      Object.assign(z, { life: pl.life, library: pl.library, handCount: pl.handCount });
      for (const k of ZONES) if (!(pl.keep || []).includes(k)) z[k] = pl[k] ?? null;
    }
  }
  card(e, zone) {
    const name = e.n ?? this.names[e.id] ?? (e.fd ? "(face down)" : `#${e.id}`);
    if (zone !== "battlefield") return name;
    const ctr = Object.entries(e.ctr || {}).map(([k, v]) => `${k}:${v}`).join(",");
    return `${name}${e.tap ? " (tapped)" : ""}${ctr ? ` [${ctr}]` : ""}${e.dmg ? ` dmg ${e.dmg}` : ""}`;
  }
  view(prompts) {
    const players = {};
    for (const c of Object.keys(this.players).sort()) {
      const z = this.players[c];
      players[c] = { life: z.life, library: z.library, handCount: z.handCount };
      // (a hand and a battlefield by name, sorted: the table lays them out itself; the piles keep their order)
      for (const k of ZONES) {
        const list = (z[k] || []).map((e) => this.card(e, k));
        players[c][k] = k === "hand" || k === "battlefield" ? list.sort() : list;
      }
    }
    const open = {};
    for (const [c, p] of Object.entries(prompts).sort()) open[c] = { title: p.title, mode: p.mode, options: (p.options || []).map((o) => o.label) };
    return { ...this.top, players, open };
  }
}

// ───── the bridge: a child process, private home, logs and journal folder; fetch made to fail (no downloads) ─────
const CLEAN = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^MTG_|^COMPOSE_PROJECT_NAME$/i.test(k)));
class BridgeProc {
  constructor(tmp, table, journalDir, name) { Object.assign(this, { tmp, table, journalDir, name, out: "" }); }
  async start() {
    this.ttsIn = await freePort();
    this.debug = await freePort();
    const env = { ...CLEAN, MTG_HOME: path.join(this.tmp, "home"), MTG_LOG_DIR: path.join(this.tmp, "logs"), MTG_JOURNAL_DIR: this.journalDir,
      MTG_RESUME_FILE: path.join(this.tmp, "logs", "bridge-game.json"), MTG_TRACE: "1",
      // (no download from the bridge or its worker threads: the ban lists and bracket data stay as they are, offline)
      NODE_USE_ENV_PROXY: "1", HTTPS_PROXY: "http://127.0.0.1:1", HTTP_PROXY: "http://127.0.0.1:1", NO_PROXY: "127.0.0.1,localhost" };
    this.proc = spawn(process.execPath, ["-r", path.join(this.tmp, "offline.js"), BRIDGE, "--tts-in", this.ttsIn, "--tts-out", this.table.port,
      "--debug-port", this.debug, "--relay", `ws://127.0.0.1:${STACK.port}`, "--room", ROOM, "--key", "tts-local"].map(String),
    { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
    const logFile = path.join(this.tmp, "logs", `${this.name}.log`);
    for (const s of [this.proc.stdout, this.proc.stderr]) s.on("data", (d) => { this.out += d; fs.appendFileSync(logFile, d); });
    this.exited = new Promise((r) => this.proc.on("exit", r));
    const t0 = Date.now();
    while (!/Bridge listening for TTS/.test(this.out)) {
      if (this.proc.exitCode != null || Date.now() - t0 > 30000) throw new Error(`${this.name} did not start: ${this.out.slice(-1500)}`);
      await sleep(100);
    }
    this.table.bridgePort = this.ttsIn;
  }
  // the crash: no SIGINT handler, no clean close of the seats
  async kill() { if (this.proc && this.proc.exitCode == null) { this.proc.kill("SIGKILL"); await this.exited; } }
  health() {
    return new Promise((resolve) => {
      http.get({ host: "127.0.0.1", port: this.debug, path: "/health" }, (res) => {
        let b = ""; res.on("data", (d) => { b += d; }); res.on("end", () => { try { resolve(JSON.parse(b)); } catch { resolve(null); } });
      }).on("error", () => resolve(null));
    });
  }
}

// ───── the journal, read here on its own (not with the bridge's reader) ─────
function journalRecords(file) {
  const out = [];
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    const m = /^([0-9a-f]{8}) (.*)$/.exec(line.replace(/\r$/, ""));
    if (!m) break;
    out.push({ crc: m[1], json: m[2], rec: JSON.parse(m[2]) });
  }
  return out;
}
const crcOf = (s) => (zlib.crc32(Buffer.from(s, "utf8")) >>> 0).toString(16).padStart(8, "0");
function journalTurn(file) {
  let inputs = journalRecords(file).map((r) => r.rec).filter((r) => r.t === "I");
  while (inputs.length && inputs.at(-1).origin === "transport") inputs = inputs.slice(0, -1);
  return { turn: inputs.at(-1)?.turn ?? null, inputs };
}
const journals = (dir) => fs.readdirSync(dir).filter((f) => f.endsWith(".mtgj")).map((f) => f.slice(0, -5)).sort();
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };

// ───── the answers: what a careful player presses ─────
function deckEntry(id) {
  const d = JSON.parse(fs.readFileSync(path.join(ROOT, "decks", `${id}.json`), "utf8"));
  const library = [];
  for (const e of d.cards) for (let k = 0; k < (e.count || 1); k++) library.push({ n: e.name });
  return { commander: [{ n: d.commander }], library };
}
const tried = new Set(); // (a card cast once is not cast again: a spell it can't pay for is cancelled, not tried for ever)
function choose(p) {
  const opts = p.options || [];
  const ids = opts.map((o) => String(o.id));
  if (p.mode === "number") return [String(p.min ?? 0)];
  if (p.mode === "multi") return ids.filter((id) => !id.startsWith("__")).slice(0, p.min || 0);
  if (ids.includes("keep")) return ["keep"];
  const land = opts.find((o) => /^Play /.test(String(o.label)));
  if (land) return [land.id];
  const cast = opts.find((o) => /^Cast /.test(String(o.label)) && !tried.has(o.cardId ?? o.label));
  if (cast) { tried.add(cast.cardId ?? cast.label); return [cast.id]; }
  const pay = opts.find((o) => /auto/i.test(String(o.id)) || /^Auto/i.test(String(o.label)));
  if (pay) return [pay.id];
  return [["__pass", "__keep", "ok", "no", "__cancel", "__back"].find((id) => ids.includes(id)) ?? ids[0]];
}
// answers questions until `count` are answered and a question of the engine's own (no sub-step) is open, settled
async function play(table, count) {
  const answered = new Set();
  let n = 0;
  const t0 = Date.now();
  for (;;) {
    await table.quiet(400);
    const open = Object.values(table.prompts).filter((p) => !answered.has(p.seq));
    if (n >= count && open.length && open.every((p) => !p.step)) return n;
    if (!open.length) {
      if (Date.now() - t0 > 600000) throw new Error(`no question to answer (after ${n} answers)`);
      await sleep(200);
      continue;
    }
    const p = open.sort((a, b) => a.seq - b.seq)[0];
    answered.add(p.seq);
    await table.send({ t: "answer", color: p.color, promptId: p.promptId, choice: choose(p) });
    n++;
    if (table.board.top?.gameOver) throw new Error(`the game ended after ${n} answers`);
  }
}

let STACK = null;
async function main() {
  for (const i of [NODE_IMAGE, RELAY_IMAGE]) if (dq(["image", "inspect", i]).status !== 0) { console.log(`FAIL no image ${i}`); process.exit(2); }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mtg-e2e-replay-"));
  const bridges = [];
  const table = new Table();
  STACK = new Stack();
  try {
    // the bridge's home: the decks and preset decks it plays (copies), and the deploy record naming this engine build
    const home = path.join(tmp, "home");
    fs.cpSync(path.join(ROOT, "decks"), path.join(home, "decks"), { recursive: true });
    const presets = [path.join(ROOT, "manabrew", "public", "preset_decks"),
      path.join(path.dirname(path.resolve(ROOT, spawnSync("git", ["rev-parse", "--git-common-dir"], { cwd: ROOT, encoding: "utf8" }).stdout.trim() || ".git")), "manabrew", "public", "preset_decks")]
      .find((d) => fs.existsSync(d));
    if (presets) fs.cpSync(presets, path.join(home, "manabrew", "public", "preset_decks"), { recursive: true });
    fs.mkdirSync(path.join(home, "stack"), { recursive: true });
    fs.writeFileSync(path.join(home, "stack", "deployed.json"), JSON.stringify({ engineBuild: TAG }));
    fs.mkdirSync(path.join(tmp, "logs"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "offline.js"), "globalThis.fetch = async () => { throw new TypeError(\"fetch failed (offline: exact replay e2e)\"); };\n");
    const j1 = path.join(tmp, "j1"), backup = path.join(tmp, "backup");
    for (const d of [j1, backup]) fs.mkdirSync(d);
    await table.listen();
    await STACK.up();
    const bridge = async (name, dir) => { const b = new BridgeProc(tmp, table, dir, name); bridges.push(b); await b.start(); return b; };
    const resumeFile = path.join(tmp, "logs", "bridge-game.json");

    // ── record: a game played on the first node and bridge ──
    await STACK.startNode(j1);
    const b1 = await bridge("bridge-1", j1);
    await table.send({ t: "hello", seated: SEATED });
    await table.send({ t: "timer", on: false }); // (no turn clock: a question waits for the script)
    await table.send({ t: "decks", request: 1, mode: "commander", seats: Object.fromEntries(SEATED.map((c) => [c, deckEntry(DECKS[c])])) });
    const report = await table.waitFor("deck report", (m) => m.t === "deckReport" && m.request === 1, 60000);
    same("record: both table decks ready", report.ready, SEATED);
    const s0 = table.seq;
    await table.send({ t: "start", seats: SEATED, bots: 0, requireReady: true, fromTable: true, mode: "commander" });
    const started = await table.waitFor("started", (m) => m.seq > s0 && m.t === "started", 120000);
    ok("record: a new game, not a replay", !started.replay);
    const answers = await play(table, ANSWERS);
    console.log(`     (${answers} answers, turn ${table.board.top?.turn}, ${table.board.top?.step})`);
    // the sidecar follows the board's journal id every 5 s: the save exists before the crash
    const t1 = Date.now();
    while (!(journals(j1).length === 1 && fs.existsSync(path.join(j1, `${journals(j1)[0]}.bridge.json`))) && Date.now() - t1 < 20000) await sleep(500);
    same("record: one journal and its sidecar in the folder", journals(j1).map((id) => fs.existsSync(path.join(j1, `${id}.bridge.json`))), [true]);
    const id = journals(j1)[0];
    await sleep(6000); // (one more sidecar and resume save with the board as it is now)
    await table.quiet(1500);
    const before = table.board.view(table.prompts);
    ok("record: a question is open at the crash", Object.keys(before.open).length > 0, JSON.stringify(before.open));

    // ── the crash: the node killed, the bridge killed, the rejoin window passed ──
    STACK.killNode();
    await b1.kill();
    const snap = readJson(resumeFile);
    ok("crash: the bridge's resume file was written", !!snap?.seats?.length);
    if (snap) { snap.savedAt -= 120000; fs.writeFileSync(resumeFile, JSON.stringify(snap)); } // (two minutes old: past the 50 s window)
    for (const f of fs.readdirSync(j1)) fs.copyFileSync(path.join(j1, f), path.join(backup, f));
    const jt = journalTurn(path.join(j1, `${id}.mtgj`));
    ok("crash: the journal holds the game's inputs", jt.inputs.length >= answers, `${jt.inputs.length} inputs, ${answers} answers`);
    const header = journalRecords(path.join(j1, `${id}.mtgj`))[0]?.rec;
    same("crash: the journal's header (replayable, this build)", [header?.t, header?.replayable, header?.engineBuild], ["H", true, TAG]);

    if (!ONLY || ONLY === "main") {
      // ── continue: a fresh node and bridge on the same folder ──
      table.board.reset(); table.prompts = {};
      await STACK.startNode(j1);
      const m0 = table.seq;
      const b2 = await bridge("bridge-2", j1);
      ok("continue: the old resume file is not rejoined (past the window)", /saved game not resumed/.test(b2.out), b2.out.slice(-600));
      await table.send({ t: "hello", seated: SEATED });
      const offer = await table.waitFor("saveOffer", (m) => m.seq > m0 && m.t === "saveOffer" && !m.none, 20000).catch((e) => ({ error: e.message }));
      same("offer: the saved game, its turn and seats", [offer.id, offer.turn, (offer.seats || []).map((s) => s.color), offer.waiting], [id, jt.turn, SEATED, SEATED]);
      ok("offer: the turn shown is the board's at the crash", offer.turn === before.turn, `offer ${offer.turn}, board ${before.turn}`);
      const v0 = table.seq;
      await table.send({ t: "saveVote", color: "White", id, accept: true });
      await table.send({ t: "saveVote", color: "Red", id, accept: true });
      const done = await table.waitFor("replay done", (m) => m.seq > v0 && m.t === "replay" && (m.state === "done" || m.state === "refused"), 600000).catch((e) => ({ error: e.message }));
      const reps = table.since(v0, "replay");
      same("replay: starting, then progress, then done", [reps[0]?.state, reps.some((m) => m.state === "progress"), done.state], ["starting", true, "done"]);
      if (done.state === "refused") console.log(`     refused: ${done.text}`);
      ok("replay: progress counts up to the end", reps.filter((m) => m.state === "progress").every((m) => m.total > 0 && m.step <= m.total), JSON.stringify(reps.filter((m) => m.state === "progress").slice(0, 3)));
      same("replay: done at the saved turn", done.turn, jt.turn);
      const st = table.since(v0, "started");
      same("replay: started.replay true, the sidecar's colours", [st[0]?.replay, Object.values(st[0]?.colors || {}).sort()], [true, [...SEATED].sort()]);
      ok("replay: no new game said", !table.chats(v0).some((t) => /Game started/.test(t)), table.chats(v0).join(" | "));
      // the board after: every resend's board in, the question asked again
      const t2 = Date.now();
      while (Object.keys(table.prompts).length < Object.keys(before.open).length && Date.now() - t2 < 60000) await sleep(200);
      await table.quiet(2500);
      const after = table.board.view(table.prompts);
      const jumped = table.since(done.seq ?? v0, "table");
      ok("board after: the first board is a jump (no effects)", jumped[0]?.jump === true, JSON.stringify(jumped[0] && { jump: jumped[0].jump }));
      for (const k of ["turn", "step", "active", "priority"]) same(`board after: ${k}`, after[k], before[k]);
      for (const c of SEATED) {
        for (const k of ["life", "library", "handCount", ...ZONES]) same(`board after: ${c}'s ${k}`, after.players[c]?.[k], before.players[c]?.[k]);
        same(`board after: ${c}'s open question`, after.open[c] ?? null, before.open[c] ?? null);
      }
      // files: the old journal closed as continued, the new one continues it, with the sidecar
      same("files: the old journal closed (continued)", readJson(path.join(j1, `${id}.closed.json`))?.why, "continued");
      const next = journals(j1).find((x) => x !== id);
      const nh = next ? journalRecords(path.join(j1, `${next}.mtgj`))[0]?.rec : null;
      same("files: a new journal continues the old one", nh?.continues ?? null, id);
      ok("files: the sidecar copied to the new journal", !!next && fs.existsSync(path.join(j1, `${next}.bridge.json`)));
      // and the game goes on: an answer is taken (a new question or board comes)
      const g0 = table.seq;
      const p = Object.values(table.prompts)[0];
      if (p) await table.send({ t: "answer", color: p.color, promptId: p.promptId, choice: choose(p) });
      await table.waitFor("a board or question after an answer", (m) => m.seq > g0 && (m.t === "table" || (m.t === "prompt" && m.promptId != null)), 60000).catch(() => null);
      ok("after: the continued game takes an answer", table.seq > g0 && table.since(g0).some((m) => m.t === "table" || (m.t === "prompt" && m.promptId != null)));
      const lines = table.chats(m0).filter((t) => /could not be continued|engine stopped|Game over/i.test(t));
      same("after: no refusal or stop said", lines, []);
      await b2.kill();
    }

    if (!ONLY || ONLY === "refusal") {
      // ── refusal: one input's digest spoiled, its CRC made right, so only the replay's check can see it ──
      const j2 = path.join(tmp, "j2");
      fs.mkdirSync(j2);
      for (const f of [`${id}.mtgj`, `${id}.bridge.json`]) fs.copyFileSync(path.join(backup, f), path.join(j2, f));
      const recs = journalRecords(path.join(j2, `${id}.mtgj`));
      const inputs = recs.filter((r) => r.rec.t === "I");
      const bad = inputs[Math.floor(inputs.length / 2)];
      const rec = { ...bad.rec, d: "0000000000000000", p: { ...bad.rec.p, rng: "0000" } };
      const json = JSON.stringify(rec);
      const text = fs.readFileSync(path.join(j2, `${id}.mtgj`), "utf8").replace(`${bad.crc} ${bad.json}\n`, `${crcOf(json)} ${json}\n`);
      fs.writeFileSync(path.join(j2, `${id}.mtgj`), text);
      const spoiled = sha(fs.readFileSync(path.join(j2, `${id}.mtgj`)));
      table.board.reset(); table.prompts = {};
      if (fs.existsSync(resumeFile)) fs.unlinkSync(resumeFile);
      await STACK.startNode(j2);
      const m0 = table.seq;
      const b3 = await bridge("bridge-3", j2);
      await table.send({ t: "hello", seated: SEATED });
      const offer = await table.waitFor("saveOffer", (m) => m.seq > m0 && m.t === "saveOffer" && !m.none, 20000).catch((e) => ({ error: e.message }));
      same("refusal: the spoiled save is offered (its CRCs are right)", offer.id, id);
      const v0 = table.seq;
      await table.send({ t: "saveVote", color: "White", id, accept: true });
      await table.send({ t: "saveVote", color: "Red", id, accept: true });
      const r = await table.waitFor("replay refused", (m) => m.seq > v0 && m.t === "replay" && (m.state === "refused" || m.state === "done"), 600000).catch((e) => ({ error: e.message }));
      same("refusal: the replay is refused (diverged)", [r.state, r.reason], ["refused", "diverged"]);
      ok("refusal: the text names the spoiled step", String(r.text).includes(`at step ${bad.rec.n} of `) && /differed from the saved one/.test(r.text), r.text);
      ok("refusal: ... and the part that differed", /the random numbers/.test(String(r.text)), r.text);
      const said = table.chats(v0).filter((t) => /could not be continued/.test(t));
      same("refusal: said once in chat", said.length, 1);
      await sleep(5000);
      ok("refusal: no question asked", !table.since(v0, "prompt").some((m) => m.promptId != null), JSON.stringify(table.since(v0, "prompt").slice(0, 2)));
      ok("refusal: no engine-stopped or game-over line", !table.chats(v0).some((t) => /engine stopped|Game over|has ended/i.test(t)), table.chats(v0).join(" | "));
      const h = await b3.health();
      ok("refusal: no game running", h && h.started === false, JSON.stringify(h));
      const mk = readJson(path.join(j2, `${id}.closed.json`));
      same("refusal: the closed marker, with the step", [mk?.why, mk?.detail?.step], ["refused", bad.rec.n]);
      same("refusal: the journal left as it was", sha(fs.readFileSync(path.join(j2, `${id}.mtgj`))), spoiled);
      await b3.kill();
    }

    if (!ONLY || ONLY === "declined") {
      // ── declined: New game from one colour; a fresh bridge offers it no more ──
      const j3 = path.join(tmp, "j3");
      fs.mkdirSync(j3);
      for (const f of [`${id}.mtgj`, `${id}.bridge.json`]) fs.copyFileSync(path.join(backup, f), path.join(j3, f));
      if (fs.existsSync(resumeFile)) fs.unlinkSync(resumeFile);
      const m0 = table.seq;
      const b4 = await bridge("bridge-4", j3);
      await table.send({ t: "hello", seated: SEATED });
      const offer = await table.waitFor("saveOffer", (m) => m.seq > m0 && m.t === "saveOffer" && !m.none, 20000).catch((e) => ({ error: e.message }));
      same("declined: the save is offered", offer.id, id);
      const v0 = table.seq;
      await table.send({ t: "saveVote", color: "White", id, accept: true });
      await table.send({ t: "saveVote", color: "Red", id, accept: false });
      await table.waitFor("saveOffer none", (m) => m.seq > v0 && m.t === "saveOffer" && m.none, 10000).catch(() => null);
      ok("declined: the pop-up closed everywhere", table.since(v0, "saveOffer").some((m) => m.none === true));
      same("declined: the closed marker (discarded)", readJson(path.join(j3, `${id}.closed.json`))?.why, "discarded");
      ok("declined: no replay started", !table.since(v0, "replay").length && !table.since(v0, "started").length);
      await b4.kill();
      const n0 = table.seq;
      const b5 = await bridge("bridge-5", j3);
      await table.send({ t: "hello", seated: SEATED });
      await sleep(3000);
      ok("declined: a fresh bridge offers nothing", !table.since(n0, "saveOffer").some((m) => !m.none), JSON.stringify(table.since(n0, "saveOffer")));
      const l0 = table.seq;
      await table.send({ t: "saves", color: "White", text: "" });
      await table.waitFor("mtg saves", (m) => m.seq > l0 && m.t === "chat" && /Saved games/.test(m.text), 10000).catch(() => null);
      ok("declined: mtg saves says why", table.chats(l0).some((t) => t.includes(`${id}: turn ${jt.turn}, not offered: closed (discarded)`)), table.chats(l0).join(" | "));
      await b5.kill();
    }
  } finally {
    for (const b of bridges) await b.kill().catch(() => {});
    table.close();
    STACK.down();
    if (process.env.E2E_KEEP) console.log(`kept ${tmp}`);
    else fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main().then(() => {
  console.log(failed ? `\n${failed} failed (${passed} passed), ${TAG}` : `\nall ${passed} exact replay end-to-end checks pass (${TAG})`);
  process.exit(failed ? 1 : 0);
}).catch((e) => {
  console.log(`FAIL test_exact_replay_e2e: ${e.stack}`);
  process.exit(1);
});
