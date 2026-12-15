// Golden-master runner for the Commander bracket (bridge/bracket-data.js -> bridge/bracket-engine.js ->
// bridge/bracket-local.js): hand-made Scryfall-shaped cards (real names, oracle text written for the case), oracle tags
// and Spellbook variants go through buildIndex, then a grid of decks through estimate and deckBracket. Every reason is
// recorded with its words. No downloaded data: the same run gives the same bytes on any PC.
// Shared by tools/capture_bracket_engine_golden.js and tests/test_bracket_engine_golden.js.
const path = require("path");

const BRIDGE = path.join(__dirname, "..", "..", "bridge");

const sc = (name, extra = {}) => ({ object: "card", name, oracle_id: "o-" + name, cmc: 2, type_line: "Artifact", games: ["paper"], layout: "normal", released_at: "2000-01-01",
  set_type: "core", border_color: "black", legalities: { commander: "legal" }, game_changer: false, oracle_text: "", ...extra });
const gc = (name, extra = {}) => sc(name, { game_changer: true, ...extra });
const spell = (name, text, extra = {}) => sc(name, { type_line: "Sorcery", oracle_text: text, ...extra });
const VOTE_TIME = "Will of the council — Starting with you, each player votes for time or money. For each time vote, take an extra turn after this one. For each money vote, choose a permanent owned by the voter and gain control of it. Exile Expropriate.";
const CARDS = [
  sc("Island", { type_line: "Basic Land — Island" }), sc("Plains", { type_line: "Basic Land — Plains" }), sc("Sol Ring"), sc("Arcane Signet"),
  sc("Counterspell", { type_line: "Instant" }),
  gc("Rhystic Study", { type_line: "Enchantment" }), gc("Smothering Tithe", { type_line: "Enchantment" }), gc("Cyclonic Rift", { type_line: "Instant" }),
  gc("The One Ring"), gc("Demonic Tutor", { type_line: "Sorcery" }), gc("Mystical Tutor", { type_line: "Instant" }), gc("Enlightened Tutor", { type_line: "Instant" }),
  gc("Gamble", { type_line: "Sorcery" }), gc("Mana Drain", { type_line: "Instant" }), gc("Entomb", { type_line: "Instant" }),
  gc("Mox Opal", { cmc: 0 }), gc("Mox Amber", { cmc: 0 }), gc("Chrome Mox", { cmc: 0 }), gc("Mana Vault", { cmc: 1 }), gc("Ancient Tomb", { type_line: "Land", cmc: 0 }),
  gc("Griselbrand", { type_line: "Legendary Creature — Demon", cmc: 8 }),
  sc("Armageddon", { type_line: "Sorcery", cmc: 4 }),
  spell("Time Warp", "Target player takes an extra turn after this one.", { cmc: 5 }),
  spell("Temporal Manipulation", "Take an extra turn after this one.", { type_line: "Instant", cmc: 5 }),
  spell("Expropriate", VOTE_TIME, { cmc: 9 }),
  spell("Plea for Power", "Will of the council — Starting with you, each player votes for time or knowledge. If time gets more votes, take an extra turn after this one. If knowledge gets more votes or the vote is tied, draw three cards.", { cmc: 5 }),
  spell("Perch Protection", "Gift an extra turn (You may promise an opponent a gift as you cast this spell. If you do, they take an extra turn after this one.)\nCreate four 1/1 white Bird creature tokens with flying.", { type_line: "Instant", cmc: 6 }),
  sc("Timesifter", { cmc: 5, oracle_text: "At the beginning of each upkeep, each player exiles the top card of their library. The player who exiled the card with the highest mana value takes an extra turn after this one." }),
  sc("Ral Zarek", { type_line: "Legendary Planeswalker — Ral", cmc: 4, oracle_text: "−7: Flip five coins. Take an extra turn after this one for each coin that comes up heads." }),
  sc("Sage of Hours", { type_line: "Creature — Human Wizard", oracle_text: "Remove all +1/+1 counters from this creature: For each five counters removed this way, take an extra turn after this one." }),
  sc("Magosi, the Waterveil", { type_line: "Land", oracle_text: "{T}, Remove an eon counter from this land and return it to its owner's hand: Take an extra turn after this one." }),
  sc("Biorhythm", { type_line: "Sorcery", cmc: 8, game_changer: true }), sc("Sylvan Primordial", { type_line: "Creature — Avatar", cmc: 7, legalities: { commander: "banned" } }),
  sc("Arcane Bombardment", { type_line: "Enchantment", cmc: 6 }), sc("Narset, Enlightened Exile", { type_line: "Legendary Creature — Human Monk", cmc: 4 }),
  spell("Reiterate", "Buyback {3}\nCopy target instant or sorcery spell.", { type_line: "Instant" }),
  sc("Jin-Gitaxias, Progress Tyrant", { type_line: "Legendary Creature — Phyrexian Praetor", cmc: 7 }), sc("Snapcaster Mage", { type_line: "Creature — Human Wizard" }),
  spell("Mizzix's Mastery", "Exile each instant and sorcery card in your graveyard."), sc("Stormchaser's Talent", { type_line: "Enchantment — Class", cmc: 1 }),
  sc("Mana Crypt", { cmc: 0, legalities: { commander: "banned" } }),
  sc("Kykar, Wind's Fury", { type_line: "Legendary Creature — Bird Wizard", cmc: 4 }), sc("Niv-Mizzet, Parun", { type_line: "Legendary Creature — Dragon Wizard", cmc: 6 }),
  sc("Diabolic Tutor", { type_line: "Sorcery", cmc: 4 }),
  ...["Dramatic Reversal", "Isochron Scepter", "Exquisite Blood", "Sanguine Bond", "Peregrine Drake", "Deadeye Navigator", "Knowledge Pool", "Mindslaver",
    "Strip Mine", "Crucible of Worlds", "Time Sieve", "Thopter Assembly", "Ad Nauseam", "Angel's Grace", "Bloom Tender", "Freed from the Real", "Curiosity",
    "Basalt Monolith", "Rings of Brighthearth"].map((n) => sc(n)),
];
const tag = (id, slug, names, parents = []) => ({ object: "tag", id, slug, parent_ids: parents, aliases: [], taggings: names.map((n) => ({ oracle_id: "o-" + n })) });
const TAGS = [
  tag("t-mld", "mass-land-denial", ["Armageddon"]),
  tag("t-et", "extra-turn", ["Time Warp", "Temporal Manipulation", "Expropriate", "Plea for Power", "Perch Protection", "Timesifter", "Ral Zarek", "Sage of Hours", "Magosi, the Waterveil"]),
  tag("t-tutor", "tutor", ["Demonic Tutor", "Mystical Tutor", "Enlightened Tutor", "Gamble", "Entomb"]),
];
const feat = (name, status = "S") => ({ feature: { id: 1, name, uncountable: true, status }, quantity: 1 });
const use = (name, extra = {}) => ({ card: { name, oracleId: "o-" + name }, zoneLocations: ["B"], mustBeCommander: false, quantity: 1, ...extra });
const v = (id, tagLetter, mv, names, produces, extra = {}) => ({ id, status: "OK", uses: names.map((n) => (typeof n === "string" ? use(n) : n)), requires: [], produces, manaValueNeeded: mv, notablePrerequisites: "", bracketTag: tagLetter, ...extra });
const VARIANTS = [
  v("fast", "R", 4, ["Dramatic Reversal", "Isochron Scepter"], [feat("Infinite colored mana")]),
  v("mid", "P", 5, ["Peregrine Drake", "Deadeye Navigator"], [feat("Infinite colored mana")]),
  v("slow", "C", 7, ["Exquisite Blood", "Sanguine Bond"], [feat("Infinite damage")]),
  v("lock", "S", 9, ["Knowledge Pool", "Mindslaver"], [feat("Soft lock", "C")]),
  v("mldcombo", "R", 9, ["Strip Mine", "Crucible of Worlds"], [feat("Mass land destruction", "C")]),
  v("turns", "R", 9, ["Time Sieve", "Thopter Assembly"], [feat("Infinite turns")]),
  v("notable", "S", 3, ["Ad Nauseam", "Angel's Grace"], [feat("Infinite damage")], { notablePrerequisites: "x" }),
  v("borderline", "S", 2, ["Bloom Tender", "Freed from the Real"], [feat("Infinite colored mana", "C")]),
  v("niv", "R", 4, [use("Niv-Mizzet, Parun", { mustBeCommander: true, zoneLocations: ["C"] }), "Curiosity"], [feat("Infinite damage")]),
  v("three", "E", 4, ["Kykar, Wind's Fury", "Basalt Monolith", "Rings of Brighthearth"], [feat("Infinite colored mana")]),
];

