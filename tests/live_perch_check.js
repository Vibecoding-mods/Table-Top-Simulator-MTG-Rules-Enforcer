// Perch Protection ({4}{W}{W} instant) against the real engine, headless, no TTS, two human seats. Oracle: "Gift an extra
// turn. Create four 2/2 blue Bird creature tokens with flying. If the gift was promised, all permanents you control phase
// out, and until your next turn, your life total can't change and you gain protection from everything. Exile Perch
// Protection." (the user 2026-11-30: "Perch Protection, make sure this works properly in tts"). Expected results from the
// rules, not from what the engine does:
//   CR 702.174  the gift is promised as the spell is cast; the promised opponent takes the extra turn after this one.
//   CR 702.26b  phased out: treated as though it doesn't exist; the four Birds phase out too (they are permanents you
//               control when the phasing happens), and so do the lands. CR 702.26d: they phase in in C's next untap step.
//   CR 702.16   a player with protection from everything: damage that would be dealt to them is prevented; and the life
//               total can't change, so T's attack in its extra turn leaves C at 40.
//   Perch Protection is exiled, not put in the graveyard.
// Needs a fresh test stack: tools/live-check.sh <node tag> tests/live_perch_check.js.
const delta = require("../bridge/state-delta");

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const RELAY = arg("relay", "ws://127.0.0.1:9444"), ROOM = arg("room", "tts-test"), KEY = "tts-local", SEATS = Number(arg("seats", 2));
const VERBOSE = process.argv.includes("--verbose");
// --dump <file>: write the caster's board after the spell and in the extra turn (the table case's input)
const DUMP = arg("dump", null), dumped = {};
const dump = (k, g) => { if (!DUMP) return; dumped[k] = JSON.parse(JSON.stringify(g)); require("fs").writeFileSync(DUMP, JSON.stringify(dumped)); };

const card = (name) => ({ identity: { name, setCode: "", cardNumber: "" }, manaCost: "", cmc: 0, types: [], subtypes: [], supertypes: [], colorIdentity: [], text: "", power: "", toughness: "" });
const PERCH = "Perch Protection", BEAR = "Grizzly Bears";
const cards = [];
for (const [n, k] of [["Plains", 60], [BEAR, 39]]) for (let i = 0; i < k; i++) cards.push(card(n));
const COMMANDER = "Rograkh, Son of Rohgahh";
const DECK = { deckName: "perch-check", deck: { name: "perch-check", cards, sideboard: [], format: "commander", commanders: [card(COMMANDER)] }, commanderName: COMMANDER };

const results = [];
const check = (ok, what) => { results.push({ ok: !!ok, what }); process.stdout.write(`${ok ? "pass" : "FAIL"}: ${what}\n`); return !!ok; };
let finished = false, started = false;
const finish = (why) => {
  if (finished) return;
  finished = true;
  if (why) process.stdout.write(`stopped: ${why}\n`);
  const bad = results.filter((r) => !r.ok).length;
  process.stdout.write(`${bad || why ? "FAILED" : "PASSED"}: ${results.length - bad} of ${results.length} checks${why ? ", did not finish" : ""}\n`);
  process.exit(bad || why ? 1 : 0);
};
setTimeout(() => finish(`timed out in state ${S.state}`), Number(arg("timeout", 300)) * 1000);

const cname = (c) => c.identity?.name || c.name || "";
const zone = (g, z, owner) => (g.zones || []).find((x) => x.zone === z && x.ownerId === owner)?.cards || [];
const fieldOf = (g, slot) => (g.zones || []).filter((z) => z.zone === "battlefield").flatMap((z) => (z.cards || []).map((c) => ({ ...c, ctl: c.controllerId || z.ownerId }))).filter((c) => c.ctl === slot);
const empty = (g) => !(g.stack || []).length;
const label = (a) => a.label || a.description || "";
const playerOf = (g, slot) => (g.players || []).find((p) => p.id === slot) || {};

// S.state: setup -> fix -> cast -> gift -> resolving -> resolved -> extra -> attacked -> back -> done
const S = { state: "setup", C: null, T: null, fixId: 800, sawExtra: false, lifeBefore: null };
const clients = [];
const by = (slot) => clients.find((x) => x.slot === slot);

