// The deck check per format (docs/format-banlist-spec.md §3, §5; piece B). Pure: the ban list data comes in as a status
// function (bridge/legality.js's loadLegality().status, piece A; or Forge's own Standard list), so this file reads no
// file and asks no network.
//
// FORMATS: the table's Format button, in its order (tools/engine-renderer.lua, piece C), one entry a key:
//   key, name (the button's word and the alert's), mode ("commander" | "standard": the game mode it plays, MODES in
//   bridge.js), shape ("commander": exactly 100 and singleton, problems; "casual": today's Commander warnings; "sixty":
//   60+, 15 sideboard, 4 copies), list (false: a Casual format, no ban list checked), restricted (null; "copy": one copy
//   of a restricted card, Vintage, Old School, Timeless; "commander": not as a commander, Duel Commander's use of it),
//   reason (§5.3's words for a card that isn't legal there).
const FORMATS = [
  { key: "casualcommander", name: "Casual Commander", mode: "commander", shape: "casual", list: false, restricted: null, reason: null },
  { key: "commander", name: "Commander", mode: "commander", shape: "commander", list: true, restricted: null, reason: "not a tournament card" },
  { key: "duel", name: "Duel Commander", mode: "commander", shape: "commander", list: true, restricted: "commander", reason: "not a tournament card" },
  { key: "paupercommander", name: "Pauper Commander", mode: "commander", shape: "commander", list: true, restricted: null, reason: "not printed at common", commanderNotChecked: true, uncommonCommander: true },
  { key: "predh", name: "PreDH", mode: "commander", shape: "commander", list: true, restricted: null, reason: "not from its sets" },
  { key: "casual60", name: "Casual 60-card", mode: "standard", shape: "sixty", list: false, restricted: null, reason: null },
  { key: "standard", name: "Standard", mode: "standard", shape: "sixty", list: true, restricted: null, reason: "not from its sets" },
  { key: "pioneer", name: "Pioneer", mode: "standard", shape: "sixty", list: true, restricted: null, reason: "not from its sets" },
  { key: "modern", name: "Modern", mode: "standard", shape: "sixty", list: true, restricted: null, reason: "not from its sets" },
  { key: "legacy", name: "Legacy", mode: "standard", shape: "sixty", list: true, restricted: null, reason: "not a tournament card" },
  { key: "vintage", name: "Vintage", mode: "standard", shape: "sixty", list: true, restricted: "copy", reason: "not a tournament card" },
  { key: "pauper", name: "Pauper", mode: "standard", shape: "sixty", list: true, restricted: null, reason: "not a common" },
  { key: "premodern", name: "Premodern", mode: "standard", shape: "sixty", list: true, restricted: null, reason: "not from its sets" },
  { key: "oldschool", name: "Old School", mode: "standard", shape: "sixty", list: true, restricted: "copy", reason: "not from its sets" },
  { key: "historic", name: "Historic", mode: "standard", shape: "sixty", list: true, restricted: null, reason: "not on MTG Arena" },
  { key: "timeless", name: "Timeless", mode: "standard", shape: "sixty", list: true, restricted: "copy", reason: "not on MTG Arena" },
  { key: "alchemy", name: "Alchemy", mode: "standard", shape: "sixty", list: true, restricted: null, reason: "not on MTG Arena" },
];
const DEFAULT_FORMAT = "casualcommander";
const BY_KEY = new Map(FORMATS.map((f) => [f.key, f]));
// a format key as sent or typed (" Modern"), or null
const formatKey = (x) => { const k = String(x ?? "").trim().toLowerCase().replace(/[\s_-]+/g, ""); return BY_KEY.has(k) ? k : null; };
const formatOf = (key) => BY_KEY.get(formatKey(key) || DEFAULT_FORMAT);
// the format's name in words ("Duel Commander"), the default's for an unknown key
const formatWords = (key) => formatOf(key).name;
// §5.3's reason for a card not legal in the format ("not from its sets"), or null for a Casual format
const notLegalReason = (key) => formatOf(key).reason;

const few = (list) => `${list.slice(0, 8).join(", ")}${list.length > 8 ? `, and ${list.length - 8} more` : ""}`;
const countOf = (list) => { const m = new Map(); for (const n of list) m.set(n, (m.get(n) || 0) + 1); return m; };