const FILLER = ["Sol Ring", "Arcane Signet", "Counterspell", { name: "Island", count: 30 }, { name: "Plains", count: 30 }];
const GCS = ["Rhystic Study", "Smothering Tithe", "Cyclonic Rift", "The One Ring", "Demonic Tutor", "Mystical Tutor", "Enlightened Tutor"];
const FAST = ["Mox Opal", "Mox Amber", "Chrome Mox", "Mana Vault"];
const RECUR = ["Reiterate", "Jin-Gitaxias, Progress Tyrant", "Snapcaster Mage", "Stormchaser's Talent"];
const DECKS = [
  ["nothing flagged", []],
  ["GC 1", GCS.slice(0, 1)], ["GC 3", GCS.slice(0, 3)], ["GC 4", GCS.slice(0, 4)], ["GC 6", GCS.slice(0, 6)], ["GC 7", GCS.slice(0, 7)],
  ["GC: 4 copies of one", [{ name: "Rhystic Study", count: 4 }]],
  ["fast mana 1 (G 1)", FAST.slice(0, 1)], ["fast mana 1 + GC 2 (G 3)", [...FAST.slice(0, 1), ...GCS.slice(0, 2)]],
  ["fast mana 3 (G 3)", FAST.slice(0, 3)], ["fast mana 4 (G 4)", FAST], ["fast mana 3 + GC 3 (G 6)", [...FAST.slice(0, 3), ...GCS.slice(0, 3)]],
  ["fast mana 2 + GC 5 (G 7)", [...FAST.slice(0, 2), ...GCS.slice(0, 5)]], ["Ancient Tomb (fast-mana land)", ["Ancient Tomb"]], ["Sol Ring only", []],
  ["Mana Drain, Entomb, Griselbrand (new GCs)", ["Mana Drain", "Entomb", "Griselbrand"]],
  ["mass land denial card", ["Armageddon"]], ["mass land denial combo", ["Strip Mine", "Crucible of Worlds"]],
  ["one extra-turn card", ["Time Warp"]], ["two extra-turn cards", ["Time Warp", "Temporal Manipulation"]], ["an extra-turn planeswalker", ["Ral Zarek"]],
  ["extra turn + Arcane Bombardment", ["Time Warp", "Arcane Bombardment"]], ["extra-turn planeswalker + Arcane Bombardment", ["Ral Zarek", "Arcane Bombardment"]],
  ["extra turn + 1 recur source", ["Time Warp", "Reiterate"]], ["extra turn + 2 recur sources", ["Time Warp", "Reiterate", "Snapcaster Mage"]],
  ["extra turn + Mizzix's Mastery + Stormchaser's Talent", ["Temporal Manipulation", "Mizzix's Mastery", "Stormchaser's Talent"]],
  ["recur sources alone", RECUR], ["Bombardment alone", ["Arcane Bombardment"]],
  ["gift alone", ["Perch Protection"]], ["gift + Bombardment", ["Perch Protection", "Arcane Bombardment"]], ["Timesifter", ["Timesifter"]],
  ["vote alone (Expropriate)", ["Expropriate"]], ["two votes", ["Expropriate", "Plea for Power"]],
  ["Kykar-like: GC 3, Expropriate, Perch, Bombardment, 4 recur sources", ["Enlightened Tutor", "Gamble", "Rhystic Study", "Expropriate", "Perch Protection", "Arcane Bombardment", ...RECUR]],
  ["fast two-card combo", ["Dramatic Reversal", "Isochron Scepter"]], ["mid two-card combo", ["Peregrine Drake", "Deadeye Navigator"]],
  ["slow two-card combo", ["Exquisite Blood", "Sanguine Bond"]], ["lock two-card combo", ["Knowledge Pool", "Mindslaver"]],
  ["infinite turns combo", ["Time Sieve", "Thopter Assembly"]], ["notable (arguably two-card)", ["Ad Nauseam", "Angel's Grace"]],
  ["borderline fast two-card", ["Bloom Tender", "Freed from the Real"]],
  ["Niv combo, Niv commander", ["Curiosity"], ["Niv-Mizzet, Parun"]], ["Niv combo, Niv in the 99", ["Curiosity", "Niv-Mizzet, Parun"]],
  ["three-card combo, commander Kykar", ["Basalt Monolith", "Rings of Brighthearth"]],
  ["banned card", ["Mana Crypt"]], ["banned card + GC 7", ["Mana Crypt", ...GCS]], ["banned card + Armageddon", ["Mana Crypt", "Armageddon"]],
  ["commander Narset + one extra turn", ["Time Warp"], ["Narset, Enlightened Exile"]],
  ["a repeating extra-turn permanent (Sage of Hours)", ["Sage of Hours"]], ["a one-shot extra-turn land (Magosi)", ["Magosi, the Waterveil"]],
  ["Ral Zarek + Time Warp (an ultimate doesn't count)", ["Ral Zarek", "Time Warp"]], ["Magosi + Time Warp", ["Magosi, the Waterveil", "Time Warp"]],
  ["Biorhythm and Sylvan Primordial as the bulk data has them", ["Biorhythm", "Sylvan Primordial"]],
];
const LOCAL = ["nothing flagged", "GC 3", "GC 4", "GC 7", "fast mana 1 (G 1)", "fast mana 4 (G 4)", "mass land denial card", "one extra-turn card", "two extra-turn cards",
  "Kykar-like: GC 3, Expropriate, Perch, Bombardment, 4 recur sources", "slow two-card combo", "lock two-card combo", "banned card",
  "a repeating extra-turn permanent (Sage of Hours)", "Ral Zarek + Time Warp (an ultimate doesn't count)"];
