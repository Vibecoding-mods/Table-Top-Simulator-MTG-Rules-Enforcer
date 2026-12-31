// bridge/leaderboard.js: the log, the pods, the categories, and the import checks (docs/leaderboard-spec.md).
//   node tests/test_leaderboard.js
const fs = require("fs");
const os = require("os");
const path = require("path");
const L = require("../bridge/leaderboard");

let failed = 0, passed = 0;
const ok = (name, cond, why) => { if (cond) passed++; else { failed++; process.stdout.write(`FAIL ${name}${why ? `: ${why}` : ""}\n`); } };
const same = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

const A = "76561190000000001", B = "76561190000000002", C = "76561190000000003", D = "76561190000000004", E = "76561190000000005";
const P = (steam, name, result, deckBracket, how) => ({ steam, name, result, deckBracket, ...(how ? { how } : {}) });
let clock = Date.UTC(2026, 11, 30, 12, 0, 0);
const mk = (opts = {}) => L.createLeaderboard({ now: () => (clock += 60000), newId: () => "aaaaaaaaaaaa", ...opts });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "mtg-board-"));
let n = 0;
const game = (lb, players, extra = {}) => lb.record({ gameId: `g${++n}`, players, ...extra });
const row = (rows, steam) => rows.find((r) => r.steam === steam);

// ── what is logged ──
{
  const lb = mk();
  const r = game(lb, [P(A, "Anne", "win", 3), P(B, "Ben", "loss", 4)]);
  ok("1v1 logged", r.ok && r.game.mode === "1v1", JSON.stringify(r));
  same("bracket is the highest deck at the table", r.game.bracket, 4);
  const f = game(lb, [P(A, "Anne", "loss", 2), P(B, "Ben", "win", 2), P(C, "Cara", "loss", null), P(D, "Dan", "loss", 1)]);
  ok("free for all logged", f.ok && f.game.mode === "ffa" && f.game.bracket === 2, JSON.stringify(f));
  const u = game(lb, [P(A, "Anne", "win", null), P(B, "Ben", "loss", null)]);
  same("no deck bracket: none", u.game.bracket, null);
  same("a draw for everyone", game(lb, [P(A, "Anne", "draw", 5), P(B, "Ben", "draw", 5)]).ok, true);
  ok("two winners refused", !game(lb, [P(A, "Anne", "win"), P(B, "Ben", "win")]).ok);
  ok("no winner and a loss refused", !game(lb, [P(A, "Anne", "loss"), P(B, "Ben", "loss")]).ok);
  ok("a draw with a winner refused", !game(lb, [P(A, "Anne", "win"), P(B, "Ben", "draw"), P(C, "Cara", "draw")]).ok);
  ok("no Steam ID refused", !game(lb, [P(A, "Anne", "win"), P("", "Ben", "loss")]).ok);
  ok("a Steam ID twice refused", !game(lb, [P(A, "Anne", "win"), P(A, "Anne", "loss")]).ok);
  ok("one player refused", !game(lb, [P(A, "Anne", "win")]).ok);
  ok("a colour is no Steam ID", !game(lb, [P("Blue", "Anne", "win"), P(B, "Ben", "loss")]).ok);
  ok("the same game id twice is logged once", (() => { const x = lb.record({ gameId: "dup", players: [P(A, "Anne", "win"), P(B, "Ben", "loss")] }); return x.ok && !lb.record({ gameId: "dup", players: [P(A, "Anne", "win"), P(B, "Ben", "loss")] }).ok; })());
}

