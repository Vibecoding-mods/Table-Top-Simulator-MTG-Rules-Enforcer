// Paying a "monohybrid" cost: Reaper King's {2/W}{2/U}{2/B}{2/R}{2/G} (bridge.js payPlan, smartPayTap, tapKeepsPlan
// and the payManaCost options). A live game, 2026-12-11: Yellow had Underground Sea, Volcanic Island, Spara's
// Headquarters (W/U/G), Tundra, Savannah and Plateau; the Sea is the only {B}. Forge's auto-pay tapped all six for
// White and Blue and left {2/B}{2/R}{2/G}; by hand, the first button was the Sea's {U}, the player took it, and from
// then on nothing could pay the {2/B}. The checks:
//  - Auto-pay: the bridge plans it, taps five lands for the five colours, one per question (Spara's, making three
//    colours, kept), and pays from the pool
//  - by hand: exactly the taps after which some way to pay is left are offered (an oracle trying every colour of every
//    land), on the live board, without Plateau (tighter: Volcanic the only {R}), and after each tap of a sequence;
//    the Sea's {U} first of all isn't, its {B} is, ranked as needed
//  - with a source the plan can't read (one making two mana), such a tap is still offered, but last and ranked 0
//  - no plan at all (no Sea, so no {B}): every tap offered as before and Auto-pay is Forge's
// Forge's side as our build does it (ManaBrewInteractiveController.payManaInteractively): a tap floats its mana, the
// cost stays the whole cost, and canConfirmFromPool says when the pool covers it (a {2/X} by its own colour).
//   node tests/test_bridge_monohybrid_pay.js
const harness = require("./bridge-harness");

let failed = 0, passed = 0;
const ok = (name, cond, why) => { if (cond) passed++; else { failed++; process.stdout.write(`FAIL ${name}${why !== undefined ? `: ${String(why).slice(0, 400)}` : ""}\n`); } };

const COST = "{2/W}{2/U}{2/B}{2/R}{2/G}";
const KING = { id: "engine-card-75", identity: { name: "Reaper King" }, types: ["Artifact", "Creature"], manaCost: COST, ownerId: "player-0", controllerId: "player-0", text: "" };
const landCard = (n, name, cols) => ({ id: `engine-card-${n}`, identity: { name }, types: ["Land"], ownerId: "player-0", controllerId: "player-0",
  text: cols.map((c) => `{T}: Add {${c}}.`).join("\n"), cols });
const LANDS = [landCard(149, "Underground Sea", ["U", "B"]), landCard(150, "Volcanic Island", ["U", "R"]), landCard(151, "Spara's Headquarters", ["W", "U", "G"]),
  landCard(152, "Tundra", ["W", "U"]), landCard(153, "Savannah", ["W", "G"]), landCard(154, "Plateau", ["R", "W"])];
const byName = Object.fromEntries(LANDS.map((l) => [l.identity.name, l]));
// a payment's actions for a land, one per colour, as publishManaPaymentPrompt sends them
const actsOf = (l) => l.cols.map((c, k) => ({ type: "activateManaAbility", id: `tap:${l.id}:${k}:${c}`, cardId: l.id, abilityIndex: k, description: l.identity.name,
  isManaAbility: true, isClassLevelUp: false, cost: "{T}", producedMana: [{ color: c, amount: 1 }] }));
const tapId = (name, c) => `tap:${byName[name].id}:${byName[name].cols.indexOf(c)}:${c}`;
const undoOf = (l) => ({ type: "undoMana", id: `untap:${l.id}`, cardId: l.id });
// Forge's pool check for this cost: each {2/X} by a mana of its colour, the {N} by any
function covers(cost, pool) {
  const left = { ...pool };
  let generic = 0;
  for (const [, x] of String(cost).matchAll(/\{([^}]+)\}/g)) {
    if (/^\d+$/.test(x)) generic += Number(x);
    else { const c = x.includes("/") ? x.split("/").pop() : x; if ((left[c] || 0) > 0) left[c]--; else return false; }
  }
  return Object.values(left).reduce((n, v) => n + v, 0) >= generic;
}

// the oracle: can these lands, each tapped for one of its colours (or not at all), with this pool, pay the cost?
function payable(pool, lands) {
  const walk = (i, p) => covers(COST, p) || (i < lands.length && (walk(i + 1, p) || lands[i].cols.some((c) => walk(i + 1, { ...p, [c]: (p[c] || 0) + 1 }))));
  return walk(0, { ...pool });
}

