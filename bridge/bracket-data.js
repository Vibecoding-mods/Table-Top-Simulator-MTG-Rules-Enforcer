// Bracket data (docs/bracket-engine-spec.md): downloads Scryfall's Oracle Cards and Oracle Tags bulk files and
// Commander Spellbook's combo dump, and compacts them into one small local index for bridge/bracket-engine.js.
// The index lives on the host's PC, never in the repo: %APPDATA%/MTG-TTS/bracket-data/bracket-index.json
// (MTG_BRACKET_DATA or opts.dir overrides). A refresh runs at most once a day (a failed one retries after an hour),
// writes the new index beside the old one and renames it into place, so a failed download keeps the last good index.
//   const BD = require("./bracket-data.js")
//   await BD.refresh({ dir, force, fetch, now, log, sleep, sources })  -> { ok, skipped, error, index, ms, file }
//   BD.loadIndex(dir)                                                 -> index object or null
//   BD.buildIndex({ cards, tags, variants, meta })                      -> index object (pure; async iterables in)
//   BD.streamJsonArray(readable, key)                                   -> async iterator of the array's objects
// Scryfall: named User-Agent and Accept on every request, bulk files only, 100 ms between api.scryfall.com calls.
// Commander Spellbook: the 35 MB variants.json.gz (795 MB unpacked, past V8's string limit) is parsed as a stream.
// Combos that need a template ("any clone effect", a Scryfall query) are skipped in v1 (about 5% of combos).
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { Readable } = require("stream");
const { StringDecoder } = require("string_decoder");
const { normName } = require("./legality.js");

const INDEX_FORMAT = "mtg-tts-bracket-index";
const INDEX_VERSION = 1;
// What the build computes: a refresh rebuilds at once (not waiting out the day) when the index on disk was built under
// older rules. 2: ET_VOTE, FAST_MANA, gcCategories, the dated Game Changer override (WotC's update of 2026-12-14).
const INDEX_RULES = 2;
const INDEX_FILE = "bracket-index.json";
const STATE_FILE = "refresh-state.json";
const LOCK_FILE = "refresh.lock";
const DAY_MS = 24 * 3600 * 1000;
const RETRY_MS = 3600 * 1000; // a failed refresh is tried again after this
const LOCK_STALE_MS = 15 * 60 * 1000; // a lock older than this belongs to a refresh that died
const SCRYFALL_GAP_MS = 100; // between two api.scryfall.com requests (their guidelines: 50-100 ms)
const MIN_CARDS = 10000; // a whole oracle_cards file has ~37,000: far fewer is a download cut short
const MIN_COMBOS = 50000; // the dump had 131,364 variants (2026-12-09)
const HEADERS = { "User-Agent": "mtg-tts-bracket/1.0", Accept: "application/json;q=0.9,*/*;q=0.8" };
const SOURCES = {
  oracleCards: "https://api.scryfall.com/bulk-data/oracle-cards?format=json",
  oracleTags: "https://api.scryfall.com/bulk-data/oracle-tags?format=json",
  spellbook: "https://json.commanderspellbook.com/variants.json.gz",
};
const PUBLIC_STATUSES = new Set(["OK", "E"]); // Spellbook's Variant.public_statuses()

