// Deck presets: ours in decks/ (AI, test and rules-check decks), then Manabrew's own in manabrew/public/preset_decks.
// An id found in both is ours. A folder inside either (decks/precons/x.json) gives the id "precons/x".
// Custom decks (pasted on the companion page) are deck-list files in custom-decks/ under the bridge's data folder
// (logs folder when set, else tmp/): never in git. The page picks one as "custom:<name>".
const fs = require("fs");
const path = require("path");
const home = require("./home"); // (decks/ and manabrew/ under MTG_HOME when it is set)

const DIRS = [home.data("decks"), home.data("manabrew", "public", "preset_decks")];
const CUSTOM_DIR = home.tmp("custom-decks");
const CUSTOM_PREFIX = "custom:";
// Ids the AI seat picker does not list (test and rules-check decks that tests and deploy gates use by name). Hidden from
// that list only: presetIds, presetFile and every "mtg ..." command still see them.
const PICKER_HIDDEN = /^(ai_gap_|ai_passive_|ai_handplay_|test_)/;

function presetFile(id) {
  for (const d of DIRS) {
    const f = path.join(d, `${id}.json`);
    if (fs.existsSync(f)) return f;
  }
  return path.join(DIRS[0], `${id}.json`); // (reading it then fails with a clear "no such file")
}

function readPreset(id) { return JSON.parse(fs.readFileSync(presetFile(id), "utf8")); }

// every preset id, sorted (a deck in a sub-folder, one level down, is "folder/name")
function presetIds() {
  const ids = new Set();
  for (const d of DIRS) {
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      if (e.isFile() && e.name.endsWith(".json") && e.name !== "index.json") ids.add(e.name.slice(0, -5));
      else if (e.isDirectory()) {
        let sub = [];
        try { sub = fs.readdirSync(path.join(d, e.name)); } catch { continue; }
        for (const f of sub) if (f.endsWith(".json") && f !== "index.json") ids.add(`${e.name}/${f.slice(0, -5)}`);
      }
    }
  }
  return [...ids].sort();
}

const pickerVisible = (id) => !PICKER_HIDDEN.test(id);

// custom decks: names only letters, digits, space, _ . - (one file each; the name is the id after "custom:")
const customNameOk = (n) => typeof n === "string" && /^[A-Za-z0-9][A-Za-z0-9 _.\-]{0,39}$/.test(n) && !/\.\./.test(n) && !/[. ]$/.test(n);
const customFile = (n) => path.join(CUSTOM_DIR, `${n}.txt`);
function customNames() {
  try { return fs.readdirSync(CUSTOM_DIR).filter((f) => f.endsWith(".txt") && customNameOk(f.slice(0, -4))).map((f) => f.slice(0, -4)).sort(); } catch { return []; }
}
function readCustom(n) { return customNameOk(n) ? fs.readFileSync(customFile(n), "utf8") : null; }
function saveCustom(n, text) { fs.mkdirSync(CUSTOM_DIR, { recursive: true }); fs.writeFileSync(customFile(n), String(text), "utf8"); }
function deleteCustom(n) { if (customNameOk(n)) fs.rmSync(customFile(n), { force: true }); }

// Built-in decks the host hid from the AI seat picker (a list of ids in hidden-decks.json beside custom-decks/). Hiding
// deletes nothing: the deck's file stays, and every "mtg ..." command and test still sees it; Restore brings it back.
const HIDDEN_FILE = path.join(path.dirname(CUSTOM_DIR), "hidden-decks.json");
function hiddenDecks() {
  try { const a = JSON.parse(fs.readFileSync(HIDDEN_FILE, "utf8")); return Array.isArray(a) ? a.filter((x) => typeof x === "string").sort() : []; } catch { return []; }
}
function setDeckHidden(id, hide) {
  if (typeof id !== "string" || !presetIds().includes(id)) return false;
  const set = new Set(hiddenDecks());
  if (hide) set.add(id); else set.delete(id);
  fs.mkdirSync(path.dirname(HIDDEN_FILE), { recursive: true });
  fs.writeFileSync(HIDDEN_FILE, JSON.stringify([...set].sort()), "utf8");
  return true;
}

module.exports = { presetFile, readPreset, presetIds, PRESET_DIRS: DIRS, pickerVisible, PICKER_HIDDEN, CUSTOM_DIR, CUSTOM_PREFIX,
  customNameOk, customNames, readCustom, saveCustom, deleteCustom, hiddenDecks, setDeckHidden };
