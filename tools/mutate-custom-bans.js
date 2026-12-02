// Break-it for the custom bans (tests/test_bridge_custom_bans.js, docs/custom-bans-spec.md): each mutation switches one
// piece off in a COPY (bridge/*.mutant.js, git-ignored; the live files are never written), runs the test on the copies
// (CUSTOM_BANS_PATH, LEGALITY_PATH, WORKER_PATH, BRIDGE_PATH) and requires the named check to fail. At the end the
// copies are deleted and the live files checked unchanged by sha256.
//   node tools/mutate-custom-bans.js [label pattern]
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const sha = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
const TEST = "tests/test_bridge_custom_bans.js";
const CB = "bridge/custom-bans.js", L = "bridge/legality.js", W = "bridge/legality-worker.js", B = "bridge/bridge.js";
const MUT = { [CB]: "bridge/custom-bans.mutant.js", [L]: "bridge/legality.mutant.js", [W]: "bridge/legality-worker.mutant.js", [B]: "bridge/bridge.mutant.js" };

// [label, file, from, to, check that must fail]: `from` must occur exactly once
const MUTATIONS = [
  ["no API lookup for a Scryfall link", CB, 'if (host === "scryfall.com" && parts[0] === "card" && parts.length >= 3) {', "if (false) {", "link: a Scryfall card link asks Scryfall's API by set and number, and bans that card"],
  ["the API request without our headers", CB, "{ headers: HEADERS, signal }", "{ signal }", "link: the API request names us and asks for JSON"],
  ["no spacing between requests", CB, "if (wait > 0) await o.sleep(wait);", "", "link: two links at once are spaced (Scryfall's 50-100 ms)"],
  ["no slug fallback", CB, "else if (parts[3]) name = nameBySlug(parts[3]);", "", "link: Scryfall not answering, the link's slug finds the card (a split card's too)"],
  ["other sites' links not read", CB, "for (const p of parts.slice().reverse()) { name = nameBySlug(slugOf(p)); if (name) break; }", "", "link: another site's card page by its last part"],
  ["a Scryfall search link taken", CB, 'if (host === "scryfall.com" && parts[0] === "search") {', "if (false) {", "link: a Scryfall search link is refused, said"],
  ["colour letters not read", CB, "return letters && /^[wubrgc]$/.test(w)", "return false && /^[wubrgc]$/.test(w)", "prefix: colour:/color: words and letters, colourless only typed"],
  ["an unknown keyword added", CB, "const kw = T.keywords.get(rest.toLowerCase());", "const kw = T.keywords.get(rest.toLowerCase()) || rest;", "prefix: keyword: a known keyword as printed; an unknown one said, nothing added"],
  ["text: offers colour and keyword too", CB, 'always: kind === "text"', "always: false", "prefix: text: always the choice (ALL first, no colour or keyword option)"],
  ["card: prefix not read", CB, 'if (kind === "card") {', "if (false) {", "prefix: card: an exact name added; no such card said"],
  ["a face's name not the card's", CB, "if (e && typeof e.n === \"string\") return T.byName.get(normName(e.n)) || null;", "if (e && typeof e.n === \"string\") return T.byName.get(k) || null;", "exact name: typed plain, a back face and a split half find the whole card"],
  ["the same card added twice", CB, "if (list().some((r) => ruleKey(r) === k)) { said.push(", "if (false) { said.push(", "exact name: the same card twice is said, not added twice"],
  ["no Colour option", CB, "if (col) options.push(", "if (false) options.push(", "ambiguous: a colour word offers ALL, Colour, then the names"],
  ["text matches before names", CB, "const all = [...nameHits, ...textHits];", "const all = [...textHits, ...nameHits];", "ambiguous: a keyword offers Keyword; names first, then text matches, each alphabetical"],
  ["the type line not searched", CB, "!named.has(e.n) && (e.o.includes(qt) || e.t.includes(qt))", "!named.has(e.n) && e.o.includes(qt)", "ambiguous: the type line counts as text"],
  ["an empty section kept", CB, "if (!all.length && !always && !col && !kw) return null;", "", "ambiguous: nothing matching is said, no section"],
  ["no cap at 150", CB, "names: all.slice(0, LIST_MAX)", "names: all", "ambiguous: at most 150 cards listed, the rest counted"],
  ["ALL ticked does nothing", CB, "if (/^ALL:/i.test(p)) { if (q.trim()) add(", "if (/^ALL:/i.test(p)) { if (false) add(", "tab: ALL ticked bans the text; a name ticked bans the card"],
  ["a Colour option ticked does nothing", CB, "{ const c = colourOf(m[1], true); if (c) add({ k: \"colour\", v: c }, said); }\n        else if", "{ }\n        else if", "tab: Colour and Keyword options ticked add those rules"],
  ["an unticked ban kept", CB, "if (t && !t.on) continue; // (unticked: lifted)", "", "tab: a ban unticked is lifted, the rest kept"],
  ["nothing lifted", CB, "        rules = list().filter((r) => keep.has(ruleKey(r)));\n", "", "tab: a ban's line deleted is lifted"],
  ["a tab without Banned now lifts all", CB, "if (sawBanned) {", "if (true) {", "tab: a tab without its Banned now line lifts nothing"],
  ["Add: lines ignored", CB, "for (const a of adds) await resolve(a, said);", "", "tab: Add: lines, an exact name added at once, an ambiguous one becomes a search"],
  ["a non-host changes things", CB, "if (m.host !== true) {", "if (false) {", "non-host: a search or the tab changes nothing; the count and the Notebook pointer said"],
  ["card bans not in the deck line", CB, "if (cardHits.length) groups.push(few(cardHits));", "", "deck check: one line, names grouped per rule kind"],
  ["split halves not matched", CB, "return new Set([normName(name), normName(s), ...s.split(\" // \").map(normName)].filter(Boolean));", "return new Set([normName(name), normName(s)].filter(Boolean));", "deck check: a split half and a front face match their card's ban (and back)"],
  ["colour = exact identity", CB, 'return r.v === "C" ? e.ci === "" : e.ci.includes(r.v);', 'return r.v === "C" ? e.ci === "" : e.ci === r.v;', "deck check: hybrid colours count by colour identity; type line by text"],
  ["deck check skips the type line", CB, "return e.o.includes(q) || e.t.includes(q); }", "return e.o.includes(q); }", "deck check: hybrid colours count by colour identity; type line by text"],
  ["the hash depends on order", CB, ".update(JSON.stringify(list().map(ruleKey).sort()))", ".update(JSON.stringify(list().map(ruleKey)))", "hash: none is empty; a change changes it; the order doesn't"],
  ["a change not saved", CB, "if (changed) await save();", "", "file: a change is saved and a new bridge reads it back"],
  ["a bad rule read from the file", CB, "if (!validRule(r) || seen.has(ruleKey(r))) continue;", "if (typeof r?.v !== \"string\" || seen.has(ruleKey(r))) continue;", "file: a broken file is said and read as none; a bad rule in it is left out"],
  ["the card text asked for every time", CB, "if (textAskedAt !== null && o.now() - textAskedAt < TEXT_RETRY_MS) return false;", "", "no card text: a search says so and asks for it once"],
  ["no card text lets a colour-banned deck through", CB, "if (!T && rs.some((r) => r.k !== \"card\")) {", "if (false) {", "no card text: a deck under a colour ban isn't let through; card bans still checked"],
  ["the card text never read again", CB, "if (stamp === null) { text = { stamp: null, index: null }; return null; }", "if (stamp === null || text.gone) { text = { stamp: null, index: null, gone: true }; return null; }", "no card text: once it arrives the file is read, and the asker told"],
  ["faces' text not kept", L, "{ out.cards.set(n, status); if (te) out.text.set(n, te); }", "{ out.cards.set(n, status); }", "legality: the reduction keeps each card's text under every name the cache has"],
  ["a missing text not downloaded the same day", L, "const needText = !!text && !fs.existsSync(textFile());", "const needText = false;", "legality: a refresh writes card-text.json beside the cache; asked for text, the same day's file is downloaded"],
  ["the text not put in place", L, "if (fs.existsSync(tmpText)) { try {", "if (false) { try {", "legality: a refresh writes card-text.json beside the cache; asked for text, the same day's file is downloaded"],
  ["the worker writes no text", W, "if (textFile) fs.writeFileSync(textFile,", "if (false) fs.writeFileSync(textFile,", "legality: a refresh writes card-text.json beside the cache; asked for text, the same day's file is downloaded"],
  ["no tab after hello", B, 'if (!m.again) guarded("custom bans", () => toTTS(', 'if (false) guarded("custom bans", () => toTTS(', "bridge: hello sends the tab's body"],
  ["the bridge lets a non-host change them", B, "const r = await customBans.handle(m);", "const r = await customBans.handle({ ...m, host: true });", "bridge: a non-host's search refused"],
  ["the answer not to the presser", B, "...(m.color ? { color: m.color } : {}), changed: r.changed", "changed: r.changed", "bridge: the host's search bans, said to the host, the file saved"],
  ["no custom bans in the deck check", B, "if (asList(entry.library).length) problems.push(...customBans.deckProblems(", "if (false) problems.push(...customBans.deckProblems(", "bridge: a deck with a custom-banned card is refused, the line in its alert"],
  ["a ready deck without the hash", B, ", ...(customBans.hash() ? { bans: customBans.hash() } : {}) };", " };", "bridge: a ready deck carries the custom bans hash"],
  ["no re-check on a change", B, 'guarded("custom bans re-check", recheckCustomBans);', "", "bridge: a change between games re-checks the READY decks"],
  ["the start doesn't say older custom bans", B, "const oldBans = notReady.filter((c) => sameRules(c, deckRules));", "const oldBans = [];", "bridge: a READY under older custom bans can't start"],
  ["readyFor ignores the custom bans", B, ' && (readyDecks[c].bans || "") === customBans.hash();', ";", "bridge: a READY under older custom bans can't start"],
];

