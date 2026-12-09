// DeckCheck on the table (docs/deckcheck-spec.md, "Import" and "Bracket and threat level next to the commander"), on
// the fake TTS:
//  1. the Card Importer (its engine-copy script, tools/make-engine-copy.js step 7 + tools/deckcheck-import.lua) takes a
//     deckcheck.co link: ONE request to the /deck endpoint, the deck spawned commanders first under DeckCheck's name,
//     the tag in its GM notes; every error in plain words. The web answers come from the hand-made fixture
//     tests/golden/fixtures/deckcheck-deck.json, never a recorded DeckCheck response.
//  1b. Moxfield and Archidekt links (docs/bracket-links-spec.md, tools/bracket-links-import.lua): Moxfield read from
//     its v3 endpoint, one request, the bracket tag in the GM notes, the importer's own v2 reader when v3 fails;
//     Archidekt's bracket from the /small/ answer it already asked for. Hand-made answers.
//  2. Global (tools/engine-renderer.lua engineDeckCheckLabels / engineDeckCheckDraw): in engine mode with no game
//     running, each seated player whose deck on their library spot carries the tag gets the label beside their
//     commander zones; none without a tag; gone while a game runs and back after it; each seat its own. A Moxfield or
//     Archidekt bracket tag gets its own words and hover text in the same spot; DeckCheck's wins over it.
//  3. The PC bracket (docs/bracket-engine-spec.md §5): the decks sent carry the site's bracket (deckLinkSite); the
//     deck report's brackets put "| PC 3" after the site's label (or "PC 3" alone) while the deck is READY, gone when
//     it isn't (a report or the READY button pressed again); the hover text ASCII only; "mtg bracket" to the asker only.
//   node tests/test_table_deckcheck.js   (TABLE_SAVE=<save.json>: a given built table, tools/mutate-bracket-local.js)
const fs = require("fs");
const path = require("path");
const { simulate } = require("./lua/run-sim");
const { runImporter } = require("./lua/importer-run");
const { buildSave } = require("./golden/table-run");

const save = process.env.TABLE_SAVE ? JSON.parse(fs.readFileSync(process.env.TABLE_SAVE, "utf8")) : buildSave();
const FIX = JSON.parse(fs.readFileSync(path.join(__dirname, "golden", "fixtures", "deckcheck-deck.json"), "utf8"));
let failed = 0, passed = 0;
const ok = (name, cond, why) => { if (cond) { passed++; console.log(`ok   ${name}`); } else { failed++; console.log(`FAIL ${name}${why !== undefined ? `: ${String(why).slice(0, 600)}` : ""}`); } };
const DOT = "|";
const API = "https://deckcheck.co/api/external/deck?deck_id=";

// ───────── 1. the Card Importer ─────────
function* allObjects(list) { for (const o of list || []) { yield o; yield* allObjects(o.ContainedObjects); yield* allObjects(Object.values(o.States || {})); } }
const importer = [...allObjects(save.ObjectStates)].find((o) => typeof o.LuaScript === "string" && o.LuaScript.includes("function parseImporterChatArgs"));

const answer = (status, body) => ({ response_code: status, is_error: status >= 400, error: status >= 400 ? `HTTP/1.1 ${status}` : "", text: typeof body === "string" ? body : JSON.stringify(body) });
const dcUrl = (id) => `${API}${id}`;
const saidAll = (r) => (r.said || []).join(" | ");

ok("importer: the engine copy's Card Importer has the DeckCheck code", importer && importer.LuaScript.includes("function fetchDeckCheckDeck(") && importer.LuaScript.includes("function deckcheckEntries("));

