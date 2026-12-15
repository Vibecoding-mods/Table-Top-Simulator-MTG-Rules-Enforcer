// The host PC's Commander bracket beside the site's (docs/bracket-engine-spec.md §5): what "mtg ready" stores on a
// readied deck and sends to the table, and the bracket data's refresh in a worker thread.
//   const BL = require("./bracket-local.js")
//   BL.deckBracket({ cards, commanders }, site, color)
//     -> null (no index, or the engine failed) | { bracket (2-5), label ("3 (Clash)"), orLower, floor, top, short ("PC 3"),
//          flag, tip, readyLine, alarm }
//        site: { bracket: 1-5, source: "DeckCheck" | "Moxfield" | "Archidekt" } from the deck's tag, or null
//   BL.start({ log, busy })  the bridge's start: refresh now, then an hourly look (a refresh runs at most once a day,
//                            bracket-data.js), never while busy() (a game runs); a refresh a game starts under is stopped
// No index means no PC bracket, silently. Everything sent to the table (label, hover, ready line, alarm) is ASCII (real TTS reads a Lua string a byte to
// a letter). The engine is pure and stays so: this file only calls it.
const fs = require("fs");
const path = require("path");
const BE = require("./bracket-engine.js");
const BD = require("./bracket-data.js");

const SITES = new Set(["DeckCheck", "Moxfield", "Archidekt"]);
const TIP_REASONS = 8; // reason lines in the hover text; the rest: "mtg bracket" (the same text) says how many more
const CARDS_SHOWN = 6; // card names per reason line
const TICK_MS = 3600 * 1000; // the refresh look: hourly (bracket-data.js refreshes at most once a day)
const WATCH_MS = 1000; // while a refresh runs: how often a game start is looked for
const WORKER_MS = 15 * 60 * 1000; // a refresh that takes longer is stopped (18-19 s measured)

const defaults = () => ({ enabled: false, dir: null, index: undefined, log: () => {}, busy: () => false, runWorker: runInWorkerThread, everyMs: TICK_MS });
let cfg = defaults();
let running = null; // the refresh under way (a promise), or null
let ticker = null;
const said = new Map(); // colour -> the disagreement last said in chat for it (said once, not at every READY)

// tests: { index } (a hand-made index; null: none), { enabled, dir, busy, log, runWorker, everyMs }; reset: back to defaults
function configure(o) { cfg = { ...cfg, ...o }; return cfg; }
function reset() { stop(); cfg = defaults(); said.clear(); running = null; }

// the index, or null: a test's, else the host's file (loadIndex caches it by file time) once start() has run
function currentIndex() {
  if (cfg.index !== undefined) return cfg.index;
  return cfg.enabled ? BD.loadIndex(cfg.dir || BD.defaultDir()) : null;
}

// ASCII only: accents dropped, a few letters spelled out, anything else left a "?"
function ascii(s) {
  return String(s == null ? "" : s).normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/Æ/g, "AE").replace(/æ/g, "ae").replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, "-")
    .replace(/×/g, "x").replace(/→/g, "->").replace(/…/g, "...").replace(/[^\n\x20-\x7e]/g, "?");
}

// the table's site tag, as sent with the deck: { bracket, source } when it holds together, else null
function siteOf(raw) {
  if (!raw || typeof raw !== "object") return null;
  const b = Number(raw.bracket);
  if (!Number.isInteger(b) || b < 1 || b > 5 || !SITES.has(raw.source)) return null;
  return { bracket: b, source: raw.source };
}

// "below": the site's number is under the cards' floor (a claim the cards contradict); "apart": 2 or more from the PC's
// number either way; null: agreed (one above the PC's is normal: power and intent the card rules don't see).
// Old numbers (spec §4b G2): a site's tag may be from before WotC's 2026-12-14 update, when its 4 covered today's 4 and
// 5. Until a site is seen using the new numbers, a site's 4 agrees with our 4 or 5.
const SITE_OLD_FOUR = true;
function disagreement(pc, site) {
  if (!site || pc.bracket == null) return null;
  if (SITE_OLD_FOUR && site.bracket === 4 && pc.bracket === 5) return null;
  if (site.bracket < pc.floor) return "below";
  if (Math.abs(site.bracket - pc.bracket) >= 2) return "apart";
  return null;
}

