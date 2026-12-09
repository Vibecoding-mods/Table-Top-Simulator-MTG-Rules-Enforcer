// tools/bracket-links.lua, headless (docs/bracket-links-spec.md): Moxfield links, the Moxfield v3 and Archidekt /small/
// answers -> the bracket tag, reading it back, the label beside the commander and the Moxfield v3 board entries. Runs
// on fengari with TTS's JSON and pattern limits, after tools/deckcheck.lua (which it builds on).
// Every answer here is hand-made (field names as the live endpoints use them, 2026-12-08): never a recorded response.
//   node tests/test_bracket_links.js
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const load = require("./lua/deckcheck-run");

const LUA_FILE = process.env.BRACKET_LUA || path.join(__dirname, "..", "tools", "bracket-links.lua");
const dc = load();
dc.lua(fs.readFileSync(LUA_FILE, "utf8"), "=bracket-links");

let failed = 0, n = 0;
function check(name, fn) {
  n++;
  let why = null;
  try { why = fn(); } catch (e) { why = `threw: ${e.message.split("\n")[0]}`; }
  if (why === true || why === undefined) console.log(`ok   ${name}`);
  else { failed++; console.log(`FAIL ${name}: ${why}`); }
}
const canon = (v) => JSON.stringify(v, (k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((key) => [key, x[key]])) : x));
const eq = (got, want) => canon(got) === canon(want) ? true : `got ${canon(got)}, want ${canon(want)}`;
// a JS value through TTS's JSON decoder (null -> nil, as TTS does), into a Lua expression
const withJson = (expr, obj) => { dc.str("__in", JSON.stringify(obj)); return dc.enc(expr.replace("$J", "JSON.decode(__in)")); };
const mox = (obj, id = "AbC-d_9") => withJson(`bracketLinkFromMoxfield("${id}", $J)`, obj);
const arch = (obj, id = "1585124") => withJson(`bracketLinkFromArchidekt("${id}", $J)`, obj);
const tag = (lua) => dc.enc(`bracketLinkTag(${lua})`);
const label = (lua) => dc.enc(`bracketLinkLabel(${lua})`);
const read = (s) => { dc.str("__notes", s); return dc.enc("bracketLinkReadTag(__notes)"); };
const both = (s) => { dc.str("__notes", s); return dc.enc("(function() local l, s = deckLinkLabel(__notes) if l == nil then return nil end return { l, s } end)()"); };
const ID = "AbC-d_9";

// ───────── bracketLinkMoxfieldId ─────────
for (const u of [
  `https://moxfield.com/decks/${ID}`, `https://www.moxfield.com/decks/${ID}`, `https://www.moxfield.com/decks/${ID}/`,
  `https://www.moxfield.com/decks/${ID}?tab=stats`, `https://moxfield.com/decks/${ID}#x`, `https://www.moxfield.com/decks/${ID}/primer`,
  `HTTPS://WWW.MOXFIELD.COM/decks/${ID}`, `moxfield.com/decks/${ID}`, `<https://moxfield.com/decks/${ID}>`,
]) check(`moxfield link accepted: ${u}`, () => { dc.str("__u", u); return eq(dc.enc("bracketLinkMoxfieldId(__u)"), ID); });
for (const u of ["https://moxfield.com/decks/", "https://moxfield.com/decks/a.b", "https://moxfield.com/decks/a%20b", "https://moxfield.com/users/x",
  "https://archidekt.com/decks/123", `https://moxfield.com/decks/${"a".repeat(65)}`, "", "https://moxfield.com/decks/x'..y"]) {
  check(`moxfield link rejected: ${JSON.stringify(u.slice(0, 60))}`, () => { dc.str("__u", u); return eq(dc.enc("bracketLinkMoxfieldId(__u)"), null); });
}
check("moxfield link: nil and a number rejected", () => eq([dc.enc("bracketLinkMoxfieldId(nil)"), dc.enc("bracketLinkMoxfieldId(42)")], [null, null]));
check("moxfield link: long junk, no 'pattern too complex'", () => { dc.str("__u", "https://moxfield.com/decks/" + "x".repeat(1900) + "!"); return eq(dc.enc("bracketLinkMoxfieldId(__u)"), null); });