function setup(h, lands, extraActs = []) {
  const seat = new h.B.Seat("Yellow", "reaper_king_test");
  seat.slot = "player-0";
  const gv = { turn: 6, step: "main1", activePlayerId: "player-0", priorityPlayerId: "player-0", stack: [],
    zones: [{ zone: "battlefield", ownerId: "player-0", cards: lands.map(({ cols, ...c }) => c) }, { zone: "hand", ownerId: "player-0", cards: [KING] }],
    players: [{ id: "player-0", manaPool: {} }, { id: "player-1", manaPool: {} }] };
  seat.board = { state: { gameView: gv }, fingerprint: null };
  h.B._setGame({ seats: new Map([["Yellow", seat]]), bots: 1, total: 2, playerOrder: ["tts-Yellow-ab12", "self-hosted-node-77-bot"],
    slotNames: { "player-0": "Yellow", "player-1": "AI 1" }, slotColor: { "player-0": "Yellow", "player-1": "White" },
    started: true, closing: false, fromTable: true, sentStatic: {}, sentZones: {} });
  const calls = [];
  const respond = seat.respond.bind(seat);
  seat.respond = (promptId, type, out) => { calls.push({ promptId, type, out }); return respond(promptId, type, out); };
  // the engine: the untapped lands' actions, the tapped ones' undo, the pool
  const tapped = [];
  const pool = gv.players[0].manaPool;
  let pid = 600;
  const prompt = () => ({ promptId: ++pid, decidingPlayerId: "player-0", input: { type: "payManaCost", manaCost: COST, cardName: "Reaper King", cardId: KING.id,
    actions: [...lands.filter((l) => !tapped.includes(l)).flatMap(actsOf), ...extraActs, ...tapped.map(undoOf)], canConfirmFromPool: covers(COST, pool),
    presentation: { title: `Pay ${COST}` } } });
  const ask = async () => { h.B.onPrompt(seat, prompt()); await h.flush(); return seat.prompt?.ui; };
  const tap = (name, c) => { tapped.push(byName[name]); pool[c] = (pool[c] || 0) + 1; };
  const answer = async (choice) => { h.B.onTTS({ t: "answer", json: JSON.stringify({ color: "Yellow", promptId: pid, choice: [choice] }) }); await h.flush(); };
  return { seat, calls, pool, tapped, ask, tap, answer, pid: () => pid };
}
const ids = (ui) => (ui?.options || []).map((o) => o.id);
const opt = (ui, id) => (ui?.options || []).find((o) => o.id === id);