{
  const id = "abcDEF_12";
  const r = runImporter(importer.LuaScript, `Importer deck https://deckcheck.co/app/deckview/${id}`, { [dcUrl(id)]: answer(200, FIX.partners) });
  ok("import: runs", !r.error, r.error);
  const dc = (r.requests || []).filter((u) => u.includes("deckcheck.co"));
  ok("import: one request to DeckCheck, to the /deck endpoint by id, no key", dc.length === 1 && dc[0] === dcUrl(id), JSON.stringify(dc));
  const deck = (r.decks || [])[0];
  ok("import: one deck of 100 cards", r.decks && r.decks.length === 1 && deck.n === 100, JSON.stringify(r.decks && r.decks.map((d) => d.n)));
  ok("import: named as on DeckCheck", deck && deck.desc === "Test Partners Pile", deck && deck.desc);
  ok("import: commanders first", deck && deck.names[0] === "Thrasios, Triton Hero" && deck.names[1] === "Tymna the Weaver", deck && deck.names.slice(0, 3).join(", "));
  ok("import: basic lands as many times as their quantity", deck && deck.names.filter((n) => n === "Plains").length === 40, deck && deck.names.filter((n) => n === "Plains").length);
  ok("import: the tag in the deck's GM notes", deck && deck.gm === `[deckcheck] id=${id} bracket=3 threat=54/96`, deck && deck.gm);
  ok("import: no error said", !/DeckCheck/.test(saidAll(r)) || /All 100 cards loaded/.test(saidAll(r)), saidAll(r));
}
{
  // every link kind, www., upper-case host, a query string and a trailing slash: the same id
  for (const link of ["https://www.deckcheck.co/app/decklist/Zz9-x/", "https://DeckCheck.co/app/builder/Zz9-x?tab=stats"]) {
    const r = runImporter(importer.LuaScript, `Scryfall deck ${link}`, { [dcUrl("Zz9-x")]: answer(200, FIX.standard) });
    ok(`import: ${link} reads the id`, r.requests && r.requests.filter((u) => u.includes("deckcheck.co")).join() === dcUrl("Zz9-x"), JSON.stringify(r.requests));
    ok(`import: ${link} non-Commander deck spawns, tag without bracket or threat`, r.decks && r.decks.length === 1 && r.decks[0].n === 28 && r.decks[0].gm === "[deckcheck] id=Zz9-x", JSON.stringify(r.decks && r.decks.map((d) => [d.n, d.gm])));
  }
}
{
  const cases = [
    [403, { error: "Deck is private" }, /That DeckCheck deck is private: make it public or unlisted on DeckCheck and try again\./],
    [404, { error: "Deck not found" }, /DeckCheck has no deck at that link/],
    [429, { error: "Too many requests" }, /DeckCheck is busy/],
    [500, { error: "Internal" }, /DeckCheck had a problem on its side/],
    [400, { error: "Bad deck_id" }, /doesn't look like a DeckCheck deck link/],
  ];
  for (const [status, body, want] of cases) {
    const r = runImporter(importer.LuaScript, "Importer deck https://deckcheck.co/app/deckview/Err1", { [dcUrl("Err1")]: answer(status, body) });
    ok(`import error ${status}: said in plain words, nothing spawned, one request`, want.test(saidAll(r)) && r.decks.length === 0 && r.requests.filter((u) => u.includes("deckcheck.co")).length === 1, saidAll(r));
  }
  // the status only in the error text (no response_code), as UnityWebRequest can give it
  const r1 = runImporter(importer.LuaScript, "Importer deck https://deckcheck.co/app/deckview/Err2", { [dcUrl("Err2")]: { is_error: true, error: "HTTP/1.1 403 Forbidden", text: "" } });
  ok("import error: the status read from 'HTTP/1.1 403 Forbidden'", /is private/.test(saidAll(r1)), saidAll(r1));
  const r2 = runImporter(importer.LuaScript, "Importer deck https://deckcheck.co/app/deckview/Err3", {});
  ok("import error: no answer -> couldn't reach DeckCheck, nothing spawned", /Couldn't reach DeckCheck/.test(saidAll(r2)) && r2.decks.length === 0, saidAll(r2));
  const r3 = runImporter(importer.LuaScript, "Importer deck https://deckcheck.co/app/home", {});
  ok("import error: a deckcheck.co link that isn't a deck: said, and no request", /doesn't look like a DeckCheck deck link/.test(saidAll(r3)) && r3.requests.filter((u) => u.includes("deckcheck.co")).length === 0, saidAll(r3) + " " + JSON.stringify(r3.requests));
  const r4 = runImporter(importer.LuaScript, "Importer deck https://deckcheck.co/app/deckview/Err4", { [dcUrl("Err4")]: answer(200, "<!DOCTYPE html><html></html>") });
  ok("import error: a 200 that isn't JSON: said, nothing spawned", /DeckCheck had a problem on its side/.test(saidAll(r4)) && r4.decks.length === 0, saidAll(r4));
  const huge = JSON.parse(JSON.stringify(FIX.standard));
  huge.boards.mainboard.cards["dc-s2"].quantity = 100000;
  const r5 = runImporter(importer.LuaScript, "Importer deck https://deckcheck.co/app/deckview/Err5", { [dcUrl("Err5")]: answer(200, huge) });
  ok("import error: an answer with too many cards is refused", /importer takes at most 250/.test(saidAll(r5)) && r5.decks.length === 0, saidAll(r5));
}
// ───────── 1b. Moxfield and Archidekt brackets (docs/bracket-links-spec.md), hand-made answers ─────────
const MOX_V3 = "https://api2.moxfield.com/v3/decks/all/";
const MOX_V2 = (id) => `https://api2.moxfield.com/v2/decks/all/${id}/`;
const mcard = (id, name, quantity) => ({ quantity, card: { scryfall_id: `00000000-0000-4000-8000-0000000000${id}`, name } });
const moxV3 = (extra = {}) => ({ name: "Mox Pile", boards: {
  commanders: { count: 1, cards: { a: mcard("c1", "Thrasios, Triton Hero", 1) } },
  companions: { count: 0, cards: {} },
  mainboard: { count: 3, cards: { b: mcard("a5", "Plains", 3) } },
  sideboard: { count: 1, cards: { s: mcard("a6", "Sideboard Card", 1) } } }, ...extra });
// (the deck-site requests only: the importer then asks its own card index for the spawn)
const deckAsks = (r) => (r.requests || []).filter((u) => /moxfield\.com|archidekt\.com|deckcheck\.co/.test(u));
const moxV2 = { name: "Mox Pile v2", commanders: { a: mcard("c1", "Thrasios, Triton Hero", 1) }, mainboard: { b: mcard("a5", "Plains", 3) } };
{
  const r = runImporter(importer.LuaScript, "Importer deck https://www.moxfield.com/decks/abc123", { [MOX_V3 + "abc123"]: answer(200, moxV3({ userBracket: 3, bracket: 3, autoBracket: 4, ignoreBrackets: false })) });
  ok("moxfield: runs", !r.error, r.error);
  ok("moxfield: ONE request, to the v3 deck endpoint by id, no DeckCheck request", r.requests && deckAsks(r).join() === MOX_V3 + "abc123", JSON.stringify(r.requests));
  const h = (r.headers || {})[MOX_V3 + "abc123"] || {};
  ok("moxfield: asked with the importer's own User-Agent and Moxfield's Referer, as v2 was", /^TTS-MTG-Card-Importer\//.test(h["User-Agent"] || "") && h.Referer === "https://www.moxfield.com/" && h.Accept === "application/json", JSON.stringify(h));
  const d = (r.decks || [])[0];
  ok("moxfield: the deck spawns from v3, commanders first, no sideboard", r.decks && r.decks.length === 1 && d.n === 4 && d.names[0] === "Thrasios, Triton Hero" && !d.names.includes("Sideboard Card") && d.desc === "Mox Pile", JSON.stringify(r.decks));
  ok("moxfield: the bracket tag in its GM notes", d && d.gm === "[bracket] src=moxfield id=abc123 bracket=3 auto=4", d && d.gm);
}
{
  const r = runImporter(importer.LuaScript, "Importer deck https://moxfield.com/decks/abc123/", { [MOX_V3 + "abc123"]: answer(200, moxV3({ bracket: 4, autoBracket: 4, ignoreBrackets: false })) });
  ok("moxfield: no owner's bracket: Moxfield's estimate only", r.decks && r.decks[0] && r.decks[0].gm === "[bracket] src=moxfield id=abc123 auto=4", JSON.stringify(r.decks && r.decks.map((x) => x.gm)));
  const r2 = runImporter(importer.LuaScript, "Importer deck https://moxfield.com/decks/abc123", { [MOX_V3 + "abc123"]: answer(200, moxV3({ userBracket: 3, bracket: 3, autoBracket: 4, ignoreBrackets: true })) });
  ok("moxfield: brackets turned off by the owner: the tag says so (no label)", r2.decks && r2.decks[0] && r2.decks[0].gm === "[bracket] src=moxfield id=abc123 ignore=1", JSON.stringify(r2.decks && r2.decks.map((x) => x.gm)));
}
{
  // v3 fails, or answers with no boards: the importer's own v2 reader, as before (no tag); the import never fails for it
  for (const [why, v3] of [["v3 404", answer(404, { title: "Not Found", status: 404 })], ["v3 no answer", undefined], ["v3 has no boards", answer(200, { name: "x", userBracket: 3 })], ["v3 not JSON", answer(200, "<html></html>")], ["v3 boards with no cards", answer(200, { name: "x", userBracket: 3, boards: { commanders: { cards: {} }, mainboard: { cards: {} } } })], ["v3 503 with a deck-shaped body", answer(503, moxV3({ userBracket: 3 }))]]) {
    const answers = { [MOX_V2("abc123")]: answer(200, moxV2) };
    if (v3) answers[MOX_V3 + "abc123"] = v3;
    const r = runImporter(importer.LuaScript, "Importer deck https://www.moxfield.com/decks/abc123", answers);
    ok(`moxfield fallback (${why}): v3 then v2, the deck spawns from v2 with no GM notes`, !r.error && deckAsks(r).join() === `${MOX_V3}abc123,${MOX_V2("abc123")}` && r.decks.length === 1 && r.decks[0].n === 4 && r.decks[0].gm === "" && r.decks[0].desc === "Mox Pile v2", (r.error || "") + JSON.stringify(r.requests) + JSON.stringify(r.decks && r.decks.map((x) => [x.n, x.gm, x.desc])));
  }
  const r = runImporter(importer.LuaScript, "Importer deck https://www.moxfield.com/decks/abc123", {});
  ok("moxfield fallback: both fail: the importer's own words, nothing spawned", r.decks.length === 0 && /Moxfield failed/.test(saidAll(r)), saidAll(r));
  const big = moxV3({ userBracket: 3 });
  big.boards.mainboard.cards.b.quantity = 100000;
  const r2 = runImporter(importer.LuaScript, "Importer deck https://www.moxfield.com/decks/abc123", { [MOX_V3 + "abc123"]: answer(200, big) });
  ok("moxfield: a v3 answer of more than 250 cards is not spawned from v3", !r2.decks.some((x) => x.n > 250) && r2.requests.includes(MOX_V2("abc123")), JSON.stringify(r2.requests));
}
{
  const ARCH = (id, what) => `https://archidekt.com/api/decks/${id}/${what}/`;
  const rows = { cards: [
    { quantity: 1, card: { uid: "00000000-0000-4000-8000-0000000000c1", oracleCard: { name: "Thrasios, Triton Hero", text: "", types: ["Creature"], cmc: 2 } } },
    { quantity: 2, card: { uid: "00000000-0000-4000-8000-0000000000a5", oracleCard: { name: "Plains", text: "", types: ["Land"], cmc: 0 } } }] };
  const run = (small) => runImporter(importer.LuaScript, "Importer deck https://archidekt.com/decks/1585124/test_deck", { [ARCH(1585124, "cards")]: answer(200, rows), ...(small ? { [ARCH(1585124, "small")]: small } : {}) });
  const r = run(answer(200, { id: 1585124, name: "Arch Pile", edhBracket: 3 }));
  ok("archidekt: runs, the same two requests as before (no new one)", !r.error && deckAsks(r).length === 2 && r.requests.includes(ARCH(1585124, "small")) && r.requests.includes(ARCH(1585124, "cards")), (r.error || "") + JSON.stringify(r.requests));
  ok("archidekt: the owner's bracket in the deck's GM notes", r.decks && r.decks.length === 1 && r.decks[0].n === 3 && r.decks[0].desc === "Arch Pile" && r.decks[0].gm === "[bracket] src=archidekt id=1585124 bracket=3", JSON.stringify(r.decks && r.decks.map((x) => [x.n, x.desc, x.gm])));
  const r2 = run(answer(200, { id: 1585124, name: "Arch Pile", edhBracket: null }));
  ok("archidekt: no bracket set: a tag without one", r2.decks && r2.decks[0] && r2.decks[0].gm === "[bracket] src=archidekt id=1585124", JSON.stringify(r2.decks && r2.decks.map((x) => x.gm)));
  const r3 = run(null);
  ok("archidekt: the /small/ request fails: the deck still spawns, no tag", r3.decks && r3.decks.length === 1 && r3.decks[0].n === 3 && r3.decks[0].gm === "", JSON.stringify(r3.decks && r3.decks.map((x) => [x.n, x.gm])) + saidAll(r3));

  // The 6-player table's Card Importer (6.4) never asked /small/: it is asked first there, then /cards/ as before.
  // (built from the host's own 6-player Workshop file, as tests/test_table_six.js does; skipped, and said, without it)
  const SIX = process.env.MTG_TABLE6_JSON || path.join(process.env.USERPROFILE || process.env.HOME || "", "Documents", "My Games", "Tabletop Simulator", "Mods", "Workshop", "2293586471.json");
  if (!fs.existsSync(SIX)) console.log(`SKIP 6-player Card Importer checks: no ${SIX}`);
  else {
    const out = path.join(require("os").tmpdir(), `mtg-bracket-six-${process.pid}.json`);
    const built = require("child_process").spawnSync(process.execPath, [path.join(__dirname, "..", "tools", "make-engine-copy.js"), SIX, out, "--profile", path.join(__dirname, "..", "tools", "profiles", "2293586471.json")], { encoding: "utf8", maxBuffer: 1 << 26 });
    ok("6-player: the engine copy builds", built.status === 0, (built.stdout || "").split("\n").filter((l) => /FAIL|Not written/.test(l)).join(" | "));
    const six = built.status === 0 ? JSON.parse(fs.readFileSync(out, "utf8")) : null;
    try { fs.unlinkSync(out); } catch (e) { /* (not written) */ }
    // (a 6.4 importer whose /cards/ request patches only at its start, its end's text changed: the bracket code is
    // refused there and the build fails, rather than an importer with a half-wrapped request)
    {
      const doctored = JSON.parse(fs.readFileSync(SIX, "utf8"));
      const imp = [...allObjects(doctored.ObjectStates)].find((o) => typeof o.LuaScript === "string" && o.LuaScript.includes("function parseImporterChatArgs"));
      const END = /    spawnDeckEntries\(entries, qTbl\)(\r?\n)  end\)\r?\nend\r?\n\r?\nfunction fetchMoxfieldDeck\(deckUrl, qTbl\)/;
      const had = imp && END.test(imp.LuaScript);
      if (had) imp.LuaScript = imp.LuaScript.replace(END, (m, nl) => m.replace(`  end)${nl}end`, `  end) -- changed${nl}end`));
      const src2 = path.join(require("os").tmpdir(), `mtg-bracket-six-doctored-${process.pid}.json`);
      fs.writeFileSync(src2, JSON.stringify(doctored));
      const b2 = require("child_process").spawnSync(process.execPath, [path.join(__dirname, "..", "tools", "make-engine-copy.js"), src2, out, "--profile", path.join(__dirname, "..", "tools", "profiles", "2293586471.json")], { encoding: "utf8", maxBuffer: 1 << 26 });
      for (const f of [src2, out]) { try { fs.unlinkSync(f); } catch (e) { /* (not written) */ } }
      ok("6-player: an importer patched at one end of its Archidekt request only gets no bracket code, and the build says FAIL",
        had && b2.status !== 0 && /FAIL Card Importer: Moxfield\/Archidekt bracket functions added \(0 scripts\)/.test(b2.stdout || ""),
        `${had ? "" : "(the 6.4 end not found in the Workshop importer) "}${b2.status} ${(b2.stdout || "").split("\n").filter((l) => /bracket|Archidekt/.test(l)).join(" | ")}`);
    }
    const imp6 = six && [...allObjects(six.ObjectStates)].find((o) => typeof o.LuaScript === "string" && o.LuaScript.includes("function parseImporterChatArgs"));
    const run6 = (small) => runImporter(imp6.LuaScript, "Importer deck https://archidekt.com/decks/1585124/test_deck", { [ARCH(1585124, "cards")]: answer(200, rows), ...(small ? { [ARCH(1585124, "small")]: small } : {}) });
    const s1 = imp6 ? run6(answer(200, { id: 1585124, name: "Arch Pile", edhBracket: 4 })) : { error: "no importer" };
    ok("6-player archidekt: /small/ first, then /cards/", !s1.error && deckAsks(s1).join() === `${ARCH(1585124, "small")},${ARCH(1585124, "cards")}`, (s1.error || "") + JSON.stringify(s1.requests));
    ok("6-player archidekt: the bracket in the deck's GM notes", s1.decks && s1.decks.length === 1 && s1.decks[0].n === 3 && s1.decks[0].gm === "[bracket] src=archidekt id=1585124 bracket=4", JSON.stringify(s1.decks && s1.decks.map((x) => [x.n, x.gm])));
    const s2 = imp6 ? run6(null) : { error: "no importer" };
    ok("6-player archidekt: /small/ fails: /cards/ still asked, the deck spawns, no tag", !s2.error && s2.decks.length === 1 && s2.decks[0].n === 3 && s2.decks[0].gm === "" && deckAsks(s2).length === 2, (s2.error || "") + JSON.stringify(s2.decks) + JSON.stringify(s2.requests));
    const s3 = imp6 ? runImporter(imp6.LuaScript, "Importer deck https://www.moxfield.com/decks/abc123", { [MOX_V3 + "abc123"]: answer(200, moxV3({ userBracket: 2, bracket: 2, autoBracket: 2 })) }) : { error: "no importer" };
    ok("6-player moxfield: one v3 request, the bracket tag", !s3.error && deckAsks(s3).join() === MOX_V3 + "abc123" && s3.decks.length === 1 && s3.decks[0].gm === "[bracket] src=moxfield id=abc123 bracket=2 auto=2", (s3.error || "") + JSON.stringify(s3.requests) + JSON.stringify(s3.decks && s3.decks.map((x) => x.gm)));
    const s4 = imp6 ? runImporter(imp6.LuaScript, "Importer deck https://www.moxfield.com/decks/abc123", { [MOX_V2("abc123")]: answer(200, moxV2) }) : { error: "no importer" };
    ok("6-player moxfield: v3 fails, its own v2 reader", !s4.error && deckAsks(s4).join() === `${MOX_V3}abc123,${MOX_V2("abc123")}` && s4.decks.length === 1 && s4.decks[0].n === 4 && s4.decks[0].gm === "", (s4.error || "") + JSON.stringify(s4.requests));
  }
}

// ───────── 2. the label beside the commander zones ─────────
// (the commander zones: the 4-player table's profile, TABLE_PROFILE.tax in the built script)
const PROFILE = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "tools", "profiles", "2296042369.json"), "utf8"));
const tax = (c) => PROFILE.seat[c].commandZones.map((z) => z.guid);
const q = (code, mark, frames) => ({ lua: code, mark, ...(frames != null ? { frames } : {}) });
const valueOf = (r, mark) => r.steps.find((s) => s.step === mark)?.value;

