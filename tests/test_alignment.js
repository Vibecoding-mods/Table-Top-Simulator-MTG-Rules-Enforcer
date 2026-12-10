// Keeping the bridge, table and engine aligned: the version compare (bridge/versions.js), the save patcher's choices
// (tools/patch-save.js), the logs of the table's own check and of the bridge's guesses, and the status box lines.
//   node tests/test_alignment.js
const harness = require("./bridge-harness");
const versions = require("../bridge/versions");
const { patch, heldBy, unheld, stamped, rewrite } = require("../tools/patch-save");
const holds = require("../tools/deploy-holds.json");
const { livePassed, GATES, NOT_GATES } = require("../tools/deploy");
const { buildSave } = require("./golden/table-run");

let failed = 0, passed = 0;
// (writes to stdout directly: the harness replaces console.log while a bridge is loaded)
const ok = (name, cond, why) => { if (cond) passed++; else { failed++; process.stdout.write(`FAIL ${name}${why ? `: ${why}` : ""}\n`); } };
const same = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

// the compare, one thing out of step at a time
{
  const deployed = { bridge: "b1", table: "t1", node: "n1", relay: "r1" };
  const now = { bridge: "b1", table: "t1", node: "n1", relay: "r1" };
  const one = (name, change, word) => {
    const said = versions.outOfStep({ ...now, ...change }, deployed);
    ok(`out of step: ${name}`, said.length === 1 && said[0].includes(word), JSON.stringify(said));
  };
  same("in step: nothing to say", versions.outOfStep(now, deployed), []);
  same("in step: the table hasn't said hello yet", versions.outOfStep({ ...now, table: undefined }, deployed), []);
  one("another bridge", { bridge: "b2" }, "bridge");
  one("another table", { table: "t2" }, "isn't the deployed one");
  one("a table from before stamps", { table: null }, "no version");
  one("a table built from source", { table: "dev" }, "built from source");
  one("another engine", { node: "n2" }, "engine");
  one("another relay", { relay: "r2" }, "relay");
  one("Docker down", { node: null, relay: null }, "Docker");
  same("no deploy on record says only that", versions.outOfStep({ ...now, bridge: "other" }, null).length, 1);
}

