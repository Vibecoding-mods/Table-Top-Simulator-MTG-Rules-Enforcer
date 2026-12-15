// The host PC's bracket beside the site's (docs/bracket-engine-spec.md §5): bridge/bracket-local.js on a hand-made
// index (card names real, every flag and combo written by hand), the refresh in its worker thread
// (bridge/bracket-worker.js, run on a temp folder whose data is fresh, so nothing is downloaded), and the bridge's
// "mtg ready" wiring through tests/bridge-harness.js: the deckReport's brackets, the ready line, the once-said alarm.
//   node tests/test_bracket_local.js
// Mutation copies: BRACKET_LOCAL_PATH, BRACKET_WORKER_PATH, BRIDGE_PATH (tools/mutate-bracket-local.js).
const fs = require("fs");
const os = require("os");
const path = require("path");
const BL = require(path.resolve(process.env.BRACKET_LOCAL_PATH || path.join(__dirname, "..", "bridge", "bracket-local.js")));
const BE = require("../bridge/bracket-engine.js");
const BD = require("../bridge/bracket-data.js");
const WORKER = path.resolve(process.env.BRACKET_WORKER_PATH || path.join(__dirname, "..", "bridge", "bracket-worker.js"));

let failed = 0, passed = 0;
function report(name, why) {
  if (why === true) { passed++; console.log(`ok   ${name}`); }
  else { failed++; console.log(`FAIL ${name}: ${String(why).slice(0, 700)}`); }
}
async function check(name, fn) {
  let why;
  try { why = await fn(); } catch (e) { why = `threw: ${String(e && e.stack || e).split("\n").slice(0, 2).join(" ")}`; }
  report(name, why);
}
const eq = (got, want) => JSON.stringify(got) === JSON.stringify(want) ? true : `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`;
const isAscii = (s) => /^[\n\x20-\x7e]*$/.test(s);

// ───────── the hand-made index ─────────
const { F, C, P } = BE;
const cards = {
  "Sol Ring": 0, "Island": 0, "Mountain": 0, "Arcane Signet": 0, "Lightning Bolt": 0,
  "Rhystic Study": F.GC, "Cyclonic Rift": F.GC, "Smothering Tithe": F.GC, "The One Ring": F.GC, "Demonic Tutor": F.GC | F.TUTOR,
  "Mystical Tutor": F.GC | F.TUTOR, "Jeska's Will": F.GC, "Armageddon": F.MLD, "Time Warp": F.ET | F.SPELL, "Arcane Bombardment": 0,
  "Mana Crypt": F.BANNED, "Kenrith, the Returned King": F.COMMANDER, "Bonecrusher Giant": F.COMMANDER,
  "Dramatic Reversal": 0, "Isochron Scepter": 0, "Exquisite Blood": 0, "Sanguine Bond": 0, "Knowledge Pool": 0, "Mindslaver": 0, "Jötun Grunt": F.GC,
};
const comboCards = Object.keys(cards);
const ci = (n) => comboCards.indexOf(n);
const features = ["Infinite colored mana", "Infinite damage"];
const R = C.RELEVANT | C.BORDERLINE;
const combos = [
  ["early", "R", 4, R, [[ci("Dramatic Reversal"), 1, 0], [ci("Isochron Scepter"), 1, 0]], [0]],
  ["late", "C", 7, R, [[ci("Exquisite Blood"), 1, 0], [ci("Sanguine Bond"), 1, 0]], [1]],
  ["lock", "S", 9, C.BORDERLINE | C.LOCK, [[ci("Knowledge Pool"), 1, 0], [ci("Mindslaver"), 1, 0]], []],
];
const INDEX = { format: BD.INDEX_FORMAT, version: BD.INDEX_VERSION, dataDate: "2026-12-08", cards, faces: {}, comboCards, features, combos, counts: { combos: combos.length } };
const FILLER = ["Sol Ring", "Arcane Signet", { name: "Island", count: 40 }];
const deck = (extra) => ({ cards: [...FILLER, ...extra], commanders: ["Kenrith, the Returned King"] });
const site = (bracket, source = "Moxfield") => ({ bracket, source });
const GC7 = ["Rhystic Study", "Cyclonic Rift", "Smothering Tithe", "The One Ring", "Demonic Tutor", "Mystical Tutor", "Jeska's Will"];

