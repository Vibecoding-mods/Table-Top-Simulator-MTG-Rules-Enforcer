// Custom bans (docs/custom-bans-spec.md, Tests/Bridge): bridge/custom-bans.js on a hand-written card text
// (tests/golden/fixtures/card-text-sample.json: names real, text written by hand), and the bridge around it through
// tests/bridge-harness.js. Checks: links (Scryfall's API with our headers and spacing, its slug, other sites), the
// colour:/color:/keyword:/text:/card: prefixes, an exact name (a face, a half), an ambiguous search's section (ALL,
// Colour, Keyword, names then text, at most 150), the tab's ticks, unticks, deleted lines and Add: lines, the non-host
// refused, the deck check's line per rule kind, the rules hash (an old READY is stale), the file round trip, the
// missing card text, legality.js writing the card text, and the bridge's messages.
//   node tests/test_bridge_custom_bans.js
// Mutation copies: CUSTOM_BANS_PATH, LEGALITY_PATH, WORKER_PATH, BRIDGE_PATH (tools/mutate-custom-bans.js).
const fs = require("fs");
const os = require("os");
const path = require("path");
const CB = require(path.resolve(process.env.CUSTOM_BANS_PATH || path.join(__dirname, "..", "bridge", "custom-bans.js")));
const L = require(path.resolve(process.env.LEGALITY_PATH || path.join(__dirname, "..", "bridge", "legality.js")));
const W = require(path.resolve(process.env.WORKER_PATH || path.join(__dirname, "..", "bridge", "legality-worker.js")));

let failed = 0, passed = 0;
const ok = (name, cond, why) => { if (cond) passed++; else { failed++; process.stdout.write(`FAIL ${name}${why !== undefined ? `: ${String(why).slice(0, 600)}` : ""}\n`); } };
const same = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
// a check that throws fails by its name, not the whole file
const check = async (name, fn) => { try { await fn(); } catch (e) { ok(name, false, `threw ${e.stack || e.message}`); } };

const TEXT = JSON.parse(fs.readFileSync(path.join(__dirname, "golden", "fixtures", "card-text-sample.json"), "utf8"));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "custom-bans-test-"));
const ENGINE = { "sol ring": "Sol Ring", "lightning bolt": "Lightning Bolt", "fire // ice": "Fire // Ice", fire: "Fire // Ice", ice: "Fire // Ice" };
let n = 0;
// a store: its own rules file and card text (none: text missing), a stub Scryfall, a clock that only moves when slept
function store({ text = TEXT, fetch, file } = {}) {
  const w = { fetched: [], slept: [], refreshes: 0, fetchedText: [], logs: [], clock: 1000 };
  const textFile = path.join(dir, `card-text-${++n}.json`);
  if (text) fs.writeFileSync(textFile, JSON.stringify(text));
  w.file = file || path.join(dir, `custom-bans-${n}.json`);
  w.textFile = textFile;
  w.cb = CB.createCustomBans({
    file: w.file, textFile: () => textFile, log: (s) => w.logs.push(s),
    nameOf: (q) => ENGINE[String(q).trim().toLowerCase()] || null, names: () => Object.values(ENGINE),
    refreshText: async () => { w.refreshes++; }, onTextFetched: (got) => w.fetchedText.push(got),
    now: () => w.clock, sleep: async (ms) => { w.slept.push(ms); w.clock += ms; },
    fetch: async (u, o) => { w.fetched.push({ u: String(u), headers: o?.headers }); return fetch ? fetch(String(u)) : { ok: false, status: 404, json: async () => ({}) }; },
  });
  return w;
}
const json = (data) => ({ ok: true, status: 200, json: async () => data });
const host = (w, search, body = "") => w.cb.handle({ host: true, search, body });
const kinds = (w) => w.cb.rules().map((r) => `${r.k}:${r.v}`);
const tick = (body, line) => { ok(`(test) the line to tick is there: ${line}`, body.includes(`[ ] ${line}`), body); return body.replace(`[ ] ${line}`, `[x] ${line}`); };

