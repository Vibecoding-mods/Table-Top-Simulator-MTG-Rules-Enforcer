// The leaderboard the bridge keeps on the host PC (docs/leaderboard-spec.md).
// A finished game with only people in it (every one with a Steam ID) is one line of games.jsonl in
// %APPDATA%/MTG-TTS/leaderboard/ (the bridge picks the folder), each with its date and time. Records are plain
// wins / losses / draws, by Steam ID; the name shown is the latest one seen for that Steam ID.
// A *pod* is the exact set of Steam IDs in a game: one player different is another pod, and its own boards. The
// *universal* board counts every game in the log whatever the pod. Each board has the categories 1v1, ffa (3 or
// more players) and bracket 1-5 (the highest deck bracket at the table); a game is in its size category and, with
// a bracket, in that one too.
// A host can export a pod's games (a file) and another host can import it (importFile): only games with an id the
// importer lacks, only pods the importer chose (by default the pods it already has), each game checked again.
// Nothing here reads or writes any file but its own folder's games.jsonl and meta.json (and the .tmp / .bak copies an
// undo makes). A damaged line is skipped and counted (an undo carries it over); a folder that could not be read is
// never written over.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const playerStats = require("./playerstats");

const FORMAT = "mtg-leaderboard";
const MAX_GAMES = 200000; // the log's size cap (a game is ~300 bytes)
const MAX_FILE_GAMES = 5000; // one import file (about the 2 MB the companion page may send)
const FUTURE_MS = 24 * 3600 * 1000; // a game dated later than a day from now is not believed
const CATEGORIES = ["1v1", "ffa", "b1", "b2", "b3", "b4", "b5"];
const CATEGORY_WORDS = { "1v1": "1v1", ffa: "free for all", b1: "bracket 1", b2: "bracket 2", b3: "bracket 3", b4: "bracket 4", b5: "bracket 5" };
const RESULTS = new Set(["win", "loss", "draw"]);
const HOW = new Set(["normal", "concede", "left"]);

