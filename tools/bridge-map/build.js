const fs = require("fs"), path = require("path");
// Builds the bridge function map page: node tools/bridge-map/build.js (writes tmp/bridge-map.html). Every function
// should have a line in descriptions.js; one without falls back to its leading comment and the build names how many.
const S = __dirname, ROOT = path.join(__dirname, "../..");
fs.mkdirSync(path.join(ROOT, "tmp"), { recursive: true });
require("child_process").execFileSync("node", [path.join(S, "extract.js"), path.join(ROOT, "bridge/bridge.js"), path.join(ROOT, "tmp/bridge-functions.json")]);
const defs = JSON.parse(fs.readFileSync(path.join(ROOT, "tmp/bridge-functions.json"), "utf8"));
const desc = require("./descriptions.js");
const src = fs.readFileSync(path.join(ROOT, "bridge/bridge.js"), "utf8").split(/\r?\n/);
const AREAS = [
  ["arg", "start", "Start-up and helpers", "Settings, the console log, and the crash guard every callback runs under."],
  ["toTTS", "tts", "Talking to TTS", "The one queue every message to the table goes through."],
  ["clockNow", "tlog", "Table log and version checks", "tmp/table-log.log, the table's self-check, the guess log, and version drift warnings."],
  ["loadPreset", "decks", "Decks", "Preset decks and decks imported on the table with \"mtg ready\"."],
  ["Seat", "seat", "Seat: one relay connection per player", "Each human seat logs in to the Manabrew relay on its own WebSocket and carries that player's game traffic."],
  ["saveResume", "game", "Starting, saving and resuming a game", "Room set-up, turn order, colours, and rejoining after a bridge restart."],
  ["saveImageCache", "images", "Card pictures and tokens", "Scryfall lookups, the picture cache, token art."],
  ["tableCard", "table", "What each card shows on the table", "The per-card model: picture, P/T, status box, hover notes, what can be played from where."],
  ["logSnapshot", "log", "Game log", "Two boards in, log lines out. Forge's move feed decides when it can; the boards are the fallback."],
  ["shortUrl", "send", "Sending the table", "The whole-table update, kept small by sending each card's fixed details once."],
  ["resetGame", "view", "Text board and names", "The plain text board, card labels, player names and marks."],
  ["withoutForgeNotes", "words", "Question wording", "Forge's questions rewritten in plain, Arena-style words."],
  ["sendView", "view2", "Text board and names", ""],
  ["next", "prompt", "Questions to buttons", "Every engine question becomes table buttons. onPrompt alone is about a quarter of the file."],
  ["stopTimer", "timer", "Turn timers", "The host's optional timers and time banks."],
  ["closePrompt", "gesture", "Table gestures and answers", "Drags and clicks on the table, and button answers, turned into engine answers."],
  ["onTTS", "cmd", "Commands from TTS", "The table's messages, by kind, and helpers the rest share."],
  ["checkpointLabel", "rewind", "Rewind by vote", "Asking, voting and going back to an earlier point."],
  ["tokenScript", "fix", "Manual fix by vote", "Hand-editing the board with everyone's agreement, then handing it back to the engine."],
  ["onConcede", "concede", "Conceding and the winner", "Treachery's winner and plain concessions."],
  ["onTTSDebug", "debug", "Debug channel", "The localhost HTTP server: /state, /exec, /log, /card, /versions."],
];
// Each area starts at the first function named in its first column; the line is found in the current bridge.js, so it cannot drift.
const startOf = (anchor) => { const d = defs.find((x) => x.name === anchor); if (!d) { console.error("area anchor not found in bridge.js:", anchor); process.exit(1); } return d.line; };
const AREA_LINES = AREAS.map((a) => startOf(a[0]));
const areaOf = (line) => { let a = AREAS[0]; AREAS.forEach((x, i) => { if (line >= AREA_LINES[i]) a = x; }); return a[1] === "view2" ? "view" : a[1]; };
const fix = { checkRestored: "rewind", isCounterspell: "log", gameLogLine: "log", sayPutOnTop: "log", tlogCard: "tlog", tlogIn: "tlog", shortUrl: "send", slimmer: "send", flushTexts: "send", sendTable: "send", resetGame: "game", scheduleView: "send" };
// A function with no line in descriptions.js falls back to its leading comment; the build warns and carries on.
const missing = defs.filter((d) => !desc[d.name]).map((d) => d.name);
if (missing.length) console.error(`${missing.length} functions have no line in descriptions.js (using the leading comment): ${missing.slice(0, 12).join(", ")}${missing.length > 12 ? ", ..." : ""}`);
const fns = defs.map((d) => ({ n: d.name, s: d.short, l: d.line, z: d.size, k: d.kind, a: fix[d.name] || areaOf(d.line), d: desc[d.name] || d.comment || "(no description yet)", c: d.calls, b: d.callers }));
const TABLES = ["LIBRARY_WORDS", "EXILE_WORDS", "HAND_WORDS", "LEAVE_WORDS", "COST_KEYWORDS", "KEYWORD_WORDS", "OPTIONAL_COST_WORDS", "CHOICE_WORDS", "COUNTER_WORDS", "LOSS_REASONS", "FORGE_STEPS", "KEYWORD_TARGETS", "KEYWORD_YESNO", "PROMPT_KIND", "RESOURCE_WORDS", "FIX_OPS", "FIX_CHECK"];
const tableInfo = {
  LIBRARY_WORDS: "How each kind of move out of a library is said (mill, dredge, surveil, explore, put).",
  EXILE_WORDS: "How each kind of exile is said (from a graveyard, the battlefield or a library; haunt, suspend, adventure, rebound, plot, paradigm).",
  HAND_WORDS: "How draws, cards put into a hand, and discards are said.",
  LEAVE_WORDS: "How a card leaving the battlefield (dies, destroyed, sacrificed, bounced, tucked, tokens gone) or a graveyard for a hand is said.",
  COST_KEYWORDS: "The cost keywords a move's label names (cycling, delve, escape, emerge, embalm, eternalize, encore, scavenge, transmute, reinforce).",
  OPTIONAL_COST_WORDS: "Forge's optional costs a cast is said with: kicked, entwined, bargained, gift promised.",
  KEYWORD_WORDS: "Each activated keyword and its log line (unearths, encores, transmutes...); keywordKind reads by the same list.",
  CHOICE_WORDS: "Chosen colour, type, name, player, in words.",
  COUNTER_WORDS: "Counter names in words.",
  LOSS_REASONS: "Why a player lost.",
  FORGE_STEPS: "Forge's step-by-step choice texts, rewritten.",
  KEYWORD_TARGETS: "Target questions asked by a keyword.",
  KEYWORD_YESNO: "Yes/no questions asked by a keyword (kicker, buyback...).",
  PROMPT_KIND: "Which table widget each engine question type uses.",
  RESOURCE_WORDS: "Payment buttons for delve, convoke, improvise, waterbend.",
  FIX_OPS: "The changes a manual fix may make.",
  FIX_CHECK: "What a manual fix change is checked for.",
};
const tables = TABLES.map((t) => ({ n: t, l: src.findIndex((x) => x.startsWith(`const ${t} = `)) + 1, d: tableInfo[t] })).filter((t) => t.l > 0);
const areas = AREAS.filter((a) => a[1] !== "view2").map(([l, id, title, blurb]) => ({ id, title, blurb }));
const data = { fns, tables, areas, lines: src.length - (src[src.length - 1] === "" ? 1 : 0), built: new Date().toISOString().slice(0, 10) };
const tpl = fs.readFileSync(path.join(S, "page.html"), "utf8");
fs.writeFileSync(path.join(ROOT, "tmp/bridge-map.html"), tpl.replace("/*DATA*/null", JSON.stringify(data)));
console.log(`${fns.length} functions, ${tables.length} tables, ${(fs.statSync(path.join(ROOT, "tmp/bridge-map.html")).size / 1024).toFixed(0)} KB`);
