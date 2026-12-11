// Brings a player's own save (their decks on the table) onto the current engine table: the table's scripts, screen UI
// and objects come from the freshly built ENGINE MODE save; the player's own objects (anything the engine save doesn't
// have: imported decks, commanders, tokens...) and the save's own settings (name, lighting, notes) are kept.
// The engine's runtime "MTG game setup" tile is left out (the table makes its own). A backup of the old file is kept.
//   node tools/make-engine-copy.js                      (first: the current engine save)
//   node tools/make-user-save.js [user.json] [engine.json] [--force]
// It refuses when under half of the engine save's objects are in the user's save (a different table, say the 6-player one, or the
// wrong file): every object would count as "own" and the table would be doubled. --force skips that check.
// Why (2026-10-24): the group played on "Mock MTGA 4 player" (TS_Save_1), built that morning, so none of the day's
// fixes were on the table (grey Scoop, overlapping banners, no Auto-resolve, white pictures once the bridge changed).
const fs = require("fs");
const path = require("path");

const SAVES = path.join(process.env.USERPROFILE || "", "Documents", "My Games", "Tabletop Simulator", "Saves");
const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const USER = args[0] || path.join(SAVES, "TS_Save_1.json");
const ENGINE = args[1] || path.join(SAVES, "MTG 4 player table - ENGINE MODE.json");
const BACKUP_DIR = path.join(__dirname, "..", "tmp", "backup");

// (the default ENGINE MODE save was deleted from the Saves folder, 2026-11-27: name the engine save as the second argument)
for (const [what, f] of [["your save", USER], ["the engine save", ENGINE]]) {
  if (!fs.existsSync(f)) { console.error(`${what} '${f}' doesn't exist: node tools/make-user-save.js [user.json] [engine.json]`); process.exit(1); }
}
const user = JSON.parse(fs.readFileSync(USER, "utf8"));
const engine = JSON.parse(fs.readFileSync(ENGINE, "utf8"));
const engineGuids = new Set(engine.ObjectStates.map((o) => o.GUID));
const isSetupTile = (o) => o.Name === "BlockSquare" && o.Nickname === "MTG game setup";
const userGuids = new Set(user.ObjectStates.map((o) => o.GUID));
const shared = [...engineGuids].filter((g) => userGuids.has(g)).length;
if (shared * 2 < engineGuids.size && !process.argv.includes("--force")) {
  console.error(`your save shares only ${shared} of the engine save's ${engineGuids.size} objects: these look like two different tables, and merging would double it. Nothing written (--force to merge anyway).`);
  process.exit(1);
}
const own = user.ObjectStates.filter((o) => !engineGuids.has(o.GUID) && !isSetupTile(o));

fs.mkdirSync(BACKUP_DIR, { recursive: true });
// (to the second, and never over an earlier backup: a rerun within the minute copied the already merged save over the
// original, which was then gone)
const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
let backup = path.join(BACKUP_DIR, `${path.basename(USER, ".json")}-${stamp}.json`);
for (let n = 2; fs.existsSync(backup); n++) backup = path.join(BACKUP_DIR, `${path.basename(USER, ".json")}-${stamp}-${n}.json`);
fs.copyFileSync(USER, backup, fs.constants.COPYFILE_EXCL);

const out = { ...user };
for (const k of ["LuaScript", "LuaScriptState", "XmlUI", "CustomUIAssets"]) if (k in engine) out[k] = engine[k];
out.ObjectStates = [...engine.ObjectStates, ...own];
fs.writeFileSync(`${USER}.part`, JSON.stringify(out, null, 2));
fs.renameSync(`${USER}.part`, USER); // (whole or not at all)

console.log(`kept ${own.length} of your objects: ${own.map((o) => `${o.Name} "${String(o.Nickname || "").split("\n")[0]}"`).join(", ")}`);
console.log(`backup: ${backup}`);
console.log(`wrote ${USER} (${out.ObjectStates.length} objects, save name "${out.SaveName}")`);
