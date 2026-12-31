// The bridge's leaderboard hooks (bridge.js recordGameResult / onBoardCmd / onBoardHttp): a finished game of people with
// Steam IDs is logged once; a game with an AI seat, a missing Steam ID, a team mode or Archenemy is not; "mtg board" says
// the boards; the companion page's /board route exports, inspects, imports and undoes.
//   node tests/test_bridge_leaderboard.js
const harness = require("./bridge-harness");

let failed = 0, passed = 0;
const ok = (name, cond, why) => { if (cond) passed++; else { failed++; process.stdout.write(`FAIL ${name}${why ? `: ${why}` : ""}\n`); } };
const same = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
const chats = (h, from = 0) => h.effects.slice(from).filter((e) => e.tts?.t === "chat").map((e) => e.tts.text);
const ANNE = "76561190000000001", BEN = "76561190000000002";

function table(h, over = {}) {
  const seats = new Map();
  for (const c of ["Blue", "Red"]) { const s = new h.B.Seat(c, "neheb_minotaur_commander"); s.slot = c === "Blue" ? "player-0" : "player-1"; seats.set(c, s); }
  h.B._setGame({ seats, bots: 0, total: 2, playerOrder: ["a", "b"], slotNames: { "player-0": "Blue", "player-1": "Red" }, slotColor: { "player-0": "Blue", "player-1": "Red" },
    started: true, closing: false, fromTable: true, sentStatic: {}, sentZones: {}, engineGameId: "game-1", steam: { Blue: ANNE, Red: BEN },
    steamNames: { Blue: "Anne", Red: "<b>Ben</b>" }, deckBrackets: { Blue: 3, Red: 4 }, mode: "commander", boardSteam: { ...(over.steam || { Blue: ANNE, Red: BEN }) }, ...over });
}
const over = (winner, extra = {}) => ({ gameOver: true, winnerId: winner, players: [{ id: "player-0", status: winner === "player-0" ? "won" : "lost" }, { id: "player-1", status: winner === "player-1" ? "won" : "lost", ...extra }] });
const run = async (fn) => { const h = harness.load({}); try { return await fn(h); } finally { harness.restore(); } };
const rows = (h, cat) => h.B._leaderboard.boards(null)[cat];

