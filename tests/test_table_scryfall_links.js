// No raw Scryfall picture link in the tables the deploy builds. Scryfall refuses TTS's own User-Agent
// ("UnityPlayer/...": 400, 2026-12-08) on cards.scryfall.io and its API, and a card's picture can't be given headers,
// so a picture TTS fetches straight from Scryfall draws blank. Pictures come from img.klrmngr.com (the Card Importer,
// make-engine-copy.js 7b, the bridge) or through the wsrv.nl proxy (engineUiImage), which asks Scryfall itself.
// On the 4-player table (built from the current sources) and the 6-player one (when its Workshop file is here):
//  - every string anywhere in the save (Global, every object at any depth, bags' contents, alternate states, scripts,
//    script states, a JSON text inside a script state, CustomDeck / CustomImage links) is searched for a Scryfall
//    picture host (cards.scryfall.io, c1-c9 / img.scryfall.com) or an API picture ask (api.scryfall.com ... format=image);
//    one fetched through a proxy's ?url= is not raw. Each hit fails by its object's name, GUID and field.
//  - a script that names a Scryfall API link makes no WebRequest.get/post/put (those send TTS's own User-Agent):
//    it asks through WebRequest.custom with a named one (Global's scryfallGet, test_table_scryfall_agent.js).
//  - the search itself is checked first: links planted in a copy of the built table, one per kind of place, are each
//    found by name; and the Workshop table's own Scryfall data (dungeon and plane token lists) is reached.
// (Found 2026-12-09: the Workshop's dungeon and plane token lists already picture their tokens from img.klrmngr.com;
// their remaining Scryfall links are the card data's own uri / rulings_uri / set_uri fields, which nothing fetches, and
// the engine table removes those objects anyway as side clutter. So the built tables have none: this keeps it so.)
//   node tests/test_table_scryfall_links.js
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { buildSave } = require("./golden/table-run");

const ROOT = path.join(__dirname, "..");
const WS = process.env.MTG_WORKSHOP_DIR || path.join(process.env.USERPROFILE || process.env.HOME || "", "Documents", "My Games", "Tabletop Simulator", "Mods", "Workshop");
const FOUR = path.join(WS, "2296042369.json"), SIX = path.join(WS, "2293586471.json");
let failed = 0, passed = 0;
const ok = (name, cond, why) => { if (cond) { passed++; console.log(`ok   ${name}`); } else { failed++; console.log(`FAIL ${name}${why !== undefined ? `: ${String(why).slice(0, 900)}` : ""}`); } };