// a deck on colour's library spot with these GM notes
const deckOn = (color, gm) => `local z = data["${color}"].libraryZone.getPosition()
  spawnObjectData({ data = { Name = "Deck", Nickname = "${color} deck", GMNotes = ${JSON.stringify(gm)}, DeckIDs = { 100, 101 }, CustomDeck = { ["1"] = { FaceURL = "f", BackURL = "b", NumWidth = 1, NumHeight = 1 } },
    ContainedObjects = {}, Transform = { posX = z.x, posY = z.y, posZ = z.z, rotX = 0, rotY = 0, rotZ = 180, scaleX = 1, scaleY = 1, scaleZ = 1 } }, position = z })`;
// each mat's DeckCheck labels: "Colour: label@x,z" with the world spot where real TTS draws it (a mat zone's button
// with its local x mirrored), "|" between, or "none"
const LABELS = 'local out = {} for _, c in ipairs({ "White", "Red", "Yellow", "Blue" }) do local mat = data[c].playmat ' +
  'for _, b in ipairs(mat.getButtons() or {}) do if b.click_function == "engineDeckCheckNoop" then local w = mat.positionToWorld(Vector(-b.position.x, b.position.y, b.position.z)) ' +
  'out[#out + 1] = c .. ": " .. tostring(b.label) .. string.format("@%.2f,%.2f", w.x, w.z) end end end return #out == 0 and "none" or table.concat(out, " ;; ")';
