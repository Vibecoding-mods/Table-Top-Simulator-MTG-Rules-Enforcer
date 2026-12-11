// The engine golden master's drive (tools/capture-engine-golden.js records it, tests/test_engine_golden.js compares).
// Two layers, both run against docker images of one engine build, never the user's stack:
//   java  engine/checks/HeadlessGameServer.java inside mtg-harness-test:<build> (the java-builder stage of the node's
//         Dockerfile: the same forge-harness and Forge the node's native image is compiled from). Forge's RNG is
//         seeded here (the start request's seed: CountingRandom, Planechase): shuffles, coin flips, dice and the AI
//         repeat. Every debug scenario, seeded full games and the adapter-level edge cases run here.
//   wire  our own relay + node containers (mtg-relay / mtg-forge-node of the build) on a free port, two WebSocket seats
//         as the table's: the Rust host's typed DTOs (AgentPrompt, GameViewDto: a field the Rust side doesn't know is
//         dropped), the relay's directive parsing, state/stateDelta envelopes, concede, reconnect, resync. The hosted
//         game's seed is rand::random() (java_backend.rs, no hook), so the wire games use decks with nothing to
//         shuffle (one card name), a fixed seat order and first player: whatever randomness is left is not consulted.
// A fixed answer policy (answer()) plays every seat that is not a Forge AI. Each step records the prompt, the answer
// and what changed in that player's view (diff of the flattened, normalized snapshot).
// Normalized (java): card, stack and effect ids numbered per case by first appearance (see cardRef), and the timing
// fields. Nothing is reordered: every list the engine sends is ordered by the engine. The wire layer: see wireCanon.
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const readline = require("readline");
const { spawn, spawnSync } = require("child_process");

const REAL = { setTimeout, clearTimeout, now: Date.now };
const sleep = (ms) => new Promise((r) => REAL.setTimeout(r, ms));
const ROOT = path.join(__dirname, "..", "..");
const CHECKS = path.join(ROOT, "engine", "checks");
const SCENARIOS = path.join(ROOT, "scenarios");
const JAR = "/build/forge-harness/target/forge-harness-jar-with-dependencies.jar";
const DROP_KEYS = new Set(["engineMs", "emitMs", "fingerprint", "base", "timestamp", "ms", "elapsedMs"]);

// the main checkout (a worktree shares its gitignored stack/deployed.json)
function mainCheckout() {
  const r = spawnSync("git", ["-C", ROOT, "rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8" });
  return r.status === 0 ? path.dirname(r.stdout.trim()) : ROOT;
}
// The images of one engine build. "deployed": what :exile is, from stack/deployed.json (node and relay by image id,
// the harness image by its engine build id). Else <tag>: mtg-harness-test:<tag>, mtg-forge-node:<tag>,
// mtg-relay:<ENGINE_RELAY or tag>.
function images(tag = "deployed") {
  if (tag === "deployed") {
    const f = path.join(mainCheckout(), "stack", "deployed.json");
    const d = JSON.parse(fs.readFileSync(f, "utf8"));
    return { tag, harness: `mtg-harness-test:${d.engineBuild}`, node: d.node, relay: d.relay, build: d.engineBuild };
  }
  return { tag, harness: `mtg-harness-test:${tag}`, node: `mtg-forge-node:${tag}`, relay: `mtg-relay:${process.env.ENGINE_RELAY || tag}`, build: tag };
}
const imageExists = (img) => spawnSync("docker", ["image", "inspect", img], { stdio: "ignore" }).status === 0;

// ───────── normalization and diff ─────────
// Card ids: Forge's id counters are reset at a game's start only when no other game is open, and what the engine ran
// before decides where a game's ids start (a case run alone got #199 for a commander the full run numbered otherwise).
// So inside a java case each card id is numbered by its first appearance in what the case records (idMap, set by
// javaCase); the "(N)" Forge's own text puts after a name is said "(n)": it is a card's id or a stack copy's, from
// counters runs do not share, and the two can coincide. Outside a case (the wire layer names cards by name) ids keep
// the engine's number.
let idMap = null;
const cardRef = (n) => { if (!idMap) return `#${n}`; if (!idMap.has(n)) idMap.set(n, `#${idMap.size + 1}`); return idMap.get(n); };
// (the stack's and effects' ids come from counters no game resets: numbered the same way, each kind on its own)
const otherIds = new Map();
const otherRef = (kind, n) => {
  if (!idMap) return `${kind}-${n}`;
  const key = `${kind}:${n}`;
  if (!otherIds.has(key)) otherIds.set(key, `${kind}-${[...otherIds.keys()].filter((k) => k.startsWith(`${kind}:`)).length + 1}`);
  return otherIds.get(key);
};
function norm(x) {
  if (typeof x === "string") { const m = /^engine-card-(\d+)$/.exec(x); return m ? cardRef(m[1]) : x.replace(/engine-card-(\d+)/g, (_, n) => cardRef(n)).replace(/\b(casting|engine-stack|effect)-(\d+)\b/g, (_, k, n) => otherRef(k, n)).replace(/(\w) \((\d+)\)/g, (m, c) => (idMap ? `${c} (n)` : m)).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "(uuid)"); }
  if (Array.isArray(x)) return x.map(norm);
  if (x && typeof x === "object") {
    const o = {};
    for (const k of Object.keys(x)) { if (DROP_KEYS.has(k)) continue; const nk = norm(k); o[nk] = norm(x[k]); }
    return o;
  }
  return x;
}
// the view as the table reads it, flattened so a move is one changed field: cards by id with where they are
function flatView(gv) {
  const v = norm(gv || {});
  const out = {};
  for (const k of Object.keys(v)) if (!["zones", "players", "events", "stack", "checkpoints"].includes(k)) out[k] = v[k];
  out.players = {};
  for (const p of v.players || []) out.players[p.id] = p;
  out.zones = {};
  out.cards = {};
  for (const z of v.zones || []) {
    const key = `${z.zone}:${z.ownerId}`;
    const rest = { ...z }; delete rest.cards; delete rest.zone; delete rest.ownerId;
    out.zones[key] = { ...rest, ids: (z.cards || []).map((c) => c.id) };
    for (const c of z.cards || []) { const cc = { ...c }; delete cc.id; out.cards[c.id] = { at: key, ...cc }; }
  }
  out.stack = v.stack || [];
  out.checkpoints = (v.checkpoints || []).map((c) => `${c.checkpointId} t${c.turn} ${c.step} ${c.activePlayerId}`);
  out.events = {};
  for (const e of v.events || []) out.events[e.id || `seq${e.seq}`] = e;
  return out;
}
const J = (x) => (x === undefined ? "(none)" : JSON.stringify(x));
const isObj = (x) => x && typeof x === "object" && !Array.isArray(x);
const keyed = (arr) => arr.length && arr.every((e) => isObj(e) && typeof e.id === "string") && new Set(arr.map((e) => e.id)).size === arr.length;
// what changed from a to b, as "path: before -> after" lines (objects field by field, lists of things with ids by id)
function diff(a, b, p = "", out = []) {
  if (JSON.stringify(a) === JSON.stringify(b)) return out;
  if (isObj(a) && isObj(b)) {
    for (const k of Object.keys(b)) diff(a[k], b[k], p ? `${p}.${k}` : k, out);
    for (const k of Object.keys(a)) if (!(k in b)) out.push(`${p ? `${p}.${k}` : k}: ${J(a[k])} -> (none)`);
    return out;
  }
  if (Array.isArray(a) && Array.isArray(b) && (keyed(a) || !a.length) && (keyed(b) || !b.length) && (a.length || b.length) && (keyed(a) || keyed(b))) {
    const A = new Map(a.map((e) => [e.id, e])), B = new Map(b.map((e) => [e.id, e]));
    for (const [id, e] of B) diff(A.get(id), e, `${p}[${id}]`, out);
    for (const [id, e] of A) if (!B.has(id)) out.push(`${p}[${id}]: ${J(e)} -> (none)`);
    const ao = a.map((e) => e.id).filter((id) => B.has(id)), bo = b.map((e) => e.id).filter((id) => A.has(id));
    if (ao.join() !== bo.join()) out.push(`${p} order: ${ao.join(",")} -> ${bo.join(",")}`);
    return out;
  }
  // (a list of plain values that only lost some and gained some, in order: what left and what came, with where)
  if (Array.isArray(a) && Array.isArray(b) && a.length && b.length && [...a, ...b].every((e) => e === null || typeof e !== "object")) {
    const gone = a.filter((e) => !b.includes(e)), came = b.map((e, i) => [e, i]).filter(([e]) => !a.includes(e));
    if (a.filter((e) => b.includes(e)).join("\u0001") === b.filter((e) => a.includes(e)).join("\u0001") && new Set(a).size === a.length && new Set(b).size === b.length) {
      out.push(`${p}:${gone.length ? ` -${J(gone)}` : ""}${came.length ? ` +${came.map(([e, i]) => `${J(e)}@${i}`).join(",")}` : ""}`);
      return out;
    }
  }
  out.push(`${p}: ${J(a)} -> ${J(b)}`);
  return out;
}