const NAMES = [...new Set(MUTATIONS.map((m) => m[4]))];
function runTest(env = {}) {
  const r = spawnSync(process.execPath, [TEST], { cwd: ROOT, encoding: "utf8", timeout: 600000, env: { ...process.env, ...env } });
  const out = (r.stdout || "") + (r.stderr || "");
  const failed = out.split("\n").filter((l) => l.startsWith("FAIL ")).map((l) => NAMES.find((n) => l.startsWith(`FAIL ${n}:`) || l === `FAIL ${n}`) || l.slice(5, 90));
  if (r.status !== 0 && !failed.length) failed.push(`exit ${r.status}: ${out.split("\n").slice(-3).join(" ").slice(0, 160)}`);
  return failed;
}
// the copies for one mutation: the mutated file, and the files that load it pointed at the copy
function writeCopies(rel, text) {
  const files = {};
  const read = (r) => fs.readFileSync(path.join(ROOT, r), "utf8");
  files[MUT[rel]] = text;
  if (rel === CB) files[MUT[B]] = read(B).replace('require("./custom-bans")', 'require("./custom-bans.mutant")');
  if (rel === L) files[MUT[W]] = read(W).replace('require("./legality.js")', 'require("./legality.mutant.js")');
  for (const [f, t] of Object.entries(files)) fs.writeFileSync(path.join(ROOT, f), t);
  const env = {};
  if (files[MUT[CB]]) env.CUSTOM_BANS_PATH = path.join(ROOT, MUT[CB]);
  if (files[MUT[L]]) env.LEGALITY_PATH = path.join(ROOT, MUT[L]);
  if (files[MUT[W]]) env.WORKER_PATH = path.join(ROOT, MUT[W]);
  if (files[MUT[B]]) env.BRIDGE_PATH = path.join(ROOT, MUT[B]);
  return { env, files: Object.keys(files) };
}
const removeCopies = () => { for (const f of Object.values(MUT)) { try { fs.unlinkSync(path.join(ROOT, f)); } catch { /* none */ } } };

