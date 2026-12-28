// decks/precons/*.json (built by tools/build-precon-decks.js from Forge's commanderprecons): each file is one Commander
// deck of 99 or 100 cards with its commander in the list, names only, every name known to the engine's card list,
// and the picker sees each file as the id "precons/<file>".
//   node tests/test_precon_decks.js
const fs = require("fs");
const path = require("path");
const dir = path.join(__dirname, "..", "decks", "precons");
const { presetIds, presetFile } = require("../bridge/presets");
const index = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "bridge", "forge-cards.json"), "utf8")).index;
const known = (n) => !!index[String(n).normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase()];

let failed = 0, passed = 0;
const ok = (name, cond, why) => { if (cond) passed++; else { failed++; process.stdout.write(`FAIL ${name}${why !== undefined ? `: ${String(why).slice(0, 400)}` : ""}\n`); } };

const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".json")) : [];
ok("there are precon decks", files.length >= 100, files.length);
const ids = new Set(presetIds());
for (const f of files) {
  const base = f.slice(0, -5);
  let d;
  try { d = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")); } catch (e) { ok(`${f} parses`, false, e.message); continue; }
  ok(`${f} id`, d.id === `precons/${base}`, d.id);
  ok(`${f} format`, d.format === "commander", d.format);
  const total = (d.cards || []).reduce((n, c) => n + (c.count || 0), 0);
  ok(`${f} size`, total === 99 || total === 100, total);
  const cmds = d.commanders || [d.commander];
  ok(`${f} commanders: one, or two listed`, cmds.length >= 1 && cmds.length <= 2 && cmds[0] === d.commander, JSON.stringify(cmds));
  ok(`${f} commanders in the list`, cmds.every((n) => (d.cards || []).some((c) => c.name === n && c.count === 1)), cmds.join(" & "));
  ok(`${f} names only`, (d.cards || []).every((c) => Object.keys(c).sort().join() === "count,name"), JSON.stringify(d.cards && d.cards[0]));
  const unknown = (d.cards || []).filter((c) => !known(c.name)).map((c) => c.name);
  ok(`${f} every card known`, unknown.length === 0, unknown.join("; "));
  ok(`${f} in the picker list`, ids.has(`precons/${base}`));
  ok(`${f} file found by id`, presetFile(`precons/${base}`) === path.join(dir, f).replace(/\\/g, path.sep) || fs.existsSync(presetFile(`precons/${base}`)));
}
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
