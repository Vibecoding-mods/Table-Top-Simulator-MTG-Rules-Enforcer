// What the ported engine (our patches on upstream Manabrew/Forge, up1209/up1210) sends differently, and the table
// reading it as before. Each question in both shapes: today's engine's (the golden master's deployed record) and the
// ported one's (its up1209 record); the table shows the same, and its answer reaches the engine.
//   - a player target Forge titles "Choose a player" with the hint "hostile" (its "Pump" placeholder became
//     "TargetOnly": Harmless Offering, live-r1b / mairsil-4), where it said "Choose player to buff";
//   - a card revealed to pay a cost, min 0 instead of 1 (Choked Estuary, mairsil-7): still asked as the card to reveal;
//   - an Archenemy scheme's "you may pay {X}" asked as X alone, without "Use triggered ability of ...?" (game/archenemy);
//   - Planechase: the "Planar Dice" effect card in every player's command zone (game/planechase): no card on the table,
//     in the log or in the text board, and its die roll is still the plane's.
//   node tests/test_bridge_upstream_engine.js
const harness = require("./bridge-harness");

let failed = 0, passed = 0;
const ok = (name, cond, why) => { if (cond) passed++; else { failed++; process.stdout.write(`FAIL ${name}${why !== undefined ? `: ${String(why).slice(0, 500)}` : ""}\n`); } };
const same = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
const clone = (x) => JSON.parse(JSON.stringify(x));
const D2 = require("./golden/fixtures/dump2.json");
const board = () => { const b = clone(D2.board); Object.assign(b.gameView, { activePlayerId: "player-0", step: "main1", priorityPlayerId: "player-0", stack: [] }); return b; };

function seated(h, b, fromTable = true) {
  const seat = new h.B.Seat("White", "neheb_minotaur_commander");
  seat.slot = "player-0";
  seat.respond = function respond(promptId, type, output) { this.sentOut = { type, output }; };
  seat.board = { state: b, fingerprint: null };
  h.B._setGame({ seats: new Map([["White", seat]]), bots: 1, total: 2, playerOrder: ["tts-White-002k", "self-hosted-node-77-bot"],
    slotNames: { "player-0": "White", "player-1": "AI 1" }, slotColor: { "player-0": "White", "player-1": "Red" },
    started: true, closing: false, fromTable, sentStatic: {}, sentZones: {}, eventSeq: 10 });
  return seat;
}
// the question as the table shows it, and what the bridge sends for the options picked (indexes, or numbers)
function ask(prompt, picks, b = board()) {
  const h = harness.load();
  try {
    const seat = seated(h, b);
    h.B.onPrompt(seat, clone(prompt));
    const ui = seat.prompt?.ui;
    const shown = ui ? { title: ui.title, text: ui.text, options: (ui.options || []).map((o) => o.label), min: ui.min, max: ui.max, mode: ui.mode } : null;
    let sent = null;
    if (ui && picks) {
      h.B.onTTS({ t: "answer", color: "White", promptId: seat.prompt.promptId, choice: ui.mode === "number" ? picks.map(String) : picks.map((i) => ui.options[i].id) });
      sent = seat.sentOut || null;
    }
    return { shown, sent: sent || seat.sentOut || null };
  } finally { harness.restore(); }
}
const SRC = (id, name, text = "") => ({ id, identity: { name }, text });