// The wire's hosted game shuffles with an unseeded RNG: its cards of one name are dealt in another id order each game,
// and the engine orders some lists by id. On the wire a card is therefore its NAME (the decks hold one name, so two
// cards of a name are interchangeable): every card id becomes the card's name, a zone is its cards grouped by what they
// show, and the lists the engine orders by id are sorted. The game id is dropped.
const WIRE_SORTED = new Set(["actions", "handCardIds", "cardIds", "cards", "candidates", "attackers", "blockerIds", "validTargetIds", "validBlockerIds", "availableBlockerIds", "chosenCardIds", "assignments", "ids"]);
function wireCanon(x, names, key = "") {
  if (typeof x === "string") return x.replace(/#(\d+)/g, (m) => names.get(m) || "card");
  if (Array.isArray(x)) {
    const m = x.map((e) => wireCanon(e, names));
    return WIRE_SORTED.has(key) ? m.sort((p, q) => (JSON.stringify(p) < JSON.stringify(q) ? -1 : JSON.stringify(p) > JSON.stringify(q) ? 1 : 0)) : m;
  }
  if (x && typeof x === "object") {
    const o = {};
    for (const k of Object.keys(x)) { if (k === "gameId" || (key === "actions" && k === "id")) continue; o[wireCanon(k, names)] = wireCanon(x[k], names, k); }
    return o;
  }
  return x;
}
const cardNames = (gv, more = []) => new Map([...(norm(gv).zones || []).flatMap((z) => z.cards || []), ...(norm(gv).stack || []), ...more].filter((c) => c && c.id && c.identity?.name).map((c) => [c.id, c.identity.name]));
function wireView(gv) {
  const v = norm(gv || {}), names = cardNames(gv);
  const flat = flatView(gv);
  const out = {};
  for (const k of Object.keys(flat)) if (!["cards", "zones", "gameId"].includes(k)) out[k] = wireCanon(flat[k], names, k);
  out.zones = {};
  for (const z of v.zones || []) {
    const groups = new Map();
    for (const c of z.cards || []) { const cc = { ...c }; delete cc.id; const j = JSON.stringify(wireCanon(cc, names)); groups.set(j, (groups.get(j) || 0) + 1); }
    out.zones[`${z.zone}:${z.ownerId}`] = { count: z.count, cards: [...groups].sort((p, q) => (p[0] < q[0] ? -1 : 1)).map(([j, n]) => ({ n, ...JSON.parse(j) })) };
  }
  return out;
}

// ───────── the answer policy ─────────
// Deterministic: the same prompt and view always get the same answer. Lands first, then spells (each card tried once a
// turn, four plays a turn), at sorcery speed only; attack with everything at the first target; each blocker blocks the
// first attacker it can (no menace blocks); all damage to the first in order; yes to a may; the minimum elsewhere.
// ctx: per seat state for the loop breakers (a payment that can't be paid is cancelled the second time).
function answer(p, gv, ctx) {
  const input = p.input || {}, type = p.kind === "priority" ? "chooseAction" : input.type;
  const me = p.decidingPlayerId;
  const s = (ctx.seat[me] ||= { tried: {}, pays: 0 });
  const out = (output) => ({ type, output });
  switch (type) {
    case "mulligan": {
      // keep, unless the case asks this seat to mulligan first (ctx.mulligans: { seat: how many })
      const keep = (s.mulled || 0) >= (ctx.mulligans?.[me] || 0);
      if (!keep) s.mulled = (s.mulled || 0) + 1;
      return out({ type: "mulliganDecision", keep });
    }
    // (upstream Manabrew asks who starts when the start names nobody; the deployed engine never asks)
    case "chooseStartingPlayer": return out({ type: "chooseStartingPlayerDecision", playerId: (input.playerIds || [])[0] });
    case "mulliganPutBack": return out({ type: "mulliganPutBackDecision", cardIds: (input.handCardIds || []).slice(0, input.count) });
    case "chooseAction": {
      s.pays = 0;
      const turnKey = `${gv.turn}`;
      const tried = (s.tried[turnKey] ||= []);
      const mine = gv.activePlayerId === me, quiet = !(gv.stack || []).length, main = /^main/.test(gv.step || "");
      if (mine && quiet && main && tried.length < 4 && !ctx.passOnly) {
        const acts = (input.actions || []).filter((a) => !tried.includes(`${a.cardId}|${a.label}`));
        const pick = acts.find((a) => /^Play /.test(a.label || "")) || acts.find((a) => /^Cast /.test(a.label || ""));
        if (pick) { tried.push(`${pick.cardId}|${pick.label}`); return out({ type: "act", actionId: pick.id }); }
      }
      return out({ type: "pass" });
    }
    // (ctx.confirmPool: once autopay has filled the pool, confirm from it; the default policy never does)
    case "payManaCost": return out(++s.pays > 2 ? { type: "cancel" } : ctx.confirmPool && input.canConfirmFromPool ? { type: "pay", auto: false } : { type: "pay", auto: true });
    case "chooseBoardTargets": {
      // (ctx.targetName: the cards of that name first)
      const all = input.candidates || [], named = (x) => x.kind === "card" && (gv.zones || []).some((z) => (z.cards || []).some((k) => k.id === x.id && k.identity?.name === ctx.targetName));
      const c = ctx.targetName ? [...all.filter(named), ...all.filter((x) => !named(x))] : all;
      const n = Math.min(Math.max(input.minTargets || 0, 1), input.maxTargets ?? c.length, c.length);
      if (!n && (input.minTargets || 0) > 0) return out({ type: "cancel" });
      return out({ type: "boardTargets", chosen: c.slice(0, n).map(({ kind, id }) => ({ kind, id })) });
    }
    case "chooseBoolean": return out({ type: "decision", value: (ctx.no || []).includes(input.presentation?.title) ? false : true });
    case "chooseCards": {
      const n = Math.min(input.max ?? 0, Math.max(input.min || 0, 0));
      return out({ type: "chooseCardsDecision", chosenCardIds: (input.cards || []).slice(0, n).map((c) => c.id) });
    }
    case "chooseFromSelection": {
      const n = Math.min(Math.max(input.minTotal || 0, 1), input.maxTotal ?? 1, (input.options || []).length);
      return out({ type: "selectionDecision", chosenIndices: [...Array(n).keys()] });
    }
    case "chooseAttackers": {
      if (ctx.noAttacks) return out({ type: "declareAttackers", assignments: [] });
      const a = (input.attackers || []).filter((x) => (x.validTargetIds || []).length).map((x) => ({ attackerId: x.attackerId, targetId: x.validTargetIds[0] }));
      return out({ type: "declareAttackers", assignments: a });
    }
    case "chooseBlockers": {
      const used = new Set(), a = [];
      for (const att of input.attackers || []) {
        if ((att.minBlockers || 0) > 1) continue;
        const b = (att.validBlockerIds || []).find((id) => !used.has(id));
        if (b) { used.add(b); a.push({ blockerId: b, attackerId: att.attackerId }); }
      }
      return out({ type: "declareBlockers", assignments: ctx.noBlocks ? [] : a });
    }
    case "chooseDamageAssignmentOrder": return out({ type: "damageAssignmentOrderDecision", orderedBlockerIds: input.blockerIds || [] });
    case "chooseCombatDamageAssignment": {
      // (under: 1 damage only, an assignment the engine must refuse; lethalPlus: one more than lethal to each blocker)
      if (ctx.damageTo === "under") return out({ type: "combatDamageAssignmentDecision", assignments: [{ assigneeId: (input.blockerIds || [])[0] || input.defenderId, damage: 1 }] });
      if (ctx.damageTo === "lethal" || ctx.damageTo === "lethalPlus") {
        const cards = (gv.zones || []).flatMap((z) => z.cards || []);
        let left = input.totalDamage;
        const a = [];
        for (const id of input.blockerIds || []) {
          const c = cards.find((x) => x.id === id) || {};
          const lethal = input.attackerHasDeathtouch ? 1 : c.types?.includes("Planeswalker") && !c.types?.includes("Creature") ? Number(c.loyalty || 0) : Math.max(0, Number(c.toughness || 0) - Number(c.damage || 0));
          const d = Math.min(left, lethal + (ctx.damageTo === "lethalPlus" ? 1 : 0));
          if (d > 0) a.push({ assigneeId: id, damage: d });
          left -= d;
        }
        if (left > 0) a.push({ assigneeId: input.defenderId || (input.blockerIds || [])[0], damage: left });
        return out({ type: "combatDamageAssignmentDecision", assignments: a });
      }
      const to = ctx.damageTo === "defender" && input.defenderId ? input.defenderId : (input.blockerIds || [])[0] || input.defenderId;
      return out({ type: "combatDamageAssignmentDecision", assignments: to ? [{ assigneeId: to, damage: input.totalDamage }] : [] });
    }
    case "chooseColor": return out({ type: "colorDecision", chosenColors: { [(input.validColors || ["W"])[0]]: input.amount || 1 } });
    case "chooseNumber": return out({ type: "numberDecision", chosenNumber: input.min ?? 0 });
    case "reorder": return out({ type: "reorderDecision", orderedIds: (input.items || []).map((x) => x.id) });
    case "scry": return out({ type: "scryDecision", zoneCardIds: (input.zones || []).map((z, k) => (k === Math.max(0, (input.zones || []).indexOf("libraryTop")) ? (input.cards || []).map((c) => c.id) : [])) });
    case "revealCards": return out({ type: "revealCardsAcknowledged" });
    case "diceRolled": return out({ type: "diceRolledAcknowledged" });
    default: return null;
  }
}

// ───────── the java layer: HeadlessGameServer in the harness image ─────────
let containerSeq = 0;
// harnessSrc: a forge-harness tree to compile over the image's jar (the mutation pass), as engine/checks/harness-tests.sh
function javaEngine(image, { harnessSrc } = {}) {
  const name = `mtg-golden-java-${process.pid}-${containerSeq++}`;
  const mounts = ["-v", `${CHECKS}:/checks:ro`];
  let cp = `/tmp/g:${JAR}`;
  let compile = "";
  if (harnessSrc) {
    mounts.push("-v", `${path.resolve(harnessSrc)}:/src:ro`);
    compile = `mkdir -p /tmp/main && find /src/src/main/java -name '*.java' > /tmp/m.txt && find /build/forge-harness/src/main/java/forge/harness/protocol -name '*.java' >> /tmp/m.txt && javac -nowarn -encoding UTF-8 -proc:none -d /tmp/main -cp ${JAR} @/tmp/m.txt && `;
    cp = `/tmp/g:/tmp/main:${JAR}`;
  }
  const sh = `${compile}mkdir -p /tmp/g && javac -nowarn -encoding UTF-8 -proc:none -d /tmp/g -cp ${harnessSrc ? `/tmp/main:${JAR}` : JAR} /checks/HeadlessGameServer.java && cd /build && exec java -Xmx3g -XX:ActiveProcessorCount=2 -cp ${cp} forge.harness.host.HeadlessGameServer forge/forge-gui/`;
  const p = spawn("docker", ["run", "-i", "--rm", "--name", name, "--cpus", "2", ...mounts, "--entrypoint", "sh", image, "-c", sh], { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, MSYS_NO_PATHCONV: "1" } });
  const lines = readline.createInterface({ input: p.stdout });
  const waiting = [];
  let err = "", dead = null;
  lines.on("line", (l) => { let o; try { o = JSON.parse(l); } catch { return; } const w = waiting.shift(); if (w) w.resolve(o); });
  p.stderr.on("data", (d) => { err = (err + d).slice(-6000); });
  const fail = (why) => { dead = why; while (waiting.length) waiting.shift().reject(new Error(`${why}\n${err.slice(-2000)}`)); };
  p.on("exit", (c) => fail(`the engine container exited ${c}`));
  p.on("error", (e) => fail(`the engine container didn't start: ${e.message}`));
  const ask = (line, ms = 300000) => new Promise((resolve, reject) => {
    if (dead) return reject(new Error(dead));
    const t = REAL.setTimeout(() => { fail(`no reply in ${ms} ms to ${line.slice(0, 60)}`); spawnSync("docker", ["rm", "-f", name], { stdio: "ignore" }); }, ms);
    waiting.push({ resolve: (o) => { REAL.clearTimeout(t); resolve(o); }, reject: (e) => { REAL.clearTimeout(t); reject(e); } });
    p.stdin.write(`${line}\n`);
  });
  const ready = new Promise((resolve, reject) => waiting.push({ resolve, reject }));
  return { name, ask, ready, stderr: () => err, quit: () => { try { p.stdin.write("quit\n"); } catch {} REAL.setTimeout(() => spawnSync("docker", ["rm", "-f", name], { stdio: "ignore" }), 3000); } };
}

