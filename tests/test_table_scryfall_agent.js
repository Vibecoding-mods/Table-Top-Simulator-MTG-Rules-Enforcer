// Scryfall refuses TTS's own User-Agent ("UnityPlayer/...": 400, rule generic_user_agent, 2026-12-08), so the table's
// old tools ask it through scryfallGet with a named one, and Global's card pictures come from img.klrmngr.com
// (tools/make-engine-copy.js step 7b). On a save built from the current sources:
//  - Global makes no WebRequest.get any more: every ask the Workshop table made with it (Search, Import, fixDeck, the
//    deck-list reader) is a scryfallGet, defined once; the "get deck data" tool, patched the same way, is removed from
//    the engine table with its bag (checked: patched if it is ever there, else removed for that reason);
//  - scryfallGet, run, asks with GET and a named User-Agent (not TTS's default, not empty) and hands the answer on;
//  - every Scryfall picture Global reads (image_uris.large) is rewritten to img.klrmngr.com, the query cut, and a
//    picture already elsewhere is left alone (each line run as built).
//   node tests/test_table_scryfall_agent.js
const fs = require("fs");
const path = require("path");
const { buildSave } = require("./golden/table-run");
const load = require("./lua/deckcheck-run");

const SRC = process.env.MTG_TABLE_JSON || path.join(process.env.USERPROFILE || process.env.HOME || "", "Documents", "My Games", "Tabletop Simulator", "Mods", "Workshop", "2296042369.json");
const save = buildSave();
const src = JSON.parse(fs.readFileSync(SRC, "utf8"));
let failed = 0, passed = 0;
const ok = (name, cond, why) => { if (cond) { passed++; console.log(`ok   ${name}`); } else { failed++; console.log(`FAIL ${name}${why !== undefined ? `: ${String(why).slice(0, 600)}` : ""}`); } };
function* allObjects(list) { for (const o of list || []) { yield o; yield* allObjects(o.ContainedObjects); yield* allObjects(Object.values(o.States || {})); } }
const tool = (s) => [...allObjects(s.ObjectStates)].find((o) => typeof o.LuaScript === "string" && /get deck data/i.test(o.Nickname || "") && o.LuaScript.includes("fixText("));
const count = (s, needle) => s.split(needle).length - 1;

// ───────── every ask goes through scryfallGet ─────────
function asksChecked(name, before, after) {
  const asks = count(before, "WebRequest.get(");
  ok(`${name}: the Workshop script asked with WebRequest.get (the precondition)`, asks > 0, asks);
  ok(`${name}: no WebRequest.get left`, count(after, "WebRequest.get(") === 0, after.split("\n").filter((l) => l.includes("WebRequest.get(")).slice(0, 3).join(" | "));
  ok(`${name}: each of its ${asks} asks is a scryfallGet now`, count(after, "scryfallGet(") - count(after, "function scryfallGet(") === asks, `${count(after, "scryfallGet(")} calls`);
  ok(`${name}: scryfallGet defined once`, count(after, "function scryfallGet(") === 1, count(after, "function scryfallGet("));
}
asksChecked("Global", src.LuaScript, save.LuaScript);
// The "get deck data" tool lies in the "Pie's MTG Enablers" bag, which the engine copy removes (the profile's remove
// list, a user request of 2026-10-18): make-engine-copy.js 7b patches it before that, so it is only on a table should
// the bag ever stay. Then it must be patched too; while it is removed, its absence is checked for that reason.
{
  const before = tool(src), after = tool(save);
  ok("get deck data: in the Workshop table (the precondition)", before !== undefined);
  if (after !== undefined) asksChecked("get deck data", before.LuaScript, after.LuaScript);
  else {
    const PROFILE = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "tools", "profiles", "2296042369.json"), "utf8"));
    const bag = src.ObjectStates.find((o) => [...allObjects([o])].includes(before));
    ok("get deck data: not on the engine table because its bag is on the profile's remove list", bag && (PROFILE.remove || []).includes(bag.GUID), bag && bag.GUID);
  }
}