// one reason as a line: its words, then its cards (the Game Changers with their category; a chain's or a repeating
// permanent's words name them already); a warning starts "! "
function reasonLine(r) {
  const cards = r.kind === "extraTurnChain" || r.kind === "extraTurnRepeat" ? [] : r.shown || r.cards || [];
  const shown = cards.slice(0, CARDS_SHOWN).join(", ") + (cards.length > CARDS_SHOWN ? `, and ${cards.length - CARDS_SHOWN} more` : "");
  return `${r.warning ? "! " : ""}${r.detail}${shown ? `: ${shown}` : ""}`;
}

function deckBracket(deck, rawSite, color) {
  const index = currentIndex();
  if (!index) return null;
  let r;
  try { r = BE.estimate({ cards: deck.cards || [], commanders: deck.commanders || [] }, index); } catch (e) { cfg.log(`bracket: ${e.message}`); return null; }
  if (!r || r.error) return null;
  const site = siteOf(rawSite);
  // the banned or not-legal cards, then the reasons that raise it, highest first (the first sets the floor), then the
  // info ones. why: what sets it (for a deck that isn't Commander-legal, the first blocking reason)
  const blocking = r.reasons.filter((x) => !x.info && x.bracket == null);
  const raising = r.reasons.filter((x) => !x.info && x.bracket != null).sort((a, b) => b.bracket - a.bracket);
  const lines = [...blocking, ...raising, ...r.reasons.filter((x) => x.info)].map(reasonLine);
  const first = r.bracket == null ? blocking[0] : raising[0];
  const why = first ? reasonLine(first) : null;
  const words = r.bracket == null ? "not legal" : r.orLower ? "2 or lower" : String(r.bracket);
  const flag = disagreement(r, site);
  const siteWords = site ? `${site.source} says ${site.bracket}` : null;
  const flagWords = flag === "below" ? `${siteWords}, below what the cards allow`
    : flag === "apart" ? `${siteWords}, ${site.bracket > r.bracket ? "2 or more above" : "2 or more below"} the cards' bracket` : null;
  const tipLines = lines.slice(0, TIP_REASONS).map((l) => `- ${l}`);
  if (lines.length > TIP_REASONS) tipLines.push(`- and ${lines.length - TIP_REASONS} more (mtg bracket)`);
  const tip = [
    `PC bracket ${r.label}: worked out on the host's PC from the card list (the card rules only; 1 vs 2 is about intent).`,
    ...(flagWords ? [`! ${flagWords}.`] : []),
    ...tipLines,
    ...(r.reasons.length ? [] : ["- nothing in the list raises it"]),
    `Card data of ${r.dataDate || "unknown date"}: Scryfall and Commander Spellbook.`,
  ].join("\n");
  const readyLine = r.bracket == null
    ? `PC bracket: not Commander-legal: ${why}; without ${blocking.length > 1 || (blocking[0] && (blocking[0].cards || []).length > 1) ? "those cards" : "it"}: bracket ${r.bracketIfLegal}. (mtg bracket: every reason)`
    : `PC bracket ${words}${why ? `: ${why}` : " (nothing in the list raises it)"}. (mtg bracket: every reason)`;
  // said once in chat for everyone: the same disagreement for the same colour isn't said again at the next READY
  let alarm = null;
  if (flag) {
    const key = `${site.source}|${site.bracket}|${r.label}|${why}`;
    if (said.get(color) !== key) {
      said.set(color, key);
      alarm = flag === "below"
        ? `${siteWords}, but the cards make it at least ${words} on the host's PC: ${why}.`
        : `${siteWords}, the cards make it ${words} on the host's PC${site.bracket > r.bracket ? " (the site may see power or intent the card rules don't)" : `: ${why}`}.`;
    }
  } else said.delete(color);
  return {
    bracket: r.bracket, label: r.label, orLower: r.orLower, floor: r.floor, top: raising.slice(0, 3).map(reasonLine).map(ascii),
    short: `PC ${words}${flag ? " !" : ""}`, flag: !!flag, tip: ascii(tip), readyLine: ascii(readyLine), alarm: alarm && ascii(alarm), site,
  };
}