// the save patcher: what it takes, what it holds, and the version
{
  const stampLine = 'function engineStamp() return "dev" end';
  const hold = { "the list": "engineAutoList" };
  const save = ["a", "b", "c", "d", stampLine].join("\n");
  const built = ["a", "B", "c", "engineAutoList()", "d", "e", stampLine].join("\n");
  const r = patch(save, built, hold);
  ok("patch: a plain change is taken", r.script.split("\n")[1] === "B", r.script);
  ok("patch: a hunk with held text stays out", !r.script.includes("engineAutoList"), r.script);
  ok("patch: a hold is reported by name", r.held.length === 1 && r.held[0].by === "the list", JSON.stringify(r.held));
  ok("patch: a new line is taken", r.script.split("\n").includes("e"), r.script);
  ok("patch: the script says its version", r.script.includes(`return "${r.stamp}" end`), r.script);
  same("patch: run again on its own output, nothing more to take", patch(r.script, built, hold).taken.length, 0);
  same("patch: run again, the same version", patch(r.script, built, hold).stamp, r.stamp);
  ok("patch: another script, another version", stamped(`x\n${stampLine}`).stamp !== stamped(`y\n${stampLine}`).stamp);
  // (a hunk that changes the line count, ahead of another: applied in the wrong order the later one lands on the wrong line)
  const grown = patch(["a", "b", "c", "d", stampLine].join("\n"), ["a", "new 1", "new 2", "b", "c", "D", stampLine].join("\n"), {}).script.split("\n");
  same("patch: an earlier insert doesn't move a later change", grown.slice(0, 6), ["a", "new 1", "new 2", "b", "c", "D"]);
  const lost = { by: "the list", gone: ["engineAutoList()", "  "], added: ["a fix beside it"] };
  same("patch: a held hunk says what else goes with it", unheld(lost, hold), ["a fix beside it"]);
  // (git calls a file with a NUL in it binary and gives no hunks: nothing could be patched, and it must say so)
  let binary = null;
  try { patch(["a\0", stampLine].join("\n"), ["b", stampLine].join("\n"), {}); } catch (e) { binary = e.message; }
  same("patch: a diff that can't rebuild the script stops it", binary, "the diff doesn't rebuild the script: nothing changed");
  same("patch: a script with no newline at the end", patch(["a", stampLine].join("\n"), ["a", "b", stampLine, ""].join("\n"), {}).script.split("\n").slice(0, 2), ["a", "b"]);
  // (the real holds: the Auto-resolve dropdown is back on the table, the user's call 2026-11-06, so it is held no more;
  // a hold left in would keep it, and the tool cover that moves with it, out of every push. Its lines in the table as
  // built, first: a hold of a line that isn't there would pass these for nothing.)
  const dropdown = (t) => heldBy({ gone: [], added: [t] }, holds);
  const tableLines = buildSave().LuaScript.split("\n");
  // (the tool cover that moved with it is gone: it floated as black boxes, docs/engine-ui-spec.md 2.2)
  const dropdownLines = ["function engineAutoListXml()", '  elseif m.t == "autostate" then engineOnAutoState(m)'];
  same("the table as built has the dropdown", dropdownLines.filter((l) => !tableLines.includes(l)), []);
  same("the real holds let the dropdown through", dropdownLines.filter(dropdown), []);
  same("the real holds keep no line of the table out", tableLines.filter(dropdown).slice(0, 3), []);
  ok("the real holds let the rest through", dropdown("function engineSelfCheck()") === null);
}

// the save's file: the script's text replaced, every other byte as TTS wrote it
{
  const raw = (script) => `{\n  "SaveName": "x",\n  "Note":   "spaced \\u00e9",\n  "LuaScript": ${JSON.stringify(script)},\n  "ObjectStates": [ 1.50 ]\n}\n`;
  const out = rewrite(raw("old\nscript"), "new\nscript");
  same("rewrite: only the script's text moves", out, raw("new\nscript"));
  same("rewrite: a script with CRLF keeps it", JSON.parse(rewrite(raw("a\r\nb"), "c\nd")).LuaScript, "c\r\nd");
  const refuses = (text) => { try { rewrite(text, "new"); return false; } catch (e) { return e.message.includes("nothing changed"); } };
  ok("rewrite: a script written another way stops it", refuses(raw("caf\u00e9").replace("caf\u00e9", "caf\\u00e9")));
  ok("rewrite: the same text twice stops it", refuses(`{"Note": "same", "LuaScript": "same"}`));
}