(async () => {
  // ───────── no index: no PC bracket, silently ─────────
  await check("no index: a bridge never started reads none (not the host's file)", () => { BL.reset(); return eq(BL.deckBracket(deck([]), null, "White"), null); });
  await check("no index: started, but no file in the folder: none", () => {
    BL.reset();
    BL.configure({ enabled: true, dir: fs.mkdtempSync(path.join(os.tmpdir(), "bl-none-")) });
    return eq(BL.deckBracket(deck([]), null, "White"), null);
  });
  await check("no index: a test's null index: none", () => { BL.reset(); BL.configure({ index: null }); return eq(BL.deckBracket(deck([]), null, "White"), null); });

  BL.reset();
  BL.configure({ index: INDEX });
  const b = (extra, s = null, color = "White") => BL.deckBracket(deck(extra), s, color);

  // ───────── the label's PC part and the ready line ─────────
  await check("label: nothing raises it: 'PC 2 or lower'", () => { const r = b([]); return eq([r.short, r.flag, r.bracket, r.orLower, r.floor], ["PC 2 or lower", false, 2, true, 1]); });
  await check("ready line: nothing raises it, said so", () => eq(b([]).readyLine, "PC bracket 2 or lower (nothing in the list raises it). (mtg bracket: every reason)"));
  await check("hover: nothing raises it, said so", () => /\n- nothing in the list raises it\n/.test(b([]).tip) || b([]).tip);
  await check("label: 2 Game Changers: 'PC 3'", () => eq(b(["Rhystic Study", "Cyclonic Rift"]).short, "PC 3"));
  await check("ready line: the reason that sets it, with its cards", () => eq(b(["Rhystic Study", "Cyclonic Rift"]).readyLine,
    "PC bracket 3: 2 Game Changers (bracket 3 allows up to 3): Rhystic Study, Cyclonic Rift. (mtg bracket: every reason)"));
  await check("label: 4 Game Changers: 'PC 4', labelled with WotC's name", () => { const r = b(["Rhystic Study", "Cyclonic Rift", "Smothering Tithe", "The One Ring"]); return eq([r.short, r.label], ["PC 4", "4 (High Power)"]); });
  await check("hover: the label with its name; only 1 vs 2 is intent", () => { const t = b(["Rhystic Study", "Cyclonic Rift", "Smothering Tithe", "The One Ring"]).tip; return /^PC bracket 4 \(High Power\): worked out on the host's PC from the card list \(the card rules only; 1 vs 2 is about intent\)\./.test(t) || t; });
  await check("label: 7 Game Changers: 'PC 5', 5 (Unlimited), the ready line says 5", () => { const r = b(GC7); return eq([r.short, r.label, r.bracket, r.readyLine], ["PC 5", "5 (Unlimited)", 5, "PC bracket 5: 7 Game Changers (bracket 4 allows up to 6): Rhystic Study, Cyclonic Rift, Smothering Tithe, The One Ring, Demonic Tutor, Mystical Tutor, and 1 more. (mtg bracket: every reason)"]); });
  await check("label: mass land denial: 'PC 5'", () => eq(b(["Armageddon"]).short, "PC 5"));
  await check("label: a banned card: 'PC not legal', never flagged", () => { const r = b(["Mana Crypt"], site(1)); return eq([r.short, r.flag, r.alarm], ["PC not legal", false, null]); });
  await check("ready line: not legal names the card and what the rest gives", () => eq(b(["Mana Crypt", "Rhystic Study"]).readyLine,
    "PC bracket: not Commander-legal: 1 card banned in Commander: Mana Crypt; without it: bracket 3. (mtg bracket: every reason)"));
  await check("hover: the data date and the sources", () => /Card data of 2026-12-08: Scryfall and Commander Spellbook\.$/.test(b([]).tip) || b([]).tip);
  await check("top: the floor's reason first (the early combo's 4 before the Game Changer's 3)", () => {
    const r = b(["Rhystic Study", "Dramatic Reversal", "Isochron Scepter"]);
    return eq([r.short, r.top[0].startsWith("two-card combo: Infinite colored mana"), r.top[1].startsWith("1 Game Changer")], ["PC 4", true, true]);
  });
  await check("top: at most three", () => b(["Rhystic Study", "Armageddon", "Time Warp", "Dramatic Reversal", "Isochron Scepter", "Exquisite Blood", "Sanguine Bond"]).top.length === 3 || "more than 3");

  // ───────── warnings, caps, ASCII ─────────
  await check("chain: an extra-turn spell with a repeat engine: 'PC 4', the line names both once (no warning mark)", () => {
    const r = b(["Time Warp", "Arcane Bombardment"]);
    return eq([r.short, r.readyLine], ["PC 4", "PC bracket 4: extra turns recurred: Time Warp with Arcane Bombardment (brackets 1-3 allow one extra turn, not recurred). (mtg bracket: every reason)"]);
  });
  await check("reason line: the Game Changer line names each card's category when the index has them", () => {
    BL.reset(); BL.configure({ index: { ...INDEX, gcCategories: { "Rhystic Study": "R", "Demonic Tutor": "T" } } });
    const line = b(["Rhystic Study", "Demonic Tutor"]).readyLine;
    BL.reset(); BL.configure({ index: INDEX });
    return eq(line, "PC bracket 3: 2 Game Changers (bracket 3 allows up to 3): Rhystic Study (Resource Advantage), Demonic Tutor (Tutor). (mtg bracket: every reason)");
  });
  await check("reason line: a chain's words already name its cards (not listed twice)", () => {
    const line = BL.reasonLine({ kind: "extraTurnChain", warning: true, cards: ["Time Warp", "Arcane Bombardment"], detail: "warning: Time Warp can chain with Arcane Bombardment" });
    return eq(line, "! warning: Time Warp can chain with Arcane Bombardment");
  });
  await check("reason line: six cards, then how many more", () => eq(BL.reasonLine({ kind: "gameChanger", cards: ["a", "b", "c", "d", "e", "f", "g", "h"], detail: "8 Game Changers" }), "8 Game Changers: a, b, c, d, e, f, and 2 more"));
  await check("hover: at most 8 reason lines, then how many more", () => {
    const r = b(["Mana Crypt", "Rhystic Study", "Armageddon", "Time Warp", "Arcane Bombardment", "Demonic Tutor", "Dramatic Reversal", "Isochron Scepter", "Exquisite Blood", "Sanguine Bond", "Knowledge Pool", "Mindslaver", "Not A Card"]);
    const lines = r.tip.split("\n").filter((l) => l.startsWith("- "));
    return eq([lines.length, /^- and \d+ more \(mtg bracket\)$/.test(lines[lines.length - 1])], [BL.TIP_REASONS + 1, true]);
  });
  await check("ASCII: a name with letters TTS can't show comes out spelled", () => {
    const r = b(["Æther Spëllbomb’s Test"]);
    return eq([r.tip.includes("AEther Spellbomb's Test"), isAscii(r.tip), isAscii(r.short), r.top.every(isAscii)], [true, true, true, true]);
  });
  await check("ASCII: anything else left a '?'", () => eq(BL.ascii("a一b→c×d—e"), "a?b->cxd-e"));
  await check("ASCII: the ready line and the alarm too (they reach the table's chat)", () => {
    BL.reset(); BL.configure({ index: INDEX });
    const r = b(["Jötun Grunt", "Rhystic Study"], site(1));
    return eq([r.readyLine.includes("Jotun Grunt"), isAscii(r.readyLine), !!r.alarm && isAscii(r.alarm)], [true, true, true]);
  });
  await check("data folder: %APPDATA%/MTG-TTS/bracket-data (or MTG_BRACKET_DATA), never inside the repo", () => {
    const keep = process.env.MTG_BRACKET_DATA;
    delete process.env.MTG_BRACKET_DATA;
    try {
      const d = BD.defaultDir(), repo = path.resolve(__dirname, "..");
      return eq([/[\\/]MTG-TTS[\\/]bracket-data$/.test(d), !path.resolve(d).toLowerCase().startsWith(repo.toLowerCase() + path.sep)], [true, true]);
    } finally { if (keep !== undefined) process.env.MTG_BRACKET_DATA = keep; }
  });

  // ───────── the site's bracket against the PC's ─────────
  // [deck, site, flagged]: below the floor, or 2+ apart; one above is normal
  const GC2 = ["Rhystic Study", "Cyclonic Rift"], GC4 = ["Rhystic Study", "Cyclonic Rift", "Smothering Tithe", "The One Ring"];
  const matrix = [
    ["PC 3, site 3", GC2, 3, false], ["PC 3, site 4 (one above: normal)", GC2, 4, false], ["PC 3, site 5 (2 above)", GC2, 5, true],
    ["PC 3, site 2 (below)", GC2, 2, true], ["PC 3, site 1 (below)", GC2, 1, true],
    ["PC 2 or lower, site 1", [], 1, false], ["PC 2 or lower, site 2", [], 2, false], ["PC 2 or lower, site 3 (one above)", [], 3, false],
    ["PC 2 or lower, site 4 (2 above)", [], 4, true],
    ["PC 2 or lower (one extra-turn card: bracket 1 allows it), site 1", ["Time Warp"], 1, false], ["PC 2 or lower (one extra-turn card), site 2", ["Time Warp"], 2, false],
    ["PC 4 (an extra turn with a repeat engine), site 2 (below)", ["Time Warp", "Arcane Bombardment"], 2, true],
    ["PC 4, site 5", GC4, 5, false], ["PC 4, site 4", GC4, 4, false], ["PC 4, site 3 (below)", GC4, 3, true], ["PC 4, site 2", GC4, 2, true],
    // old site numbers (spec §4b G2): a site's 4 is today's 4 or 5
    ["PC 5, site 4 (an old 4 covers 5)", GC7, 4, false], ["PC 5, site 5", GC7, 5, false], ["PC 5, site 3 (below, 2 apart)", GC7, 3, true],
    ["PC 5 (mass land denial), site 4", ["Armageddon"], 4, false], ["PC 5 (mass land denial), site 3", ["Armageddon"], 3, true],
  ];
  for (const [name, extra, s, flagged] of matrix) {
    await check(`flag: ${name}: ${flagged ? "'!'" : "none"}`, () => { BL.reset(); BL.configure({ index: INDEX }); const r = b(extra, site(s)); return eq([r.flag, r.short.endsWith(" !"), !!r.alarm], [flagged, flagged, flagged]); });
  }
  await check("flag: old site numbers: the rule is on, and a site 4 with PC 5 says nothing in chat", () => { BL.reset(); BL.configure({ index: INDEX }); const r = b(GC7, site(4, "DeckCheck")); return eq([BL.SITE_OLD_FOUR, BL.disagreement({ bracket: 5, floor: 5 }, site(4)), BL.disagreement({ bracket: 5, floor: 5 }, site(3)), r.alarm, r.short], [true, null, "below", null, "PC 5"]); });
  await check("flag: no site bracket: never flagged", () => { BL.reset(); BL.configure({ index: INDEX }); const r = b(GC4, null); return eq([r.flag, r.short, r.alarm], [false, "PC 4", null]); });
  await check("site: only a whole 1-5 from DeckCheck, Moxfield or Archidekt counts", () => eq(
    [BL.siteOf(site(3)), BL.siteOf(site(3, "DeckCheck")), BL.siteOf(site(0)), BL.siteOf(site(6)), BL.siteOf(site(2.5)), BL.siteOf(site(3, "Elsewhere")), BL.siteOf(null), BL.siteOf("3")],
    [{ bracket: 3, source: "Moxfield" }, { bracket: 3, source: "DeckCheck" }, null, null, null, null, null, null]));
  await check("site: a broken one reads as none (no flag)", () => { BL.reset(); BL.configure({ index: INDEX }); return eq(b(GC4, { bracket: 9, source: "Moxfield" }).flag, false); });

  // ───────── said once ─────────
  await check("alarm: below: the site's number, the PC's floor and why", () => {
    BL.reset(); BL.configure({ index: INDEX });
    return eq(b(GC2, site(2)).alarm, "Moxfield says 2, but the cards make it at least 3 on the host's PC: 2 Game Changers (bracket 3 allows up to 3): Rhystic Study, Cyclonic Rift.");
  });
  await check("alarm: far above: the site may see what the rules don't", () => {
    BL.reset(); BL.configure({ index: INDEX });
    return eq(b([], site(4, "Archidekt")).alarm, "Archidekt says 4, the cards make it 2 or lower on the host's PC (the site may see power or intent the card rules don't).");
  });
  await check("alarm: said once for the same colour and disagreement; the label keeps its '!'", () => {
    BL.reset(); BL.configure({ index: INDEX });
    const one = b(GC2, site(2), "Red"), two = b(GC2, site(2), "Red"), other = b(GC2, site(2), "Blue");
    return eq([!!one.alarm, two.alarm, two.short, !!other.alarm], [true, null, "PC 3 !", true]);
  });
  await check("alarm: a changed disagreement is said again; so is one that comes back after an agreement", () => {
    BL.reset(); BL.configure({ index: INDEX });
    const a = b(GC2, site(2), "Red"), changed = b(GC2, site(1), "Red"), agreed = b(GC2, site(3), "Red"), back = b(GC2, site(1), "Red");
    return eq([!!a.alarm, !!changed.alarm, agreed.alarm, !!back.alarm], [true, true, null, true]);
  });

  // ───────── the refresh: when it runs ─────────
  const stubRun = () => {
    const calls = [];
    let release;
    const run = (job, o) => { calls.push({ job, busy: typeof o.busy }); return new Promise((r) => { release = r; }); };
    return { calls, run, release: (m) => release(m) };
  };
  await check("refresh: not started: no look", () => { BL.reset(); const s = stubRun(); BL.configure({ runWorker: s.run }); return eq([BL.tick(), s.calls.length], [null, 0]); });
  await check("refresh: never while a game runs", () => {
    BL.reset(); const s = stubRun(); BL.configure({ enabled: true, dir: "D", busy: () => true, runWorker: s.run });
    return eq([BL.tick(), s.calls.length], [null, 0]);
  });
  await check("refresh: one at a time; the folder and the game check go to the worker; the result logged", async () => {
    BL.reset(); const s = stubRun(); const logs = [];
    BL.configure({ enabled: true, dir: "D", busy: () => false, runWorker: s.run, log: (m) => logs.push(m), index: null });
    const p = BL.tick();
    await new Promise((r) => setImmediate(r));
    const second = BL.tick();
    s.release({ ok: true, skipped: null, combos: 124222, dataDate: "2026-12-09", ms: 18000 });
    await p;
    const third = BL.tick();
    await new Promise((r) => setImmediate(r));
    return eq([second, s.calls.length, s.calls[0], logs, third !== null], [null, 2, { job: { dir: "D" }, busy: "function" }, ["bracket data: refreshed, 124222 combos, data of 2026-12-09 (18000 ms)"], true]);
  });
  await check("refresh: a failure is logged and the last good data kept; a fresh one says nothing", async () => {
    BL.reset(); const logs = [];
    const answers = [{ ok: false, error: "HTTP 503" }, { ok: true, skipped: "fresh" }];
    BL.configure({ enabled: true, dir: "D", runWorker: async () => answers.shift(), log: (m) => logs.push(m), index: null });
    await BL.tick(); await BL.tick();
    BL.configure({ runWorker: async () => { throw new Error("worker exited 1 without an answer"); } });
    await BL.tick();
    return eq(logs, ["bracket data: HTTP 503; the last good data is kept", "bracket data: worker exited 1 without an answer"]);
  });
  await check("refresh: start() looks now and then every hour", async () => {
    BL.reset(); let n = 0;
    const p = BL.start({ dir: "D", runWorker: async () => { n++; return { ok: true, skipped: "fresh" }; }, index: null });
    await p; const first = n; BL.stop();
    // (the hourly part: the default period is an hour, and a short one makes the ticker fire again and again)
    BL.reset(); const dflt = BL.configure({}).everyMs; let m = 0;
    BL.start({ dir: "D", everyMs: 20, runWorker: async () => { m++; return { ok: true, skipped: "fresh" }; }, index: null });
    await new Promise((r) => setTimeout(r, 120)); BL.stop();
    const after = m; await new Promise((r) => setTimeout(r, 80));
    return eq([first, p !== null, dflt, after >= 3, m === after], [1, true, 3600000, true, true]);
  });
  await check("refresh: after it, the index is read and prepared (the first READY doesn't wait)", async () => {
    BL.reset(); let read = 0;
    const idx = { ...INDEX };
    BL.configure({ enabled: true, dir: "D", runWorker: async () => ({ ok: true, skipped: "fresh" }) });
    // (a getter on the test's index counts the reads: warm() reads it, prepare() walks its cards)
    const probe = new Proxy(idx, { get: (t, k) => { if (k === "cards") read++; return t[k]; } });
    BL.configure({ index: probe });
    await BL.tick();
    return read > 0 || "warm() never read the index";
  });

  // ───────── the refresh: the worker thread ─────────
  const freshDir = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bl-fresh-"));
    fs.writeFileSync(path.join(dir, BD.INDEX_FILE), JSON.stringify(INDEX));
    fs.writeFileSync(path.join(dir, "refresh-state.json"), JSON.stringify({ lastSuccess: Date.now(), rules: BD.INDEX_RULES }));
    return dir;
  };
  await check("worker: in-process, data under a day old: skipped, nothing downloaded", async () => eq(await require(WORKER).job({ dir: freshDir() }), { ok: true, skipped: "fresh", error: null, ms: null, combos: null, dataDate: null }));
  await check("worker: in a worker thread, the same answer", async () => {
    BL.reset();
    const m = await BL.runInWorkerThread({ dir: freshDir() });
    return eq([m.ok, m.skipped], [true, "fresh"]);
  });
  await check("worker: a game starting stops it; its own lock and half-written index go", async () => {
    const dir = freshDir();
    fs.writeFileSync(path.join(dir, BD.LOCK_FILE), JSON.stringify({ pid: process.pid, at: Date.now() }));
    fs.writeFileSync(path.join(dir, BD.INDEX_FILE + ".tmp"), "half");
    let why = null;
    try { await BL.runInWorkerThread({ dir }, { busy: () => true, watchMs: 1 }); } catch (e) { why = e.message; }
    return eq([why, fs.existsSync(path.join(dir, BD.LOCK_FILE)), fs.existsSync(path.join(dir, BD.INDEX_FILE + ".tmp")), fs.existsSync(path.join(dir, BD.INDEX_FILE))], ["stopped: a game started", false, false, true]);
  });
  await check("worker: another process's lock and file are left alone", async () => {
    const dir = freshDir();
    fs.writeFileSync(path.join(dir, BD.LOCK_FILE), JSON.stringify({ pid: process.pid + 1, at: Date.now() }));
    fs.writeFileSync(path.join(dir, BD.INDEX_FILE + ".tmp"), "theirs");
    try { await BL.runInWorkerThread({ dir }, { busy: () => true, watchMs: 1 }); } catch (_) { /* stopped */ }
    return eq([fs.existsSync(path.join(dir, BD.LOCK_FILE)), fs.existsSync(path.join(dir, BD.INDEX_FILE + ".tmp"))], [true, true]);
  });
  await check("worker: one that takes too long is stopped", async () => {
    let why = null;
    try { await BL.runInWorkerThread({ dir: freshDir() }, { limitMs: 1 }); } catch (e) { why = e.message; }
    return eq(why, "stopped: it took too long");
  });

  // ───────── the bridge: "mtg ready" ─────────
  await bridgeChecks();

  BL.reset();
  console.log(`\n${failed ? `${failed} failed, ` : "all "}${passed} passed`);
  process.exit(failed ? 1 : 0);
})();

async function bridgeChecks() {
  const H = require("./bridge-harness");
  const h = H.load();
  const send = async (t, m) => { h.B.onTTS({ t, json: JSON.stringify(m) }); await h.flush(); };
  const since = (i, t) => h.effects.slice(i).filter((e) => e.tts?.t === t).map((e) => e.tts);
  const entry = (names, site, cmd = "Kenrith, the Returned King") => ({ deckName: "Test", commander: [{ n: cmd }], library: names.map((x) => ({ n: x })), ...(site ? { site } : {}) });
  const ninety = (extra) => [...extra, ...Array(99 - extra.length).fill("Island")];
  const L = h.B._bracketLocal;
  const r = {};
  try {
    L.reset();
    let i = h.effects.length;
    await send("decks", { seats: { Blue: entry(ninety(["Rhystic Study", "Cyclonic Rift"]), site(2)) }, request: 1 });
    r.none = { report: since(i, "deckReport"), chat: since(i, "chat").map((c) => c.text), bracket: h.B._readyDecks.Blue?.bracket };
    L.configure({ index: INDEX });
    i = h.effects.length;
    await send("decks", { seats: { Blue: entry(ninety(["Rhystic Study", "Cyclonic Rift"]), site(2)), Red: entry(ninety(["Lightning Bolt"]), null, "Bonecrusher Giant") }, request: 2 });
    r.first = { report: since(i, "deckReport"), chat: since(i, "chat"), blue: h.B._readyDecks.Blue?.bracket };
    i = h.effects.length;
    await send("decks", { seats: { Blue: entry(ninety(["Rhystic Study", "Cyclonic Rift"]), site(2)) }, request: 3 });
    r.again = { report: since(i, "deckReport"), chat: since(i, "chat") };
    i = h.effects.length;
    await send("decks", { seats: { Blue: entry(["Rhystic Study", "No Such Card At All"], site(2)) }, request: 4 });
    r.notReady = { report: since(i, "deckReport") };
    i = h.effects.length;
    await send("decks", { seats: { Blue: entry(ninety(["Rhystic Study"]), site(3)) }, request: 5, format: "duel" });
    r.duel = { report: since(i, "deckReport"), chat: since(i, "chat").map((c) => c.text) };
    i = h.effects.length;
    await send("decks", { seats: { Blue: entry(ninety(["Rhystic Study"]), site(3)) }, request: 6, format: "commander" });
    r.commander = { report: since(i, "deckReport") };
    i = h.effects.length;
    await send("decks", { seats: { Blue: { deckName: "Std", commander: [], library: Array(60).fill({ n: "Island" }) } }, request: 7, mode: "standard" });
    r.standard = { report: since(i, "deckReport") };
    // (the bracket throwing: the READY stands, without a PC bracket)
    const real = L.deckBracket;
    L.deckBracket = () => { throw new Error("boom"); };
    try {
      i = h.effects.length;
      await send("decks", { seats: { Blue: entry(ninety(["Rhystic Study"]), site(3)) }, request: 8 });
      r.threwIn = { report: since(i, "deckReport"), bracket: h.B._readyDecks.Blue?.bracket };
    } finally { L.deckBracket = real; }
  } catch (e) { r.threw = e.stack || e.message; } finally { L.reset(); H.restore(); }
  if (r.threw) console.log(`(the bridge run threw: ${r.threw.slice(0, 400)})`);
  const blueReady = (x) => (x?.chat || []).filter((c) => c.color === "Blue" && /ready\./.test(c.text)).map((c) => c.text);
  await check("bridge: no index: the deck report and the ready line as before", () => eq([r.none.report.map((m) => [m.ready, "brackets" in m]), r.none.chat.some((t) => /PC bracket/.test(t)), r.none.bracket],
    [[[["Blue"], false]], false, undefined]));
  await check("bridge: the deck report carries each READY deck's PC label and hover text", () => {
    const m = r.first.report[0] || {};
    return eq([m.ready, Object.keys(m.brackets || {}).sort(), m.brackets?.Blue?.short, m.brackets?.Blue?.flag, m.brackets?.Red?.short, /^PC bracket 3 \(Clash\): worked out on the host's PC/.test(m.brackets?.Blue?.tip || "")],
      [["Blue", "Red"], ["Blue", "Red"], "PC 3 !", true, "PC 2 or lower", true]);
  });
  await check("bridge: kept on the READY deck", () => eq([r.first.blue?.bracket, r.first.blue?.floor, r.first.blue?.short, r.first.blue?.top?.length], [3, 3, "PC 3 !", 1]));
  await check("bridge: the ready line names the PC bracket and why", () => {
    const t = blueReady(r.first)[0] || "";
    return /\nPC bracket 3: 2 Game Changers \(bracket 3 allows up to 3\): Rhystic Study, Cyclonic Rift\. \(mtg bracket: every reason\)/.test(t) || t;
  });
  await check("bridge: a disagreement is said to everyone, after the ready line", () => {
    const all = r.first.chat.map((c) => [c.color || null, c.text]);
    const at = all.findIndex(([c, t]) => c === null && t.startsWith("[MTG] Bracket check, Blue (Test): Moxfield says 2, but the cards make it at least 3 on the host's PC"));
    const readyAt = all.findIndex(([c, t]) => c === "Blue" && /ready\./.test(t));
    return (at > readyAt && readyAt >= 0) || JSON.stringify(all);
  });
  await check("bridge: said once: the same READY again keeps the '!' but says nothing more", () => eq([r.again.report[0]?.brackets?.Blue?.short, r.again.chat.filter((c) => /Bracket check/.test(c.text)).length], ["PC 3 !", 0]));
  // (an unknown name is looked up on Scryfall first: an empty report, then the check's)
  await check("bridge: a deck that isn't READY gets no PC bracket", () => eq(r.notReady.report.map((m) => [m.ready, "brackets" in m]), [[[], false], [[], false]]));
  await check("bridge: Duel Commander has no bracket", () => eq([r.duel.report.map((m) => [m.ready, "brackets" in m]), r.duel.chat.some((t) => /PC bracket/.test(t))], [[[["Blue"], false]], false]));
  await check("bridge: the Commander format has one", () => eq(r.commander.report.map((m) => m.brackets?.Blue?.short), ["PC 3"]));
  await check("bridge: Standard has none", () => eq(r.standard.report.map((m) => "brackets" in m), [false]));
  await check("bridge: a bracket that throws never stops a READY (no PC bracket, the deck still ready)", () => eq([r.threwIn?.report.map((m) => [m.ready, "brackets" in m]), r.threwIn?.bracket], [[[["Blue"], false]], undefined]));
}