class Client {
  constructor(i) {
    this.i = i;
    this.name = `tts-perch-${i}-${Math.random().toString(36).slice(2, 6)}`;
    this.ws = new WebSocket(RELAY);
    this.ws.addEventListener("open", () => this.send({ type: "Authenticate", username: this.name, password: KEY, service: false, client_platform: "unknown", engine_gate: "unknown", client_version: "3.56.0" }));
    this.ws.addEventListener("message", (ev) => this.onMsg(JSON.parse(typeof ev.data === "string" ? ev.data : Buffer.from(ev.data).toString("utf8"))));
  }
  get g() { return this.board?.state?.gameView || {}; }
  send(m) { if (this.ws.readyState === 1) this.ws.send(JSON.stringify(m)); }
  respond(p, type, output) { this.send({ type: "BroadcastState", state: { kind: "response", fromPlayer: this.slot, promptId: p.promptId ?? 0, action: { type, output } } }); }
  directive(directive) { this.send({ type: "BroadcastState", state: { kind: "directive", fromPlayer: this.slot, directive } }); }
  onMsg(msg) {
    if (msg.type === "AuthResult") this.send({ type: "ListRooms" });
    else if (msg.type === "RoomList" && !this.roomId) {
      const room = msg.rooms.find((r) => r.room_name === ROOM);
      if (!room) return finish(`room ${ROOM} not found`);
      this.roomId = room.room_id;
      this.send({ type: "JoinRoom", room_id: this.roomId, observe: false, as_bot: false });
    } else if (msg.type === "RoomUpdate" && msg.room.room_id === this.roomId) {
      if (!this.joined && msg.room.players.some((p) => p.username === this.name)) {
        this.joined = true;
        this.send({ type: "SetDeckSelection", deck_name: DECK.deckName, deck: DECK.deck, commander_name: DECK.commanderName });
        this.send({ type: "SetReady", ready: true });
        if (this.i + 1 < SEATS) clients[this.i + 1] = new Client(this.i + 1);
      }
      const ready = msg.room.players.filter((p) => p.ready && p.connected).length;
      if (!started && this.i === 0 && msg.room.status === "Lobby" && ready >= SEATS) { started = true; this.send({ type: "StartGame", format: "Commander" }); }
    } else if (msg.type === "GameStarted") this.slot = `player-${msg.player_order.indexOf(this.name)}`;
    else if (msg.type === "StateUpdate") this.onEnv(msg.state);
    else if (msg.type === "Error") process.stdout.write(`seat ${this.i} relay error ${msg.code} ${msg.message}\n`);
    else if (msg.type === "GameAborted") finish("the game aborted");
  }
  onEnv(env) {
    if (!env || !this.slot || env.forPlayer !== this.slot) return;
    if (env.kind === "state" || env.kind === "stateDelta") {
      if (env.kind === "state") this.board = { state: env.state, fp: env.fingerprint };
      else {
        if (!this.board || this.board.fp !== env.base) return this.send({ type: "RequestResync" });
        this.board = { state: delta.apply(this.board.state, env.patch), fp: env.fingerprint };
      }
    } else if (env.kind === "prompt") {
      if (this.board) this.answer(env.prompt);
      else this.pending = env.prompt;
    } else if (env.kind === "fatal") finish(`engine fatal: ${env.message}`);
    else if (env.kind === "error") finish(`engine error: ${JSON.stringify(env.error)}`);
    if (this.board && this.pending) { const p = this.pending; this.pending = null; this.answer(p); }
  }
  answer(p) {
    const g = this.g, input = p.input || {}, type = p.kind === "priority" ? "chooseAction" : input.type;
    if (VERBOSE) process.stdout.write(`seat ${this.slot} t${g.turn} ${g.step} active ${g.activePlayerId}: ${type} (${S.state}) ${JSON.stringify(input).slice(0, 300)}\n`);
    switch (type) {
      case "gameOver": return finish("the game ended");
      case "diceRolled": return this.respond(p, type, { type: "diceRolledAcknowledged" });
      case "mulligan": return this.respond(p, type, { type: "mulliganDecision", keep: true });
      case "chooseAction": return priority(this, p, g);
      case "payManaCost": return this.respond(p, type, input.canConfirmFromPool ? { type: "pay", auto: false } : { type: "pay", auto: true });
      case "chooseBoardTargets": {
        if (this.slot === S.C && S.state === "gift") process.stdout.write(`C's targets while casting: ${JSON.stringify(input.candidates || []).slice(0, 300)}\n`);
        return this.respond(p, type, { type: "boardTargets", chosen: (input.candidates || []).slice(0, Math.max(1, input.minTargets || 0)).map(({ kind, id }) => ({ kind, id })) });
      }
      case "chooseBoolean": return this.respond(p, type, { type: "decision", value: this.slot === S.C && S.state === "gift" });
      case "chooseCards": return this.respond(p, type, { type: "chooseCardsDecision", chosenCardIds: (input.cards || []).slice(0, input.min || 0).map((c) => c.id) });
      case "chooseFromSelection": return selection(this, p, input);
      case "chooseAttackers": return attackers(this, p, input);
      case "chooseBlockers": return this.respond(p, type, { type: "declareBlockers", assignments: [] });
      case "revealCards": return this.respond(p, type, { type: "revealCardsAcknowledged" });
      case "chooseNumber": return this.respond(p, type, { type: "numberDecision", chosenNumber: input.min ?? 0 });
      case "reorder": return this.respond(p, type, { type: "reorderDecision", orderedIds: (input.items || []).map((x) => x.id) });
      case "scry": return this.respond(p, type, { type: "scryDecision", zoneCardIds: (input.zones || []).map(() => []) });
      case "chooseDamageAssignmentOrder": return this.respond(p, type, { type: "damageAssignmentOrderDecision", orderedBlockerIds: input.blockerIds || [] });
      case "chooseCombatDamageAssignment": {
        const to = input.defenderId || (input.blockerIds || [])[0];
        return this.respond(p, type, { type: "combatDamageAssignmentDecision", assignments: to ? [{ assigneeId: to, damage: input.totalDamage }] : [] });
      }
      default:
        process.stdout.write(`${JSON.stringify(p).slice(0, 700)}\n`);
        return finish(`unexpected question ${type}`);
    }
  }
}