const only = process.argv[2] ? new RegExp(process.argv[2], "i") : null;
const live = Object.fromEntries([CB, L, W, B].map((f) => [f, sha(path.join(ROOT, f))]));
const base = runTest();
console.log(base.length ? `BASELINE FAILS: ${base.join(" | ")}` : "baseline: green");
if (base.length) process.exit(1);
let missed = 0;
const list = MUTATIONS.filter(([label]) => !only || only.test(label));
try {
  for (const [label, rel, from, to, name] of list) {
    const text = fs.readFileSync(path.join(ROOT, rel), "utf8");
    if (text.split(from).length !== 2) { console.log(`NOT APPLIED ${label}: the code to break is not there once`); missed++; continue; }
    const { env } = writeCopies(rel, text.replace(from, () => to));
    let failed;
    try { failed = runTest(env); } finally { removeCopies(); }
    const hit = failed.includes(name);
    if (!hit) missed++;
    console.log(`${hit ? "caught  " : "MISSED  "} ${label}: ${failed.slice(0, 3).join(" | ") || "nothing failed"}`);
  }
} finally { removeCopies(); }
const changed = Object.entries(live).filter(([f, h]) => sha(path.join(ROOT, f)) !== h).map(([f]) => f);
if (changed.length) { console.log(`LIVE FILES CHANGED: ${changed.join(", ")}`); process.exit(100); }
console.log(`${list.length - missed} of ${list.length} caught by name; live files unchanged (sha256)`);
process.exit(missed ? 1 : 0);
