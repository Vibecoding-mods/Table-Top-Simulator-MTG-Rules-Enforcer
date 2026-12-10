// Records bridge/gifs.js's current behaviour on every case in tests/golden/gifs-run.js (pure functions on an ugly-input
// grid, and scenarios on a frozen clock with a recording fetch / store / log).
//   node tools/capture_gifs_golden.js            -> tests/golden/gifs_golden.json
//   node tools/capture_gifs_golden.js --check    -> runs twice and fails unless both runs are byte-identical
require("./capture-golden").captureGolden("gifs", "../tests/golden/gifs-run");