// ───── the refresh ─────
// the lock and half-written index of a refresh this process stopped (a worker thread shares the process id); another
// process's refresh (tools/bracket-check.js --refresh) keeps both
function dropOwnLock(dir) {
  const lock = path.join(dir, BD.LOCK_FILE);
  let mine = false;
  try { mine = JSON.parse(fs.readFileSync(lock, "utf8")).pid === process.pid; } catch (_) { return; }
  if (!mine) return;
  for (const f of [BD.INDEX_FILE + ".tmp", BD.LOCK_FILE]) { try { fs.rmSync(path.join(dir, f), { force: true }); } catch (_) { /* gone */ } }
}

// runs bridge/bracket-worker.js in a worker thread; a game starting meanwhile (busy) stops it, and its lock and
// half-written file are removed (the next look tries again). -> the worker's answer, or throws
function runInWorkerThread(job, { busy = () => false, watchMs = WATCH_MS, limitMs = WORKER_MS } = {}) {
  const { Worker } = require("worker_threads");
  return new Promise((resolve, reject) => {
    const w = new Worker(path.join(__dirname, "bracket-worker.js"), { workerData: job });
    // (settled once; once a stop has begun, an answer arriving meanwhile is not taken)
    let settled = false, stopping = false;
    const end = (f, v) => { if (settled) return; settled = true; clearInterval(watch); clearTimeout(timer); f(v); };
    const cut = (why) => {
      if (stopping || settled) return;
      stopping = true;
      clearInterval(watch);
      clearTimeout(timer);
      w.terminate().catch(() => {}).then(() => { dropOwnLock(job.dir); end(reject, new Error(why)); });
    };
    const watch = setInterval(() => { if (busy()) cut("stopped: a game started"); }, watchMs);
    const timer = setTimeout(() => cut("stopped: it took too long"), limitMs);
    if (watch.unref) watch.unref();
    if (timer.unref) timer.unref();
    w.once("message", (m) => { if (!stopping) end(resolve, m); });
    w.once("error", (e) => { if (!stopping) end(reject, e); });
    w.once("exit", (code) => { if (!stopping) end(reject, new Error(`worker exited ${code} without an answer`)); });
  });
}

// the index read and its lookup tables built now (about half a second), so the first READY after doesn't wait for it
function warm() {
  try { const i = currentIndex(); if (i) BE.prepare(i); } catch (e) { cfg.log(`bracket data: ${e.message}`); }
}

// one look: a refresh unless one runs or a game does. -> the refresh's promise, or null
function tick() {
  if (!cfg.enabled || running || cfg.busy()) return null;
  const dir = cfg.dir || BD.defaultDir();
  running = Promise.resolve()
    .then(() => cfg.runWorker({ dir }, { busy: cfg.busy }))
    .then((m) => {
      if (m && m.ok && !m.skipped) cfg.log(`bracket data: refreshed, ${m.combos} combos, data of ${m.dataDate} (${m.ms} ms)`);
      else if (m && !m.ok) cfg.log(`bracket data: ${m.error || m.skipped || "refresh failed"}; the last good data is kept`);
    })
    .catch((e) => cfg.log(`bracket data: ${e.message}`))
    .then(() => { running = null; if (!cfg.busy()) warm(); });
  return running;
}

function start(o = {}) {
  configure({ ...o, enabled: true });
  stop();
  ticker = setInterval(tick, cfg.everyMs);
  if (ticker.unref) ticker.unref();
  return tick();
}
function stop() { if (ticker) clearInterval(ticker); ticker = null; }

module.exports = { SITE_OLD_FOUR, configure, reset, start, stop, tick, deckBracket, siteOf, disagreement, reasonLine, ascii, currentIndex, runInWorkerThread, warm,
  SITES, TIP_REASONS, CARDS_SHOWN, _running: () => running };