const SPOTS = 'local out = {} for _, c in ipairs({ "White", "Red", "Yellow", "Blue" }) do ' +
  `local a = getObjectFromGUID(({ White = "${tax("White")[0]}", Red = "${tax("Red")[0]}", Yellow = "${tax("Yellow")[0]}", Blue = "${tax("Blue")[0]}" })[c]).getPosition() ` +
  `local b = getObjectFromGUID(({ White = "${tax("White")[1]}", Red = "${tax("Red")[1]}", Yellow = "${tax("Yellow")[1]}", Blue = "${tax("Blue")[1]}" })[c]).getPosition() ` +
  'local l = data[c].libraryZone.getPosition() out[#out + 1] = string.format("%s %.2f,%.2f %.2f,%.2f %.2f,%.2f", c, a.x, a.z, b.x, b.z, l.x, l.z) end return table.concat(out, "|")';
// per mat with a label: "Colour label-turn ready-turn" (the label reads from the seat, as the READY button beside it)
const TURNS = 'local out = {} for _, c in ipairs({ "White", "Red", "Yellow", "Blue" }) do local mat = data[c].playmat local lab, rdy = nil, nil ' +
  'for _, b in ipairs(mat.getButtons() or {}) do if b.click_function == "engineDeckCheckNoop" then lab = b.rotation[2] end if b.click_function == "onMtgSetupReady" then rdy = b.rotation[2] end end ' +
  'if lab ~= nil then out[#out + 1] = string.format("%s %.1f %s", c, lab % 360, rdy and string.format("%.1f", rdy % 360) or "none") end end return table.concat(out, "|")';