const first = (s) => String(s || "").split("\n")[0].replace(/engine-card-(\d+)/g, (_, n) => cardRef(n)).slice(0, 300);
function deckOf(id) {
  const j = JSON.parse(fs.readFileSync(path.join(ROOT, "decks", `${id}.json`), "utf8"));
  const deck = [];
  for (const e of j.cards) for (let k = 0; k < (e.count || 1); k++) deck.push({ name: e.name });
  return { deck, commanderNames: j.commander ? [j.commander] : [] };
}
const sameCard = (name, n, commander) => ({ deck: [...(commander ? [{ name: commander }] : []), ...Array(n).fill({ name })], commanderNames: commander ? [commander] : [] });

// one game on the java layer, recorded. c: { name, start, budget, setup?, override?, ctx flags, edits? }
// Forge offers a priority question's actions in an order that changes from run to run of one build (it walks an
// identity-hashed set), so a java case sorts them (label, then the card's place in the view: its case number, never
// the engine's id, whose order among interchangeable cards differs between runs) before the policy reads them, and
// records each by its place in that order ("action-i") instead of the engine's id (positional "prompt-action-N", or
// "tap:<card>:<abilityIndex>", whose index also changes from run to run: abilityIndex is not recorded either).
// A card list a question offers (cards, attackers, blockers) is sorted by case number too. Call it after the view was normalized
// (so the cards on view have their case numbers).
const caseNum = (id) => { const m = /^engine-card-(\d+)$/.exec(String(id ?? "")); const c = m && idMap && idMap.get(m[1]); return c ? Number(c.slice(1)) : 1e9; };
function sortActions(input) {
  if (!Array.isArray(input?.actions)) return;
  const key = (a) => `${a.label || a.description || ""}|${a.type}`;
  input.actions.sort((x, y) => (key(x) < key(y) ? -1 : key(x) > key(y) ? 1 : caseNum(x.cardId) - caseNum(y.cardId) || (x.abilityIndex ?? 0) - (y.abilityIndex ?? 0)));
}
function sortCards(input) {
  for (const [list, id] of [["cards", "id"], ["attackers", "attackerId"], ["blockers", "blockerId"]]) {
    const l = input?.[list];
    if (Array.isArray(l) && l.every((c) => c && typeof c === "object" && c[id])) l.sort((x, y) => caseNum(x[id]) - caseNum(y[id]));
  }
}
const placed = (input) => (Array.isArray(input?.actions) ? { ...input, actions: input.actions.map((a, i) => { const { abilityIndex, ...rest } = a; return { ...rest, id: `action-${i}` }; }) } : input);
function placedAnswer(p, a) {
  const id = a?.output?.actionId, i = id ? (p?.input?.actions || []).findIndex((q) => q.id === id) : -1;
  return i >= 0 ? { ...a, output: { ...a.output, actionId: `action-${i}` } } : a;
}

