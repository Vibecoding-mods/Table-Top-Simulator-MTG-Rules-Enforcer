// Bracket engine (docs/bracket-engine-spec.md): the Commander bracket a deck's cards put it in, with the reasons.
// Pure: estimate(deck, index) reads only its arguments (the index comes from bridge/bracket-data.js).
//   estimate({ cards: ["Sol Ring", { name: "Island", count: 30 }], commanders: ["Kykar, Wind's Fury"] }, index)
//     -> { bracket: 2|3|4|5|null, orLower, label, floor, tag, spellbookTag, spellbookBracket, officialFloor,
//          reasons: [{ kind, cards, detail, bracket, info?, shown?, comboId? }], comboCount, dataDate, unknownCards }
//     shown (gameChanger only): the cards with WotC's category, "Demonic Tutor (Tutor)"
// commanders: an array (empty = no commander) or null/undefined (unknown: Spellbook's unknownCommanders mode).
//
// The ladder is a port of Commander Spellbook's estimate_bracket (backend/spellbook/models/variant.py and
// views/estimate_bracket.py, SpaceCowMedia/commander-spellbook-backend, MIT, Copyright (c) 2023 Commander-Spellbook):
// first match of B (banned), R (Ruthless), S (Spicy), P (Powerful), O (Oddball), C (Core), E (Exhibition). Its letter
// maps to WotC's brackets (R 4, S/P 3, O/C 2, E 1), then WotC's card rules of 2026-12-14 can only raise it (spec
// §1.2): Game Changers G and permanent-fast-mana ones M: G 1-3 and M 0 -> 3, G 4-6 or M 1-3 -> 4, G > 6 or M > 3 -> 5;
// mass land denial -> 5; a relevant definitely-two-card combo (any speed) or a definitely-two-card lock -> 4; extra
// turns: one of the deck's own sets nothing, 2+ -> 4, one instant or sorcery with a repeat engine (one CHAIN_ENGINES
// card, or 2+ RECUR_SOURCES) -> 4, one ET_REPEATS permanent -> 4, an infinite-turns combo -> 4; an ET_UNLIKELY
// planeswalker (an ultimate only) never counts. A card whose extra turn goes to someone else (a gift,
// a turn only an opponent takes) isn't the deck's; a vote is. Spellbook's own extra-turn rungs are left out of the
// bracket's ladder (spellbookTag still reports Spellbook's own letter). 1 vs 2 is intent, so a deck the cards allow in
// 1 reads "2 or lower" (bracket 2, orLower).
const { normName, slashes, frontFace } = require("./legality.js");

const F = { GC: 1, MLD: 2, ET: 4, BANNED: 8, NOT_LEGAL: 16, COMMANDER: 32, TUTOR: 64, ET_OTHER: 128, SPELL: 256, ET_VOTE: 512, FAST_MANA: 1024 };
// Permanents that recast or copy instants and sorceries turn after turn, so an extra-turn spell can come back every
// turn: one is enough to chain one. Hand-picked (docs/bracket-engine-spec.md §1.2.1).
const CHAIN_ENGINES = new Set(["Arcane Bombardment", "Narset, Enlightened Exile", "Kess, Dissident Mage", "Lier, Disciple of the Drowned",
  "Lithoform Engine", "Primal Amulet // Primal Wellspring", "Swarm Intelligence", "Riku of Two Reflections", "Thousand-Year Storm",
  "Dreadhorde Arcanist"]);