const steamKey = (s) => { const v = String(s ?? ""); return /^\d{5,20}$/.test(v) ? v : null; };
// (a name reaches chat, the table and the companion page: no markup, colour codes, quotes, backslashes or braces)
const cleanName = (n) => String(n ?? "").replace(/<[^>]*>/g, "").replace(/[\x00-\x1f\x7f<>\[\]"`\\&{}]/g, "").trim().slice(0, 40);
const isoOk = (s) => typeof s === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(s) && !Number.isNaN(Date.parse(s)) && Date.parse(s) <= Date.now() + FUTURE_MS;
const podKeyOf = (players) => players.map((p) => p.steam).sort().join(",");
const isPodKey = (k) => typeof k === "string" && k.length <= 400 && /^\d{5,20}(,\d{5,20})+$/.test(k);
const sortedUnique = (a) => new Set(a).size === a.length;

// A game as it is kept, or { problem }. Used for a game the bridge ends and again for every imported one.
function checkGame(g) {
  if (!g || typeof g !== "object") return { problem: "not a game" };
  if (typeof g.id !== "string" || !/^[A-Za-z0-9:_-]{3,80}$/.test(g.id)) return { problem: "no usable id" };
  if (!isoOk(g.at)) return { problem: "no usable date" };
  if (!Array.isArray(g.players) || g.players.length < 2 || g.players.length > 8) return { problem: "needs 2 to 8 players" };
  const players = [];
  for (const p of g.players) {
    const steam = steamKey(p?.steam);
    if (!steam) return { problem: "a player has no Steam ID" };
    if (!RESULTS.has(p.result)) return { problem: "a player has no result" };
    const deckBracket = Number.isInteger(p.deckBracket) && p.deckBracket >= 1 && p.deckBracket <= 5 ? p.deckBracket : null;
    const stats = p.stats ? playerStats.cleanStats(p.stats) : null;
    players.push({ steam, name: cleanName(p.name) || steam, result: p.result, how: HOW.has(p.how) ? p.how : "normal", deckBracket, ...(stats ? { stats } : {}) });
  }
  if (!sortedUnique(players.map((p) => p.steam))) return { problem: "a player twice" };
  const wins = players.filter((p) => p.result === "win").length, draws = players.filter((p) => p.result === "draw").length;
  const okShape = (wins === 1 && draws === 0) || (wins === 0 && draws === players.length);
  if (!okShape) return { problem: "results don't add up (one winner and the rest lost, or all drew)" };
  const mode = players.length === 2 ? "1v1" : "ffa";
  const known = players.map((p) => p.deckBracket).filter((b) => b != null);
  const bracket = known.length ? Math.max(...known) : null;
  return { game: { v: 1, id: g.id, at: g.at, mode, bracket, players, ...(typeof g.format === "string" ? { format: g.format.replace(/[^A-Za-z0-9 _-]/g, "").slice(0, 40) } : {}),
    ...(/^[0-9a-f]{8}$/.test(g.imp) ? { imp: g.imp } : {}) } };
}

// opts: dir (the folder; null = kept in memory only), now, log, newId
function createLeaderboard(opts = {}) {
  const log = opts.log || (() => {});
  const now = opts.now || (() => Date.now());
  const dir = opts.dir || null;
  let games = null; // in order of reading / adding
  let ids = null;
  let hostId = null;
  let readFailed = false;
  let damaged = 0;
  let badLines = []; // the raw damaged lines (an undo keeps them)
  let needNewline = false; // the log ends in a torn line: the next game starts on a fresh one

  const file = () => path.join(dir, "games.jsonl");
  function load() {
    if (games) return;
    games = []; ids = new Set();
    if (!dir) { hostId = (opts.newId || (() => crypto.randomBytes(6).toString("hex")))(); return; }
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf8"));
      if (/^[0-9a-f]{12}$/.test(meta?.hostId)) hostId = meta.hostId;
    } catch (e) { if (e.code !== "ENOENT" && !(e instanceof SyntaxError)) { readFailed = true; log(`leaderboard: can't read meta (${e.code || e.name})`); } }
    if (!hostId) {
      hostId = (opts.newId || (() => crypto.randomBytes(6).toString("hex")))();
      if (!readFailed) { try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify({ hostId })); } catch (e) { log(`leaderboard: can't write meta (${e.code || e.name})`); } }
    }
    let text = "";
    try { text = fs.readFileSync(file(), "utf8"); } catch (e) { if (e.code !== "ENOENT") { readFailed = true; log(`leaderboard: can't read the log (${e.code || e.name})`); } }
    needNewline = text.length > 0 && !text.endsWith("\n");
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      let parsed;
      try { parsed = JSON.parse(line); } catch { damaged++; badLines.push(line); continue; }
      const c = checkGame(parsed);
      if (c.problem || ids.has(c.game.id)) { if (c.problem) { damaged++; badLines.push(line); } continue; }
      games.push(c.game); ids.add(c.game.id);
    }
    if (damaged) log(`leaderboard: ${damaged} damaged line(s) skipped`);
  }
  function append(g) {
    if (readFailed) return false;
    if (!dir) return true; // (kept in memory only: nothing to save)
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(file(), `${needNewline ? "\n" : ""}${JSON.stringify(g)}\n`);
      needNewline = false;
      return true;
    } catch (e) { log(`leaderboard: can't save a game (${e.code || e.name})`); return false; }
  }

  // One finished game: { gameId, players: [{ steam, name, result, how, deckBracket }], format?, at? }. Returns
  // { ok, game } or { ok: false, why }. The id is this host's id with the game's own, so two hosts never clash and the
  // same game is one id wherever it is copied to.
  function record(input) {
    load();
    const id = `${hostId}:${String(input?.gameId ?? "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 60) || crypto.randomBytes(5).toString("hex")}`;
    const c = checkGame({ ...input, id, at: input?.at || new Date(now()).toISOString() });
    if (c.problem) return { ok: false, why: c.problem };
    if (ids.has(c.game.id)) return { ok: false, why: "already logged" };
    if (games.length >= MAX_GAMES) return { ok: false, why: "the log is full" };
    if (readFailed) return { ok: false, why: "the log could not be read, so it is left alone" };
    games.push(c.game); ids.add(c.game.id);
    return { ok: true, game: c.game, saved: append(c.game) };
  }

  const latestNames = (list) => {
    const names = new Map();
    // (the host's own games name a player before any imported game's label can: imported games are laid down first)
    const rank = (g) => (g.imp ? 0 : 1);
    for (const g of [...list].sort((a, b) => rank(a) - rank(b) || (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))) for (const p of g.players) names.set(p.steam, p.name);
    return names;
  };
  const rowsOf = (list) => {
    const names = latestNames(list), by = new Map();
    for (const g of list) for (const p of g.players) {
      const r = by.get(p.steam) || { steam: p.steam, name: names.get(p.steam), games: 0, wins: 0, losses: 0, draws: 0 };
      r.games++;
      if (p.result === "win") r.wins++; else if (p.result === "loss") r.losses++; else r.draws++;
      by.set(p.steam, r);
    }
    return [...by.values()].map((r) => ({ ...r, winPct: Math.round((1000 * r.wins) / r.games) / 10 }))
      .sort((a, b) => b.wins - a.wins || b.winPct - a.winPct || a.losses - b.losses || a.name.localeCompare(b.name));
  };
  const inCategory = (g, cat) => (cat === "1v1" ? g.mode === "1v1" : cat === "ffa" ? g.mode === "ffa" : g.bracket === Number(cat.slice(1)));

  return {
    record,
    // the games of a pod (a key, "a,b,c" sorted), or all of them
    boards(podKey) {
      load();
      const list = podKey ? games.filter((g) => podKeyOf(g.players) === podKey) : games;
      return Object.fromEntries(CATEGORIES.map((cat) => [cat, rowsOf(list.filter((g) => inCategory(g, cat)))]));
    },
    // every pod in the log: { key, players: [{ steam, name }], games, lastAt }, the latest first
    pods() {
      load();
      const names = latestNames(games), by = new Map();
      for (const g of games) {
        const key = podKeyOf(g.players), p = by.get(key) || { key, players: key.split(",").map((steam) => ({ steam, name: names.get(steam) })), games: 0, lastAt: "" };
        p.games++;
        if (g.at > p.lastAt) p.lastAt = g.at;
        by.set(key, p);
      }
      return [...by.values()].sort((a, b) => (a.lastAt < b.lastAt ? 1 : -1));
    },
    warm() { load(); }, // (read the log now, not at the end of the first game)
    // the Steam ID of the winner of the latest game of a pod (a key) or of all of them, or null (no game, or it was a draw)
    lastWinner(podKey) {
      load();
      let last = null;
      for (const g of podKey ? games.filter((x) => podKeyOf(x.players) === podKey) : games) if (!last || g.at >= last.at) last = g;
      return last?.players.find((p) => p.result === "win")?.steam || null;
    },
    // one player's record and summed stats over the games of a pod (a key) or all of them: { name, record, stats } or null
    profile(steam, podKey) {
      load();
      const list = (podKey ? games.filter((g) => podKeyOf(g.players) === podKey) : games).filter((g) => g.players.some((p) => p.steam === steam));
      if (!list.length) return null;
      const rec = { wins: 0, losses: 0, draws: 0 };
      const mine = list.map((g) => g.players.find((p) => p.steam === steam));
      for (const p of mine) rec[p.result === "win" ? "wins" : p.result === "loss" ? "losses" : "draws"]++;
      return { steam, name: latestNames(list).get(steam), games: list.length, record: rec, stats: playerStats.addUp(mine.map((p) => p.stats).filter(Boolean)) };
    },
    count() { load(); return games.length; },
    damaged() { load(); return damaged; },
    hostId() { load(); return hostId; },
    // a file for another host: the games of one pod, with a check value so a half-copied file is refused
    exportPod(podKey) {
      load();
      if (!isPodKey(podKey)) return { ok: false, why: "no such pod" };
      const list = games.filter((g) => podKeyOf(g.players) === podKey);
      if (!list.length) return { ok: false, why: "that pod has no games" };
      if (list.length > MAX_FILE_GAMES) return { ok: false, why: `that pod has more than ${MAX_FILE_GAMES} games, which is more than one file can hold` };
      const body = JSON.stringify(list);
      return { ok: true, file: { format: FORMAT, v: 1, pod: podKey, host: hostId, at: new Date(now()).toISOString(), games: list, check: crypto.createHash("sha256").update(body).digest("hex") } };
    },
    // What a file would add: { pods: [{ key, players, games (new ones), already, mine }] } or { ok: false, why }.
    // "mine": this host already has games of that pod.
    inspect(file) {
      load();
      const r = readFile(file);
      if (r.problem) return { ok: false, why: r.problem };
      const mine = new Set(games.map((g) => podKeyOf(g.players)));
      const names = latestNames(r.games), by = new Map(), seen = new Set();
      for (const g of r.games) {
        const key = podKeyOf(g.players), p = by.get(key) || { key, players: key.split(",").map((steam) => ({ steam, name: names.get(steam) })), games: 0, already: 0, mine: mine.has(key) };
        if (ids.has(g.id) || seen.has(g.id)) p.already++; else { p.games++; seen.add(g.id); }
        by.set(key, p);
      }
      return { ok: true, bad: r.bad, pods: [...by.values()] };
    },
    // Add a file's new games. pods: the pod keys to take (default: the ones this host already has). Never twice.
    importFile(file, { pods } = {}) {
      load();
      const r = readFile(file);
      if (r.problem) return { ok: false, why: r.problem };
      if (readFailed) return { ok: false, why: "the log could not be read, so it is left alone" };
      const mine = new Set(games.map((g) => podKeyOf(g.players)));
      const take = new Set(Array.isArray(pods) ? pods.map(String) : [...mine]);
      let added = 0, already = 0, skipped = 0, unsaved = 0;
      const batch = crypto.randomBytes(4).toString("hex"); // (every game this import adds carries it: undoImport)
      for (const g of r.games) {
        if (!take.has(podKeyOf(g.players))) { skipped++; continue; }
        if (ids.has(g.id)) { already++; continue; }
        if (games.length >= MAX_GAMES) break;
        const kept = { ...g, imp: batch };
        games.push(kept); ids.add(kept.id); if (!append(kept)) unsaved++; added++;
      }
      return { ok: true, added, already, skipped, unsaved, bad: r.bad, batch: added ? batch : null };
    },
    // takes one import back; the log is rewritten whole (damaged lines kept) and the old one kept as games.jsonl.<batch>.bak
    undoImport(batch) {
      load();
      if (!/^[0-9a-f]{8}$/.test(String(batch))) return { ok: false, why: "no such import" };
      if (readFailed) return { ok: false, why: "the log could not be read, so it is left alone" };
      const keep = games.filter((g) => g.imp !== batch), removed = games.length - keep.length;
      if (!removed) return { ok: false, why: "no such import" };
      if (dir) {
        try {
          const lines = [...badLines, ...keep.map((g) => JSON.stringify(g))];
          fs.copyFileSync(file(), `${file()}.${batch}.bak`);
          fs.writeFileSync(`${file()}.tmp`, lines.join("\n") + (lines.length ? "\n" : ""));
          fs.renameSync(`${file()}.tmp`, file());
        } catch (e) { log(`leaderboard: can't undo an import (${e.code || e.name})`); return { ok: false, why: "the log could not be rewritten" }; }
      }
      games = keep; ids = new Set(keep.map((g) => g.id)); needNewline = false;
      return { ok: true, removed };
    },
  };
}