function selection(c, p, input) {
  const labels = (input.options || []).map((o) => o.label || "");
  if (c.slot === S.C && S.state === "cast") {
    process.stdout.write(`C's cast choice: ${JSON.stringify(labels)}\n`);
    const gift = labels.findIndex((l) => /gift|promise/i.test(l));
    check(gift >= 0, `casting ${PERCH} asks whether to promise the gift: ${JSON.stringify(labels)}`);
    if (gift < 0) return finish("no gift option");
    S.state = "gift";
    return c.respond(p, "chooseFromSelection", { type: "selectionDecision", chosenIndices: [gift] });
  }
  if (VERBOSE || S.state === "gift") process.stdout.write(`seat ${c.slot} selection (${S.state}): ${JSON.stringify(labels)}\n`);
  return c.respond(p, "chooseFromSelection", { type: "selectionDecision", chosenIndices: input.minTotal || input.min ? [0] : [] });
}

function attackers(c, p, input) {
  const all = input.attackers || [];
  if (c.slot === S.T && S.state === "extra") {
    const as = all.filter((a) => (a.validTargetIds || []).includes(S.C)).map((a) => ({ attackerId: a.attackerId, targetId: S.C }));
    check(as.length >= 3, `T may attack C in its extra turn (protection from everything doesn't stop an attack, CR 702.16): ${as.length} of ${all.length} attackers can`);
    S.lifeBefore = playerOf(c.g, S.C).life;
    S.attackers = as.length;
    S.state = as.length ? "attacked" : "extra-noattack";
    return c.respond(p, "chooseAttackers", { type: "declareAttackers", assignments: as });
  }
  return c.respond(p, "chooseAttackers", { type: "declareAttackers", assignments: [] });
}

