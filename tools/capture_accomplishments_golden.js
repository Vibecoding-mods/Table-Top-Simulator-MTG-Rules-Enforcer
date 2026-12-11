// Records bridge/accomplishments.js's current behaviour on every case in tests/golden/accomplishments-run.js (steamKey on a grid,
// sessions on a frozen clock with a recording store and log).
//   node tools/capture_accomplishments_golden.js            -> tests/golden/accomplishments_golden.json
//   node tools/capture_accomplishments_golden.js --check    -> runs twice and fails unless both runs are byte-identical
require("./capture-golden").captureGolden("accomplishments", "../tests/golden/accomplishments-run");