// the status pieces (docs/status-objects-spec.md): a save from before them gets the built table's pieces, at the front
// of ObjectStates, every other byte as it was; once they are there nothing more is added; a GUID the save uses for
// something else stops it. And the real path: the user's kind of save (the built table without its pieces, plus a deck
// of their own) gets every piece the built script names, parked and locked, and loads with them parked and hidden.
{
  const { statusGuids, addPieces } = require("../tools/patch-save");
  const script = 'x\nENGINE_STATUS_PIECES = {\n  { mark = "MONARCH", objs = { { g = "aaa111", x = 1, z = 2 } } },\n  { mark = "POISON", objs = { { g = "bbb222", x = 1, z = 2, seat = "White" }, { g = "ccc333", x = 1, z = 3, seat = "Red" } } },\n}\nENGINE_DAY_NIGHT = { states = { "ddd444", "eee555" }, y = 1 }\n';
  same("pieces: the GUIDs the built script names, Day // Night by its first state", statusGuids(script), ["aaa111", "bbb222", "ccc333", "ddd444"]);
  same("pieces: a script without the list names none", statusGuids("x\n"), []);
  const obj = (g, more = {}) => ({ GUID: g, Name: "Card", Nickname: `n ${g}`, Transform: { posY: -30 }, ...more });
  const built = { LuaScript: script, ObjectStates: [obj("aaa111"), obj("bbb222"), obj("ccc333"), obj("ddd444", { States: { 2: obj("eee555") } }), obj("zzz999")] };
  const raw = `{\n  "SaveName": "mine",\n  "Note": "spaced  \\u00e9",\n  "ObjectStates": [\n    {\n      "GUID": "deck01",\n      "Name": "Deck"\n    }\n  ],\n  "LuaScript": "s"\n}\n`;
  // (a throw is a named failure, not a crash that takes the later checks with it)
  const safe = (fn) => { try { return fn(); } catch (e) { return { raw: JSON.stringify({ ObjectStates: [] }), added: [], threw: e.message }; } };
  const r = safe(() => addPieces(raw, built));
  ok("pieces: precondition, adding them to a save from before doesn't throw", !r.threw, r.threw);
  const back = JSON.parse(r.raw);
  same("pieces: the four missing pieces go in at the front, the save's own objects after them", back.ObjectStates.map((o) => o.GUID), ["aaa111", "bbb222", "ccc333", "ddd444", "deck01"]);
  ok("pieces: every other byte as it was", r.raw.startsWith(raw.slice(0, raw.indexOf("[") + 1)) && r.raw.endsWith(raw.slice(raw.indexOf("    {\n      \"GUID\": \"deck01\""))), r.raw.slice(0, 200));
  same("pieces: what was added is said", r.added.length, 4);
  same("pieces: run again, nothing more", safe(() => addPieces(r.raw, built)).raw, r.raw);
  // (a throw is a named failure here, not a crash that takes the later checks with it)
  same("pieces: a save with no objects gets them too", JSON.parse(safe(() => addPieces(`{"ObjectStates": [], "LuaScript": "s"}`, built)).raw).ObjectStates.length, 4);
  const refuses = (text, b, word) => { try { addPieces(text, b); return false; } catch (e) { return e.message.includes(word); } };
  ok("pieces: a GUID the save uses for something else stops it (Night's, inside a deck)", refuses(`{"ObjectStates": [{"GUID": "deck01", "ContainedObjects": [{"GUID": "eee555"}]}]}`, built, "something else"));
  ok("pieces: a piece the script names and the build hasn't got stops it", refuses(raw, { ...built, ObjectStates: built.ObjectStates.slice(1) }, "hasn't got it"));
  same("pieces: a built script without the list adds nothing", addPieces(raw, { LuaScript: "x", ObjectStates: built.ObjectStates }).raw, raw);
  // (a table saved at night: TTS writes Night on top with Day in its States; the piece is there, nothing is added)
  const night = JSON.parse(r.raw);
  night.ObjectStates = night.ObjectStates.map((o) => (o.GUID === "ddd444" ? obj("eee555", { States: { 1: obj("ddd444") } }) : o));
  const nightRaw = JSON.stringify(night, null, 2);
  const n1 = safe(() => addPieces(nightRaw, built));
  ok("pieces: a save with Day // Night saved at night (Night on top, Day in its States) doesn't throw", !n1.threw, n1.threw);
  same("pieces: ... and adds nothing, every byte as it was", [n1.added.length, n1.raw === nightRaw], [0, true]);
  // (the same with the real build: every piece there, Day // Night turned to Night by its own States)
  const realAll = buildSave();
  const dn = realAll.ObjectStates.findIndex((o) => o.GUID === "4e8c7b");
  const dayObj = realAll.ObjectStates[dn];
  const nightKey = Object.keys(dayObj.States || {})[0];
  const nightObj = { ...dayObj.States[nightKey], States: { 1: { ...dayObj, States: undefined } } };
  realAll.ObjectStates[dn] = nightObj;
  const realNightRaw = JSON.stringify(realAll, null, 2);
  const n2 = safe(() => addPieces(realNightRaw, buildSave()));
  ok("pieces: precondition, the real Day // Night has a Night state (cdf2d2)", !!nightObj && nightObj.GUID === "cdf2d2", nightObj && nightObj.GUID);
  same("pieces: the real build saved at night: no throw, nothing added", [n2.threw || "", n2.added.length], ["", 0]);
  // (the real build: the user's kind of save is the engine table from before the pieces, with a deck of their own)
  const real = buildSave();
  const names = statusGuids(real.LuaScript);
  ok("pieces: precondition, the built script names 23 pieces and Day // Night, all in the build", names.length === 24 && names.every((g) => real.ObjectStates.some((o) => o.GUID === g)), `${names.length}`);
  const older = { ...real, ObjectStates: [...real.ObjectStates.filter((o) => !names.includes(o.GUID)), { GUID: "deck77", Name: "Deck", Nickname: "my deck", Transform: { posX: 20, posY: 1, posZ: -20 } }] };
  const olderRaw = JSON.stringify(older, null, 2);
  const up = safe(() => addPieces(olderRaw, real));
  const upSave = JSON.parse(up.raw);
  const got = upSave.ObjectStates.filter((o) => names.includes(o.GUID));
  ok("pieces: the user's kind of save gets every piece, parked at y -30 and locked, their deck kept", got.length === 24 && got.every((o) => o.Transform.posY === -30 && o.Locked) && upSave.ObjectStates.some((o) => o.GUID === "deck77"), `${got.length}`);
  same("pieces: the user's save is unchanged but for them", JSON.stringify(upSave.ObjectStates.slice(24)), JSON.stringify(older.ObjectStates));
  const { simulate } = require("./lua/run-sim");
  const t = simulate({ save: upSave, steps: [{ frames: 40 }, { lua: `local n, bad = 0, {} for _, g in ipairs({ "${names.join('", "')}" }) do local o = getObjectFromGUID(g) if o then n = n + 1 if o.getPosition().y ~= -30 or #(o.__d.invisibleTo or {}) < 6 then bad[#bad + 1] = g end end end return n .. " " .. table.concat(bad, ",")`, mark: "loaded" }] });
  same("pieces: the patched save loads with every piece parked and invisible to every colour", [t.errors.length, String((t.steps.find((s) => s.step === "loaded") || {}).value)], [0, "24 "]);
  // (the mana counters, 2026-11-24: a save from before them, the user's TS_Save_1, gets the built table's 24 the same way)
  const { manaGuids } = require("../tools/patch-save");
  const mana = manaGuids(real.LuaScript);
  same("mana: a script without the list names none", manaGuids("x\nENGINE_STATUS_PIECES = {\n  { objs = { { g = \"aaa111\" } } },\n}\n"), []);
  ok("mana: precondition, the built script names 24 mana counters (six colours, four seats), all in the build, none a status piece", mana.length === 24 && mana.every((g) => real.ObjectStates.some((o) => o.GUID === g)) && !mana.some((g) => names.includes(g)), `${mana.length}`);
  const noMana = { ...real, ObjectStates: real.ObjectStates.filter((o) => !mana.includes(o.GUID)) };
  const noManaRaw = JSON.stringify(noMana, null, 2);
  const um = safe(() => addPieces(noManaRaw, real));
  const umSave = JSON.parse(um.raw);
  const gotMana = umSave.ObjectStates.filter((o) => mana.includes(o.GUID));
  ok("mana: a save without them gets all 24, parked at y -30, locked, faded, without a script", !um.threw && gotMana.length === 24 && gotMana.every((o) => o.Transform.posY === -30 && o.Locked && o.ColorDiffuse.a === 0 && o.LuaScript === ""), um.threw || `${gotMana.length}`);
  same("mana: ... and nothing else changes", JSON.stringify(umSave.ObjectStates.slice(24)), JSON.stringify(noMana.ObjectStates));
  same("mana: run again, nothing more", safe(() => addPieces(um.raw, real)).raw, um.raw);
}