async function javaCase(eng, c) {
  idMap = new Map();
  otherIds.clear();
  try { return await javaCaseRun(eng, c); } finally { idMap = null; otherIds.clear(); }
}
async function javaCaseRun(eng, c) {
  const rec = { name: c.name, steps: [], notes: [] };
  const start = { gameId: c.name, variant: "Commander", startingLife: 40, seed: 7, ...c.start };
  // (the first seat starts unless the case says otherwise, as the table's gameConfig does: no starting-player roll)
  if (start.firstPlayer === undefined && Array.isArray(start.players) && start.players.length && !start.players.some((x) => x.goesFirst)) start.firstPlayer = 0;
  const h = await eng.ask(`start ${JSON.stringify(start)}`);
  if (h.status !== "ok") { rec.start = `refused: ${first(h.value)}`; await eng.ask("end"); return rec; }
  rec.start = "ok";
  const ctx = { seat: {}, ...(c.ctx || {}) };
  const views = {}, prompts = {};
  let lastId = null, n = 0, pre = 0;
  const view = async (viewer) => { const v = await eng.ask(`snapshot ${viewer}`); return v.status === "ok" && v.value ? JSON.parse(v.value) : { error: first(v.value) }; };
  const submit = async (a) => { const r = await eng.ask(`submit ${typeof a === "string" ? a : JSON.stringify(a)}`); return r.status === "ok" ? "ok" : `refused: ${first(r.value)}`; };
  // the next prompt not yet answered, or why there is none
  const next = async (ms = 120000) => {
    const t0 = REAL.now();
    for (;;) {
      const e = await eng.ask("error");
      if (e.value) return { end: `engine error: ${first(e.value)}` };
      const q = await eng.ask("prompt");
      if (q.status !== "ok") return { end: `prompt refused: ${first(q.value)}` };
      if (q.value) { const o = JSON.parse(q.value); if (o.promptId !== lastId) { lastId = o.promptId; return { p: o }; } }
      const ov = await eng.ask("over");
      if (ov.value === "true") return { end: "game over" };
      if (REAL.now() - t0 > ms) return { end: `no new prompt in ${Math.round(ms / 1000)} s` };
      await sleep(5);
    }
  };
  const viewerOf = (p) => Number(String(p.decidingPlayerId || "player-0").split("-")[1]) || 0;
  const record = (kind, p, gv, extra) => {
    const who = p ? p.decidingPlayerId : "player-0";
    const flat = flatView(gv);
    const step = { n: n++, kind, who };
    if (p) { const inp = norm(placed(p.input || {})); step.type = inp.type || p.kind; step.prompt = diff(prompts[who] || {}, inp); prompts[who] = inp; }
    step.view = diff(views[who] || {}, flat);
    views[who] = flat;
    Object.assign(step, extra);
    rec.steps.push(step);
    return step;
  };
  try {
    // ── to the setup point: keep, pass (not recorded step by step: identical for every scenario of a table) ──
    let p = null, gv = null;
    if (c.setup) {
      for (;;) {
        const r = await next();
        if (r.end) { rec.end = `before the setup: ${r.end}`; return rec; }
        p = r.p; gv = await view(viewerOf(p)); flatView(gv); sortActions(p.input); sortCards(p.input);
        if (c.setup.at(p, gv)) break;
        const a = answer(p, gv, { seat: {}, passOnly: true, noAttacks: true, noBlocks: true });
        if (!a) { rec.end = `before the setup, unhandled ${p.input?.type}`; return rec; }
        pre++;
        await submit(a);
      }
      rec.before = pre;
      const ops = await c.setup.ops(p, gv, rec);
      if (!ops) { rec.end = "no setup"; return rec; }
      rec.ops = norm(ops);
      const fixId = 900;
      const r = await submit({ kind: "apply_state", fixId, ops });
      let after = null, asked = false;
      for (let t = 0; t < 1500 && !after && !asked; t++) {
        const v = await view(viewerOf(p));
        if (v?.stateFix?.fixId === fixId) after = v;
        else { const q = await eng.ask("prompt"); asked = !!q.value && JSON.parse(q.value).promptId !== lastId; if (!asked) await sleep(20); }
      }
      if (!after && !asked) { rec.end = `the engine never answered the applyState (${r})`; return rec; }
      if (!after) after = await view(viewerOf(p));
      record("setup", null, after, { applied: norm(after.stateFix || "no stateFix yet: a question came first"), submit: r });
      if (after.stateFix?.applied === false) { rec.end = "setup refused"; return rec; }
      if (!asked) lastId = null; // (the setup's own priority question is asked again)
    }
    let rawWait = false, again = null;
    for (let k = 0; k < c.budget; k++) {
      const r = await next(rawWait ? 10000 : 120000);
      // (after an odd answer the engine may ask nothing new: the same question is answered again, by the policy)
      if (r.end && rawWait && /^no new prompt/.test(r.end) && again) {
        rawWait = false;
        const a2 = answer(again, await view(viewerOf(again)), ctx);
        rec.steps.push({ n: n++, kind: "no new prompt in 10 s: the question answered again", answer: norm(placedAnswer(again, a2)), submit: await submit(a2) });
        continue;
      }
      rawWait = false;
      if (r.end) { rec.end = r.end; break; }
      const p2 = r.p;
      again = p2;
      const gv2 = await view(viewerOf(p2));
      flatView(gv2);
      sortActions(p2.input); sortCards(p2.input);
      const custom = c.override ? await c.override(p2, gv2, ctx, rec) : null;
      const a = custom || answer(p2, gv2, ctx);
      const step = record("prompt", p2, gv2, { answer: norm(placedAnswer(p2, a)) });
      if (!a) { step.answer = "unhandled prompt type"; rec.end = `unhandled ${p2.input?.type}`; break; }
      if (a.raw !== undefined) { step.answer = norm(placedAnswer(p2, a.raw)); step.submit = await submit(a.raw); rawWait = true; continue; }
      step.submit = await submit(a);
      if (a.after) step.after = await a.after({ submit, view, next: (ms) => next(ms), ask: eng.ask });
    }
    // (the final state is read once the engine has stopped: at its next question, or the game's end)
    if (!rec.end) { rec.end = `step budget ${c.budget}`; await next(rawWait ? 10000 : 120000); }
    const fin = await view(0);
    rec.final = { turn: fin.turn, step: fin.step, active: fin.activePlayerId, gameOver: fin.gameOver,
      players: (fin.players || []).map((x) => `${x.id} ${x.status} life ${x.life}`) };
    return rec;
  } finally { await eng.ask("end"); }
}

// ───────── scenarios: the bridge's own "mtg debug" translation (as tools/check-scenarios.js does) ─────────
const TABLES = {
  "2p": { host: "Blue", players: [["Blue", "kykar_winds_fury", false], ["White", "miles_spider_verse_commander", false]] },
  "2hg": { host: "White", teamRules: "sharedTurns", teams: [1, 1, 2, 2], players: [["White", "kykar_winds_fury", false], ["Red", "rebuilt_mairsil", false], ["Yellow", "rebuilt_niv", false], ["Blue", "miles_spider_verse_commander", false]] },
  arch4: { host: "White", teamRules: "teams", archenemy: true, teams: [1, 2, 2, 2], players: [["White", "kykar_winds_fury", false], ["Red", "rebuilt_mairsil", false], ["Yellow", "rebuilt_niv", false], ["Blue", "miles_spider_verse_commander", false]] },
};
const SCENARIO_TABLE = { "team-block-live": "2hg", "live-archenemy": "arch4" };
const SCHEMES = () => { const j = require(path.join(ROOT, "bridge", "forge-schemes.json")); return [...j.schemes, ...(j.ongoing || [])].slice(0, 20); };
function tablePlayers(t, extra = {}) {
  const T = TABLES[t];
  return T.players.map(([name, d, ai], i) => ({ name, ...deckOf(d), ...(ai ? { ai: true, bot: true } : {}), ...(T.teams ? { team: T.teams[i] } : {}),
    ...(T.archenemy && i === 0 ? { startingLife: 80, goesFirst: true, schemes: SCHEMES().map((x) => ({ name: x })) } : {}), ...(extra[name] || {}) }));
}
// the bridge's applyState for "mtg debug <name>" typed before the game, at the host's first priority on its turn
async function bridgeOps(name, t, p, gv) {
  process.env.MTG_SCENARIO_DIR = SCENARIOS;
  const harness = require("../bridge-harness");
  const h = harness.load();
  try {
    const T = TABLES[t];
    const colors = T.players.map((x) => x[0]);
    const seat = new h.B.Seat(T.host, "golden");
    seat.slot = "player-0";
    seat.heartbeat = () => {};
    const slotColor = Object.fromEntries(colors.map((c, i) => [`player-${i}`, c]));
    const slotNames = Object.fromEntries(colors.map((c, i) => [`player-${i}`, i ? `AI ${i}` : c]));
    const teams = T.teams ? Object.fromEntries(colors.map((c, i) => [c, T.teams[i]])) : null;
    const n0 = h.effects.length;
    h.B.onTTS({ t: "debug", json: JSON.stringify({ color: T.host, scenario: name }) });
    h.B._setGame({ seats: new Map([[T.host, seat]]), bots: colors.length - 1, total: colors.length, playerOrder: colors, slotNames, slotColor, started: true, closing: false, fromTable: true, sentStatic: {}, sentZones: {},
      ...(teams ? { teams, teamMode: t === "2hg" ? "2hg" : "archenemy", teamTurns: t === "2hg" ? "shared" : null } : {}), ...(t === "arch4" ? { arch: { color: "White", schemes: SCHEMES() } } : {}) });
    seat.board = { state: { gameView: gv }, fingerprint: null };
    h.B.onPrompt(seat, p);
    await h.flush();
    const d = h.effects.slice(n0).map((e) => e.relay?.state?.directive).find((x) => x?.type === "applyState");
    const chats = h.effects.slice(n0).filter((e) => e.tts?.t === "chat").map((e) => e.tts.text);
    return { ops: d ? d.ops : null, chats };
  } finally { harness.restore(); }
}
const scenarioNames = () => fs.readdirSync(SCENARIOS).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)).sort();
function scenarioCase(name, budget = 30) {
  const t = SCENARIO_TABLE[name] || "2p";
  const sc = JSON.parse(fs.readFileSync(path.join(SCENARIOS, `${name}.json`), "utf8"));
  const planes = sc.planechase?.planes ? sc.planechase.planes.map((x) => ({ name: x })) : null;
  const extra = planes ? Object.fromEntries(TABLES[t].players.map((x) => [x[0], { planes }])) : {};
  return {
    name: `scenario/${name}`, budget, table: t,
    start: { ...(TABLES[t].teamRules ? { teamRules: TABLES[t].teamRules } : {}), ...(TABLES[t].archenemy ? { archenemy: true } : {}), players: tablePlayers(t, extra) },
    setup: {
      at: (p, gv) => (p.input?.type === "chooseAction" || p.kind === "priority") && p.decidingPlayerId === "player-0" && gv.activePlayerId === "player-0" && /^main/.test(gv.step || "") && !(gv.stack || []).length,
      ops: async (p, gv, rec) => {
        const r = await bridgeOps(name, t, p, gv);
        if (!r.ops) rec.notes.push(...r.chats.map(first));
        return r.ops;
      },
    },
  };
}

