// Bracket engine and data (docs/bracket-engine-spec.md): bridge/bracket-engine.js on a hand-made index (card names
// real, every flag and combo written by hand: no recorded Scryfall or Commander Spellbook data), and
// bridge/bracket-data.js on hand-made bulk files (streaming parse, tag roll-up, the index build, refresh rules).
// Checks each rule on both sides of its boundary, the relations (adding a card never lowers the bracket, removing a
// flagged one never raises it), and, when the host's real index exists, a few repo decks with their timing (live).
//   node tests/test_bracket_engine.js            (LIVE=0 skips the live part; MTG_BRACKET_DATA picks the index folder)
// Mutation copies: BRACKET_ENGINE_PATH, BRACKET_DATA_PATH (tools/mutate-bracket-engine.js).
const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");
const { Readable } = require("stream");
const BE = require(path.resolve(process.env.BRACKET_ENGINE_PATH || path.join(__dirname, "..", "bridge", "bracket-engine.js")));
const BD = require(path.resolve(process.env.BRACKET_DATA_PATH || path.join(__dirname, "..", "bridge", "bracket-data.js")));

let failed = 0, passed = 0;
const pending = [];
function check(name, fn) {
  let why;
  try { why = fn(); } catch (e) { why = `threw: ${String(e && e.stack || e).split("\n").slice(0, 2).join(" ")}`; }
  if (why && typeof why.then === "function") { pending.push(why.then((w) => report(name, w), (e) => report(name, `threw: ${e && e.message}`))); return; }
  report(name, why);
}
function report(name, why) {
  if (why === true) { passed++; console.log(`ok   ${name}`); }
  else { failed++; console.log(`FAIL ${name}: ${String(why).slice(0, 600)}`); }
}
const eq = (got, want) => JSON.stringify(got) === JSON.stringify(want) ? true : `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`;

// ───────── the hand-made index ─────────
const { F, C, P } = BE;
const cards = {
  "Sol Ring": 0, "Island": 0, "Forest": 0, "Plains": 0, "Swamp": 0, "Mountain": 0, "Arcane Signet": 0, "Counterspell": 0,
  "Rhystic Study": F.GC, "Smothering Tithe": F.GC, "Cyclonic Rift": F.GC, "The One Ring": F.GC, "Demonic Tutor": F.GC | F.TUTOR,
  "Mystical Tutor": F.GC | F.TUTOR, "Diabolic Tutor": F.TUTOR, "Enlightened Tutor": F.GC | F.TUTOR,
  "Mox Opal": F.GC | F.FAST_MANA, "Mox Amber": F.GC | F.FAST_MANA, "Chrome Mox": F.GC | F.FAST_MANA, "Mana Vault": F.GC | F.FAST_MANA,
  "Armageddon": F.MLD, "Time Warp": F.ET | F.SPELL, "Temporal Manipulation": F.ET | F.SPELL, "Temporal Mastery": F.ET | F.SPELL,
  "Perch Protection": F.ET | F.ET_OTHER | F.SPELL, "Expropriate": F.ET | F.ET_VOTE | F.SPELL, "Ral Zarek": F.ET, "Arcane Bombardment": 0, "Narset, Enlightened Exile": F.COMMANDER,
  "Reiterate": F.SPELL, "Jin-Gitaxias, Progress Tyrant": F.COMMANDER, "Snapcaster Mage": 0, "Mizzix's Mastery": F.SPELL, "Stormchaser's Talent": 0,
  "Pemmin's Aura": 0, "Faeburrow Elder": 0, "Winter Orb": 0, "Static Orb": 0, "Hokori, Dust Drinker": F.COMMANDER,
  "Magosi, the Waterveil": F.ET, "Sage of Hours": F.ET, "Medomai the Ageless": F.ET | F.COMMANDER, "Mu Yanling": F.ET, "Teferi, Timebender": F.ET,
  "Mana Crypt": F.BANNED, "Blacker Lotus": F.NOT_LEGAL,
  "Kykar, Wind's Fury": F.COMMANDER, "Niv-Mizzet, Parun": F.COMMANDER, "Kinnan, Bonder Prodigy": F.COMMANDER,
  "Dramatic Reversal": 0, "Isochron Scepter": 0, "Exquisite Blood": 0, "Sanguine Bond": 0, "Curiosity": 0,
  "Basalt Monolith": 0, "Rings of Brighthearth": 0, "Knowledge Pool": 0, "Strip Mine": 0, "Crucible of Worlds": 0,
  "Time Sieve": 0, "Thopter Assembly": 0, "Ad Nauseam": 0, "Angel's Grace": 0, "Peregrine Drake": 0, "Deadeye Navigator": 0,
  "Fire // Ice": 0, "Delver of Secrets // Insectile Aberration": 0, "Aether Vial": 0, "Mindslaver": 0, "Academy Ruins": 0,
  "Hermit Druid": 0, "Dread Return": 0, "Sutured Ghoul": 0, "Bloom Tender": 0, "Freed from the Real": 0, "Pili-Pala": 0, "Grand Architect": 0,
};
const comboCards = Object.keys(cards);
const ci = (n) => { const i = comboCards.indexOf(n); if (i < 0) throw new Error("no fixture card " + n); return i; };
const pc = (n, pb = 0, q = 1) => [ci(n), q, pb];
const features = ["Infinite colored mana", "Infinite lifegain", "Infinite damage", "Lock", "Mass land denial", "Infinite turns", "You control all opponents"];
const fe = (n) => features.indexOf(n);
const R = C.RELEVANT | C.BORDERLINE;
// [id, bracketTag, manaValueNeeded, bits, pieces, results]
const combos = [
  ["early", "R", 4, R, [pc("Dramatic Reversal"), pc("Isochron Scepter")], [fe("Infinite colored mana")]],
  ["late", "C", 7, R, [pc("Exquisite Blood"), pc("Sanguine Bond")], [fe("Infinite damage")]],
  ["mid", "P", 5, R, [pc("Peregrine Drake"), pc("Deadeye Navigator")], [fe("Infinite colored mana")]],
  ["niv", "R", 4, R, [pc("Niv-Mizzet, Parun", P.MUST_BE_COMMANDER), pc("Curiosity")], [fe("Infinite damage")]],
  ["kinnan3", "S", 4, R, [pc("Kinnan, Bonder Prodigy"), pc("Basalt Monolith"), pc("Rings of Brighthearth")], [fe("Infinite colored mana")]],
  ["lock", "S", 9, C.BORDERLINE | C.LOCK, [pc("Knowledge Pool"), pc("Mindslaver")], []],
  ["oddball", "O", 5, C.BORDERLINE | C.NOTABLE, [pc("Pemmin's Aura"), pc("Faeburrow Elder")], []],
  ["lock3", "S", 9, C.BORDERLINE | C.LOCK, [pc("Winter Orb"), pc("Static Orb"), pc("Hokori, Dust Drinker")], [fe("Lock")]],
  ["mld", "R", 9, C.BORDERLINE | C.MLD, [pc("Strip Mine"), pc("Crucible of Worlds")], []],
  ["turns", "R", 9, R | C.ET, [pc("Time Sieve"), pc("Thopter Assembly")], [fe("Infinite turns")]],
  ["library", "R", 3, R, [pc("Hermit Druid"), pc("Dread Return"), pc("Sutured Ghoul", P.LIBRARY)], [fe("Infinite damage")]],
  ["notable", "S", 3, R | C.NOTABLE, [pc("Ad Nauseam"), pc("Angel's Grace")], [fe("Infinite damage")]],
  ["borderline", "S", 2, C.BORDERLINE, [pc("Bloom Tender"), pc("Freed from the Real")], []],
  ["helper", "E", 2, 0, [pc("Pili-Pala"), pc("Grand Architect")], []],
  ["inaccurate", "R", 5, R | C.INACCURATE, [pc("Academy Ruins"), pc("Aether Vial")], [fe("Infinite damage")]],
];
const INDEX = { format: BD.INDEX_FORMAT, version: BD.INDEX_VERSION, dataDate: "2026-12-08", cards, faces: { "fire": "Fire // Ice", "ice": "Fire // Ice", "delver of secrets": "Delver of Secrets // Insectile Aberration", "insectile aberration": "Delver of Secrets // Insectile Aberration" }, comboCards, features, combos, counts: { combos: combos.length } };

const FILLER = ["Sol Ring", "Arcane Signet", "Counterspell", { name: "Island", count: 30 }, { name: "Forest", count: 30 }];
const deck = (extra, commanders = ["Kykar, Wind's Fury"]) => ({ cards: [...FILLER, ...extra], commanders });
const est = (extra, commanders) => BE.estimate(deck(extra, commanders), INDEX);
const kinds = (r) => r.reasons.filter((x) => !x.info).map((x) => x.kind);
const reason = (r, kind) => r.reasons.find((x) => x.kind === kind);