// deploy: only a line saying it passed is a pass, and every table and bridge gate on disk is in the list
{
  ok("deploy: a passed live test counts", livePassed("pass: x\nPASSED: 3 of 3 checks\n"));
  ok("deploy: a failed live test doesn't", !livePassed("FAILED: 2 of 3 checks\n"));
  ok("deploy: an empty log doesn't", !livePassed(""));
  ok("deploy: a crash doesn't", !livePassed("Error: socket hang up\n"));
  // every test on disk is a gate, or in deploy.js's NOT_GATES with a reason; never both, and no name without its file
  const onDisk = require("fs").readdirSync(__dirname).filter((n) => /^test_.*\.js$/.test(n)).map((n) => n.replace(/\.js$/, ""));
  same("deploy: no gate left out", onDisk.filter((n) => !GATES.includes(n) && !(n in NOT_GATES)), []);
  same("deploy: a test skipped as a gate says why", Object.entries(NOT_GATES).filter(([, why]) => typeof why !== "string" || why.trim().length < 10).map(([n]) => n), []);
  same("deploy: no test both a gate and skipped", Object.keys(NOT_GATES).filter((n) => GATES.includes(n)), []);
  same("deploy: every gate and skipped test has its file", [...GATES, ...Object.keys(NOT_GATES)].filter((n) => !onDisk.includes(n)), []);
  same("deploy: no gate twice", GATES.filter((n, i) => GATES.indexOf(n) !== i), []);
}

