#!/usr/bin/env node
// Builds decks/precons/<set>_<name>.json (names and counts only) from Forge's commanderprecons .dck files.
// Usage: node tools/build-precon-decks.js <folder of .dck files> [count=100]
// Keeps single-commander decks of 99 or 100 cards, newest year first (ties: set code, then name), and writes the first <count>.
// Source: Forge commanderprecons (GPL-3.0), see THIRD-PARTY-NOTICES.md.
const fs = require("fs");
const path = require("path");

const src = process.argv[2];
const COUNT = Number(process.argv[3] || 100);
if (!src) { console.error("usage: node tools/build-precon-decks.js <folder of .dck files> [count]"); process.exit(1); }

function parseDck(file) {
  const text = fs.readFileSync(file, "utf8").replace(/\r/g, "");
  let section = "";
  const meta = {};
  const commanders = [];
  const main = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const head = /^\[(.+)\]$/.exec(line);
    if (head) { section = head[1].toLowerCase(); continue; }
    if (section === "metadata") {
      const m = /^([^=]+)=(.*)$/.exec(line);
      if (m) meta[m[1].trim().toLowerCase()] = m[2].trim();
      continue;
    }
    if (section !== "commander" && section !== "main") continue;
    const c = /^(\d+)\s+(.+?)(?:\|.*)?$/.exec(line);
    if (!c) continue;
    const entry = { name: c[2].replace(/\+$/, "").trim(), count: Number(c[1]) };
    (section === "commander" ? commanders : main).push(entry);
  }
  return { meta, commanders, main };
}

function slug(s) { return s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, ""); }

const cardIndex = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "bridge", "forge-cards.json"), "utf8")).index;
const known = (n) => !!cardIndex[n.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()];
const decks = [];
const skipped = [];
for (const f of fs.readdirSync(src).filter((n) => n.toLowerCase().endsWith(".dck"))) {
  const d = parseDck(path.join(src, f));
  const title = (d.meta.name || f.replace(/\.dck$/i, "")).replace(/\s+/g, " ").trim();
  const m = /^(.*?)\s*\[([A-Za-z0-9]+)\]\s*\[(\d{4})\]$/.exec(title);
  if (!m) { skipped.push(`${f}: no [SET] [YEAR] in its name`); continue; }
  const [, name, set, year] = m;
  const commanderCards = d.commanders.reduce((n, e) => n + e.count, 0);
  const total = commanderCards + d.main.reduce((n, e) => n + e.count, 0);
  if (commanderCards < 1 || commanderCards > 2 || d.commanders.some((e) => e.count !== 1)) { skipped.push(`${f}: ${d.commanders.length} commander lines (${commanderCards} cards)`); continue; }
  if (total !== 99 && total !== 100) { skipped.push(`${f}: ${total} cards`); continue; }
  const unknown = d.commanders.concat(d.main).filter((e) => !known(e.name)).map((e) => e.name);
  if (unknown.length) { skipped.push(`${f}: card(s) the engine does not know: ${unknown.join("; ")}`); continue; }
  decks.push({ name, set: set.toUpperCase(), year: Number(year), commander: d.commanders.map((e) => e.name).join(" & "), commanders: d.commanders, main: d.main, total });
}

decks.sort((a, b) => b.year - a.year || b.set.localeCompare(a.set) || a.name.localeCompare(b.name));
// the newest <count> one-commander decks, and every two-commander deck besides (the owner, 2026-12-28)
const single = decks.filter((d) => d.commanders.length === 1);
const chosen = single.slice(0, COUNT).concat(decks.filter((d) => d.commanders.length === 2));

const out = path.join(__dirname, "..", "decks", "precons");
fs.mkdirSync(out, { recursive: true });
const seen = new Set();
for (const d of chosen) {
  const id = `${d.set.toLowerCase()}_${slug(d.name)}`;
  if (seen.has(id)) throw new Error("duplicate id " + id);
  seen.add(id);
  const cards = [];
  const add = (e) => { const hit = cards.find((c) => c.name === e.name); if (hit) hit.count += e.count; else cards.push({ name: e.name, count: e.count }); };
  d.commanders.forEach(add);
  d.main.forEach(add);
  const json = { id: `precons/${id}`, label: `Precon: ${d.name} (${d.set} ${d.year}): ${d.commander}`, commander: d.commanders[0].name, ...(d.commanders.length === 2 ? { commanders: d.commanders.map((e) => e.name) } : {}), format: "commander", source: "Forge commanderprecons (GPL-3.0)", cards };
  fs.writeFileSync(path.join(out, `${id}.json`), JSON.stringify(json, null, 1) + "\n");
}
console.log(`wrote ${chosen.length} decks of ${decks.length} usable to ${out}`);
if (single.length > COUNT) console.log(`first left out: ${single[COUNT].name} (${single[COUNT].set} ${single[COUNT].year})`);
console.log(`skipped ${skipped.length}:`);
for (const s of skipped) console.log("  " + s);
