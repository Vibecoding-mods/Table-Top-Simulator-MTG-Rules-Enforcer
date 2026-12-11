// Deck construction per format, end to end through the bridge's READY (docs/format-banlist-spec.md §5.1, §5.4, §12):
//   - the shape of every named format: Commander, Duel Commander, Pauper Commander and PreDH exactly 100 with the
//     commander(s) and singleton (basic lands and the cards that say otherwise excepted: Relentless Rats, Shadowborn
//     Apostle, Persistent Petitioners, Dragon's Approach, Seven Dwarves 7, Nazgûl 9); every 60-card format 60+, 15
//     sideboard at most, 4 copies across both, a restricted card 1 copy (Vintage, Old School, Timeless);
//   - the commander checks (formatRules.commanderChecks): colour identity, commander eligibility, pairs, Pauper
//     Commander's uncommon commander; problems in the named Commander formats, warnings in Casual Commander;
//   - the card data's sources and fallbacks (card text, else the cache's identity, else said not checked).
// The card text is hand-made in card-text.json's shape (no Scryfall data in the repo: format-banlist-spec §4.1); the
// ban list data a stub of bridge/legality.js's interface; Pauper Commander's rarities the committed
// bridge/forge-uncommons.json (Forge's own edition files).
//   node tests/test_bridge_commander_rules.js
const path = require("path");
const harness = require("./bridge-harness");
// (FORMAT_RULES_PATH: a copy of format-rules.js, for the break-it runs)
const R = require(process.env.FORMAT_RULES_PATH ? path.resolve(process.env.FORMAT_RULES_PATH) : "../bridge/format-rules");
const { normName } = require("../bridge/legality");

let failed = 0, passed = 0;
const ok = (name, cond, why) => { if (cond) passed++; else { failed++; process.stdout.write(`FAIL ${name}${why ? `: ${String(why).slice(0, 900)}` : ""}\n`); } };
const same = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

const say = (h, t, m) => h.B.onTTS({ t, json: JSON.stringify(m) });
const run = async (fn) => { const h = harness.load(); try { return await fn(h); } finally { harness.restore(); } };
const repeat = (n, name) => Array.from({ length: n }, () => name);
const entry = (lib, commander = [], sideboard = []) => ({ deckName: "Test deck", commander: commander.map((n) => ({ n, f: null })),
  library: lib.map((n) => ({ n, f: null })), sideboard: sideboard.map((n) => ({ n, f: null })) });