// ───────── bracketLinkFromMoxfield ─────────
check("moxfield: owner's bracket and the estimate", () => eq(mox({ userBracket: 3, bracket: 3, autoBracket: 4, ignoreBrackets: false }), { source: "moxfield", id: ID, bracket: 3, auto: 4 }));
check("moxfield: no userBracket and bracket equal to the estimate: estimate only", () => eq(mox({ bracket: 4, autoBracket: 4, ignoreBrackets: false }), { source: "moxfield", id: ID, auto: 4 }));
check("moxfield: no userBracket field but bracket differs from the estimate: the owner's", () => eq(mox({ bracket: 2, autoBracket: 4 }), { source: "moxfield", id: ID, bracket: 2, auto: 4 }));
check("moxfield: userBracket null and bracket differs: not the owner's (null is a missing field in TTS too)", () => eq(mox({ userBracket: null, bracket: 2, autoBracket: 4 }), { source: "moxfield", id: ID, bracket: 2, auto: 4 }));
check("moxfield: ignoreBrackets: nothing but ignore", () => eq(mox({ userBracket: 3, bracket: 3, autoBracket: 4, ignoreBrackets: true }), { source: "moxfield", id: ID, ignore: true }));
check("moxfield: no bracket fields at all (a v2 answer)", () => eq(mox({ name: "x" }), { source: "moxfield", id: ID }));
check("moxfield: a userBracket that is there but not 1-5 is not replaced by bracket (only a missing one is)", () => eq(mox({ userBracket: 6, bracket: 2, autoBracket: 4 }), { source: "moxfield", id: ID, auto: 4 }));
check("moxfield: out-of-range and non-whole brackets read as missing", () => eq(mox({ userBracket: 6, autoBracket: 2.5, bracket: 0 }), { source: "moxfield", id: ID }));
check("moxfield: whole-number floats (TTS JSON gives 3.0)", () => eq(dc.enc('bracketLinkFromMoxfield("x1", { userBracket = 3.0, autoBracket = 4.0 })'), { source: "moxfield", id: "x1", bracket: 3, auto: 4 }));
check("moxfield: a bad id or no answer: nil", () => eq([mox({ userBracket: 3 }, "a b"), dc.enc('bracketLinkFromMoxfield("x1", nil)'), dc.enc('bracketLinkFromMoxfield("x1", "text")')], [null, null, null]));

// ───────── bracketLinkFromArchidekt ─────────
check("archidekt: edhBracket", () => eq(arch({ id: 1585124, name: "x", edhBracket: 3 }), { source: "archidekt", id: "1585124", bracket: 3 }));
check("archidekt: edhBracket null: no bracket", () => eq(arch({ id: 1585124, name: "x", edhBracket: null }), { source: "archidekt", id: "1585124" }));
check("archidekt: no answer (the /small/ request failed): nil", () => eq([dc.enc('bracketLinkFromArchidekt("1", nil)'), arch({ edhBracket: 3 }, "1/2")], [null, null]));

// ───────── bracketLinkTag ─────────
check("tag: moxfield, owner's and estimate", () => eq(tag(`{ source = "moxfield", id = "${ID}", bracket = 3, auto = 4 }`), `[bracket] src=moxfield id=${ID} bracket=3 auto=4`));
check("tag: moxfield, estimate only", () => eq(tag(`{ source = "moxfield", id = "${ID}", auto = 4 }`), `[bracket] src=moxfield id=${ID} auto=4`));
check("tag: moxfield, brackets turned off", () => eq(tag(`{ source = "moxfield", id = "${ID}", bracket = 3, ignore = true }`), `[bracket] src=moxfield id=${ID} ignore=1`));
check("tag: archidekt", () => eq(tag('{ source = "archidekt", id = "1585124", bracket = 3 }'), "[bracket] src=archidekt id=1585124 bracket=3"));
check("tag: archidekt, none set", () => eq(tag('{ source = "archidekt", id = "1585124" }'), "[bracket] src=archidekt id=1585124"));
check("tag: from the decoded answers", () => eq([withJson('bracketLinkTag(bracketLinkFromMoxfield("m1", $J))', { userBracket: 5, bracket: 5, autoBracket: 4, ignoreBrackets: false }),
  withJson('bracketLinkTag(bracketLinkFromArchidekt("77", $J))', { edhBracket: 2 })], ["[bracket] src=moxfield id=m1 bracket=5 auto=4", "[bracket] src=archidekt id=77 bracket=2"]));