// the bridge's version covers all our code in it
{
  const fs = require("fs"), path = require("path");
  const local = new Set(versions.BRIDGE_FILES.map((f) => path.basename(f)));
  for (const f of versions.BRIDGE_FILES) for (const m of fs.readFileSync(f, "utf8").matchAll(/require\("\.\/([\w-]+)"\)/g)) ok(`version: ${path.basename(f)} loads ${m[1]}, which it covers`, local.has(`${m[1]}.js`));
  ok("version: the bridge has files and a hash", versions.BRIDGE_FILES.length >= 4 && !!versions.bridgeHash());
  {
    // a change in any file moves the hash: read each file with one byte appended, in turn, and compare
    const base = versions.bridgeHash(), real = fs.readFileSync;
    const stillAt = [];
    try {
      for (const target of versions.BRIDGE_FILES) {
        fs.readFileSync = (p, ...a) => { const r = real(p, ...a); return path.resolve(String(p)) === path.resolve(target) ? r + " " : r; };
        if (versions.bridgeHash() === base) stillAt.push(path.basename(target));
      }
    } finally { fs.readFileSync = real; }
    ok("version: a change in any file moves it", stillAt.length === 0 && versions.bridgeHash() === base, `hash unmoved by a change in ${stillAt.join(", ")}`);
  }
  // (the table's source hash covers every file make-table.js builds the table from: a changed bracket-links.lua
  // that wasn't counted left the bridge's "out of step" warning quiet)
  same("version: the table's source is make-table.js's PATCHER_FILES", versions.TABLE_SOURCE.map((f) => path.basename(f)).sort(), [...require("../tools/make-table.js").PATCHER_FILES].sort());
}