async function check(h, e, extra = {}) {
  const mark = h.effects.length;
  say(h, "decks", { seats: { Blue: e }, request: 7, ...extra });
  await h.flush();
  const rep = h.effects.slice(mark).filter((x) => x.tts?.t === "deckReport").pop()?.tts;
  return { said: h.effects.slice(mark).filter((x) => x.tts?.t === "chat").map((x) => x.tts.text).join("\n"), ready: !!rep?.ready?.includes("Blue") };
}
// the ban list data: every card legal in every format, but for `table` (format -> name -> letter); identity(name) from `ids`
function stub(table = {}, ids = null) {
  return { source: "Scryfall", date: "2026-12-10", hash: "h1", has: () => true,
    status: (f, n) => table[f]?.[n] ?? "l", list: () => ({ banned: [], restricted: [] }), identity: (n) => (ids && n in ids ? ids[n] : null) };
}
// Hand-made card text, card-text.json's shape: name -> [type line, oracle text (one ability a line), colour identity]
const CARDS = {
  "Killian, Ink Duelist": ["Legendary Creature — Human Warlock", "Lifelink\nMenace", "WB"],
  "Kraum, Ludevic's Opus": ["Legendary Creature — Zombie Horror", "Flying, haste\nPartner (You can have two commanders if both have partner.)", "UR"],
  "Tymna the Weaver": ["Legendary Creature — Human Cleric", "Lifelink\nPartner (You can have two commanders if both have partner.)", "WB"],
  "Thrasios, Triton Hero": ["Legendary Creature — Merfolk Wizard", "Partner (You can have two commanders if both have partner.)", "GU"],
  "Pir, Imaginative Rascal": ["Legendary Creature — Human", "Partner with Toothy, Imaginary Friend (When this creature enters, ...)", "G"],
  "Toothy, Imaginary Friend": ["Legendary Creature — Illusion", "Partner with Pir, Imaginative Rascal (When this creature enters, ...)", "U"],
  "Wilson, Refined Grizzly": ["Legendary Creature — Bear Warrior", "Reach, trample\nChoose a Background (You can have a Background as a second commander.)", "G"],
  "Raised by Giants": ["Legendary Enchantment — Background", "Commander creatures you own have base power and toughness 10/10.", "G"],
  "The Tenth Doctor": ["Legendary Creature — Time Lord Doctor", "Allons-y! — Whenever you attack, ...", "UR"],
  "Rose Tyler": ["Legendary Creature — Human", "Doctor's companion (You can have two commanders if the other is the Doctor.)", "W"],
  "Will the Wise": ["Legendary Creature — Human Wizard", "Partner—Friends forever (You can have two commanders if both have this ability.)", "U"],
  "Lucas, the Sharpshooter": ["Legendary Creature — Human", "Partner—Friends forever (You can have two commanders if both have this ability.)", "R"],
  "Urza, Lord High Artificer": ["Legendary Creature — Human Artificer", "When Urza enters, create a Construct token.", "U"],
  "Brallin, Skyshark Rider": ["Legendary Creature — Human Shaman", "Partner with Shabraz, the Skyshark (When this creature enters, ...)", "R"],
  "Shorikai, Genesis Engine": ["Legendary Artifact — Vehicle", "Crew 8", "WU"],
  "Hearthhull, the Worldseed": ["Legendary Artifact — Spacecraft", "Station (It's an artifact creature at 8+.)\n8+ | Flying", "BRG"],
  "Grist, the Hunger Tide": ["Legendary Planeswalker — Grist", "As long as Grist isn't on the battlefield, it's a 1/1 Insect creature in addition to its other types.", "BG"],
  "Sol Ring": ["Artifact", "{T}: Add {C}{C}.", ""],
  "Llanowar Elves": ["Creature — Elf Druid", "{T}: Add {G}.", "G"],
  "Tatyova, Benthic Druid": ["Legendary Creature — Merfolk Druid", "Landfall — ...", "GU"],
  "Street Wraith": ["Creature — Wraith", "Swampwalk\nCycling—Pay 2 life.", "B"],
  "Kykar, Wind's Fury": ["Legendary Creature — Bird Wizard", "Flying", "URW"],
  Counterspell: ["Instant", "Counter target spell.", "U"],
  "Swords to Plowshares": ["Instant", "Exile target creature.", "W"],
  "Lightning Bolt": ["Instant", "Lightning Bolt deals 3 damage to any target.", "R"],
  "Relentless Rats": ["Creature — Rat", "A deck can have any number of cards named Relentless Rats.", "B"],
  "Shadowborn Apostle": ["Creature — Human Cleric", "A deck can have any number of cards named Shadowborn Apostle.", "B"],
  "Persistent Petitioners": ["Creature — Human Advisor", "A deck can have any number of cards named Persistent Petitioners.", "U"],
  "Dragon's Approach": ["Instant", "A deck can have any number of cards named Dragon's Approach.", "R"],
  "Seven Dwarves": ["Creature — Dwarf", "A deck can have up to seven cards named Seven Dwarves.", "R"],
  "Nazgûl": ["Creature — Wraith Knight", "A deck can have up to nine cards named Nazgûl.", "B"],
  Plains: ["Basic Land — Plains", "({T}: Add {W}.)", "W"], Island: ["Basic Land — Island", "({T}: Add {U}.)", "U"],
  Swamp: ["Basic Land — Swamp", "({T}: Add {B}.)", "B"], Mountain: ["Basic Land — Mountain", "({T}: Add {R}.)", "R"],
  Forest: ["Basic Land — Forest", "({T}: Add {G}.)", "G"], Wastes: ["Basic Land", "{T}: Add {C}.", ""],
  "Snow-Covered Swamp": ["Basic Snow Land — Swamp", "({T}: Add {B}.)", "B"],
};
const TEXT = { cards: Object.fromEntries(Object.entries(CARDS).map(([n, [t, o, ci]]) => [normName(n), { n, t, o, k: [], ci }])) };
const facts = (n) => { const c = CARDS[n]; return c ? { type: c[0], text: c[1], ci: c[2] } : null; };
const NAMED_CMD = ["commander", "duel", "paupercommander", "predh"];
const SIXTY = R.FORMATS.filter((f) => f.shape === "sixty" && f.list).map((f) => f.key);