check("tag: unknown source, bad id or nothing: nil", () => eq([tag('{ source = "deckcheck", id = "x" }'), tag('{ source = "moxfield", id = "a b" }'), tag('{ source = "moxfield" }'), tag("nil")], [null, null, null, null]));
check("tag: a line break can't get in through the id", () => eq(tag('{ source = "moxfield", id = "x\\n[deckcheck] id=y bracket=1" }'), null));

// ───────── bracketLinkReadTag ─────────
check("read: the tag alone", () => eq(read(`[bracket] src=moxfield id=${ID} bracket=3 auto=4`), { source: "moxfield", id: ID, bracket: 3, auto: 4 }));
check("read: round trip", () => eq(dc.enc(`bracketLinkReadTag(bracketLinkTag({ source = "archidekt", id = "9", bracket = 1 }))`), { source: "archidekt", id: "9", bracket: 1 }));
check("read: among other lines, CRLF, leading spaces", () => eq(read(`notes\r\n  [bracket] src=archidekt id=12 bracket=4\r\nmore`), { source: "archidekt", id: "12", bracket: 4 }));
check("read: ignore", () => eq(read(`[bracket] src=moxfield id=${ID} ignore=1`), { source: "moxfield", id: ID, ignore: true }));
check("read: no source, unknown source or no id: no tag", () => eq([read(`[bracket] id=${ID} bracket=3`), read(`[bracket] src=evil id=${ID} bracket=3`), read("[bracket] src=moxfield bracket=3")], [null, null, null]));
check("read: CRLF after the id and after ignore=1 (not only after a number, which tonumber forgives)", () => eq([read("[bracket] src=archidekt id=12\r\nx"), read(`[bracket] src=moxfield id=${ID} ignore=1\r\n`)], [{ source: "archidekt", id: "12" }, { source: "moxfield", id: ID, ignore: true }]));
check("read: leading tabs and spaces mixed", () => eq(read("x\n\t \t[bracket] src=archidekt id=3 bracket=2"), { source: "archidekt", id: "3", bracket: 2 }));
check("read: a line of only spaces, then the tag", () => eq(read(" ".repeat(5000) + "\n[bracket] src=archidekt id=4"), { source: "archidekt", id: "4" }));
check("read: the tag must start its line", () => eq(read(`x [bracket] src=moxfield id=${ID} bracket=3`), null));
check("read: junk values ignored", () => eq(read(`[bracket] src=moxfield id=${ID} bracket=9 auto=x ignore=yes foo=bar`), { source: "moxfield", id: ID }));
check("read: the first tag wins", () => eq(read("[bracket] src=archidekt id=1 bracket=1\n[bracket] src=archidekt id=2 bracket=5").id, "1"));
check("read: nothing", () => eq([read(""), read("plain notes"), dc.enc("bracketLinkReadTag(nil)")], [null, null, null]));
check("read: a long line before the tag", () => eq(read("z".repeat(6000) + "\n[bracket] src=archidekt id=5"), { source: "archidekt", id: "5" }));

