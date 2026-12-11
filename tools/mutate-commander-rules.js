// Break-it for the deck construction checks per format (tests/test_bridge_commander_rules.js; docs/format-banlist-spec.md
// §5.1, §5.4, §12): each mutation switches one rule off in a COPY of its file and runs the test, which must fail the check
// the mutation names (a crash, or another check failing instead, is a survivor). As tools/mutate-format-rules.js:
// bridge/bridge.js is copied to bridge/bridge.mutant.js (BRIDGE_PATH); bridge/format-rules.js and bridge/custom-bans.js
// to their .mutant.js copies, with a bridge copy that requires them; bridge/legality.js to legality.mutant.js
// (LEGALITY_PATH, the test's own identity checks). The real files are never written: their sha256 is checked before and
// after each run, and the copies are removed.
//   node tools/mutate-commander-rules.js [label pattern]
require("./restore-on-interrupt"); // (a mutated source file is put back on exit or Ctrl+C)
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const TEST = "tests/test_bridge_commander_rules.js";
const sha = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
const B = "bridge/bridge.js", F = "bridge/format-rules.js", C = "bridge/custom-bans.js", L = "bridge/legality.js";
const copyOf = (f) => path.join(ROOT, f.replace(/\.js$/, ".mutant.js"));
// [label, file, from, to, the check that must fail]: `from` must occur exactly once
const MUTATIONS = [
  // ── bridge/format-rules.js: the colour identity ──
  ["identity: not checked", F, "if (outside.length) lines.push(`Not in", "if (false) lines.push(`Not in", "identity: the owner's example, Killian with Counterspell and an Island"],
  ["identity: the first commander's only", F, "const allowed = new Set(cis.join(\"\"));", "const allowed = new Set(cis[0]);", "identity: a pair's colours are combined"],
  ["identity: basic lands let through", F, "      if (cmd.includes(n)) continue;\n      const ci = facts(n).ci;", "      if (cmd.includes(n) || /^(Plains|Island|Swamp|Mountain|Forest)$/.test(n)) continue;\n      const ci = facts(n).ci;", "identity: the owner's example, Killian with Counterspell and an Island"],
  ["identity: a card without data let through unsaid", F, "      if (typeof ci !== \"string\") { unchecked.add(n); continue; }", "      if (typeof ci !== \"string\") continue;", "data: a card the text lacks is unchecked"],
  // ── eligibility ──
  ["eligible: legendary not needed", F, "if ((legendary && creature) ||", "if (creature ||", "eligible: not legendary"],
  ["eligible: no Vehicles or Spacecraft", F, "const vehicle = /\\bVehicle\\b/.test(type) || (", "const vehicle = false && (", "eligible: a legendary creature, a Vehicle, a creature Spacecraft, Grist"],
  ["eligible: Grist's rule left out", F, " || vehicle || /isn't on the battlefield, it's an? [^.]*\\bcreature\\b/i.test(text);", " || vehicle;", "eligible: a legendary creature, a Vehicle, a creature Spacecraft, Grist"],
  ["eligible: a Background alone", F, "const background = p.background && chooserBeside(i);", "const background = p.background;", "eligible: a Background alone"],
  ["eligible: the lines not said", F, "  if (cannot.length) lines.push(`can't be your commander:", "  if (false) lines.push(`can't be your commander:", "eligible: not legendary"],
  // ── pairs ──
  ["pair: not checked", F, "if (cmd.length === 2 && pair[0] && pair[1] && !validPair(pair[0], pair[1])) {", "if (false) {", "pair: one without Partner"],
  ["pair: Partner with anyone", F, "if (a.partnerWith && b.partnerWith && a.partnerWith === key(front(b.name, \" // \")) && b.partnerWith === key(front(a.name, \" // \"))) return true;", "if (a.partnerWith && b.partnerWith) return true;", "pair: two Partner with, not each other"],
  ["pair: Partner— any kind", F, "if (a.group && a.group === b.group) return true;", "if (a.group || b.group) return true;", "pair: Friends forever with plain Partner"],
  ["pair: Choose a Background with anyone", F, "if ((a.chooser && b.background) || (b.chooser && a.background)) return true;", "if (a.chooser || b.chooser) return true;", "pair: Choose a Background with a commander that isn't a Background"],
  ["pair: Doctor's companion with anyone", F, "if ((a.companion && b.doctor) || (b.companion && a.doctor)) return true;", "if (a.companion || b.companion) return true;", "pair: Doctor's companion without a Doctor"],
  ["pair: Partner with not read", F, "if ((m = /^Partner with ([^(]+?)\\s*(?:\\(|$)/i.exec(l))) out.partnerWith = key(m[1]);", "if (false) out.partnerWith = null;", "pair: Pir, Imaginative Rascal and Toothy, Imaginary Friend"],
  ["pair: three commanders allowed", F, "if (cmd.length > 2) lines.push", "if (cmd.length > 3) lines.push", "pair: three commanders"],
  // ── Pauper Commander ──
  ["pauper: rarity ignored", F, "else if (u === false) cannot.push", "else if (false) cannot.push", "pauper commander: never printed at uncommon"],
  ["pauper: any card type", F, "if (!creature && !background) cannot.push(`${n} (not a creature)`);", "if (false) cannot.push(`${n} (not a creature)`);", "pauper commander: not a creature"],
  ["pauper: unknown rarity let through unsaid", F, "else if (u == null) unchecked.add(n);", "else if (u == null) {}", "pauper commander: rarity unknown is unchecked, not a problem"],
  // ── the data ──
  ["data: no card text not detected", F, "if (cmd.length && opts.facts(cmd[0]) === undefined) return { lines, unchecked: [], noData: true };", "", "data: no card text at all"],
  ["data: no card text not said", F, "if (cc.noData) return \"colour identity", "if (false) return \"colour identity", "no card data at all: ready, said not checked"],
  ["data: unchecked cards not said", F, "    if (un) warnings.push(un);\n", "", "no card text: the cache's identity still stops an off-colour card"],
  ["named formats: warnings, not problems", F, "    problems.push(...cc.lines);\n", "    warnings.push(...cc.lines);\n", "commander: cards outside the colour identity stop the deck"],
  // ── bridge/bridge.js ──
  ["bridge: no card data given", B, "facts: cardFacts, uncommon: printedUncommon };", "uncommon: printedUncommon };", "commander: cards outside the colour identity stop the deck"],
  ["bridge: the cache's identity not used", B, "  if (typeof ci === \"string\") return { type: null, text: null, ci };\n", "", "no card text: the cache's identity still stops an off-colour card"],
  ["bridge: Forge's rarities not read", B, "  if (!uncommonSet) return null;\n  return [", "  return null;\n  return [", "paupercommander: a commander that can't be one stops the deck"],
  ["bridge: Casual Commander not checked", B, "problems.push(...formatRules.commanderChecks(formatRules.DEFAULT_FORMAT, cards, commanders, { facts: cardFacts }).lines);", "void 0;", "casual commander: outside the colour identity stops the deck"],
  ["bridge: Casual Commander only warns", B, "problems.push(...formatRules.commanderChecks(formatRules.DEFAULT_FORMAT, cards, commanders, { facts: cardFacts }).lines);", "warnings.push(...formatRules.commanderChecks(formatRules.DEFAULT_FORMAT, cards, commanders, { facts: cardFacts }).lines);", "casual commander: outside the colour identity stops the deck"],
  ["bridge: Casual 100 only warns", B, "total !== 100) problems.push(`${total} cards: Commander", "total !== 100) warnings.push(`${total} cards: Commander", "casual commander: 99 cards stop the deck"],
  ["bridge: Casual singleton only warns", B, "    if (over.length) problems.push(`more than one copy of: ${over", "    if (over.length) warnings.push(`more than one copy of: ${over", "casual commander: two of a non-basic stop the deck"],
  ["bridge: Casual copy limits ignored", B, "counts[n] > (typeof l === \"number\" ? l : 1)", "counts[n] > 1", "casual commander: nine Nazgûl (its own limit) is ready"],
  // ── bridge/custom-bans.js: the card text by name ──
  ["card text: not found", C, "      if (e && typeof e.n === \"string\") return e;\n", "", "commander: a legal 100-card deck is ready"],
  // ── bridge/legality.js: the cache's identity ──
  ["legality: identity by the exact key only", L, "for (const n of [normName(name), normName(slashes(name))]) if (Object.hasOwn(id, n)", "for (const n of [String(name)]) if (Object.hasOwn(id, n)", "legality: identity by name, however written"],
  // ── the shape (already built, proven again end to end here) ──
  ["shape: 99 cards allowed", F, "if (total !== 100) problems.push", "if (total > 100) problems.push", "commander: 99 cards stop the deck"],
  ["shape: 101 cards allowed", F, "if (total !== 100) problems.push", "if (total < 100) problems.push", "commander: 101 cards stop the deck"],
  ["shape: a card's own limit ignored", F, "const extra = names.filter((n) => !isBasic(n) && limit(n) !== \"any\" && counts.get(n) > (typeof limit(n) === \"number\" ? limit(n) : 1));", "const extra = names.filter((n) => !isBasic(n) && counts.get(n) > 1);", "commander: Relentless Rats, Shadowborn Apostle, Nazgul 9 and basics any number"],
  ["shape: a number limit read as any", F, "counts.get(n) > (typeof limit(n) === \"number\" ? limit(n) : 1));", "counts.get(n) > (typeof limit(n) === \"number\" ? 99 : 1));", "commander: an 8th Seven Dwarves and a 10th Nazgûl are too many"],
  ["shape: 59 cards allowed", F, "if (cards.length < 60) problems.push", "if (cards.length < 59) problems.push", "standard: 59 cards stop the deck"],
  ["shape: 16 in the sideboard allowed", F, "if (sideboard.length > 15) problems.push", "if (sideboard.length > 16) problems.push", "standard: 16 in the sideboard stop the deck"],
  ["shape: the sideboard not counted in the 4", F, "const k = own ? inMain.get(n) || 0 : counts.get(n);", "const k = inMain.get(n) || 0;", "standard: a 5th copy in the sideboard stops the deck"],
  ["shape: restricted 2 allowed", F, "st.get(n) === \"r\" && counts.get(n) > 1);", "st.get(n) === \"r\" && counts.get(n) > 2);", "vintage: two of a restricted card stop the deck"],
  ["shape: basics limited", B, "isBasic: (n) => BASICS.has(normName(n)), limit: (n) => limits.get(normName(n)), facts", "isBasic: () => false, limit: (n) => limits.get(normName(n)), facts", "commander: a legal 100-card deck is ready"],
];

