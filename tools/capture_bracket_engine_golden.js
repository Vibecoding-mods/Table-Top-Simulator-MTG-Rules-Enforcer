// Records the Commander bracket's current behaviour on every case in tests/golden/bracket-engine-run.js (hand-made
// card, tag and combo data through bracket-data.js buildIndex, then estimate and deckBracket on a grid of decks).
//   node tools/capture_bracket_engine_golden.js            -> tests/golden/bracket_engine_golden.json
//   node tools/capture_bracket_engine_golden.js --check    -> runs twice and fails unless both runs are byte-identical
require("./capture-golden").captureGolden("bracket_engine", "../tests/golden/bracket-engine-run");
