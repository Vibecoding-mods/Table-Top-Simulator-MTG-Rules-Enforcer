// Custom bans (docs/custom-bans-spec.md): the host's house ban list, on top of every format's own, kept in
// bridge/custom-bans.json and shown in the table's Notebook tab "Custom bans". Four kinds of rule:
//   { k: "card", v: "Sol Ring" }  { k: "colour", v: "U" } (C: colourless)  { k: "keyword", v: "Flying" }  { k: "text", v: "that many" }
// The card text (name, type line, oracle text, keywords, colour identity) is legality.js's card-text.json, read when
// first needed; card bans work without it. Pure apart from that file, the rules file and Scryfall's card lookup for a
// link: the tests swap all three (and the clock) through createCustomBans' options.
//   const cb = createCustomBans({ file, textFile, nameOf, names, refreshText, onTextFetched, fetch, now, sleep, log })
//   await cb.handle({ host, body, search })  -> { rules, cards, body, said, changed }
//   cb.deckProblems(names)                   -> [problem lines] (empty: none)
//   cb.hash()                                -> "" with no rules, else a short hash of them
//   cb.cardFacts(name)                       -> the card's text entry { n, t, o, k, ci }, null, or undefined (no text)
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { normName, slashes, frontFace } = require("./legality.js");

const COLOUR_NAMES = { W: "White", U: "Blue", B: "Black", R: "Red", G: "Green", C: "Colourless" };
const COLOUR_WORDS = { white: "W", blue: "U", black: "B", red: "R", green: "G", colorless: "C", colourless: "C" };
const LIST_MAX = 150; // the search section's card lines
const FEW = 8; // names per rule in the deck check's line
const SCRYFALL_GAP_MS = 100; // between two Scryfall requests (their guidelines: 50-100 ms)
const TEXT_RETRY_MS = 3600 * 1000; // a card text download that failed is asked for again after this
const HEADERS = { Accept: "application/json", "User-Agent": "mtg-tts-bridge" };
const NOT_FETCHED = "the card text isn't downloaded yet; it is being fetched. Search again in a minute.";