// card flag bits (index.cards values)
// ET is Tagger's extra-turn tag as Spellbook reads it; ET_OTHER marks one whose extra turn goes to someone else (a gift,
// or a turn only an opponent takes): never the deck's own; ET_VOTE: a "will of the council" vote with a time option
// (the deck's own: the caster votes first and can always vote time); SPELL: an instant or sorcery (what a recast/copy
// engine can repeat); FAST_MANA: one of WotC's permanent-fast-mana Game Changers (FAST_MANA below)
const F = { GC: 1, MLD: 2, ET: 4, BANNED: 8, NOT_LEGAL: 16, COMMANDER: 32, TUTOR: 64, ET_OTHER: 128, SPELL: 256, ET_VOTE: 512, FAST_MANA: 1024 };
// WotC's five Game Changer categories (Commander brackets update of 2026-12-14: Good Morning Magic, youtu.be/kfMki9WxhW4
// at 24:20-25:40 and 28:40-30:40; the lists as DeckCheck's post of the same day gives them, 59 cards). Categories WotC
// published, not a Scryfall field, so a fixed, dated list. Only "Permanent Fast Mana" sets a rule (bracket 3 allows
// none, bracket 4 up to 3); the others are named in the reason. Sol Ring is never on it (29:55). Tainted Pact and
// Demonic Consultation are Tutors (WotC's sorting).
const GC_CATEGORY_NAME = { D: "Disruption", T: "Tutor", R: "Resource Advantage", F: "Permanent Fast Mana", C: "Combo Piece" };
const GC_CATEGORY_LISTS = {
  F: ["Ancient Tomb", "Chrome Mox", "Gaea's Cradle", "Gemstone Caverns", "Grim Monolith", "Lion's Eye Diamond", "Mana Vault", "Mishra's Workshop",
    "Mox Amber", "Mox Diamond", "Mox Opal", "Serra's Sanctum"],
  D: ["Aura Shards", "Braids, Cabal Minion", "Cyclonic Rift", "Drannith Magistrate", "Farewell", "Fierce Guardianship", "Force of Will", "Glacial Chasm",
    "Grand Arbiter Augustin IV", "Humility", "Narset, Parter of Veils", "Notion Thief", "Opposition Agent", "Orcish Bowmasters", "Teferi's Protection",
    "Tergrid, God of Fright // Tergrid's Lantern", "The Tabernacle at Pendrell Vale"],
  T: ["Crop Rotation", "Demonic Consultation", "Demonic Tutor", "Enlightened Tutor", "Entomb", "Gamble", "Gifts Ungiven", "Imperial Seal", "Intuition",
    "Mystical Tutor", "Natural Order", "Survival of the Fittest", "Tainted Pact", "Vampiric Tutor", "Worldly Tutor"],
  R: ["Bolas's Citadel", "Field of the Dead", "Griselbrand", "Jeska's Will", "Mana Drain", "Necropotence", "Rhystic Study", "Seedborn Muse",
    "Smothering Tithe", "Sylvan Primordial", "The One Ring"],
  C: ["Ad Nauseam", "Displacer Kitten", "Thassa's Oracle", "Underworld Breach"],
};
const GC_CATEGORY = new Map(Object.entries(GC_CATEGORY_LISTS).flatMap(([k, names]) => names.map((n) => [n, k])));
const FAST_MANA = new Set(GC_CATEGORY_LISTS.F);
// WotC's Game Changer and Commander ban changes of 2026-12-14, for data from before Scryfall had them (the index on the
// host's PC that morning had 53 Game Changers and both cards still banned). Applied only where Scryfall disagrees; the
// refresh logs how many cards differ, and the first refresh where none do retires it for good (refresh-state.json
// gcOverrideRetired), so a later WotC change read from Scryfall is never overridden.
const GC_OVERRIDE_2026_12 = {
  date: "2026-12-14",
  add: ["Griselbrand", "Sylvan Primordial", "Entomb", "Demonic Consultation", "Tainted Pact", "Displacer Kitten", "Mana Drain", "Mox Opal", "Mox Amber", "Gemstone Caverns"],
  remove: ["Biorhythm", "Coalition Victory", "Consecrated Sphinx", "Panoptic Mirror"],
  unban: ["Griselbrand", "Sylvan Primordial"],
};
// WotC's Game Changer list has this many cards since its 2026-12-14 update: a refresh that reads another number says so
// (Scryfall not caught up yet, or a newer WotC update: then this number is the one to change)
const GC_EXPECTED = 59;
// combo flag bits (combo[3])
const C = { RELEVANT: 1, BORDERLINE: 2, NOTABLE: 4, INACCURATE: 8, MLD: 16, ET: 32, LOCK: 64, SKIP: 128, CTRL_ALL: 256, CTRL_SOME: 512 };
// piece flag bits (combo[4] entries: [cardIdx, quantity, bits])
const P = { LIBRARY: 1, COMMAND_ZONE: 2, MUST_BE_COMMANDER: 4 };

// Spellbook's feature-name patterns (backend/spellbook/models/variant.py, MIT)
const INFINITE_TURNS = "(?:near-)?infinite (?:extra )?turns?";
const MASS_LAND_DENIAL_PATTERN = /mass land (?:destruction|denial|removal)/i;
const EXTRA_TURN_PATTERN = new RegExp(INFINITE_TURNS, "i");
const EXTRA_TURN_FOR_OPPONENT_PATTERN = new RegExp(INFINITE_TURNS + " for .* opponent", "i");
const SKIP_TURNS_PATTERN = /(?:infinite(?:ly)? )?skip (?:(?:all )?(?:your |their )|infinite )?(?:future )?turns?/i;
const CONTROL_ALL_OPPONENTS_PATTERN = /you control (?:your|(up to )?three) opponents/i;
const CONTROL_SOME_OPPONENTS_PATTERN = /you control (?:one|an|(?:up to )?two) opponents/i;

const DECK_CARD_TYPES = new Set(["Artifact", "Battle", "Creature", "Enchantment", "Instant", "Kindred", "Land", "Planeswalker", "Sorcery"]);
// Spellbook's Card.is_commander exceptions (backend/spellbook/models/card.py)
const ALWAYS_COMMANDER = new Set(["Asmoranomardicadaistinaculdacar", "Grist, the Hunger Tide", "The Grand Calcutron", "The Eternity Elevator",
  "Enolc, Perfect Clone", "The Faction Dragon", "The Magical City, New", "The Waffle Restaurant", "The Mystery Raceway", "The Goblin Sparring Grounds"]);

