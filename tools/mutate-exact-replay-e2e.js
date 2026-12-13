// Break-it for the exact-replay end-to-end test (tests/test_exact_replay_e2e.js): each mutation switches one rule off in
// a COPY of bridge/bridge.js (bridge/bridge.e2e-mutant.js, run through BRIDGE_PATH), runs the test's case that watches
// it (--only) and needs the check it names among the ones that fail. The real file is never written: its sha256 is
// checked before and after each run, and the copy is removed. Every run starts engine containers (a few minutes each):
//   ENGINE_TAG=<tag> node tmp/slot.js node tools/mutate-exact-replay-e2e.js [label pattern]
require("./restore-on-interrupt"); // (a mutated source file is put back on exit or Ctrl+C)
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const sha = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
const REAL = path.join(ROOT, "bridge", "bridge.js");
const COPY = path.join(ROOT, "bridge", "bridge.e2e-mutant.js");
const TEST = path.join(ROOT, "tests", "test_exact_replay_e2e.js");
// [label, case, from, to, the check that must fail]: `from` must occur exactly once in bridge/bridge.js
const MUTATIONS = [
  ["the bridge reads another journal folder", "main", 'dir: process.env.MTG_JOURNAL_DIR || home.data("saves", "journal"),', 'dir: home.data("saves", "journal"),',
    "offer: the saved game, its turn and seats"],
  ["two seat colours swapped in the sidecar", "main", "const side = o.side, g = side.game || {};",
    'const side = o.side, g = { ...side.game, slotColor: { ...side.game.slotColor, "player-0": side.game.slotColor["player-1"], "player-1": side.game.slotColor["player-0"] } };',
    "board after: White's hand"],
  ["started without the replay flag", "main", "names: game.slotNames, replay: true,", "names: game.slotNames,",
    "replay: started.replay true, the sidecar's colours"],
  ["StartGame without replayGame first (a new game)", "main", 'payload: { type: "replayGame", journalId: game.replay.id, seatOrder: order } } });', 'payload: { type: "noReplay" } } });',
    "replay: starting, then progress, then done"],
  ["the offer shows the input count as the turn", "main", "turn: o.entry.facts.turn, savedAt", "turn: o.entry.facts.step, savedAt",
    "offer: the saved game, its turn and seats"],
  ["no resend after done", "main", '    guarded("resend after replay", resendToTable);\n', "",
    "board after: the first board is a jump (no effects)"],
  ["a refusal writes no marker", "refusal", 'writeClosed(r.id, "refused", {', '((...a) => a)(r.id, "refused", {',
    "refusal: the closed marker, with the step"],
  ["New game writes no marker", "declined", "  writeClosed(o.id, why);\n", "",
    "declined: the closed marker (discarded)"],
];

const pattern = process.argv.slice(2).find((a) => !a.startsWith("--"));
const only = pattern ? new RegExp(pattern, "i") : null;
const pristine = sha(REAL);
const checkPristine = () => { if (sha(REAL) !== pristine) { console.log("REAL FILE CHANGED: bridge/bridge.js"); process.exit(100); } };
const runTest = (which) => {
  const r = spawnSync(process.execPath, [TEST, ...(which ? ["--only", which] : [])], { encoding: "utf8", timeout: 1800000, maxBuffer: 1 << 26, env: { ...process.env, BRIDGE_PATH: COPY } });
  const failed = [];
  for (const line of String(r.stdout).split("\n")) if (/^FAIL /.test(line)) failed.push(line.slice(5));
  if (r.status !== 0 && !failed.length) failed.push(`exit ${r.status} ${String(r.stderr).slice(0, 200)}`);
  return failed;
};
// (the whole test must pass on an unchanged copy first: a copy that fails by itself proves nothing)
fs.copyFileSync(REAL, COPY);
let base;
try { base = runTest(null); } finally { fs.rmSync(COPY, { force: true }); checkPristine(); }
if (base.length) { console.log(`UNCHANGED COPY FAILS: ${base.join(" | ")}`); process.exit(1); }
console.log("baseline: the unchanged copy passes");
let survived = 0, caught = 0;
for (const [label, which, from, to, want] of MUTATIONS) {
  if (only && !only.test(label)) continue;
  const src = fs.readFileSync(REAL, "utf8");
  const n = src.split(from).length - 1;
  if (n !== 1) { console.log(`NOT APPLIED (${n} matches) ${label}`); survived++; continue; }
  let failed;
  try { fs.writeFileSync(COPY, src.replace(from, () => to)); failed = runTest(which); }
  finally { fs.rmSync(COPY, { force: true }); checkPristine(); }
  const named = failed.some((f) => f === want || f.startsWith(`${want}:`));
  if (named) { caught++; console.log(`caught   ${label}: ${want}${failed.length > 1 ? ` (+${failed.length - 1})` : ""}`); }
  else { survived++; console.log(`SURVIVED ${label}${failed.length ? ` (failed instead: ${failed.slice(0, 3).map((f) => f.slice(0, 120)).join(" | ")})` : ""}`); }
}
console.log(`${caught} caught, ${survived} survived; bridge/bridge.js unchanged (sha256), the copy removed`);
process.exit(survived ? 1 : 0);