const pattern = process.argv.slice(2).find((a) => !a.startsWith("--"));
const only = pattern ? new RegExp(pattern, "i") : null;
const FILES = [B, F, C, L];
const pristine = Object.fromEntries(FILES.map((f) => [f, sha(path.join(ROOT, f))]));
const checkPristine = () => {
  for (const [f, h] of Object.entries(pristine)) if (sha(path.join(ROOT, f)) !== h) { console.log(`REAL FILE CHANGED: ${f}`); process.exit(100); }
};
const clean = () => { for (const f of FILES) fs.rmSync(copyOf(f), { force: true }); };
// the copies for one mutation of `file` (null: unchanged copies); the test's environment
function writeCopies(file, mutated) {
  const real = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
  if (file === L) { fs.writeFileSync(copyOf(L), mutated ?? real(L)); return { LEGALITY_PATH: copyOf(L) }; }
  let bridge = file === B ? mutated ?? real(B) : real(B);
  if (file === F) {
    fs.writeFileSync(copyOf(F), mutated ?? real(F));
    bridge = bridge.replace('require("./format-rules")', 'require("./format-rules.mutant")');
  }
  if (file === C) {
    fs.writeFileSync(copyOf(C), mutated ?? real(C));
    bridge = bridge.replace('require("./custom-bans")', 'require("./custom-bans.mutant")');
  }
  fs.writeFileSync(copyOf(B), bridge);
  return { BRIDGE_PATH: copyOf(B), ...(file === F ? { FORMAT_RULES_PATH: copyOf(F) } : {}) };
}
const runTest = (extra) => {
  const env = { ...process.env };
  delete env.BRIDGE_PATH; delete env.FORMAT_RULES_PATH; delete env.LEGALITY_PATH; delete env.UPDATE;
  Object.assign(env, extra || {});
  const r = spawnSync(process.execPath, [path.join(ROOT, TEST)], { encoding: "utf8", timeout: 600000, maxBuffer: 1 << 26, env });
  const failed = [];
  for (const line of String(r.stdout).split("\n")) if (/^FAIL /.test(line)) failed.push(line.slice(5, 140));
  const crashed = /^CRASH /m.test(String(r.stdout)) || (r.status !== 0 && !failed.length);
  if (crashed) failed.unshift(`(crashed) ${String(r.stdout).split("\n").find((l) => l.startsWith("CRASH")) || `exit ${r.status} ${String(r.stderr).slice(0, 200)}`}`);
  return { failed, crashed };
};
// (the test must pass on the real files first, and on unchanged copies: a copy that fails by itself proves nothing)
{
  const base = runTest(null);
  if (base.failed.length) { console.log(`BASELINE FAILS: ${base.failed.join(" | ")}`); process.exit(1); }
  for (const f of FILES) {
    let r;
    try { r = runTest(writeCopies(f, null)); } finally { clean(); checkPristine(); }
    if (r.failed.length) { console.log(`UNCHANGED COPY FAILS (${f}): ${r.failed.join(" | ")}`); process.exit(1); }
  }
}
let survived = 0, caught = 0;
for (const [label, file, from, to, want] of MUTATIONS) {
  if (only && !only.test(label)) continue;
  const src = fs.readFileSync(path.join(ROOT, file), "utf8");
  const n = src.split(from).length - 1;
  if (n !== 1) { console.log(`NOT APPLIED (${n} matches) ${label}`); survived++; continue; }
  let r;
  try { r = runTest(writeCopies(file, src.replace(from, () => to))); } finally { clean(); checkPristine(); }
  const named = !r.crashed && r.failed.some((f) => f.startsWith(want.slice(0, 130)));
  if (named) { caught++; console.log(`caught   ${label}: ${want}${r.failed.length > 1 ? ` (+${r.failed.length - 1})` : ""}`); }
  else { survived++; console.log(`SURVIVED ${label}${r.failed.length ? ` (failed instead: ${r.failed.slice(0, 2).join(" | ")})` : ""}`); }
}
console.log(`${caught} caught, ${survived} survived; the real files unchanged (sha256), the copies removed`);
process.exit(survived ? 1 : 0);