const defaultDir = () => process.env.MTG_BRACKET_DATA
  || path.join(process.env.APPDATA || path.join(require("os").homedir(), ".config"), "MTG-TTS", "bracket-data");

// ───── streaming JSON: the objects of one array, never the whole text in memory ─────
// key: the top-level object's key holding the array ("variants"), or null for a top-level array. Strings are
// tracked so braces inside them don't count; each element is JSON.parse'd on its own.
async function* streamJsonArray(readable, key) {
  const dec = new StringDecoder("utf8");
  const itemDepth = key ? 2 : 1;
  let depth = 0, inStr = false, esc = false, collecting = false, inTarget = !key, done = false;
  let parts = [], keyBuf = null, lastKey = null;
  for await (const chunk of readable) {
    if (done) continue; // drain: let the source finish
    const s = typeof chunk === "string" ? chunk : dec.write(chunk);
    let start = 0;
    const out = [];
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (inStr) {
        if (esc) esc = false;
        else if (c === 92) esc = true;
        else if (c === 34) { inStr = false; if (keyBuf !== null) { lastKey = keyBuf; keyBuf = null; } }
        else if (keyBuf !== null && keyBuf.length < 64) keyBuf += s[i];
        continue;
      }
      if (c === 34) { inStr = true; if (depth === 1 && !collecting) keyBuf = ""; continue; }
      if (c === 123) { // {
        depth++;
        if (depth === itemDepth && inTarget && !collecting) { collecting = true; start = i; parts = []; }
      } else if (c === 125) { // }
        if (depth === itemDepth && collecting) { parts.push(s.slice(start, i + 1)); out.push(parts.join("")); parts = []; collecting = false; }
        depth--;
      } else if (c === 91) { // [
        if (key && depth === 1 && !inTarget && !done && lastKey === key) inTarget = true;
      } else if (c === 93) { // ]
        if (inTarget && depth === itemDepth - 1 && !collecting) { inTarget = false; done = true; break; }
      }
    }
    if (collecting) parts.push(s.slice(start));
    for (const text of out) yield JSON.parse(text);
  }
}

// JSON Lines: one object per line
async function* streamJsonLines(readable) {
  const dec = new StringDecoder("utf8");
  let rest = "";
  for await (const chunk of readable) {
    const s = rest + (typeof chunk === "string" ? chunk : dec.write(chunk));
    const lines = s.split("\n");
    rest = lines.pop();
    for (const line of lines) if (line.trim()) yield JSON.parse(line);
  }
  rest += dec.end();
  if (rest.trim()) yield JSON.parse(rest);
}

// a byte stream, gunzipped when it starts with gzip's magic bytes (a server may or may not have decoded it already)
async function* maybeGunzip(readable) {
  const it = readable[Symbol.asyncIterator]();
  const first = await it.next();
  if (first.done) return;
  const head = Buffer.from(first.value);
  const rest = (async function* () { yield head; for (;;) { const n = await it.next(); if (n.done) return; yield n.value; } })();
  if (head.length >= 2 && head[0] === 0x1f && head[1] === 0x8b) {
    // (pipe() does not pass a source error on, so a dropped download would leave gunzip waiting for ever: destroy it with the error)
    const gz = zlib.createGunzip();
    const src = Readable.from(rest);
    src.on("error", (e) => gz.destroy(e));
    yield* src.pipe(gz);
  }
  else yield* rest;
}

// ───── Scryfall cards → names and flags (Spellbook's tasks/scryfall.py cards_by_name, simplified) ─────
function neverLegal(card) {
  if (!Object.values(card.legalities || {}).every((l) => l === "not_legal")) return false;
  const types = String(card.type_line || "").split(/\s+/);
  return card.set_type === "funny" || card.set_type === "memorabilia" || (card.promo_types || []).includes("playtest")
    || card.security_stamp === "acorn" || card.border_color === "silver"
    || (Array.isArray(card.games) && card.games.length > 0 && !card.games.includes("paper"))
    || types.includes("Token") || !types.some((t) => DECK_CARD_TYPES.has(t));
}
// Spellbook's Card.is_commander
function isCommanderCard(card) {
  if (ALWAYS_COMMANDER.has(card.name)) return true;
  if (!card.cmc) return false;
  if ((card.legalities || {}).commander !== "legal") return false;
  for (const face of String(card.type_line || "").split(" // ")) {
    const t = new Set(face.replace(/[—-]/g, " ").split(/\s+/));
    if (t.has("Legendary") && (t.has("Creature") || t.has("Spacecraft") || t.has("Vehicle"))) return true;
    if (t.has("Background")) return true;
  }
  const text = [card.oracle_text, ...(card.card_faces || []).map((f) => f.oracle_text)].filter(Boolean).join("\n");
  return text.includes("can be your commander");
}