// Cards that bring an instant or sorcery back or copy it again ("a lot of ways to recur instants and sorceries", WotC
// 2026-12-14): two or more of them recur an extra-turn spell as an engine does; one alone doesn't (spec §1.2.1)
const RECUR_SOURCES = new Set(["Reiterate", "Jin-Gitaxias, Progress Tyrant", "Snapcaster Mage", "Mizzix's Mastery", "Stormchaser's Talent"]);
// Extra-turn permanents that give a turn again and again on their own: one is already "more than one intended extra
// turn" (spec §4b G1), so one puts the deck at 4. Hand-picked 2026-12-14 from the index's 31 non-spell extra-turn
// cards; left out: one-shots (Lost Isle Calling, Search the City, Timestream Navigator, ...), cards that need other
// pieces every time (Time Sieve, Ichormoon Gauntlet, Wormfang Manta), and Magosi, the Waterveil and Aetherflux Car.
const ET_REPEATS = new Set(["Medomai the Ageless", "Sage of Hours", "Magistrate's Scepter", "Time Vault", "Wanderwine Prophets", "Lighthouse Chronologist",
  "Teferi, Master of Time"]);
// Planeswalkers whose only extra turn is an ultimate few games reach ("Ral Zarek on his own? Sure", WotC 2026-12-14):
// never counted toward the 2+ extra-turn rule and set no floor; listed as information (spec §4b G1, 2026-12-14)
const ET_UNLIKELY = new Set(["Ral Zarek", "Mu Yanling", "Teferi, Timebender"]);
const C = { RELEVANT: 1, BORDERLINE: 2, NOTABLE: 4, INACCURATE: 8, MLD: 16, ET: 32, LOCK: 64, SKIP: 128, CTRL_ALL: 256, CTRL_SOME: 512 };
const P = { LIBRARY: 1, COMMAND_ZONE: 2, MUST_BE_COMMANDER: 4 };
const TAG_BRACKET = { R: 4, S: 3, P: 3, O: 2, C: 2, E: 1, B: null };
const TAG_NAME = { R: "Ruthless", S: "Spicy", P: "Powerful", O: "Oddball", C: "Core", E: "Exhibition", B: "Banned" };
// WotC's Game Changer categories (bracket-data.js GC_CATEGORY_LISTS), as the index stores them
const GC_CATEGORY_NAME = { D: "Disruption", T: "Tutor", R: "Resource Advantage", F: "Permanent Fast Mana", C: "Combo Piece" };
// WotC's names for the brackets (2026-12-14)
const BRACKET_NAME = { 1: "Exhibition", 2: "Battlecruiser", 3: "Clash", 4: "High Power", 5: "Unlimited" };
const MAX_COMBO_REASONS = 12;

// Spellbook's speed: from the mana value a combo needs; one step faster when that figure isn't an accurate minimum
function speedOf(mv, bits) {
  let speed = mv === 0 ? 5 : mv <= 4 ? 4 : mv <= 6 ? 3 : mv <= 8 ? 2 : 1;
  if (bits & C.INACCURATE) speed += 1;
  return speed;
}

// One combo, as Spellbook's estimate_bracket classifies it. commanders: Set of card idx (known) or null (unknown);
// isCommander(idx): whether the card could be a commander (only read when commanders are unknown).
function classify(combo, commanders, isCommander) {
  const [, , mv, bits, pieces] = combo;
  const relevant = !!(bits & C.RELEVANT);
  const borderline = !!(bits & C.BORDERLINE);
  let sure = 0;
  let arguable = (bits & C.NOTABLE ? 1 : 0) + (borderline ? 0 : 1);
  for (const [idx, qty, pb] of pieces) {
    if (pb & P.LIBRARY) continue;
    if ((commanders !== null && commanders.has(idx)) || (commanders === null && (pb & P.MUST_BE_COMMANDER))) continue;
    if (commanders === null && isCommander(idx)) arguable += qty;
    else sure += qty;
  }
  return {
    relevant, borderline,
    definitely: sure + arguable <= 2,
    arguably: sure <= 2 && sure + arguable <= 3,
    speed: speedOf(mv, bits),
    mld: !!(bits & C.MLD), et: !!(bits & C.ET), lock: !!(bits & C.LOCK), skip: !!(bits & C.SKIP),
    ctrlAll: !!(bits & C.CTRL_ALL), ctrlSome: !!(bits & C.CTRL_SOME),
  };
}