// ───────── bracketLinkLabel ─────────
check("label: Moxfield, owner's equals the estimate", () => eq(label('{ source = "moxfield", id = "x", bracket = 3, auto = 3 }'), "Bracket 3 (Moxfield)"));
check("label: Moxfield, owner's only", () => eq(label('{ source = "moxfield", id = "x", bracket = 3 }'), "Bracket 3 (Moxfield)"));
check("label: Moxfield, they differ", () => eq(label('{ source = "moxfield", id = "x", bracket = 3, auto = 4 }'), "Bracket 3, Moxfield estimates 4"));
check("label: Moxfield, estimate only", () => eq(label('{ source = "moxfield", id = "x", auto = 4 }'), "Bracket 4 (Moxfield estimate)"));
check("label: Moxfield, nothing", () => eq(label('{ source = "moxfield", id = "x" }'), "No bracket set (Moxfield)"));
check("label: Moxfield, brackets turned off: no label", () => eq(label('{ source = "moxfield", id = "x", bracket = 3, auto = 4, ignore = true }'), null));
check("label: Archidekt", () => eq(label('{ source = "archidekt", id = "1", bracket = 3 }'), "Bracket 3 (Archidekt)"));
check("label: Archidekt, none set", () => eq(label('{ source = "archidekt", id = "1" }'), "No bracket set (Archidekt)"));
check("label: unknown source or nothing: nil", () => eq([label('{ source = "deckcheck", bracket = 3 }'), label("nil"), label("{}")], [null, null, null]));
check("label: plain ASCII, every case", () => {
  const all = [];
  for (const s of ["moxfield", "archidekt"]) for (const b of ["nil", 1, 2, 3, 4, 5]) for (const a of ["nil", 1, 5]) all.push(label(`{ source = "${s}", id = "x", bracket = ${b}, auto = ${a} }`));
  return eq(all.filter((x) => typeof x !== "string" || /[^\x20-\x7e]/.test(x)), []);
});

// ───────── deckLinkLabel (the renderer's reader) ─────────
check("both: a Moxfield tag", () => eq(both(`imported\n[bracket] src=moxfield id=${ID} bracket=3 auto=4`), ["Bracket 3, Moxfield estimates 4", "moxfield"]));
check("both: an Archidekt tag", () => eq(both("[bracket] src=archidekt id=1"), ["No bracket set (Archidekt)", "archidekt"]));
check("both: a DeckCheck tag keeps DeckCheck's label, unchanged", () => eq(both("[deckcheck] id=abc bracket=3 threat=54/96"), ["Bracket 3 | Threat 54 (32-51)", "deckcheck"]));
check("both: DeckCheck wins over a bracket tag", () => eq(both("[bracket] src=archidekt id=1 bracket=2\n[deckcheck] id=abc bracket=3 threat=54/96"), ["Bracket 3 | Threat 54 (32-51)", "deckcheck"]));
check("both: brackets turned off: nothing", () => eq(both(`[bracket] src=moxfield id=${ID} ignore=1`), null));
check("both: no tag, or no notes", () => eq([both("just notes"), both(""), dc.enc("deckLinkLabel(nil)")], [null, null, null]));
check("tooltip: one per source, all different, ASCII", () => {
  const t = ["deckcheck", "moxfield", "archidekt"].map((s) => dc.enc(`bracketLinkTooltip("${s}")`));
  if (new Set(t).size !== 3) return "two sources share a tooltip";
  if (!/DeckCheck/.test(t[0]) || !/Moxfield/.test(t[1]) || !/Archidekt/.test(t[2])) return `wrong site named: ${t.join(" / ")}`;
  return t.every((x) => !/[^\x20-\x7e]/.test(x)) || "non-ASCII";
});

