// Golden-master test for the exact-replay section of bridge/bridge.js: replays every case in
// tests/golden/exact-replay-run.js and compares against tests/golden/exact_replay_golden.json. Fails by case name with
// the first differing effect. Re-capture: node tools/capture_exact_replay_golden.js (twice, byte-identical, or nothing).
// What it cannot see is listed at the top of the runner; tests/test_exact_replay_bridge.js asserts the rules by name.
//   node tests/test_exact_replay_golden.js
const fs = require("fs");
const path = require("path");

const GOLDEN = path.join(__dirname, "golden", "exact_replay_golden.json");

(async () => {
  let got;
  try {
    got = JSON.parse(JSON.stringify(await require("./golden/exact-replay-run").runAll()));
  } catch (e) {
    // (a bridge that no longer loads, or a case that crashes the runner, is a named failure, not a crash)
    console.log(`FAIL load: bridge/bridge.js or the runner threw ${e?.constructor?.name}: ${String(e?.message).slice(0, 300)}`);
    process.exit(1);
  }
  const want = JSON.parse(fs.readFileSync(GOLDEN, "utf8"));
  const byName = new Map(got.map((g) => [g.name, g]));
  let failed = 0;
  for (const w of want) {
    const g = byName.get(w.name);
    if (!g) { failed++; console.log(`FAIL ${w.name}: case missing`); continue; }
    if (JSON.stringify(w) === JSON.stringify(g)) continue;
    failed++;
    let where = "";
    if (Array.isArray(w.effects) && Array.isArray(g.effects)) {
      const n = Math.max(w.effects.length, g.effects.length);
      for (let i = 0; i < n; i++) if (JSON.stringify(w.effects[i]) !== JSON.stringify(g.effects[i])) { where = ` at effect #${i}\n    want ${String(JSON.stringify(w.effects[i])).slice(0, 400)}\n    got  ${String(JSON.stringify(g.effects[i])).slice(0, 400)}`; break; }
    }
    if (!where) where = `\n    want ${JSON.stringify(w.value ?? w.threw ?? null).slice(0, 600)}\n    got  ${JSON.stringify(g.value ?? g.threw ?? null).slice(0, 600)}`;
    console.log(`FAIL ${w.name}${where}`);
  }
  for (const g of got) if (!want.some((w) => w.name === g.name)) { failed++; console.log(`FAIL ${g.name}: new case not in the golden file (re-capture)`); }
  console.log(failed ? `\n${failed} of ${want.length} cases differ` : `all ${want.length} exact replay golden cases match`);
  process.exit(failed ? 1 : 0);
})();