// a file's games, each checked again: { games, bad } or { problem }
function readFile(f) {
  if (!f || typeof f !== "object" || f.format !== FORMAT || f.v !== 1 || !Array.isArray(f.games)) return { problem: "that isn't a leaderboard file" };
  if (f.games.length > MAX_FILE_GAMES) return { problem: "that file has too many games" };
  let sum;
  try { sum = crypto.createHash("sha256").update(JSON.stringify(f.games)).digest("hex"); } catch { return { problem: "that file is nested too deeply to read" }; }
  if (sum !== f.check) return { problem: "the file is damaged or was changed (its check value is wrong)" };
  const games = [];
  let bad = 0;
  for (const g of f.games) { const c = checkGame(g); if (c.problem) bad++; else games.push(c.game); }
  return { games, bad };
}

// chat words for one board (mtg board ...)
function boardWords(rows, cat, limit = 8) {
  if (!rows.length) return `No ${CATEGORY_WORDS[cat]} games yet.`;
  return `${CATEGORY_WORDS[cat]}: ${rows.slice(0, limit).map((r, i) => `${i + 1}. ${r.name} ${r.wins}-${r.losses}${r.draws ? `-${r.draws}` : ""} (${r.winPct}%)`).join("; ")}`;
}

module.exports = { createLeaderboard, checkGame, podKeyOf, isPodKey, boardWords, steamKey, CATEGORIES, CATEGORY_WORDS, FORMAT };