// ───────── bracketLinkMoxfieldEntries (the v3 boards) ─────────
const card = (id, name, quantity) => ({ quantity, boardType: "mainboard", card: { scryfall_id: `00000000-0000-4000-8000-0000000000${id}`, name } });
const V3 = { name: "Hand-made v3 deck", userBracket: 3, bracket: 3, autoBracket: 4, ignoreBrackets: false, boards: {
  commanders: { count: 1, cards: { k1: card("c1", "Thrasios, Triton Hero", 1) } },
  companions: { count: 0, cards: {} },
  mainboard: { count: 4, cards: { k2: card("a1", "Plains", 3), k3: card("a2", "Sol Ring", 1) } },
  sideboard: { count: 1, cards: { k4: card("s1", "Sideboard Card", 1) } },
  maybeboard: { count: 1, cards: { k5: card("m1", "Maybe Card", 1) } },
} };
const entries = (obj) => withJson("bracketLinkMoxfieldEntries($J)", obj);
check("v3 entries: commanders first, each card quantity times, no side/maybe board", () => {
  const e = entries(V3);
  if (!Array.isArray(e)) return `got ${canon(e)}`;
  return eq([e.length, e[0].name, e.filter((x) => x.name === "Plains").length, e.some((x) => /Sideboard|Maybe/.test(x.name))], [5, "Thrasios, Triton Hero", 3, false]);
});
check("v3 entries: uuid and name", () => eq(entries(V3)[0], { uuid: "00000000-0000-4000-8000-0000000000c1", name: "Thrasios, Triton Hero" }));
check("v3 entries: a companion is kept", () => { const d = JSON.parse(JSON.stringify(V3)); d.boards.companions.cards.k9 = card("d1", "Lurrus", 1); return eq(entries(d).map((x) => x.name).includes("Lurrus"), true); });
check("v3 entries: no boards (a v2 answer, or junk): nil", () => eq([entries({ name: "x", mainboard: {} }), dc.enc("bracketLinkMoxfieldEntries(nil)")], [null, null]));
check("v3 entries: no scryfall_id or quantity 0 left out, missing quantity is one", () => {
  const d = JSON.parse(JSON.stringify(V3));
  delete d.boards.mainboard.cards.k2.card.scryfall_id;
  d.boards.commanders.cards.k1.quantity = 0;
  delete d.boards.mainboard.cards.k3.quantity;
  return eq(entries(d).map((x) => x.name), ["Sol Ring"]);
});
check("v3 entries: no name, 'Card'", () => { const d = JSON.parse(JSON.stringify(V3)); delete d.boards.commanders.cards.k1.card.name; return eq(entries(d)[0].name, "Card"); });
check("v3 entries: more than 250 cards: nil (refused, not spawned)", () => { const d = JSON.parse(JSON.stringify(V3)); d.boards.mainboard.cards.k2.quantity = 100000; return eq(entries(d), null); });
check("v3 entries: 250 cards exactly: kept", () => { const d = JSON.parse(JSON.stringify(V3)); d.boards.mainboard.cards.k2.quantity = 248; return eq(entries(d).length, 250); });

