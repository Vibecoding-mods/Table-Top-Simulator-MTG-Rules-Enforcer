// Break-it for exact replay's bridge side (docs/exact-replay-spec.md, package B; tests/test_exact_replay_bridge.js and
// the section's golden, tests/test_exact_replay_golden.js): each mutation switches one rule off in a COPY of
// bridge/bridge.js (bridge/bridge.mutant.js, loaded through BRIDGE_PATH), runs both tests and needs the check it names
// among the ones that fail. ADVERSARY is the graded pass (jr-programmer-suite §2b): changes a careless edit plausibly
// makes, each caught by any named failure; an equivalent one is argued beside it and reported apart. The real file is
// never written: its sha256 is checked before and after each run, and the copy is removed. Needs the decks the replay
// readies (MTG_HOME in a worktree without manabrew/).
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
const TESTS = ["test_exact_replay_bridge.js", "test_exact_replay_golden.js"].map((t) => path.join(ROOT, "tests", t));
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
  ["the rotation deletes open journals", "  const done = list.filter((e) => (!e.open || !e.side) && !running.has(e.id));", "  const done = list.filter((e) => !running.has(e.id));",
    "rotation: an open journal 30 days old is kept"],
  ["a replay's GameStarted taken as a new game", "  if (game.replay) return onReplayStarted(msg);\n", "",
    "started: replay mode, the sidecar's colours and names"],
  ["a running replay saved for a rejoin", "game.autoplay || game.over || game.replay) return;", "game.autoplay || game.over) return;",
    "save: nothing saved while replaying"],
  ["the sidecar not written", "  saveSidecar(snap); // (and beside the engine's journal", "  // (and beside the engine's journal",
    "record: the sidecar written beside it (journalId, tableSeats, the seats)"],
  ["mtg reset leaves the journal open", "  if (closedWhy) closeGameJournal(closedWhy);\n", "",
    "record: mtg reset closes the running game's journal"],
  // (the suite run of 2026-12-13: each fix's check)
  ["a U+2028 in a JSON line cuts the journal", "    const m = /^([0-9a-f]{8}) ([\\s\\S]*)$/.exec(", "    const m = /^([0-9a-f]{8}) (.*)$/.exec(",
    "read: a line separator inside a JSON string is read, not a torn tail"],
  ["a header that says nothing taken as replayable", "  const replayable = h?.replayable === true && ", "  const replayable = h?.replayable !== false && ",
    "offer: a header that doesn't say replayable: true is not"],
  ["a marker that can't be read ignored", 'closed = readJsonFile(savePath(id, ".closed.json")) || {}; }', 'closed = readJsonFile(savePath(id, ".closed.json")); }',
    "offer: a marker that can't be read still closes it"],
  ["no seat order check at the offer", "  const order = side ? replaySeatOrder(side.game?.slotColor, sidecarUsers(side)) : null;", "  const order = side ? replaySeatOrder(side.game?.slotColor, sidecarUsers(side)) || [] : null;",
    "offer: a sidecar the seat order can't be made from is not (no seats refusal later)"],
  ["a garbage savedAt passed to Date", "const at = Number.isFinite(o.side.savedAt) && o.side.savedAt > 0 ? o.side.savedAt : o.entry.mtime;", "const at = o.side.savedAt || o.entry.mtime;",
    "offer: a sidecar time that is no time is the journal's (no throw)"],
  ["a marker's time not counted for the age", "since = Math.max(mtime, fs.statSync(savePath(id, \".closed.json\")).mtimeMs);", "since = mtime; fs.statSync(savePath(id, \".closed.json\"));",
    "rotation: a journal put aside yesterday is kept (its age counts from the marker)"],
  ["an AI game's journal kept as open", "  const open = !!h && !closed && replayable && ", "  const open = !!h && !closed && ",
    "rotation: an AI game's journal that never ended goes after 14 days"],
  ["the running journal aged out", "  const done = list.filter((e) => (!e.open || !e.side) && !running.has(e.id));", "  const done = list.filter((e) => !e.open || !e.side);",
    "rotation: the running game's journal is never deleted"],
  ["the running journal capped out", "left.filter((x) => (!x.open || !x.side) && !running.has(x.id))", "left.filter((x) => !x.open || !x.side)",
    "rotation: the cap skips the running game's journal (the next oldest goes)"],
  ["a replay's journal not protected", "  const running = new Set([game?.journalId, game?.replay?.id].filter(Boolean));", "  const running = new Set([game?.journalId].filter(Boolean));",
    "rotation: the journal a replay plays is never deleted"],
  ["a fatal while replaying said as the game's", "        if (game?.replay && game.replay.state !== \"refused\") { refuseReplay(game.replay, { reason: \"engineError\", error: first }, true); break; }\n", "",
    "fatal while replaying: one line, the replay's"],
  ["an abort while replaying said as the game's", "        if (game?.replay && game.replay.state !== \"refused\") { refuseReplay(game.replay, { reason: \"aborted\" }, false); break; }\n", "",
    "aborted while replaying: the replay's end said, no generic 'game has ended'"],
  ["an abort while replaying closes the journal", "refuseReplay(game.replay, { reason: \"aborted\" }, false)", "refuseReplay(game.replay, { reason: \"aborted\" }, true)",
    "aborted while replaying: no marker, and offered again at once"],
  ["a cut-off replay not offered again", "  if (!close) guarded(\"save offer\", () => offerSaves(\"replay cut off\"));\n", "",
    "aborted while replaying: no marker, and offered again at once"],
  ["an engine error's journal not offered", "        guarded(\"save offer\", () => offerSaves(\"engine error\"));\n", "",
    "engine error: its journal offered at once, from before the error"],
  ["the other seats' done copies logged", "  if (!r) return ev.journalId != null && ev.journalId === game?.replayedFrom ? undefined : log(", "  if (!r) return log(",
    "done: the other seats' copies are quiet"],
  ["the facts cache never used", "    if (was && was.mtime === st.mtimeMs && was.size === st.size) facts = was.facts;", "    if (false) facts = was.facts;",
    "scan: an unchanged size and time is not read again (the cached turn)"],
  ["the build read once a journal", "  return ids.map((id) => saveEntry(id, now, build));", "  return ids.map((id) => saveEntry(id, now));",
    "scan: the deployed build read once a scan, not once a journal"],
  ["a resumed game's abort not offered", "        if (game?.resumed) guarded(\"save offer\", () => offerSaves(\"rejoin failed\"));\n", "",
    "offer: a resumed game the relay aborted: its journal offered"],
  ["the seat count not compared", "    : order.length !== players.length ? `the save has", "    : false ? `the save has",
    "offer: a save whose seat count isn't the snapshot's is not (no seats refusal later)"],
  ["a sidecar's seats read as a list unchecked", "const sideList = (x) => (Array.isArray(x) ? x : []);", "const sideList = (x) => x || [];",
    "relation: a garbage sidecar seats is refused"],
  ["an open journal with no sidecar kept for ever", "  const done = list.filter((e) => (!e.open || !e.side) && !running.has(e.id));", "  const done = list.filter((e) => !e.open && !running.has(e.id));",
    "rotation: an open journal with no sidecar 15 days old goes"],
  ["an S record counted as an input", '  let inputs = records.filter((r) => r.t === "I");', '  let inputs = records.filter((r) => r.t === "I" || r.t === "S");',
    "facts: an S record is skipped (no input, the turn and step the last input's)"],
  ["the offer sent before the game's started on hello", "      if (game?.started && game.fromTable) resendToTable(); // the table was reloaded mid-game\n      offerOnHello();\n",
    "      offerOnHello();\n      if (game?.started && game.fromTable) resendToTable(); // the table was reloaded mid-game\n",
    "offer: on hello, sent after the game's \"started\""],
  ["a newly seated save colour not sent the offer", "  if (noteSeated(m) && (m.id != null && m.id !== o.id || !o.colors.includes(m.color))) toTTS(offerMessage(o));", "  noteSeated(m);",
    "offer: Blue sat down (a non-player's vote said so): the offer again, Blue waited for"],
];
// The adversary pass (§2b): [label, from, to, equivalent argument or null]. Caught = any named FAIL in either test.
const ADVERSARY = [
  ["engine error input kept (>= to >)", "inputs.filter((r) => !(r.n >= end.n))", "inputs.filter((r) => !(r.n > end.n))", null],
  ["engine error n read by truthiness", 'end?.reason === "engineError" && Number.isFinite(end.n)', 'end?.reason === "engineError" && end.n', null],
  ["the trailer's transport tail ignored", "transportTail: Math.max(tail, Number(end?.transportTail) || 0)", "transportTail: tail", null],
  ["turn 0 read as none", "turn: lastIn?.turn ?? null", "turn: lastIn?.turn || null", null],
  ["a newer save format let through", ': h.v !== 1 ? `a save format', ': h.v > 1 ? `a save format', null],
  ["the 14 days counted with >=", "if (now - e.since > SAVE_KEEP_MS) drop(e);", "if (now - e.since >= SAVE_KEEP_MS) drop(e);", null],
  ["the cap off by one", "  const over = left.length - SAVE_MAX_FILES;", "  const over = left.length - SAVE_MAX_FILES - 1;", null],
  ["the cap drops the newest", ".sort((a, b) => a.since - b.since).slice(0, over)", ".sort((a, b) => b.since - a.since).slice(0, over)", null],
  ["AI or bot read with and", "!players.some((p) => p?.ai || p?.bot);", "!players.some((p) => p?.ai && p?.bot);", null],
  ["the table's seats not compared", "    : seatsThen !== seatsNow ? `it was saved on", "    : false ? `it was saved on", null],
  ["a vote with no id refused", "  if (m.id != null && m.id !== o.id) return log(", "  if (m.id !== o.id) return log(", null],
  ["mtg saves text not lower-cased", '  const text = String(m.text || "").trim().toLowerCase();\n  const color = typeof m.color', '  const text = String(m.text || "").trim();\n  const color = typeof m.color', null],
  ["mtg saves text not trimmed", '  const text = String(m.text || "").trim().toLowerCase();\n  const color = typeof m.color', '  const text = String(m.text || "").toLowerCase();\n  const color = typeof m.color', null],
  ["two seats one username let through", "order.every(Boolean) && new Set(order).size === order.length ? order : null", "order.every(Boolean) ? order : null", null],
  ["the engine seats sorted as text", ".map((s) => Number(s.slice(7))).sort((a, b) => a - b);", ".map((s) => Number(s.slice(7))).sort();", null],
  ["the decline doesn't close the pop-up", '  writeClosed(o.id, why);\n  toTTS({ t: "saveOffer", none: true });', "  writeClosed(o.id, why);", null],
  ["Continue after an engine error closes its own journal", 'resetGame("Continuing the saved game...", game.journalId === o.id ? null : "new game");', 'resetGame("Continuing the saved game...", "new game");', null],
  ["done doesn't close the old journal", '    writeClosed(r.id, "continued");\n', "", null],
  ["a new journal id taken unchecked", "const newId = isJournalId(ev.newJournalId) ? ev.newJournalId : null;", "const newId = ev.newJournalId || null;", null],
  ["the offer sent again with nobody new seated", "  return !!saves.offer && offerSeated(saves.offer).some((c) => !before.includes(c));", "  return !!saves.offer;", null],
  ["only a non-player's vote re-sends the offer", "(m.id != null && m.id !== o.id || !o.colors.includes(m.color))", "(!o.colors.includes(m.color))", null],
  ["an uppercase CRC accepted", "if (m && crc32hex(m[2]) === m[1]) {", "if (m && crc32hex(m[2]) === m[1].toLowerCase()) {",
    "the line pattern before it takes only lowercase hex ([0-9a-f]{8}), so m[1] is already lowercase: an uppercase CRC never reaches the compare"],
  ["the cap keeps an open journal with no sidecar", "left.filter((x) => (!x.open || !x.side) && !running.has(x.id))", "left.filter((x) => !x.open && !running.has(x.id))", null],
  ["a CR before the newline not dropped", '.exec(line.replace(/\\r$/, ""));', ".exec(line);", null],
  ["the CRC fallback's final xor dropped", "    c ^= 0xffffffff;\n", "", null],
  ["14 days in seconds", "const SAVE_KEEP_MS = 14 * 24 * 3600 * 1000;", "const SAVE_KEEP_MS = 14 * 24 * 3600;", null],
  ["sidecar AI slots matched loosely", 'filter(([slot, c]) => /^player-\\d+$/.test(slot) && !ours.has(c))', 'filter(([slot, c]) => /^player-/.test(slot) && !ours.has(c))',
    "the slotColor keys are only ever player-<n> (onGameStarted writes them, the sidecar copies them): a key player-x that the loose match takes cannot occur"],
  ["a view that doesn't say replayable read by truthiness", "game.journalReplayable = j.replayable !== false;", "game.journalReplayable = !!j.replayable;", null],
  ["the newest offer becomes the oldest", "  const best = list.find((e) => e.offer);", "  const best = list.slice().reverse().find((e) => e.offer);", null],
  ["hello offers only with no game", '      const offerOnHello = () => { if (!game || gameDone()) guarded(', '      const offerOnHello = () => { if (!game) guarded(', null],
  ["a header with no players list read as an empty one", "  const players = Array.isArray(h?.request?.players) ? h.request.players : null;", "  const players = Array.isArray(h?.request?.players) ? h.request.players : [];",
    "the only reads of players after it are players?.length (0 for both, refused) and players?.some (false for both), and the seat-count line is reached only when replayable, which needs a length"],
  ["an accepted colour no longer counted as seated", "o.colors.filter((c) => !saves.seated || saves.seated.has(c) || o.accepted.has(c));", "o.colors.filter((c) => !saves.seated || saves.seated.has(c));",
    "offerSeated's only uses filter out the accepted colours after it (waiting = seated minus accepted): a colour kept only because it accepted is removed again, so no outcome changes"],
];

