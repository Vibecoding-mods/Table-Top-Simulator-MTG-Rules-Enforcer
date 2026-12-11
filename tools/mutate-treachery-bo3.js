// Break-it for Treachery's Leader going first and best of three (tests/test_bridge_treachery_first.js,
// tests/test_bridge_match_bo3.js): each mutation switches one piece off (bridge/bridge.js, tools/engine-renderer.lua,
// tools/make-engine-copy.js), runs both tests, lists the checks that failed by name, then puts the file back and checks
// it by sha256. A mutation no check catches is printed as SURVIVED.
//   node tools/mutate-treachery-bo3.js [label pattern | --check (only check that every mutation applies)]
require("./restore-on-interrupt"); // (a mutated source file is put back on exit or Ctrl+C)
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");
const { graded } = require("./mutate-golden-lib");

const ROOT = path.join(__dirname, "..");
const sha = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
const TESTS = ["tests/test_bridge_treachery_first.js", "tests/test_bridge_match_bo3.js"];
const B = "bridge/bridge.js", R = "tools/engine-renderer.lua", C = "tools/make-engine-copy.js";

// [label, file, from, to]: `from` must occur exactly once
const MUTATIONS = [
  ["treachery: the Leader not read", B, "(treachery.leader || (t && TABLE_COLORS.includes(t.leader) ? t.leader : null))", "(treachery.leader || null)"],
  ["treachery: the Leader before the table's choice", B, "  return game?.tableFirst || game?.leader || matchFirst() || matchRollFirst() || null;", "  return game?.leader || game?.tableFirst || matchFirst() || matchRollFirst() || null;"],
  ["treachery: mtg treachery off ignored", B, "  game.leader = treachery.on ? (", "  game.leader = true ? ("],
  ["treachery: the host's Leader ignored", B, "  if (color) { Object.assign(treachery, { on: true, leader: color });", "  if (color) { Object.assign(treachery, { on: true });"],
  ["treachery: a team mode's goesFirst overruled", B, "    if (idx >= 0 && !cfg.players.some((p) => p.goesFirst)) cfg.firstPlayer = idx;", "    if (idx >= 0) cfg.firstPlayer = idx;"],
  ["treachery: no gameConfig without teams", B, "  return { type: \"gameConfig\", ...(idx >= 0 ? { firstPlayer: idx } : {}), players: opening };", "  return null;"],
  ["treachery: the wrong seat", B, "  const idx = first ? (game.seatColors || []).indexOf(first) : -1;", "  const idx = first ? 0 : -1;"],
  ["treachery: a Leader at no seat said nothing", B, "  if (first && idx < 0) chat(", "  if (false) chat("],
  ["treachery: no word when no Leader is found", B, "  else if (t && treachery.on) chat(\"[MTG] Treachery: no Leader identity card was found", "  else if (false) chat(\"[MTG] Treachery: no Leader identity card was found"],
  ["table: a hand not looked in", R, "    if Player[c] ~= nil and engineHoldsCard(Player[c], o) then return c end", "    if false then return c end"],
  ["table: the farthest mat", R, "  if bestD == nil or d < bestD then return c, d end", "  if bestD == nil or d > bestD then return c, d end"],
  ["table: any card named Leader", R, "  if name:find(\"Identity —\", 1, true) == nil then return end", "  if false then return end"],
  ["table: any identity card is the Leader's", R, "  if name:find(\"Leader\", 1, true) == nil then return end", "  if false then return end"],
  ["table: two Leader cards at two seats still pick one", R, "  elseif found.leader ~= seat then found.leader, found.twice = nil, true end", "  end"],
  ["table: no Treachery in the start", C, "  if engineTreacheryLeader ~= nil then start.treachery = engineTreacheryLeader() end\n", ""],
  ["table: mtg treachery not sent", C, "    engineSend(\"treachery\", { color = pl.color, text = rest })\n", ""],
  ["match: not Standard only", B, "  if (gameMode.mode !== \"standard\") return chat(\"[MTG] Best of three is for Standard 1v1", "  if (false) return chat(\"[MTG] Best of three is for Standard 1v1"],
  ["match: the winner chooses", B, "  const chooser = winner ? (winner === a ? b : a) : match.chooser", "  const chooser = winner ? winner : match.chooser"],
  ["match: play and draw swapped", B, "  match.first = play ? color : (color === a ? b : a);", "  match.first = play ? (color === a ? b : a) : color;"],
  ["match: an AI loser asked", B, "  if (!game.seats.has(chooser)) matchChoice(chooser, true);\n  else askPlayDraw(chooser, winner);\n", "  askPlayDraw(chooser, winner);\n"],
  ["match: three wins to take it", B, "const MATCH_WINS = 2, MATCH_GAMES = 5;", "const MATCH_WINS = 3, MATCH_GAMES = 5;"],
  ["match: after a draw the first seat chooses", B, " : match.chooser || (game.seats.has(a) ? a : b);", " : (game.seats.has(a) ? a : b);"],
  ["match: no end after five games", B, "  if (n >= MATCH_GAMES) {", "  if (false) {"],
  ["match: the choice not sent with the start", B, "function matchFirst() { return matchGame() && match.pair === matchPair() ? match.first : null; }", "function matchFirst() { return null; }"],
  ["match: no score in the status", B, "  const inMatch = game ? matchMarks(p) : [];", "  const inMatch = [];"],
  ["match: the game number one behind", B, "`GAME ${game.matchDone ? played : played + 1}`", "`GAME ${played}`"],
  ["match: a second answer counts", B, "  if (match.asked === color) {\n    if (pick === \"__concede\")", "  if (true) {\n    if (pick === \"__concede\")"],
  ["match: another pair keeps the score", B, "  if (match.pair !== matchPair()) { const decks = match.decks;", "  if (!match.pair) { const decks = match.decks;"],
  ["match: any number of seats", B, "game.mode === \"standard\" && game.total === 2 &&", "game.mode === \"standard\" &&"],
  ["match: the question left open", B, "  if (wasAsked) matchClose(color);\n", ""],
  ["match: the result not in the log", B, "  gameLogLine(`${winner ? `${matchName(winner)} wins game ${n}", "  void (`${winner ? `${matchName(winner)} wins game ${n}"],
  ["table: mtg match not sent", C, "    engineSend(\"match\", { color = pl.color, text = rest })\n", ""],
];

