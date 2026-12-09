// Bracket engine (docs/bracket-engine-spec.md): the Commander bracket a deck's cards put it in, with the reasons.
// Pure: estimate(deck, index) reads only its arguments (the index comes from bridge/bracket-data.js).
//   estimate({ cards: ["Sol Ring", { name: "Island", count: 30 }], commanders: ["Kykar, Wind's Fury"] }, index)
//     -> { bracket: 2|3|4|null, orLower, cedhByIntent, label, floor, tag, spellbookTag, spellbookBracket, officialFloor,
//          reasons: [{ kind, cards, detail, bracket, info?, warning?, comboId? }], comboCount, dataDate, unknownCards }
// commanders: an array (empty = no commander) or null/undefined (unknown: Spellbook's unknownCommanders mode).
//
// The ladder is a port of Commander Spellbook's estimate_bracket (backend/spellbook/models/variant.py and
// views/estimate_bracket.py, SpaceCowMedia/commander-spellbook-backend, MIT, Copyright (c) 2023 Commander-Spellbook):
// first match of B (banned), R (Ruthless), S (Spicy), P (Powerful), O (Oddball), C (Core), E (Exhibition). Its letter
// maps to WotC's brackets (R 4, S/P 3, O/C 2, E 1), then WotC's card rules can only raise it: Game Changers 1-3 -> 3,
// 4+ -> 4; mass land denial -> 4; a two-card combo -> 3 (none in brackets 1-2), an early one -> 4.
// House rules on extra turns (the table's, 2026-12-09; they replace Spellbook's "2+ extra-turn cards -> R" for the
// bracket, while spellbookTag still reports Spellbook's own letter): a card whose extra turn goes to someone else (a
// gift, a vote) is not the deck's; one-shot extra-turn cards, any number, give 2 (not bracket 1) and never more; one
// that a repeat engine can chain (Arcane Bombardment copying Time Warp) gives 3 with a warning; only an infinite-turns
// combo gives 4. Bracket 5 is never given (cEDH is intent); 1 vs 2 is intent too, so a deck the cards allow in 1 reads
// "2 or lower" (bracket 2, orLower).
const { normName, slashes, frontFace } = require("./legality.js");

const F = { GC: 1, MLD: 2, ET: 4, BANNED: 8, NOT_LEGAL: 16, COMMANDER: 32, TUTOR: 64, ET_OTHER: 128, SPELL: 256 };
// Permanents that recast or copy instants and sorceries turn after turn, so an extra-turn spell can come back every
// turn. Hand-picked (docs/bracket-engine-spec.md §1.2): one-shot recasters (Mizzix's Mastery, Snapcaster Mage) are not.
const CHAIN_ENGINES = new Set(["Arcane Bombardment", "Narset, Enlightened Exile", "Kess, Dissident Mage", "Lier, Disciple of the Drowned",
  "Lithoform Engine", "Primal Amulet // Primal Wellspring", "Swarm Intelligence", "Riku of Two Reflections", "Thousand-Year Storm",
  "Dreadhorde Arcanist"]);
const C = { RELEVANT: 1, BORDERLINE: 2, NOTABLE: 4, INACCURATE: 8, MLD: 16, ET: 32, LOCK: 64, SKIP: 128, CTRL_ALL: 256, CTRL_SOME: 512 };
const P = { LIBRARY: 1, COMMAND_ZONE: 2, MUST_BE_COMMANDER: 4 };
const TAG_BRACKET = { R: 4, S: 3, P: 3, O: 2, C: 2, E: 1, B: null };
const TAG_NAME = { R: "Ruthless", S: "Spicy", P: "Powerful", O: "Oddball", C: "Core", E: "Exhibition", B: "Banned" };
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

