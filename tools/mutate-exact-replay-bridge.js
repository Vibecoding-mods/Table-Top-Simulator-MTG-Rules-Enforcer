// Break-it for exact replay's bridge side (docs/exact-replay-spec.md, package B; tests/test_exact_replay_bridge.js):
// each mutation switches one rule off in a COPY of bridge/bridge.js (bridge/bridge.mutant.js, loaded through
// BRIDGE_PATH), runs the test and needs the check it names among the ones that fail. The real file is never written: its
// sha256 is checked before and after each run, and the copy is removed.
//   node tools/mutate-exact-replay-bridge.js [label pattern]
require("./restore-on-interrupt"); // (a mutated source file is put back on exit or Ctrl+C)
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const sha = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
const REAL = path.join(ROOT, "bridge", "bridge.js");
const COPY = path.join(ROOT, "bridge", "bridge.mutant.js");
const TEST = path.join(ROOT, "tests", "test_exact_replay_bridge.js");
// [label, from, to, the check that must fail]: `from` must occur exactly once in bridge/bridge.js
const MUTATIONS = [
  // (the spec's seven, package B)
  ["a gameOver trailer with no transport tail offered", ': end && end.reason === "gameOver" && !(facts.transportTail > 0) ? "the game finished"', ': false ? "the game finished"',
    "offer: a finished game is not (the game finished)"],
  ["another build's journal offered", ": h.engineBuild !== build ? `the engine was updated", ": false ? `the engine was updated",
    "offer: another engine build's is not"],
  ["the closed marker ignored", ": closed ? `closed (${closed.why || \"?\"})`", ": false ? `closed (${closed.why || \"?\"})`",
    "offer: a closed one is not"],
  ["the vote requirement dropped", "  if (!waiting.length) return beginReplay(o);", "  return beginReplay(o);",
    "vote: no replay before every seated save colour said Continue"],
  ["StartGame with clockwiseOrder, not the saved order", '  by.send({ type: "StartGame", format: MODES[game.mode || "commander"].format, seat_order: order });', '  by.send({ type: "StartGame", format: MODES[game.mode || "commander"].format, seat_order: clockwiseOrder(room) });',
    "start: replayGame with the saved seat order, then StartGame in that order"],
  ["game.replay not cleared after done", "    game.replay = null;\n    game.replayedFrom = r.id;", "    game.replayedFrom = r.id;",
    "done: game.replay cleared, the new journal noted"],
  ["a refusal also says the generic abort", '  Object.assign(game, { over: true, abortSaid: true, fatalSaid: true, stopped: { why: "the saved game could not be continued" } });', '  Object.assign(game, { stopped: { why: "the saved game could not be continued" } });',
    "refused: exactly one line, the refusal"],
  // (and the rest of what the test guards)
  ["the transport tail kept", '  while (inputs.length && inputs.at(-1).origin === "transport")', "  while (false)",
    "facts: a transport tail is dropped (turn shown before it)"],
  ["the CRC not checked", "    if (m && crc32hex(m[2]) === m[1]) {", "    if (m) {",
    "read: a bad CRC in the middle ends the file at the line before"],
  ["an unseated save colour blocks the vote", "o.colors.filter((c) => !saves.seated || saves.seated.has(c) || o.accepted.has(c));", "o.colors.filter((c) => true);",
    "vote: a save colour nobody sits in (Blue) doesn't block"],
  ["Start leaves the offer open", '      if (saves.offer) declineOffer("Start was pressed", "new game");\n', "",
    "vote: Start with an offer open declines it (marker: new game)"],
  ["one New game doesn't close it", '  if (m.accept !== true) return declineOffer(`${m.color} chose a new game`, "discarded");', "  if (m.accept === false) return;",
    "vote: one New game closes it (marker: discarded)"],
  ["progress sent once per seat", "    if (r.state === \"progress\" && r.step === ev.step) return;\n", "",
    "progress: three events to three seats: three table messages"],
  ["the node's \"replaying\" said in chat", '        if (forUs && env.error?.code === "replaying") {', "        if (false) {",
    "replaying: the node's 'replaying' refusal is not said in chat"],
  ["the rotation deletes open journals", "  const done = list.filter((e) => !e.open);", "  const done = list;",
    "rotation: an open journal 30 days old is kept"],
  ["a replay's GameStarted taken as a new game", "  if (game.replay) return onReplayStarted(msg);\n", "",
    "started: replay mode, the sidecar's colours and names"],
  ["a running replay saved for a rejoin", "game.autoplay || game.over || game.replay) return;", "game.autoplay || game.over) return;",
    "save: nothing saved while replaying"],
  ["the sidecar not written", "  saveSidecar(snap); // (and beside the engine's journal", "  // (and beside the engine's journal",
    "record: the sidecar written beside it (journalId, tableSeats, the seats)"],
  ["mtg reset leaves the journal open", "  if (closedWhy) closeGameJournal(closedWhy);\n", "",
    "record: mtg reset closes the running game's journal"],
];

const pattern = process.argv.slice(2).find((a) => !a.startsWith("--"));
const only = pattern ? new RegExp(pattern, "i") : null;
const pristine = sha(REAL);
const checkPristine = () => { if (sha(REAL) !== pristine) { console.log("REAL FILE CHANGED: bridge/bridge.js"); process.exit(100); } };
const runTest = (mutant) => {
  const env = { ...process.env };
  if (mutant) env.BRIDGE_PATH = COPY; else delete env.BRIDGE_PATH;
  const r = spawnSync(process.execPath, [TEST], { encoding: "utf8", timeout: 600000, maxBuffer: 1 << 26, env });
  const failed = [];
  for (const line of String(r.stdout).split("\n")) if (/^FAIL /.test(line)) failed.push(line.slice(5));
  if (r.status !== 0 && !failed.length) failed.push(`exit ${r.status} ${String(r.stderr).slice(0, 200)}`);
  return failed;
};
// (the test must pass on the real file first, and on an unchanged copy: a copy that fails by itself proves nothing)
const base = runTest(false);
if (base.length) { console.log(`BASELINE FAILS: ${base.join(" | ")}`); process.exit(1); }
fs.copyFileSync(REAL, COPY);
const same = runTest(true);
fs.rmSync(COPY, { force: true });
if (same.length) { console.log(`UNCHANGED COPY FAILS: ${same.join(" | ")}`); process.exit(1); }
let survived = 0, caught = 0;
for (const [label, from, to, want] of MUTATIONS) {
  if (only && !only.test(label)) continue;
  const src = fs.readFileSync(REAL, "utf8");
  const n = src.split(from).length - 1;
  if (n !== 1) { console.log(`NOT APPLIED (${n} matches) ${label}`); survived++; continue; }
  let failed;
  try { fs.writeFileSync(COPY, src.replace(from, () => to)); failed = runTest(true); }
  finally { fs.rmSync(COPY, { force: true }); checkPristine(); }
  const named = failed.some((f) => f === want || f.startsWith(`${want}:`));
  if (named) { caught++; console.log(`caught   ${label}: ${want}${failed.length > 1 ? ` (+${failed.length - 1})` : ""}`); }
  else { survived++; console.log(`SURVIVED ${label}${failed.length ? ` (failed instead: ${failed.slice(0, 2).map((f) => f.slice(0, 90)).join(" | ")})` : ""}`); }
}
console.log(`${caught} caught, ${survived} survived; bridge/bridge.js unchanged (sha256), the copy removed`);
process.exit(survived ? 1 : 0);