(async () => {
  // ── formatRules.commanderChecks: the rules themselves ──
  const cc = (cmd, cards = [], fmt = "commander", o = {}) => R.commanderChecks(fmt, cards, cmd, { facts, ...o }).lines;
  same("identity: the owner's example, Killian with Counterspell and an Island", cc(["Killian, Ink Duelist"], ["Counterspell", "Island", "Plains", "Swamp", "Sol Ring", "Wastes", "Swords to Plowshares"]),
    ["Not in Killian's colours (white/black): Counterspell, Island"]);
  same("identity: a colourless commander allows Wastes and Sol Ring, not an Island", cc(["Sol Ring"], ["Wastes", "Island"], "commander").slice(-1), ["Not in Sol Ring's colours (colourless): Island"]);
  same("identity: a pair's colours are combined", cc(["Kraum, Ludevic's Opus", "Tymna the Weaver"], ["Counterspell", "Swords to Plowshares", "Lightning Bolt", "Llanowar Elves"]),
    ["Not in Kraum and Tymna the Weaver's colours (white/blue/black/red): Llanowar Elves"]);
  same("identity: a snow basic by its colour", cc(["Kraum, Ludevic's Opus"], ["Snow-Covered Swamp"]), ["Not in Kraum's colours (blue/red): Snow-Covered Swamp"]);
  same("eligible: a legendary creature, a Vehicle, a creature Spacecraft, Grist", [cc(["Killian, Ink Duelist"]), cc(["Shorikai, Genesis Engine"]), cc(["Hearthhull, the Worldseed"]), cc(["Grist, the Hunger Tide"])], [[], [], [], []]);
  same("eligible: not legendary", cc(["Llanowar Elves"]), ["can't be your commander: Llanowar Elves (not legendary)"]);
  same("eligible: not a creature", cc(["Sol Ring"]), ["can't be your commander: Sol Ring (not legendary)"]);
  same("eligible: a Background alone", cc(["Raised by Giants"]), ["can't be your commander: Raised by Giants (a Background, only beside a commander with Choose a Background)"]);
  for (const [a, b] of [["Kraum, Ludevic's Opus", "Tymna the Weaver"], ["Pir, Imaginative Rascal", "Toothy, Imaginary Friend"], ["Wilson, Refined Grizzly", "Raised by Giants"],
    ["The Tenth Doctor", "Rose Tyler"], ["Will the Wise", "Lucas, the Sharpshooter"]]) {
    same(`pair: ${a} and ${b}`, cc([a, b]), []);
    same(`pair: ${b} and ${a} (either order)`, cc([b, a]), []);
  }
  const notTogether = (a, b) => [`${a} and ${b} can't be your commanders together: two commanders need Partner on both, Partner with each other, the same Partner— kind, Choose a Background with a Background, or Doctor's companion with a Time Lord Doctor`];
  same("pair: one without Partner", cc(["Kraum, Ludevic's Opus", "Urza, Lord High Artificer"]), notTogether("Kraum, Ludevic's Opus", "Urza, Lord High Artificer"));
  same("pair: Partner with someone else", cc(["Pir, Imaginative Rascal", "Kraum, Ludevic's Opus"]), notTogether("Pir, Imaginative Rascal", "Kraum, Ludevic's Opus"));
  same("pair: Friends forever with plain Partner", cc(["Will the Wise", "Kraum, Ludevic's Opus"]), notTogether("Will the Wise", "Kraum, Ludevic's Opus"));
  same("pair: Doctor's companion without a Doctor", cc(["Rose Tyler", "Urza, Lord High Artificer"]), notTogether("Rose Tyler", "Urza, Lord High Artificer"));
  same("pair: two Partner with, not each other", cc(["Pir, Imaginative Rascal", "Brallin, Skyshark Rider"]), notTogether("Pir, Imaginative Rascal", "Brallin, Skyshark Rider"));
  same("pair: Choose a Background with a commander that isn't a Background", cc(["Wilson, Refined Grizzly", "Kraum, Ludevic's Opus"]), notTogether("Wilson, Refined Grizzly", "Kraum, Ludevic's Opus"));
  ok("pair: three commanders", (cc(["Kraum, Ludevic's Opus", "Tymna the Weaver", "Thrasios, Triton Hero"])[0] || "").startsWith("more than two commanders: Kraum, Ludevic's Opus, Tymna the Weaver, Thrasios, Triton Hero"));
  same("pair: three commanders are counted with no card data at all", R.commanderChecks("commander", [], ["A", "B", "C"], { facts: () => undefined }).lines.length, 1);
  const pdh = (n, u) => cc([n], [], "paupercommander", { uncommon: () => u });
  same("pauper commander: an uncommon creature, legendary or not", [pdh("Tatyova, Benthic Druid", true), pdh("Street Wraith", true)], [[], []]);
  same("pauper commander: never printed at uncommon", pdh("Kykar, Wind's Fury", false), ["can't be your commander: Kykar, Wind's Fury (never printed at uncommon); a Pauper Commander commander is a creature, Vehicle or Spacecraft printed at uncommon"]);
  same("pauper commander: not a creature", pdh("Sol Ring", true), ["can't be your commander: Sol Ring (not a creature); a Pauper Commander commander is a creature, Vehicle or Spacecraft printed at uncommon"]);
  same("pauper commander: rarity unknown is unchecked, not a problem", R.commanderChecks("paupercommander", [], ["Tatyova, Benthic Druid"], { facts, uncommon: () => null }), { lines: [], unchecked: ["Tatyova, Benthic Druid"], noData: false });
  same("data: a card the text lacks is unchecked", R.commanderChecks("commander", ["Mox Fake"], ["Killian, Ink Duelist"], { facts }), { lines: [], unchecked: ["Mox Fake"], noData: false });
  same("data: no card text at all", R.commanderChecks("commander", ["Island"], ["Killian, Ink Duelist"], { facts: () => undefined }), { lines: [], unchecked: [], noData: true });
  same("data: identity only (the cache's): identity checked, the commander unchecked",
    R.commanderChecks("commander", ["Counterspell"], ["Killian, Ink Duelist"], { facts: (n) => ({ type: null, text: null, ci: CARDS[n][2] }) }),
    { lines: ["Not in Killian's colours (white/black): Counterspell"], unchecked: ["Killian, Ink Duelist"], noData: false });

  // ── through the bridge: the named Commander formats block, Casual Commander warns ──
  const killian = (extra = [], total = 99, fill = "Plains") => [...extra, ...repeat(total - extra.length, fill)];
  await run(async (h) => {
    h.B._setLegality(stub());
    h.B._customBans._setText(TEXT);
    for (const f of NAMED_CMD) {
      const cmd = f === "paupercommander" ? "Street Wraith" : "Killian, Ink Duelist";
      const name = R.formatWords(f), fill = f === "paupercommander" ? "Swamp" : "Plains";
      let r = await check(h, entry(killian(["Swamp", "Sol Ring"], 99, fill), [cmd]), { format: f, mode: "commander" });
      ok(`${f}: a legal 100-card deck is ready`, r.ready && new RegExp(`ready for ${name}\\. 99 cards`).test(r.said) && !/Check:/.test(r.said), r.said);
      r = await check(h, entry(killian(["Counterspell", "Island"], 99, fill), [cmd]), { format: f, mode: "commander" });
      ok(`${f}: cards outside the colour identity stop the deck`, !r.ready && new RegExp(`not ready for ${name}\\.\\n- Not in ${cmd.split(",")[0]}'s colours \\((white/black|black)\\): Counterspell, Island`).test(r.said), r.said);
      r = await check(h, entry(killian(), [f === "paupercommander" ? "Kykar, Wind's Fury" : "Llanowar Elves"]), { format: f, mode: "commander" });
      ok(`${f}: a commander that can't be one stops the deck`, !r.ready && /- can't be your commander: (Llanowar Elves \(not legendary\)|Kykar, Wind's Fury \(never printed at uncommon\))/.test(r.said), r.said);
      // (99 cards, 101 cards, two of a card: the shape, §12.3)
      r = await check(h, entry(killian([], 98, fill), [cmd]), { format: f, mode: "commander" });
      ok(`${f}: 99 cards stop the deck`, !r.ready && new RegExp(`- 99 cards: ${name} decks are exactly 100 cards`).test(r.said), r.said);
      r = await check(h, entry(killian([], 100, fill), [cmd]), { format: f, mode: "commander" });
      ok(`${f}: 101 cards stop the deck`, !r.ready && new RegExp(`- 101 cards: ${name} decks are exactly 100 cards`).test(r.said), r.said);
      r = await check(h, entry(killian(["Sol Ring", "Sol Ring"], 99, fill), [cmd]), { format: f, mode: "commander" });
      ok(`${f}: two of a non-basic stop the deck`, !r.ready && /- more than one copy of: 2× Sol Ring/.test(r.said), r.said);
      r = await check(h, entry(killian(["Sol Ring"], 97, fill).concat([cmd, cmd]), [cmd]), { format: f, mode: "commander" });
      ok(`${f}: the commander twice in the library (one is the commander itself) is two of it`, !r.ready && new RegExp(`- more than one copy of: 2× ${cmd.replace(/[,]/g, ".")}`).test(r.said), r.said);
      // (the cards that say otherwise, forge-formats.json's copyLimits; basics and snow basics any number)
      const many = [...repeat(20, "Relentless Rats"), ...repeat(15, "Shadowborn Apostle"), ...repeat(9, "Nazgul"), ...repeat(20, "Snow-Covered Swamp"), ...repeat(20, "Swamp")];
      r = await check(h, entry(many.concat(repeat(15, "Plains")), ["Killian, Ink Duelist"]), { format: f === "paupercommander" ? "commander" : f, mode: "commander" });
      ok(`${f === "paupercommander" ? "commander" : f}: Relentless Rats, Shadowborn Apostle, Nazgul 9 and basics any number`, r.ready, r.said);
      r = await check(h, entry([...repeat(8, "Seven Dwarves"), ...repeat(10, "Nazgul")].concat(repeat(81, "Plains")), [cmd]), { format: f, mode: "commander" });
      ok(`${f}: an 8th Seven Dwarves and a 10th Nazgûl are too many`, !r.ready && /more than one copy of: 8× Seven Dwarves, 10× Nazgûl/.test(r.said), r.said);
      r = await check(h, entry([...repeat(30, "Persistent Petitioners"), ...repeat(30, "Dragon's Approach"), ...repeat(7, "Seven Dwarves"), ...repeat(32, "Wastes")], ["Kraum, Ludevic's Opus"]), { format: f === "paupercommander" ? "commander" : f, mode: "commander" });
      ok(`${f === "paupercommander" ? "commander" : f}: Persistent Petitioners, Dragon's Approach and Wastes any number, Seven Dwarves 7`, r.ready, r.said);
    }
    // two commanders
    let r = await check(h, entry(killian(["Counterspell", "Lightning Bolt"], 98), ["Kraum, Ludevic's Opus", "Tymna the Weaver"]), { format: "commander", mode: "commander" });
    ok("commander: a Partner pair with the 98 in their colours is ready", r.ready && /98 cards \+ commander Kraum, Ludevic's Opus & Tymna the Weaver/.test(r.said), r.said);
    r = await check(h, entry(killian([], 98), ["Kraum, Ludevic's Opus", "Urza, Lord High Artificer"]), { format: "duel", mode: "commander" });
    ok("duel: a pair that can't be together stops the deck", !r.ready && /- Kraum, Ludevic's Opus and Urza, Lord High Artificer can't be your commanders together/.test(r.said), r.said);
    r = await check(h, entry(killian([], 97), ["Kraum, Ludevic's Opus", "Tymna the Weaver", "Thrasios, Triton Hero"]), { format: "predh", mode: "commander" });
    ok("predh: three commanders stop the deck", !r.ready && /- more than two commanders: /.test(r.said), r.said);
    // Casual Commander (the default): the same decks stop too (the owner, 2026-12-10)
    r = await check(h, entry(killian(["Counterspell", "Island"]), ["Killian, Ink Duelist"]));
    ok("casual commander: outside the colour identity stops the deck", !r.ready && /: not ready\.\n- Not in Killian's colours \(white\/black\): Counterspell, Island/.test(r.said), r.said);
    r = await check(h, entry(killian(), ["Llanowar Elves"]), { format: "casualcommander" });
    ok("casual commander: a commander that can't be one stops the deck", !r.ready && /\n- can't be your commander: Llanowar Elves \(not legendary\)/.test(r.said), r.said);
    r = await check(h, entry(killian([], 98), ["Kraum, Ludevic's Opus", "Urza, Lord High Artificer"]));
    ok("casual commander: a pair that can't be together stops the deck", !r.ready && /\n- [^\n]*Kraum, Ludevic's Opus and Urza, Lord High Artificer can't be your commanders together/.test(r.said), r.said);
    r = await check(h, entry(killian(["Swamp"]), ["Killian, Ink Duelist"]));
    ok("casual commander: a legal deck says no check", r.ready && !/Check:/.test(r.said), r.said);
    r = await check(h, entry(killian([], 98), ["Killian, Ink Duelist"]));
    ok("casual commander: 99 cards stop the deck", !r.ready && /\n- 99 cards: Commander decks are exactly 100 cards, the commander included/.test(r.said), r.said);
    r = await check(h, entry(killian([], 100), ["Killian, Ink Duelist"]));
    ok("casual commander: 101 cards stop the deck", !r.ready && /\n- 101 cards: /.test(r.said), r.said);
    r = await check(h, entry(killian(["Sol Ring", "Sol Ring"]), ["Killian, Ink Duelist"]));
    ok("casual commander: two of a non-basic stop the deck", !r.ready && /\n- more than one copy of: 2× Sol Ring \(Commander decks are singleton; basic lands excepted\)/.test(r.said), r.said);
    r = await check(h, entry(killian(repeat(10, "Relentless Rats")), ["Killian, Ink Duelist"]));
    ok("casual commander: a card that allows any number (Relentless Rats) is ready", r.ready && !/more than one copy/.test(r.said), r.said);
    r = await check(h, entry(killian(repeat(9, "Nazgûl")), ["Killian, Ink Duelist"]));
    ok("casual commander: nine Nazgûl (its own limit) is ready", r.ready && !/more than one copy/.test(r.said), r.said);
    r = await check(h, entry(killian(repeat(10, "Nazgûl")), ["Killian, Ink Duelist"]));
    ok("casual commander: a tenth Nazgûl stops the deck", !r.ready && /more than one copy of: 10× Nazgûl/.test(r.said), r.said);
  });

  // ── the card data's fallbacks ──
  await run(async (h) => {
    h.B._setLegality(stub({}, { "Killian, Ink Duelist": "WB", Counterspell: "U", Plains: "W" }));
    let r = await check(h, entry(killian(["Counterspell"]), ["Killian, Ink Duelist"]), { format: "commander", mode: "commander" });
    ok("no card text: the cache's identity still stops an off-colour card", !r.ready && /- Not in Killian's colours \(white\/black\): Counterspell/.test(r.said)
      && /Also: not in the card text, so their colour identity or commander rules weren't checked: Killian, Ink Duelist/.test(r.said), r.said);
    h.B._setLegality(stub());
    r = await check(h, entry(killian(["Counterspell"]), ["Killian, Ink Duelist"]), { format: "commander", mode: "commander" });
    ok("no card data at all: ready, said not checked", r.ready && /Check: colour identity and commanders not checked: the bridge has no card text yet \(mtg banlist refresh downloads it\)/.test(r.said), r.said);
    r = await check(h, entry(killian(["Counterspell"]), ["Killian, Ink Duelist"]));
    ok("no card data at all: Casual Commander says nothing of it", r.ready && !/Check:/.test(r.said), r.said);
  });

  // ── the 60-card formats' shape, every named one (60+, 15 sideboard, 4 copies, restricted 1) ──
  await run(async (h) => {
    const restrictedIn = R.FORMATS.filter((f) => f.restricted === "copy").map((f) => f.key);
    h.B._setLegality(stub(Object.fromEntries(restrictedIn.map((k) => [k, { Brainstorm: "r" }]))));
    const main = (extra = [], total = 60) => [...extra, ...repeat(total - extra.length, "Mountain")];
    for (const f of SIXTY) {
      const name = R.formatWords(f), m = { format: f, mode: "standard" };
      let r = await check(h, entry(main(repeat(4, "Lightning Bolt")), [], repeat(15, "Mountain")), m);
      ok(`${f}: 60 cards, 4 copies, 15 in the sideboard is ready`, r.ready && new RegExp(`ready for ${name}\\. 60 cards`).test(r.said), r.said);
      r = await check(h, entry(main([], 59)), m);
      ok(`${f}: 59 cards stop the deck`, !r.ready && new RegExp(`- 59 cards in your deck: ${name} decks have at least 60`).test(r.said), r.said);
      r = await check(h, entry(main(), [], repeat(16, "Mountain")), m);
      ok(`${f}: 16 in the sideboard stop the deck`, !r.ready && /- 16 cards in the sideboard: at most 15/.test(r.said), r.said);
      r = await check(h, entry(main(repeat(4, "Lightning Bolt")), [], ["Lightning Bolt"]), m);
      ok(`${f}: a 5th copy in the sideboard stops the deck`, !r.ready && /- more than 4 copies of: 5× Lightning Bolt/.test(r.said), r.said);
      r = await check(h, entry(main(repeat(20, "Relentless Rats"))), m);
      ok(`${f}: a card that says any number`, r.ready, r.said);
      r = await check(h, entry(main(), ["Killian, Ink Duelist"]), m);
      ok(`${f}: no commander`, !r.ready && new RegExp(`- ${name} has no commander`).test(r.said), r.said);
      r = await check(h, entry(main(["Brainstorm", "Brainstorm"])), m);
      if (restrictedIn.includes(f)) ok(`${f}: two of a restricted card stop the deck`, !r.ready && new RegExp(`- restricted in ${name} \\(1 copy each\\): 2× Brainstorm`).test(r.said), r.said);
      else ok(`${f}: no restricted list, two Brainstorms are fine`, r.ready, r.said);
      if (restrictedIn.includes(f)) {
        r = await check(h, entry(main(repeat(4, "Brainstorm"))), { ...m, restricted: false });
        ok(`${f}: Restricted off, 4 is the normal limit`, r.ready, r.said);
      }
    }
  });

  // ── legality.js: the cache's identity, by name (the fallback without card text) ──
  {
    const fs = require("fs"), os = require("os");
    const L = require(process.env.LEGALITY_PATH ? path.resolve(process.env.LEGALITY_PATH) : "../bridge/legality");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mtg-cmd-rules-"));
    const cache = { source: "scryfall", updatedAt: "2026-12-10T10:00:00Z", keys: ["commander"], formats: { commander: { banned: [], restricted: [] } },
      cards: { "killian, ink duelist": "l", "fire // ice": "l" }, identity: { "killian, ink duelist": "WB", "fire // ice": "UR" } };
    fs.writeFileSync(path.join(dir, "cache.json"), JSON.stringify(cache));
    L.configure({ cacheFile: path.join(dir, "cache.json"), forgeFile: path.join(dir, "none.json") });
    const l = L.loadLegality();
    same("legality: identity by name, however written", [l.identity("Killian, Ink Duelist"), l.identity("KILLIAN, INK DUELIST"), l.identity("Fire/Ice"), l.identity("Mox Fake")], ["WB", "WB", "UR", null]);
    fs.writeFileSync(path.join(dir, "forge.json"), JSON.stringify({ ...cache, source: "forge", identity: undefined }));
    L.configure({ cacheFile: path.join(dir, "none.json"), forgeFile: path.join(dir, "forge.json") });
    same("legality: Forge's list has no identity", L.loadLegality().identity("Killian, Ink Duelist"), null);
    fs.rmSync(dir, { recursive: true, force: true });
  }

  process.stdout.write(failed ? `FAILED: ${failed} failed, ${passed} passed\n` : `ok: ${passed} passed\n`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { process.stdout.write(`CRASH ${e.stack}\n`); process.exit(1); });