// A Scryfall picture link: a picture host, or the API asked for a picture. Not after "url=" (a proxy's query: wsrv.nl
// fetches it with its own User-Agent). Lua patterns ("cards%.scryfall%.io") are not links: the dots must be real.
// (the lookbehind: a proxy's ?url= with its scheme, url=https://cards.scryfall.io/..., is the same exemption: the match
// would otherwise restart at the ':' or the second '/' of the scheme)
const PICTURE = /(?<!url=(?:https?|https?:\/|\/))(^|[^\w.%=-])((?:https?:)?\/\/)?((?:cards|img|c\d)\.scryfall\.(?:io|com)\/[^\s"'\\)<>]*|api\.scryfall\.com\/[^\s"'\\)<>]*format=image[^\s"'\\)<>]*)/gi;
const API = /api\.scryfall\.com\//i;
const UNNAMED_ASK = /WebRequest\.(get|post|put)\s*\(/;

// every object at any depth with a readable trail: "Planechase [b7ccfb] > Jund Plane [] (state 2) > Shiv Plane []"
function* objects(list, trail) {
  for (const o of list || []) {
    const name = String(o.Nickname || o.Name || "").replace(/\[\/?[a-z]+\]|\[[0-9A-F]{6}\]|\[-\]/gi, "").replace(/\s+/g, " ").trim().slice(0, 50);
    const here = `${trail ? trail + " > " : ""}${name} [${o.GUID || ""}]`;
    yield [o, here];
    yield* objects(o.ContainedObjects, here);
    for (const [k, st] of Object.entries(o.States || {})) yield* objects([st], `${here} (state ${k})`);
  }
}
// every string of one object (not its contained objects or states: they are walked as objects), with its field path;
// a string that is JSON (a script state) is walked instead, so a hit names its field inside
function* strings(v, at) {
  if (typeof v === "string") {
    const t = v.trim();
    let j;
    if ((t.startsWith("{") || t.startsWith("[")) && t.length > 1) { try { j = JSON.parse(t); } catch (e) { j = undefined; } }
    if (j !== undefined && typeof j === "object" && j !== null) yield* strings(j, `${at}(json)`);
    else yield [at, v];
  } else if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) yield* strings(v[i], `${at}[${i}]`); }
  else if (v && typeof v === "object") {
    for (const [k, x] of Object.entries(v)) if (k !== "ContainedObjects" && k !== "States") yield* strings(x, at ? `${at}.${k}` : k);
  }
}
// what the search finds in a save: { pictures: ["<where> <field>: <link>"], asks: ["<where>: <line>"], reached }
function search(save) {
  const pictures = [], asks = [];
  let reached = 0, tokenPictures = 0;
  const scan = (o, where) => {
    for (const [at, s] of strings(o, "")) {
      if (/scryfall/i.test(s)) reached++;
      if (/image_uris\.large$/.test(at)) tokenPictures++;
      PICTURE.lastIndex = 0;
      for (const m of s.matchAll(PICTURE)) pictures.push(`${where} ${at}: ${m[3]}`);
    }
    const script = typeof o.LuaScript === "string" ? o.LuaScript : "";
    if (API.test(script)) for (const line of script.split("\n")) if (UNNAMED_ASK.test(line) && !/^\s*--/.test(line)) asks.push(`${where}: ${line.trim().slice(0, 140)}`);
  };
  scan({ LuaScript: save.LuaScript, LuaScriptState: save.LuaScriptState, XmlUI: save.XmlUI }, "Global");
  for (const [o, where] of objects(save.ObjectStates, "")) scan(o, where);
  return { pictures, asks, reached, tokenPictures };
}