// the version the table says reaches the compare, by whichever message comes first
{
  const real = versions.containerImages;
  versions.containerImages = (done) => done({ node: "n", relay: "r" });
  const stampOf = (h) => { let t; h.B.versionsNow((now) => { t = now.table; }); return t; };
  let h = harness.load();
  same("stamp: nothing said yet", stampOf(h), undefined);
  h.B.onTTS({ t: "check", turn: 1, step: "main1", ms: 1, problems: "", stamp: "from-check" });
  same("stamp: a check says it", stampOf(h), "from-check");
  harness.restore();
  h = harness.load();
  h.B.onTTS({ t: "hello", stamp: "from-hello" });
  same("stamp: a hello says it", stampOf(h), "from-hello");
  h.B.onTTS({ t: "check", turn: 1, step: "main1", ms: 1, problems: "" });
  same("stamp: a message without one leaves it", stampOf(h), "from-hello");
  harness.restore();
  h = harness.load();
  h.B.onTTS({ t: "hello" });
  same("stamp: a hello with none is a table older than stamps", stampOf(h), null);
  const before = h.effects.length;
  h.B.warnOutOfStep({ bridge: "b", table: "old", node: "n", relay: "r" }, { bridge: "b", table: "new", node: "n", relay: "r" });
  ok("stamp: a table out of step is said in chat", JSON.stringify(h.effects.slice(before)).includes("deployed one"), JSON.stringify(h.effects.slice(before)));
  harness.restore();
  versions.containerImages = real;
}

// the table's check: counted, and nothing goes to the table
{
  const h = harness.load();
  const before = h.effects.length;
  h.B.onTTS({ t: "check", turn: 3, step: "main1", ms: 12, problems: "one is wrong\ntwo is wrong" });
  h.B.onTTS({ t: "check", turn: 4, step: "main1", ms: 5, problems: "" });
  same("check: runs counted", h.B.alignment.checks, 2);
  same("check: problems counted", h.B.alignment.problems, 2);
  same("check: the slowest run kept", h.B.alignment.slowestMs, 12);
  same("check: nothing reached the table", h.effects.slice(before).filter((e) => e.tts), []);
  harness.restore();
}

// the guesses: only where the feed is on and didn't cover it
{
  const ZONES = ["library", "hand", "graveyard", "exile", "battlefield", "command"];
  const blank = () => ({ turn: 3, step: "main1", activePlayerId: "player-0", stack: [], zones: ["player-0", "player-1"].flatMap((ownerId) => ZONES.map((zone) => ({ zone, ownerId, cards: [], count: 0 }))) });
  const put = (b, zone, id, name) => b.zones.find((x) => x.zone === zone && x.ownerId === "player-0").cards.push({ id, identity: { name }, types: ["Creature"], controllerId: "player-0" });
  const setup = (h, seq = 10) => {
    const seat = new h.B.Seat("Blue", "neheb_minotaur_commander");
    seat.slot = "player-0";
    h.B._setGame({ seats: new Map([["Blue", seat]]), bots: 1, total: 2, playerOrder: [], slotNames: { "player-0": "Blue", "player-1": "AI 1" }, slotColor: { "player-0": "Blue", "player-1": "White" },
      started: true, fromTable: true, sentStatic: {}, sentZones: {}, eventSeq: seq });
  };
  const between = (events) => {
    const h = harness.load();
    setup(h);
    const a = blank(), b = blank();
    put(a, "battlefield", "gone-1", "Grizzly Bears");
    put(b, "battlefield", "new-1", "Hill Giant");
    const facts = h.B.engineFacts(events);
    const lines = h.B.logEvents(h.B.logSnapshot(a), h.B.logSnapshot(b), b, facts);
    const g = { ...h.B.alignment.guesses };
    harness.restore();
    return { g, lines };
  };
  const ev = (seq, cardId, from, to) => ({ seq, cardId, from, to, ownerId: "player-0" });
  same("guess: a feed that covers both moves guesses nothing", between([ev(11, "gone-1", "Battlefield", "Graveyard"), ev(12, "new-1", "Hand", "Battlefield")]).g, {});
  same("guess: an arrival the feed didn't say", between([ev(11, "gone-1", "Battlefield", "Graveyard")]).g, { arrival: 1 });
  same("guess: a departure the feed didn't say", between([ev(11, "new-1", "Hand", "Battlefield")]).g, { departure: 1 });
  same("guess: a gap in the feed", between([ev(13, "gone-1", "Battlefield", "Graveyard")]).g, { "feed gap": 1 });
  same("guess: one event missed is a gap", between([ev(12, "gone-1", "Battlefield", "Graveyard")]).g, { "feed gap": 1 });
  same("guess: a board with no events at all isn't a guess", between([]).g, {});
  const none = between(undefined);
  same("guess: no feed is said once for the game", none.g, { "no feed": 1 });
  {
    const h = harness.load();
    setup(h);
    h.B.engineFacts(undefined); h.B.engineFacts(undefined);
    same("guess: no feed, twice, is one note", h.B.alignment.guesses, { "no feed": 1 });
    harness.restore();
  }
}

