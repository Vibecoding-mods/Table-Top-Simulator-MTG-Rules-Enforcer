// Records bridge/versions.js's current behaviour on every case in tests/golden/versions-run.js (outOfStep on a grid, hashes on fixed bytes,
// the docker reads with a fake execFile).
//   node tools/capture_versions_golden.js            -> tests/golden/versions_golden.json
//   node tools/capture_versions_golden.js --check    -> runs twice and fails unless both runs are byte-identical
require("./capture-golden").captureGolden("versions", "../tests/golden/versions-run");