// ── categories, pods, the universal board ──
{
  const lb = mk();
  game(lb, [P(A, "Anne", "win", 3), P(B, "Ben", "loss", 3)]); // 1v1, b3
  game(lb, [P(A, "Anne", "win", 3), P(B, "Ben", "loss", 2)]); // 1v1, b3
  game(lb, [P(A, "Anne", "loss", 4), P(B, "Ben", "win", 2), P(C, "Cara", "loss", 2)]); // ffa A,B,C, b4
  game(lb, [P(A, "Anne", "loss", 1), P(B, "Ben", "loss", 1), P(C, "Cara", "win", 1), P(D, "Dan", "loss", 1)]); // ffa A..D, b1
  const all = lb.boards(null);
  same("universal 1v1: Anne 2-0", [row(all["1v1"], A).wins, row(all["1v1"], A).losses], [2, 0]);
  same("universal 1v1 has only the two", all["1v1"].map((r) => r.steam).sort(), [A, B]);
  same("universal ffa counts both ffa games", all.ffa.reduce((s, r) => s + r.games, 0), 7);
  same("bracket 3 board: the two 1v1 games", all.b3.map((r) => r.games), [2, 2]);
  same("bracket 4 board: the ffa", all.b4.reduce((s, r) => s + r.games, 0), 3);
  same("bracket 2 board is empty", all.b2, []);
  const podAB = lb.boards(`${A},${B}`);
  same("pod A+B: only its two games", podAB["1v1"].reduce((s, r) => s + r.games, 0), 4);
  same("pod A+B: no ffa", podAB.ffa, []);
  const podABC = lb.boards(`${A},${B},${C}`);
  same("pod A+B+C: its one ffa game", podABC.ffa.reduce((s, r) => s + r.games, 0), 3);
  same("pod A+B+C: Ben won", row(podABC.ffa, B).wins, 1);
  same("a different fourth player is another pod", lb.pods().map((p) => p.key).sort(), [`${A},${B}`, `${A},${B},${C}`, `${A},${B},${C},${D}`]);
  same("sorted: most wins first", all["1v1"][0].steam, A);
  same("win percent", row(all["1v1"], A).winPct, 100);
}