const TEXTS = [VOTE_TIME, "Target player takes an extra turn after this one.", "Gift an extra turn (... they take an extra turn after this one.)", "Each opponent takes an extra turn after this one."];

async function runAll() {
  for (const f of ["bracket-engine.js", "bracket-data.js", "bracket-local.js"]) delete require.cache[require.resolve(path.join(BRIDGE, f))];
  const BE = require(path.join(BRIDGE, "bracket-engine.js"));
  const BD = require(path.join(BRIDGE, "bracket-data.js"));
  const BL = require(path.join(BRIDGE, "bracket-local.js"));
  const iter = (a) => (async function* () { yield* a; })();
  const index = await BD.buildIndex({ cards: iter(CARDS), tags: iter(TAGS), variants: iter(VARIANTS),
    meta: { oracleCardsDate: "2026-12-14T22:00:00+00:00", oracleTagsDate: "2026-12-14T22:00:00+00:00", spellbookDate: "2026-12-14T22:00:00+00:00", builtAt: "2026-12-14T23:00:00Z" } });
  const out = [];
  // the dated override on the same data (Biorhythm still a Game Changer, Sylvan Primordial still banned there)
  const withOverride = await BD.buildIndex({ cards: iter(CARDS), tags: iter(TAGS), variants: iter(VARIANTS), meta: { builtAt: "2026-12-14T23:00:00Z" }, override: BD.GC_OVERRIDE_2026_12 });
  out.push({ name: "index with the 2026-12 override: what it changed", result: withOverride.override });
  const o = BE.estimate({ cards: [...FILLER, "Biorhythm", "Sylvan Primordial"], commanders: ["Kykar, Wind's Fury"] }, withOverride);
  out.push({ name: "estimate with the override: Biorhythm and Sylvan Primordial", result: { ...o, reasons: o.reasons.map((x) => ({ ...x })) } });
  const flagged = Object.entries(index.cards).filter(([, f]) => f).sort(([a], [b]) => (a < b ? -1 : 1));
  out.push({ name: "index: card flags", result: flagged });
  out.push({ name: "index: counts", result: index.counts });
  out.push({ name: "extraTurnGoesToOthers", result: TEXTS.map((t) => [t.slice(0, 40), BD.extraTurnGoesToOthers(t)]) });
  const byName = new Map();
  for (const [name, extra, commanders = ["Kykar, Wind's Fury"]] of DECKS) {
    const deck = { cards: [...FILLER, ...extra], commanders };
    byName.set(name, deck);
    const r = BE.estimate(deck, index);
    out.push({ name: `estimate: ${name}`, result: { ...r, reasons: r.reasons.map((x) => ({ ...x })) } });
  }
  BL.reset();
  BL.configure({ index });
  for (const name of LOCAL) {
    const r = BL.deckBracket(byName.get(name), { bracket: 3, source: "Moxfield" }, "Blue");
    BL.reset(); BL.configure({ index });
    out.push({ name: `deckBracket: ${name}`, result: r });
  }
  BL.reset();
  return out;
}

module.exports = { runAll };