// Spellbook's ladder. cards: [{ flags, qty }]; ks: classified combos. house: the table's extra-turn rules (an extra
// turn for someone else isn't the deck's; no "2+ extra-turn cards -> R" rung); false: Spellbook's own, as ported.
function ladder(cards, ks, house = false) {
  const sum = (bit) => cards.reduce((s, c) => s + (c.flags & bit ? c.qty : 0), 0);
  const ownEt = (c) => (c.flags & F.ET) && !(house && (c.flags & F.ET_OTHER));
  if (cards.some((c) => c.flags & (F.BANNED | F.NOT_LEGAL))) return "B";
  if (sum(F.GC) > 3 || (!house && sum(F.ET) >= 2) || ks.some((k) => k.et) || cards.some((c) => c.flags & F.MLD) || ks.some((k) => k.mld)
    || ks.some((k) => k.ctrlAll) || ks.some((k) => k.speed >= 4 && k.relevant && k.definitely)) return "R";
  if (ks.some((k) => k.speed >= 4 && ((k.relevant && k.arguably) || (k.borderline && k.definitely)))
    || ks.some((k) => k.lock) || ks.some((k) => k.skip) || ks.some((k) => k.ctrlSome)) return "S";
  if (ks.some((k) => k.speed >= 3 && k.relevant && k.definitely) || cards.some((c) => c.flags & F.GC)) return "P";
  if (ks.some((k) => k.speed >= 3 && k.borderline && k.arguably)) return "O";
  if (cards.some(ownEt) || ks.some((k) => k.speed >= 2 && k.relevant && k.definitely)) return "C";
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
  const tag = ladder(cards, ks, true); // the bracket's: Spellbook's ladder under the house extra-turn rules

  // WotC's card rules, as a floor under the letter
  const gc = named(F.GC), mld = named(F.MLD), banned = named(F.BANNED), notLegal = named(F.NOT_LEGAL), tutors = named(F.TUTOR);
  const et = cards.filter((c) => (c.flags & F.ET) && !(c.flags & F.ET_OTHER)), etOthers = cards.filter((c) => (c.flags & F.ET) && (c.flags & F.ET_OTHER));
  const nGc = qtyOf(gc), nEt = qtyOf(et);
  // an extra-turn spell a repeat engine in the deck can bring back every turn
  const engines = cards.filter((c) => CHAIN_ENGINES.has(c.name));
  const chainable = engines.length ? et.filter((c) => c.flags & F.SPELL) : [];
  let official = 1;
  const raise = (b) => { if (b > official) official = b; };
  if (nGc >= 4) raise(4); else if (nGc >= 1) raise(3);
  if (mld.length) raise(4);
  if (chainable.length) raise(3);
  ks.forEach((k) => {
    if (k.mld || k.et) raise(4);
    if (k.relevant && k.definitely) raise(k.speed >= 4 ? 4 : 3);
  });

  // reasons
  const reasons = [];
  const names = (cs) => cs.map((c) => c.name);
  if (banned.length) reasons.push({ kind: "banned", cards: names(banned), detail: `${plural(banned.length, "card")} banned in Commander`, bracket: null });
  if (notLegal.length) reasons.push({ kind: "notLegal", cards: names(notLegal), detail: `${plural(notLegal.length, "card")} not legal in Commander`, bracket: null });
  if (nGc) reasons.push({ kind: "gameChanger", cards: names(gc), detail: `${plural(nGc, "Game Changer")} (bracket 3 allows up to 3)`, bracket: nGc > 3 ? 4 : 3 });
  if (mld.length) reasons.push({ kind: "massLandDenial", cards: names(mld), detail: "mass land denial (bracket 4 and up)", bracket: 4 });
  if (nEt) reasons.push({ kind: "extraTurns", cards: names(et), detail: `${plural(nEt, "one-shot extra-turn card")} (not bracket 1; one-shots alone never raise it further)`, bracket: 2 });
  if (chainable.length) reasons.push({ kind: "extraTurnChain", warning: true, cards: [...names(chainable), ...names(engines)],
    detail: `warning: ${list(names(chainable))} can chain with ${list(names(engines))} (bracket 3; only an infinite-turns combo is 4)`, bracket: 3 });
  if (etOthers.length) reasons.push({ kind: "extraTurnsForOthers", cards: names(etOthers), detail: `extra turns that go to someone else (a gift or a vote): not this deck's`, bracket: null, info: true });
  const comboReasons = [];
  found.forEach((combo, i) => {
    const k = ks[i];
    const rung = comboRung(k);
    const results = (combo[5] || []).map((fi) => index.features[fi]).filter(Boolean);
    const cardsOf = combo[4].map(([pi]) => index.comboCards[pi]);
    const speedWord = k.speed >= 4 ? "fast" : k.speed === 3 ? "mid-speed" : "slow";
    const what = `${results.length ? results.join(", ") : "a combo"} (mana value needed ${combo[2]}, ${speedWord})`;
    const base = { cards: cardsOf, comboId: combo[0] };
    if (k.mld) comboReasons.push({ kind: "massLandDenialCombo", ...base, detail: `combo: ${what}`, bracket: 4 });
    else if (k.et) comboReasons.push({ kind: "extraTurnCombo", ...base, detail: `combo: ${what}`, bracket: 4 });
    else if (k.ctrlAll) comboReasons.push({ kind: "controlOpponentsCombo", ...base, detail: `controls all opponents: ${what}`, bracket: 4 });
    else if (k.relevant && k.definitely) comboReasons.push({ kind: "twoCardCombo", ...base, detail: `two-card combo: ${what}`
      + (k.speed < 4 && TAG_BRACKET[rung] < 3 ? `; Spellbook says ${TAG_NAME[rung]}, WotC allows no two-card combo below bracket 3` : ""), bracket: k.speed >= 4 ? 4 : 3 });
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
  const cedhByIntent = bracket === 4;
  const label = bracket === null ? "not Commander-legal" : orLower ? "2 or lower" : cedhByIntent ? "4 (5 is intent)" : String(bracket);
  return {
    bracket, orLower, cedhByIntent, label, floor,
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

module.exports = { CHAIN_ENGINES, estimate, estimateVariantTag, classify, ladder, comboRung, speedOf, parseDeckText, prepare, resolveName, F, C, P, TAG_BRACKET, TAG_NAME };