// the status box: what Forge knows that the table didn't show
{
  const h = harness.load();
  h.B._setGame({ seats: new Map(), slotColor: { "player-0": "Blue" }, sentStatic: {} });
  const bear = { id: "c1", identity: { name: "Grizzly Bears" }, types: ["Creature"], controllerId: "player-0" };
  const kw = (extra, active = null) => h.B.tableCard({ ...bear, ...extra }, { active }).kw || [];
  same("box: sick on its controller's turn", kw({ summoningSick: true }, "player-0"), ["Summoning sick"]);
  same("box: sick on another player's turn says nothing", kw({ summoningSick: true }, "player-1"), []);
  same("box: not sick says nothing", kw({}, "player-0"), []);
  same("box: a card off the battlefield says nothing (no active turn passed)", kw({ summoningSick: true }), []);
  same("box: a sick artifact says nothing", h.B.tableCard({ ...bear, types: ["Artifact"], summoningSick: true }, { active: "player-0" }).kw || [], []);
  same("box: crewed", kw({ isCrewed: true }), ["Crewed"]);
  // (counters leave a card that moves, CR 122.2: said for exile only, where suspend's time counters matter)
  const notes = (zone) => h.B.tableCard({ ...bear, counters: { TIME: 2, P1P1: 1 } }, { zone }).nt || [];
  same("notes: counters in exile", notes("exile"), ["2 time counters", "1 +1/+1 counter"]);
  same("notes: no counters in a graveyard", notes("graveyard"), []);
  same("box: bestowed", kw({ isBestowed: true }), ["Bestowed"]);
  same("box: Ring-bearer", kw({ isRingBearer: true }), ["Ring-bearer"]);
  same("box: a Saga's chapter", kw({ finalChapter: 3, counters: { LORE: 2 } }), ["Chapter 2 of 3"]);
  same("box: a Saga's chapter, the counter named in lower case", kw({ finalChapter: 3, counters: { lore: 1 } }), ["Chapter 1 of 3"]);
  same("box: a Class's level", kw({ classLevel: 2 }), ["Level 2"]);
  same("box: level 0 of a card that isn't a Class", kw({ classLevel: 0 }), []);
  harness.restore();
}