// A "will of the council" vote (Expropriate, Plea for Power): the caster votes first and can always vote for the extra
// turn, so it is the deck's own (docs/bracket-engine-spec.md §1.2.1)
function extraTurnIsVote(text) {
  return /\bvotes?\b/.test(String(text || "").toLowerCase());
}

// Whether an extra-turn card's turn goes to someone else (docs/bracket-engine-spec.md §1.2.1): a gift (the opponent
// takes it) or text where only an opponent takes one. A vote, "take an extra turn", "you take" and "target player
// takes" (Time Warp) are the deck's own.
function extraTurnGoesToOthers(text) {
  const t = String(text || "").toLowerCase();
  if (/\bgift an extra turn\b/.test(t)) return true;
  if (extraTurnIsVote(t)) return false;
  // each "take(s) ... extra turn": "take" is the deck's unless "they"/"opponents"/"players" take it ("you take", "take
  // an extra turn", "If you do, take ..."); "takes" is the deck's only after "target player" (Time Warp)
  for (const m of t.matchAll(/\b(takes?) (?:an|one|two|three|that many|[a-z]+) extra turns?/g)) {
    const verb = m[1];
    // the words right before it, only when joined by plain spaces (after ", " or ". " it is an order: the deck's)
    const prev = /(?:([a-z']+) )?([a-z']+) $/.exec(t.slice(Math.max(0, m.index - 40), m.index));
    const w1 = prev ? prev[2] : undefined, w2 = prev ? prev[1] : undefined;
    if (verb === "take" && !["they", "opponents", "players", "opponent", "player"].includes(w1)) return false;
    if (verb === "takes" && w1 === "player" && w2 === "target") return false;
  }
  return /extra turn/.test(t);
}

// ───── the index ─────
// cards: async iterable of Scryfall oracle card objects; tags: of oracle tag objects; variants: of Spellbook variants.
// override: GC_OVERRIDE_2026_12 or the like ({ add, remove, unban } card names), or null: Scryfall's data as it is
async function buildIndex({ cards, tags, variants, meta = {}, override = null }) {
  // 1. cards
  const byName = new Map(); // normName -> card record (name and faces)
  const byOracle = new Map(); // oracle_id -> record
  let cardCount = 0;
  const today = String(meta.builtAt || new Date().toISOString()).slice(0, 10);
  const overridden = new Set(); // names where the override changed Scryfall's word
  for await (const raw of cards) {
    let card = raw;
    if (!card || !card.name) continue;
    const games = card.games || [];
    if (!(games.length === 0 || games.some((g) => g === "paper" || g === "arena" || g === "mtgo"))) continue;
    if (["art_series", "vanguard", "scheme", "token"].includes(card.layout)) continue;
    cardCount++;
    if (override) {
      let gcMark = !!card.game_changer, legalNow = (card.legalities || {}).commander;
      if (override.add.includes(card.name) && !gcMark) gcMark = true;
      if (override.remove.includes(card.name) && gcMark) gcMark = false;
      if (override.unban.includes(card.name) && legalNow === "banned") legalNow = "legal";
      if (gcMark !== !!card.game_changer || legalNow !== (card.legalities || {}).commander) {
        overridden.add(card.name);
        card = { ...card, game_changer: gcMark, legalities: { ...card.legalities, commander: legalNow } };
      }
    }
    const legal = (card.legalities || {}).commander;
    const never = neverLegal(card);
    // a previewed card is "not_legal" until its release day: not flagged, or every spoiler would read "not legal"
    const unreleased = !never && legal === "not_legal" && (card.released_at || "") > today;
    const rec = {
      name: card.name, oracleId: card.oracle_id || (card.card_faces && card.card_faces[0] && card.card_faces[0].oracle_id) || null,
      cmc: Number(card.cmc) || 0, released: card.released_at || "", never, single: !(card.card_faces && card.card_faces.length > 1),
      flags: (card.game_changer ? F.GC : 0) | (legal === "banned" || legal === "restricted" ? F.BANNED : 0)
        | (legal !== "legal" && legal !== "banned" && legal !== "restricted" && !unreleased ? F.NOT_LEGAL : 0)
        | (isCommanderCard(card) ? F.COMMANDER : 0)
        | (/\b(Instant|Sorcery)\b/.test(card.type_line || "") ? F.SPELL : 0)
        | (FAST_MANA.has(card.name) ? F.FAST_MANA : 0),
      text: [card.oracle_text, ...(card.card_faces || []).map((x) => x.oracle_text)].filter(Boolean).join("\n"),
    };
    if (rec.oracleId) byOracle.set(rec.oracleId, rec);
    const names = [card.name, ...((card.card_faces && card.card_faces.length > 1) ? card.card_faces.map((f) => f.name) : [])];
    for (const n of names) {
      const k = normName(n);
      const holder = byName.get(k);
      // Spellbook's rule for two cards with one name: one playable somewhere beats one playable nowhere; otherwise
      // the first printed keeps it, and a card with faces never takes a name from another
      if (!holder) byName.set(k, rec);
      else if (holder.never !== rec.never) { if (holder.never) byName.set(k, rec); }
      else if (rec.released < holder.released && rec.single) byName.set(k, rec);
    }
  }
  // 2. oracle tags, rolled up over each tag's descendants
  const tagList = [];
  for await (const t of tags) if (t && t.id) tagList.push({ id: t.id, slug: t.slug, aliases: t.aliases || [], parents: t.parent_ids || [], ids: (t.taggings || []).map((g) => g.oracle_id) });
  const byId = new Map(tagList.map((t) => [t.id, t]));
  const ancestors = new Map();
  const ancestorsOf = (id, walked = new Set()) => {
    if (ancestors.has(id)) return ancestors.get(id);
    if (walked.has(id) || !byId.has(id)) return new Set();
    const found = new Set();
    walked.add(id);
    for (const p of byId.get(id).parents) if (byId.has(p)) { found.add(p); for (const a of ancestorsOf(p, walked)) found.add(a); }
    walked.delete(id);
    if (walked.size === 0) ancestors.set(id, found);
    return found;
  };
  const rolled = new Map(); // tag id -> Set(oracle_id)
  for (const t of tagList) {
    if (!t.ids.length) continue;
    for (const id of [t.id, ...ancestorsOf(t.id)]) { if (!rolled.has(id)) rolled.set(id, new Set()); const s = rolled.get(id); for (const o of t.ids) s.add(o); }
  }
  const bySlug = new Map();
  for (const t of tagList) bySlug.set(t.slug, rolled.get(t.id) || new Set());
  for (const t of tagList) for (const a of t.aliases) if (!bySlug.has(a)) bySlug.set(a, rolled.get(t.id) || new Set());
  const tagged = (slug) => bySlug.get(slug) || new Set();
  const tutorLand = tagged("tutor-land"), tutorSeek = tagged("tutor-seek");
  for (const o of tagged("mass-land-denial")) { const r = byOracle.get(o); if (r) r.flags |= F.MLD; }
  for (const o of tagged("extra-turn")) {
    const r = byOracle.get(o);
    if (r) r.flags |= F.ET | (extraTurnGoesToOthers(r.text) ? F.ET_OTHER : 0) | (extraTurnIsVote(r.text) ? F.ET_VOTE : 0);
  }
  for (const o of tagged("tutor")) { const r = byOracle.get(o); if (r && !tutorLand.has(o) && !tutorSeek.has(o) && Math.floor(r.cmc) <= 3) r.flags |= F.TUTOR; }

  // 3. combos
  const comboCards = [], comboCardIdx = new Map(); // canonical name -> idx
  const features = [], featureIdx = new Map();
  const combos = [];
  const stats = { variants: 0, kept: 0, skippedTemplate: 0, skippedStatus: 0, unknownCard: 0, inferredInaccurate: 0, tagMismatch: 0, tagMatch: 0 };
  const cardIdx = (u) => {
    const rec = (u.card.oracleId && byOracle.get(u.card.oracleId)) || byName.get(normName(u.card.name));
    if (!rec) stats.unknownCard++;
    const name = rec ? rec.name : u.card.name;
    if (!comboCardIdx.has(name)) { comboCardIdx.set(name, comboCards.length); comboCards.push(name); }
    return { idx: comboCardIdx.get(name), flags: rec ? rec.flags : 0 };
  };
  const featIdx = (n) => { if (!featureIdx.has(n)) { featureIdx.set(n, features.length); features.push(n); } return featureIdx.get(n); };
  const { estimateVariantTag } = require("./bracket-engine.js");
  for await (const v of variants) {
    if (!v || !Array.isArray(v.uses)) continue;
    stats.variants++;
    if (!PUBLIC_STATUSES.has(v.status)) { stats.skippedStatus++; continue; }
    if (Array.isArray(v.requires) && v.requires.length) { stats.skippedTemplate++; continue; }
    const feats = (v.produces || []).map((p) => p.feature || {});
    let bits = 0;
    if (feats.some((f) => f.status === "S")) bits |= C.RELEVANT;
    if (feats.some((f) => f.status === "S" || f.status === "C")) bits |= C.BORDERLINE;
    if (v.notablePrerequisites) bits |= C.NOTABLE;
    if (feats.some((f) => MASS_LAND_DENIAL_PATTERN.test(f.name))) bits |= C.MLD;
    if (feats.some((f) => EXTRA_TURN_PATTERN.test(f.name) && !EXTRA_TURN_FOR_OPPONENT_PATTERN.test(f.name))) bits |= C.ET;
    if (feats.some((f) => String(f.name).toLowerCase().includes("lock"))) bits |= C.LOCK;
    if (feats.some((f) => SKIP_TURNS_PATTERN.test(f.name))) bits |= C.SKIP;
    if (feats.some((f) => CONTROL_ALL_OPPONENTS_PATTERN.test(f.name))) bits |= C.CTRL_ALL;
    if (feats.some((f) => CONTROL_SOME_OPPONENTS_PATTERN.test(f.name))) bits |= C.CTRL_SOME;
    const pieces = [], pieceFlags = [];
    for (const u of v.uses) {
      const { idx, flags } = cardIdx(u);
      const zones = u.zoneLocations || [];
      pieces.push([idx, u.quantity || 1, (zones.includes("L") ? P.LIBRARY : 0) | (zones.includes("C") ? P.COMMAND_ZONE : 0) | (u.mustBeCommander ? P.MUST_BE_COMMANDER : 0)]);
      pieceFlags.push(flags);
    }
    const mv = Number(v.manaValueNeeded) || 0;
    // The dump leaves out is_mana_needed_an_accurate_minimum (it only moves the speed one step). Recover it: the
    // dump's bracketTag is Spellbook's estimate of the combo alone, so keep whichever value reproduces it.
    const combo = [v.id, v.bracketTag, mv, bits, pieces, []];
    const alone = (b) => estimateVariantTag(combo.slice(0, 3).concat([b, pieces]), pieceFlags);
    if (alone(bits) === v.bracketTag) stats.tagMatch++;
    else if (alone(bits | C.INACCURATE) === v.bracketTag) { bits |= C.INACCURATE; stats.inferredInaccurate++; stats.tagMatch++; }
    else stats.tagMismatch++;
    combo[3] = bits;
    combo[5] = feats.filter((f) => f.status === "S").slice(0, 3).map((f) => featIdx(f.name));
    combos.push(combo);
    stats.kept++;
  }

  // 4. the card table: every name a deck can use, with its flags (0 for most)
  const cardsOut = {}, faces = {}, gcCategories = {};
  const flagged = { gameChangers: 0, fastMana: 0, massLandDenial: 0, extraTurn: 0, extraTurnForOthers: 0, extraTurnVote: 0, banned: 0, notLegal: 0, tutor: 0 };
  const seen = new Set();
  for (const [k, rec] of byName) {
    if (!seen.has(rec)) {
      seen.add(rec);
      cardsOut[rec.name] = rec.flags;
      if (rec.flags & F.GC) flagged.gameChangers++;
      if (rec.flags & F.MLD) flagged.massLandDenial++;
      if (rec.flags & F.ET) flagged.extraTurn++;
      if (rec.flags & F.ET_OTHER) flagged.extraTurnForOthers++;
      if (rec.flags & F.ET_VOTE) flagged.extraTurnVote++;
      if ((rec.flags & F.GC) && (rec.flags & F.FAST_MANA)) flagged.fastMana++;
      if ((rec.flags & F.GC) && GC_CATEGORY.has(rec.name)) gcCategories[rec.name] = GC_CATEGORY.get(rec.name);
      if (rec.flags & F.BANNED) flagged.banned++;
      if (rec.flags & F.NOT_LEGAL) flagged.notLegal++;
      if (rec.flags & F.TUTOR) flagged.tutor++;
    }
    if (normName(rec.name) !== k) faces[k] = rec.name;
  }
  const dates = [meta.oracleCardsDate, meta.oracleTagsDate, meta.spellbookDate].filter(Boolean).sort();
  return {
    format: INDEX_FORMAT, version: INDEX_VERSION, rules: INDEX_RULES,
    builtAt: meta.builtAt || new Date().toISOString(),
    dataDate: dates.length ? dates[0].slice(0, 10) : null, // the oldest source's date
    sources: { oracleCards: meta.oracleCardsDate || null, oracleTags: meta.oracleTagsDate || null, spellbook: meta.spellbookDate || null, spellbookVersion: meta.spellbookVersion || null },
    counts: { cards: cardCount, names: Object.keys(cardsOut).length, ...flagged, combos: combos.length, ...stats },
    // override: null when none was given; else the names it changed (none: Scryfall agrees, the override can retire)
    override: override ? { date: override.date || null, changed: [...overridden].sort() } : null,
    cards: cardsOut, faces, gcCategories, comboCards, features, combos,
  };
}

// ───── downloads ─────
async function getJson(fetchImpl, url) {
  const r = await fetchImpl(url, { headers: HEADERS, signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.json();
}
async function openStream(fetchImpl, url) {
  const r = await fetchImpl(url, { headers: HEADERS, signal: AbortSignal.timeout(10 * 60000) });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  const body = r.body && typeof r.body.getReader === "function" ? Readable.fromWeb(r.body) : r.body;
  return maybeGunzip(body);
}
async function scryfallBulk(o, url) {
  const info = await getJson(o.fetch, url);
  await o.sleep(SCRYFALL_GAP_MS);
  const jsonl = info.jsonl_download_uri;
  const uri = jsonl || info.download_uri;
  if (!uri) throw new Error(`${url}: no download link`);
  const stream = await openStream(o.fetch, uri);
  return { date: info.updated_at || null, items: jsonl ? streamJsonLines(stream) : streamJsonArray(stream, null) };
}
// the Spellbook dump's header (timestamp, version) sits before the array: read it off the same stream
async function* spellbookVariants(stream, meta) {
  let head = "";
  const tee = (async function* () {
    for await (const chunk of stream) {
      if (head !== null && head.length < 400) { head += Buffer.from(chunk).toString("utf8", 0, 400); const m = /"timestamp"\s*:\s*"([^"]+)"/.exec(head); const v = /"version"\s*:\s*"([^"]+)"/.exec(head); if (m) meta.spellbookDate = m[1]; if (v) meta.spellbookVersion = v[1]; if (m && v) head = null; }
      yield chunk;
    }
  })();
  yield* streamJsonArray(tee, "variants");
}

function readState(dir) { try { return JSON.parse(fs.readFileSync(path.join(dir, STATE_FILE), "utf8")); } catch (_) { return {}; } }
function writeState(dir, st) { try { fs.writeFileSync(path.join(dir, STATE_FILE), JSON.stringify(st, null, 1)); } catch (_) { /* best effort */ } }

function takeLock(dir, now) {
  const f = path.join(dir, LOCK_FILE);
  try { fs.writeFileSync(f, JSON.stringify({ pid: process.pid, at: now }), { flag: "wx" }); return true; } catch (_) { /* held */ }
  try { const l = JSON.parse(fs.readFileSync(f, "utf8")); if (now - l.at < LOCK_STALE_MS) return false; } catch (_) { /* unreadable: stale */ }
  try { fs.rmSync(f, { force: true }); fs.writeFileSync(f, JSON.stringify({ pid: process.pid, at: now }), { flag: "wx" }); return true; } catch (_) { return false; }
}

// The build re-runs our port of Spellbook's ladder on every combo and compares it with the dump's own bracketTag. On
// 2026-12-09 it matched 99.98% (29 of 124,222 off, all card-data differences). A share off above PORT_DRIFT_MAX means
// Spellbook's rules probably changed under our port: say so, so the port gets re-checked. The index is still kept.
const PORT_DRIFT_MAX = 0.005;
function portDrift(counts) {
  const n = (counts && counts.tagMatch || 0) + (counts && counts.tagMismatch || 0);
  if (!n) return null;
  const share = counts.tagMismatch / n;
  if (share <= PORT_DRIFT_MAX) return null;
  return `${counts.tagMismatch} of ${n} combos (${(share * 100).toFixed(2)}%) get a different bracket tag from our port than from Commander Spellbook: its bracket rules may have changed, re-check bridge/bracket-engine.js against its estimate_bracket`;
}

// The refresh's line on the Game Changer list: its size, and a warning when it isn't WotC's current GC_EXPECTED
function gameChangerCheck(counts) {
  const n = (counts && counts.gameChangers) || 0;
  return n === GC_EXPECTED ? `bracket data: game changers: ${n}`
    : `bracket data: warning: game changers: ${n}, WotC's list has ${GC_EXPECTED} (Scryfall not caught up, or a newer WotC update: check bridge/bracket-data.js GC_EXPECTED)`;
}

// Downloads and rebuilds the index unless the last success is under a day old (or the last failure under an hour).
async function refresh(opts = {}) {
  const o = {
    dir: opts.dir || defaultDir(), force: !!opts.force, fetch: opts.fetch || globalThis.fetch,
    now: opts.now || Date.now, log: opts.log || (() => {}), sleep: opts.sleep || ((ms) => new Promise((r) => setTimeout(r, ms))),
    sources: { ...SOURCES, ...(opts.sources || {}) },
  };
  fs.mkdirSync(o.dir, { recursive: true });
  const file = path.join(o.dir, INDEX_FILE);
  const t0 = o.now();
  const st = readState(o.dir);
  if (!o.force && fs.existsSync(file)) {
    if (st.lastSuccess && t0 - st.lastSuccess < DAY_MS && st.rules === INDEX_RULES) return { ok: true, skipped: "fresh", file };
    if (st.lastFailure && t0 - st.lastFailure < RETRY_MS && (st.lastFailure > (st.lastSuccess || 0))) return { ok: true, skipped: "retry later", file };
  }
  if (!takeLock(o.dir, t0)) return { ok: false, skipped: "another refresh is running", file };
  const tmp = file + ".tmp";
  try {
    const meta = { builtAt: new Date(t0).toISOString() };
    // each download is opened only when buildIndex reaches it (cards, then tags, then combos: one at a time), and
    // streamed: only the few fields the index keeps stay in memory
    const lazy = (open) => (async function* () { yield* await open(); })();
    const cards = lazy(async () => {
      o.log("bracket data: Scryfall oracle cards");
      const b = await scryfallBulk(o, o.sources.oracleCards);
      meta.oracleCardsDate = b.date;
      return b.items;
    });
    const tags = lazy(async () => {
      o.log("bracket data: Scryfall oracle tags");
      const b = await scryfallBulk(o, o.sources.oracleTags);
      meta.oracleTagsDate = b.date;
      return b.items;
    });
    const variants = lazy(async () => {
      o.log("bracket data: Commander Spellbook combos");
      return spellbookVariants(await openStream(o.fetch, o.sources.spellbook), meta);
    });
    // the dated Game Changer override, until a refresh finds Scryfall agreeing (then never again)
    const override = st.gcOverrideRetired ? null : (opts.gcOverride === undefined ? GC_OVERRIDE_2026_12 : opts.gcOverride);
    const index = await buildIndex({ cards, tags, variants, meta, override });
    if (index.counts.cards < MIN_CARDS && !opts.allowSmall) throw new Error(`oracle cards: only ${index.counts.cards} cards (a download cut short?)`);
    if (index.counts.combos < MIN_COMBOS && !opts.allowSmall) throw new Error(`spellbook: only ${index.counts.combos} combos (a download cut short?)`);
    fs.writeFileSync(tmp, JSON.stringify(index));
    fs.renameSync(tmp, file);
    const drift = portDrift(index.counts);
    const retired = index.override && !index.override.changed.length ? new Date(t0).toISOString().slice(0, 10) : st.gcOverrideRetired || null;
    writeState(o.dir, { ...st, lastSuccess: t0, lastFailure: st.lastFailure || null, lastError: null, portDrift: drift, rules: INDEX_RULES, gcOverrideRetired: retired });
    if (drift) o.log(`bracket data: warning: ${drift}`);
    if (index.override) o.log(index.override.changed.length
      ? `bracket data: game changers: override in use (${index.override.changed.length} cards differ from Scryfall: ${index.override.changed.join(", ")})`
      : "bracket data: game changers: override no longer needed (Scryfall agrees); retired");
    o.log(gameChangerCheck(index.counts));
    cache = null;
    const ms = o.now() - t0;
    o.log(`bracket data: ${index.counts.combos} combos, ${index.counts.names} cards, ${ms} ms`);
    return { ok: true, index, ms, file, portDrift: drift };
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch (_) { /* none */ }
    writeState(o.dir, { ...st, lastFailure: t0, lastError: String(e && e.message || e) });
    o.log(`bracket data: refresh failed (${e && e.message || e}); the last good index is kept`);
    return { ok: false, error: String(e && e.message || e), file };
  } finally {
    try { fs.rmSync(path.join(o.dir, LOCK_FILE), { force: true }); } catch (_) { /* gone */ }
  }
}

let cache = null; // { file, mtimeMs, index }
function loadIndex(dir) {
  const file = path.join(dir || defaultDir(), INDEX_FILE);
  let stat;
  try { stat = fs.statSync(file); } catch (_) { return null; }
  if (cache && cache.file === file && cache.mtimeMs === stat.mtimeMs) return cache.index;
  let index;
  try { index = JSON.parse(fs.readFileSync(file, "utf8")); } catch (_) { return null; }
  if (!index || index.format !== INDEX_FORMAT || index.version !== INDEX_VERSION) return null;
  cache = { file, mtimeMs: stat.mtimeMs, index };
  return index;
}

module.exports = { F, C, P, FAST_MANA, GC_EXPECTED, GC_CATEGORY, GC_CATEGORY_NAME, GC_CATEGORY_LISTS, GC_OVERRIDE_2026_12, SOURCES, HEADERS, INDEX_FILE, LOCK_FILE, INDEX_FORMAT, INDEX_VERSION, INDEX_RULES, DAY_MS, RETRY_MS, SCRYFALL_GAP_MS, defaultDir,
  streamJsonArray, streamJsonLines, maybeGunzip, buildIndex, extraTurnGoesToOthers, extraTurnIsVote, gameChangerCheck, portDrift, PORT_DRIFT_MAX, refresh, loadIndex, isCommanderCard, neverLegal };
