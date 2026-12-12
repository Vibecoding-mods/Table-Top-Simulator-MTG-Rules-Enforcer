// The round on the phase bar (bridge roundOf): 1 until every player has had a turn, then one more each time the turn goes
// back round the seat order; an extra turn and an eliminated player's skipped turn don't start one.
//   node tests/test_bridge_round.js
const fs = require("fs");
const path = require("path");
const src = fs.readFileSync(path.join(__dirname, "..", "bridge", "bridge.js"), "utf8");
const m = src.match(/function roundOf\(turnOwners\) \{[\s\S]*?\n\}\n/);
let failed = 0, passed = 0;
const ok = (name, cond, got) => { if (cond) passed++; else { failed++; console.log(`FAIL ${name}: got ${JSON.stringify(got)}`); } };
if (!m) { console.log("FAIL roundOf: not found in bridge.js"); process.exit(1); }
const roundOf = new Function(`${m[0]}; return roundOf;`)();
const T = (arr) => Object.fromEntries(arr.map((p, i) => [i + 1, p]));
const cases = [
  ["no turn yet", {}, 1],
  ["the first player's first turn", T(["W"]), 1],
  ["every player's first turn", T(["W", "B", "Y", "R"]), 1],
  ["back to the first player", T(["W", "B", "Y", "R", "W"]), 2],
  ["the last player of round 2", T(["W", "B", "Y", "R", "W", "B", "Y", "R"]), 2],
  ["round 3", T(["W", "B", "Y", "R", "W", "B", "Y", "R", "W"]), 3],
  ["an extra turn doesn't start a round", T(["W", "B", "B", "Y"]), 1],
  ["an extra turn by the last player doesn't either", T(["W", "B", "Y", "Y", "W"]), 2],
  ["an eliminated player's turn is skipped", T(["W", "B", "Y", "W", "Y", "W"]), 3],
  ["two players", T(["W", "B", "W", "B", "W"]), 3],
  ["turn 0 (the mulligans) isn't a turn", { 0: "B", 1: "W", 2: "B" }, 1],
  ["a rewind forgets the later turns", T(["W", "B", "Y"]), 1],
];
for (const [name, owners, want] of cases) { const got = roundOf(owners); ok(`round: ${name}`, got === want, got); }
// (sent to the table with every board, and the phase bar shows it)
ok("round: sent with the table message", /round: game\.round \|\| 1/.test(src), null);
const lua = fs.readFileSync(path.join(__dirname, "..", "tools", "engine-renderer.lua"), "utf8");
ok("round: the phase bar shows ROUND n", /"<b>ROUND " \.\. tostring\(t\.round\)/.test(lua), null);
console.log(failed ? `${failed} failed, ${passed} passed` : `all ${passed} round checks pass`);
process.exit(failed ? 1 : 0);
