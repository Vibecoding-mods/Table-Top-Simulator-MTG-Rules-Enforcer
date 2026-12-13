// Records the exact-replay section of bridge/bridge.js on every case in tests/golden/exact-replay-run.js (the journal
// reader, the offer's reasons, the rotation, the vote and commands, the replay on a fake relay, the recording side).
//   node tools/capture_exact_replay_golden.js            -> tests/golden/exact_replay_golden.json
//   node tools/capture_exact_replay_golden.js --check    -> runs twice and fails unless both runs are byte-identical
require("./capture-golden").captureGolden("exact_replay", "../tests/golden/exact-replay-run");