const W_TAG = "Imported 2026-11-15\n[deckcheck] id=wDeck1 bracket=3 threat=54/96";
const R_TAG = "[deckcheck] id=rDeck2 bracket=4 threat=60/96";
const players = ["White", "Red", "Yellow", "Blue"].map((color, i) => ({ color, slot: `player-${i}`, name: color, ai: false, life: 40, status: "playing", pool: {},
  cmdDamage: {}, tax: [], library: 50, handCount: 0, hand: null, battlefield: [], graveyard: [], exile: [], command: [] }));
const board = (extra = {}) => JSON.stringify({ t: "table", turn: 2, step: "main1", active: "White", activeTurnNo: 1, priority: "White", gameOver: false, winner: null, players, stack: [], cards: {}, ...extra });
const started = JSON.stringify({ t: "started", colors: { "player-0": "White", "player-1": "Red", "player-2": "Yellow", "player-3": "Blue" },
  names: { "player-0": "White", "player-1": "Red", "player-2": "Yellow", "player-3": "Blue" }, ai: [] });

const r = simulate({ save, seated: ["White", "Red", "Yellow", "Blue"], host: "Blue", steps: [
  q(`${deckOn("White", W_TAG)} ${deckOn("Red", R_TAG)} ${deckOn("Yellow", "some other notes")} return "decks"`, "decks", 30),
  q(LABELS, "engine off", 150),
  q('engineChat("mtg engine on", Player.Blue) return "on"', "on", 150),
  q(LABELS, "engine on"), q(SPOTS, "spots"), q(TURNS, "turns"),
  q('engineChat("mtg mode 2hg", Player.Blue) return "ok"', "to 2hg", 150),
  q('return tostring(engineTeamsLabel and engineTeamsLabel())', "teams label"),
  q(LABELS, "2hg"),
  // (only the label goes: the READY button left, so the heal has to notice the label itself)
  q('local mat = data.White.playmat for i, b in ipairs(mat.getButtons()) do if b.click_function == "engineDeckCheckNoop" then mat.removeButton(i - 1) break end end return "wiped"', "wiped", 150),
  q(LABELS, "healed"),
  // (Blue's spot already holds the save's exported deck, the one getDeckFromZone and the READY check read: tagged now)
  q('getDeckFromZone(data.Blue.libraryZone).setGMNotes("[deckcheck] id=bDeck3 threat=20/96") return "blue deck"', "blue deck", 150),
  q(LABELS, "blue deck added"),
  { msg: { t: "started", json: started } },
  { msg: { t: "table", json: board() }, frames: 150 },
  q(LABELS, "game running"),
  // (the deck the label would read, whatever lies first on White's library spot mid-game, tagged for a moment: still
  // no label, since nothing is read while a game runs; its own notes put back before the game is cleared)
  q(`${deckOn("White", W_TAG)} local d = getDeckFromZone(data.White.libraryZone) __was = d.getGMNotes() __d = d d.setGMNotes(${JSON.stringify(W_TAG)}) return "tagged"`, "mid-game deck", 150),
  { msg: { t: "table", json: board() }, frames: 150 },
  q(LABELS, "game running, tagged deck on the spot"),
  q('__d.setGMNotes(__was) return "put back"', "put back"),
  { msg: { t: "table", json: board({ gameOver: true, winner: "White" }) }, frames: 30 },
  q('onMtgSetupStart(nil, "Blue") return "new game"', "new game"), // (NEW GAME: engine mode stays on)
  { msg: { t: "clear", json: JSON.stringify({ t: "clear" }) }, frames: 150 },
  q(LABELS, "after the game"),
  q('engineChat("mtg engine off", Player.Blue) return "off"', "off", 150),
  q(LABELS, "engine off again"),
] });
ok("label: the script ran", !r.errors.length, r.errors.slice(0, 3).join(" | "));
const parse = (s) => Object.fromEntries(String(s).split(" ;; ").filter((x) => x !== "none").map((x) => { const [c, rest] = x.split(": "); const [label, at] = rest.split("@"); return [c, { label, at: at.split(",").map(Number) }]; }));
ok("label: none with engine mode off", valueOf(r, "engine off") === "none", valueOf(r, "engine off"));
const on = parse(valueOf(r, "engine on"));
ok("label: White's DeckCheck deck shows its bracket and threat", on.White && on.White.label === `Bracket 3 ${DOT} Threat 54 (32-51)`, valueOf(r, "engine on"));
ok("label: Red's shows its own", on.Red && on.Red.label === `Bracket 4 ${DOT} Threat 60 (52-67)`, valueOf(r, "engine on"));
ok("label: no tag (Yellow's notes, Blue's exported deck): no label", !on.Yellow && !on.Blue && Object.keys(on).length === 2, valueOf(r, "engine on"));
// beside the commander zones: centred between the two along the column, on the library side past their near edge
// (half a card, 1.55) and short of the exile pile's far edge (4.16 - 1.53 from the library)
{
  const spots = Object.fromEntries(String(valueOf(r, "spots")).split("|").map((s) => { const [c, a, b, l] = s.split(" "); return [c, [a, b, l].map((p) => p.split(",").map(Number))]; }));
  const beside = (c) => {
    const [a, b, l] = spots[c];
    const at = on[c] && on[c].at;
    if (!at) return false;
    const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const toLib = Math.hypot(l[0] - mid[0], l[1] - mid[1]);
    const dMid = Math.hypot(at[0] - mid[0], at[1] - mid[1]), dLib = Math.hypot(at[0] - l[0], at[1] - l[1]);
    return Math.abs(dMid + dLib - toLib) < 0.05 && dMid > 1.55 + 0.375 && dLib > 4.16 + 1.53 + 0.375;
  };
  ok("label: White's lies between its commander zones and its exile pile", beside("White"), `${valueOf(r, "spots")} / ${valueOf(r, "engine on")}`);
  ok("label: Red's lies between its commander zones and its exile pile", beside("Red"), `${valueOf(r, "spots")} / ${valueOf(r, "engine on")}`);
}
{
  const t = String(valueOf(r, "turns")).split("|").map((x) => x.split(" "));
  ok("label: reads from its seat (turned as the READY button on the same mat)", t.length === 2 && t.every(([, lab, rdy]) => rdy !== "none" && Math.abs(Number(lab) - Number(rdy)) < 0.05), valueOf(r, "turns"));
}
ok("label: the table really is in 2HG for the next check", /2HG|Two-Headed/i.test(String(valueOf(r, "teams label"))), valueOf(r, "teams label"));
ok("label: kept in 2HG, each player's own", valueOf(r, "2hg") === valueOf(r, "engine on"), valueOf(r, "2hg"));
ok("label: wiped buttons come back (the 2 s heal)", valueOf(r, "healed") === valueOf(r, "engine on"), valueOf(r, "healed"));
const blue = parse(valueOf(r, "blue deck added"));
ok("label: a deck tagged later gets its label; threat alone reads 'Threat 20/96'", blue.Blue && blue.Blue.label === "Threat 20/96" && Object.keys(blue).length === 3, valueOf(r, "blue deck added"));
ok("label: hidden while a game runs", valueOf(r, "game running") === "none" && valueOf(r, "game running, tagged deck on the spot") === "none", valueOf(r, "game running") + " / " + valueOf(r, "game running, tagged deck on the spot"));
ok("label: back after the game ends", valueOf(r, "after the game") === valueOf(r, "blue deck added"), valueOf(r, "after the game"));
ok("label: gone with engine mode off", valueOf(r, "engine off again") === "none", valueOf(r, "engine off again"));

