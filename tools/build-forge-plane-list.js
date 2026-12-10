// Builds bridge/forge-planes.json: every plane and phenomenon Forge knows, for "mtg planes random" and the names a
// player types (docs/planechase-dungeon-engine-spec.md P1). Reads the card scripts inside the running engine
// container, as build-forge-card-index.js does, or a local Forge checkout's cardsfolder with --dir.
//   node tools/build-forge-plane-list.js [container]
//   node tools/build-forge-plane-list.js --dir <forge>/forge-gui/res/cardsfolder
const fs = require("fs");
const path = require("path");
const { listByType } = require("./forge-type-list.js");

const planes = new Set(), phenomena = new Set();
for (const [types, name] of listByType("(Plane|Phenomenon)( |$)")) {
  if (/^Phenomenon\b/.test(types)) phenomena.add(name.trim());
  else if (/^Plane\b/.test(types)) planes.add(name.trim());
}
const out = path.join(__dirname, "..", "bridge", "forge-planes.json");
const sorted = (s) => [...s].sort((a, b) => a.localeCompare(b));
fs.writeFileSync(out, JSON.stringify({ built: new Date().toISOString(), planes: sorted(planes), phenomena: sorted(phenomena) }, null, 1) + "\n");
console.log(`${planes.size} planes, ${phenomena.size} phenomena -> ${out}`);