// ── The commanders and the colour identity (docs/format-banlist-spec.md §5.4) ──
const WUBRG = "WUBRG";
const COLOUR_WORD = { W: "white", U: "blue", B: "black", R: "red", G: "green" };
const key = (s) => String(s || "").normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[’‘`]/g, "'").replace(/\s+/g, " ").trim().toLowerCase();
const front = (s, sep) => String(s || "").split(sep)[0];
// "Killian, Ink Duelist" -> "Killian"; "The Tenth Doctor" stays
const shortName = (n) => front(n, " // ").split(",")[0].trim();
// "BW" -> "white/black"; "" -> "colourless"
const colourWords = (ci) => (ci ? WUBRG.split("").filter((c) => ci.includes(c)).map((c) => COLOUR_WORD[c]).join("/") : "colourless");
// What a commander card brings to a pair, from its front face (type line, oracle text as printed, one ability a line):
// partner (plain Partner), partnerWith (the name after "Partner with"), group (a "Partner—<quality>" or the older
// "Friends forever"), chooser (Choose a Background), background (a Background), companion (Doctor's companion), doctor
// (a Time Lord Doctor)
function pairing(name, type, text) {
  const lines = front(text, "\n//\n").split("\n").map((l) => l.trim());
  const out = { name, partner: false, partnerWith: null, group: null, chooser: false, background: /\bBackground\b/.test(type),
    companion: false, doctor: /\bTime Lord Doctor\b/.test(type) };
  for (const l of lines) {
    let m;
    if ((m = /^Partner with ([^(]+?)\s*(?:\(|$)/i.exec(l))) out.partnerWith = key(m[1]);
    else if ((m = /^Partner\s*[—–-]\s*([^(]+?)\s*(?:\(|$)/i.exec(l))) out.group = key(m[1]);
    else if (/^Partner\s*(?:\(|$)/i.test(l)) out.partner = true;
    else if (/^Friends forever\s*(?:\(|$)/i.test(l)) out.group = "friends forever";
    else if (/^Choose a Background\s*(?:\(|$)/i.test(l)) out.chooser = true;
    else if (/^Doctor's companion\s*(?:\(|$)/i.test(l)) out.companion = true;
  }
  return out;
}
// whether two commanders' pairing abilities let them be commanders together (rules 702.124, 702.135, 702.155)
function validPair(a, b) {
  if (a.partner && b.partner) return true;
  if (a.partnerWith && b.partnerWith && a.partnerWith === key(front(b.name, " // ")) && b.partnerWith === key(front(a.name, " // "))) return true;
  if (a.group && a.group === b.group) return true;
  if ((a.chooser && b.background) || (b.chooser && a.background)) return true;
  if ((a.companion && b.doctor) || (b.companion && a.doctor)) return true;
  return false;
}
// The commander rules of a Commander-shaped format: how many commanders (two at most, a valid pair), each one able to be
// a commander (a legendary creature, or a card that says it can be your commander; in Pauper Commander a creature printed
// at uncommon; a Background beside a commander with Choose a Background), and every card of the deck within the
// commanders' combined colour identity. cards: the deck without its commanders (engine names). opts:
//   facts(name) -> { type, text, ci } (any of them null: not known), null (nothing known about that card), or undefined
//     (no card data at all: only the number of commanders is checked, and noData says so). No facts function: the same,
//     unsaid (a caller with no card data to give)
//   uncommon(name) -> true | false | null (Pauper Commander: printed at uncommon; null: not known)
// -> { lines: [plain lines naming the cards], unchecked: [names the data doesn't have], noData }
function commanderChecks(fmt, cards, commanders, opts = {}) {
  const f = typeof fmt === "string" ? formatOf(fmt) : fmt;
  const lines = [], unchecked = new Set();
  const cmd = [...new Set(commanders)];
  if (cmd.length > 2) lines.push(`more than two commanders: ${few(cmd)} (two only as a pair: Partner, Choose a Background, Doctor's companion)`);
  if (typeof opts.facts !== "function") return { lines, unchecked: [], noData: false };
  if (cmd.length && opts.facts(cmd[0]) === undefined) return { lines, unchecked: [], noData: true };
  const facts = (n) => opts.facts(n) || {};
  // each commander's own eligibility
  const pair = cmd.map((n) => { const x = facts(n); return typeof x.type === "string" && typeof x.text === "string" ? pairing(n, front(x.type, " // "), x.text) : null; });
  const chooserBeside = (i) => cmd.some((m, j) => j !== i && pair[j]?.chooser);
  const cannot = [];
  cmd.forEach((n, i) => {
    const x = facts(n), p = pair[i];
    if (!p) { unchecked.add(n); return; }
    const type = front(x.type, " // "), text = front(x.text, "\n//\n");
    const background = p.background && chooserBeside(i);
    // (a Vehicle, or a Spacecraft that becomes a creature, "It's an artifact creature at 8+": both have a power and
    // toughness box. Hearthhull, the Worldseed leads the Edge of Eternities precon; PDH's rules name both, read
    // 2026-12-10 on pdhhomebase.com/rules)
    const vehicle = /\bVehicle\b/.test(type) || (/\bSpacecraft\b/.test(type) && /artifact creature at \d+\+/i.test(text));
    if (f.uncommonCommander) {
      const creature = /\bCreature\b/.test(type) || vehicle || /can be your commander/i.test(text);
      const u = typeof opts.uncommon === "function" ? opts.uncommon(n) : null;
      if (!creature && !background) cannot.push(`${n} (not a creature)`);
      else if (u === false) cannot.push(`${n} (never printed at uncommon)`);
      else if (u == null) unchecked.add(n);
      return;
    }
    const legendary = /\bLegendary\b/.test(type);
    // (Grist, the Hunger Tide: a creature card everywhere but the battlefield)
    const creature = /\bCreature\b/.test(type) || vehicle || /isn't on the battlefield, it's an? [^.]*\bcreature\b/i.test(text);
    if ((legendary && creature) || /can be your commander/i.test(text) || background) return;
    cannot.push(`${n} (${p.background ? "a Background, only beside a commander with Choose a Background" : !legendary ? "not legendary" : "not a creature"})`);
  });
  if (cannot.length) lines.push(`can't be your commander: ${few(cannot)}${f.uncommonCommander ? `; a ${f.name} commander is a creature, Vehicle or Spacecraft printed at uncommon` : ""}`);
  if (cmd.length === 2 && pair[0] && pair[1] && !validPair(pair[0], pair[1])) {
    lines.push(`${cmd[0]} and ${cmd[1]} can't be your commanders together: two commanders need Partner on both, Partner with each other, the same Partner— kind, Choose a Background with a Background, or Doctor's companion with a Time Lord Doctor`);
  }
  // the colour identity: every card within the commanders' combined one (basic lands too: an Island is blue; Wastes
  // and other colourless cards fit any deck)
  const cis = cmd.map((n) => facts(n).ci);
  if (cmd.length && cis.every((c) => typeof c === "string")) {
    const allowed = new Set(cis.join(""));
    const outside = [];
    for (const n of new Set(cards)) {
      if (cmd.includes(n)) continue;
      const ci = facts(n).ci;
      if (typeof ci !== "string") { unchecked.add(n); continue; }
      if ([...ci].some((c) => !allowed.has(c))) outside.push(n);
    }
    if (outside.length) lines.push(`Not in ${cmd.map(shortName).join(" and ")}'s colours (${colourWords(WUBRG.split("").filter((c) => allowed.has(c)).join(""))}): ${few(outside)}`);
  } else if (cmd.length) {
    for (const n of cmd) if (typeof facts(n).ci !== "string") unchecked.add(n);
  }
  return { lines, unchecked: [...unchecked], noData: false };
}
// the warning for what commanderChecks couldn't check ("" when nothing)
function uncheckedWords(cc) {
  if (cc.noData) return "colour identity and commanders not checked: the bridge has no card text yet (mtg banlist refresh downloads it)";
  return cc.unchecked.length ? `not in the card text, so their colour identity or commander rules weren't checked: ${few(cc.unchecked)}` : "";
}

// The problems of a deck under a format and its two switches. cards: the deck without its commander(s), commanders,
// sideboard (60-card formats): engine names. opts:
//   banned, restricted: true when ENFORCED (the table's switches; on by default)
//   status(formatKey, name) -> "l" | "b" | "r" | "n" | null (null: no data for that name), or none at all (no data for
//     the format: only the shape is checked, said as a warning)
//   isBasic(name), limit(name) -> a card's own copy limit (a number, "any", or undefined: the format's own)
//   facts(name), uncommon(name): the card data of the commander checks (commanderChecks), Commander-shaped formats only
//   source, date: the data the status came from, for the closing line
// -> { problems: [lines, in §5.2's order: shape, banned, restricted, not legal], warnings: [lines], allowedBanned:
//   [names the host's "banned off" let through], footer: the "Ban list: ..." line for an alert with a banned or
//   restricted problem, else "" }
function formatProblems(key, opts, cards, commanders = [], sideboard = []) {
  const f = formatOf(key);
  const isBasic = opts.isBasic || (() => false);
  const limit = opts.limit || (() => undefined);
  const problems = [], warnings = [];
  const all = [...commanders, ...cards, ...sideboard];
  const counts = countOf(all);
  const names = [...counts.keys()];
  const status = f.list && typeof opts.status === "function" ? (n) => opts.status(f.key, n) : null;
  // a restricted card in a 4-of format: one copy (Restricted on), else the format's normal limit
  const copyRestricted = f.restricted === "copy" && opts.restricted !== false && status;
  const restrictedHere = (n) => copyRestricted && status(n) === "r";
  // ── the deck's shape ──
  if (f.shape === "commander") {
    const total = cards.length + commanders.length;
    if (total !== 100) problems.push(`${total} cards: ${f.name} decks are exactly 100 cards, the commander included`);
    const extra = names.filter((n) => !isBasic(n) && limit(n) !== "any" && counts.get(n) > (typeof limit(n) === "number" ? limit(n) : 1));
    if (extra.length) problems.push(`more than one copy of: ${few(extra.map((n) => `${counts.get(n)}× ${n}`))} (${f.name} decks are singleton; basic lands excepted)`);
    // (the commanders and the colour identity, §5.4: problems here, warnings in Casual Commander, bridge.js checkDeck)
    const cc = commanderChecks(f, cards, commanders, opts);
    problems.push(...cc.lines);
    const un = uncheckedWords(cc);
    if (un) warnings.push(un);
  } else if (f.shape === "sixty") {
    if (commanders.length) problems.push(`${f.name} has no commander: take ${few(commanders)} off your command zone (or put it in your deck)`);
    if (cards.length < 60) problems.push(`${cards.length} cards in your deck: ${f.name} decks have at least 60`);
    if (sideboard.length > 15) problems.push(`${sideboard.length} cards in the sideboard: at most 15`);
    const inMain = countOf(cards);
    const over = names.filter((n) => !isBasic(n) && limit(n) !== "any" && !restrictedHere(n)).map((n) => {
      const own = typeof limit(n) === "number";
      const k = own ? inMain.get(n) || 0 : counts.get(n);
      return k > (own ? limit(n) : 4) ? `${k}× ${n}` : null;
    }).filter(Boolean);
    if (over.length) problems.push(`more than 4 copies of: ${few(over)} (basic lands excepted)`);
  }
  // ── the lists ──
  let allowedBanned = [];
  let footer = "";
  if (f.list && !status) warnings.push(`no ban list data for ${f.name} yet: only the deck's shape was checked`);
  if (status) {
    const st = new Map(names.map((n) => [n, status(n)]));
    const banned = names.filter((n) => st.get(n) === "b");
    if (banned.length && opts.banned !== false) problems.push(`banned in ${f.name}: ${few(banned)}`);
    else allowedBanned = banned;
    let restrictedHit = false;
    if (opts.restricted !== false && f.restricted === "copy") {
      const many = names.filter((n) => st.get(n) === "r" && counts.get(n) > 1);
      if (many.length) { problems.push(`restricted in ${f.name} (1 copy each): ${few(many.map((n) => `${counts.get(n)}× ${n}`))}`); restrictedHit = true; }
    }
    if (opts.restricted !== false && f.restricted === "commander") {
      const asCommander = [...new Set(commanders)].filter((n) => st.get(n) === "r");
      if (asCommander.length) { problems.push(`restricted in ${f.name} (not as your commander): ${few(asCommander)}`); restrictedHit = true; }
    }
    // (Pauper Commander's commander is an uncommon creature, which Scryfall calls not legal there: checked 2026-11-18
    // on Tatyova, Benthic Druid. Its 99 are checked; whether the commander is an uncommon is not, §3.3. A banned one
    // still is.)
    const cmdOnly = f.commanderNotChecked ? new Set(commanders.filter((n) => !cards.includes(n))) : new Set();
    const outside = names.filter((n) => st.get(n) === "n" && !cmdOnly.has(n));
    if (outside.length) problems.push(`not legal in ${f.name} (${f.reason}): ${few(outside)}`);
    const unknown = names.filter((n) => st.get(n) == null);
    if (unknown.length) warnings.push(`not in the ${f.name} card data, so not checked: ${few(unknown)}`);
    const bannedHit = banned.length && opts.banned !== false;
    if (bannedHit || restrictedHit) {
      const from = [opts.source, opts.date].filter(Boolean).join(", ");
      const can = [bannedHit ? "allow banned cards (Banned cards button)" : null, restrictedHit ? "turn restricted cards off (Restricted cards button)" : null].filter(Boolean);
      footer = `${from ? `Ban list: ${from}. ` : ""}The host can ${can.join(", or ")}.`;
    }
  }
  return { problems, warnings, allowedBanned, footer };
}

module.exports = { FORMATS, DEFAULT_FORMAT, formatKey, formatOf, formatWords, notLegalReason, formatProblems, commanderChecks, uncheckedWords, colourWords, few };