(async () => {
  try {
    // ── links ──
    await check("link: a Scryfall card link asks Scryfall's API by set and number, and bans that card", async () => {
      const w = store({ fetch: (u) => (u.endsWith("/cards/cmr/472") ? json({ name: "Sol Ring" }) : { ok: false, status: 404, json: async () => ({}) }) });
      const r = await host(w, "https://scryfall.com/card/cmr/472/sol-ring");
      same("link: a Scryfall card link asks Scryfall's API by set and number, and bans that card", [w.fetched.map((f) => f.u), kinds(w), r.changed], [["https://api.scryfall.com/cards/cmr/472"], ["card:Sol Ring"], true]);
      same("link: the API request names us and asks for JSON", [!!w.fetched[0]?.headers?.["User-Agent"]?.startsWith("mtg-tts-bridge"), !!w.fetched[0]?.headers?.Accept?.startsWith("application/json")], [true, true]);
    });
    await check("link: two links at once are spaced (Scryfall's 50-100 ms)", async () => {
      const w = store({ fetch: () => json({ name: "Lightning Bolt" }) });
      await host(w, "scryfall.com/card/m10/146/lightning-bolt");
      await host(w, "scryfall.com/card/2xm/129/lightning-bolt");
      same("link: two links at once are spaced (Scryfall's 50-100 ms)", [w.fetched.length, w.slept.length, w.slept[0] >= 50], [2, 1, true]);
    });
    await check("link: Scryfall not answering, the link's slug finds the card (a split card's too)", async () => {
      const w = store();
      await host(w, "https://scryfall.com/card/apc/128/fire-ice");
      same("link: Scryfall not answering, the link's slug finds the card (a split card's too)", kinds(w), ["card:Fire // Ice"]);
    });
    await check("link: another site's card page by its last part", async () => {
      const w = store();
      await host(w, "https://www.moxfield.com/cards/abc123/bonecrusher-giant");
      same("link: another site's card page by its last part", kinds(w), ["card:Bonecrusher Giant // Stomp"]);
    });
    await check("link: a Scryfall search link is refused, said", async () => {
      const w = store();
      const r = await host(w, "https://scryfall.com/search?q=t%3Agoblin");
      same("link: a Scryfall search link is refused, said", [kinds(w), r.said, r.changed], [[], "Scryfall search links aren't supported: type the text into the box instead.", false]);
    });
    await check("link: a link to no card is said", async () => {
      const w = store();
      const r = await host(w, "https://archidekt.com/decks/123/nothing-here");
      same("link: a link to no card is said", [kinds(w), r.said], [[], "No card found for that link."]);
    });

    // ── prefixes ──
    await check("prefix: colour:/color: words and letters, colourless only typed", async () => {
      const w = store();
      await host(w, "colour: blue"); await host(w, "color: C"); await host(w, "COLOR:r");
      const bad = await host(w, "colour: purple");
      same("prefix: colour:/color: words and letters, colourless only typed", [kinds(w), bad.said], [["colour:U", "colour:C", "colour:R"], "Colours: white, blue, black, red, green, colourless (or W U B R G C)."]);
    });
    await check("prefix: keyword: a known keyword as printed; an unknown one said, nothing added", async () => {
      const w = store();
      await host(w, "keyword: cascade");
      const bad = await host(w, "keyword: wibble");
      same("prefix: keyword: a known keyword as printed; an unknown one said, nothing added", [kinds(w), bad.said, bad.changed], [["keyword:Cascade"], 'No card has the keyword "wibble".', false]);
    });
    await check("prefix: text: always the choice (ALL first, no colour or keyword option)", async () => {
      const w = store();
      const r = await host(w, "text: flying");
      const s = w.cb._search();
      same("prefix: text: always the choice (ALL first, no colour or keyword option)", [kinds(w), s.options.map((o) => o.rule.k), s.names, r.changed],
        [[], ["text"], ["Abhorrent Overlord", "Delver of Secrets // Insectile Aberration", "Storm Crow"], false]);
    });
    await check("prefix: card: an exact name added; no such card said", async () => {
      const w = store();
      await host(w, "card: sol ring");
      const bad = await host(w, "card: sol");
      same("prefix: card: an exact name added; no such card said", [kinds(w), bad.said], [["card:Sol Ring"], 'No card is named "sol". Type part of the name to search.']);
    });

    // ── exact names ──
    await check("exact name: typed plain, a back face and a split half find the whole card", async () => {
      const w = store();
      await host(w, "  SOL   ring "); await host(w, "insectile aberration"); await host(w, "Ice");
      same("exact name: typed plain, a back face and a split half find the whole card", kinds(w), ["card:Sol Ring", "card:Delver of Secrets // Insectile Aberration", "card:Fire // Ice"]);
    });
    await check("exact name: the same card twice is said, not added twice", async () => {
      const w = store();
      await host(w, "sol ring");
      const r = await host(w, "Sol Ring");
      same("exact name: the same card twice is said, not added twice", [kinds(w), r.said, r.changed], [["card:Sol Ring"], "Sol Ring is already banned.", false]);
    });

    // ── an ambiguous search: the section ──
    await check("ambiguous: a colour word offers ALL, Colour, then the names", async () => {
      const w = store();
      const r = await host(w, "blue");
      const s = w.cb._search();
      same("ambiguous: a colour word offers ALL, Colour, then the names", [s.options.map((o) => o.label), s.names, r.said, kinds(w)],
        [['ALL: every card whose text says "blue" (also cards printed later)', "Colour: Blue (every card with blue in its colour identity)"], ["Blue Sun's Zenith"],
          'Search "blue": 1 card. Tick them in the Notebook (tab "Custom bans"), then press Custom bans.', []]);
    });
    await check("ambiguous: a keyword offers Keyword; names first, then text matches, each alphabetical", async () => {
      const w = store({ text: { cards: { ...TEXT.cards, "flying fox": { n: "Flying Fox", t: "Creature", o: "", k: [], ci: "" } } } });
      await host(w, "flying");
      const s = w.cb._search();
      same("ambiguous: a keyword offers Keyword; names first, then text matches, each alphabetical", [s.options.map((o) => o.label.split(":")[0]), s.names],
        [["ALL", "Keyword"], ["Flying Fox", "Abhorrent Overlord", "Delver of Secrets // Insectile Aberration", "Storm Crow"]]);
    });
    await check("ambiguous: the type line counts as text", async () => {
      const w = store();
      await host(w, "human noble");
      same("ambiguous: the type line counts as text", w.cb._search()?.names, ["Kenrith, the Returned King"]);
    });
    await check("ambiguous: nothing matching is said, no section", async () => {
      const w = store();
      const r = await host(w, "xyzzy plugh");
      same("ambiguous: nothing matching is said, no section", [r.said, w.cb._search(), r.body.includes("\nSearch \"")], ['Nothing matches "xyzzy plugh".', null, false]);
    });
    await check("ambiguous: at most 150 cards listed, the rest counted", async () => {
      const many = { ...TEXT.cards };
      for (let i = 0; i < 212; i++) { const nm = `Filler ${String(i).padStart(3, "0")}`; many[nm.toLowerCase()] = { n: nm, t: "Sorcery", o: "Draw that many cards.", k: [], ci: "" }; }
      const w = store({ text: { cards: many } });
      const r = await host(w, "that many");
      const lines = r.body.split("\n");
      const at = lines.findIndex((l) => l.startsWith('Search "that many"'));
      same("ambiguous: at most 150 cards listed, the rest counted", [lines[at], lines.slice(at + 1).filter((l) => l.startsWith("[ ]")).length, lines[lines.length - 1]],
        ['Search "that many": 213 cards. Tick what to ban, then press Custom bans:', 151, "... and 63 more: narrow the search, or take ALL"]);
    });

    // ── the tab: ticks, unticks, deleted lines, Add: lines ──
    await check("tab: ALL ticked bans the text; a name ticked bans the card", async () => {
      const w = store();
      let r = await host(w, "flying");
      let body = tick(r.body, 'ALL: every card whose text says "flying" (also cards printed later)');
      body = tick(body, "Storm Crow");
      r = await host(w, null, body);
      same("tab: ALL ticked bans the text; a name ticked bans the card", [kinds(w), r.changed, w.cb._search(), r.body.includes("\nSearch \"")], [["text:flying", "card:Storm Crow"], true, null, false]);
      ok("tab: a text rule's line counts its cards today", r.body.includes('[x] Text: "flying" (3 cards today, and any printed later)'), r.body);
    });
    await check("tab: Colour and Keyword options ticked add those rules", async () => {
      const w = store();
      let r = await host(w, "blue");
      r = await host(w, null, tick(r.body, "Colour: Blue (every card with blue in its colour identity)"));
      r = await host(w, "flying");
      r = await host(w, null, tick(r.body, "Keyword: Flying (every card with flying)"));
      same("tab: Colour and Keyword options ticked add those rules", kinds(w), ["colour:U", "keyword:Flying"]);
    });
    await check("tab: a ban unticked is lifted, the rest kept", async () => {
      const w = store();
      await host(w, "sol ring"); await host(w, "colour: blue"); await host(w, "keyword: cascade");
      const body = w.cb.body().replace("[x] Colour: Blue", "[ ] Colour: Blue");
      const r = await host(w, null, body);
      same("tab: a ban unticked is lifted, the rest kept", [kinds(w), r.said, r.changed], [["card:Sol Ring", "keyword:Cascade"], "Lifted: Colour: Blue.", true]);
    });
    await check("tab: a ban's line deleted is lifted", async () => {
      const w = store();
      await host(w, "sol ring"); await host(w, "text: that many");
      let r = await host(w, null, tick(w.cb.body(), 'ALL: every card whose text says "that many" (also cards printed later)'));
      const body = r.body.split("\n").filter((l) => !l.startsWith("[x] Card: Sol Ring")).join("\n");
      r = await host(w, null, body);
      same("tab: a ban's line deleted is lifted", [kinds(w), r.said], [['text:that many'], "Lifted: Sol Ring."]);
    });
    await check("tab: a tab without its Banned now line lifts nothing", async () => {
      const w = store();
      await host(w, "sol ring");
      const r = await host(w, null, "I deleted everything\nlightning bolt");
      same("tab: a tab without its Banned now line lifts nothing", [kinds(w), r.changed], [["card:Sol Ring"], false]);
    });
    await check("tab: Add: lines, an exact name added at once, an ambiguous one becomes a search", async () => {
      const w = store();
      const body = w.cb.body().replace("Add:\n", "Add:\nlightning bolt\nkeyword: persist\nthat many\n");
      const r = await host(w, null, body);
      same("tab: Add: lines, an exact name added at once, an ambiguous one becomes a search", [kinds(w), w.cb._search()?.q, r.body.split("\n").slice(6, 9)],
        [["card:Lightning Bolt", "keyword:Persist"], "that many", ["Add:", "", ""]]);
    });
    await check("tab: an empty body (no tab yet) changes nothing and gets the tab", async () => {
      const w = store();
      await host(w, "sol ring");
      const r = await host(w, null, "");
      same("tab: an empty body (no tab yet) changes nothing and gets the tab", [kinds(w), r.changed, r.body.includes("[x] Card: Sol Ring")], [["card:Sol Ring"], false, true]);
    });
    await check("tab: the body is the spec's shape", async () => {
      const w = store();
      await host(w, "sol ring"); await host(w, "colour: blue");
      const r = await host(w, "that many");
      same("tab: the body is the spec's shape", r.body.split("\n"), [
        "Custom bans (house rules, every format): 2 rules, 8 cards. Host only.",
        "Search with the box on the setup tile (or: mtg ban <text>). To pick from a list, change [ ] to [x], then press",
        "the Custom bans button. To lift a ban, change its [x] to [ ] (or delete the line) and press the button.",
        'You can also write new lines under "Add:" and press the button:',
        "  a card name or a Scryfall link | colour: blue | keyword: flying | text: that many",
        "", "Add:", "", "",
        "Banned now:",
        "[x] Card: Sol Ring",
        "[x] Colour: Blue (every card with blue in its colour identity)",
        "",
        'Search "that many": 1 card. Tick what to ban, then press Custom bans:',
        '[ ] ALL: every card whose text says "that many" (also cards printed later)',
        "[ ] Abhorrent Overlord"]);
    });

    // ── the host only ──
    await check("non-host: a search or the tab changes nothing; the count and the Notebook pointer said", async () => {
      const w = store();
      await host(w, "sol ring");
      const body = w.cb.body().replace("[x] Card: Sol Ring", "[ ] Card: Sol Ring");
      const a = await w.cb.handle({ host: false, search: "colour: blue", body });
      const b = await w.cb.handle({ body });
      same("non-host: a search or the tab changes nothing; the count and the Notebook pointer said", [kinds(w), a.changed, a.said, b.said],
        [["card:Sol Ring"], false, 'Only the host can change custom bans.\nCustom bans: 1 rule (see the Notebook, tab "Custom bans").', 'Custom bans: 1 rule (see the Notebook, tab "Custom bans").']);
    });

    // ── the deck check ──
    await check("deck check: one line, names grouped per rule kind", async () => {
      const w = store();
      for (const q of ["sol ring", "colour: blue", "text: that many"]) await host(w, q);
      let r = await host(w, null, tick(w.cb.body(), 'ALL: every card whose text says "that many" (also cards printed later)'));
      await host(w, "keyword: persist"); await host(w, "colour: c");
      r = w.cb.deckProblems(["Kenrith, the Returned King", "Sol Ring", "Rhystic Study", "Counterspell", "Abhorrent Overlord", "Kitchen Finks", "Mountain", "Lightning Bolt", "Sol Ring"]);
      same("deck check: one line, names grouped per rule kind", r, ['custom bans (house rules): Sol Ring; blue in colour identity: Kenrith, the Returned King, Rhystic Study, Counterspell; says "that many": Abhorrent Overlord; keyword Persist: Kitchen Finks; colourless: Sol Ring']);
    });
    await check("deck check: a split half and a front face match their card's ban (and back)", async () => {
      const w = store();
      await host(w, "Ice"); await host(w, "card: delver of secrets");
      same("deck check: a split half and a front face match their card's ban (and back)", [w.cb.deckProblems(["Fire // Ice", "Delver of Secrets"]), w.cb.deckProblems(["Fire/Ice", "Ice", "Insectile Aberration", "Lightning Bolt"])],
        [["custom bans (house rules): Fire // Ice, Delver of Secrets"], ["custom bans (house rules): Fire/Ice, Ice, Insectile Aberration"]]);
    });
    await check("deck check: hybrid colours count by colour identity; type line by text", async () => {
      const w = store();
      await host(w, "colour: green"); await host(w, "text: berserker");
      let r = await host(w, null, tick(w.cb.body(), 'ALL: every card whose text says "berserker" (also cards printed later)'));
      same("deck check: hybrid colours count by colour identity; type line by text", w.cb.deckProblems(["Kitchen Finks", "Bloodbraid Elf", "Lightning Bolt"]),
        ["custom bans (house rules): green in colour identity: Kitchen Finks, Bloodbraid Elf; says \"berserker\": Bloodbraid Elf"]);
    });
    await check("deck check: no rules, no line; a clean deck, no line", async () => {
      const w = store();
      const none = w.cb.deckProblems(["Sol Ring"]);
      await host(w, "sol ring");
      same("deck check: no rules, no line; a clean deck, no line", [none, w.cb.deckProblems(["Lightning Bolt", "Mountain"])], [[], []]);
    });

    // ── the hash ──
    await check("hash: none is empty; a change changes it; the order doesn't", async () => {
      const a = store(), b = store();
      const h0 = a.cb.hash();
      await host(a, "sol ring"); const h1 = a.cb.hash();
      await host(a, "colour: blue"); await host(b, "colour: blue"); await host(b, "sol ring");
      same("hash: none is empty; a change changes it; the order doesn't", [h0, h1 !== "" && h1 !== a.cb.hash(), a.cb.hash() === b.cb.hash()], ["", true, true]);
    });

    // ── the file ──
    await check("file: a change is saved and a new bridge reads it back", async () => {
      const w = store();
      await host(w, "sol ring"); await host(w, "keyword: flying"); await host(w, "text: that many");
      await host(w, null, tick(w.cb.body(), 'ALL: every card whose text says "that many" (also cards printed later)'));
      const again = store({ file: w.file });
      same("file: a change is saved and a new bridge reads it back", [kinds(again), again.cb.hash() === w.cb.hash(), fs.existsSync(`${w.file}.tmp`)],
        [["card:Sol Ring", "keyword:Flying", "text:that many"], true, false]);
    });
    await check("file: a broken file is said and read as none; a bad rule in it is left out", async () => {
      const f1 = path.join(dir, "broken.json"), f2 = path.join(dir, "bad-rule.json");
      fs.writeFileSync(f1, "{ not json");
      fs.writeFileSync(f2, JSON.stringify({ rules: [{ k: "card", v: "Sol Ring" }, { k: "colour", v: "purple" }, { k: "nonsense", v: "x" }, { k: "card", v: "sol ring" }] }));
      const a = store({ file: f1 }), b = store({ file: f2 });
      same("file: a broken file is said and read as none; a bad rule in it is left out", [kinds(a), a.logs.length, kinds(b)], [[], 1, ["card:Sol Ring"]]);
    });

    await check("file: a UTF-8 BOM (a Notepad edit) and a bare array of rules are read", async () => {
      const f1 = path.join(dir, "bom.json"), f2 = path.join(dir, "bare.json");
      fs.writeFileSync(f1, String.fromCharCode(0xfeff) + JSON.stringify({ rules: [{ k: "card", v: "Sol Ring" }] })); // (a BOM first)
      fs.writeFileSync(f2, JSON.stringify([{ k: "colour", v: "U" }]));
      const a = store({ file: f1 }), b = store({ file: f2 });
      same("file: a UTF-8 BOM (a Notepad edit) and a bare array of rules are read", [kinds(a), kinds(b), a.logs, fs.existsSync(`${f1}.broken`)], [["card:Sol Ring"], ["colour:U"], [], false]);
    });
    await check("file: a broken file is kept aside before a change saves over it, and the host told once", async () => {
      const f = path.join(dir, "kept.json");
      fs.writeFileSync(f, "{ rules: [ hand edited");
      const w = store({ file: f });
      const r1 = await host(w, "sol ring");
      const r2 = await host(w, "colour: blue");
      same("file: a broken file is kept aside before a change saves over it, and the host told once",
        [fs.existsSync(`${f}.broken`) && fs.readFileSync(`${f}.broken`, "utf8"), /kept as kept\.json\.broken/.test(r1.said), /broken/.test(r2.said), JSON.parse(fs.readFileSync(f, "utf8")).rules.length],
        ["{ rules: [ hand edited", true, false, 2]);
    });
    await check("file: a file that can't be read nor kept aside is never saved over; the host told the bans aren't saved", async () => {
      const d = fs.mkdtempSync(path.join(dir, "a-dir-"));
      const w = store({ file: d }); // (a folder where the file should be: read fails, copy fails)
      const r = await host(w, "sol ring");
      same("file: a file that can't be read nor kept aside is never saved over; the host told the bans aren't saved",
        [kinds(w), r.changed, /not saved to the file/.test(r.said), fs.statSync(d).isDirectory(), fs.existsSync(`${d}.tmp`)], [["card:Sol Ring"], true, true, true, false]);
    });

    // ── round trips: the tab as the table sends it back ──
    await check("round trip: CRLF or bare CR line ends, an untick lifts only that ban", async () => {
      const got = [];
      for (const eol of ["CRLF", "CR"]) {
        const w = store();
        await host(w, "sol ring"); await host(w, "colour: blue"); await host(w, "keyword: cascade");
        const body = w.cb.body().replace("[x] Colour: Blue", "[ ] Colour: Blue").split("\n").join(eol === "CR" ? "\r" : "\r\n");
        const r = await host(w, null, body);
        got.push([eol, kinds(w), r.said]);
      }
      const want = (eol) => [eol, ["card:Sol Ring", "keyword:Cascade"], "Lifted: Colour: Blue."];
      same("round trip: CRLF or bare CR line ends, an untick lifts only that ban", got, [want("CRLF"), want("CR")]);
    });
    await check("round trip: names and texts with quotes, brackets and parentheses are kept, not doubled or lifted", async () => {
      const cards = { ...TEXT.cards, '"ach! hans, run!"': { n: '"Ach! Hans, Run!"', t: "Enchantment", o: 'At the beginning of your upkeep, you may say "Ach! Hans, run! It\'s the lawnmower!"', k: [], ci: "RG" },
        "b.f.m. (big furry monster)": { n: "B.F.M. (Big Furry Monster)", t: "Summon — The-Biggest-Baddest-Nastiest-Scariest-Creature-You'll-Ever-See", o: "[x] (see other half)", k: [], ci: "B" } };
      const w = store({ text: { cards } });
      await host(w, '"Ach! Hans, Run!"'); await host(w, "b.f.m. (big furry monster)");
      let r = await host(w, 'text: say "ach (x)');
      r = await host(w, null, tick(r.body, 'ALL: every card whose text says "say "ach (x)" (also cards printed later)'));
      const before = kinds(w);
      r = await host(w, null, r.body);
      same("round trip: names and texts with quotes, brackets and parentheses are kept, not doubled or lifted", [before, kinds(w), r.changed, r.said],
        [['card:"Ach! Hans, Run!"', "card:B.F.M. (Big Furry Monster)", 'text:say "ach (x)'], ['card:"Ach! Hans, Run!"', "card:B.F.M. (Big Furry Monster)", 'text:say "ach (x)'], false, 'Custom bans: 3 rules (see the Notebook, tab "Custom bans").']);
    });
    await check("round trip: 400 bans come back unchanged", async () => {
      const many = { ...TEXT.cards };
      for (let i = 0; i < 400; i++) { const nm = `Filler ${String(i).padStart(3, "0")}`; many[nm.toLowerCase()] = { n: nm, t: "Sorcery", o: "", k: [], ci: "" }; }
      const w = store({ text: { cards: many } });
      const add = w.cb.body().replace("Add:\n", `Add:\n${Object.values(many).filter((c) => c.n.startsWith("Filler")).map((c) => c.n).join("\n")}\n`);
      await host(w, null, add);
      const n1 = w.cb.rules().length;
      const r = await host(w, null, w.cb.body());
      same("round trip: 400 bans come back unchanged", [n1, w.cb.rules().length, r.changed], [400, 400, false]);
    });
    await check("tab: a heading with text after it (Add: Sol Ring, add: lower case) counts", async () => {
      const w = store();
      const body = w.cb.body().replace("Add:\n", "Add: lightning bolt\nadd: sol ring\n");
      await host(w, null, body);
      same("tab: a heading with text after it (Add: Sol Ring, add: lower case) counts", kinds(w), ["card:Lightning Bolt", "card:Sol Ring"]);
    });
    await check("tab: a search typed in Banned now survives ticks picked from the old section", async () => {
      const w = store();
      let r = await host(w, "flying");
      const body = tick(r.body, "Storm Crow").replace("Banned now:\n(none)", "Banned now:\n(none)\nthat many");
      r = await host(w, null, body);
      same("tab: a search typed in Banned now survives ticks picked from the old section", [kinds(w), w.cb._search()?.q], [["card:Storm Crow"], "that many"]);
    });
    await check("stale tab: written from an older list, its Banned now lines lift and re-add nothing; its ticks and Add: lines count", async () => {
      const w = store();
      await host(w, "sol ring"); await host(w, "colour: blue");
      const old = w.cb.message(); // (the tab as the table wrote it, with its list hash)
      await host(w, "keyword: cascade"); // (a change the table's tab hasn't been rewritten for yet)
      await host(w, null, w.cb.body().replace("[x] Colour: Blue", "[ ] Colour: Blue")); // (Blue lifted from the current tab)
      const r = await w.cb.handle({ host: true, list: old.list, body: old.body.replace("Add:\n", "Add:\nlightning bolt\n") });
      same("stale tab: written from an older list, its Banned now lines lift and re-add nothing; its ticks and Add: lines count",
        [kinds(w), /written before the last change/.test(r.said)], [["card:Sol Ring", "keyword:Cascade", "card:Lightning Bolt"], true]);
      const cur = w.cb.message();
      const r2 = await w.cb.handle({ host: true, list: cur.list, body: cur.body.split("\n").filter((l) => !l.includes("Cascade")).join("\n") });
      same("stale tab: the current list's hash lifts as usual", [kinds(w), r2.said], [["card:Sol Ring", "card:Lightning Bolt"], "Lifted: Keyword: Cascade."]);
    });
    await check("message: the list's hash with rules, none without; a non-host's press with a tab says don't write", async () => {
      const w = store();
      const m0 = w.cb.message();
      await host(w, "sol ring");
      const a = await w.cb.handle({ host: false, body: w.cb.body() });
      const b = await w.cb.handle({ host: false, body: "" });
      const c = await w.cb.handle({ host: true, body: w.cb.body() });
      same("message: the list's hash with rules, none without; a non-host's press with a tab says don't write", ["list" in m0, a.list === w.cb.hash(), a.write, "write" in b, "write" in c], [false, true, false, false, false]);
    });

    // ── the card text missing ──
    await check("no card text: a search says so and asks for it once", async () => {
      const w = store({ text: null });
      const a = await host(w, "that many");
      await host(w, "keyword: flying");
      same("no card text: a search says so and asks for it once", [a.said, a.changed, w.refreshes, kinds(w)],
        ["Custom bans: the card text isn't downloaded yet; it is being fetched. Search again in a minute.", false, 1, []]);
    });
    await check("no card text: card names still work (the engine's names)", async () => {
      const w = store({ text: null });
      await host(w, "lightning bolt"); await host(w, "colour: red");
      same("no card text: card names still work (the engine's names)", [kinds(w), w.cb.message().body.split("\n")[0]], [["card:Lightning Bolt", "colour:R"], "Custom bans (house rules, every format): 2 rules. Host only."]);
    });
    await check("no card text: a deck under a colour ban isn't let through; card bans still checked", async () => {
      const w = store({ text: null });
      await host(w, "lightning bolt"); await host(w, "colour: red");
      same("no card text: a deck under a colour ban isn't let through; card bans still checked", w.cb.deckProblems(["Lightning Bolt"]), ["custom bans (house rules): Lightning Bolt",
        "custom bans (house rules): the card text isn't downloaded yet, so the colour, keyword and text bans can't be checked; it is being fetched: press READY again in a minute"]);
    });
    await check("no card text: once it arrives the file is read, and the asker told", async () => {
      const w = store({ text: null });
      await host(w, "that many");
      await new Promise((r) => setImmediate(r));
      fs.writeFileSync(w.textFile, JSON.stringify(TEXT));
      await host(w, "that many");
      same("no card text: once it arrives the file is read, and the asker told", [w.fetchedText, w.cb._search()?.names], [[false], ["Abhorrent Overlord"]]);
    });

    await check("no card text: a broken card text file is deleted and asked for again", async () => {
      const w = store({ text: null });
      fs.writeFileSync(w.textFile, "{ cut off");
      const r = await host(w, "that many");
      same("no card text: a broken card text file is deleted and asked for again", [fs.existsSync(w.textFile), w.refreshes, /isn't downloaded yet/.test(r.said)], [false, 1, true]);
    });
    await check("no card text: a refresh that waits for a game's end is asked again at the next search, and said as waiting", async () => {
      const got = [];
      const w = store({ text: null });
      w.cb = CB.createCustomBans({ file: w.file, textFile: () => w.textFile, refreshText: async () => { w.refreshes++; return { changed: false, waiting: true }; },
        onTextFetched: (ok, res) => got.push([ok, !!res?.waiting]), now: () => w.clock, log: () => {} });
      await host(w, "that many");
      await new Promise((r) => setImmediate(r));
      await host(w, "that many");
      await new Promise((r) => setImmediate(r));
      same("no card text: a refresh that waits for a game's end is asked again at the next search, and said as waiting", [w.refreshes, got], [2, [[false, true], [false, true]]]);
    });

    // ── legality.js writes the card text ──
    await check("legality: the reduction keeps each card's text under every name the cache has", async () => {
      const out = L.newReduction();
      L.reduceOracleLine(JSON.stringify({ name: "Fire // Ice", layout: "split", color_identity: ["U", "R"], legalities: {}, keywords: [], type_line: "Instant // Instant",
        card_faces: [{ name: "Fire", oracle_text: "A." }, { name: "Ice", oracle_text: "B." }] }), out);
      L.reduceOracleLine(JSON.stringify({ name: "Storm Crow", layout: "normal", color_identity: ["U"], legalities: {}, keywords: ["Flying"], type_line: "Creature — Bird", oracle_text: "Flying" }), out);
      const t = L.finishText(out, { updatedAt: "2026-12-01" });
      same("legality: the reduction keeps each card's text under every name the cache has", [Object.keys(t.cards), t.cards.fire, t.cards["storm crow"], t.updatedAt],
        [["fire", "fire // ice", "ice", "storm crow"], { n: "Fire // Ice", t: "Instant // Instant", o: "A.\n//\nB.", k: [], ci: "UR" }, { n: "Storm Crow", t: "Creature — Bird", o: "Flying", k: ["Flying"], ci: "U" }, "2026-12-01"]);
    });
    await check("legality: a refresh writes card-text.json beside the cache; asked for text, the same day's file is downloaded", async () => {
      const sub = fs.mkdtempSync(path.join(dir, "refresh-"));
      const cacheFile = path.join(sub, "legality-cache.json");
      const line = (name) => JSON.stringify({ name, layout: "normal", color_identity: [], legalities: { commander: "legal" }, keywords: [], type_line: "Artifact", oracle_text: "{T}: Add {C}{C}." });
      let downloads = 0;
      const fetch = async (u) => {
        if (String(u) === L.META_URL) return Response.json({ updated_at: "2026-12-01T10:00:00.000+00:00", jsonl_download_uri: "https://x.test/oracle.jsonl" });
        downloads++;
        return new Response([line("Sol Ring"), line("Mind Stone")].join("\n"), { status: 200 });
      };
      L._reset();
      L.configure({ cacheFile, forgeFile: path.join(sub, "none.json"), minCards: 1, fetch, now: () => Date.parse("2026-12-01T12:00:00Z"), log: () => {}, busy: () => false,
        runWorker: (job) => W.downloadAndReduce({ ...job, fetch }) });
      await L.refreshLegality({ force: true });
      const textFile = path.join(sub, "card-text.json");
      const first = fs.existsSync(textFile) ? Object.keys(JSON.parse(fs.readFileSync(textFile, "utf8")).cards) : null;
      fs.unlinkSync(textFile);
      const plain = await L.refreshLegality({ force: true });
      const withText = await L.refreshLegality({ force: true, text: true });
      same("legality: a refresh writes card-text.json beside the cache; asked for text, the same day's file is downloaded",
        [L.textFile() === textFile, first, plain.summary.includes("up to date"), downloads, fs.existsSync(textFile), fs.readdirSync(sub).filter((f) => f.endsWith(".tmp"))],
        [true, ["mind stone", "sol ring"], true, 2, true, []]);
      L._reset();
    });

    // ── the bridge ──
    await bridgeChecks();
  } catch (e) { ok("the test ran to the end", false, e.stack || e.message); }
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  process.stdout.write(`${failed ? `\n${failed} failed` : "all passed"} (${passed} checks)\n`);
  process.exit(failed ? 1 : 0);
})();

async function bridgeChecks() {
  const H = require("./bridge-harness");
  const h = H.load();
  const send = async (t, m) => { h.B.onTTS({ t, json: JSON.stringify(m) }); await h.flush(); };
  const since = (i, t) => h.effects.slice(i).filter((e) => e.tts?.t === t).map((e) => e.tts);
  // (padded to 100 with the commander by Mountains, on-colour for both commanders: Casual Commander blocks a deck that
  // isn't 100 since 2026-12-10)
  const deck = (names, cmd = "Kenrith, the Returned King") => ({ deckName: "Test", commander: [{ n: cmd }],
    library: [...names, ...Array(99 - names.length).fill("Mountain")].map((x) => ({ n: x })) });
  let results = {};
  try {
    h.B._customBans._setText(TEXT);
    let i = h.effects.length;
    await send("hello", {});
    const hello = since(i, "customBans");
    i = h.effects.length;
    await send("custombans", { color: "Red", host: false, body: "", search: "sol ring" });
    const notHost = since(i, "customBans");
    i = h.effects.length;
    await send("custombans", { color: "Red", host: false, body: "Banned now:\n(none)" });
    const notHostTab = since(i, "customBans");
    i = h.effects.length;
    await send("custombans", { color: "White", host: true, body: "", search: "sol ring" });
    const banned = since(i, "customBans");
    const saved = h.effects.slice(i).filter((e) => e.writeFile || e.rename).map((e) => e.writeFile || e.rename.join(">"));
    i = h.effects.length;
    await send("decks", { seats: { Blue: deck(["Sol Ring", "Mountain"]) }, request: 1 });
    const refused = { chat: since(i, "chat").map((c) => c.text).find((t) => t.includes("custom bans"))?.split("\nAlso:")[0], ready: !!h.B._readyDecks.Blue };
    await send("decks", { seats: { Blue: deck(["Rhystic Study", "Mountain"]), Red: deck(["Lightning Bolt", "Bonecrusher Giant", "Mountain"], "Neheb, the Eternal") }, request: 2 });
    const hash1 = h.B._customBans.hash();
    const readied = { Blue: h.B._readyDecks.Blue?.bans, Red: h.B._readyDecks.Red?.bans, readyFor: h.B._readyFor("Red", "commander") };
    // (Red's commander is Neheb, the Eternal, a red legendary the card text sample doesn't hold: Bonecrusher Giant, its
    // commander before, isn't legendary, and Casual Commander blocks that since 2026-12-10; the sample's one legendary,
    // Kenrith, is blue too, so the blue ban below would drop Red as well)
    // (between games: a change re-checks; Blue's blue card drops it, Red passes with the new hash)
    i = h.effects.length;
    await send("custombans", { color: "White", host: true, body: "", search: "colour: blue" });
    const recheck = { reports: since(i, "deckReport"), blueChat: since(i, "chat").filter((c) => c.color === "Blue").map((c) => c.text), blue: !!h.B._readyDecks.Blue,
      redBans: h.B._readyDecks.Red?.bans, newHash: h.B._customBans.hash() };
    // (changed without the re-check, as during a game: the old READY is stale and the start says why)
    await h.B._customBans.handle({ host: true, search: "keyword: cascade" });
    i = h.effects.length;
    await send("start", { color: "Red", seats: ["Red"], bots: 1, requireReady: true });
    const start = { chat: since(i, "chat").map((c) => c.text), game: !!h.B._getGame(), readyFor: h.B._readyFor("Red", "commander") };
    results = { hello, notHost, notHostTab, banned, saved, refused, hash1, readied, recheck, start };
  } catch (e) { results.threw = e.stack || e.message; } finally { H.restore(); }
  if (results.threw) process.stdout.write(`(the bridge run threw: ${results.threw.slice(0, 300)})\n`);
  const { hello, notHost, notHostTab, banned, saved, refused, hash1, readied, recheck, start } = results;
  const named = (name, fn) => check(name, () => fn(name));
  await named("bridge: a non-host's press with a tab: write false, so the host's ticking isn't overwritten", (name) => same(name, notHostTab.map((m) => [m.write, m.changed]), [[false, false]]));
  await named("bridge: the answer carries the list's hash the table sends back", (name) => same(name, banned.map((m) => [m.list === hash1, hash1 !== ""]), [[true, true]]));
  await named("bridge: hello sends the tab's body", (name) => same(name, hello.map((m) => [m.rules, m.changed, m.said, m.body.includes("(none)")]), [[0, false, undefined, true]]));
  await named("bridge: a non-host's search refused", (name) => same(name, notHost.map((m) => [m.rules, m.changed, m.color, m.said.split("\n")[0]]), [[0, false, "Red", "Only the host can change custom bans."]]));
  await named("bridge: the host's search bans, said to the host, the file saved", (name) => same(name, [banned.map((m) => [m.rules, m.cards, m.changed, m.color, m.said]), saved],
    [[[1, 1, true, "White", "Banned: Sol Ring."]], ["custom-bans.json.tmp", "custom-bans.json.tmp>custom-bans.json"]]));
  await named("bridge: a deck with a custom-banned card is refused, the line in its alert", (name) => same(name, refused, { chat: "[MTG] Blue (Test): not ready.\n- custom bans (house rules): Sol Ring", ready: false }));
  await named("bridge: a ready deck carries the custom bans hash", (name) => same(name, readied, { Blue: hash1, Red: hash1, readyFor: true }));
  await named("bridge: a change between games re-checks the READY decks", (name) => same(name, [recheck.reports.map((r) => [r.ready, r.checked]), recheck.blue, recheck.redBans === recheck.newHash && recheck.newHash !== hash1,
    recheck.blueChat[0]], [[[[], ["Blue"]]], false, true,
    "[MTG] Blue (Test): not ready.\n- custom bans (house rules): blue in colour identity: Kenrith, the Returned King, Rhystic Study\nThe host changed the custom bans since your READY: change the deck and press READY again."]));
  await named("bridge: a READY under older custom bans can't start", (name) => same(name, [start.game, start.readyFor, start.chat.find((t) => t.includes("older custom bans"))],
    [false, false, "[MTG] Not started: Red's deck was checked under older custom bans (the host changed them; see the Notebook, tab \"Custom bans\"): press READY again."]));
}