// ───────── the site's bracket for the bridge, and the host PC's beside it (docs/bracket-engine-spec.md §5) ─────────
const site = (s) => { dc.str("__notes", s); return dc.enc("deckLinkSite(__notes)"); };
check("site: Moxfield's owner's bracket", () => eq(site(`[bracket] src=moxfield id=${ID} bracket=3 auto=4`), { source: "Moxfield", bracket: 3 }));
check("site: Moxfield with no owner's: its estimate", () => eq(site(`[bracket] src=moxfield id=${ID} auto=4`), { source: "Moxfield", bracket: 4 }));
check("site: Archidekt's", () => eq(site("[bracket] src=archidekt id=77 bracket=2"), { source: "Archidekt", bracket: 2 }));
check("site: DeckCheck's wins over a bracket tag (the label's order)", () => eq(site("[bracket] src=archidekt id=77 bracket=2\n[deckcheck] id=bDeck3 bracket=3 threat=40/96"), { source: "DeckCheck", bracket: 3 }));
check("site: DeckCheck with a threat but no bracket: none (its label still wins)", () => eq(site("[bracket] src=archidekt id=77 bracket=2\n[deckcheck] id=bDeck3 threat=40/96"), null));
check("site: none set, brackets off, no tag, junk: none", () => eq([site("[bracket] src=archidekt id=77"), site(`[bracket] src=moxfield id=${ID} bracket=3 ignore=1`), site("just notes"), site("")], [null, null, null, null]));
const pcLabel = (a, b) => dc.enc(`bracketPcLabel(${a === null ? "nil" : JSON.stringify(a)}, ${b === null ? "nil" : JSON.stringify(b)})`);
check("PC label: after the site's", () => eq(pcLabel("Bracket 3 (Moxfield)", "PC 3"), "Bracket 3 (Moxfield) | PC 3"));
check("PC label: after DeckCheck's, flagged", () => eq(pcLabel("Bracket 3 | Threat 54 (32-51)", "PC 4 !"), "Bracket 3 | Threat 54 (32-51) | PC 4 !"));
check("PC label: alone with no site label", () => eq([pcLabel(null, "PC 3"), pcLabel("", "PC 3")], ["PC 3", "PC 3"]));
check("PC label: none: the site's alone (or nothing)", () => eq([pcLabel("Bracket 3 (Archidekt)", null), pcLabel("Bracket 3 (Archidekt)", ""), pcLabel(null, null)], ["Bracket 3 (Archidekt)", "Bracket 3 (Archidekt)", null]));
const pcTip = (a, b) => dc.enc(`bracketPcTip(${a === null ? "nil" : JSON.stringify(a)}, ${b === null ? "nil" : JSON.stringify(b)})`);
check("PC hover: the site's, a blank line, the PC's; either alone", () => eq([pcTip("site", "pc"), pcTip(null, "pc"), pcTip("site", null), pcTip("site", "")], ["site\n\npc", "pc", "site", "site"]));
check("ASCII: printable bytes and line breaks kept, any other byte a '?'", () => { dc.str("__s", "PC 3\n- Æther\tx"); return eq(dc.enc("bracketAscii(__s)"), "PC 3\n- ??ther?x"); });
check("ASCII: not a string: empty", () => eq(dc.enc("bracketAscii(nil)"), ""));
check("hover: no claim that nothing is estimated (the host's PC now adds its bracket)", () => eq(["moxfield", "archidekt"].map((s) => /Nothing is estimated/.test(dc.enc(`bracketLinkTooltip("${s}")`))), [false, false]));

// ───────── MoonSharp traps (static) ─────────
const src = fs.readFileSync(LUA_FILE, "utf8");
check("no goto", () => !/\bgoto\b/.test(src.replace(/--[^\n]*/g, "")) || "goto found");
check("no TTS API calls", () => {
  const hit = src.replace(/--[^\n]*/g, "").match(/\b(WebRequest|broadcastToAll|printToAll|getObjectFromGUID|spawnObject\w*|Wait|JSON|UI|Player|self)\b\s*[.:(]/);
  return hit ? `uses ${hit[1]}` : true;
});
check("no main-chunk locals (Global's main chunk is near the 200-local limit)", () => {
  const top = src.split("\n").filter((l) => /^local\s/.test(l));
  return top.length === 0 || `top-level locals: ${top.join(" | ")}`;
});
check("no patterns: plain finds only", () => {
  const code = src.replace(/--[^\n]*/g, "");
  const hit = code.match(/string\.(match|gmatch|gsub)\b|:(match|gmatch|gsub|find)\(/);
  if (hit) return `uses ${hit[0]}`;
  const bad = code.split("\n").filter((l) => /string\.find\(/.test(l) && !/, true\)/.test(l));
  return bad.length === 0 || `a pattern find: ${bad[0].trim()}`;
});
check("no local without a value in a for-in body", () => {
  try { execFileSync(process.execPath, [path.join(__dirname, "test_moonsharp_loop_locals.js"), LUA_FILE], { encoding: "utf8" }); return true; }
  catch (e) { return String(e.stdout || e.message).trim().split("\n").slice(0, 3).join(" | "); }
});

console.log(failed ? `FAILED: ${failed} of ${n}` : `PASSED: ${n} of ${n} checks`);
process.exit(failed ? 1 : 0);