const pattern = process.argv.slice(2).find((a) => !a.startsWith("--"));
const only = pattern ? new RegExp(pattern, "i") : null;
const pristine = sha(REAL);
const checkPristine = () => { if (sha(REAL) !== pristine) { console.log("REAL FILE CHANGED: bridge/bridge.js"); process.exit(100); } };
// (a test that exits non-zero with no FAIL line crashed: "CRASH: ", which no grade counts as caught)
const runTest = (mutant) => {
  const env = { ...process.env };
  if (mutant) env.BRIDGE_PATH = COPY; else delete env.BRIDGE_PATH;
  const failed = [];
  for (const test of TESTS) {
    const r = spawnSync(process.execPath, [test], { encoding: "utf8", timeout: 600000, maxBuffer: 1 << 26, env });
    const named = String(r.stdout).split("\n").filter((line) => /^FAIL /.test(line)).map((line) => line.slice(5));
    failed.push(...named);
    if (r.status !== 0 && !named.length) failed.push(`CRASH: ${path.basename(test)} exit ${r.status} ${String(r.stderr).slice(0, 200)}`);
  }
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
console.log(`named: ${caught} caught, ${survived} survived`);
// the adversary pass: any named failure counts; an argued equivalent is run too, and caught means the argument is wrong
let advCaught = 0, advEscaped = 0, equiv = 0, wrongEquiv = 0;
for (const [label, from, to, equivalent] of ADVERSARY) {
  if (only && !only.test(label)) continue;
  const src = fs.readFileSync(REAL, "utf8");
  const n = src.split(from).length - 1;
  if (n !== 1) { console.log(`NOT APPLIED (${n} matches) ${label}`); advEscaped++; continue; }
  let failed;
  try { fs.writeFileSync(COPY, src.replace(from, () => to)); failed = runTest(true); }
  finally { fs.rmSync(COPY, { force: true }); checkPristine(); }
  const named = failed.filter((f) => !f.startsWith("CRASH: "));
  if (equivalent) {
    if (named.length) { wrongEquiv++; console.log(`EQUIV but caught (the argument is wrong) ${label}: ${named[0].slice(0, 100)}`); }
    else { equiv++; console.log(`equiv    ${label} (escaped, as argued: ${equivalent})`); }
    continue;
  }
  if (named.length) { advCaught++; console.log(`caught   ${label}: ${named[0].slice(0, 110)}${named.length > 1 ? ` (+${named.length - 1})` : ""}`); }
  else { advEscaped++; console.log(`ESCAPED  ${label}${failed.length ? ` (${failed[0].slice(0, 100)})` : ""}`); }
}
const ran = advCaught + advEscaped;
const rate = ran ? (100 * advEscaped) / ran : 0;
console.log(`adversary: ${advCaught} caught, ${advEscaped} escaped of ${ran} (escape rate ${rate.toFixed(1)}%: ${rate === 0 ? "0%, check the mutants vary in kind" : rate < 25 ? "SOUND" : "WEAK"}); ${equiv} equivalent${wrongEquiv ? `, ${wrongEquiv} argued equivalent but caught` : ""}`);
console.log(`bridge/bridge.js unchanged (sha256), the copy removed`);
process.exit(survived || advEscaped || wrongEquiv ? 1 : 0);