// ── the deploy also gives the save's Card Importer the built importer's script when that one has the DeckCheck links
// (an object script, which the Global patch never touches): only that object's script, every other byte as it was;
// once done, nothing more; an object the build hasn't changed, or whose script isn't in the file once, is left alone
{
  const { importerScripts } = require("../tools/patch-save");
  const oldImp = "function onLoad()\n  -- \"importer\" é\nend\n";
  const newImp = oldImp + "function deckcheckId(url)\n  return nil\nend\n";
  const raw = `{\n  "SaveName": "mine",\n  "ObjectStates": [\n    {\n      "GUID": "988e5e",\n      "Nickname": "Card Importer",\n      "LuaScript": ${JSON.stringify(oldImp)}\n    },\n    {\n      "GUID": "deck01",\n      "Name": "Deck",\n      "LuaScript": "x"\n    }\n  ],\n  "LuaScript": "g"\n}\n`;
  const built = { ObjectStates: [{ GUID: "988e5e", LuaScript: newImp }, { GUID: "deck01", LuaScript: "y" }] };
  let r;
  try { r = importerScripts(raw, built); } catch (e) { r = { raw, updated: [], skipped: [], threw: e.message }; }
  ok("importer: precondition, it doesn't throw", !r.threw, r.threw);
  const back = JSON.parse(r.raw);
  same("importer: the Card Importer gets the built script with the DeckCheck links", back.ObjectStates[0].LuaScript, newImp);
  same("importer: another object's script stays, even when the build's differs", back.ObjectStates[1].LuaScript, "x");
  ok("importer: every other byte as it was", r.raw.replace(JSON.stringify(newImp), JSON.stringify(oldImp)) === raw, r.raw.slice(0, 300));
  same("importer: what was updated is said", r.updated, ["Card Importer (988e5e)"]);
  const call = (a, b) => { try { return importerScripts(a, b); } catch (e) { return { raw: `threw: ${e.message}` }; } };
  same("importer: run again, nothing more", call(r.raw, built).raw, r.raw);
  // (an importer that already has an older copy of the DeckCheck code gets the fix too: the userdata fix, 2026-11-18)
  const newer = newImp + "-- fixed\n";
  const upd = call(r.raw, { ObjectStates: [{ GUID: "988e5e", LuaScript: newer }, { GUID: "deck01", LuaScript: "y" }] });
  same("importer: a newer DeckCheck script replaces an older one", (() => { try { return JSON.parse(upd.raw).ObjectStates[0].LuaScript; } catch (e) { return upd.raw; } })(), newer);
  same("importer: a build without the DeckCheck links changes nothing", call(raw, { ObjectStates: [{ GUID: "988e5e", LuaScript: oldImp + "-- other\n" }] }).raw, raw);
  const twice = raw.replace('"LuaScript": "g"', `"LuaScript": ${JSON.stringify(oldImp)}`);
  let t;
  try { t = importerScripts(twice, built); } catch (e) { t = { raw: "", skipped: [], threw: e.message }; }
  ok("importer: a script that isn't in the file once is left alone and named", t.raw === twice && t.skipped.includes("988e5e"), t.threw || JSON.stringify(t.skipped));
}

// every card the engine patch adds (engine/forge.patch) is in the bridge's list of the engine's cards: otherwise READY
// calls it unknown. 2026-11-19: the Star Trek cards were in the engine and the list was a month old, so Anthropological
// Mission was refused. (A rebuild: node tools/build-forge-card-index.js; deploy does it when the engine build changes.)
{
  const fs = require("fs"), path = require("path");
  const patchText = fs.readFileSync(path.join(__dirname, "..", "engine", "forge.patch"), "utf8");
  const list = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "bridge", "forge-cards.json"), "utf8"));
  const norm = (s) => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[’‘`]/g, "'").replace(/\s+/g, " ").trim().toLowerCase();
  const names = [];
  for (const file of patchText.split(/^diff --git /m)) {
    if (!/^\+\+\+ b\/forge-gui\/res\/cardsfolder\//m.test(file)) continue;
    const m = /^\+Name:(.+)$/m.exec(file);
    if (m) names.push(m[1].trim());
  }
  const missing = names.filter((n) => !(norm(n) in list.index));
  ok("card list: the patch's cards were found (precondition)", names.length > 300, `${names.length} names`);
  ok("card list: every card the engine patch adds is known to the bridge", missing.length === 0,
    `${missing.length} missing, e.g. ${missing.slice(0, 5).join(", ")}: run node tools/build-forge-card-index.js`);
  ok("card list: Anthropological Mission is known", norm("Anthropological Mission") in list.index);
}

process.stdout.write(failed ? `\n${failed} alignment checks failed (${passed} passed)\n` : `all ${passed} alignment checks pass\n`);
process.exit(failed ? 1 : 0);