// ───────── scryfallGet itself, run ─────────
{
  const g = save.LuaScript;
  const line = (start) => { const at = g.indexOf(start); return at < 0 ? "" : g.slice(at, g.indexOf("\n", at) < 0 ? g.length : g.indexOf("\n", at)); };
  const dc = load();
  dc.lua(`${line("SCRYFALL_HEADERS =")}\n${line("function scryfallGet(")}
    __asked = {}
    WebRequest = { custom = function(url, method, download, body, headers, cb) __asked = { url = url, method = method, download = download, ua = headers and headers["User-Agent"], cb = cb } cb({ text = "answer" }) return "req" end }
    __got = nil
    __ret = scryfallGet("https://api.scryfall.com/cards/named?exact=Sol%20Ring", function(w) __got = w.text end)
    return "ok"`, "=scryfallGet");
  const asked = JSON.parse(dc.lua("return JSON.encode({ url = __asked.url, method = __asked.method, download = __asked.download, ua = __asked.ua, got = __got, ret = __ret })"));
  ok("scryfallGet: asks the url with GET", asked.url === "https://api.scryfall.com/cards/named?exact=Sol%20Ring" && asked.method === "GET" && asked.download === true, JSON.stringify(asked));
  ok("scryfallGet: a named User-Agent, not TTS's default", typeof asked.ua === "string" && /^[A-Za-z][\w.-]*\/\d/.test(asked.ua) && !/unity/i.test(asked.ua), asked.ua);
  ok("scryfallGet: the answer reaches the caller's function, the request is returned", asked.got === "answer" && asked.ret === "req", JSON.stringify(asked));
}

// ───────── Global's pictures ─────────
{
  const g = save.LuaScript;
  const reads = g.split("\n").filter((l) => /image_uris\.large:gsub\('%\?\.\*',''\)/.test(l) && !/^\s*--/.test(l));
  const srcReads = src.LuaScript.split("\n").filter((l) => /image_uris\.large:gsub\('%\?\.\*',''\)/.test(l) && !/^\s*--/.test(l));
  ok("pictures: Global reads Scryfall pictures (the precondition), as many lines as the Workshop's", reads.length > 0 && reads.length === srcReads.length, `${reads.length} / ${srcReads.length}`);
  const dc = load();
  const json = { image_uris: { large: "https://cards.scryfall.io/large/front/a/b/abc.jpg?1700000000" },
    card_faces: [{ image_uris: { large: "https://cards.scryfall.io/large/front/c/d/cd.jpg?1" } }, { image_uris: { large: "https://cards.scryfall.io/large/back/c/d/cd.jpg?1" } }] };
  const elsewhere = { image_uris: { large: "https://example.org/x.jpg?9" }, card_faces: [{ image_uris: { large: "https://example.org/f.jpg" } }, { image_uris: { large: "https://example.org/b.jpg" } }] };
  for (const l of reads) {
    // (each line as built, its left side whatever it assigns: run the right side on a hand-made card)
    const at = l.indexOf("=");
    const rhs = l.slice(at + 1).trim();
    dc.str("__j", JSON.stringify(json));
    dc.str("__e", JSON.stringify(elsewhere));
    let got, other;
    try {
      got = dc.lua(`local json = JSON.decode(__j) return (${rhs})`, "=pic");
      other = dc.lua(`local json = JSON.decode(__e) return (${rhs})`, "=pic2");
    } catch (e) { got = `threw: ${e.message}`; }
    ok(`pictures: ${rhs.slice(0, 70)} -> img.klrmngr.com, no query`, /^https:\/\/img\.klrmngr\.com\/large\/(front|back)\/\w\/\w\/\w+\.jpg$/.test(got || ""), got);
    ok(`pictures: ${rhs.slice(0, 70)} leaves another host alone`, /^https:\/\/example\.org\/\w+\.jpg$/.test(other || ""), other);
  }
}

console.log(failed ? `FAILED: ${failed} failed, ${passed} passed` : `PASSED: ${passed} passed, 0 failed`);
process.exit(failed ? 1 : 0);
