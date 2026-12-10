// Records bridge/editor-forward.js's current behaviour on every case in tests/golden/editor-forward-run.js (offer routing, the plugin and
// command sockets, Save & Play, backups; fake net and fs, frozen clock).
//   node tools/capture_editor_forward_golden.js            -> tests/golden/editor_forward_golden.json
//   node tools/capture_editor_forward_golden.js --check    -> runs twice and fails unless both runs are byte-identical
require("./capture-golden").captureGolden("editor_forward", "../tests/golden/editor-forward-run");
