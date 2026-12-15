// Break-it for the bracket engine and data (tests/test_bracket_engine.js, docs/bracket-engine-spec.md): each mutation
// changes one piece in a COPY (bridge/*.mutant.js, git-ignored; the live files are never written), runs the test on the
// copies (BRACKET_ENGINE_PATH, BRACKET_DATA_PATH, LIVE=0) and requires the named check to fail. At the end the copies
// are deleted and the live files checked unchanged by sha256. Prints a caught/escaped table and a grade.
//   node tools/mutate-bracket-engine.js [label pattern]
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const sha = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
const TEST = "tests/test_bracket_engine.js";
const E = "bridge/bracket-engine.js", D = "bridge/bracket-data.js";
const MUT = { [E]: "bridge/bracket-engine.mutant.js", [D]: "bridge/bracket-data.mutant.js" };

// [label, file, from, to, check that must fail (a prefix of its name), note]: `from` must occur exactly once
const MUTATIONS = [
  ["GC limit 3 -> 4 in the ladder", E, "if (sum(F.GC) > 3 ||", "if (sum(F.GC) > 4 ||", "GC 4: bracket 4"],
  ["any GC no longer P", E, "|| cards.some((c) => c.flags & F.GC)) return \"P\";", ") return \"P\";", "GC 1: bracket 3"],
  ["Spellbook's own letter: extra turns chain at 3, not 2", E, "sum(F.ET) >= 2)", "sum(F.ET) >= 3)", "two extra-turn cards: 4 (Spellbook's own letter R)"],
  ["Spellbook's own letter: one extra-turn card not Core", E, "if ((!house && sum(F.ET) >= 1) ||", "if ((!house && sum(F.ET) >= 2) ||", "one extra-turn card: no floor"],
  ["house ladder keeps Spellbook's Core rung for one extra-turn card", E, "if ((!house && sum(F.ET) >= 1) ||", "if ((sum(F.ET) >= 1) ||", "one extra-turn card: no floor"],
  // WotC 2026-12-14: Game Changers and permanent fast mana (spec §2.3)
  ["G > 6 -> 5 off by one (G 7 reads 4)", E, "const gcFloor = nGc > 6 ? 5", "const gcFloor = nGc > 7 ? 5", "GC 7: bracket 5"],
  ["G 6 -> 5 (cap one too low)", E, "const gcFloor = nGc > 6 ? 5", "const gcFloor = nGc > 5 ? 5", "GC 6: still 4"],
  ["M > 3 -> 5 dropped", E, "fastFloor = nFast > 3 ? 5 : nFast ? 4 : 1;", "fastFloor = nFast ? 4 : 1;", "fast mana M 4: 5"],
  ["M 3 -> 5 (cap one too low)", E, "fastFloor = nFast > 3 ? 5", "fastFloor = nFast > 2 ? 5", "fast mana M 3: 4"],
  ["M >= 1 -> 4 dropped", E, "fastFloor = nFast > 3 ? 5 : nFast ? 4 : 1;", "fastFloor = nFast > 3 ? 5 : 1;", "fast mana M 1 (G 1): 4"],
  ["G 4 floor needs 5", E, "nGc > 3 ? 4 : nGc ? 3 : 1", "nGc > 4 ? 4 : nGc ? 3 : 1", "GC 4: bracket 4"],
  ["G 1 floor dropped", E, "nGc > 3 ? 4 : nGc ? 3 : 1", "nGc > 3 ? 4 : 1", "GC 3: still bracket 3"],
  ["the fast-mana floor not raised", E, "  raise(fastFloor);\n", "", "fast mana M 1 (G 1): 4"],
  ["fast mana counted without the Game Changer flag", E, "const fast = gc.filter((c) => c.flags & F.FAST_MANA);", "const fast = cards.filter((c) => c.flags & F.FAST_MANA);", "fast mana: the flag without the Game Changer flag"],
  ["fast mana counted by card, not copies", E, "nFast = qtyOf(fast)", "nFast = fast.length", "fast mana M 4 by copies: 5"],
  ["Sol Ring on the fast-mana list", D, "\"Ancient Tomb\", \"Chrome Mox\",", "\"Ancient Tomb\", \"Sol Ring\", \"Chrome Mox\",", "fast mana: Sol Ring is never on the list"],
  ["fast-mana flag not set by the build", D, "| (FAST_MANA.has(card.name) ? F.FAST_MANA : 0),", ",", "build: permanent fast mana from the fixed list"],
  ["GC reason's cap words always bracket 3's", E, "const gcCap = (n) => (n > 6 ? \"bracket 4 allows up to 6\" : \"bracket 3 allows up to 3\");", "const gcCap = () => \"bracket 3 allows up to 3\";", "GC 7: bracket 5 (Unlimited), the reason"],
  ["label without WotC's name", E, "`${bracket} (${BRACKET_NAME[bracket]})`", "String(bracket)", "GC 3: labelled with WotC's name"],
  // mass land denial (spec §2.7)
  ["MLD card back to 4", E, "if (mld.length) raise(5);", "if (mld.length) raise(4);", "MLD card: bracket 5"],
  ["MLD combo back to 4", E, "if (k.mld) raise(5);", "if (k.mld) raise(4);", "MLD combo: bracket 5"],
  // two-card combos (spec §2.5)
  ["two-card combo speed split back (slow -> 3)", E, "if (k.et || (k.relevant && k.definitely) || (k.lock && k.definitely)) raise(4);", "if (k.et || (k.relevant && k.definitely && k.speed >= 4) || (k.lock && k.definitely)) raise(4); if (k.relevant && k.definitely) raise(3);", "late two-card combo"],
  ["two-card lock back to 3", E, "if (k.et || (k.relevant && k.definitely) || (k.lock && k.definitely)) raise(4);", "if (k.et || (k.relevant && k.definitely)) raise(4);", "two-card lock combo: 4"],
  ["any lock to 4 (not only two-card)", E, "if (k.et || (k.relevant && k.definitely) || (k.lock && k.definitely)) raise(4);", "if (k.et || (k.relevant && k.definitely) || k.lock) raise(4);", "three-card lock combo: still 3"],
  ["infinite-turns combo off the WotC floor", E, "if (k.et || (k.relevant && k.definitely) || (k.lock && k.definitely)) raise(4);", "if ((k.relevant && k.definitely) || (k.lock && k.definitely)) raise(4);", "an infinite-turns combo: 4", "expected to escape: the ladder's R gives the same 4"],
  // extra turns (spec §2.6, §4b G1)
  ["one extra-turn card raises to 4", E, "if (nEt >= 2 || chainable.length || repeats.length) raise(4);", "if (nEt >= 1 || chainable.length || repeats.length) raise(4);", "one extra-turn card: no floor"],
  ["2+ extra-turn cards set no floor", E, "if (nEt >= 2 || chainable.length || repeats.length) raise(4);", "if (chainable.length || repeats.length) raise(4);", "two extra-turn cards: 4"],
  ["chain sets no floor", E, "if (nEt >= 2 || chainable.length || repeats.length) raise(4);", "if (nEt >= 2 || repeats.length) raise(4);", "chain: Time Warp + Arcane Bombardment"],
  ["repeating permanents set no floor", E, "if (nEt >= 2 || chainable.length || repeats.length) raise(4);", "if (nEt >= 2 || chainable.length) raise(4);", "repeats: one Sage of Hours alone"],
  ["one recur source is enough", E, "engines.length || recurs.length >= 2 ?", "engines.length || recurs.length >= 1 ?", "recur sources: 1 is not enough"],
  ["three recur sources needed", E, "engines.length || recurs.length >= 2 ?", "engines.length || recurs.length >= 3 ?", "recur sources: 2 chain it"],
  ["recur sources ignored", E, "engines.length || recurs.length >= 2 ?", "engines.length ?", "recur sources: 2 chain it"],
  ["chain without needing a spell", E, "et.filter((c) => c.flags & F.SPELL)", "et", "chain: a non-spell extra turn"],
  ["chain reason leaves the recur sources out", E, "const repeat = [...engines, ...recurs];", "const repeat = [...engines];", "recur sources: 2 chain it"],
  ["chain reason with full legend names", E, "list(names(repeat).map(shortName))", "list(names(repeat))", "recur sources: a legend's name is said short"],
  ["gift counted as the deck's", E, "const etAll = cards.filter((c) => (c.flags & F.ET) && !(c.flags & F.ET_OTHER))", "const etAll = cards.filter((c) => (c.flags & F.ET))", "gift card: not the deck's"],
  ["ultimate-only planeswalkers counted", E, "const et = etAll.filter((c) => !ET_UNLIKELY.has(c.name))", "const et = etAll", "unlikely: Ral Zarek + Time Warp"],
  ["votes go to others again (data)", D, "  if (extraTurnIsVote(t)) return false;\n", "  if (extraTurnIsVote(t)) return true;\n", "build: whose extra turn"],
  ["vote not marked (data)", D, "| (extraTurnIsVote(r.text) ? F.ET_VOTE : 0)", "", "build: extra turns: Time Warp is the deck's spell"],
  ["gift read as the deck's (data)", D, "  if (/\\bgift an extra turn\\b/.test(t)) return true;\n", "", "build: whose extra turn"],
  // Game Changer data (spec §2.1, §4b G3, G4)
  ["override: removals not applied", D, "if (override.remove.includes(card.name) && gcMark) gcMark = false;", "", "build: the dated override"],
  ["override: unbans not applied", D, "if (override.unban.includes(card.name) && legalNow === \"banned\") legalNow = \"legal\";", "", "build: the dated override"],
  ["override never retires", D, "const retired = index.override && !index.override.changed.length ?", "const retired = false ?", "refresh: the override is used while Scryfall disagrees"],
  ["override applied after it retired", D, "const override = st.gcOverrideRetired ? null :", "const override = false ? null :", "refresh: the override is used while Scryfall disagrees"],
  ["GC count check off", D, "return n === GC_EXPECTED ?", "return true ?", "refresh: logs the Game Changer count"],
  ["categories stored for every listed card", D, "if ((rec.flags & F.GC) && GC_CATEGORY.has(rec.name))", "if (GC_CATEGORY.has(rec.name))", "build: Game Changer categories stored"],
  ["category not named in the reason", E, "return GC_CATEGORY_NAME[k] ? `${n} (${GC_CATEGORY_NAME[k]})` : n;", "return n;", "categories: shown in the reason"],
  ["the data's flag bits drift from the engine's", D, "ET_VOTE: 512, FAST_MANA: 1024 };", "ET_VOTE: 512, FAST_MANA: 2048 };", "the engine's and the data's flag bits"],
  ["rules change doesn't force a rebuild", D, "&& st.rules === INDEX_RULES) return { ok: true, skipped: \"fresh\", file };", ") return { ok: true, skipped: \"fresh\", file };", "refresh: an index built under older rules"],
  ["infinite-turns combo off the house ladder", E, "|| (!house && sum(F.ET) >= 2) || ks.some((k) => k.et) ||", "|| (!house && sum(F.ET) >= 2) ||", "an infinite-turns combo: 4"],
  ["MLD card off the ladder", E, "|| cards.some((c) => c.flags & F.MLD) || ks.some((k) => k.mld)", "|| ks.some((k) => k.mld)", "MLD card: bracket 4"],
  ["MLD combo off the ladder", E, "|| cards.some((c) => c.flags & F.MLD) || ks.some((k) => k.mld)", "|| cards.some((c) => c.flags & F.MLD)", "MLD combo: bracket 4"],
  ["speed: mana 4 counted mid", E, "mv <= 4 ? 4", "mv < 4 ? 4", "speed mapping 0/4/6/8"],
  ["speed: inaccurate minimum ignored", E, "if (bits & C.INACCURATE) speed += 1;", "", "speed: an inaccurate mana figure"],
  ["library pieces counted", E, "if (pb & P.LIBRARY) continue;", "", "a library piece doesn't count"],
  ["the commander counted as a piece", E, "if ((commanders !== null && commanders.has(idx)) ||", "if (false ||", "3-card combo with Kinnan as commander"],
  ["unknown commanders: no arguable piece", E, "if (commanders === null && isCommander(idx)) arguable += qty;", "if (false) arguable += qty;", "3-card combo, commanders unknown"],
  ["notable prerequisites not arguable", E, "let arguable = (bits & C.NOTABLE ? 1 : 0)", "let arguable = (0)", "notable prerequisites"],
  ["non-borderline not arguable (equivalent)", E, "+ (borderline ? 0 : 1);", "+ 0;", "helper-only combo", "expected to escape: no rung reads 'definitely' without borderline"],
  ["fast two-card needs only borderline", E, "ks.some((k) => k.speed >= 4 && k.relevant && k.definitely)) return \"R\";", "ks.some((k) => k.speed >= 4 && k.borderline && k.definitely)) return \"R\";", "borderline (contextual only) fast two-card"],
  ["lock combos off the ladder", E, "|| ks.some((k) => k.lock) ||", "||", "lock combo: S"],
  ["combos needing another commander kept", E, "if (commanderIdx !== null && combo[4].some(", "if (false && combo[4].some(", "commander combo, Niv in the 99"],
  ["a commander in the 99 counted twice", E, "isCommander ? Math.max(counts.get(canon) || 0, n) :", "isCommander ? (counts.get(canon) || 0) + n :", "names: a commander also in the 99"],
  ["not-legal cards pass", E, "if (cards.some((c) => c.flags & (F.BANNED | F.NOT_LEGAL))) return \"B\";", "if (cards.some((c) => c.flags & F.BANNED)) return \"B\";", "not-legal card: B too"],
  ["1 shown as 1", E, "const bracket = floor === null ? null : Math.max(floor, 2);", "const bracket = floor;", "baseline: nothing flagged"],
  ["orLower on every 2", E, "const orLower = floor === 1;", "const orLower = floor <= 2;", "an Oddball combo"],
  ["faces not looked up", E, "for (const [face, name] of Object.entries(index.faces || {})) if (!byNorm.has(face)) byNorm.set(face, name);", "", "names: case, accents"],
  ["tags not rolled up", D, "for (const id of [t.id, ...ancestorsOf(t.id)])", "for (const id of [t.id])", "build: tags roll up"],
  ["seek tutors kept", D, "!tutorSeek.has(o) &&", "", "build: tutor = tutor family"],
  ["opponent's extra turns counted", D, "EXTRA_TURN_PATTERN.test(f.name) && !EXTRA_TURN_FOR_OPPONENT_PATTERN.test(f.name)", "EXTRA_TURN_PATTERN.test(f.name)", "build: an extra turn for an opponent"],
  ["template combos kept", D, "if (Array.isArray(v.requires) && v.requires.length) { stats.skippedTemplate++; continue; }", "", "build: template and non-public combos"],
  ["no accurate-minimum recovery", D, "else if (alone(bits | C.INACCURATE) === v.bracketTag) {", "else if (false) {", "build: the dump's missing accurate-minimum"],
  ["previewed cards flagged not legal", D, "&& !unreleased ? F.NOT_LEGAL : 0)", "? F.NOT_LEGAL : 0)", "build: flags from Scryfall"],
  ["Scryfall asked without our headers", D, "const r = await fetchImpl(url, { headers: HEADERS, signal: AbortSignal.timeout(60000) });", "const r = await fetchImpl(url, { signal: AbortSignal.timeout(60000) });", "refresh: builds and writes the index"],
  ["Scryfall calls not spaced", D, "await o.sleep(SCRYFALL_GAP_MS);", "", "refresh: builds and writes the index"],
  ["refreshed every time", D, "if (st.lastSuccess && t0 - st.lastSuccess < DAY_MS && st.rules === INDEX_RULES) return { ok: true, skipped: \"fresh\", file };", "", "refresh: under a day old"],
  ["a failure deletes the good index", D, "try { fs.rmSync(tmp, { force: true }); } catch (_) { /* none */ }", "try { fs.rmSync(file, { force: true }); } catch (_) { /* none */ }", "refresh: a failed download keeps"],
  ["a short download accepted", D, "if (index.counts.cards < MIN_CARDS && !opts.allowSmall)", "if (false)", "refresh: a short download is refused"],
  ["escaped quotes end a string", D, "else if (c === 92) esc = true;", "", "stream: the array's objects only"],
];