// a text match: lower case, curly quotes straight, whitespace collapsed
const textNorm = (s) => String(s || "").replace(/[’‘`]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ").trim().toLowerCase();
// a link's last part as Scryfall writes it: "sol-ring", "fire-ice", "jotun-grunt"
const slugOf = (s) => normName(s).replace(/'/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
const colourOf = (s, letters) => {
  const w = String(s || "").trim().toLowerCase();
  if (Object.hasOwn(COLOUR_WORDS, w)) return COLOUR_WORDS[w];
  return letters && /^[wubrgc]$/.test(w) ? w.toUpperCase() : null;
};
const ruleKey = (r) => `${r.k}:${r.k === "card" ? normName(r.v) : r.k === "text" ? textNorm(r.v) : String(r.v).toLowerCase()}`;
const validRule = (r) => !!r && typeof r === "object" && typeof r.v === "string" && r.v.trim() !== ""
  && (r.k === "card" || r.k === "keyword" || r.k === "text" || (r.k === "colour" && Object.hasOwn(COLOUR_NAMES, r.v)));
// the Notebook's line for a rule (cards: how many cards the rule bans today, or null without the card text)
function ruleLine(r, cards) {
  if (r.k === "card") return `Card: ${r.v}`;
  if (r.k === "colour") return `Colour: ${COLOUR_NAMES[r.v]} (${r.v === "C" ? "every card with an empty colour identity" : `every card with ${COLOUR_NAMES[r.v].toLowerCase()} in its colour identity`})`;
  if (r.k === "keyword") return `Keyword: ${r.v} (every card with ${r.v.toLowerCase()})`;
  return `Text: "${r.v}" (${cards == null ? "any card that says it" : `${cards} card${cards === 1 ? "" : "s"} today`}, and any printed later)`;
}
// the deck check's words for a rule's group ("" for card bans: just the names)
function ruleWords(r) {
  if (r.k === "card") return "";
  if (r.k === "colour") return r.v === "C" ? "colourless" : `${COLOUR_NAMES[r.v].toLowerCase()} in colour identity`;
  if (r.k === "keyword") return `keyword ${r.v}`;
  return `says "${r.v}"`;
}
// a rule in a said line: the card's name, else its Notebook line without the explanation ("Colour: Blue")
const ruleName = (r) => (r.k === "card" ? r.v : ruleLine(r, null).replace(/ \([^()]*\)$/, ""));
const few = (list) => `${list.slice(0, FEW).join(", ")}${list.length > FEW ? `, and ${list.length - FEW} more` : ""}`;
// [x] / [X] / [✓] ticked, [ ] / [] not; null: no box
function tickOf(line) {
  const m = /^\[\s*([xX✓✔]?)\s*\]\s*(.*)$/.exec(line);
  return m ? { on: m[1] !== "", rest: m[2].trim() } : null;
}

// ───── the card text (legality.js's card-text.json) ─────
// { cards (the file's, by every key), entries (one per card: n, nn, t, o lower-case collapsed, k lower-case set, ci),
//   keywords (lower case -> as printed) }
function indexText(data) {
  const cards = data && data.cards && typeof data.cards === "object" ? data.cards : {};
  const entries = [], keywords = new Map();
  for (const [key, e] of Object.entries(cards)) {
    if (!e || typeof e.n !== "string" || key !== normName(e.n)) continue; // (a face's key: the card is listed under its full name)
    const k = Array.isArray(e.k) ? e.k.filter((x) => typeof x === "string") : [];
    for (const w of k) if (!keywords.has(w.toLowerCase())) keywords.set(w.toLowerCase(), w);
    entries.push({ n: e.n, nn: normName(e.n), t: textNorm(e.t), o: textNorm(e.o), k: new Set(k.map((w) => w.toLowerCase())), ci: typeof e.ci === "string" ? e.ci : "" });
  }
  entries.sort((a, b) => (a.nn < b.nn ? -1 : a.nn > b.nn ? 1 : 0));
  const byName = new Map(entries.map((e) => [e.nn, e]));
  return { cards, entries, keywords, byName };
}
// whether rule r bans card entry e (from the card text)
function bans(r, e) {
  if (r.k === "colour") return r.v === "C" ? e.ci === "" : e.ci.includes(r.v);
  if (r.k === "keyword") return e.k.has(r.v.toLowerCase());
  if (r.k === "text") { const q = textNorm(r.v); return e.o.includes(q) || e.t.includes(q); }
  return false;
}
// the names a card answers to: its own, "A // B" however slashed, and each face or half
function nameKeys(name) {
  const s = slashes(name);
  return new Set([normName(name), normName(s), ...s.split(" // ").map(normName)].filter(Boolean));
}
// whether card rule r bans the deck's card with these keys: any name in common ("Delver of Secrets" is the engine's
// name for the rule's "Delver of Secrets // Insectile Aberration"; "Ice" is "Fire // Ice")
function bansName(r, keys) {
  for (const k of nameKeys(r.v)) if (keys.has(k)) return true;
  return false;
}

function createCustomBans(opts = {}) {
  const o = {
    file: null,
    textFile: () => null,
    nameOf: () => null, // a typed name -> the engine's name, or null (forge-cards.json: card bans without the card text)
    names: () => [], // every engine card name (a link's slug without the card text)
    refreshText: () => Promise.resolve(),
    onTextFetched: () => {},
    fetch: (...a) => global.fetch(...a),
    now: () => Date.now(),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    log: () => {},
    ...opts,
  };
  let rules = null; // [{ k, v }], read from the file when first needed
  let search = null; // the last search section: { q, total, options: [{ label, rule }], names, more }
  let text = { stamp: null, index: null }; // the card text, read again when the file changes
  let textAskedAt = null; // when a missing card text was asked for (once; again after TEXT_RETRY_MS)
  let lastFetch = -Infinity;
  let countCache = { key: null, n: 0, perRule: [] };

  // ── the rules file ──
  // A file that can't be read as a rules list is never saved over unseen: it is copied to <file>.broken first (and if
  // that fails, nothing is saved this run), and the next host to change something is told (warning). A UTF-8 BOM (a
  // hand edit in Notepad) is read; so is a bare array of rules.
  let warning = null; // a problem with the rules file, said once to the next host who changes something
  let noSave = false; // the file couldn't be read nor kept aside: this run's changes stay in memory only
  function broken(why) {
    let kept;
    try { fs.copyFileSync(o.file, `${o.file}.broken`); kept = `kept as ${path.basename(o.file)}.broken`; } catch (e) {
      noSave = true;
      kept = `not saved over this run (${e.code || e.message})`;
    }
    warning = `the custom bans file ${path.basename(o.file)} ${why}: started with no custom bans, the file ${kept}.`;
    o.log(`custom bans: ${warning}`);
  }
  function list() {
    if (rules) return rules;
    rules = [];
    if (!o.file) return rules;
    let raw;
    try { raw = fs.readFileSync(o.file, "utf8"); } catch (e) {
      if (e.code !== "ENOENT") broken(`couldn't be read (${e.code || e.message})`);
      return rules;
    }
    let j;
    try { j = JSON.parse(raw.replace(/^\uFEFF/, "")); } catch (e) { broken(`isn't JSON (${e.message})`); return rules; }
    const arr = Array.isArray(j) ? j : Array.isArray(j?.rules) ? j.rules : null;
    if (!arr) { broken("has no rules list"); return rules; }
    const seen = new Set();
    let bad = 0;
    for (const r of arr) {
      if (!validRule(r)) { bad++; continue; }
      if (seen.has(ruleKey(r))) continue;
      seen.add(ruleKey(r));
      rules.push({ k: r.k, v: r.v.trim() });
    }
    if (bad) o.log(`custom bans: ${bad} rule(s) in ${path.basename(o.file)} not understood, left out`);
    return rules;
  }
  // the rules to the file (a temp file renamed over it): null, or why it wasn't saved
  function save() {
    if (!o.file) return Promise.resolve(null);
    if (noSave) return Promise.resolve(`the file ${path.basename(o.file)} couldn't be read or kept aside`);
    const tmp = `${o.file}.tmp`;
    const data = JSON.stringify({ rules: list() }, null, 1);
    return new Promise((resolve) => {
      fs.writeFile(tmp, data, (e) => {
        if (e) { o.log(`custom bans not saved: ${e.message}`); return resolve(e.code || e.message); }
        fs.rename(tmp, o.file, (e2) => { if (e2) o.log(`custom bans not saved: ${e2.message}`); resolve(e2 ? e2.code || e2.message : null); });
      });
    });
  }
  const hash = () => (list().length ? crypto.createHash("sha1").update(JSON.stringify(list().map(ruleKey).sort())).digest("hex").slice(0, 10) : "");

  // ── the card text ──
  let fixed = null; // (a test's card text, _setText: no file)
  function cardText() {
    if (fixed) return fixed;
    const f = o.textFile();
    let stamp = null;
    try { stamp = f ? fs.statSync(f).mtimeMs : null; } catch { stamp = null; }
    if (stamp === null) { text = { stamp: null, index: null }; return null; }
    if (stamp === text.stamp && text.index) return text.index;
    let raw = null;
    try { raw = fs.readFileSync(f, "utf8"); } catch (e) {
      // (a read error such as EBUSY while the refresh renames the file says nothing about its content: keep it, ask again later)
      o.log(`custom bans: the card text ${path.basename(f)} can't be read now (${e.code || e.message}), kept`);
      text = { stamp: null, index: null };
      return null;
    }
    try { text = { stamp, index: indexText(JSON.parse(raw)) }; } catch (e) {
      // (a download cache: deleted, so the refresh askText asks for sees it missing and downloads it again, rather than
      // "up to date" for ever and the 10 MB parsed again on every search)
      o.log(`custom bans: the card text ${path.basename(f)} unreadable (${e.message}), deleted to be downloaded again`);
      try { fs.unlinkSync(f); } catch { /* gone already */ }
      text = { stamp: null, index: null };
    }
    return text.index;
  }
  // the card text is missing: ask for it once (a forced ban list refresh, which writes it); true when asked now.
  // onTextFetched(got, result): result is the refresh's ({ waiting } while a game runs: asked again at the next search)
  function askText() {
    if (textAskedAt !== null && o.now() - textAskedAt < TEXT_RETRY_MS) return false;
    textAskedAt = o.now();
    Promise.resolve().then(() => o.refreshText())
      .catch((e) => { o.log(`custom bans: the card text download failed: ${e.message}`); return null; })
      .then((res) => { const ok = !!cardText(); if (ok || res?.waiting) textAskedAt = null; o.onTextFetched(ok, res || null); });
    return true;
  }
  const entryOf = (T, name) => {
    for (const k of [normName(name), normName(slashes(name)), normName(frontFace(slashes(name)))]) {
      const e = Object.hasOwn(T.cards, k) ? T.cards[k] : null;
      if (e && typeof e.n === "string") return T.byName.get(normName(e.n)) || null;
    }
    return null;
  };
  // a deck card's text as card-text.json holds it ({ n, t, o, k, ci }, as printed: not lower-cased), by any of its
  // names; null for a name it doesn't hold; undefined when there is no card text at all (not downloaded yet)
  function cardFacts(name) {
    const T = cardText();
    if (!T) return undefined;
    for (const k of [normName(name), normName(slashes(name)), normName(frontFace(slashes(name)))]) {
      const e = Object.hasOwn(T.cards, k) ? T.cards[k] : null;
      if (e && typeof e.n === "string") return e;
    }
    return null;
  }
  // a typed name exactly (any face, either half): the card's name as Scryfall prints it, else the engine's, else null
  function exactName(q) {
    const T = cardText();
    const e = T ? entryOf(T, q) : null;
    return e ? e.n : o.nameOf(q) || null;
  }
  // a link's slug against every name
  function nameBySlug(slug) {
    if (!slug) return null;
    const T = cardText();
    const all = T ? T.entries.map((e) => e.n) : [...new Set(o.names())];
    for (const n of all) if (slugOf(n) === slug || slugOf(frontFace(slashes(n))) === slug) return n;
    return null;
  }
  // how many cards each rule bans today, and all of them together (null without the card text)
  function counts() {
    const T = cardText();
    const key = `${hash()}|${fixed ? "fixed" : text.stamp}`;
    if (countCache.key === key) return countCache;
    const rs = list(), perRule = rs.map(() => (T ? 0 : null)), all = new Set();
    for (const [i, r] of rs.entries()) {
      if (r.k === "card") { perRule[i] = 1; all.add(`card:${normName(r.v)}`); continue; }
      if (!T) continue;
      for (const e of T.entries) if (bans(r, e)) { perRule[i]++; all.add(`card:${e.nn}`); }
    }
    // (a card rule and a text rule naming the same card count it once: the card rule's key is its full name)
    if (T) for (const r of rs) if (r.k === "card") { const e = entryOf(T, r.v); if (e) { all.delete(`card:${normName(r.v)}`); all.add(`card:${e.nn}`); } }
    countCache = { key, n: all.size, perRule };
    return countCache;
  }

  // ── adding ──
  function add(rule, said) {
    const k = ruleKey(rule);
    const what = ruleName(rule);
    if (list().some((r) => ruleKey(r) === k)) { said.push(`${what} is already banned.`); return false; }
    list().push(rule);
    said.push(`Banned: ${what}.`);
    return true;
  }
  // a Scryfall card by set and collector number (their API), politely spaced
  async function scryfallCard(set, num) {
    const wait = lastFetch + SCRYFALL_GAP_MS - o.now();
    if (wait > 0) await o.sleep(wait);
    lastFetch = o.now();
    try {
      const signal = typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined;
      const r = await o.fetch(`https://api.scryfall.com/cards/${encodeURIComponent(set)}/${encodeURIComponent(num)}`, { headers: HEADERS, signal });
      if (!r || !r.ok) return null;
      const c = await r.json();
      return c && typeof c.name === "string" ? c.name : null;
    } catch { return null; }
  }
  async function fromLink(q, said) {
    let u;
    try { u = new URL(/^https?:\/\//i.test(q) ? q : `https://${q}`); } catch { said.push("That link can't be read."); return; }
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    const parts = u.pathname.split("/").filter(Boolean).map((p) => { try { return decodeURIComponent(p); } catch { return p; } });
    if (host === "scryfall.com" && parts[0] === "search") { said.push("Scryfall search links aren't supported: type the text into the box instead."); return; }
    let name = null;
    if (host === "scryfall.com" && parts[0] === "card" && parts.length >= 3) {
      const found = await scryfallCard(parts[1], parts[2]);
      if (found) name = exactName(found) || found;
      else if (parts[3]) name = nameBySlug(parts[3]);
    } else {
      // (Moxfield, DeckCheck, Archidekt card pages: the last part that is a card's slug)
      for (const p of parts.slice().reverse()) { name = nameBySlug(slugOf(p)); if (name) break; }
    }
    if (!name) { said.push("No card found for that link."); return; }
    add({ k: "card", v: name }, said);
  }
  // the search section for q (null and said: nothing to list)
  function section(q, T, { always = false } = {}) {
    const qt = textNorm(q), qn = normName(q);
    const nameHits = T.entries.filter((e) => e.nn.includes(qn)).map((e) => e.n);
    const named = new Set(nameHits);
    const textHits = T.entries.filter((e) => !named.has(e.n) && (e.o.includes(qt) || e.t.includes(qt))).map((e) => e.n);
    const all = [...nameHits, ...textHits];
    const options = [{ label: `ALL: every card whose text says "${q}" (also cards printed later)`, rule: { k: "text", v: q } }];
    const col = always ? null : colourOf(q, false);
    if (col) options.push({ label: ruleLine({ k: "colour", v: col }), rule: { k: "colour", v: col } });
    const kw = always ? null : T.keywords.get(q.toLowerCase());
    if (kw) options.push({ label: ruleLine({ k: "keyword", v: kw }), rule: { k: "keyword", v: kw } });
    if (!all.length && !always && !col && !kw) return null;
    return { q, total: all.length, options, names: all.slice(0, LIST_MAX), more: Math.max(0, all.length - LIST_MAX) };
  }
  // one typed search (the box, "mtg ban", an Add: line), as the spec's "What a search finds" orders it
  async function resolve(raw, said) {
    const q = String(raw || "").replace(/\s+/g, " ").trim();
    if (!q) return;
    if (/^(?:https?:\/\/)?(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+\/\S*$/i.test(q)) return fromLink(q, said);
    const pre = /^(colou?r|keyword|text|card)\s*:\s*(.*)$/i.exec(q);
    const kind = pre ? pre[1].toLowerCase().replace("colour", "color") : null;
    const rest = pre ? pre[2].trim() : q;
    if (pre && !rest) { said.push(`Say what after "${pre[1]}:".`); return; }
    if (kind === "color") {
      const c = colourOf(rest, true);
      if (!c) { said.push("Colours: white, blue, black, red, green, colourless (or W U B R G C)."); return; }
      add({ k: "colour", v: c }, said);
      return;
    }
    if (kind === "card") {
      const n = exactName(rest);
      if (!n) { said.push(`No card is named "${rest}". Type part of the name to search.`); return; }
      add({ k: "card", v: n }, said);
      return;
    }
    if (kind !== "text" && kind !== "keyword") {
      const n = exactName(rest);
      if (n) { add({ k: "card", v: n }, said); return; }
    }
    const T = cardText();
    if (!T) { askText(); said.push(`Custom bans: ${NOT_FETCHED}`); return; }
    if (kind === "keyword") {
      const kw = T.keywords.get(rest.toLowerCase());
      if (!kw) { said.push(`No card has the keyword "${rest}".`); return; }
      add({ k: "keyword", v: kw }, said);
      return;
    }
    const s = section(rest, T, { always: kind === "text" });
    if (!s) { said.push(`Nothing matches "${rest}".`); return; }
    search = s;
    said.push(`Search "${rest}": ${s.total} card${s.total === 1 ? "" : "s"}. Tick them in the Notebook (tab "Custom bans"), then press Custom bans.`);
  }

  // ── the Notebook tab ──
  function body() {
    const c = counts(), rs = list();
    const out = [
      `Custom bans (house rules, every format): ${rs.length ? `${rs.length} rule${rs.length === 1 ? "" : "s"}${c.perRule.every((x) => x !== null) || rs.every((r) => r.k === "card") ? `, ${c.n} card${c.n === 1 ? "" : "s"}` : ""}` : "none"}. Host only.`,
      "Search with the box on the setup tile (or: mtg ban <text>). To pick from a list, change [ ] to [x], then press",
      "the Custom bans button. To lift a ban, change its [x] to [ ] (or delete the line) and press the button.",
      'You can also write new lines under "Add:" and press the button:',
      "  a card name or a Scryfall link | colour: blue | keyword: flying | text: that many",
      "",
      "Add:",
      "",
      "",
      "Banned now:",
      ...(rs.length ? rs.map((r, i) => `[x] ${ruleLine(r, c.perRule[i])}`) : ["(none)"]),
    ];
    if (search) {
      out.push("", `Search "${search.q}": ${search.total} card${search.total === 1 ? "" : "s"}. Tick what to ban, then press Custom bans:`);
      for (const op of search.options) out.push(`[ ] ${op.label}`);
      for (const n of search.names) out.push(`[ ] ${n}`);
      if (search.more) out.push(`... and ${search.more} more: narrow the search, or take ALL`);
    }
    return out.join("\n");
  }
  // a "Banned now" line back into a rule, or a typed search for a line the bridge didn't write
  function ruleOfLine(s) {
    let m;
    if ((m = /^Card:\s*(.+)$/i.exec(s))) return { rule: { k: "card", v: m[1].trim() } };
    if ((m = /^Colou?r:\s*([A-Za-z]+)/i.exec(s))) { const c = colourOf(m[1], true); return c ? { rule: { k: "colour", v: c } } : { query: s }; }
    if ((m = /^Keyword:\s*(.+?)(?:\s+\([^()]*\))?$/i.exec(s))) return { rule: { k: "keyword", v: m[1].trim() } };
    if ((m = /^Text:\s*"(.*)"(?:\s+\([^()]*\))?$/i.exec(s)) && m[1].trim()) return { rule: { k: "text", v: m[1].replace(/\s+/g, " ").trim() } };
    return { query: s };
  }
  // the host pressed Custom bans: the tab's text back. Ticks kept or lifted, search ticks and Add: lines added.
  // stale: the tab was written from an older list than this one (the table's `list` hash differs: two presses before the
  // first answer arrived, or another host's change), so its "Banned now" lines can't say what to lift or re-add: they
  // are left alone and the host told; its search ticks and Add: lines still count.
  async function applyBody(text, said, stale = false) {
    const lines = String(text).split(/\r\n|\r|\n/);
    let part = "head";
    const adds = [], keep = new Set(), typed = [], picks = [];
    let sawBanned = false, sectionQ = null, staleSkipped = 0;
    for (const raw of lines) {
      const line = raw.trim();
      // (a heading with text after it on the same line: "Add: Sol Ring" is an Add: line)
      const head = /^(Add|Banned now):\s*(.*)$/i.exec(line);
      if (head) {
        part = head[1].toLowerCase() === "add" ? "add" : "banned";
        if (part === "banned") sawBanned = true;
        if (!head[2]) continue;
      }
      const sq = /^Search "(.*)": .*$/.exec(line);
      if (sq) { part = "search"; sectionQ = sq[1]; continue; }
      const txt = head ? head[2] : line;
      if (!txt || part === "head") continue;
      if (part === "add") { const t = tickOf(txt); adds.push(t ? t.rest : txt); continue; }
      if (part === "banned") {
        if (txt === "(none)") continue;
        const t = tickOf(txt);
        if (t && !t.on) continue; // (unticked: lifted)
        const r = ruleOfLine(t ? t.rest : txt);
        if (r.rule && validRule(r.rule) && list().some((x) => ruleKey(x) === ruleKey(r.rule))) keep.add(ruleKey(r.rule));
        else if (stale && r.rule) staleSkipped++; // (maybe lifted since the tab was written: not put back)
        else typed.push(r.rule ? r.rule : r.query);
        continue;
      }
      // part === "search"
      const t = tickOf(txt);
      if (!t || !t.on || !t.rest) continue;
      picks.push(t.rest);
    }
    // (the section picked from is done with: dropped before anything below makes a new one)
    const pickQ = sectionQ ?? search?.q ?? "";
    if (picks.length) search = null;
    // (a tab with no "Banned now:" line lifts nothing: the host's text is not the list any more)
    if (sawBanned) {
      const gone = list().filter((r) => !keep.has(ruleKey(r)));
      if (stale) {
        if (gone.length || staleSkipped) said.push('The tab was written before the last change to the list, so its "Banned now" lines were left as they are. It is written again now: change it there and press Custom bans again.');
      } else if (gone.length) {
        rules = list().filter((r) => keep.has(ruleKey(r)));
        said.push(`Lifted: ${gone.map(ruleName).join("; ")}.`);
      }
    } else if (list().length) said.push('The tab has no "Banned now:" line, so no ban was lifted.');
    for (const x of typed) {
      if (typeof x === "string") await resolve(x, said);
      else if (x.k === "card") await resolve(`card: ${x.v}`, said);
      else if (x.k === "keyword") await resolve(`keyword: ${x.v}`, said);
      else if (validRule(x)) add(x, said);
    }
    for (const p of picks) {
      if (/^ALL:/i.test(p)) { if (pickQ.trim()) add({ k: "text", v: pickQ.replace(/\s+/g, " ").trim() }, said); continue; }
      if (/^\.\.\./.test(p)) continue;
      // (a Colour: or Keyword: option as ruleOfLine reads a Banned now line; else a card's name)
      const r = ruleOfLine(p).rule;
      if (r && r.k === "colour") add(r, said);
      else if (r && r.k === "keyword") await resolve(`keyword: ${r.v}`, said);
      else { const n = exactName(p); if (n) add({ k: "card", v: n }, said); else said.push(`No card is named "${p}".`); }
    }
    for (const a of adds) await resolve(a, said);
  }

  const words = () => { const n = list().length; return n ? `${n} rule${n === 1 ? "" : "s"}` : "none"; };
  const pointer = () => `Custom bans: ${words()} (see the Notebook, tab "Custom bans").`;
  // the table's "custombans" message: { host, body, search, list }. list: the hash of the list the table last wrote the
  // tab from (absent: unknown, the tab taken as current). The answer's write is false when the table must not rewrite a
  // tab it already has (a non-host's press: the host may be part way through ticking it).
  async function handle(m = {}) {
    const before = hash();
    const said = [];
    const q = typeof m.search === "string" ? m.search.trim() : "";
    const hasBody = typeof m.body === "string" && !!m.body.trim();
    if (m.host !== true) {
      if (q) said.push("Only the host can change custom bans.");
      said.push(pointer());
    } else {
      if (warning) { said.push(`Custom bans: ${warning}`); warning = null; }
      if (hasBody) await applyBody(m.body, said, typeof m.list === "string" && m.list !== before);
      if (q) await resolve(q, said);
      if (!said.length) said.push(pointer());
    }
    const changed = hash() !== before;
    if (changed) {
      const err = await save();
      if (err) said.push(`Custom bans: not saved to the file (${err}); they hold until the bridge stops.`);
    }
    return { ...message(), said: said.join("\n"), changed, ...(m.host !== true && hasBody ? { write: false } : {}) };
  }
  // what the table is sent: the counts, the tab's text and (with rules) the list's hash, which it sends back
  function message() { const h = hash(); return { rules: list().length, cards: counts().n, body: body(), ...(h ? { list: h } : {}) }; }

  // ── the deck check ──
  // A deck's cards (the engine's names: commanders, main deck, a 60-card format's sideboard) against the rules: one
  // problem line, names grouped by rule, or none. Colour, keyword and text rules need the card text: without it, a line
  // says so (and it is asked for) rather than letting a deck through unchecked. With it, a card it doesn't name (an
  // engine name Scryfall spells otherwise) is checked against the card bans only.
  function deckProblems(names) {
    const rs = list();
    if (!rs.length) return [];
    const uniq = [...new Set(names.filter(Boolean))];
    const T = rs.some((r) => r.k !== "card") ? cardText() : null;
    const groups = [];
    const cardHits = [];
    for (const n of uniq) { const keys = nameKeys(n); if (rs.some((r) => r.k === "card" && bansName(r, keys))) cardHits.push(n); }
    if (cardHits.length) groups.push(few(cardHits));
    if (T) {
      const entries = uniq.map((n) => [n, entryOf(T, n)]).filter(([, e]) => e);
      for (const r of rs) {
        if (r.k === "card") continue;
        const hits = entries.filter(([, e]) => bans(r, e)).map(([n]) => n);
        if (hits.length) groups.push(`${ruleWords(r)}: ${few(hits)}`);
      }
    }
    const out = groups.length ? [`custom bans (house rules): ${groups.join("; ")}`] : [];
    if (!T && rs.some((r) => r.k !== "card")) {
      askText();
      out.push("custom bans (house rules): the card text isn't downloaded yet, so the colour, keyword and text bans can't be checked; it is being fetched: press READY again in a minute");
    }
    return out;
  }

  return { handle, message, body, hash, deckProblems, cardFacts, rules: () => list().map((r) => ({ ...r })), resolve, applyBody, _search: () => search,
    _setText: (d) => { fixed = d ? indexText(d) : null; countCache = { key: null, n: 0, perRule: [] }; } };
}

module.exports = { createCustomBans, indexText, textNorm, slugOf, ruleLine, ruleKey, LIST_MAX };