// The rung one classified combo reaches on its own (the ladder below is the deck's, over all of them)
function comboRung(k) {
  if (k.et || k.mld || k.ctrlAll || (k.speed >= 4 && k.relevant && k.definitely)) return "R";
  if ((k.speed >= 4 && ((k.relevant && k.arguably) || (k.borderline && k.definitely))) || k.lock || k.skip || k.ctrlSome) return "S";
  if (k.speed >= 3 && k.relevant && k.definitely) return "P";
  if (k.speed >= 3 && k.borderline && k.arguably) return "O";
  if (k.speed >= 2 && k.relevant && k.definitely) return "C";
  return "E";
}

// Spellbook's ladder. cards: [{ flags, qty }]; ks: classified combos. house: the bracket's ladder, without Spellbook's
// extra-turn-card rungs ("2+ -> R", "any -> C": WotC's 2026-12-14 extra-turn rules replace them in estimate); false:
// Spellbook's own, as ported.
function ladder(cards, ks, house = false) {
  const sum = (bit) => cards.reduce((s, c) => s + (c.flags & bit ? c.qty : 0), 0);
  if (cards.some((c) => c.flags & (F.BANNED | F.NOT_LEGAL))) return "B";
  if (sum(F.GC) > 3 || (!house && sum(F.ET) >= 2) || ks.some((k) => k.et) || cards.some((c) => c.flags & F.MLD) || ks.some((k) => k.mld)
    || ks.some((k) => k.ctrlAll) || ks.some((k) => k.speed >= 4 && k.relevant && k.definitely)) return "R";
  if (ks.some((k) => k.speed >= 4 && ((k.relevant && k.arguably) || (k.borderline && k.definitely)))
    || ks.some((k) => k.lock) || ks.some((k) => k.skip) || ks.some((k) => k.ctrlSome)) return "S";
  if (ks.some((k) => k.speed >= 3 && k.relevant && k.definitely) || cards.some((c) => c.flags & F.GC)) return "P";
  if (ks.some((k) => k.speed >= 3 && k.borderline && k.arguably)) return "O";
  if ((!house && sum(F.ET) >= 1) || ks.some((k) => k.speed >= 2 && k.relevant && k.definitely)) return "C";
  return "E";
}

// A combo alone (what the dump's bracketTag is): commanders unknown, its own cards. Used by bracket-data.js.
function estimateVariantTag(combo, pieceFlags) {
  const cards = combo[4].map((p, i) => ({ flags: pieceFlags[i] || 0, qty: p[1] }));
  const flagOf = new Map(combo[4].map((p, i) => [p[0], pieceFlags[i] || 0]));
  return ladder(cards, [classify(combo, null, (idx) => !!((flagOf.get(idx) || 0) & F.COMMANDER))]);
}

// ───── per-index lookup tables, built once ─────
const prepared = new WeakMap();
function prepare(index) {
  let p = prepared.get(index);
  if (p) return p;
  const byNorm = new Map();
  for (const name of Object.keys(index.cards || {})) byNorm.set(normName(name), name);
  for (const [face, name] of Object.entries(index.faces || {})) if (!byNorm.has(face)) byNorm.set(face, name);
  for (const name of Object.keys(index.cards || {})) { const f = normName(frontFace(name)); if (!byNorm.has(f)) byNorm.set(f, name); }
  const comboIdx = new Map((index.comboCards || []).map((n, i) => [n, i]));
  const byCard = (index.comboCards || []).map(() => []);
  (index.combos || []).forEach((c, ci) => { for (const [idx] of c[4]) if (byCard[idx] && byCard[idx][byCard[idx].length - 1] !== ci) byCard[idx].push(ci); });
  p = { byNorm, comboIdx, byCard };
  prepared.set(index, p);
  return p;
}

