// Golden-master test for the Commander bracket (bridge/bracket-data.js buildIndex, bridge/bracket-engine.js estimate,
// bridge/bracket-local.js deckBracket): replays every case in tests/golden/bracket-engine-run.js and compares against
// tests/golden/bracket_engine_golden.json. Fails by case name with the recorded and the live row.
//   node tests/test_bracket_engine_golden.js       (re-record: node tools/capture_bracket_engine_golden.js)
const fs = require("fs");
const path = require("path");

const GOLDEN = path.join(__dirname, "golden", "bracket_engine_golden.json");

(async () => {
  let got;
  try {
    got = JSON.parse(JSON.stringify(await require("./golden/bracket-engine-run").runAll()));
  } catch (e) {
    // (a module that no longer loads, or a case that crashes the runner, is a named failure, not a crash)
    console.log(`FAIL load: a bracket module or the runner threw ${e?.constructor?.name}: ${e?.message}`);
    process.exit(1);
  }
  const want = JSON.parse(fs.readFileSync(GOLDEN, "utf8"));
  let failed = 0;
  const byName = new Map(got.map((g) => [g.name, g]));
  for (const w of want) {
    const g = byName.get(w.name);
    if (!g) { failed++; console.log(`FAIL ${w.name}: case missing`); continue; }
    if (JSON.stringify(w) === JSON.stringify(g)) continue;
    failed++;
    console.log(`FAIL ${w.name}\n    want ${JSON.stringify(w.result).slice(0, 600)}\n    got  ${JSON.stringify(g.result).slice(0, 600)}`);
  }
  for (const g of got) if (!want.some((w) => w.name === g.name)) { failed++; console.log(`FAIL ${g.name}: new case not in the golden file (re-capture)`); }
  console.log(failed ? `\n${failed} of ${want.length} cases differ` : `all ${want.length} cases match`);
  process.exit(failed ? 1 : 0);
})();
