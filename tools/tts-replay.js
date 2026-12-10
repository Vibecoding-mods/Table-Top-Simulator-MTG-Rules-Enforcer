// Replays recorded bridge→TTS messages (MTG_RECORD file) into the loaded game at their original pace, through the
// same External Editor custom-message path the bridge uses. For stutter hunting only.
// usage: node tools/tts-replay.js <record.jsonl> <fromIndex> [count]
// Exits 1 when a message could not be sent (TTS not running or not listening) or the arguments don't select any message.
const fs = require("fs"), net = require("net");
const [file, from, count] = process.argv.slice(2);
const usage = (why) => { console.error(`${why}\nusage: node tools/tts-replay.js <record.jsonl> <fromIndex> [count]`); process.exit(1); };
if (!file || from === undefined || !Number.isInteger(+from) || +from < 0) usage("a record file and a fromIndex (0 or more) are needed");
if (count !== undefined && !(Number.isInteger(+count) && +count > 0)) usage("count must be a whole number above 0");
if (!fs.existsSync(file)) usage(`no such file: ${file}`);
const all = fs.readFileSync(file, "utf8").trim().split("\n").map((x) => { try { return JSON.parse(x); } catch { return null; } }).filter(Boolean);
const list = all.slice(+from, count ? +from + +count : undefined);
if (!list.length) usage(`no messages from index ${from} (the file has ${all.length})`);
let failed = 0;
// (resolves false when the socket errored: the message never reached TTS)
const send = (msg) => new Promise((res) => { let ok = true; const s = net.connect(39999, "127.0.0.1", () => s.end(JSON.stringify({ messageID: 2, customMessage: msg }))); s.on("error", () => { ok = false; }); s.on("close", () => res(ok)); });
(async () => {
  const t0 = list[0].at, start = Date.now();
  for (const m of list) {
    const wait = m.at - t0 - (Date.now() - start);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    if (!(await send(m.msg))) failed++;
  }
  console.log(`replayed ${list.length - failed} of ${list.length} messages in ${((Date.now() - start) / 1000).toFixed(0)} s${failed ? `; ${failed} could not be sent (is TTS running?)` : ""}`);
  process.exit(failed ? 1 : 0);
})();