// ── a player target: "Choose player to buff" (today) / "Choose a player", hostile (ported) ──
{
  const h = harness.load();
  try {
    const t = h.B.targetTitle;
    same("player target, one: today's title", t("Choose player to buff", "Harmless Offering", 1, 1), "Choose a player");
    same("player target, one: the ported engine's title reads the same", t("Choose a player", "Harmless Offering", 1, 1), "Choose a player");
    same("player target, up to two: today's", t("Choose player to buff", "X", 0, 2), "Choose up to 2 players");
    same("player target, up to two: the ported engine's counts the players too", t("Choose a player", "X", 0, 2), "Choose up to 2 players");
    same("player target with a verb is unchanged", t("Choose player to lose life", "X", 1, 1), "Choose a player to lose life");
    same("a card's own sentence stays as it is", t("Choose target creature you control", "X", 1, 1), "Choose target creature you control");
  } finally { harness.restore(); }
  for (const [shape, title, hostile, intent] of [["today", "Choose player to buff", false, "buff"], ["ported", "Choose a player", true, "hostile"]]) {
    const p = { promptId: 7, kind: "prompt", sourceCard: SRC("engine-card-300", "Harmless Offering", "Target opponent gains control of target permanent you control."),
      input: { type: "chooseBoardTargets", presentation: { title, targets: [] }, candidates: [{ kind: "player", id: "player-1" }], hostile, intent, minTargets: 1, maxTargets: 1, chosenTargets: 0, cancellable: true } };
    const { shown, sent } = ask(p, [0]);
    same(`Harmless Offering's opponent (${shape}): the question`, shown && { title: shown.title, options: shown.options }, { title: "Harmless Offering: choose a player", options: ["AI 1"] });
    same(`Harmless Offering's opponent (${shape}): the answer`, sent?.output?.chosen || sent?.output, [{ kind: "player", id: "player-1" }]);
  }
}