// an empty seat's deck: no label (only seated players get one)
{
  const r2 = simulate({ save, seated: ["White", "Blue"], host: "Blue", steps: [
    q(`${deckOn("White", W_TAG)} ${deckOn("Red", R_TAG)} return "decks"`, "decks", 30),
    q('engineChat("mtg engine on", Player.Blue) return "on"', "on", 150),
    q(LABELS, "labels"),
  ] });
  const l = parse(valueOf(r2, "labels"));
  ok("label: an empty seat's tagged deck gets none; the seated player's does", !r2.errors.length && l.White && !l.Red, valueOf(r2, "labels") + " " + r2.errors.join(" | "));
}

// Moxfield and Archidekt bracket tags (docs/bracket-links-spec.md): the same spot, their own words and hover text
{
  const TIPS = 'local out = {} for _, c in ipairs({ "White", "Red", "Yellow", "Blue" }) do local mat = data[c].playmat ' +
    'for _, b in ipairs(mat.getButtons() or {}) do if b.click_function == "engineDeckCheckNoop" then out[#out + 1] = c .. ": " .. tostring(b.tooltip) end end end return table.concat(out, " ;; ")';
  const r3 = simulate({ save, seated: ["White", "Red", "Yellow", "Blue"], host: "Blue", steps: [
    q(`${deckOn("White", "Imported\n[bracket] src=moxfield id=abc123 bracket=3 auto=4")} ${deckOn("Red", "[bracket] src=archidekt id=1585124")} ${deckOn("Yellow", "[bracket] src=moxfield id=abc123 ignore=1")} return "decks"`, "decks", 30),
    q('getDeckFromZone(data.Blue.libraryZone).setGMNotes("[bracket] src=archidekt id=77 bracket=2\\n[deckcheck] id=bDeck3 bracket=3 threat=40/96") return "blue"', "blue", 30),
    q('engineChat("mtg engine on", Player.Blue) return "on"', "on", 150),
    q(LABELS, "labels"), q(TIPS, "tips"),
    q('getDeckFromZone(data.Red.libraryZone).setGMNotes("[bracket] src=archidekt id=1585124 bracket=4") return "red"', "red", 150),
    q(LABELS, "red changed"),
  ] });
  ok("bracket label: the script ran", !r3.errors.length, r3.errors.slice(0, 3).join(" | "));
  const l = parse(valueOf(r3, "labels"));
  ok("bracket label: Moxfield, owner's and estimate differ", l.White && l.White.label === "Bracket 3, Moxfield estimates 4", valueOf(r3, "labels"));
  ok("bracket label: Archidekt with none set", l.Red && l.Red.label === "No bracket set (Archidekt)", valueOf(r3, "labels"));
  ok("bracket label: brackets turned off on Moxfield: no label", !l.Yellow, valueOf(r3, "labels"));
  ok("bracket label: a DeckCheck tag wins, its label unchanged", l.Blue && l.Blue.label === `Bracket 3 ${DOT} Threat 40 (32-51)`, valueOf(r3, "labels"));
  ok("bracket label: the same spot as DeckCheck's (White's matches the DeckCheck run's)", l.White && on.White && Math.hypot(l.White.at[0] - on.White.at[0], l.White.at[1] - on.White.at[1]) < 0.01, valueOf(r3, "labels") + " / " + valueOf(r, "engine on"));
  const tips = Object.fromEntries(String(valueOf(r3, "tips")).split(" ;; ").map((x) => { const at = x.indexOf(": "); return [x.slice(0, at), x.slice(at + 2)]; }));
  ok("bracket label: hover text names its site", /Moxfield/.test(tips.White || "") && /Archidekt/.test(tips.Red || "") && /DeckCheck/.test(tips.Blue || "") && !/DeckCheck/.test(tips.White || ""), valueOf(r3, "tips"));
  const l2 = parse(valueOf(r3, "red changed"));
  ok("bracket label: a changed tag redraws", l2.Red && l2.Red.label === "Bracket 4 (Archidekt)", valueOf(r3, "red changed"));
}

