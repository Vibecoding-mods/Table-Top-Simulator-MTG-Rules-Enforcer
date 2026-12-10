// Builds bridge/forge-schemes.json: every scheme Forge knows (Types:Scheme and Types:Ongoing Scheme), for "mtg schemes
// random" and the names an Archenemy types (docs/team-turns-archenemy-plan.md §2.7). Reads the card scripts inside the
// running engine container, as build-forge-plane-list.js does, or a local Forge checkout's cardsfolder with --dir.
//   node tools/build-forge-scheme-list.js [container]
//   node tools/build-forge-scheme-list.js --dir <forge>/forge-gui/res/cardsfolder
const fs = require("fs");
const path = require("path");
const { listByType } = require("./forge-type-list.js");

const schemes = new Set(), ongoing = new Set();
for (const [types, name] of listByType("(Ongoing )?Scheme( |$)")) {
  if (/^Ongoing Scheme\b/.test(types)) ongoing.add(name.trim());
  else if (/^Scheme\b/.test(types)) schemes.add(name.trim());
}
const out = path.join(__dirname, "..", "bridge", "forge-schemes.json");
const sorted = (s) => [...s].sort((a, b) => a.localeCompare(b));
fs.writeFileSync(out, JSON.stringify({ built: new Date().toISOString(), schemes: sorted(schemes), ongoing: sorted(ongoing) }, null, 1) + "\n");
console.log(`${schemes.size} schemes, ${ongoing.size} ongoing schemes -> ${out}`);