// ───────── the search, checked on links planted in a copy of the built table ─────────
const four = buildSave();
{
  const copy = JSON.parse(JSON.stringify(four));
  const plant = { GUID: "fa11ed", Name: "Bag", Nickname: "Planted bag", ContainedObjects: [{
    GUID: "fa11e1", Name: "Card", Nickname: "[b]Planted dungeon[/b]",
    LuaScriptState: JSON.stringify({ object: "list", data: [{ name: "Treasure", uri: "https://api.scryfall.com/cards/72c22b76-3411-4ef3-8a3d-3931ff993b24",
      image_uris: { large: "https://cards.scryfall.io/large/front/7/2/72c22b76-3411-4ef3-8a3d-3931ff993b24.jpg?1" } }] }),
    CustomDeck: { 1: { FaceURL: "https://c1.scryfall.com/file/scryfall-cards/large/front/1/2/128511d0-bc4c-48d9-9e8e-9c7c945cfaeb.jpg", BackURL: "https://img.klrmngr.com/back.jpg" } },
    States: { 2: { GUID: "fa11e2", Name: "Card", Nickname: "Planted plane",
      LuaScript: 'local u = "https://api.scryfall.com/cards/named?exact=Jund&format=image"\nfunction go() WebRequest.get("https://api.scryfall.com/cards/named?exact=Jund", function(w) end) end' } } }] };
  copy.ObjectStates.push(plant);
  copy.LuaScript += '\n-- planted\nlocal planted = "https://cards.scryfall.io/normal/front/a/b/ab.jpg"';
  const got = search(copy);
  const found = (re) => got.pictures.some((p) => re.test(p));
  ok("search: a picture in a bag's card's script-state JSON (image_uris.large), by name and field",
    found(/^Planted bag \[fa11ed\] > Planted dungeon \[fa11e1\] LuaScriptState\(json\)\.data\[0\]\.image_uris\.large: cards\.scryfall\.io\//), got.pictures.join(" | "));
  ok("search: a CustomDeck FaceURL on an old c1.scryfall.com host", found(/Planted dungeon \[fa11e1\] CustomDeck\.1\.FaceURL: c1\.scryfall\.com\//), got.pictures.join(" | "));
  ok("search: an API picture ask (format=image) in an alternate state's script", found(/Planted dungeon \[fa11e1\] \(state 2\) > Planted plane \[fa11e2\] LuaScript: api\.scryfall\.com\/cards\/named\?exact=Jund&format=image/), got.pictures.join(" | "));
  ok("search: a picture in Global's script", found(/^Global LuaScript: cards\.scryfall\.io\/normal\//), got.pictures.join(" | "));
  ok("search: exactly the four planted pictures (the card data's uri is not a picture)", got.pictures.length - search(four).pictures.length === 4, got.pictures.join(" | "));
  ok("search: an unnamed WebRequest.get to the API in a planted script, by name", got.asks.some((a) => /Planted dungeon \[fa11e1\] \(state 2\) > Planted plane \[fa11e2\]: function go\(\) WebRequest\.get\(/.test(a)), got.asks.join(" | "));
  // not links: a Lua pattern, a proxy's query, a page link, another host
  const clean = search({ LuaScript: "x = u:gsub('^https://cards%.scryfall%.io/', 'https://img.klrmngr.com/')\ny = 'https://wsrv.nl/?url=cards.scryfall.io/normal/front/a/b/ab.jpg'\ny2 = 'https://wsrv.nl/?url=https://cards.scryfall.io/normal/front/a/b/ab.jpg'\ny3 = 'https://wsrv.nl/?url=//cards.scryfall.io/normal/front/a/b/ab.jpg'\nz = 'https://scryfall.com/@someone/decks/abc'\nw = 'https://img.klrmngr.com/large/front/a/b/ab.jpg'", ObjectStates: [] });
  ok("search: a Lua pattern, a proxy's ?url=, a scryfall.com page and klrmngr are not raw pictures", clean.pictures.length === 0, clean.pictures.join(" | "));
}

// ───────── the Workshop's own Scryfall data is reached (the precondition: the search goes where those lists are) ─────────
if (fs.existsSync(FOUR)) {
  const ws = search(JSON.parse(fs.readFileSync(FOUR, "utf8")));
  ok("Workshop 4-player table: its Scryfall data is reached (dungeon and plane token lists)", ws.reached > 50 && ws.tokenPictures > 50, `${ws.reached} strings, ${ws.tokenPictures} image_uris.large`);
  // (what it holds, for the record: no raw picture, only the get-deck-data tool's unnamed ask, which the build removes
  // with its bag and 7b patches; test_table_scryfall_agent.js covers that)
  ok("Workshop 4-player table: no raw picture link in it either (its token lists use img.klrmngr.com)", ws.pictures.length === 0, ws.pictures.slice(0, 5).join(" | "));
}

// ───────── the built tables ─────────
function checkBuilt(label, save) {
  const r = search(save);
  ok(`${label}: no raw Scryfall picture link anywhere`, r.pictures.length === 0, `${r.pictures.length}: ${r.pictures.slice(0, 8).join(" | ")}`);
  ok(`${label}: no script asks Scryfall's API with TTS's own User-Agent`, r.asks.length === 0, r.asks.slice(0, 6).join(" | "));
}
checkBuilt("4-player table", four);
if (fs.existsSync(SIX) && fs.existsSync(FOUR)) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mtg-scryfall-links-"));
  const out = path.join(tmp, "six.json");
  const profile = require(path.join(ROOT, "tools", "table-profile.js")).profilePath("2293586471");
  const b = spawnSync(process.execPath, [path.join(ROOT, "tools", "make-engine-copy.js"), SIX, out, "--profile", profile, "--tracker-source", FOUR], { encoding: "utf8", maxBuffer: 1 << 26 });
  ok("6-player table: built", b.status === 0, (b.stdout.split("\n").filter((l) => /^FAIL/.test(l)).join(" | ") || b.stderr).slice(0, 300));
  if (b.status === 0) checkBuilt("6-player table", JSON.parse(fs.readFileSync(out, "utf8")));
  fs.rmSync(tmp, { recursive: true, force: true });
} else console.log("SKIP 6-player table: its Workshop file isn't here (MTG_WORKSHOP_DIR)");

console.log(failed ? `FAILED: ${failed} failed, ${passed} passed` : `PASSED: ${passed} passed, 0 failed`);
process.exit(failed ? 1 : 0);