// The host PC's bracket beside the site's (docs/bracket-engine-spec.md §5): the deck report's brackets, on a READY deck
{
  const TIPS = 'local out = {} for _, c in ipairs({ "White", "Red", "Yellow", "Blue" }) do local mat = data[c].playmat ' +
    'for _, b in ipairs(mat.getButtons() or {}) do if b.click_function == "engineDeckCheckNoop" then out[#out + 1] = c .. ": " .. tostring(b.tooltip) end end end return table.concat(out, " ;; ")';
  const TIP_W = "PC bracket 4 (5 is intent): worked out on the host's PC from the card list.\n- 4 Game Changers (bracket 3 allows up to 3): Rhystic Study";
  const report = (o) => ({ msg: { t: "deckReport", json: JSON.stringify({ t: "deckReport", request: -1, ...o }) }, frames: 30 });
  const r4 = simulate({ save, seated: ["White", "Red", "Yellow", "Blue"], host: "Blue", steps: [
    q(`${deckOn("White", "Imported\n[bracket] src=moxfield id=abc123 bracket=2")} ${deckOn("Red", R_TAG)} ${deckOn("Yellow", "no tag")} return "decks"`, "decks", 30),
    q('local was = engineSend engineSend = function(t, p) if t == "decks" then __decks = JSON.encode(p.seats) end return was(t, p) end ' +
      'engineSendDecks({ "White", "Red", "Yellow" }, "Blue") engineSend = was return __decks', "sent", 30),
    q('engineChat("mtg engine on", Player.Blue) return "on"', "on", 150),
    q('engineChat("mtg bracket", Player.Red) return "asked"', "asked before", 10),
    report({ ready: ["White", "Red", "Yellow"], checked: ["White", "Red", "Yellow", "Blue"],
      brackets: { White: { short: "PC 4 !", tip: TIP_W, flag: true }, Red: { short: "PC 4", tip: "PC bracket 4: why" }, Yellow: { short: "PC 2 or lower", tip: "PC bracket 2 or lower: Æ" }, Blue: { short: "PC 3", tip: "not ready" } } }),
    q(LABELS, "labels"), q(TIPS, "tips"),
    q('engineChat("mtg bracket", Player.Red) return "asked"', "asked", 10),
    // (Red un-READIED by its READY button pressed again: no deck report, only the ready state cleared)
    q('engineReadyState.Red = nil engineSetupButtons() return "ok"', "red unready set"), q(LABELS, "red unready"),
    report({ ready: [], checked: ["Yellow"] }),
    q(LABELS, "yellow not ready"),
    report({ ready: ["Yellow"], checked: ["Yellow"] }),
    q(LABELS, "yellow ready, no data"),
  ] });
  ok("PC bracket: the script ran", !r4.errors.length, r4.errors.slice(0, 3).join(" | "));
  const fxOf = (mark) => (r4.steps.find((s) => s.step === mark) || {}).fx || [];
  let seats = {};
  try { seats = JSON.parse(valueOf(r4, "sent") || "{}"); } catch (_) { /* shown below */ }
  ok("PC bracket: the decks sent carry the site's bracket (Moxfield's owner's 2, DeckCheck's 4, none untagged)",
    JSON.stringify([seats.White?.site, seats.Red?.site, seats.Yellow?.site]) === JSON.stringify([{ bracket: 2, source: "Moxfield" }, { bracket: 4, source: "DeckCheck" }, undefined]),
    JSON.stringify([seats.White?.site, seats.Red?.site, seats.Yellow?.site]));
  const l = parse(valueOf(r4, "labels"));
  ok("PC bracket: after the site's label, flagged", l.White && l.White.label === "Bracket 2 (Moxfield) | PC 4 !", valueOf(r4, "labels"));
  ok("PC bracket: after DeckCheck's", l.Red && l.Red.label === `Bracket 4 ${DOT} Threat 60 (52-67) | PC 4`, valueOf(r4, "labels"));
  ok("PC bracket: alone for a deck with no tag", l.Yellow && l.Yellow.label === "PC 2 or lower", valueOf(r4, "labels"));
  ok("PC bracket: none for a deck that isn't READY (Blue's, even when sent one)", !l.Blue, valueOf(r4, "labels"));
  ok("PC bracket: the same spot as the site's label", l.White && on.White && Math.hypot(l.White.at[0] - on.White.at[0], l.White.at[1] - on.White.at[1]) < 0.01, valueOf(r4, "labels"));
  const tips = Object.fromEntries(String(valueOf(r4, "tips")).split(" ;; ").map((x) => { const at = x.indexOf(": "); return [x.slice(0, at), x.slice(at + 2)]; }));
  ok("PC bracket: hover: the site's words, then the reasons", /^This deck's bracket from Moxfield/.test(tips.White || "") && (tips.White || "").endsWith(`\n\n${TIP_W}`), valueOf(r4, "tips"));
  ok("PC bracket: hover: ASCII only on the table", /^[\n\x20-\x7e]*$/.test(String(valueOf(r4, "tips"))) && /\?\?$/.test(tips.Yellow || ""), JSON.stringify(tips.Yellow));
  // (each fx line: `f<frame> "Player.broadcast" "<colour>" "<text>"`, the text %q-quoted: a line break is a backslash
  // and a line break)
  const said = (mark) => fxOf(mark).filter((e) => e.includes('"Player.broadcast" "Red"')).join("\n").replace(/\\\n/g, "\n");
  ok("mtg bracket: before any READY, says how to get one", /No PC bracket yet: press READY/.test(said("asked before")), said("asked before"));
  ok("mtg bracket: every READY deck's, with its reasons, to the one who asked", /White: PC 4 !\nPC bracket 4 \(5 is intent\)/.test(said("asked")) && /Red: PC 4\n/.test(said("asked")) && /Yellow: PC 2 or lower/.test(said("asked")) && !/Blue:/.test(said("asked")), said("asked"));
  ok("mtg bracket: only to the one who asked", fxOf("asked").every((e) => !/broadcastToAll|"Player.broadcast" "(White|Yellow|Blue)"/.test(e)), fxOf("asked").join(" | ").slice(0, 400));
  ok("PC bracket: gone when the READY button is pressed again (no deck report; the site's label stays)", (() => { const x = parse(valueOf(r4, "red unready")).Red; return x && x.label === `Bracket 4 ${DOT} Threat 60 (52-67)`; })(), valueOf(r4, "red unready"));
  ok("PC bracket: gone when the deck is no longer READY",!parse(valueOf(r4, "yellow not ready")).Yellow, valueOf(r4, "yellow not ready"));
  ok("PC bracket: a READY with no bracket data: no PC part, no label for an untagged deck", !parse(valueOf(r4, "yellow ready, no data")).Yellow && parse(valueOf(r4, "yellow ready, no data")).White, valueOf(r4, "yellow ready, no data"));
}

console.log(`${failed ? failed + " failed, " : "all "}${passed} passed`);
process.exit(failed ? 1 : 0);