function resolveName(p, raw) {
  const s = String(raw || "").trim();
  if (!s) return null;
  for (const k of [normName(s), normName(slashes(s)), normName(frontFace(slashes(s)))]) { const hit = p.byNorm.get(k); if (hit) return hit; }
  return null;
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many || one + "s"}`;
const list = (names) => names.join(", ");
// a card's name as a reason's words say it: the front face, a legend's name before its comma ("Jin-Gitaxias")
const shortName = (name) => frontFace(name).split(", ")[0];
// "N Game Changers": the cap the count breaks (bracket 3's 3, bracket 4's 6)
const gcCap = (n) => (n > 6 ? "bracket 4 allows up to 6" : "bracket 3 allows up to 3");

function estimate(deck, index) {
  if (!index || !index.cards) return { bracket: null, error: "no bracket data", reasons: [], comboCount: 0, dataDate: null };
  const p = prepare(index);
  const counts = new Map(); // canonical name -> quantity
  const unknown = [];
  const add = (entry, isCommander) => {
    const name = typeof entry === "string" ? entry : entry && entry.name;
    const n = typeof entry === "string" ? 1 : Math.max(0, Math.floor(Number(entry && (entry.count ?? entry.quantity ?? 1)) || 0));
    if (!name || n < 1) return null;
    const canon = resolveName(p, name);
    if (!canon) { if (!unknown.includes(name)) unknown.push(name); return null; }
    // Spellbook's deck.cards is main ∪ commanders as multisets: a commander also listed in the main counts once
    counts.set(canon, isCommander ? Math.max(counts.get(canon) || 0, n) : (counts.get(canon) || 0) + n);
    return canon;
  };
  for (const e of deck.cards || []) add(e, false);
  const commanderNames = Array.isArray(deck.commanders) ? deck.commanders.map((c) => add(c, true)).filter(Boolean) : null;
  const commanderIdx = commanderNames === null ? null : new Set(commanderNames.map((n) => p.comboIdx.get(n)).filter((i) => i !== undefined));

  // cards
  const cards = [...counts].map(([name, qty]) => ({ name, qty, flags: index.cards[name] || 0 }));
  const named = (bit) => cards.filter((c) => c.flags & bit);
  const qtyOf = (cs) => cs.reduce((s, c) => s + c.qty, 0);

  // combos fully in the deck
  const seen = new Set(), found = [], excluded = [];
  for (const [name] of counts) {
    const idx = p.comboIdx.get(name);
    if (idx === undefined) continue;
    for (const ci of p.byCard[idx]) {
      if (seen.has(ci)) continue;
      seen.add(ci);
      const combo = index.combos[ci];
      if (!combo[4].every(([pi, q]) => (counts.get(index.comboCards[pi]) || 0) >= q)) continue;
      // a combo that needs another commander is only included by changing commanders
      if (commanderIdx !== null && combo[4].some(([pi, , pb]) => (pb & P.MUST_BE_COMMANDER) && !commanderIdx.has(pi))) { excluded.push(combo); continue; }
      found.push(combo);
    }
  }
  const isCommander = (idx) => !!((index.cards[index.comboCards[idx]] || 0) & F.COMMANDER);
  const ks = found.map((c) => classify(c, commanderIdx, isCommander));
  const spellbookTag = ladder(cards, ks); // Spellbook's own letter, for comparison
  const tag = ladder(cards, ks, true); // the bracket's: Spellbook's ladder without its extra-turn-card rungs

  // WotC's card rules (2026-12-14), as a floor under the letter
  const gc = named(F.GC), mld = named(F.MLD), banned = named(F.BANNED), notLegal = named(F.NOT_LEGAL), tutors = named(F.TUTOR);
  const fast = gc.filter((c) => c.flags & F.FAST_MANA);
  const etAll = cards.filter((c) => (c.flags & F.ET) && !(c.flags & F.ET_OTHER)), etOthers = cards.filter((c) => (c.flags & F.ET) && (c.flags & F.ET_OTHER));
  const et = etAll.filter((c) => !ET_UNLIKELY.has(c.name)), etUnlikely = etAll.filter((c) => ET_UNLIKELY.has(c.name));
  const repeats = cards.filter((c) => ET_REPEATS.has(c.name));
  const nGc = qtyOf(gc), nFast = qtyOf(fast), nEt = qtyOf(et);
  // (one source for the Game Changer and fast-mana floors: the floor and the reasons both read these)
  const gcFloor = nGc > 6 ? 5 : nGc > 3 ? 4 : nGc ? 3 : 1, fastFloor = nFast > 3 ? 5 : nFast ? 4 : 1;
  // an extra-turn spell the deck can bring back: one repeat engine, or two or more recur sources
  const engines = cards.filter((c) => CHAIN_ENGINES.has(c.name)), recurs = cards.filter((c) => RECUR_SOURCES.has(c.name));
  const chainable = engines.length || recurs.length >= 2 ? et.filter((c) => c.flags & F.SPELL) : [];
  let official = 1;
  const raise = (b) => { if (b > official) official = b; };
  raise(gcFloor);
  raise(fastFloor);
  if (mld.length) raise(5);
  if (nEt >= 2 || chainable.length || repeats.length) raise(4);
  ks.forEach((k) => {
    if (k.mld) raise(5);
    if (k.et || (k.relevant && k.definitely) || (k.lock && k.definitely)) raise(4);
  });

  // reasons
  const reasons = [];
  const names = (cs) => cs.map((c) => c.name);
  if (banned.length) reasons.push({ kind: "banned", cards: names(banned), detail: `${plural(banned.length, "card")} banned in Commander`, bracket: null });
  if (notLegal.length) reasons.push({ kind: "notLegal", cards: names(notLegal), detail: `${plural(notLegal.length, "card")} not legal in Commander`, bracket: null });
  // (shown: the names with WotC's category, "Demonic Tutor (Tutor)", when the index has them)
  const category = (n) => { const k = (index.gcCategories || {})[n]; return GC_CATEGORY_NAME[k] ? `${n} (${GC_CATEGORY_NAME[k]})` : n; };
  if (nGc) reasons.push({ kind: "gameChanger", cards: names(gc), shown: names(gc).map(category), detail: `${plural(nGc, "Game Changer")} (${gcCap(nGc)})`, bracket: gcFloor });
  if (nFast) reasons.push({ kind: "fastMana", cards: names(fast), detail: `${plural(nFast, "permanent fast mana Game Changer")} (bracket 3 allows none, bracket 4 up to 3)`, bracket: fastFloor });
  if (mld.length) reasons.push({ kind: "massLandDenial", cards: names(mld), detail: "mass land denial (bracket 5 only)", bracket: 5 });
  const votes = et.some((c) => c.flags & F.ET_VOTE) ? "; a vote's extra turn is the caster's" : "";
  if (nEt === 1) reasons.push({ kind: "extraTurns", cards: names(et), detail: `1 extra-turn card (brackets 1-3 allow one${votes})`, bracket: null, info: true });
  else if (nEt) reasons.push({ kind: "extraTurns", cards: names(et), detail: `${nEt} extra-turn cards (brackets 1-3 allow one${votes})`, bracket: 4 });
  if (chainable.length) {
    const repeat = [...engines, ...recurs];
    reasons.push({ kind: "extraTurnChain", cards: [...names(chainable), ...names(repeat)],
      detail: `extra turns recurred: ${list(names(chainable).map(shortName))} with ${list(names(repeat).map(shortName))} (brackets 1-3 allow one extra turn, not recurred)`, bracket: 4 });
  }
  if (repeats.length) reasons.push({ kind: "extraTurnRepeat", cards: names(repeats),
    detail: `${list(names(repeats).map(shortName))} ${repeats.length === 1 ? "gives" : "give"} extra turns again and again on ${repeats.length === 1 ? "its" : "their"} own (brackets 1-3 allow one extra turn)`, bracket: 4 });
  if (etUnlikely.length) reasons.push({ kind: "extraTurnsUnlikely", cards: names(etUnlikely), detail: "extra turns only from a planeswalker's ultimate: not counted", bracket: null, info: true });
  if (etOthers.length) reasons.push({ kind: "extraTurnsForOthers", cards: names(etOthers), detail: `extra turns that go to someone else (a gift, or a turn only an opponent takes): not this deck's`, bracket: null, info: true });
  const comboReasons = [];
  found.forEach((combo, i) => {
    const k = ks[i];
    const rung = comboRung(k);
    const results = (combo[5] || []).map((fi) => index.features[fi]).filter(Boolean);
    const cardsOf = combo[4].map(([pi]) => index.comboCards[pi]);
    // (the mana value needed is information: WotC's two-card rule has no speed)
    const what = `${results.length ? results.join(", ") : "a combo"} (mana value needed ${combo[2]})`;
    const base = { cards: cardsOf, comboId: combo[0] };
    if (k.mld) comboReasons.push({ kind: "massLandDenialCombo", ...base, detail: `mass land denial combo (bracket 5 only): ${what}`, bracket: 5 });
    else if (k.et) comboReasons.push({ kind: "extraTurnCombo", ...base, detail: `combo: ${what}`, bracket: 4 });
    else if (k.ctrlAll) comboReasons.push({ kind: "controlOpponentsCombo", ...base, detail: `controls all opponents: ${what}`, bracket: 4 });
    else if (k.relevant && k.definitely) comboReasons.push({ kind: "twoCardCombo", ...base, detail: `two-card combo: ${what}`
      + (TAG_BRACKET[rung] < 4 ? `; Spellbook says ${TAG_NAME[rung]}, WotC allows two-card combos from bracket 4` : ""), bracket: 4 });
    else if (k.lock && k.definitely) comboReasons.push({ kind: "lockCombo", ...base, detail: `two-card lock: ${what}`, bracket: 4 });
    else if (k.lock) comboReasons.push({ kind: "lockCombo", ...base, detail: `lock: ${what}`, bracket: 3 });
    else if (k.skip) comboReasons.push({ kind: "skipTurnsCombo", ...base, detail: `skips turns: ${what}`, bracket: 3 });
    else if (k.ctrlSome) comboReasons.push({ kind: "controlOpponentsCombo", ...base, detail: `controls opponents: ${what}`, bracket: 3 });
    else if (rung === "S") comboReasons.push({ kind: "twoCardCombo", ...base, detail: `arguably two-card combo: ${what}`, bracket: 3 });
    else if (rung === "O") comboReasons.push({ kind: "combo", ...base, detail: `arguably two-card combo: ${what}`, bracket: 2 });
  });
  comboReasons.sort((a, b) => b.bracket - a.bracket);
  reasons.push(...comboReasons.slice(0, MAX_COMBO_REASONS));
  if (comboReasons.length > MAX_COMBO_REASONS) reasons.push({ kind: "moreCombos", cards: [], detail: `and ${comboReasons.length - MAX_COMBO_REASONS} more`, bracket: comboReasons[MAX_COMBO_REASONS].bracket, info: true });
  if (tutors.length) reasons.push({ kind: "tutors", cards: names(tutors), detail: `${plural(tutors.length, "tutor")} (no longer limit a bracket since 2025-10-21)`, bracket: null, info: true });
  if (excluded.length) reasons.push({ kind: "needsCommander", cards: [...new Set(excluded.flatMap((c) => c[4].filter(([, , pb]) => pb & P.MUST_BE_COMMANDER).map(([pi]) => index.comboCards[pi])))],
    detail: `${plural(excluded.length, "combo")} left out: they need a card as the commander that isn't`, bracket: null, info: true });
  if (unknown.length) reasons.push({ kind: "unknownCards", cards: unknown.slice(0, 20), detail: `${plural(unknown.length, "name")} not found in the card data`, bracket: null, info: true });

  const spellbookBracket = TAG_BRACKET[spellbookTag];
  const floor = tag === "B" ? null : Math.max(TAG_BRACKET[tag], official);
  const bracket = floor === null ? null : Math.max(floor, 2);
  const orLower = floor === 1;
  const label = bracket === null ? "not Commander-legal" : orLower ? "2 or lower" : `${bracket} (${BRACKET_NAME[bracket]})`;
  return {
    bracket, orLower, label, floor,
    tag, spellbookTag, spellbookBracket, officialFloor: official,
    // what the cards alone would give without the banned ones (so a banned deck still reads something)
    ...(tag === "B" ? { bracketIfLegal: Math.max(2, Math.max(TAG_BRACKET[ladder(cards.filter((c) => !(c.flags & (F.BANNED | F.NOT_LEGAL))), ks, true)] || 1, official)) } : {}),
    reasons, comboCount: found.length, dataDate: index.dataDate || null, unknownCards: unknown.length,
  };
}