// ── a card revealed to pay a cost: min 1 (today) / min 0 (ported) ──
{
  const card = (n, name) => ({ id: `engine-card-${n}`, identity: { name, isToken: false }, types: ["Land"], subtypes: ["Island", "Swamp"], zone: "hand", controllerId: "player-0", ownerId: "player-0", text: "" });
  for (const [shape, min] of [["today", 1], ["ported", 0]]) {
    const p = { promptId: 8, kind: "prompt", sourceCard: SRC("engine-card-310", "Choked Estuary", "As Choked Estuary enters, you may reveal an Island or Swamp card from your hand. If you don't, Choked Estuary enters tapped."),
      input: { type: "chooseCards", presentation: { title: "Choked Estuary", description: "Reveal for cost" }, cards: [card(311, "Watery Grave"), card(312, "Xander's Lounge")], min, max: 1 } };
    const b = board();
    b.gameView.zones.find((z) => z.zone === "hand" && z.ownerId === "player-0").cards.push(...p.input.cards.map(clone));
    const { shown, sent } = ask(p, [1], b);
    same(`Choked Estuary's reveal (${shape}): asked as the card it reveals`, shown?.title, "Choked Estuary: reveal which card for the cost?");
    same(`Choked Estuary's reveal (${shape}): both cards offered`, shown?.options, ["Watery Grave", "Xander's Lounge"]);
    same(`Choked Estuary's reveal (${shape}): the card picked reaches the engine`, sent?.output, { type: "chooseCardsDecision", chosenCardIds: ["engine-card-312"] });
    ok(`Choked Estuary's reveal (${shape}): Done with none said only where it is allowed`, min ? !/Done with none/.test(shown?.text || "") : /Done with none: you don't pay that cost/.test(shown?.text || ""), shown?.text);
  }
}

// ── Archenemy: "you may pay {X}" ──
{
  const scheme = SRC("engine-card-320", "Every Last Vestige Shall Rot", "When you set this scheme in motion, you may pay {X}. If you do, put each nonland permanent target player controls with mana value X or less on the bottom of its owner's library.");
  const p = { promptId: 9, kind: "prompt", sourceCard: scheme, input: { type: "chooseNumber", presentation: { title: "Choose a value for X", targets: [] }, min: 0, max: 1 } };
  const { shown, sent } = ask(p, [1]);
  same("scheme's X: the question", shown && { title: shown.title, mode: shown.mode, min: shown.min, max: shown.max }, { title: "Every Last Vestige Shall Rot: choose X", mode: "number", min: 0, max: 1 });
  same("scheme's X: what paying does, and that 0 doesn't pay", shown?.text, "If you do, put each nonland permanent target player controls with mana value X or less on the bottom of its owner's library. 0: don't pay.");
  same("scheme's X: the number reaches the engine", sent?.output, { type: "numberDecision", chosenNumber: 1 });
  const plain = ask({ ...p, sourceCard: SRC("engine-card-321", "Fireball", "Fireball deals X damage divided evenly, rounded down, among any number of targets.") }, null).shown;
  ok("an X with no \"may pay\" gets no such words", !plain?.text, plain?.text);
}

// ── a refused attack: "Attack declaration invalid" then the question again (today) / the question again with Forge's
// reason in `error` (ported; live-b1-a, Crawlspace) ──
const ATTACKERS = ["engine-card-22", "engine-card-64", "engine-card-65"];
const CRAWL_ERROR = "The maximum number of attacking creatures is 2 (Crawlspace (126): No more than two creatures can attack you each combat.), but you declared 3.\nThe maximum number of creatures that can attack AI 1 is 2 (Crawlspace (126): No more than two creatures can attack you each combat.), but you declared 3.";
async function refusedAttack(shape, limiter = ["Crawlspace", "No more than two creatures can attack you each combat."]) {
  const h = harness.load();
  try {
    const b = board();
    const all = b.gameView.zones.flatMap((z) => z.cards || []);
    for (const id of ATTACKERS) Object.assign(all.find((c) => c.id === id), { identity: { name: `Bear ${id.slice(-2)}` }, types: ["Creature"], text: "" });
    Object.assign(all.find((c) => c.id === "engine-card-126"), { identity: { name: limiter[0] }, types: ["Enchantment"], text: limiter[1] });
    const seat = seated(h, b);
    const ask = (extra = {}) => ({ type: "chooseAttackers", attackers: ATTACKERS.map((id) => ({ attackerId: id, validTargetIds: ["player-1"], mustAttack: false })), ...extra });
    h.B.onPrompt(seat, { promptId: 900, decidingPlayerId: "player-0", input: ask() }); await h.flush();
    seat.prompt.toOutput(ATTACKERS.map((id) => `${id}|player-1`));
    const from = h.effects.length;
    if (shape === "today") { h.B.onPrompt(seat, { promptId: 901, decidingPlayerId: "player-0", input: { type: "revealCards", presentation: { title: "Attack declaration invalid" }, cards: [] } }); await h.flush(); }
    h.B.onPrompt(seat, { promptId: 902, decidingPlayerId: "player-0", input: ask(shape === "today" ? {} : { error: CRAWL_ERROR }) }); await h.flush();
    const chat = h.effects.slice(from).filter((e) => e.tts?.t === "chat").map((e) => e.tts.text).join(" | ");
    const note = seat.prompt?.ui?.note;
    seat.prompt.toOutput(["__noattack"]);
    return { chat, note, after: seat.attackRefused };
  } finally { harness.restore(); }
}

// ── Planechase: the "Planar Dice" effect card in the command zones ──
const PLANE = { id: "engine-card-400", identity: { name: "Akoum" }, types: ["Plane"], ownerId: "player-1", controllerId: "player-1", text: "Akoum's text\nWhenever chaos ensues, something happens." };
const DIE = (n, owner) => ({ id: `engine-card-${n}`, identity: { name: "Planar Dice", setCode: "???", cardNumber: "", isToken: false }, color: "", manaCost: "no cost", cmc: 0, types: [], subtypes: [], supertypes: [], text: "", controllerId: owner, ownerId: owner, zone: "command", mayPlay: owner === "player-0" });
function planar(dice) {
  const b = board();
  const gv = b.gameView;
  const cz = (owner) => { let z = gv.zones.find((x) => x.zone === "command" && x.ownerId === owner); if (!z) gv.zones.push(z = { zone: "command", ownerId: owner, cards: [], count: 0 }); return z; };
  cz("player-1").cards.push(PLANE);
  if (dice) { cz("player-0").cards.push(DIE(401, "player-0")); cz("player-1").cards.push(DIE(402, "player-1")); }
  for (const z of gv.zones) if (z.zone === "command") z.count = z.cards.length;
  gv.planar = { controllerId: "player-1", planeIds: ["engine-card-400"], dieRollsThisTurn: 0, deckCounts: { "player-0": 9, "player-1": 8 } };
  return b;
}
// what the table draws in each command zone, the log's cards, and the text board's command zones
async function shownOf(b) {
  const h = harness.load();
  try {
    seated(h, b);
    h.B.sendTable(); await h.flush();
    // (the first table message has every zone; later ones only what changed, "keep" the rest)
    const t = h.effects.filter((e) => e.tts?.t === "table").map((e) => e.tts).find((x) => x.players.every((p) => p.command));
    const command = Object.fromEntries((t?.players || []).map((p) => [p.color, (p.command || []).map((c) => c.n || c.id)]));
    const log = Object.values(h.B.logSnapshot(b.gameView).cards).map((c) => c.name);
    const seat = seated(h, b, false);
    h.B.sendView(seat); await h.flush();
    const v = h.effects.filter((e) => e.tts?.t === "view").map((e) => e.tts.view).at(-1);
    return { command, log, text: (v?.players || []).map((p) => p.command) };
  } finally { harness.restore(); }
}

(async () => {
  {
    const want = "That attack isn't legal. Crawlspace (AI 1): no more than 2 creatures can attack AI 1 each combat. You chose 3.";
    for (const shape of ["today", "ported"]) {
      const r = await refusedAttack(shape);
      same(`refused attack (${shape}): said in chat`, r.chat, `[MTG] ${want}`);
      same(`refused attack (${shape}): kept on the question asked again`, r.note, want);
      ok(`refused attack (${shape}): forgotten once answered`, r.after == null, r.after);
    }
    // (a limit the bridge doesn't read: Forge's own reason, without its card numbers)
    const r = await refusedAttack("ported", ["Stormfront Riders", "Flying"]);
    same("refused attack (ported), a limit the table can't read: Forge's reason", r.note, "That attack isn't legal. The maximum number of attacking creatures is 2 (Crawlspace: No more than two creatures can attack you each combat.), but you declared 3.");
  }
  const today = await shownOf(planar(false)), ported = await shownOf(planar(true));
  ok("Planar Dice: the boards drawn (White's commander in its command zone)", (today.command.White || []).length === 1 && today.text.length === 2, JSON.stringify(today));
  same("Planar Dice: each command zone on the table as today's", ported.command, today.command);
  ok("Planar Dice: no Planar Dice card on the table", !JSON.stringify(ported.command).includes("Planar Dice"), JSON.stringify(ported.command));
  same("Planar Dice: the log's cards as today's", ported.log, today.log);
  same("Planar Dice: the text board's command zones as today's", ported.text, today.text);
  // the die's roll: its action names the Planar Dice card; still offered once, on the plane
  const h = harness.load();
  try {
    const seat = seated(h, planar(true));
    const ROLL = (id, n) => ({ id, type: "activateAbility", cardId: `engine-card-${n}`, description: "{X}: Roll the planar dice. X is equal to the number of times you have previously taken this action this turn." });
    h.B.onPrompt(seat, { promptId: 900, decidingPlayerId: "player-0", input: { type: "chooseAction", actions: [{ id: "pass", type: "pass" }, ROLL("r1", 401), ROLL("r2", 402)] } });
    await h.flush();
    const rolls = (seat.prompt?.ui?.options || []).filter((o) => /planar/i.test(o.label));
    same("Planar Dice: the roll once, on the plane", rolls.map((o) => [o.id, o.cardId, o.label]), [["r1", "engine-card-400", "Roll the planar die (free)"]]);
  } finally { harness.restore(); }
  console.log(failed ? `\n${failed} failed, ${passed} passed` : `all ${passed} checks pass`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log(`FAIL ${e.stack}`); process.exit(2); });