// ───────── baseline and labels ─────────
check("baseline: nothing flagged reads 2 or lower (E), never 1 outright", () => { const r = est([]); return eq([r.bracket, r.orLower, r.label, r.floor, r.spellbookTag, r.comboCount], [2, true, "2 or lower", 1, "E", 0]); });
check("baseline: the data date is the index's", () => eq(est([]).dataDate, "2026-12-08"));
check("no index: no bracket, said", () => eq([BE.estimate(deck([]), null).bracket, BE.estimate(deck([]), null).error], [null, "no bracket data"]));

// ───────── Game Changers: 0 vs 1, 3 vs 4 ─────────
check("GC 0: bracket 2 or lower", () => eq(est(["Diabolic Tutor"]).bracket, 2));
check("GC 1: bracket 3 (Spellbook P)", () => { const r = est(["Rhystic Study"]); return eq([r.bracket, r.spellbookTag, reason(r, "gameChanger").cards], [3, "P", ["Rhystic Study"]]); });
check("GC 3: still bracket 3", () => { const r = est(["Rhystic Study", "Smothering Tithe", "Cyclonic Rift"]); return eq([r.bracket, r.spellbookTag, reason(r, "gameChanger").bracket], [3, "P", 3]); });
check("GC 3: labelled with WotC's name, 3 (Clash)", () => eq(est(["Rhystic Study", "Smothering Tithe", "Cyclonic Rift"]).label, "3 (Clash)"));
check("GC 4: bracket 4 (Spellbook R), labelled 4 (High Power), no 'or 5' hint", () => { const r = est(["Rhystic Study", "Smothering Tithe", "Cyclonic Rift", "The One Ring"]); return eq([r.bracket, r.spellbookTag, r.label, "cedhByIntent" in r, reason(r, "gameChanger").bracket], [4, "R", "4 (High Power)", false, 4]); });
const GC6 = ["Rhystic Study", "Smothering Tithe", "Cyclonic Rift", "The One Ring", "Demonic Tutor", "Mystical Tutor"];
check("GC 6: still 4", () => { const r = est(GC6); return eq([r.bracket, r.floor, reason(r, "gameChanger").bracket, reason(r, "gameChanger").detail], [4, 4, 4, "6 Game Changers (bracket 3 allows up to 3)"]); });
check("GC 7: bracket 5 (Unlimited), the reason names bracket 4's cap", () => { const r = est([...GC6, "Enlightened Tutor"]); return eq([r.bracket, r.floor, r.label, reason(r, "gameChanger").bracket, reason(r, "gameChanger").detail], [5, 5, "5 (Unlimited)", 5, "7 Game Changers (bracket 4 allows up to 6)"]); });
check("GC 7 by copies: 5", () => eq(est([{ name: "Rhystic Study", count: 7 }]).bracket, 5));
check("the engine's and the data's flag bits and category names are the same (two copies, one meaning)", () => eq([BE.F, BE.GC_CATEGORY_NAME], [BD.F, BD.GC_CATEGORY_NAME]));
check("bracket names: WotC's of 2026-12-14", () => eq(BE.BRACKET_NAME, { 1: "Exhibition", 2: "Battlecruiser", 3: "Clash", 4: "High Power", 5: "Unlimited" }));

// ───────── permanent fast mana: M 0 vs 1, 3 vs 4 ─────────
check("fast mana M 0 with G 3: 3, no fast-mana reason", () => { const r = est(["Rhystic Study", "Smothering Tithe", "Cyclonic Rift"]); return eq([r.bracket, !!reason(r, "fastMana")], [3, false]); });
check("fast mana M 1 (G 1): 4", () => { const r = est(["Mox Opal"]); return eq([r.bracket, reason(r, "fastMana").bracket, reason(r, "fastMana").cards, reason(r, "gameChanger").bracket], [4, 4, ["Mox Opal"], 3]); });
check("fast mana M 1 with G 3: 4", () => eq(est(["Mox Opal", "Rhystic Study", "Smothering Tithe"]).bracket, 4));
check("fast mana M 3: 4", () => { const r = est(["Mox Opal", "Mox Amber", "Chrome Mox"]); return eq([r.bracket, reason(r, "fastMana").bracket, reason(r, "fastMana").detail], [4, 4, "3 permanent fast mana Game Changers (bracket 3 allows none, bracket 4 up to 3)"]); });
check("fast mana M 4: 5", () => { const r = est(["Mox Opal", "Mox Amber", "Chrome Mox", "Mana Vault"]); return eq([r.bracket, reason(r, "fastMana").bracket], [5, 5]); });
check("fast mana M 4 by copies: 5", () => eq(est([{ name: "Mox Opal", count: 4 }]).bracket, 5));
check("fast mana: the flag without the Game Changer flag doesn't count (M counts Game Changers)", () => eq(BE.estimate({ cards: ["Mox Opal"], commanders: [] }, { ...INDEX, cards: { ...cards, "Mox Opal": F.FAST_MANA } }).bracket, 2));
check("fast mana: Sol Ring is never on the list", () => eq([BD.FAST_MANA.has("Sol Ring"), BD.FAST_MANA.size, est(["Sol Ring"]).bracket], [false, 12, 2]));
check("GC: copies count (4 of one Game Changer is 4)", () => eq(est([{ name: "Rhystic Study", count: 4 }]).bracket, 4));
check("GC: a Game Changer commander counts", () => eq(est(["Rhystic Study", "Smothering Tithe", "Cyclonic Rift"], ["Kykar, Wind's Fury", "The One Ring"]).bracket, 4));

// ───────── mass land denial ─────────
check("MLD absent: 2 or lower", () => eq(est(["Strip Mine"]).bracket, 2));
check("MLD card: bracket 5, said 'bracket 5 only'", () => { const r = est(["Armageddon"]); return eq([r.bracket, r.spellbookTag, kinds(r), reason(r, "massLandDenial").bracket, /bracket 5 only/.test(reason(r, "massLandDenial").detail)], [5, "R", ["massLandDenial"], 5, true]); });
check("MLD combo: bracket 5", () => { const r = est(["Strip Mine", "Crucible of Worlds"]); return eq([r.bracket, r.spellbookTag, kinds(r), reason(r, "massLandDenialCombo").bracket, /bracket 5 only/.test(reason(r, "massLandDenialCombo").detail)], [5, "R", ["massLandDenialCombo"], 5, true]); });