// The repo's deck JSON ({ commander, commanders?, cards: [{ name, count }] }) or a pasted list (Arena / Moxfield /
// plain "1 Sol Ring" lines; "Commander" or "Deck" section headers; "*CMDR*" marks) -> { cards, commanders }.
function parseDeckText(text) {
  const s = String(text || "").replace(/^﻿/, "");
  const trimmed = s.trim();
  if (trimmed.startsWith("{")) {
    const d = JSON.parse(trimmed);
    const cmd = Array.isArray(d.commanders) ? d.commanders : d.commander ? String(d.commander).split(/\s+\+\s+|\s*;\s*/) : null;
    const cards = (d.cards || d.mainboard || []).map((c) => (typeof c === "string" ? { name: c, count: 1 } : { name: c.name, count: c.count ?? c.quantity ?? 1 }));
    return { cards, commanders: cmd ? cmd.map((x) => (typeof x === "string" ? x : x.name)).filter(Boolean) : null };
  }
  const cards = [], commanders = [];
  let section = "deck", sawCommander = false;
  for (let line of s.split(/\r?\n/)) {
    line = line.trim();
    if (!line || line.startsWith("//") || line.startsWith("#")) continue; // a comment line ("Fire // Ice" keeps its slashes)
    const head = line.replace(/[:\[\]]/g, "").trim().toLowerCase();
    if (/^(commanders?|command zone)$/.test(head)) { section = "commander"; sawCommander = true; continue; }
    if (/^(deck|main|mainboard|main deck|companion)$/.test(head)) { section = "deck"; continue; }
    if (/^(sideboard|maybeboard|considering|tokens?)$/.test(head)) { section = "skip"; continue; }
    if (/^(about|name)\b/.test(head)) continue;
    if (section === "skip") continue;
    const m = /^(\d+)\s*x?\s+(.+)$/i.exec(line);
    let count = 1, name = line;
    if (m) { count = Number(m[1]); name = m[2]; }
    let isCmd = section === "commander";
    if (/\*CMDR\*/i.test(name)) { isCmd = true; sawCommander = true; }
    name = name.replace(/\*[A-Z]+\*/gi, "").replace(/\s+\([A-Z0-9]{2,6}\)(\s+\S+)?\s*$/i, "").replace(/\s+\[[^\]]*\]\s*$/, "").trim();
    if (!name) continue;
    if (isCmd) commanders.push(name);
    else cards.push({ name, count });
  }
  return { cards, commanders: sawCommander ? commanders : null };
}

module.exports = { CHAIN_ENGINES, RECUR_SOURCES, ET_REPEATS, ET_UNLIKELY, BRACKET_NAME, GC_CATEGORY_NAME, estimate, estimateVariantTag, classify, ladder, comboRung, speedOf, parseDeckText, prepare, resolveName, F, C, P, TAG_BRACKET, TAG_NAME };