function afterResolve(g) {
  dump("resolved", g);
  // (with more than one opponent the promised one gets the turn: whoever has it queued)
  const promised = (g.players || []).filter((p) => p.id !== S.C && Number(p.extraTurnCount) >= 1).map((p) => p.id);
  check(promised.length === 1, `exactly one opponent, the promised one, has the extra turn: ${JSON.stringify(promised)}`);
  if (promised.length === 1) S.T = promised[0];
  const perm = fieldOf(g, S.C);
  const birds = perm.filter((x) => /bird/i.test(cname(x)));
  process.stdout.write(`C's permanents after ${PERCH}: ${perm.length} (${perm.filter((x) => x.phasedOut).length} phased out); birds ${JSON.stringify(birds.map((b) => `${cname(b)} ${b.power}/${b.toughness} po=${!!b.phasedOut}`))}\n`);
  check(birds.length === 4, `four Bird tokens were created (${birds.length})`);
  check(birds.every((b) => String(b.power) === "2" && String(b.toughness) === "2"), "the Birds are 2/2");
  check(perm.length >= 10 && perm.every((x) => x.phasedOut), `every permanent C controls is phased out, the Birds and lands too (${perm.filter((x) => x.phasedOut).length} of ${perm.length})`);
  check(zone(g, "exile", S.C).some((x) => cname(x) === PERCH), `${PERCH} is in exile`);
  check(!zone(g, "graveyard", S.C).some((x) => cname(x) === PERCH), `${PERCH} is not in the graveyard`);
  const me = playerOf(g, S.C);
  const kws = (me.playerKeywords || []).map(String);
  process.stdout.write(`C's player keywords: ${JSON.stringify(kws)}; effects: ${JSON.stringify((me.effects || []).map((e) => e.text || e.name)).slice(0, 400)}\n`);
  check(kws.some((k) => /protection/i.test(k) && /everything/i.test(k)), "C has protection from everything");
  const lock = (me.effects || []).some((e) => /life total can't change/i.test(`${e.text || ""} ${e.name || ""}`));
  check(lock, "C's effects say the life total can't change");
  const t = playerOf(g, S.T);
  process.stdout.write(`T's queued extra turns: ${t.extraTurnCount ?? "?"}\n`);
  check(Number(t.extraTurnCount) >= 1, `T, the promised opponent, has an extra turn queued (${t.extraTurnCount})`);
}

function priority(c, p, g) {
  const pass = () => c.respond(p, "chooseAction", { type: "pass" });
  const main = /main/i.test(g.step || ""), acting = g.activePlayerId === c.slot;
  const actions = p.input?.actions || [];
  if (S.state === "setup" && acting && main && empty(g)) {
    S.C = c.slot;
    S.T = clients.map((x) => x.slot).find((s) => s !== c.slot);
    S.state = "fix";
    S.fixId++;
    S.startTurn = g.turn;
    const ops = [{ op: "createCard", name: PERCH, player: S.C, zone: "hand" }, { op: "createCard", name: BEAR, player: S.C, zone: "battlefield" }];
    for (let i = 0; i < 6; i++) ops.push({ op: "createCard", name: "Plains", player: S.C, zone: "battlefield" });
    for (let i = 0; i < 3; i++) ops.push({ op: "createCard", name: BEAR, player: S.T, zone: "battlefield" });
    return c.directive({ type: "applyState", fixId: S.fixId, ops });
  }
  if (S.state === "fix" && c.slot === S.C) {
    if (g.stateFix?.fixId !== S.fixId) return pass();
    if (!g.stateFix.ok && g.stateFix.applied !== true) return finish(`set-up refused: ${JSON.stringify(g.stateFix).slice(0, 300)}`);
    const cast = actions.find((a) => new RegExp(PERCH).test(label(a)));
    if (!cast) return finish(`no action casts ${PERCH}: ${JSON.stringify(actions.map(label))}`);
    S.state = "cast";
    return c.respond(p, "chooseAction", { type: "act", actionId: cast.id });
  }
  if ((S.state === "gift" || S.state === "cast") && !empty(g)) { if (S.state === "cast") S.state = "gift"; return pass(); }
  if (S.state === "gift" && empty(g) && c.slot === S.C) {
    S.state = "resolved";
    afterResolve(c.g);
    return pass();
  }
  // T's turns: the first one after C's must be the extra one
  if ((S.state === "resolved") && acting && c.slot === S.T) {
    const extra = playerOf(g, S.T).isExtraTurn === true;
    check(extra, `the turn after C's is T's extra turn (turn ${g.turn}, isExtraTurn ${playerOf(g, S.T).isExtraTurn})`);
    check(fieldOf(g, S.C).every((x) => x.phasedOut), "C's permanents are still phased out in T's turn");
    S.state = "extra";
    dump("extra", g);
  }
  if (S.state === "attacked" && c.slot === S.T && acting && /end|cleanup|main2|postcombat/i.test(g.step || "")) {
    const life = playerOf(g, S.C).life;
    check(life === S.lifeBefore, `T's ${S.attackers} attacking Bears changed nothing: C's life ${S.lifeBefore} -> ${life}`);
    S.state = "after-attack";
  }
  if ((S.state === "after-attack" || S.state === "extra-noattack" || S.state === "extra") && acting && c.slot === S.C) {
    S.state = "back";
    const perm = fieldOf(g, S.C);
    const me = playerOf(g, S.C);
    process.stdout.write(`C's turn ${g.turn} (${g.step}): ${perm.filter((x) => x.phasedOut).length} of ${perm.length} still phased out; keywords ${JSON.stringify(me.playerKeywords || [])}; life ${me.life}\n`);
    check(S.attackers >= 3, `T attacked C in its extra turn (${S.attackers} attackers; no attack question for T means nothing was tested)`);
    check(perm.length >= 10 && perm.every((x) => !x.phasedOut), "in C's next turn everything C controls has phased back in");
    check(perm.filter((x) => /bird/i.test(cname(x))).length === 4, "the four Birds are back");
    check(!(me.playerKeywords || []).some((k) => /everything/i.test(String(k))), "C's protection from everything has ended");
    check(!(me.effects || []).some((e) => /life total can't change/i.test(`${e.text || ""} ${e.name || ""}`)), "the life lock has ended");
    check(me.life === 40, `C is still at 40 life (${me.life})`);
    S.state = "done";
    return setTimeout(() => finish(), 300);
  }
  if (S.state === "done") return;
  return pass();
}

clients[0] = new Client(0);