const only = process.argv[2] ? new RegExp(process.argv[2], "i") : null;
const files = [E, D];
const before = Object.fromEntries(files.map((f) => [f, sha(path.join(ROOT, f))]));
const rows = [];
const ENGINE_REQ = 'require("./bracket-engine.js")', ENGINE_REQ_MUT = 'require("./bracket-engine.mutant.js")';
// the test must be green on unchanged copies first, or every red below means nothing (a test that cannot start would
// otherwise read as 'caught' on every row)
{
  for (const f of files) fs.writeFileSync(path.join(ROOT, MUT[f]), fs.readFileSync(path.join(ROOT, f), "utf8").replace(ENGINE_REQ, ENGINE_REQ_MUT));
  const b = spawnSync(process.execPath, [TEST], { cwd: ROOT, encoding: "utf8", timeout: 900000, maxBuffer: 1 << 26, env: { ...process.env, LIVE: "0", BRACKET_ENGINE_PATH: MUT[E], BRACKET_DATA_PATH: MUT[D] } });
  for (const f of files) try { fs.rmSync(path.join(ROOT, MUT[f]), { force: true }); } catch (_) { /* gone */ }
  if (b.status !== 0) { console.error(`the test is red on unchanged copies (status ${b.status}); nothing below would mean anything:\n${((b.stdout || "") + (b.stderr || "")).slice(0, 1500)}`); process.exit(2); }
}
try {
  for (const [label, file, from, to, mustFail, note] of MUTATIONS) {
    if (only && !only.test(label)) continue;
    const src = fs.readFileSync(path.join(ROOT, file), "utf8");
    const n = src.split(from).length - 1;
    if (n !== 1) { rows.push([label, "BAD", `pattern found ${n} times`]); continue; }
    for (const f of files) fs.copyFileSync(path.join(ROOT, f), path.join(ROOT, MUT[f]));
    let mutated = src.replace(from, () => to);
    // the data module's copy must use the engine's copy too (estimateVariantTag)
    mutated = mutated.replace('require("./bracket-engine.js")', 'require("./bracket-engine.mutant.js")');
    fs.writeFileSync(path.join(ROOT, MUT[file]), mutated);
    const dataCopy = path.join(ROOT, MUT[D]);
    fs.writeFileSync(dataCopy, fs.readFileSync(dataCopy, "utf8").replace('require("./bracket-engine.js")', 'require("./bracket-engine.mutant.js")'));
    const r = spawnSync(process.execPath, [TEST], { cwd: ROOT, encoding: "utf8", timeout: 900000, maxBuffer: 1 << 26, env: { ...process.env, LIVE: "0", BRACKET_ENGINE_PATH: MUT[E], BRACKET_DATA_PATH: MUT[D] } });
    const out = (r.stdout || "") + (r.stderr || "");
    const caughtByName = out.split("\n").some((l) => l.startsWith("FAIL " + mustFail));
    const anyFail = /^FAIL /m.test(out);
    // a crash, a timeout or an exit with no FAIL line is no check catching the mutant
    const crashed = !anyFail && r.status !== 0;
    const verdict = caughtByName ? "caught" : anyFail ? "caught (other check)" : crashed ? "CRASHED" : "ESCAPED";
    rows.push([label, verdict, note || ""]);
    process.stdout.write(`${caughtByName ? "caught " : anyFail ? "caught*" : crashed ? "CRASHED" : "ESCAPED"}  ${label}\n`);
  }
} finally {
  for (const f of files) try { fs.rmSync(path.join(ROOT, MUT[f]), { force: true }); } catch (_) { /* gone */ }
}
const after = Object.fromEntries(files.map((f) => [f, sha(path.join(ROOT, f))]));
const intact = files.every((f) => before[f] === after[f]);
const caught = rows.filter((r) => r[1].startsWith("caught")).length;
const expectedEscapes = rows.filter((r) => r[1] === "ESCAPED" && /expected to escape/.test(r[2])).length;
const realRows = rows.length - expectedEscapes;
console.log("\n| # | mutation | result | note |\n|---|---|---|---|");
rows.forEach((r, i) => console.log(`| ${i + 1} | ${r[0]} | ${r[1]} | ${r[2]} |`));
const pct = realRows ? Math.round((100 * caught) / realRows) : 0;
const grade = pct >= 95 ? "A" : pct >= 85 ? "B" : pct >= 70 ? "C" : "D";
console.log(`\n${caught}/${rows.length} caught (${expectedEscapes} expected escapes: equivalent or redundant); ${caught}/${realRows} of the rest = ${pct}% -> grade ${grade}`);
console.log(`live files ${intact ? "unchanged (sha256 checked)" : "CHANGED: restore them from git"}`);
const crashedRows = rows.filter((r) => r[1] === "CRASHED" || r[1] === "BAD").length;
process.exit(intact && caught === realRows && !crashedRows ? 0 : 1);