(async () => {
  // 1. Auto-pay: the bridge plans the five colours and taps them, one per question, then pays from the pool
  {
    const h = harness.load();
    const s = setup(h, LANDS);
    const ui = await s.ask();
    ok("auto: Auto-pay is offered", ids(ui)[0] === "__auto", ids(ui).join(","));
    await s.answer("__auto");
    const sent = [];
    for (let step = 0; step < 10; step++) {
      const out = s.calls[s.calls.length - 1]?.out;
      if (out?.type !== "act") break;
      const a = LANDS.flatMap(actsOf).find((x) => x.id === out.actionId);
      if (!a || sent.includes(a.cardId)) break;
      sent.push(a.cardId);
      s.tap(LANDS.find((l) => l.id === a.cardId).identity.name, a.producedMana[0].color);
      const n = s.calls.length;
      await s.ask();
      if (s.calls.length === n) break;
    }
    const last = s.calls[s.calls.length - 1]?.out;
    ok("auto: five lands tapped by the bridge", sent.length === 5, JSON.stringify(s.calls.map((c) => c.out)));
    ok("auto: one mana of each colour in the pool", JSON.stringify(s.pool) !== "{}" && ["W", "U", "B", "R", "G"].every((c) => s.pool[c] === 1), JSON.stringify(s.pool));
    ok("auto: then the pool pays it (not Forge's auto-pay)", last?.type === "pay" && last.auto === false, JSON.stringify(last));
    ok("auto: the Sea made {B}, and Spara's Headquarters (three colours) was kept", s.calls.some((x) => x.out?.actionId === tapId("Underground Sea", "B"))
      && !s.tapped.includes(byName["Spara's Headquarters"]), JSON.stringify(s.calls.map((c) => c.out?.actionId)));
    harness.restore();
  }
  // 2. by hand: the live board's first question
  {
    const h = harness.load();
    const s = setup(h, LANDS);
    const ui = await s.ask();
    ok("hand: the Sea's {U} isn't offered (the Sea is the only {B})", !opt(ui, tapId("Underground Sea", "U")), ids(ui).join(","));
    ok("hand: the Sea's {B} is offered, ranked as needed", opt(ui, tapId("Underground Sea", "B"))?.rank >= 2, JSON.stringify(opt(ui, tapId("Underground Sea", "B"))));
    // the Sea for {B}, then what is left
    s.tap("Underground Sea", "B");
    const ui2 = await s.ask();
    ok("hand: after the Sea's {B}, its undo is offered", !!opt(ui2, `untap:${byName["Underground Sea"].id}`), ids(ui2).join(","));
    ok("hand: the title says what is left", /^Pay \{2\/W\}\{2\/U\}\{2\/R\}\{2\/G\} more for Reaper King$/.test(ui2?.title || ""), ui2?.title);
    harness.restore();
  }
  // 2b. by hand, against the oracle: the offered taps are exactly those after which a way to pay is left, at every
  // step of a sequence (each step takes the first tap offered that the sequence names, else the first offered)
  for (const [board, seq] of [[LANDS, [["Volcanic Island", "U"], ["Spara's Headquarters", "W"], ["Tundra", "U"], ["Underground Sea", "B"]]],
    [LANDS.filter((l) => l.identity.name !== "Plateau"), [["Spara's Headquarters", "W"], ["Tundra", "U"], ["Underground Sea", "B"]]]]) {
    const h = harness.load();
    const s = setup(h, board);
    const label = board.length === 6 ? "live board" : "no Plateau";
    for (let step = 0; step <= seq.length; step++) {
      const ui = await s.ask();
      const free = board.filter((l) => !s.tapped.includes(l));
      const want = free.flatMap((l) => l.cols.filter((c) => payable({ ...s.pool, [c]: (s.pool[c] || 0) + 1 }, free.filter((x) => x !== l))).map((c) => tapId(l.identity.name, c))).sort();
      const got = ids(ui).filter((x) => x.startsWith("tap:")).sort();
      ok(`oracle (${label}, after ${step} taps): the offered taps are the ones that keep it payable`, JSON.stringify(got) === JSON.stringify(want), `got ${got} want ${want}`);
      ok(`oracle (${label}, after ${step} taps): every one offered is ranked above 0`, (ui?.options || []).filter((o) => String(o.id).startsWith("tap:")).every((o) => o.rank > 0), JSON.stringify(ui?.options));
      if (step === seq.length) break;
      const [n, c] = seq[step];
      const pickId = got.includes(tapId(n, c)) ? tapId(n, c) : got[0];
      const l = board.find((x) => x.id === pickId.split(":")[1]);
      s.tap(l.identity.name, pickId.split(":")[3]);
    }
    harness.restore();
  }
  // (and the oracle itself: the live board's Sea for {U} leaves it unpayable, its {B} doesn't)
  ok("oracle: the Sea's {U} leaves the live board unpayable", !payable({ U: 1 }, LANDS.slice(1)) && payable({ B: 1 }, LANDS.slice(1)));
  // 3. a source the plan can't read (one making two mana): the breaking taps are still offered, last and ranked 0
  {
    const h = harness.load();
    const ring = { id: "engine-card-160", identity: { name: "Sol Ring" }, types: ["Artifact"], ownerId: "player-0", controllerId: "player-0", text: "{T}: Add {C}{C}.", cols: [] };
    const ringAct = { type: "activateManaAbility", id: `tap:${ring.id}:0:C`, cardId: ring.id, abilityIndex: 0, description: "Sol Ring", isManaAbility: true, cost: "{T}", producedMana: [{ color: "C", amount: 2 }] };
    const s = setup(h, [...LANDS, ring], [ringAct]);
    const ui = await s.ask();
    const sea = opt(ui, tapId("Underground Sea", "U"));
    const taps = ids(ui).filter((x) => x.startsWith("tap:"));
    ok("unread source: the Sea's {U} is offered, ranked 0", sea?.rank === 0, JSON.stringify(sea));
    ok("unread source: and after every tap that keeps the plan", taps.indexOf(sea?.id) > taps.indexOf(tapId("Underground Sea", "B")) && taps.indexOf(sea?.id) > taps.indexOf(tapId("Tundra", "U")), taps.join(","));
    harness.restore();
  }
  // 4. no plan at all (no Sea: nothing makes {B}): the taps as before, Auto-pay is Forge's
  {
    const h = harness.load();
    const s = setup(h, LANDS.filter((l) => l.identity.name !== "Underground Sea"));
    const ui = await s.ask();
    ok("no plan: every land's every tap is offered", ["Volcanic Island", "Spara's Headquarters", "Tundra", "Savannah", "Plateau"].every((n) => byName[n].cols.every((c) => opt(ui, tapId(n, c)))), ids(ui).join(","));
    await s.answer("__auto");
    const out = s.calls[s.calls.length - 1]?.out;
    ok("no plan: Auto-pay goes to Forge's", out?.type === "pay" && out.auto === true, JSON.stringify(out));
    harness.restore();
  }
  // 5. a big board stays quick: 30 dual lands, the cost asked ten times
  {
    const h = harness.load();
    const pairs = ["WU", "UB", "BR", "RG", "GW", "WB", "UR", "BG", "RW", "GU"];
    const many = Array.from({ length: 30 }, (_, i) => landCard(300 + i, `Dual ${i}`, pairs[i % 10].split("")));
    const s = setup(h, many);
    const t0 = Date.now();
    for (let i = 0; i < 10; i++) await s.ask();
    const ms = Date.now() - t0;
    ok("big board: ten questions with 30 duals in under 2 s", ms < 2000, `${ms} ms`);
    harness.restore();
  }
  process.stdout.write(`${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { process.stdout.write(`FAIL crashed: ${e.stack}\n`); process.exit(1); });