(async () => {
  await run(async (h) => {
    table(h);
    h.B._recordGameResult({ gameOver: false, players: [] });
    same("a running game is not logged", h.B._leaderboard.count(), 0);
    h.B._recordGameResult(over("player-0", { status: "conceded" }));
    same("a finished 1v1 is logged once", h.B._leaderboard.count(), 1);
    h.B._recordGameResult(over("player-0"));
    same("the same game again isn't logged twice", h.B._leaderboard.count(), 1);
    const g = h.B._leaderboard.exportPod(`${ANNE},${BEN}`).file.games[0];
    same("1v1, highest deck bracket, winner", [g.mode, g.bracket, g.players.find((p) => p.steam === ANNE).result, g.players.find((p) => p.steam === BEN).result], ["1v1", 4, "win", "loss"]);
    same("the conceder is marked", g.players.find((p) => p.steam === BEN).how, "concede");
    ok("a name with markup is cleaned", g.players.every((p) => !/[<>]/.test(p.name)), JSON.stringify(g.players));
  });
  await run(async (h) => {
    table(h);
    h.B._recordGameResult(over("player-1", { status: "conceded" }));
    const g = h.B._leaderboard.exportPod(`${ANNE},${BEN}`).file.games[0];
    same("a conceded loss", g.players.find((p) => p.steam === BEN).how, "concede");
  });
  await run(async (h) => {
    table(h, { engineGameId: "draw-1" });
    h.B._recordGameResult({ gameOver: true, winnerId: null, players: [{ id: "player-0", status: "lost" }, { id: "player-1", status: "lost" }] });
    const g = h.B._leaderboard.exportPod(`${ANNE},${BEN}`).file.games[0];
    same("no winner is a draw for both", g.players.map((p) => p.result), ["draw", "draw"]);
  });
  // a seat's Steam ID is the one at the start: someone else typing from that colour later changes nothing
  await run(async (h) => {
    table(h, { engineGameId: "frozen-1" });
    h.B.onTTS({ t: "board", color: "Red", steam: "76561190000000099", text: "", host: false }); await h.flush();
    same("a later message from a seated colour keeps the start's pod", h.B._onBoardHttp("/board", "GET").current, [ANNE, BEN].sort().join(","));
    h.B._recordGameResult(over("player-0"));
    same("the game is logged for the people at the start", h.B._leaderboard.pods().map((p) => p.key), [[ANNE, BEN].sort().join(",")]);
  });
  // a game with no engine id says so; an AI seat gives no "no Steam ID" chat; the name falls back to the colour
  await run(async (h) => {
    table(h, { engineGameId: null });
    h.B._recordGameResult(over("player-0"));
    same("no engine id: not logged", h.B._leaderboard.count(), 0);
    table(h, { engineGameId: "ai-2", slotColor: { "player-0": "Blue", "player-1": "Green" } });
    const n = h.effects.length;
    h.B._recordGameResult(over("player-0")); await h.flush();
    ok("an AI seat: no misleading Steam ID chat", !chats(h, n).some((c) => /no Steam ID/.test(c)), chats(h, n).join("|"));
    table(h, { engineGameId: "names-1", steamNames: {} });
    h.B._recordGameResult(over("player-0"));
    const g = h.B._leaderboard.exportPod([ANNE, BEN].sort().join(",")).file.games[0];
    same("no Steam name: the colour is the label", g.players.map((p) => p.name).sort(), ["Blue", "Red"]);
    same("the format is kept", g.format, "commander");
  });
  // the same game logged twice says so once; a game the disk refused is announced as not saved
  await run(async (h) => {
    table(h, { engineGameId: "once-1" });
    const n = h.effects.length;
    h.B._recordGameResult(over("player-0")); h.B._recordGameResult(over("player-0")); await h.flush();
    same("one chat line per game", chats(h, n).filter((c) => /this game is logged/.test(c)).length, 1);
    table(h, { engineGameId: "nosave-1" });
    const real = h.B._leaderboard.record;
    h.B._leaderboard.record = (x) => { const r = real(x); return r.ok ? { ...r, saved: false } : r; };
    const m = h.effects.length;
    h.B._recordGameResult(over("player-0")); await h.flush();
    h.B._leaderboard.record = real;
    ok("a game the disk refused is not announced as logged", !chats(h, m).some((c) => /this game is logged/.test(c)) && chats(h, m).some((c) => /could not be saved/.test(c)), chats(h, m).join("|"));
  });
  // the current pod does not depend on the seat order
  await run(async (h) => {
    table(h, { steam: { Blue: BEN, Red: ANNE } });
    same("the pod is sorted whatever the seats", h.B._onBoardHttp("/board", "GET").current, [ANNE, BEN].sort().join(","));
  });
  // a restart mid-game keeps the leaderboard's facts
  await run(async (h) => {
    table(h, { engineGameId: "resume-1" });
    const fs = require("fs"), fake = fs.writeFile;
    let saved = null;
    fs.writeFile = (p, d, cb) => { saved = String(d); if (cb) cb(null); };
    try { h.B.saveResume(); await h.flush(); } finally { fs.writeFile = fake; }
    const g = JSON.parse(saved || "{}").game || {};
    same("the resume file keeps the engine id, Steam IDs, names and brackets", [g.engineGameId, g.boardSteam, g.steamNames?.Blue, g.deckBrackets], ["resume-1", { Blue: ANNE, Red: BEN }, "Anne", { Blue: 3, Red: 4 }]);
  });
  // stats: kept with the game, said in chat, and given to the page
  await run(async (h) => {
    const PS = require("../bridge/playerstats");
    const mine = PS.newStats(); mine.cast.creature = 4; mine.dmg.total = 12; mine.dmg.creature = 12; mine.kills = 1; mine.colors.R = 3; mine.ctypes = { Goblin: 4 }; mine.commanders = ["Krenko"];
    const his = PS.newStats(); his.cast.instant = 2; his.deaths = 1;
    table(h, { engineGameId: "stats-1", statsC: { feed() {}, result: () => ({ "player-0": mine, "player-1": his }) } });
    h.B._recordGameResult(over("player-0"));
    const prof = h.B._onBoardHttp(`/board?stats=${ANNE}`, "GET");
    same("the page's profile: the game's stats were kept for the player", [prof.ok, prof.profile?.stats.cast.creature, prof.profile?.stats.dmg.total, prof.profile?.stats.most.commander], [true, 4, 12, "Krenko"]);
    same("a bad id and an unknown player are refused", [h.B._onBoardHttp("/board?stats=abc", "GET").ok, h.B._onBoardHttp("/board?stats=76561190000000099", "GET").ok], [false, false]);
    let n = h.effects.length;
    h.B.onTTS({ t: "board", color: "Blue", steam: ANNE, text: "stats", host: false }); await h.flush();
    const say = chats(h, n).join("|");
    ok("mtg board stats: your own card for this pod", /This pod\. Anne: 1-0 in 1 game/.test(say) && /4 creatures/.test(say) && /damage: 12/.test(say) && /red, Goblin, creature, Krenko/.test(say), say);
    n = h.effects.length;
    h.B.onTTS({ t: "board", color: "Blue", steam: ANNE, text: "stats red", host: false }); await h.flush();
    ok("mtg board stats red: that seat's card", /Ben: 0-1 in 1 game/.test(chats(h, n).join("|")) && /1 death/.test(chats(h, n).join("|")), chats(h, n).join("|"));
    n = h.effects.length;
    h.B.onTTS({ t: "board", color: "Blue", steam: ANNE, text: "stats all", host: false }); await h.flush();
    ok("mtg board stats all: across every pod", /Across every pod\. Anne/.test(chats(h, n).join("|")), chats(h, n).join("|"));
    n = h.effects.length;
    h.B.onTTS({ t: "board", color: "Blue", steam: ANNE, text: "stats nonsense", host: false }); await h.flush();
    ok("mtg board stats nonsense: the use line", /Use:  mtg board stats/.test(chats(h, n).join("|")), chats(h, n).join("|"));
    n = h.effects.length;
    h.B.onTTS({ t: "board", color: "Blue", steam: "", text: "stats", host: false }); await h.flush();
    ok("no Steam ID: said", /No Steam ID for you/.test(chats(h, n).join("|")), chats(h, n).join("|"));
    table(h, { engineGameId: "stats-2" });
    n = h.effects.length;
    h.B.onTTS({ t: "board", color: "Red", steam: BEN, text: "stats", host: false }); await h.flush();
    ok("a table with no stats game collector still logs and answers", /Ben: 0-1/.test(chats(h, n).join("|")), chats(h, n).join("|"));
  });
  // a game that went through a bridge restart is logged with no stats (half a game would pass for a whole one)
  await run(async (h) => {
    const PS = require("../bridge/playerstats");
    const mine = PS.newStats(); mine.cast.creature = 9;
    table(h, { engineGameId: "lost-1", statsLost: true, statsC: { feed() {}, result: () => ({ "player-0": mine }) } });
    h.B._recordGameResult(over("player-0"));
    const g = h.B._leaderboard.exportPod(`${ANNE},${BEN}`).file.games[0];
    ok("a resumed game: logged, with no stats", g && g.players.every((p) => p.stats == null), JSON.stringify(g?.players));
  });
  // the tile on the table: said at hello and after every logged game
  await run(async (h) => {
    const PS = require("../bridge/playerstats");
    const tile = (from = 0) => h.effects.slice(from).filter((e) => e.tts?.t === "lb_tile").map((e) => e.tts);
    table(h, { engineGameId: "tile-1" });
    let n = h.effects.length;
    h.B.onTTS({ t: "hello", color: "Blue" }); await h.flush();
    let t = tile(n);
    ok("hello: the table is sent the tile, even with no game yet", t.length === 1 && t[0].all.rows.length === 0 && t[0].all.stat === null, JSON.stringify(t));
    same("hello: this table's pod is named, with no rows", [t[0].pod?.title, t[0].pod?.rows], ["This table's pod", []]);
    const mine = PS.newStats(); mine.cast.creature = 4; mine.commanders = ["Krenko"];
    table(h, { engineGameId: "tile-2", statsC: { feed() {}, result: () => ({ "player-0": mine, "player-1": PS.newStats() }) } });
    n = h.effects.length;
    h.B._recordGameResult(over("player-0")); await h.flush();
    t = tile(n);
    ok("a logged game: the tile is sent again, once", t.length === 1, t.length);
    same("the pod's board: the rows, top first, with the record and percentage", [t[0].pod.rows.map((r) => r.h), t[0].pod.rows[0].l], [["1v1", "bracket 4"], ["1. Anne  1-0  (100%)", "2. Ben  0-1  (0%)"]]);
    ok("everyone's board is the same games here", JSON.stringify(t[0].all.rows) === JSON.stringify(t[0].pod.rows), JSON.stringify(t[0].all.rows));
    same("the stat card is the latest winner's", [t[0].pod.stat.title, t[0].pod.stat.lines.length, /4 creatures/.test(t[0].pod.stat.lines[1])], ["Anne, the latest winner", 4, true]);
    // at most 3 rows a board
    for (let i = 0; i < 7; i++) { const st = "7656119000000020" + i; h.B._leaderboard.record({ gameId: "extra" + i, players: [{ steam: ANNE, name: "Anne", result: "win" }, { steam: st, name: "P" + i, result: "loss" }] }); }
    n = h.effects.length;
    h.B.onTTS({ t: "hello", color: "Blue" }); await h.flush();
    t = tile(n);
    ok("at most 3 rows a board", t[0].all.rows.every((r) => r.l.length <= 3) && t[0].all.rows.some((r) => r.l.length === 3), JSON.stringify(t[0].all.rows.map((r) => r.l.length)));
    // a table with no pod yet: no pod board, everyone's is there
    table(h, { engineGameId: "tile-3", steam: { Blue: ANNE, Red: "" }, boardSteam: {} });
    n = h.effects.length;
    h.B.onTTS({ t: "hello", color: "Blue" }); await h.flush();
    t = tile(n);
    ok("no pod yet: pod is null, everyone's rows are there", t.length === 1 && t[0].pod === null && t[0].all.rows.length > 0, JSON.stringify(t).slice(0, 200));
    // a draw as the latest game: no winner, so no stat card
    table(h, { engineGameId: "tile-4" });
    n = h.effects.length;
    h.B._recordGameResult({ gameOver: true, winnerId: null, players: [{ id: "player-0", status: "lost" }, { id: "player-1", status: "lost" }] }); await h.flush();
    t = tile(n);
    ok("a draw as the latest game: no stat card, the boards still sent", t.length === 1 && t[0].pod.stat === null && t[0].pod.rows.length > 0, JSON.stringify(t).slice(0, 200));
  });
  // not logged
  await run(async (h) => {
    table(h, { engineGameId: "ai-1", slotColor: { "player-0": "Blue", "player-1": "Green" } }); // (Green isn't a seat: an AI)
    h.B._recordGameResult(over("player-0"));
    same("an AI seat: not logged", h.B._leaderboard.count(), 0);
    table(h, { engineGameId: "nosteam", steam: { Blue: ANNE, Red: "" } });
    const n = h.effects.length;
    h.B._recordGameResult(over("player-0")); await h.flush();
    same("no Steam ID: not logged", h.B._leaderboard.count(), 0);
    ok("no Steam ID: the table is told why", chats(h, n).some((c) => /Red has no Steam ID/.test(c)), chats(h, n).join("|"));
    table(h, { engineGameId: "team", teamMode: "2hg" });
    h.B._recordGameResult(over("player-0"));
    table(h, { engineGameId: "arch", arch: { color: "Blue" } });
    h.B._recordGameResult(over("player-0"));
    table(h, { engineGameId: "stopped", stopped: { why: "x" } });
    h.B._recordGameResult(over("player-0"));
    table(h, { engineGameId: "replay", replay: true });
    h.B._recordGameResult(over("player-0"));
    same("team, Archenemy, stopped, replay: not logged", h.B._leaderboard.count(), 0);
  });
  // chat
  await run(async (h) => {
    table(h);
    h.B._recordGameResult(over("player-0"));
    let n = h.effects.length;
    h.B.onTTS({ t: "board", color: "Blue", steam: ANNE, text: "", host: true }); await h.flush();
    ok("mtg board: this pod's 1v1 and bracket", chats(h, n).some((c) => /1v1: 1\. Anne 1-0/.test(c)) && chats(h, n).some((c) => /bracket 4: 1\. Anne/.test(c)), chats(h, n).join("|"));
    n = h.effects.length;
    h.B.onTTS({ t: "board", color: "Blue", steam: ANNE, text: "ffa", host: false }); await h.flush();
    ok("mtg board ffa: none yet", chats(h, n).some((c) => /No free for all games yet/.test(c)), chats(h, n).join("|"));
    n = h.effects.length;
    h.B.onTTS({ t: "board", color: "Blue", steam: ANNE, text: "nonsense", host: false }); await h.flush();
    ok("mtg board nonsense: the usage", chats(h, n).some((c) => /Use:  mtg board/.test(c)));
    n = h.effects.length;
    h.B.onTTS({ t: "board", color: "Red", steam: BEN, text: "export", host: false }); await h.flush();
    ok("a guest can't export", chats(h, n).some((c) => /Only the host/.test(c)));
    n = h.effects.length;
    h.B.onTTS({ t: "board", color: "Blue", steam: ANNE, text: "import ../../secret.json", host: true }); await h.flush();
    ok("an import name with a path is refused (this bridge also has no folder here)", chats(h, n).some((c) => /no leaderboard folder|Use:  mtg board import/.test(c)), chats(h, n).join("|"));
    n = h.effects.length;
    h.B.onTTS({ t: "board", color: "Red", steam: BEN, text: "all", host: false }); await h.flush();
    ok("a guest can't list every pod or every game", chats(h, n).some((c) => /Only the host sees every pod/.test(c)), chats(h, n).join("|"));
    n = h.effects.length;
    h.B.onTTS({ t: "board", color: "Blue", steam: ANNE, text: "pods", host: true }); await h.flush();
    ok("mtg board pods", chats(h, n).some((c) => /Pods: Anne \+ Ben \(1\)/.test(c)), chats(h, n).join("|"));
  });
  // the page's route
  await run(async (h) => {
    table(h);
    h.B._recordGameResult(over("player-0"));
    const got = h.B._onBoardHttp("/board", "GET");
    ok("GET /board: count, current pod, universal boards", got.ok && got.count === 1 && got.current === `${ANNE},${BEN}` && got.boards["1v1"].length === 2, JSON.stringify(got).slice(0, 200));
    ok("GET /board?pod=: a made-up pod refused", !h.B._onBoardHttp("/board?pod=abc", "GET").ok);
    const ex = h.B._onBoardHttp("/board", "POST", { kind: "export", pod: `${ANNE},${BEN}` });
    ok("export gives the file", ex.ok && ex.file.games.length === 1, JSON.stringify(ex).slice(0, 200));
    ok("export of a pod without games refused", !h.B._onBoardHttp("/board", "POST", { kind: "export", pod: `${ANNE},76561190000000009` }).ok);
    const insp = h.B._onBoardHttp("/board", "POST", { kind: "inspect", file: ex.file });
    ok("inspect: the game is already here", insp.ok && insp.pods[0].already === 1 && insp.pods[0].games === 0, JSON.stringify(insp));
    const dup = h.B._onBoardHttp("/board", "POST", { kind: "import", file: ex.file, pods: [`${ANNE},${BEN}`] });
    same("import of what is here adds nothing", dup.added, 0);
    const bad = h.B._onBoardHttp("/board", "POST", { kind: "import", file: { format: "mtg-leaderboard", v: 1, games: [], check: "x" }, pods: [] });
    ok("a file with a wrong check is refused", !bad.ok);
    // a file sent in pieces
    const text = JSON.stringify(ex.file), cut = 100, n = Math.ceil(text.length / cut), id = "abcdef0123456789";
    let last;
    for (let i = n - 1; i >= 0; i--) last = h.B._onBoardHttp("/board", "POST", { kind: "part", upload: id, i, n, text: text.slice(i * cut, (i + 1) * cut) }); // (any order)
    ok("pieces in any order: complete", last.ok && last.complete === true, JSON.stringify(last));
    const viaUp = h.B._onBoardHttp("/board", "POST", { kind: "inspect", upload: id });
    ok("inspect of the upload", viaUp.ok && viaUp.pods.length === 1, JSON.stringify(viaUp));
    ok("import of the upload; it is then gone", h.B._onBoardHttp("/board", "POST", { kind: "import", upload: id, pods: [] }).ok && !h.B._onBoardHttp("/board", "POST", { kind: "inspect", upload: id }).ok);
    ok("a piece too long refused", !h.B._onBoardHttp("/board", "POST", { kind: "part", upload: "abcdef0123456780", i: 0, n: 1, text: "x".repeat(9001) }).ok);
    ok("a bad upload id refused", !h.B._onBoardHttp("/board", "POST", { kind: "part", upload: "../x", i: 0, n: 1, text: "{}" }).ok);
    ok("not JSON refused", !h.B._onBoardHttp("/board", "POST", { kind: "part", upload: "abcdef0123456781", i: 0, n: 1, text: "{nope" }).ok);
    ok("a third upload at once refused", (() => { h.B._onBoardHttp("/board", "POST", { kind: "part", upload: "1111111111111111", i: 0, n: 2, text: "{" }); h.B._onBoardHttp("/board", "POST", { kind: "part", upload: "2222222222222222", i: 0, n: 2, text: "{" }); return !h.B._onBoardHttp("/board", "POST", { kind: "part", upload: "3333333333333333", i: 0, n: 2, text: "{" }).ok; })());
    ok("a non-object body is refused", !h.B._onBoardHttp("/board", "POST", { kind: "nope" }).ok);
    ok("pods must be pod keys", h.B._onBoardHttp("/board", "POST", { kind: "import", file: ex.file, pods: ["__proto__", 5, "x"] }).added === 0);
  });
  process.stdout.write(`${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