function runTests() {
  const failed = [];
  for (const t of TESTS) {
    const r = spawnSync(process.execPath, [t], { cwd: ROOT, encoding: "utf8", timeout: 900000 });
    const out = (r.stdout || "") + (r.stderr || "");
    for (const line of out.split("\n")) {
      const m = line.match(/^\s*FAIL[: ]\s*(.+)$/);
      if (m && !/^test_/.test(m[1])) failed.push(m[1].split(": ").slice(0, 2).join(": ").slice(0, 100));
    }
    // (per test, and marked: a mutant that stops a test from running, or hangs it to the timeout, is no check catching it)
    if (r.status !== 0 && !/^\s*FAIL/m.test(out)) failed.push(`CRASH: ${t} exit ${r.status}: ${out.split("\n").slice(-3).join(" ").slice(0, 160)}`);
  }
  return failed;
}

const only = process.argv[2] && process.argv[2] !== "--check" ? new RegExp(process.argv[2], "i") : null; // (a label pattern: just those mutations)
// Preflight: every mutation's text must be in its file exactly once. A stale one used to count as "survived" and fail the run for good,
// after the whole baseline; now it is named at once and stops the run (exit 2). --check does only this (tests/test_swarm1209_tools3.js).
const stale = MUTATIONS.filter(([, rel, from]) => fs.readFileSync(path.join(ROOT, rel), "utf8").split(from).length !== 2);
for (const [label] of stale) console.log(`STALE  ${label}: its text is not in the file exactly once`);
if (stale.length) { console.log(`${stale.length} of ${MUTATIONS.length} mutations can't be run as written: repair them`); process.exit(2); }
if (process.argv.includes("--check")) { console.log(`all ${MUTATIONS.length} mutations apply exactly once`); process.exit(0); }
const base = runTests();
console.log(base.length ? `BASELINE FAILS: ${base.join(" | ")}` : "baseline: green");
if (base.length) process.exit(1);
let survived = 0;
const list = MUTATIONS.filter(([label]) => !only || only.test(label));
for (const [label, rel, from, to] of list) {
  const file = path.join(ROOT, rel);
  const before = sha(file);
  const text = fs.readFileSync(file, "utf8");
  if (text.split(from).length !== 2) { console.log(`?? ${label}: the code to break is not there once`); survived++; continue; }
  fs.writeFileSync(file, text.replace(from, () => to));
  let failed;
  try { failed = runTests(); } finally { fs.writeFileSync(file, text); }
  const ok = sha(file) === before;
  const caught = graded(failed);
  if (!caught) survived++;
  console.log(`${caught ? "caught" : "SURVIVED"}: ${label}${failed.length ? ` -> ${[...new Set(failed)].slice(0, 2).join(" | ")}` : ""}${ok ? "" : "  RESTORE MISMATCH"}`);
}
console.log(survived ? `${survived} of ${list.length} survived` : `all ${list.length} caught, every file restored`);
process.exit(survived ? 1 : 0);
