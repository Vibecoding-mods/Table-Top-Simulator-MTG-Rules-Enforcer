// Records bridge/state-delta.js's current behaviour on every case in tests/golden/state-delta-run.js (apply on a grid of states and patches,
// every spec rule and the ugly end; fingerprint).
//   node tools/capture_state_delta_golden.js            -> tests/golden/state_delta_golden.json
//   node tools/capture_state_delta_golden.js --check    -> runs twice and fails unless both runs are byte-identical
require("./capture-golden").captureGolden("state_delta", "../tests/golden/state-delta-run");