// ───────── extra turns ─────────
// WotC 2026-12-14: brackets 1-3 allow one intended extra turn, not recurred; others' extra turns aren't the deck's; a vote is
check("one extra-turn card: no floor (2 or lower), listed as info", () => { const r = est(["Time Warp"]); const x = reason(r, "extraTurns"); return eq([r.bracket, r.orLower, r.floor, r.tag, r.spellbookTag, kinds(r), x.info, x.bracket, x.cards], [2, true, 1, "E", "C", [], true, null, ["Time Warp"]]); });
check("two extra-turn cards: 4 (Spellbook's own letter R)", () => { const r = est(["Time Warp", "Temporal Manipulation"]); return eq([r.bracket, r.spellbookTag, reason(r, "extraTurns").bracket, reason(r, "extraTurns").detail], [4, "R", 4, "2 extra-turn cards (brackets 1-3 allow one)"]); });
check("two copies of one extra-turn card: 4", () => eq(est([{ name: "Time Warp", count: 2 }]).bracket, 4));
check("four extra-turn cards (one a land): 4, never 5", () => eq(est(["Time Warp", "Temporal Manipulation", "Temporal Mastery", "Magosi, the Waterveil"]).bracket, 4));
check("a non-spell extra-turn card is one too: Time Warp + Magosi: 4", () => eq(est(["Time Warp", "Magosi, the Waterveil"]).bracket, 4));
check("gift card: not the deck's, listed as info; a vote alone is the deck's one", () => { const r = est(["Perch Protection", "Expropriate"]); const x = reason(r, "extraTurnsForOthers"); return eq([r.bracket, r.orLower, kinds(r), x && x.info, x && x.cards, reason(r, "extraTurns").cards, /a vote's extra turn is the caster's/.test(reason(r, "extraTurns").detail)], [2, true, [], true, ["Perch Protection"], ["Expropriate"], true]); });
check("a vote counts: Time Warp + Perch + Expropriate is two of the deck's own: 4", () => { const r = est(["Time Warp", "Perch Protection", "Expropriate"]); return eq([r.bracket, reason(r, "extraTurns").cards], [4, ["Time Warp", "Expropriate"]]); });
check("chain: Time Warp + Arcane Bombardment -> 4, no warning, naming both", () => { const r = est(["Time Warp", "Arcane Bombardment"]); const w = reason(r, "extraTurnChain"); return eq([r.bracket, w && w.warning, w && w.bracket, w && w.detail], [4, undefined, 4, "extra turns recurred: Time Warp with Arcane Bombardment (brackets 1-3 allow one extra turn, not recurred)"]); });
check("chain: no engine, no chain", () => eq([est(["Time Warp"]).bracket, !!reason(est(["Time Warp"]), "extraTurnChain")], [2, false]));
check("chain: the engine alone, no chain", () => eq([est(["Arcane Bombardment"]).bracket, !!reason(est(["Arcane Bombardment"]), "extraTurnChain")], [2, false]));
check("chain: a non-spell extra turn (a land) isn't copied", () => eq([est(["Magosi, the Waterveil", "Arcane Bombardment"]).bracket, !!reason(est(["Magosi, the Waterveil", "Arcane Bombardment"]), "extraTurnChain")], [2, false]));
check("chain: a gift extra turn isn't the deck's to chain", () => eq([est(["Perch Protection", "Arcane Bombardment"]).bracket, !!reason(est(["Perch Protection", "Arcane Bombardment"]), "extraTurnChain")], [2, false]));
check("chain: an engine commander counts", () => eq(est(["Temporal Mastery"], ["Narset, Enlightened Exile"]).bracket, 4));
check("chain: a vote with an engine: 4", () => eq(est(["Expropriate", "Arcane Bombardment"]).bracket, 4));
check("recur sources: 1 is not enough (Time Warp + Reiterate: 2 or lower)", () => { const r = est(["Time Warp", "Reiterate"]); return eq([r.bracket, !!reason(r, "extraTurnChain")], [2, false]); });
check("recur sources: 2 chain it (Time Warp + Reiterate + Snapcaster Mage: 4, naming all three)", () => { const r = est(["Time Warp", "Reiterate", "Snapcaster Mage"]); const w = reason(r, "extraTurnChain"); return eq([r.bracket, w && w.bracket, w && w.cards, w && w.detail], [4, 4, ["Time Warp", "Reiterate", "Snapcaster Mage"], "extra turns recurred: Time Warp with Reiterate, Snapcaster Mage (brackets 1-3 allow one extra turn, not recurred)"]); });
check("recur sources: 2 copies of one recur source are still one source", () => eq(est(["Time Warp", { name: "Reiterate", count: 2 }]).bracket, 2));
check("recur sources: a legend's name is said short (Jin-Gitaxias), the card list keeps it whole", () => { const w = reason(est(["Temporal Manipulation", "Jin-Gitaxias, Progress Tyrant", "Mizzix's Mastery"]), "extraTurnChain"); return eq([w && /with Jin-Gitaxias, Mizzix's Mastery \(/.test(w.detail), w && w.cards.includes("Jin-Gitaxias, Progress Tyrant")], [true, true]); });
check("recur sources alone, no extra turn: nothing", () => eq(est(["Reiterate", "Snapcaster Mage", "Mizzix's Mastery", "Stormchaser's Talent"]).bracket, 2));
check("recur sources with a non-spell extra turn: no chain", () => eq(est(["Magosi, the Waterveil", "Reiterate", "Snapcaster Mage"]).bracket, 2));
// spec §4b G1: permanents that repeat on their own; planeswalkers with only an ultimate
check("repeats: one Sage of Hours alone: 4, named", () => { const r = est(["Sage of Hours"]); const x = reason(r, "extraTurnRepeat"); return eq([r.bracket, x && x.bracket, x && x.detail], [4, 4, "Sage of Hours gives extra turns again and again on its own (brackets 1-3 allow one extra turn)"]); });
check("repeats: a one-shot non-spell (Magosi) alone: no floor", () => { const r = est(["Magosi, the Waterveil"]); return eq([r.bracket, r.orLower, !!reason(r, "extraTurnRepeat")], [2, true, false]); });
check("repeats: a repeating commander counts (Medomai)", () => eq(est([], ["Medomai the Ageless"]).bracket, 4));
check("repeats: the list (2026-12-14)", () => eq([...BE.ET_REPEATS].sort(), ["Lighthouse Chronologist", "Magistrate's Scepter", "Medomai the Ageless", "Sage of Hours", "Teferi, Master of Time", "Time Vault", "Wanderwine Prophets"]));
check("unlikely: Ral Zarek + Time Warp is one extra-turn card (2 or lower), Ral listed as info", () => { const r = est(["Ral Zarek", "Time Warp"]); const x = reason(r, "extraTurnsUnlikely"); return eq([r.bracket, r.orLower, reason(r, "extraTurns").cards, x && x.info, x && x.cards], [2, true, ["Time Warp"], true, ["Ral Zarek"]]); });
check("unlikely: three ultimate-only planeswalkers: no floor", () => { const r = est(["Ral Zarek", "Mu Yanling", "Teferi, Timebender"]); return eq([r.bracket, r.orLower, !!reason(r, "extraTurns")], [2, true, false]); });
check("unlikely: the list (2026-12-14)", () => eq([...BE.ET_UNLIKELY].sort(), ["Mu Yanling", "Ral Zarek", "Teferi, Timebender"]));
// spec §4b G3: WotC's Game Changer categories, named in the reason
check("categories: shown in the reason when the index has them", () => { const r = BE.estimate(deck(["Rhystic Study", "Demonic Tutor", "Mox Opal"]), { ...INDEX, gcCategories: { "Rhystic Study": "R", "Demonic Tutor": "T", "Mox Opal": "F" } }); const x = reason(r, "gameChanger"); return eq([x.cards, x.shown], [["Rhystic Study", "Demonic Tutor", "Mox Opal"], ["Rhystic Study (Resource Advantage)", "Demonic Tutor (Tutor)", "Mox Opal (Permanent Fast Mana)"]]); });
check("categories: an index without them shows the names alone", () => eq(reason(est(["Rhystic Study"]), "gameChanger").shown, ["Rhystic Study"]));
check("categories: the five lists hold WotC's 59 (12/17/15/11/4), each once; the pacts are Tutors; fast mana is its list", () => {
  const L = BD.GC_CATEGORY_LISTS;
  return eq([["F", "D", "T", "R", "C"].map((k) => L[k].length), BD.GC_CATEGORY.size, BD.GC_EXPECTED, BD.GC_CATEGORY.get("Tainted Pact"), BD.GC_CATEGORY.get("Demonic Consultation"), [...BD.FAST_MANA].sort().join("|") === [...L.F].sort().join("|")],
    [[12, 17, 15, 11, 4], 59, 59, "T", "T", true]);
});
check("Kykar-like: GC 3, a vote, a gift, Bombardment, 4 recur sources -> 4, the chain names them all", () => {
  const r = est(["Enlightened Tutor", "Rhystic Study", "Smothering Tithe", "Expropriate", "Perch Protection", "Arcane Bombardment", "Reiterate", "Jin-Gitaxias, Progress Tyrant", "Snapcaster Mage", "Stormchaser's Talent"]);
  const w = reason(r, "extraTurnChain");
  return eq([r.bracket, w && w.detail], [4, "extra turns recurred: Expropriate with Arcane Bombardment, Reiterate, Jin-Gitaxias, Snapcaster Mage, Stormchaser's Talent (brackets 1-3 allow one extra turn, not recurred)"]);
});
check("an infinite-turns combo: 4", () => { const r = est(["Time Sieve", "Thopter Assembly"]); return eq([r.bracket, r.tag, r.officialFloor, kinds(r)], [4, "R", 4, ["extraTurnCombo"]]); });

// ───────── two-card combos: early vs late ─────────
check("early two-card combo (mana 4): 4", () => { const r = est(["Dramatic Reversal", "Isochron Scepter"]); return eq([r.bracket, r.spellbookTag, r.comboCount, reason(r, "twoCardCombo").bracket, reason(r, "twoCardCombo").detail], [4, "R", 1, 4, "two-card combo: Infinite colored mana (mana value needed 4)"]); });
check("half a combo: nothing", () => eq([est(["Dramatic Reversal"]).bracket, est(["Dramatic Reversal"]).comboCount], [2, 0]));
check("mid two-card combo (mana 5): 4 at any speed (Spellbook P)", () => { const r = est(["Peregrine Drake", "Deadeye Navigator"]); return eq([r.bracket, r.spellbookTag, reason(r, "twoCardCombo").bracket], [4, "P", 4]); });
check("late two-card combo (mana 7): Spellbook C, WotC's rule makes it 4; no speed word", () => { const r = est(["Exquisite Blood", "Sanguine Bond"]); const d = reason(r, "twoCardCombo").detail; return eq([r.bracket, r.spellbookTag, r.spellbookBracket, r.officialFloor, d, /fast|slow|mid-speed/.test(d)], [4, "C", 2, 4, "two-card combo: Infinite damage (mana value needed 7); Spellbook says Core, WotC allows two-card combos from bracket 4", false]); });
check("speed: an inaccurate mana figure is one step faster (5 -> fast)", () => { const r = est(["Academy Ruins", "Aether Vial"]); return eq([r.bracket, r.spellbookTag], [4, "R"]); });
check("speed mapping 0/4/6/8", () => eq([0, 4, 5, 6, 7, 8, 9].map((mv) => BE.speedOf(mv, 0)), [5, 4, 3, 3, 2, 2, 1]));
check("a library piece doesn't count: 3 cards, two-card", () => { const r = est(["Hermit Druid", "Dread Return", "Sutured Ghoul"]); return eq([r.bracket, r.spellbookTag], [4, "R"]); });
check("notable prerequisites: arguable, so only S (3)", () => { const r = est(["Ad Nauseam", "Angel's Grace"]); return eq([r.bracket, r.spellbookTag], [3, "S"]); });
check("borderline (contextual only) fast two-card: S (3)", () => eq(est(["Bloom Tender", "Freed from the Real"]).spellbookTag, "S"));
check("helper-only combo: E", () => { const r = est(["Pili-Pala", "Grand Architect"]); return eq([r.spellbookTag, r.comboCount, r.bracket], ["E", 1, 2]); });
check("two-card lock combo: 4 (Spellbook S)", () => { const r = est(["Knowledge Pool", "Mindslaver"]); return eq([r.bracket, r.spellbookTag, kinds(r), reason(r, "lockCombo").bracket, /^two-card lock/.test(reason(r, "lockCombo").detail)], [4, "S", ["lockCombo"], 4, true]); });
check("an Oddball combo (borderline, arguably two-card, mid speed): plain 2 (Battlecruiser), not 'or lower'", () => { const r = est(["Pemmin's Aura", "Faeburrow Elder"]); return eq([r.bracket, r.orLower, r.floor, r.label, r.spellbookTag], [2, false, 2, "2 (Battlecruiser)", "O"]); });
check("three-card lock combo: still 3 (Spellbook S)", () => { const r = est(["Winter Orb", "Static Orb", "Hokori, Dust Drinker"]); return eq([r.bracket, r.spellbookTag, kinds(r), reason(r, "lockCombo").bracket], [3, "S", ["lockCombo"], 3]); });

// ───────── commanders ─────────
check("commander combo, Niv is the commander: 4", () => { const r = est(["Curiosity"], ["Niv-Mizzet, Parun"]); return eq([r.bracket, r.comboCount], [4, 1]); });
check("commander combo, Niv in the 99 (not the commander): left out", () => { const r = est(["Curiosity", "Niv-Mizzet, Parun"]); return eq([r.bracket, r.comboCount, reason(r, "needsCommander").cards], [2, 0, ["Niv-Mizzet, Parun"]]); });
check("commander combo, commanders unknown: counted", () => eq(est(["Curiosity", "Niv-Mizzet, Parun"], null).bracket, 4));
check("commander combo, no commander at all ([]): left out", () => eq(est(["Curiosity", "Niv-Mizzet, Parun"], []).comboCount, 0));
check("3-card combo with Kinnan as commander: two in the 99, so 4", () => eq(est(["Basalt Monolith", "Rings of Brighthearth"], ["Kinnan, Bonder Prodigy"]).spellbookTag, "R"));
check("3-card combo with Kinnan in the 99: three cards, E", () => eq(est(["Basalt Monolith", "Rings of Brighthearth", "Kinnan, Bonder Prodigy"]).spellbookTag, "E"));
check("3-card combo, commanders unknown: Kinnan could be one, arguable: S", () => eq(est(["Basalt Monolith", "Rings of Brighthearth", "Kinnan, Bonder Prodigy"], null).spellbookTag, "S"));

// ───────── banned ─────────
check("banned card: no bracket, B, the rest still read", () => { const r = est(["Mana Crypt", "Rhystic Study"]); return eq([r.bracket, r.spellbookTag, r.label, reason(r, "banned").cards, r.bracketIfLegal], [null, "B", "not Commander-legal", ["Mana Crypt"], 3]); });
check("not-legal card: B too", () => { const r = est(["Blacker Lotus"]); return eq([r.bracket, r.spellbookTag, kinds(r)], [null, "B", ["notLegal"]]); });
check("no banned card: no banned reason", () => eq(kinds(est(["Sol Ring"])), []));

// ───────── info lines ─────────
check("tutors: listed, never raise", () => { const r = est(["Diabolic Tutor"]); return eq([r.bracket, reason(r, "tutors").info, reason(r, "tutors").cards], [2, true, ["Diabolic Tutor"]]); });
check("unknown names: counted and listed, never raise", () => { const r = est(["Not A Real Card", "Sol Ring"]); return eq([r.bracket, r.unknownCards, reason(r, "unknownCards").cards], [2, 1, ["Not A Real Card"]]); });
check("every flagged card at once: 5 (a card-list fact now), never 1 or 6", () => { const all = Object.keys(cards).filter((n) => !(cards[n] & (F.BANNED | F.NOT_LEGAL))); const r = est(all, null); return eq([r.bracket, r.floor, r.label], [5, 5, "5 (Unlimited)"]); });
check("under every cap: at most 4 (GC 6, M 3, two-card combo, 2 extra turns)", () => eq(est(["Mox Opal", "Mox Amber", "Chrome Mox", "Rhystic Study", "Smothering Tithe", "Cyclonic Rift", "Dramatic Reversal", "Isochron Scepter", "Time Warp", "Temporal Mastery"]).bracket, 4));

// ───────── names ─────────
check("names: case, accents, curly apostrophes, split and double-faced halves", () => {
  const r = BE.estimate({ cards: ["rhystic study", "Æther Vial", "fire", "Ice", "Fire/Ice", "Insectile Aberration", "Angel’s Grace"], commanders: [] }, INDEX);
  return eq([r.unknownCards, reason(r, "gameChanger").cards], [0, ["Rhystic Study"]]);
});
check("names: a commander also in the 99 counts once", () => eq(BE.estimate({ cards: ["Rhystic Study", "Smothering Tithe", "Cyclonic Rift"], commanders: ["Rhystic Study"] }, INDEX).bracket, 3));

// ───────── deck lists ─────────
check("parse: Arena list with Commander section, set codes and counts", () => eq(BE.parseDeckText("Commander\n1 Kykar, Wind's Fury (WAR) 212\n\nDeck\n1 Sol Ring (CMM) 400\n30 Island\n2x Fire // Ice\nSideboard\n1 Armageddon\n"),
  { cards: [{ name: "Sol Ring", count: 1 }, { name: "Island", count: 30 }, { name: "Fire // Ice", count: 2 }], commanders: ["Kykar, Wind's Fury"] }));
check("parse: Moxfield *CMDR* mark and comment lines", () => eq(BE.parseDeckText("// my deck\n1 Kykar, Wind's Fury *CMDR*\n1 Sol Ring\n"), { cards: [{ name: "Sol Ring", count: 1 }], commanders: ["Kykar, Wind's Fury"] }));
check("parse: no commander named -> unknown (null)", () => eq(BE.parseDeckText("1 Sol Ring\n").commanders, null));
check("parse: the repo's deck JSON", () => eq(BE.parseDeckText(JSON.stringify({ commander: "Kykar, Wind's Fury", cards: [{ name: "Sol Ring", count: 1 }] })), { cards: [{ name: "Sol Ring", count: 1 }], commanders: ["Kykar, Wind's Fury"] }));

// ───────── relations: adding never lowers, removing a flagged card never raises ─────────
const rank = (r) => (r.bracket === null ? 9 : r.floor);
let seed = 12345;
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const pool = Object.keys(cards).filter((n) => !/Island|Forest/.test(n));
const flaggedOrCombo = (n) => cards[n] !== 0 || combos.some((c) => c[4].some(([i]) => comboCards[i] === n));
check("relation: adding any card never lowers the bracket (400 random decks, 3 commander modes)", () => {
  for (let t = 0; t < 400; t++) {
    const extra = pool.filter(() => rnd() < 0.15);
    const cmd = [["Kykar, Wind's Fury"], null, ["Niv-Mizzet, Parun"]][t % 3];
    const add = pool[Math.floor(rnd() * pool.length)];
    const a = est(extra, cmd), b = est([...extra, add], cmd);
    if (rank(b) < rank(a)) return `adding ${add} to ${extra.join("|")} lowered ${rank(a)} -> ${rank(b)}`;
  }
  return true;
});
check("relation: removing a flagged card or combo piece never raises it (400 random decks)", () => {
  for (let t = 0; t < 400; t++) {
    const extra = pool.filter(() => rnd() < 0.2);
    const flagged = extra.filter(flaggedOrCombo);
    if (!flagged.length) continue;
    const cut = flagged[Math.floor(rnd() * flagged.length)];
    const cmd = t % 2 ? null : ["Kykar, Wind's Fury"];
    const a = est(extra, cmd), b = est(extra.filter((n) => n !== cut), cmd);
    if (rank(b) > rank(a)) return `removing ${cut} from ${extra.join("|")} raised ${rank(a)} -> ${rank(b)}`;
  }
  return true;
});
check("relation: the result's bracket is at least every non-info reason's", () => {
  for (let t = 0; t < 200; t++) {
    const r = est(pool.filter(() => rnd() < 0.15));
    if (r.bracket === null) continue;
    const top = Math.max(0, ...r.reasons.filter((x) => !x.info && x.bracket).map((x) => x.bracket));
    if (top > r.bracket) return `reason says ${top}, bracket ${r.bracket}`;
  }
  return true;
});
check("relation: a combo's own tag (estimateVariantTag) is the fixture's tag", () => {
  const flagOf = (i) => cards[comboCards[i]] || 0;
  const bad = combos.filter((c) => BE.estimateVariantTag(c, c[4].map(([i]) => flagOf(i))) !== c[1]).map((c) => `${c[0]}=${BE.estimateVariantTag(c, c[4].map(([i]) => flagOf(i)))}`);
  return bad.length ? bad.join(", ") : true;
});

// ───────── data: streaming JSON ─────────
const collect = async (it) => { const out = []; for await (const x of it) out.push(x); return out; };
const bytesOneByOne = (s) => Readable.from((function* () { const b = Buffer.from(s, "utf8"); for (let i = 0; i < b.length; i++) yield b.subarray(i, i + 1); })());
const DUMP = '{"timestamp": "2026-12-09T02:14:53+00:00", "version": "7.4.4", "variants": [{"id": "a", "n": "}{ \\" ]["}, {"id": "b", "n": "Ætherize — ü", "x": [{"y": 1}]}], "aliases": [{"id": "c", "variant": null}]}';
check("stream: the array's objects only, braces and quotes in strings, one byte per chunk, UTF-8 split", async () => eq((await collect(BD.streamJsonArray(bytesOneByOne(DUMP), "variants"))).map((o) => [o.id, o.n]), [["a", '}{ " ]['], ["b", "Ætherize — ü"]]));
check("stream: a top-level array", async () => eq((await collect(BD.streamJsonArray(bytesOneByOne('[{"a":1},{"a":[2]}]'), null))).map((o) => o.a), [1, [2]]));
check("stream: JSON lines, last line without newline", async () => eq((await collect(BD.streamJsonLines(bytesOneByOne('{"a":1}\n{"a":"é"}')))).map((o) => o.a), [1, "é"]));
check("stream: gzip detected and unpacked; plain passed through", async () => {
  const gz = zlib.gzipSync(Buffer.from('{"a":1}\n'));
  const a = await collect(BD.streamJsonLines(BD.maybeGunzip(Readable.from([gz.subarray(0, 5), gz.subarray(5)]))));
  const b = await collect(BD.streamJsonLines(BD.maybeGunzip(Readable.from([Buffer.from('{"a":2}\n')]))));
  return eq([a, b], [[{ a: 1 }], [{ a: 2 }]]);
});

// ───────── data: the index build on hand-made bulk files ─────────
const sc = (name, extra = {}) => ({ object: "card", name, oracle_id: "o-" + name, cmc: 2, type_line: "Instant", games: ["paper"], layout: "normal", released_at: "2000-01-01", set_type: "core", border_color: "black", legalities: { commander: "legal", vintage: "legal" }, game_changer: false, ...extra });
const SC_CARDS = [
  sc("Rhystic Study", { game_changer: true, type_line: "Enchantment" }),
  sc("Armageddon", { type_line: "Sorcery", cmc: 4 }),
  sc("Ravages of War", { type_line: "Sorcery", cmc: 4 }),
  sc("Time Warp", { type_line: "Sorcery", cmc: 5, oracle_text: "Target player takes an extra turn after this one." }),
  sc("Expropriate", { type_line: "Sorcery", cmc: 9, oracle_text: "Will of the council — Starting with you, each player votes for time or money. For each time vote, take an extra turn after this one. For each money vote, choose a permanent owned by the voter and gain control of it. Exile Expropriate." }),
  sc("Mox Opal", { type_line: "Legendary Artifact", cmc: 0, game_changer: true }), sc("Sol Ring", { type_line: "Artifact", cmc: 1 }),
  // as Scryfall had them the morning of 2026-12-14 (before WotC's update): for the dated override
  sc("Griselbrand", { type_line: "Legendary Creature — Demon", cmc: 8, legalities: { commander: "banned" } }), sc("Biorhythm", { type_line: "Sorcery", cmc: 8, game_changer: true }),
  sc("Entomb", { type_line: "Instant", cmc: 1 }),
  sc("Perch Protection", { type_line: "Instant", oracle_text: "Gift an extra turn (You may promise an opponent a gift as you cast this spell. If you do, they take an extra turn after this one.)\nCreate four 1/1 white Bird creature tokens with flying." }),
  sc("Ral Zarek", { type_line: "Legendary Planeswalker — Ral", oracle_text: "−7: Flip five coins. Take an extra turn after this one for each coin that comes up heads." }),
  sc("Demonic Tutor", { cmc: 2, game_changer: true, type_line: "Sorcery" }),
  sc("Diabolic Intent", { cmc: 2, type_line: "Sorcery" }),
  sc("Rampant Growth", { cmc: 2, type_line: "Sorcery" }),
  sc("Rune-Scarred Demon", { cmc: 7, type_line: "Creature — Demon" }),
  sc("Mana Crypt", { type_line: "Artifact", cmc: 0, legalities: { commander: "banned" } }),
  sc("Blacker Lotus", { type_line: "Artifact", set_type: "funny", border_color: "silver", legalities: { commander: "not_legal" } }),
  sc("Kykar, Wind's Fury", { type_line: "Legendary Creature — Bird Wizard", cmc: 4 }),
  sc("Fire // Ice", { card_faces: [{ name: "Fire", type_line: "Instant" }, { name: "Ice", type_line: "Instant" }] }),
  sc("Dramatic Reversal"), sc("Isochron Scepter", { type_line: "Artifact" }), sc("Pili-Pala", { type_line: "Artifact Creature — Scarecrow" }),
  sc("Grand Architect", { type_line: "Creature — Vedalken" }), sc("Clone", { type_line: "Creature — Shapeshifter" }),
  sc("Teferi's Ageless Insight"), sc("Some Token", { layout: "token" }), sc("Astral Only", { games: ["astral"] }), sc("Vanguard Card", { layout: "vanguard" }),
  sc("Previewed Card", { released_at: "2099-01-01", legalities: { commander: "not_legal", vintage: "not_legal" } }), sc("Restricted Thing", { legalities: { commander: "restricted" } }),
  sc("Twin Name", { released_at: "2010-01-01", oracle_id: "o-twin-new" }), sc("Twin Name", { released_at: "2001-01-01", oracle_id: "o-twin-old" }),
];
const tag = (id, slug, ids, parents = [], aliases = []) => ({ object: "tag", id, slug, parent_ids: parents, aliases, taggings: ids.map((n) => ({ oracle_id: "o-" + n })) });
const SC_TAGS = [
  tag("t-mld", "mass-land-denial", ["Armageddon"]), tag("t-mld-child", "mass-land-destruction-sorcery", ["Ravages of War"], ["t-mld"]),
  tag("t-et", "extra-turn", ["Time Warp", "Perch Protection", "Ral Zarek", "Expropriate"]),
  tag("t-tutor", "tutor", []), tag("t-tutor-any", "tutor-any", ["Demonic Tutor", "Diabolic Intent", "Rune-Scarred Demon"], ["t-tutor"]),
  tag("t-tutor-land", "tutor-land", ["Rampant Growth"], ["t-tutor"]), tag("t-seek", "seek", ["Diabolic Intent"], ["t-tutor"], ["tutor-seek"]),
];
const feat = (name, status) => ({ feature: { id: name.length, name, uncountable: true, status }, quantity: 1 });
const use = (name, extra = {}) => ({ card: { name, oracleId: "o-" + name }, zoneLocations: ["B"], mustBeCommander: false, quantity: 1, ...extra });
const SB_VARIANTS = [
  { id: "v-early", status: "OK", uses: [use("Dramatic Reversal"), use("Isochron Scepter")], requires: [], produces: [feat("Infinite colored mana", "S"), feat("Infinite storm count", "H")], manaValueNeeded: 4, notablePrerequisites: "", bracketTag: "R" },
  { id: "v-inacc", status: "OK", uses: [use("Pili-Pala"), use("Grand Architect")], requires: [], produces: [feat("Infinite colored mana", "S")], manaValueNeeded: 5, notablePrerequisites: "", bracketTag: "R" },
  { id: "v-template", status: "OK", uses: [use("Pili-Pala")], requires: [{ template: { id: 1, name: "Clone Effect", scryfallQuery: "otag:clone" }, zoneLocations: ["B"], mustBeCommander: false, quantity: 1 }], produces: [feat("Infinite colored mana", "S")], manaValueNeeded: 3, notablePrerequisites: "", bracketTag: "R" },
  { id: "v-draft", status: "D", uses: [use("Clone"), use("Pili-Pala")], requires: [], produces: [], manaValueNeeded: 3, notablePrerequisites: "", bracketTag: "E" },
  { id: "v-feats", status: "E", uses: [use("Teferi's Ageless Insight"), use("Time Warp")], requires: [], produces: [feat("Near-infinite extra turns", "S"), feat("Mass land destruction", "C"), feat("Infinitely skip your future turns", "C"), feat("You control your opponents' turns", "S"), feat("Soft lock", "C")], manaValueNeeded: 9, notablePrerequisites: "x", bracketTag: "R" },
  { id: "v-opp", status: "OK", uses: [use("Kykar, Wind's Fury", { mustBeCommander: true, zoneLocations: ["C"] }), use("Clone", { zoneLocations: ["L"] })], requires: [], produces: [feat("Infinite turns for an opponent", "C"), feat("You control two opponents' turns", "C")], manaValueNeeded: 2, notablePrerequisites: "", bracketTag: "S" },
];
const iter = (a) => (async function* () { yield* a; })();
const built = BD.buildIndex({ cards: iter(SC_CARDS), tags: iter(SC_TAGS), variants: iter(SB_VARIANTS), meta: { oracleCardsDate: "2026-12-08T22:02:03+00:00", oracleTagsDate: "2026-12-08T22:00:31+00:00", spellbookDate: "2026-12-09T02:14:53+00:00", builtAt: "2026-12-09T03:00:00Z" } });
const withBuilt = (fn) => built.then(fn);
check("build: flags from Scryfall (GC, banned, restricted, not legal, unreleased, commander)", () => withBuilt((ix) => eq(["Rhystic Study", "Mana Crypt", "Restricted Thing", "Blacker Lotus", "Previewed Card", "Kykar, Wind's Fury"].map((n) => ix.cards[n] & ~F.SPELL), [F.GC, F.BANNED, F.BANNED, F.NOT_LEGAL, 0, F.COMMANDER])));
check("build: extra turns: Time Warp is the deck's spell; a gift goes to others; a planeswalker's isn't a spell; a vote is the deck's, marked", () => withBuilt((ix) => eq(["Time Warp", "Perch Protection", "Ral Zarek", "Expropriate"].map((n) => ix.cards[n]), [F.ET | F.SPELL, F.ET | F.ET_OTHER | F.SPELL, F.ET, F.ET | F.ET_VOTE | F.SPELL])));
const builtOverride = BD.buildIndex({ cards: iter(SC_CARDS), tags: iter(SC_TAGS), variants: iter(SB_VARIANTS), meta: { builtAt: "2026-12-14T03:00:00Z" }, override: BD.GC_OVERRIDE_2026_12 });
check("build: the dated override fixes what Scryfall hasn't caught up on (adds, removes, unbans; a commander again), says which", () => builtOverride.then((ix) => eq(
  [ix.cards.Griselbrand, ix.cards.Biorhythm & F.GC, ix.cards.Entomb & F.GC, ix.cards["Rhystic Study"], ix.override, ix.gcCategories.Griselbrand, ix.gcCategories.Biorhythm],
  [F.GC | F.COMMANDER, 0, F.GC, F.GC, { date: "2026-12-14", changed: ["Biorhythm", "Entomb", "Griselbrand"] }, "R", undefined])));
check("build: no override given: Scryfall's data as it is", () => withBuilt((ix) => eq([ix.cards.Griselbrand, ix.cards.Biorhythm & F.GC, ix.override], [F.BANNED, F.GC, null])));
check("build: Game Changer categories stored for Game Changers only", () => withBuilt((ix) => eq([ix.gcCategories["Rhystic Study"], ix.gcCategories["Mox Opal"], ix.gcCategories["Demonic Tutor"], ix.gcCategories.Entomb, Object.keys(ix.gcCategories).length], ["R", "F", "T", undefined, 3])));
check("build: permanent fast mana from the fixed list (Mox Opal), never Sol Ring; counted", () => withBuilt((ix) => eq([ix.cards["Mox Opal"], ix.cards["Sol Ring"], ix.counts.fastMana, ix.counts.extraTurnVote, ix.counts.extraTurnForOthers, ix.rules], [F.GC | F.FAST_MANA, 0, 1, 1, 1, BD.INDEX_RULES])));
check("build: whose extra turn, by the text", () => eq([
  "Target player takes an extra turn after this one.", "Take an extra turn after this one.\nMiracle {1}{U}", "−7: You take an extra turn after this one.",
  "Gift an extra turn (You may promise an opponent a gift as you cast this spell. If you do, they take an extra turn after this one.)",
  "Will of the council — Starting with you, each player votes for time or money. For each time vote, take an extra turn after this one.",
  "Each opponent takes an extra turn after this one.",
  // a vote is the deck's (the caster votes first and can always vote time), whatever words follow
  "Will of the council — Starting with you, each player votes for time or money. If time gets more votes, you take an extra turn after this one.",
  "Gift an extra turn (You may promise an opponent a gift as you cast this spell. If you do, they take an extra turn after this one.)\nIf the gift wasn't promised, you take an extra turn after this one.",
  // an order after a comma is the deck's (Emrakul, Sage of Hours); "that player takes" / "target opponent takes" isn't
  "When you cast this spell, take an extra turn after this one.",
  "You gain control of target opponent during that player's next turn. After that turn, that player takes an extra turn.",
  "When this creature dies, target opponent takes an extra turn after this one.",
].map(BD.extraTurnGoesToOthers), [false, false, false, true, false, true, false, true, false, true, true]));
check("build: a vote, by the text", () => eq(["Will of the council — each player votes for time or money.", "Council's dilemma — each player votes", "Target player takes an extra turn after this one.", "Gift an extra turn"].map(BD.extraTurnIsVote), [true, true, false, false]));
check("build: tags roll up over child tags (MLD child, tutor family)", () => withBuilt((ix) => eq(["Armageddon", "Ravages of War", "Time Warp"].map((n) => ix.cards[n] & ~F.SPELL), [F.MLD, F.MLD, F.ET])));
check("build: tutor = tutor family - tutor-land - seek, mana value 3 or less", () => withBuilt((ix) => eq(["Demonic Tutor", "Diabolic Intent", "Rampant Growth", "Rune-Scarred Demon"].map((n) => !!(ix.cards[n] & F.TUTOR)), [true, false, false, false])));
check("build: tokens, vanguard and digital-only left out; faces map to the card", () => withBuilt((ix) => eq([ix.cards["Some Token"], ix.cards["Vanguard Card"], ix.cards["Astral Only"], ix.faces.fire, ix.faces.ice], [undefined, undefined, undefined, "Fire // Ice", "Fire // Ice"])));
check("build: two cards with one name, the first printed keeps it", () => withBuilt((ix) => eq(Object.keys(ix.cards).filter((n) => n === "Twin Name").length, 1)));
check("build: template and non-public combos skipped, counted", () => withBuilt((ix) => eq([ix.combos.map((c) => c[0]), ix.counts.skippedTemplate, ix.counts.skippedStatus, ix.counts.variants], [["v-early", "v-inacc", "v-feats", "v-opp"], 1, 1, 6])));
check("build: feature bits (relevant, notable, MLD, extra turns, skip, control all, lock)", () => withBuilt((ix) => {
  const b = ix.combos.find((c) => c[0] === "v-feats")[3];
  return eq([C.RELEVANT, C.BORDERLINE, C.NOTABLE, C.MLD, C.ET, C.SKIP, C.CTRL_ALL, C.LOCK, C.CTRL_SOME].map((x) => !!(b & x)), [true, true, true, true, true, true, true, true, false]);
}));
check("build: an extra turn for an opponent isn't extra turns; control one opponent is 'some'", () => withBuilt((ix) => { const b = ix.combos.find((c) => c[0] === "v-opp")[3]; return eq([!!(b & C.ET), !!(b & C.CTRL_SOME), !!(b & C.RELEVANT)], [false, true, false]); }));
check("build: pieces keep zone and commander bits", () => withBuilt((ix) => eq(ix.combos.find((c) => c[0] === "v-opp")[4].map((p) => p[2]), [P.COMMAND_ZONE | P.MUST_BE_COMMANDER, P.LIBRARY])));
check("build: the dump's missing accurate-minimum flag is recovered from its tag", () => withBuilt((ix) => eq([!!(ix.combos.find((c) => c[0] === "v-inacc")[3] & C.INACCURATE), !!(ix.combos.find((c) => c[0] === "v-early")[3] & C.INACCURATE), ix.counts.inferredInaccurate, ix.counts.tagMismatch], [true, false, 1, 0])));
check("build: results kept (standalone only), dates, data date = oldest source", () => withBuilt((ix) => eq([ix.combos[0][5].map((i) => ix.features[i]), ix.dataDate, ix.sources.spellbook], [["Infinite colored mana"], "2026-12-08", "2026-12-09T02:14:53+00:00"])));
check("build: the built index works in the engine end to end", () => withBuilt((ix) => { const r = BE.estimate({ cards: ["Dramatic Reversal", "Isochron Scepter", "Fire"], commanders: ["Kykar, Wind's Fury"] }, ix); return eq([r.bracket, r.comboCount, r.unknownCards], [4, 1, 0]); }));

// ───────── data: refresh rules on a fake network ─────────
function fakeNet({ failSpellbook = false, variants = SB_VARIANTS, cards = SC_CARDS } = {}) {
  const calls = [];
  const gz = (s) => zlib.gzipSync(Buffer.from(s));
  const files = {
    "https://api.scryfall.com/bulk-data/oracle-cards?format=json": JSON.stringify({ updated_at: "2026-12-08T22:02:03+00:00", jsonl_download_uri: "https://data.example/oracle-cards.jsonl.gz" }),
    "https://api.scryfall.com/bulk-data/oracle-tags?format=json": JSON.stringify({ updated_at: "2026-12-08T22:00:31+00:00", jsonl_download_uri: "https://data.example/oracle-tags.jsonl.gz" }),
    "https://data.example/oracle-cards.jsonl.gz": gz(cards.map((c) => JSON.stringify(c)).join("\n")),
    "https://data.example/oracle-tags.jsonl.gz": gz(SC_TAGS.map((c) => JSON.stringify(c)).join("\n")),
    [BD.SOURCES.spellbook]: gz(JSON.stringify({ timestamp: "2026-12-09T02:14:53+00:00", version: "7.4.4", variants, aliases: [{ id: "x", variant: null }] })),
  };
  const f = async (url, opts) => {
    calls.push({ url, headers: (opts && opts.headers) || {} });
    if (failSpellbook && url === BD.SOURCES.spellbook) return { ok: false, status: 503 };
    const body = files[url];
    if (body === undefined) return { ok: false, status: 404 };
    return { ok: true, status: 200, json: async () => JSON.parse(body), body: Readable.from([Buffer.isBuffer(body) ? body : Buffer.from(body)]) };
  };
  return { f, calls };
}
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "bracket-test-"));
check("refresh: builds and writes the index; every request named, JSON asked; Scryfall calls spaced", async () => {
  const dir = tmpDir(), net = fakeNet(), sleeps = [];
  const r = await BD.refresh({ dir, fetch: net.f, now: () => 1e12, sleep: async (ms) => { sleeps.push(ms); }, allowSmall: true });
  const ix = BD.loadIndex(dir);
  const named = net.calls.every((c) => /^mtg-tts-bracket\//.test(c.headers["User-Agent"]) && /application\/json/.test(c.headers.Accept));
  return eq([r.ok, !!ix, ix && ix.counts.combos, named, net.calls.length, sleeps.filter((s) => s >= 50).length >= 2], [true, true, 4, true, 5, true]);
});
check("refresh: under a day old -> skipped, no request", async () => {
  const dir = tmpDir(), net = fakeNet();
  await BD.refresh({ dir, fetch: net.f, now: () => 1e12, sleep: async () => {}, allowSmall: true });
  const n = net.calls.length;
  const r = await BD.refresh({ dir, fetch: net.f, now: () => 1e12 + BD.DAY_MS - 1000, sleep: async () => {}, allowSmall: true });
  const r2 = await BD.refresh({ dir, fetch: net.f, now: () => 1e12 + BD.DAY_MS + 1000, sleep: async () => {}, allowSmall: true });
  return eq([r.skipped, net.calls.length > n, r2.ok, !r2.skipped], ["fresh", true, true, true]) === true && net.calls.length === n * 2 ? true : `skip ${r.skipped}, calls ${net.calls.length} vs ${n}`;
});
check("refresh: a failed download keeps the last good index; retried after an hour, not before", async () => {
  const dir = tmpDir();
  await BD.refresh({ dir, fetch: fakeNet().f, now: () => 1e12, sleep: async () => {}, allowSmall: true });
  const before = fs.readFileSync(path.join(dir, BD.INDEX_FILE), "utf8");
  const bad = fakeNet({ failSpellbook: true });
  const t1 = 1e12 + BD.DAY_MS + 1;
  const r = await BD.refresh({ dir, fetch: bad.f, now: () => t1, sleep: async () => {}, allowSmall: true });
  const after = fs.readFileSync(path.join(dir, BD.INDEX_FILE), "utf8");
  const soon = await BD.refresh({ dir, fetch: bad.f, now: () => t1 + 60000, sleep: async () => {}, allowSmall: true });
  const later = await BD.refresh({ dir, fetch: fakeNet().f, now: () => t1 + BD.RETRY_MS + 1, sleep: async () => {}, allowSmall: true });
  return eq([r.ok, /503/.test(r.error), before === after, fs.existsSync(path.join(dir, BD.INDEX_FILE + ".tmp")), soon.skipped, later.ok && !later.skipped], [false, true, true, false, "retry later", true]);
});
check("port drift: none at or under 0.5% off, or with no combos; a warning just over it", () => {
  const at = BD.portDrift({ tagMatch: 995, tagMismatch: 5 }), over = BD.portDrift({ tagMatch: 994, tagMismatch: 6 });
  const today = BD.portDrift({ tagMatch: 124193, tagMismatch: 29 }), none = BD.portDrift({ tagMatch: 0, tagMismatch: 0 }), allOff = BD.portDrift({ tagMismatch: 3 });
  return eq([at, /^6 of 1000 combos \(0\.60%\)/.test(over || ""), today, none, /^3 of 3 combos \(100\.00%\)/.test(allOff || "")], [null, true, null, null, true]);
});
check("port drift: a refresh whose dump tags disagree with our port warns, records it, and keeps the index", async () => {
  const dir = tmpDir(), logs = [];
  const flipped = SB_VARIANTS.map((v) => (v.id === "v-early" ? { ...v, bracketTag: "E" } : v));
  const r = await BD.refresh({ dir, fetch: fakeNet({ variants: flipped }).f, now: () => 1e12, sleep: async () => {}, allowSmall: true, log: (m) => logs.push(m) });
  const st = JSON.parse(fs.readFileSync(path.join(dir, "refresh-state.json"), "utf8"));
  const dir2 = tmpDir();
  const clean = await BD.refresh({ dir: dir2, fetch: fakeNet().f, now: () => 1e12, sleep: async () => {}, allowSmall: true });
  const st2 = JSON.parse(fs.readFileSync(path.join(dir2, "refresh-state.json"), "utf8"));
  return eq([r.ok, /^1 of 4 combos/.test(r.portDrift || ""), st.portDrift === r.portDrift, logs.some((l) => /warning: 1 of 4 combos/.test(l)), !!BD.loadIndex(dir), clean.portDrift, st2.portDrift],
    [true, true, true, true, true, null, null]);
});
check("refresh: logs the Game Changer count, a warning unless it is WotC's 59", () => eq([58, 59, 60].map((n) => BD.gameChangerCheck({ gameChangers: n })), [
  "bracket data: warning: game changers: 58, WotC's list has 59 (Scryfall not caught up, or a newer WotC update: check bridge/bracket-data.js GC_EXPECTED)",
  "bracket data: game changers: 59",
  "bracket data: warning: game changers: 60, WotC's list has 59 (Scryfall not caught up, or a newer WotC update: check bridge/bracket-data.js GC_EXPECTED)"]));
check("refresh: the Game Changer line is in the refresh's log", async () => {
  const dir = tmpDir(), logs = [];
  await BD.refresh({ dir, fetch: fakeNet().f, now: () => 1e12, sleep: async () => {}, allowSmall: true, log: (m) => logs.push(m) });
  return logs.includes("bracket data: warning: game changers: 5, WotC's list has 59 (Scryfall not caught up, or a newer WotC update: check bridge/bracket-data.js GC_EXPECTED)") || logs.join(" | ");
});
check("refresh: the override is used while Scryfall disagrees, retires itself once it agrees, and never comes back", async () => {
  const dir = tmpDir(), logs = [];
  const stOf = () => JSON.parse(fs.readFileSync(path.join(dir, "refresh-state.json"), "utf8"));
  const run = (cardsIn, t) => BD.refresh({ dir, force: true, fetch: fakeNet({ cards: cardsIn }).f, now: () => t, sleep: async () => {}, allowSmall: true, log: (m) => logs.push(m) });
  await run(SC_CARDS, 1e12);
  const lag = [logs.includes("bracket data: game changers: override in use (3 cards differ from Scryfall: Biorhythm, Entomb, Griselbrand)"), stOf().gcOverrideRetired, !!(BD.loadIndex(dir).cards.Entomb & F.GC)];
  // Scryfall catches up
  const caughtUp = SC_CARDS.map((c) => c.name === "Griselbrand" ? { ...c, game_changer: true, legalities: { commander: "legal" } } : c.name === "Biorhythm" ? { ...c, game_changer: false } : c.name === "Entomb" ? { ...c, game_changer: true } : c);
  await run(caughtUp, 1e12 + 1000);
  const agreed = [logs.includes("bracket data: game changers: override no longer needed (Scryfall agrees); retired"), stOf().gcOverrideRetired];
  // a later WotC change (Entomb off the list) read from Scryfall is not overridden
  const n = logs.length;
  await run(caughtUp.map((c) => c.name === "Entomb" ? { ...c, game_changer: false } : c), 1e12 + 2000);
  const later = [!!(BD.loadIndex(dir).cards.Entomb & F.GC), BD.loadIndex(dir).override, logs.slice(n).some((l) => /override/.test(l)), stOf().gcOverrideRetired];
  return eq([lag, agreed, later], [[true, null, true], [true, "2001-09-09"], [false, null, false, "2001-09-09"]]);
});
check("refresh: an index built under older rules is rebuilt now, not after the day", async () => {
  const dir = tmpDir(), net = fakeNet();
  await BD.refresh({ dir, fetch: net.f, now: () => 1e12, sleep: async () => {}, allowSmall: true });
  const stFile = path.join(dir, "refresh-state.json");
  const st = JSON.parse(fs.readFileSync(stFile, "utf8")), firstRules = st.rules;
  const same = await BD.refresh({ dir, fetch: net.f, now: () => 1e12 + 1000, sleep: async () => {}, allowSmall: true });
  fs.writeFileSync(stFile, JSON.stringify({ ...st, rules: BD.INDEX_RULES - 1 }));
  const older = await BD.refresh({ dir, fetch: net.f, now: () => 1e12 + 2000, sleep: async () => {}, allowSmall: true });
  delete st.rules; fs.writeFileSync(stFile, JSON.stringify(st));
  const none = await BD.refresh({ dir, fetch: net.f, now: () => 1e12 + 3000, sleep: async () => {}, allowSmall: true });
  return eq([firstRules, same.skipped, older.ok && !older.skipped, none.ok && !none.skipped, JSON.parse(fs.readFileSync(stFile, "utf8")).rules], [BD.INDEX_RULES, "fresh", true, true, BD.INDEX_RULES]);
});
check("refresh: a short download is refused (too few cards)", async () => {
  const dir = tmpDir();
  const r = await BD.refresh({ dir, fetch: fakeNet().f, now: () => 1e12, sleep: async () => {} });
  return eq([r.ok, /only \d+ cards/.test(r.error || ""), fs.existsSync(path.join(dir, BD.INDEX_FILE))], [false, true, false]);
});
check("refresh: a wrong-format index file is not loaded", () => { const dir = tmpDir(); fs.writeFileSync(path.join(dir, BD.INDEX_FILE), JSON.stringify({ format: "x", version: 1 })); return eq(BD.loadIndex(dir), null); });

// ───────── live (optional): the host's real index on repo decks ─────────
async function live() {
  if (process.env.LIVE === "0") { console.log("skip live: LIVE=0"); return; }
  const dir = BD.defaultDir();
  const t0 = process.hrtime.bigint();
  const ix = BD.loadIndex(dir);
  const loadMs = Number(process.hrtime.bigint() - t0) / 1e6;
  if (!ix) { console.log(`skip live: no index in ${dir} (node tools/bracket-check.js --refresh)`); return; }
  console.log(`live: index ${ix.dataDate}, ${ix.counts.combos} combos, ${ix.counts.names} names, loaded in ${loadMs.toFixed(0)} ms, RSS ${(process.memoryUsage().rss / 1e6).toFixed(0)} MB`);
  const deckDir = path.join(__dirname, "..", "decks");
  // the fullest real lists first (the user's deck, the rebuilt playgroup decks, then the biggest test piles)
  const files = ["kykar_winds_fury.json", "miles_spider_verse_commander.json", "rebuilt_mairsil.json", "rebuilt_niv.json", "ai_gap_creatures.json", "test_mechanics_hand.json"].filter((f) => fs.existsSync(path.join(deckDir, f)));
  for (const f of files) {
    const d = BE.parseDeckText(fs.readFileSync(path.join(deckDir, f), "utf8"));
    const t = process.hrtime.bigint();
    const r = BE.estimate(d, ix);
    const ms = Number(process.hrtime.bigint() - t) / 1e6;
    console.log(`live: ${f}: bracket ${r.label} (${r.spellbookTag}), ${r.comboCount} combos, ${r.unknownCards} unknown, ${ms.toFixed(1)} ms; ${r.reasons.filter((x) => !x.info).map((x) => x.kind).join(", ") || "no triggers"}`);
  }
  check("live: the GC set is Scryfall's (59 on 2026-12-14, 40-80 accepted)", () => ix.counts.gameChangers >= 40 && ix.counts.gameChangers <= 80 ? true : `${ix.counts.gameChangers}`);
  // a Kykar list of 2026-12-14 (tests/fixtures/bracket/kykar-flow-2026-12-14.txt): one vote extra turn (Expropriate),
  // Arcane Bombardment and four recur sources: WotC's update makes it 4
  const kykar = BE.parseDeckText(fs.readFileSync(path.join(__dirname, "fixtures", "bracket", "kykar-flow-2026-12-14.txt"), "utf8"));
  const kr = BE.estimate(kykar, ix);
  console.log(`live: Kykar Flow: bracket ${kr.label}, Spellbook ${kr.spellbookTag}\n${kr.reasons.map((x) => `    ${x.info ? "i" : "-"} ${x.kind}: ${x.detail} — ${x.cards.join(", ")}`).join("\n")}`);
  if (!ix.rules || ix.rules < BD.INDEX_RULES) console.log("skip live Kykar: the index was built under older rules (no vote flag); the next refresh rebuilds it");
  else check("live: Kykar Flow reads 4 from Expropriate with Arcane Bombardment and the recur sources", () => eq([kr.bracket, (reason(kr, "extraTurnChain") || {}).detail, (reason(kr, "extraTurnsForOthers") || {}).cards],
    [4, "extra turns recurred: Expropriate with Arcane Bombardment, Jin-Gitaxias, Reiterate, Snapcaster Mage, Stormchaser's Talent (brackets 1-3 allow one extra turn, not recurred)", ["Perch Protection"]]));
  check("live: Thassa's Oracle + Demonic Consultation reads 4", () => eq(BE.estimate({ cards: ["Thassa's Oracle", "Demonic Consultation", "Island"], commanders: [] }, ix).bracket, 4));
}

Promise.all(pending).then(live).then(() => Promise.all(pending)).then(() => {
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
});
