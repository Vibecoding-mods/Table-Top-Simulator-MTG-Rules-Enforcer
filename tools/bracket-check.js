// The local Commander bracket for a deck list (docs/bracket-engine-spec.md), from the host's bracket index.
//   node tools/bracket-check.js <deck file | - (stdin) | "1 Sol Ring\n1 Kykar, Wind's Fury *CMDR*">   one or more decks
//   node tools/bracket-check.js --refresh [--force]      download the data and rebuild the index (once a day)
// Options: --dir <folder> (the index folder; default %APPDATA%/MTG-TTS/bracket-data or MTG_BRACKET_DATA),
//   --commander "<name>" (repeatable; overrides the list's), --json (the whole result), --refresh/--force with decks too.
// A deck file is the repo's deck JSON (decks/*.json) or a pasted list (Arena, Moxfield, "1 Sol Ring" lines).
const fs = require("fs");
const path = require("path");
const BD = require("../bridge/bracket-data.js");
const BE = require("../bridge/bracket-engine.js");

function usage() {
  console.log("usage: node tools/bracket-check.js [--refresh] [--force] [--dir D] [--json] [--commander NAME] <deck file | - | list text>...");
  process.exit(2);
}

async function main() {
  const args = process.argv.slice(2);
  const o = { refresh: false, force: false, json: false, dir: null, commanders: [], decks: [] };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--refresh") o.refresh = true;
    else if (a === "--force") { o.force = true; o.refresh = true; }
    else if (a === "--json") o.json = true;
    else if (a === "--dir" || a === "--commander") {
      const v = args[++i];
      if (v === undefined || v.startsWith("--")) usage(); // (an option with no value: not a folder named undefined)
      if (a === "--dir") o.dir = v; else o.commanders.push(v);
    }
    else if (a === "-h" || a === "--help") usage();
    else o.decks.push(a);
  }
  if (!o.refresh && !o.decks.length) usage();
  const dir = o.dir || BD.defaultDir();
  if (o.refresh) {
    const mem0 = process.memoryUsage().rss;
    let peak = mem0;
    const tick = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 200);
    const r = await BD.refresh({ dir, force: o.force, log: (m) => console.log(m) });
    clearInterval(tick);
    if (r.skipped) console.log(`refresh skipped: ${r.skipped} (${r.file})`);
    else if (!r.ok) { console.log(`refresh failed: ${r.error}`); if (!o.decks.length) process.exit(1); }
    else {
      const size = fs.statSync(r.file).size;
      console.log(`index: ${r.file}\n  ${(size / 1e6).toFixed(1)} MB, built in ${(r.ms / 1000).toFixed(1)} s, peak RSS ${(peak / 1e6).toFixed(0)} MB`);
      console.log(`  ${JSON.stringify(r.index.counts)}`);
    }
  }
  if (!o.decks.length) return;
  const t0 = process.hrtime.bigint();
  const index = BD.loadIndex(dir);
  const loadMs = Number(process.hrtime.bigint() - t0) / 1e6;
  if (!index) { console.log(`no bracket index in ${dir}: run node tools/bracket-check.js --refresh`); process.exit(1); }
  if (!o.json) console.log(`index: data ${index.dataDate}, ${index.counts.combos} combos, loaded in ${loadMs.toFixed(0)} ms`);
  for (const d of o.decks) {
    let text;
    if (d === "-") text = fs.readFileSync(0, "utf8");
    else if (fs.existsSync(d)) text = fs.readFileSync(d, "utf8");
    else text = d.replace(/\\n/g, "\n");
    const deck = BE.parseDeckText(text);
    if (o.commanders.length) deck.commanders = o.commanders;
    const t1 = process.hrtime.bigint();
    const r = BE.estimate(deck, index);
    const ms = Number(process.hrtime.bigint() - t1) / 1e6;
    if (o.json) { console.log(JSON.stringify({ deck: d, ms, ...r }, null, 1)); continue; }
    const nCards = (deck.cards || []).reduce((s, c) => s + (Number(c.count) || 1), 0);
    console.log(`\n${fs.existsSync(d) ? path.basename(d) : "(list)"}: ${nCards} cards, commander ${deck.commanders ? deck.commanders.join(" + ") || "(none)" : "(unknown)"}`);
    console.log(`  Bracket ${r.label}   (ladder ${r.tag} ${BE.TAG_NAME[r.tag]}${r.spellbookTag !== r.tag ? `, Spellbook's own ${r.spellbookTag}` : ""}, WotC card floor ${r.officialFloor}; ${r.comboCount} combos; ${ms.toFixed(1)} ms)`);
    if (r.bracketIfLegal) console.log(`  without the illegal cards: bracket ${r.bracketIfLegal}`);
    for (const x of r.reasons) console.log(`  ${x.warning ? "!" : x.info ? "i" : "-"} ${x.kind}${x.bracket ? ` [${x.bracket}]` : ""}: ${x.detail}${x.cards && x.cards.length ? ` — ${(x.shown || x.cards).join(", ")}` : ""}`);
  }
}
main().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