// ── names: the latest one seen; no markup ──
{
  const lb = mk();
  game(lb, [P(A, "OldName", "win"), P(B, "Ben", "loss")]);
  game(lb, [P(A, "New Name", "loss"), P(B, "Ben", "win")]);
  same("latest name wins", row(lb.boards(null)["1v1"], A).name, "New Name");
  const x = game(lb, [P(A, "<b>[ff0000]Evil\"`\\{x}&", "win"), P(B, "Ben", "loss")]);
  ok("markup stripped from a name", x.ok && !/[<>\[\]"`\\{}&]/.test(x.game.players[0].name), x.game?.players[0].name);
  same("a name is cut at 40", game(lb, [P(A, "x".repeat(200), "win"), P(B, "Ben", "loss")]).game.players[0].name.length, 40);
}

// ── the files: kept, reloaded, damaged lines ──
{
  const dir = tmp();
  const lb = mk({ dir });
  game(lb, [P(A, "Anne", "win", 3), P(B, "Ben", "loss", 3)]);
  ok("a game is on disk with its time", /"at":"2026-12-30T\d\d:\d\d:\d\d/.test(fs.readFileSync(path.join(dir, "games.jsonl"), "utf8")));
  const again = mk({ dir });
  same("reloaded", again.count(), 1);
  same("the host id is kept", again.hostId(), lb.hostId());
  fs.appendFileSync(path.join(dir, "games.jsonl"), "not json\n{\"id\":\"x\"}\n");
  const dmg = mk({ dir });
  same("damaged lines skipped, good one kept", [dmg.count(), dmg.damaged()], [1, 2]);
  ok("a game recorded after damage still saves", game(dmg, [P(A, "Anne", "win"), P(C, "Cara", "loss")]).ok && mk({ dir }).count() === 2);
  // a folder that can't be read is never written over
  const bad = path.join(dir, "games.jsonl");
  fs.rmSync(bad); fs.mkdirSync(bad); // (a folder where the file should be: reading it fails, not ENOENT)
  const stuck = mk({ dir });
  ok("an unreadable log is left alone", !game(stuck, [P(A, "Anne", "win"), P(B, "Ben", "loss")]).ok);
  fs.rmSync(dir, { recursive: true, force: true });
}

// ── export and import ──
{
  const hostA = mk(), hostB = mk({ newId: () => "bbbbbbbbbbbb" });
  game(hostA, [P(A, "Anne", "win", 3), P(B, "Ben", "loss", 3), P(C, "Cara", "loss", 3)]);
  game(hostA, [P(A, "Anne", "loss", 3), P(B, "Ben", "win", 3), P(C, "Cara", "loss", 3)]);
  game(hostA, [P(A, "Anne", "win", 2), P(D, "Dan", "loss", 2)]); // another pod
  const key = `${A},${B},${C}`;
  const ex = hostA.exportPod(key);
  ok("export: only the pod's games", ex.ok && ex.file.games.length === 2 && ex.file.games.every((g) => L.podKeyOf(g.players) === key));
  ok("export of a made-up pod refused", !hostA.exportPod("1,2").ok && !hostA.exportPod(`${A},${E}`).ok);
  const file = JSON.parse(JSON.stringify(ex.file)); // (through a file: nothing shared by reference)
  const look = hostB.inspect(file);
  ok("inspect: one pod, 2 new, not mine yet", look.ok && look.pods.length === 1 && look.pods[0].games === 2 && look.pods[0].mine === false, JSON.stringify(look));
  const none = hostB.importFile(file);
  same("by default only pods already held: nothing for a new host", [none.ok, none.added, none.skipped], [true, 0, 2]);
  const got = hostB.importFile(file, { pods: [key] });
  same("the chosen pod is added", [got.ok, got.added, got.already], [true, 2, 0]);
  const twice = hostB.importFile(file, { pods: [key] });
  same("a second import adds nothing", [twice.added, twice.already], [0, 2]);
  same("host B's pod board matches host A's", JSON.stringify(hostB.boards(key)), JSON.stringify(hostA.boards(key)));
  // both ways: B's own game for the pod goes to A
  game(hostB, [P(A, "Anne", "win", 3), P(B, "Ben", "loss", 3), P(C, "Cara", "loss", 3)]);
  const back = hostA.importFile(hostB.exportPod(key).file);
  same("B's own game reaches A (A holds the pod); the two A made are not doubled", [back.added, back.already], [1, 2]);
  same("both boards equal after both ways", JSON.stringify(hostA.boards(key)), JSON.stringify(hostB.boards(key)));
  // a default import only takes pods the host already has
  const hostC = mk({ newId: () => "cccccccccccc" });
  game(hostC, [P(A, "Anne", "win"), P(D, "Dan", "loss")]);
  const mine = hostC.importFile(hostA.exportPod(`${A},${D}`).file);
  same("a pod the host already has is taken by default", mine.added, 1);

  // undo
  const undo = hostB.undoImport(got.batch);
  same("undo takes the imported games back", [undo.ok, undo.removed, hostB.count()], [true, 2, 1]);
  ok("undo of nothing refused", !hostB.undoImport("deadbeef").ok && !hostB.undoImport("../x").ok);

  // damage and tampering
  const t1 = JSON.parse(JSON.stringify(file)); t1.games[0].players[0].result = "loss";
  ok("a changed game is refused (check value)", !hostB.importFile(t1, { pods: [key] }).ok);
  const t2 = JSON.parse(JSON.stringify(file)); t2.check = "0".repeat(64);
  ok("a wrong check value is refused", !hostB.importFile(t2, { pods: [key] }).ok);
  ok("not a leaderboard file", !hostB.importFile({ hello: 1 }).ok && !hostB.importFile(null).ok && !hostB.importFile("x").ok && !hostB.importFile([]).ok);
  // a crafted file with a valid check value but bad games: each game checked again
  const crypto = require("crypto");
  const sign = (games) => ({ format: L.FORMAT, v: 1, games, check: crypto.createHash("sha256").update(JSON.stringify(games)).digest("hex") });
  const evil = [
    { id: "evil1", at: "2026-01-01T00:00:00Z", players: [{ steam: A, name: "x", result: "win" }, { steam: B, name: "y", result: "win" }] }, // two winners
    { id: "../../etc/passwd", at: "2026-01-01T00:00:00Z", players: [{ steam: A, name: "x", result: "win" }, { steam: B, name: "y", result: "loss" }] }, // bad id
    { id: "evil3", at: "yesterday", players: [{ steam: A, name: "x", result: "win" }, { steam: B, name: "y", result: "loss" }] }, // bad date
    { id: "evil4", at: "2026-01-01T00:00:00Z", players: [{ steam: "Blue", name: "x", result: "win" }, { steam: B, name: "y", result: "loss" }] }, // no Steam ID
    { id: "ok0001", at: "2026-01-01T00:00:00Z", __proto__: { polluted: 1 }, constructor: { x: 1 }, players: [{ steam: A, name: "<script>alert(1)</script>", result: "win", deckBracket: 99 }, { steam: B, name: "y", result: "loss", extra: "junk" }] },
  ];
  const h2 = mk({ newId: () => "dddddddddddd" });
  const r2 = h2.importFile(sign(evil), { pods: [`${A},${B}`] });
  same("crafted file: only the one valid game is added, the rest counted bad", [r2.ok, r2.added, r2.bad], [true, 1, 4]);
  const kept = h2.boards(null)["1v1"];
  ok("crafted file: a name with markup is cleaned", !/[<>]/.test(row(kept, A).name), row(kept, A).name);
  ok("crafted file: no pollution of Object", ({}).polluted === undefined && ({}).x === undefined);
  const g0 = h2.exportPod(`${A},${B}`).file.games[0];
  same("crafted file: only known fields kept; a bracket of 99 dropped", [Object.keys(g0).sort().join(), g0.players[0].deckBracket, "extra" in g0.players[1]], ["at,bracket,id,imp,mode,players,v", null, false]);
    // a forged file can't relabel a player by a far-future date, nor beat the host's own games for a label; a deep one is refused, not thrown
  const future = sign([{ id: "fut0001", at: "2999-01-01T00:00:00Z", players: [{ steam: A, name: "Fake", result: "win" }, { steam: B, name: "y", result: "loss" }] }]);
  same("a game dated far in the future is refused (bad)", [h2.importFile(future, { pods: [`${A},${B}`] }).added, h2.importFile(future, { pods: [`${A},${B}`] }).bad], [0, 1]);
  const hostN = mk({ newId: () => "eeeeeeeeeeee" });
  game(hostN, [P(A, "Real", "win"), P(B, "Ben", "loss")]);
  const late = sign([{ id: "lbl0001", at: new Date(Date.now() + 3600000).toISOString().replace(/\.\d+Z$/, "Z"), players: [{ steam: A, name: "Relabelled", result: "win" }, { steam: B, name: "Ben", result: "loss" }] }]);
  hostN.importFile(late, { pods: [`${A},${B}`] });
  same("the host's own games name a player, not an imported later one", row(hostN.boards(null)["1v1"], A).name, "Real");
  const deep = { format: L.FORMAT, v: 1, games: JSON.parse("[".repeat(5000) + "]".repeat(5000)), check: "x" };
  ok("a deeply nested file is refused, not thrown", (() => { try { const r = hostN.inspect(deep); return !r.ok; } catch { return false; } })());
  const dup = sign([evil[4], evil[4]]);
  same("a game twice in one file counts once in the preview", hostN.inspect(dup).pods.map((p) => [p.games, p.already]), [[1, 1]]);
  // limits
  const many = sign(Array.from({ length: 5001 }, (_, i) => ({ id: `big${i}`, at: "2026-01-01T00:00:00Z", players: [] })));
  ok("a file with too many games is refused", !h2.importFile(many).ok);
}

// ── limits and boundaries (found missing by the mutation pass) ──
{
  const crypto = require("crypto");
  const sign = (games) => ({ format: L.FORMAT, v: 1, games, check: crypto.createHash("sha256").update(JSON.stringify(games)).digest("hex") });
  const lb = mk();
  ok("a Steam ID of 4 digits is refused", !game(lb, [P("1234", "x", "win"), P(B, "y", "loss")]).ok);
  ok("a game id of 2 characters is refused", !L.checkGame({ id: "ab", at: "2026-01-01T00:00:00Z", players: [{ steam: A, result: "win" }, { steam: B, result: "loss" }] }).game);
  ok("a game id of 3 characters is kept", !!L.checkGame({ id: "abc", at: "2026-01-01T00:00:00Z", players: [{ steam: A, result: "win" }, { steam: B, result: "loss" }] }).game);
  const many = (k) => Array.from({ length: k }, (_, i) => P("765611900000001" + String(i).padStart(2, "0"), "p" + i, i ? "loss" : "win"));
  ok("8 players are logged", game(lb, many(8)).ok);
  ok("9 players are refused", !game(lb, many(9)).ok);
  same("the pod key ignores the seat order", L.podKeyOf([{ steam: C }, { steam: A }, { steam: B }]), [A, B, C].join(","));
  const lb2 = mk();
  game(lb2, [P(B, "Ben", "win"), P(A, "Anne", "loss")]);
  game(lb2, [P(A, "Anne", "win"), P(B, "Ben", "loss")]);
  same("games with the seats the other way round land in one pod", [lb2.pods().length, lb2.boards([A, B].join(","))["1v1"].length], [1, 2]);
  const br = (b) => L.checkGame({ id: "bb1", at: "2026-01-01T00:00:00Z", players: [{ steam: A, result: "win", deckBracket: b }, { steam: B, result: "loss" }] }).game.players[0].deckBracket;
  same("deck brackets 0 and 6 are dropped, 1 and 5 kept", [br(0), br(6), br(1), br(5)], [null, null, 1, 5]);
  ok("an empty name falls back to the Steam ID", game(lb, [P(A, "", "win"), P(B, "b", "loss")]).game.players[0].name === A);
  ok("a name of 41 characters is cut to 40", L.checkGame({ id: "nm1", at: "2026-01-01T00:00:00Z", players: [{ steam: A, name: "x".repeat(41), result: "win" }, { steam: B, result: "loss" }] }).game.players[0].name.length === 40);
  // win percent, draws, order
  const lb3 = mk();
  game(lb3, [P(A, "Zed", "win"), P(D, "Dan", "loss")]);
  game(lb3, [P(B, "Amy", "win"), P(E, "Eve", "loss")]);
  game(lb3, [P(B, "Amy", "draw"), P(C, "Cara", "draw")]);
  const r3 = lb3.boards(null)["1v1"];
  same("more wins first, then the higher win percent (Zed 100% before Amy 50%)", r3.slice(0, 2).map((r) => r.name), ["Zed", "Amy"]);
  same("a draw is a draw, not a loss", [row(r3, B).draws, row(r3, B).losses, row(r3, B).wins], [1, 0, 1]);
  const lb4 = mk();
  game(lb4, [P(A, "a", "win"), P(B, "b", "loss")]); game(lb4, [P(A, "a", "loss"), P(B, "b", "win")]); game(lb4, [P(A, "a", "loss"), P(B, "b", "win")]);
  same("the win percent has one decimal (1 of 3 is 33.3)", row(lb4.boards(null)["1v1"], A).winPct, 33.3);
  // the pods, newest first
  const lb5 = mk();
  game(lb5, [P(A, "a", "win"), P(B, "b", "loss")]);
  game(lb5, [P(C, "c", "win"), P(D, "d", "loss")]);
  same("pods newest first", lb5.pods().map((p) => p.key), [[C, D].join(","), [A, B].join(",")]);
  game(lb5, [P(A, "a", "win"), P(B, "b", "loss")]);
  same("a pod played again moves to the front", lb5.pods().map((p) => p.key)[0], [A, B].join(","));
  // a file of exactly 5000 games is accepted, 5001 refused (above)
  const exact = sign(Array.from({ length: 5000 }, (_, i) => ({ id: "ok" + i, at: "2026-01-01T00:00:00Z", players: [{ steam: A, name: "a", result: "win" }, { steam: B, name: "b", result: "loss" }] })));
  ok("a file of 5000 games is accepted", mk().inspect(exact).ok);
}

// ── the log on disk ──
{
  const dir = tmp();
  const lb = mk({ dir });
  const r = game(lb, [P(A, "Anne", "win"), P(B, "Ben", "loss")]);
  same("a saved game says it was saved", r.saved, true);
  const file = path.join(dir, "games.jsonl");
  fs.appendFileSync(file, fs.readFileSync(file, "utf8")); // the same line twice
  same("a line twice on the disk counts once", [mk({ dir }).count(), mk({ dir }).damaged()], [1, 0]);
  // a torn last line: the next game must not be glued onto it
  fs.appendFileSync(file, '{"v":1,"id":"torn');
  const lb2 = mk({ dir });
  ok("the torn line is counted as damaged", lb2.count() === 1 && lb2.damaged() === 1, lb2.count() + "/" + lb2.damaged());
  ok("a game after a torn line is saved", game(lb2, [P(C, "Cara", "win"), P(D, "Dan", "loss")]).saved === true);
  same("and read back: both games kept", [mk({ dir }).count(), mk({ dir }).damaged()], [2, 1]);
  // an undo keeps the damaged line and a backup per import
  const lb3 = mk({ dir });
  const file2 = lb3.exportPod([A, B].join(",")).file;
  const hostB = mk({ dir: tmp(), newId: () => "bbbbbbbbbbbb" });
  game(hostB, [P(A, "Anne", "win"), P(B, "Ben", "loss")]);
  const imp = lb3.importFile(file2, { pods: [[A, B].join(",")] });
  ok("(nothing to add: the games are already here)", imp.ok && imp.added === 0);
  const foreign = { ...hostB.exportPod([A, B].join(",")).file };
  const imp2 = lb3.importFile(foreign, { pods: [[A, B].join(",")] });
  ok("a game from another host is added", imp2.ok && imp2.added === 1, JSON.stringify(imp2));
  const un = lb3.undoImport(imp2.batch);
  ok("undo takes it back", un.ok && un.removed === 1);
  ok("undo keeps the damaged line in the log", fs.readFileSync(file, "utf8").includes('"id":"torn'));
  ok("undo keeps a backup named for the import", fs.existsSync(file + "." + imp2.batch + ".bak"));
  // a log that cannot be written says so
  const blocker = path.join(tmp(), "afile"); fs.writeFileSync(blocker, "x");
  const lb4 = mk({ dir: path.join(blocker, "sub") });
  const bad = game(lb4, [P(A, "Anne", "win"), P(B, "Ben", "loss")]);
  ok("a game the disk refused is counted but not saved", bad.ok && bad.saved === false, JSON.stringify(bad));
  // a pod with more games than a file holds is not exported
  const big = mk();
  for (let i = 0; i < 5001; i++) big.record({ gameId: "b" + i, at: "2026-01-01T00:00:00Z", players: [P(A, "a", "win"), P(B, "b", "loss")] });
  ok("a pod over 5000 games is not exported (it could not be imported)", !big.exportPod([A, B].join(",")).ok);
  ok("isPodKey: ids, a comma, 2 or more", L.isPodKey([A, B].join(",")) && !L.isPodKey(A) && !L.isPodKey("a,b") && !L.isPodKey(null));
}

process.stdout.write(`${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