// ───────── seeded full games and edge cases (java layer) ─────────
const P = (name, d, o = {}) => ({ name, ...deckOf(d), ...o });
const atMain = (who = "player-0") => (p, gv) => (p.input?.type === "chooseAction") && p.decidingPlayerId === who && gv.activePlayerId === who && /^main/.test(gv.step || "") && !(gv.stack || []).length;
const fixed = (ops) => ({ at: atMain(), ops: async () => ops });
// a player's commander, by its engine id (the commander damage op names its source card)
const commanderOf = (gv, player) => ((gv.zones || []).find((z) => z.zone === "command" && z.ownerId === player)?.cards || [])[0]?.id;
// cast the card named (once), else the policy
function castFirst(names) {
  const left = [...names];
  return (p, gv) => {
    if (p.input?.type !== "chooseAction" || !left.length) return null;
    const a = (p.input.actions || []).find((x) => new RegExp(`^Cast ${left[0].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(x.label || ""));
    if (!a) return null;
    left.shift();
    return { type: "chooseAction", output: { type: "act", actionId: a.id } };
  };
}
function javaGames() {
  const commander = (seats) => ({ players: seats });
  return [
    { name: "game/2p-kykar-vs-niv", budget: 400, start: commander([P("Blue", "kykar_winds_fury"), P("White", "rebuilt_niv")]) },
    { name: "game/2p-mairsil-vs-miles", budget: 400, start: commander([P("Blue", "rebuilt_mairsil"), P("White", "miles_spider_verse_commander")]) },
    { name: "game/2p-cmddmg-vs-tax", budget: 300, start: { ...commander([P("Blue", "test_rules_cmddmg"), P("White", "test_rules_tax")]), seed: 11 } },
    { name: "game/4p-commander", budget: 400, start: commander([P("White", "kykar_winds_fury"), P("Red", "test_rules_keywords"), P("Yellow", "test_mechanics_hand"), P("Blue", "ai_gap_creatures")]) },
    { name: "game/2hg-shared-turns", budget: 300, start: { teamRules: "sharedTurns", players: tablePlayers("2hg") } },
    { name: "game/2v2-teams", budget: 300, start: { teamRules: "teams", players: [P("White", "test_rules_eminence", { team: 1 }), P("Red", "test_rules_exile", { team: 2 }), P("Yellow", "test_rules_library", { team: 1 }), P("Blue", "test_rules_sac", { team: 2 })] } },
    { name: "game/archenemy", budget: 300, start: { teamRules: "teams", archenemy: true, players: tablePlayers("arch4") } },
    { name: "game/planechase", budget: 300, start: commander([P("Blue", "kykar_winds_fury", { planes: ["Interplanar Tunnel", "Feeding Grounds", "Naya", "Llanowar", "Sokenzan"].map((x) => ({ name: x })) }), P("White", "test_rules_filter", { planes: ["Grixis", "Lethe Lake", "Otaria", "The Dark Barony", "Turri Island"].map((x) => ({ name: x })) })]) },
    { name: "game/standard-1v1", budget: 300, start: { variant: "Constructed", startingLife: 20, players: [{ name: "Blue", ...deckOf("standard_dimir_aggro"), commanderNames: [] }, { name: "White", ...deckOf("standard_mono_green_landfall"), commanderNames: [] }] } },
    { name: "game/standard-seed3", budget: 300, start: { variant: "Constructed", startingLife: 20, seed: 3, players: [{ name: "Blue", ...deckOf("standard_orzhov_soul_sisters"), commanderNames: [] }, { name: "White", ...deckOf("standard_rakdos_ingris"), commanderNames: [] }] } },
    { name: "game/passive-ai-lands", budget: 120, start: commander([P("Blue", "test_rules_costcancel"), P("AI", "ai_passive_lands", { ai: true, bot: true })]) },
  ];
}
// adapter-level edge cases: refusals and odd input are outputs
function javaEdges() {
  const two = { players: [P("Blue", "test_rules_sac"), P("White", "test_rules_tax")] };
  const raw = (x, then) => ({ raw: x, then });
  const once = (fn) => { let done = false; return (p, gv, ctx, rec) => { if (done) return null; const r = fn(p, gv, ctx, rec); if (r) done = true; return r; }; };
  const atMyMain = (p, gv) => p.input?.type === "chooseAction" && gv.activePlayerId === p.decidingPlayerId && /^main/.test(gv.step || "") && !(gv.stack || []).length;
  return [
    { name: "edge/start-no-players", budget: 1, start: { players: undefined } },
    { name: "edge/start-unknown-variant", budget: 1, start: { variant: "Hexagon", ...two } },
    { name: "edge/start-unknown-card", budget: 5, start: { players: [P("Blue", "test_rules_sac"), { name: "White", deck: [{ name: "Not A Real Card Name" }, ...Array(99).fill({ name: "Mountain" })], commanderNames: [] }] } },
    { name: "edge/start-empty-deck", budget: 20, start: { players: [P("Blue", "test_rules_sac"), { name: "White", deck: [], commanderNames: [] }] } },
    { name: "edge/start-no-name", budget: 1, start: { players: [{ deck: [] }, { name: "x", deck: [] }] } },
    { name: "edge/one-card-deck-draws-out", budget: 40, start: { startingLife: 20, variant: "Constructed", players: [{ name: "Blue", deck: Array(8).fill({ name: "Island" }), commanderNames: [] }, { name: "White", deck: Array(60).fill({ name: "Plains" }), commanderNames: [] }] } },
    { name: "edge/garbage-answers", budget: 30, start: two, override: once((p, gv) => atMyMain(p, gv) ? raw("this is not json", null) : null) },
    { name: "edge/garbage-wrong-type", budget: 30, start: two, override: once((p, gv) => atMyMain(p, gv) ? raw({ type: "chooseBlockers", output: { type: "declareBlockers", assignments: [] } }) : null) },
    { name: "edge/garbage-unknown-action-id", budget: 30, start: two, override: once((p, gv) => atMyMain(p, gv) ? raw({ type: "chooseAction", output: { type: "act", actionId: "prompt-action-999" } }) : null) },
    { name: "edge/garbage-empty-object", budget: 30, start: two, override: once((p, gv) => atMyMain(p, gv) ? raw({}) : null) },
    { name: "edge/unknown-directive", budget: 30, start: two, override: once((p, gv) => atMyMain(p, gv) ? raw({ kind: "frobnicate", player: 0 }) : null) },
    { name: "edge/concede-mid-game", budget: 40, start: { players: [P("Blue", "test_rules_sac"), P("White", "test_rules_tax"), P("Red", "test_rules_exile")] },
      override: once((p, gv) => (gv.turn >= 2 && atMyMain(p, gv) ? raw({ kind: "concede", player: 1 }) : null)) },
    { name: "edge/concede-self-2p", budget: 10, start: two, override: once((p, gv) => (atMyMain(p, gv) ? raw({ kind: "concede" }) : null)) },
    { name: "edge/concede-other-3p", budget: 40, start: { players: [P("Blue", "test_rules_sac"), P("White", "test_rules_tax"), P("Red", "test_rules_exile")] },
      override: once((p, gv) => (gv.turn >= 2 && p.decidingPlayerId === "player-1" && atMyMain(p, gv) ? raw({ kind: "concede", player: 2 }) : null)) },
    { name: "edge/apply-state-stack-not-empty", budget: 30, start: two,
      override: once((p, gv) => (p.input?.type === "chooseAction" && (gv.stack || []).length ? raw({ kind: "apply_state", fixId: 6, ops: [{ op: "life", player: "player-0", n: 1 }] }) : null)) },
    { name: "edge/apply-state-no-ops", budget: 20, start: two, override: once((p, gv) => (atMyMain(p, gv) ? raw({ kind: "apply_state", fixId: 7 }) : null)) },
    { name: "edge/apply-state-unknown-card", budget: 10, start: two, setup: fixed([{ op: "createCard", name: "No Such Card Anywhere", player: "player-0", zone: "hand" }]) },
    { name: "edge/apply-state-unknown-op", budget: 10, start: two, setup: fixed([{ op: "teleport", player: "player-0" }]) },
    { name: "edge/apply-state-mixed", budget: 30, start: two, setup: fixed([
      { op: "life", player: "player-0", n: 7 }, { op: "poison", player: "player-1", n: 3 }, { op: "mana", player: "player-0", mana: "R R G" },
      { op: "createCard", name: "Grizzly Bears", player: "player-0", zone: "battlefield" }, { op: "createCard", name: "Lightning Bolt", player: "player-0", zone: "hand" },
      { op: "createCard", name: "Llanowar Elves", player: "player-1", zone: "battlefield", tapped: true }, { op: "createCard", name: "Treasure", player: "player-1", zone: "battlefield" }]) },
    { name: "edge/apply-state-not-at-priority", budget: 30, start: two, override: once((p) => (p.input?.type === "mulligan" ? raw({ kind: "apply_state", fixId: 5, ops: [{ op: "life", player: "player-0", n: 1 }] }) : null)) },
    { name: "rule/extra-turns-walk-nexus", budget: 60, start: two, setup: fixed([
      { op: "createCard", name: "Time Walk", player: "player-0", zone: "hand" }, { op: "createCard", name: "Nexus of Fate", player: "player-0", zone: "hand" },
      ...Array.from({ length: 9 }, () => ({ op: "createCard", name: "Island", player: "player-0", zone: "battlefield" }))]), override: castFirst(["Time Walk", "Nexus of Fate"]), ctx: { confirmPool: true } },
    { name: "rule/attack-tax-ghostly-prison", budget: 40, start: two, setup: fixed([
      { op: "createCard", name: "Ghostly Prison", player: "player-1", zone: "battlefield" }, { op: "createCard", name: "Grizzly Bears", player: "player-0", zone: "battlefield" },
      { op: "createCard", name: "Hill Giant", player: "player-0", zone: "battlefield" }, { op: "mana", player: "player-0", mana: "C C" }]) },
    { name: "rule/trample-over-blocker", budget: 40, start: two, setup: fixed([
      { op: "createCard", name: "Colossal Dreadmaw", player: "player-0", zone: "battlefield" }, { op: "createCard", name: "Grizzly Bears", player: "player-1", zone: "battlefield" }]), ctx: { damageTo: "first" } },
    { name: "rule/trample-assign-to-defender", budget: 40, start: two, setup: fixed([
      { op: "createCard", name: "Colossal Dreadmaw", player: "player-0", zone: "battlefield" }, { op: "createCard", name: "Grizzly Bears", player: "player-1", zone: "battlefield" }]), ctx: { damageTo: "defender" } },
    { name: "rule/trample-lethal-then-defender", budget: 40, start: two, setup: fixed([
      { op: "createCard", name: "Colossal Dreadmaw", player: "player-0", zone: "battlefield" }, { op: "createCard", name: "Grizzly Bears", player: "player-1", zone: "battlefield" }]), ctx: { damageTo: "lethal" } },
    { name: "rule/trample-lethal-damaged-blocker", budget: 40, start: two, setup: fixed([
      { op: "createCard", name: "Colossal Dreadmaw", player: "player-0", zone: "battlefield" }, { op: "createCard", name: "Hill Giant", player: "player-1", zone: "battlefield" },
      { op: "createCard", name: "Shock", player: "player-0", zone: "hand" }, { op: "mana", player: "player-0", mana: "R" }]), override: castFirst(["Shock"]), ctx: { damageTo: "lethal", targetName: "Hill Giant", confirmPool: true } },
    { name: "rule/trample-damaged-blocker-split", budget: 40, start: two, setup: fixed([
      { op: "createCard", name: "Colossal Dreadmaw", player: "player-0", zone: "battlefield" }, { op: "createCard", name: "Hill Giant", player: "player-1", zone: "battlefield" },
      { op: "createCard", name: "Shock", player: "player-0", zone: "hand" }, { op: "mana", player: "player-0", mana: "R" }]), override: castFirst(["Shock"]), ctx: { damageTo: "lethalPlus", targetName: "Hill Giant", confirmPool: true } },
    { name: "rule/trample-under-total", budget: 40, start: two, setup: fixed([
      { op: "createCard", name: "Colossal Dreadmaw", player: "player-0", zone: "battlefield" }, { op: "createCard", name: "Grizzly Bears", player: "player-1", zone: "battlefield" }]), ctx: { damageTo: "under" } },
    { name: "rule/trample-over-planeswalker", budget: 40, start: two, setup: fixed([
      { op: "createCard", name: "Colossal Dreadmaw", player: "player-0", zone: "battlefield" }, { op: "createCard", name: "Jace Beleren", player: "player-1", zone: "battlefield" },
      { op: "createCard", name: "Grizzly Bears", player: "player-1", zone: "battlefield" }]) },
    { name: "rule/shield-counter-trample", budget: 40, start: two, setup: fixed([
      { op: "createCard", name: "Colossal Dreadmaw", player: "player-0", zone: "battlefield" }, { op: "createCard", name: "Grizzly Bears", player: "player-1", zone: "battlefield" }]),
      override: once((p, gv) => { const b = Object.values(flatView(gv).cards).length && (gv.zones || []).flatMap((z) => z.cards || []).find((c) => c.identity?.name === "Grizzly Bears"); return b && atMyMain(p, gv) ? raw({ kind: "apply_state", fixId: 901, ops: [{ op: "counters", card: b.id, counter: "SHIELD", n: 1 }] }) : null; }) },
    { name: "rule/perch-protection-gift", budget: 40, start: two, setup: fixed([
      { op: "createCard", name: "Perch Protection", player: "player-0", zone: "hand" }, { op: "mana", player: "player-0", mana: "W W W W W W" }]), override: castFirst(["Perch Protection"]) },
    { name: "rule/autopay-hybrid-x", budget: 40, start: two, setup: fixed([
      { op: "createCard", name: "Fireball", player: "player-0", zone: "hand" }, { op: "createCard", name: "Boros Signet", player: "player-0", zone: "battlefield" },
      { op: "createCard", name: "Mountain", player: "player-0", zone: "battlefield" }, { op: "createCard", name: "Mountain", player: "player-0", zone: "battlefield" }]), override: castFirst(["Fireball"]) },
    { name: "rule/commander-tax-recast", budget: 60, start: { players: [P("Blue", "test_rules_costcancel"), P("White", "test_rules_tax")] }, setup: fixed([
      { op: "mana", player: "player-0", mana: "R R R R R R R R" }, { op: "createCard", name: "Lightning Bolt", player: "player-1", zone: "hand" }]) },
    { name: "rule/loop-polyraptor", budget: 60, start: two, setup: fixed([
      { op: "createCard", name: "Polyraptor", player: "player-0", zone: "battlefield" }, { op: "createCard", name: "Forerunner of the Empire", player: "player-0", zone: "battlefield" },
      { op: "createCard", name: "Pyroclasm", player: "player-0", zone: "hand" }, { op: "mana", player: "player-0", mana: "R R" }]), override: castFirst(["Pyroclasm"]), ctx: { no: [] } },
    { name: "rule/rewind-restore-vote", budget: 60, start: { ...two, snapshotRecording: true },
      override: (() => { let stage = 0; return (p, gv) => {
        if (stage === 0 && gv.turn >= 3 && atMyMain(p, gv) && (gv.checkpoints || []).length) { stage = 1; return raw({ kind: "request_restore", player: 0, checkpointId: gv.checkpoints[0].checkpointId }); }
        if (stage === 1 && gv.restoreVote?.status?.type === "pending") { stage = 2; return raw({ kind: "restore_vote", player: 1, voteId: gv.restoreVote.voteId, accept: true }); }
        return null; }; })() },
    { name: "rule/tie-vote-unknown", budget: 20, start: two, override: once((p, gv) => (atMyMain(p, gv) ? raw({ kind: "tie_vote", player: 0, voteId: 77, accept: true }) : null)) },
    { name: "rule/snapshot-recording-off", budget: 30, start: two, override: once((p, gv) => (atMyMain(p, gv) ? raw({ kind: "set_snapshot_recording", player: 0, enabled: false }) : null)) },
    { name: "rule/first-player-and-opening-cards", budget: 30, start: { firstPlayer: 1, players: [P("Blue", "test_rules_sac", { openingCards: ["Sol Ring", "Mountain"] }), P("White", "test_rules_tax", { startingHand: 5, startingLife: 25 })] } },
    { name: "rule/commander-damage-to-lose", budget: 80, start: { commanderDamageToLose: 3, poisonToLose: 2, players: [P("Blue", "test_rules_cmddmg"), P("White", "test_rules_tax")] }, setup: { at: atMain(), ops: async (p, gv) => [
      { op: "commanderDamage", player: "player-1", from: commanderOf(gv, "player-0"), n: 2 }, { op: "poison", player: "player-1", n: 1 }] } },
    { name: "rule/commander-damage-one", budget: 20, start: { players: [P("Blue", "test_rules_cmddmg"), P("White", "test_rules_tax")] },
      setup: { at: atMain(), ops: async (p, gv) => [{ op: "commanderDamage", player: "player-1", from: commanderOf(gv, "player-0"), n: 1 }] } },
    { name: "rule/archenemy-default-life", budget: 4, start: { teamRules: "teams", archenemy: true, players: tablePlayers("arch4").map(({ startingLife, ...x }) => x) } },
    { name: "rule/planechase-pooled-planes", budget: 6, start: { seed: 5, players: [P("Blue", "kykar_winds_fury", { planes: ["Interplanar Tunnel", "Feeding Grounds", "Naya", "Llanowar", "Sokenzan"].map((x) => ({ name: x })) }), P("White", "test_rules_filter")] } },
    { name: "rule/mulligan-once-each", budget: 20, start: two, ctx: { mulligans: { "player-0": 1, "player-1": 2 } } },
  ];
}
function javaCases(filter) {
  const all = [...scenarioNames().map((n) => scenarioCase(n)), ...javaGames(), ...javaEdges()];
  return filter ? all.filter((c) => filter(c.name)) : all;
}

// ───────── the wire layer: our own relay + node, WebSocket seats ─────────
function freePort() {
  return new Promise((resolve) => { const s = require("net").createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); }); });
}
const dockerQ = (args) => spawnSync("docker", args, { encoding: "utf8", env: { ...process.env, MSYS_NO_PATHCONV: "1" } });
async function wireStack(img) {
  const id = `${process.pid}-${containerSeq++}`;
  const net = `mtg-golden-net-${id}`, relay = `mtg-golden-relay-${id}`, node = `mtg-golden-node-${id}`;
  const port = await freePort();
  const down = () => { dockerQ(["rm", "-f", relay, node]); dockerQ(["network", "rm", net]); };
  dockerQ(["network", "create", net]);
  let r = dockerQ(["run", "-d", "--name", relay, "--network", net, "-p", `127.0.0.1:${port}:9443`, "-e", "MANABREW_SERVER_KEY=tts-local", img.relay]);
  if (r.status) { down(); throw new Error(`relay did not start: ${r.stderr}`); }
  await sleep(1500);
  r = dockerQ(["run", "-d", "--name", node, "--network", net, "--cpus", "2", "-e", `SELF_HOSTED_NODE_RELAY_URL=ws://${relay}:9443`, "-e", "SELF_HOSTED_NODE_SERVER_KEY=tts-local",
    "-e", "SELF_HOSTED_NODE_ROOM_NAME=golden", "-e", "SELF_HOSTED_NODE_ENGINE_BACKEND=forge", "-e", "SELF_HOSTED_NODE_FORMAT=commander", "-e", "SELF_HOSTED_NODE_MAX_PLAYERS=4",
    "-e", "SELF_HOSTED_NODE_AUTO_START=true", img.node]);
  if (r.status) { down(); throw new Error(`node did not start: ${r.stderr}`); }
  const t0 = REAL.now();
  while (!/room created/.test(dockerQ(["logs", node]).stdout + dockerQ(["logs", node]).stderr)) {
    if (REAL.now() - t0 > 120000) { const l = dockerQ(["logs", "--tail", "20", node]); down(); throw new Error(`the node made no room in 120 s: ${l.stdout}${l.stderr}`); }
    await sleep(1000);
  }
  await sleep(1000);
  return { url: `ws://127.0.0.1:${port}`, down, node };
}

// one seat on the wire: the relay's messages, the board it keeps (state + deltas), its prompts in a queue
class Seat {
  constructor(url, name, room) { Object.assign(this, { url, name, room, inbox: [], log: [], prompts: [], board: null }); }
  open() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.url);
      const to = REAL.setTimeout(() => reject(new Error(`${this.name}: no room ${this.room}`)), 30000);
      this.ws.addEventListener("open", () => this.send({ type: "Authenticate", username: this.name, password: "tts-local", service: false, client_platform: "unknown", engine_gate: "unknown", client_version: "3.56.0" }));
      this.ws.addEventListener("error", (e) => reject(new Error(`${this.name}: ${e.message || "socket error"}`)));
      this.ws.addEventListener("message", (ev) => {
        const m = JSON.parse(typeof ev.data === "string" ? ev.data : Buffer.from(ev.data).toString("utf8"));
        if (m.type === "AuthResult") this.send({ type: "ListRooms" });
        else if (m.type === "RoomList" && !this.roomId) {
          const r = (m.rooms || []).find((x) => x.room_name === this.room);
          if (r) { this.roomId = r.room_id; this.send({ type: "JoinRoom", room_id: r.room_id, observe: false, as_bot: false }); }
        } else if (m.type === "RoomUpdate") { this.lastRoom = m.room; if (!this.joined && m.room.players.some((p) => p.username === this.name)) { this.joined = true; REAL.clearTimeout(to); resolve(); } }
        else if (m.type === "GameStarted") { this.slot = `player-${m.player_order.indexOf(this.name)}`; this.order = m.player_order; this.board = null; }
        else if (m.type === "StateUpdate") this.onEnv(m.state);
        else if (m.type === "Error" || m.type === "GameAborted") this.log.push(norm({ relay: m.type, code: m.code, message: m.message || m.reason }));
      });
    });
  }
  send(m) { if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(m)); }
  onEnv(env) {
    if (!env || env.forPlayer !== this.slot) return;
    if (env.kind === "state") this.board = { state: env.state, fp: env.fingerprint };
    else if (env.kind === "stateDelta") {
      if (!this.board || this.board.fp !== env.base) { this.log.push("delta on another base: resync"); return this.send({ type: "RequestResync" }); }
      this.board = { state: require("../../bridge/state-delta").apply(this.board.state, env.patch), fp: env.fingerprint };
    } else if (env.kind === "prompt") this.prompts.push(env.prompt);
    else this.log.push(norm({ kind: env.kind, message: env.message, error: env.error }));
  }
  get gv() { return this.board?.state?.gameView || {}; }
  respond(p, a) { this.send({ type: "BroadcastState", state: { kind: "response", fromPlayer: this.slot, promptId: p.promptId ?? 0, action: a } }); }
  directive(d) { this.send({ type: "BroadcastState", state: { kind: "directive", fromPlayer: this.slot, directive: d } }); }
  close() { try { this.ws.close(); } catch {} }
}
const RO = "Rograkh, Son of Rohgahh";
const wcard = (name) => ({ identity: { name, setCode: "", cardNumber: "" }, manaCost: "", cmc: 0, types: [], subtypes: [], supertypes: [], colorIdentity: [], text: "", power: "", toughness: "" });
const MONO = (land) => ({ name: `golden-${land}`, cards: Array.from({ length: 99 }, () => wcard(land)) });
// wire games: decks of one card name, seat order and first player fixed. c: { name, budget, decks, steps, setup?, override? }
async function wireCase(stack, c) {
  const rec = { name: c.name, steps: [], notes: [] };
  const seats = [new Seat(stack.url, "golden-a", "golden"), new Seat(stack.url, "golden-b", "golden")];
  try {
    for (const [i, s] of seats.entries()) {
      await s.open();
      const d = MONO(c.lands?.[i] || "Mountain");
      s.send({ type: "SetDeckSelection", deck_name: d.name, deck: { name: d.name, cards: d.cards, sideboard: [], format: "commander", commanders: [wcard(RO)] }, commander_name: RO });
      s.send({ type: "SetReady", ready: true });
    }
    const t0 = REAL.now();
    while (!(seats[0].lastRoom?.players || []).filter((p) => p.ready && p.connected).length || (seats[0].lastRoom.players.filter((p) => p.ready && p.connected).length < 2)) {
      if (REAL.now() - t0 > 30000) { rec.end = "seats never ready"; return rec; }
      await sleep(50);
    }
    seats[0].send({ type: "BroadcastState", state: { kind: "roomRelay", protocol: "self-hosted-node", version: 1, messageId: "golden-cfg", roomId: seats[0].roomId, payload: { type: "gameConfig", firstPlayer: 0, players: [] } } });
    await sleep(300);
    seats[0].send({ type: "StartGame", format: "Commander", seat_order: seats.map((s) => s.name) });
    const views = {}, prompts = {};
    const ctx = { seat: {}, ...(c.ctx || {}) };
    let n = 0;
    const record = (kind, s, p, extra) => {
      const names = cardNames(s.gv, (p?.input?.cards || []).map(norm));
      const ren = (x) => wireCanon(x, names);
      const flat = wireView(s.gv);
      const step = { n: n++, kind, who: s.slot };
      if (p) { const inp = wireCanon(norm(p.input || {}), names); step.type = inp.type || p.kind; step.prompt = diff(prompts[s.slot] || {}, inp); prompts[s.slot] = inp; }
      step.view = diff(views[s.slot] || {}, flat);
      views[s.slot] = flat;
      if (s.log.length) { step.log = ren(s.log.splice(0)); }
      Object.assign(step, ren(extra));
      rec.steps.push(step);
      return step;
    };
    // the next prompt for either seat, after its board has settled (the board comes before its prompt)
    const next = async (ms = 60000) => {
      const t1 = REAL.now();
      for (;;) {
        for (const s of seats) if (s.prompts.length && s.board) { await sleep(150); const p = s.prompts.shift(); return { s, p }; }
        if (REAL.now() - t1 > ms) return null;
        await sleep(20);
      }
    };
    let setupDone = !c.setup;
    for (let k = 0; k < c.budget; k++) {
      const r = await next(c.wait || 60000);
      if (!r) { rec.end = `no prompt in ${Math.round((c.wait || 60000) / 1000)} s`; break; }
      const { s, p } = r, gv = s.gv;
      if (p.input?.type === "gameOver") { record("prompt", s, p, { answer: null }); rec.end = "game over"; break; }
      if (!setupDone && c.setup.at(p, gv, s)) {
        setupDone = true;
        s.directive({ type: "applyState", fixId: 900, ops: c.setup.ops(s) });
        const t2 = REAL.now();
        while (s.gv.stateFix?.fixId !== 900 && REAL.now() - t2 < 20000) await sleep(20);
        await sleep(200);
        record("setup", s, null, { applied: norm(s.gv.stateFix || null) });
        // (the setup's priority question is asked again)
        continue;
      }
      const custom = c.override ? await c.override(p, gv, s, seats, ctx) : null;
      const a = custom || answer({ ...p, decidingPlayerId: s.slot }, gv, ctx);
      // (an action answered by its label: action ids are positions in an id-ordered list)
      const said = (x) => { const id = x?.output?.actionId; const act = id && (p.input?.actions || []).find((q) => q.id === id); return act ? { ...x, output: { ...x.output, actionId: `${act.label || act.type} (${act.type})` } } : x; };
      const step = record("prompt", s, p, { answer: norm(said(a?.raw?.directive ? { directive: a.raw.directive } : a?.raw ?? a)) });
      if (!a) { rec.end = `unhandled ${p.input?.type}`; break; }
      if (a.skip) { if (a.again) s.prompts.unshift(p); continue; }
      if (a.raw !== undefined) { if (a.raw.directive) s.directive(a.raw.directive); else s.respond(p, a.raw); if (a.reprompt) s.prompts.unshift(p); continue; }
      s.respond(p, a);
    }
    if (!rec.end) rec.end = `step budget ${c.budget}`;
    await sleep(300);
    for (const s of seats) if (s.log.length) rec.notes.push(...s.log.splice(0).map((x) => `${s.slot}: ${JSON.stringify(x)}`));
    return rec;
  } finally {
    // (both concede, so the room is free for the next case)
    for (const s of seats) s.directive({ type: "concede" });
    await sleep(1500);
    for (const s of seats) { s.send({ type: "LeaveRoom" }); s.close(); }
    await sleep(1500);
  }
}
function wireCases() {
  const atMain0 = (p, gv, s) => s.slot === "player-0" && p.input?.type === "chooseAction" && gv.activePlayerId === "player-0" && /^main/.test(gv.step || "") && !(gv.stack || []).length;
  const raw = (x, reprompt) => ({ raw: x, reprompt });
  const once = (fn) => { let done = false; return async (...a) => { if (done) return null; const r = await fn(...a); if (r) done = true; return r; }; };
  const setup = (ops) => ({ at: atMain0, ops: (s) => ops.map((o) => ({ ...o, player: o.player === "me" ? s.slot : o.player === "them" ? (s.slot === "player-0" ? "player-1" : "player-0") : o.player })) });
  return [
    { name: "wire/mountains-60-steps", budget: 60 },
    { name: "wire/islands-vs-plains", budget: 40, lands: ["Island", "Plains"] },
    { name: "wire/setup-combat", budget: 50, setup: setup([
      { op: "createCard", name: "Colossal Dreadmaw", player: "me", zone: "battlefield" }, { op: "createCard", name: "Grizzly Bears", player: "them", zone: "battlefield" },
      { op: "createCard", name: "Ghostly Prison", player: "them", zone: "battlefield" }, { op: "mana", player: "me", mana: "C C C C" }, { op: "life", player: "them", n: 9 }]) },
    { name: "wire/setup-extra-turns", budget: 50, setup: setup([
      { op: "createCard", name: "Time Walk", player: "me", zone: "hand" }, { op: "mana", player: "me", mana: "U C" }]) },
    { name: "wire/setup-refused-card", budget: 6, setup: setup([{ op: "createCard", name: "No Such Card Anywhere", player: "me", zone: "hand" }]) },
    { name: "wire/garbage-answer", budget: 12, wait: 8000, override: once((p, gv, s) => (atMain0(p, gv, s) ? raw({ type: "chooseAction", output: { type: "act", actionId: "prompt-action-999" } }) : null)) },
    { name: "wire/wrong-prompt-type", budget: 12, wait: 8000, override: once((p, gv, s) => (atMain0(p, gv, s) ? raw({ type: "chooseBlockers", output: { type: "declareBlockers", assignments: [] } }) : null)) },
    { name: "wire/unknown-directive", budget: 12, wait: 8000, override: once((p, gv, s) => (atMain0(p, gv, s) ? raw({ directive: { type: "frobnicate", x: 1 } }, true) : null)) },
    { name: "wire/concede-mid-game", budget: 60, override: once((p, gv, s) => (gv.turn >= 2 && s.slot === "player-1" && p.input?.type === "chooseAction" ? raw({ directive: { type: "concede" } }, false) : null)) },
    { name: "wire/resync", budget: 60, override: once(async (p, gv, s) => {
      if (!(gv.turn >= 2 && atMain0(p, gv, s))) return null;
      s.send({ type: "RequestResync" });
      await sleep(1500);
      s.log.push({ resynced: { board: !!s.board, queued: s.prompts.map((x) => x.input?.type) } });
      return { skip: "resync asked", again: true };
    }) },
    // (seat 0's socket closed at its turn-3 main phase and the same user signs in again: what the relay and node send it)
    { name: "wire/reconnect", budget: 60, override: once(async (p, gv, s, seats) => {
      if (!(gv.turn >= 2 && atMain0(p, gv, s))) return null;
      s.close();
      await sleep(1500);
      const again = new Seat(s.url, s.name, s.room);
      again.slot = s.slot;
      await again.open().catch((e) => again.log.push(`reopen: ${e.message}`));
      await sleep(3000);
      seats[0] = again;
      again.log.push({ reconnected: { board: !!again.board, prompts: again.prompts.map((x) => x.input?.type) } });
      if (!again.board) again.board = s.board;
      // (a prompt sent again is answered; none: the one that was open is answered through the new socket)
      if (!again.prompts.length) again.prompts.push(p);
      return { skip: "reconnected" };
    }) },
  ];
}

module.exports = { images, imageExists, javaEngine, javaCase, javaCases, wireStack, wireCase, wireCases, scenarioNames, flatView, diff, norm, answer, sleep, REAL, mainCheckout };
