// The companion's update note (bridge.js onCompanionUpdate, companionNote; the table's side is engine-renderer.lua
// engineCompanion, tests/test_table_companion_note.js). The MTG Companion posts { available, current, whatsNew } to
// POST /companion-update; the bridge tells the table's host between games:
//  - the body checked: a release tag (vYYYY.MM.DD-HHMM) or null; whatsNew trimmed, lines over 120 characters, empty or
//    not text dropped, five at most; anything else refused with { ok: false, message }, as /tools does
//  - told when it arrives with no game on and the table connected; never while a game is running
//  - told after a game ends (the game-over question, or a game the engine stopped), and on the table's hello
//  - once per tag per table connection, plus once after each game end, never twice within 10 minutes
//  - null clears it: nothing more is said
//  - a browser's request (Origin) is refused as on every route
//   node tests/test_bridge_companion_note.js
const harness = require("./bridge-harness");

let failed = 0, passed = 0;
const ok = (name, cond, why) => { if (cond) passed++; else { failed++; process.stdout.write(`FAIL ${name}${why !== undefined ? `: ${String(why).slice(0, 400)}` : ""}\n`); } };
const same = (name, a, b) => ok(name, JSON.stringify(a) === JSON.stringify(b), `got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);

const TAG = "v2026.12.09-1800", TAG2 = "v2026.12.10-0930";
const NOTE = `MTG Companion: update ${TAG} is ready. Open the companion (tray icon) and press Update now; it never installs during a game.`;
const notes = (h, mark = 0) => h.effects.slice(mark).filter((e) => e.tts?.t === "companionNote").map((e) => e.tts);
const logs = (h, mark = 0) => h.effects.slice(mark).filter((e) => typeof e.log === "string" && e.log.includes("companion:")).map((e) => e.log);
const send = async (h, t, m) => { h.B.onTTS({ t, json: JSON.stringify(m) }); await h.flush(); };
const post = async (h, body) => { const r = h.B.onCompanionUpdate(body); await h.flush(); return r; };
// the frozen clock moved on (the harness's timers run in virtual time)
const wait = async (h, ms) => { global.setTimeout(() => {}, ms); await h.flush(); };
const MIN = 60 * 1000;

// a running game: Blue against one AI, as the table starts it
function playing(h) {
  const seat = new h.B.Seat("Blue", "neheb_minotaur_commander");
  seat.slot = "player-0";
  seat.board = { state: { gameView: { turn: 4, step: "main1", activePlayerId: "player-0", priorityPlayerId: "player-0", stack: [], zones: [],
    players: [{ id: "player-0", manaPool: {} }, { id: "player-1", manaPool: {} }] } } };
  h.B._setGame({ seats: new Map([["Blue", seat]]), bots: 1, total: 2, playerOrder: ["tts-Blue-ab12", "self-hosted-node-77-bot"],
    slotNames: { "player-0": "Blue", "player-1": "AI 1" }, slotColor: { "player-0": "Blue", "player-1": "White" },
    started: true, closing: false, fromTable: true, sentStatic: {}, sentZones: {} });
  return seat;
}
let promptId = 700;
const gameOver = async (h, seat) => { h.B.onPrompt(seat, { promptId: promptId++, decidingPlayerId: "player-0", input: { type: "gameOver" } }); await h.flush(); };

(async () => {
  // 1. the body checked
  {
    const h = harness.load();
    const u = h.B._companionUpdate;
    same("valid tag: ok", h.B.onCompanionUpdate({ available: TAG, current: "v2026.12.06-1405", whatsNew: ["One"] }), { ok: true });
    same("valid tag: stored", [u.available, u.current, u.whatsNew], [TAG, "v2026.12.06-1405", ["One"]]);
    same("null: ok and stored", [h.B.onCompanionUpdate({ available: null, current: "v2026.12.06-1405" }), u.available], [{ ok: true }, null]);
    for (const bad of ["2026.12.09-1800", "v2026.12.09-180", "v2026.12.09-18000", "v2026.12.09", " v2026.12.09-1800", "latest", 20261209, true]) {
      const r = h.B.onCompanionUpdate({ available: bad, whatsNew: [] });
      ok(`bad tag ${JSON.stringify(bad)}: refused with a message, nothing stored`, r.ok === false && /release tag/.test(r.message) && u.available === null, JSON.stringify(r));
    }
    ok("no available field: refused", h.B.onCompanionUpdate({ current: "x" }).ok === false);
    for (const bad of [null, [], "v2026.12.09-1800", 7]) ok(`body ${JSON.stringify(bad)}: refused`, h.B.onCompanionUpdate(bad).ok === false, JSON.stringify(h.B.onCompanionUpdate(bad)));
    const long = "x".repeat(121), edge = "y".repeat(120);
    h.B.onCompanionUpdate({ available: TAG, whatsNew: ["  Faster start  ", long, 5, "", "   ", null, edge, "Two", "Three", "Four", "Five", "Six"] });
    same("whatsNew: trimmed, too long / empty / not text dropped, five at most", u.whatsNew, ["Faster start", edge, "Two", "Three", "Four"]);
    h.B.onCompanionUpdate({ available: TAG, whatsNew: "not a list" });
    same("whatsNew not a list: none", u.whatsNew, []);
    h.B.onCompanionUpdate({ available: TAG, current: { v: 1 } });
    same("current not text: none", u.current, null);
    harness.restore();
  }
  // 2. idle, the table connected: told once; again with the same tag: not again; the log line once per change
  {
    const h = harness.load();
    await send(h, "hello", {});
    const mark = h.effects.length;
    same("idle: ok", await post(h, { available: TAG, current: "v2026.12.06-1405", whatsNew: ["Line one", "Line two"] }), { ok: true });
    same("idle: the host's note, with the release's lines", notes(h, mark), [{ t: "companionNote", text: NOTE, lines: ["Line one", "Line two"] }]);
    await post(h, { available: TAG, current: "v2026.12.06-1405", whatsNew: ["Line one", "Line two"] });
    await wait(h, 11 * MIN);
    await post(h, { available: TAG, current: "v2026.12.06-1405", whatsNew: ["Line one", "Line two"] });
    ok("the same tag again (even after 10 minutes): not told again on this connection", notes(h, mark).length === 1, JSON.stringify(notes(h, mark)));
    ok("one log line for the tag", logs(h, mark).length === 1 && /update v2026\.12\.09-1800 is ready/.test(logs(h, mark)[0]), JSON.stringify(logs(h, mark)));
    // a new tag is a new note (10 minutes have passed)
    const m2 = h.effects.length;
    await post(h, { available: TAG2, whatsNew: [] });
    ok("a new tag: told", notes(h, m2).length === 1 && notes(h, m2)[0].text.includes(TAG2), JSON.stringify(notes(h, m2)));
    ok("a new tag: logged", logs(h, m2).length === 1, JSON.stringify(logs(h, m2)));
    harness.restore();
  }
  // 3. the table not connected yet (a bridge restart, the companion's post first): told on its hello
  {
    const h = harness.load();
    await post(h, { available: TAG, whatsNew: [] });
    ok("table not connected: nothing sent", notes(h).length === 0, JSON.stringify(notes(h)));
    const mark = h.effects.length;
    await send(h, "hello", {});
    ok("then its hello: told", notes(h, mark).length === 1, JSON.stringify(notes(h, mark)));
    // a repeat hello (the table drew nothing yet) is the same connection
    await wait(h, 11 * MIN);
    const m2 = h.effects.length;
    await send(h, "hello", { again: true });
    ok("a repeat hello: not told again", notes(h, m2).length === 0, JSON.stringify(notes(h, m2)));
    // a reloaded table within 10 minutes of the last note: held back by the floor
    const h2 = harness.load();
    await send(h2, "hello", {});
    await post(h2, { available: TAG, whatsNew: [] });
    await wait(h2, 3 * MIN);
    const m3 = h2.effects.length;
    await send(h2, "hello", {});
    ok("a reloaded table 3 minutes later: held back (10-minute floor)", notes(h2, m3).length === 0, JSON.stringify(notes(h2, m3)));
    await wait(h2, 8 * MIN);
    const m4 = h2.effects.length;
    await send(h2, "hello", {});
    ok("reloaded again 11 minutes after the note: told (a new connection)", notes(h2, m4).length === 1, JSON.stringify(notes(h2, m4)));
    harness.restore();
  }
  // 4. mid-game: never; after the game-over question: told, after the game-over chat, once for the game
  {
    const h = harness.load();
    await send(h, "hello", {});
    const seat = playing(h);
    const mark = h.effects.length;
    await post(h, { available: TAG, whatsNew: [] });
    await send(h, "hello", {});
    ok("mid-game: not told (post or hello)", notes(h, mark).length === 0, JSON.stringify(notes(h, mark)));
    await gameOver(h, seat);
    const fx = h.effects.slice(mark);
    const iNote = fx.findIndex((e) => e.tts?.t === "companionNote"), iOver = fx.findIndex((e) => e.tts?.t === "chat" && /Game over/.test(e.tts.text));
    ok("game over: told", iNote >= 0, JSON.stringify(fx.filter((e) => e.tts).slice(-5)));
    ok("game over: after the game-over line", iOver >= 0 && iOver < iNote, `${iOver} ${iNote}`);
    await wait(h, 11 * MIN);
    await gameOver(h, seat); // (the question comes again)
    ok("the game-over question again: not told again", notes(h, mark).length === 1, JSON.stringify(notes(h, mark)));
    harness.restore();
  }
  // 5. once more after each game end, but never within 10 minutes of the last; a note held back waits
  {
    const h = harness.load();
    await send(h, "hello", {});
    await post(h, { available: TAG, whatsNew: [] });
    ok("idle: told", notes(h).length === 1);
    let seat = playing(h);
    await wait(h, 4 * MIN);
    let mark = h.effects.length;
    await gameOver(h, seat);
    ok("a game ending 4 minutes after the note: held back", notes(h, mark).length === 0, JSON.stringify(notes(h, mark)));
    await wait(h, 7 * MIN);
    mark = h.effects.length;
    await post(h, { available: TAG, whatsNew: [] });
    ok("held back after the game: told at the next moment past the floor (the companion's repeat)", notes(h, mark).length === 1, JSON.stringify(notes(h, mark)));
    seat = playing(h);
    await wait(h, 20 * MIN);
    mark = h.effects.length;
    await gameOver(h, seat);
    ok("the next game ends 20 minutes later: told again (same tag, same connection)", notes(h, mark).length === 1, JSON.stringify(notes(h, mark)));
    // a game the engine stopped (no game-over question) is an end too
    seat = playing(h);
    await wait(h, 15 * MIN);
    mark = h.effects.length;
    h.B._stopGame("the engine stopped with an error"); await h.flush();
    ok("a stopped game: told", notes(h, mark).length === 1, JSON.stringify(notes(h, mark)));
    harness.restore();
  }
  // 6. null clears it
  {
    const h = harness.load();
    await send(h, "hello", {});
    await post(h, { available: TAG, whatsNew: [] });
    const seat = playing(h);
    const mark = h.effects.length;
    same("null: ok", await post(h, { available: null, current: TAG }), { ok: true });
    ok("null: logged", logs(h, mark).some((l) => /no update waiting/.test(l)), JSON.stringify(logs(h, mark)));
    await wait(h, 30 * MIN);
    await gameOver(h, seat);
    h.B._setGame(null);
    await send(h, "hello", {});
    await post(h, { available: null });
    ok("null: nothing told after a game end, a hello or a repeat", notes(h, mark).length === 0, JSON.stringify(notes(h, mark)));
    harness.restore();
  }
  // 6b. "A game being set up counts as on" (noGameOn): a game not started yet holds the note back; once its setup was
  // aborted (abortSaid) the next moment tells it (jr-programmer-suite 2026-12-08)
  {
    const h = harness.load();
    await send(h, "hello", {});
    playing(h);
    const G = h.B._getGame();
    G.started = false;
    const mark = h.effects.length;
    await post(h, { available: TAG, whatsNew: [] });
    ok("a game being set up: not told", notes(h, mark).length === 0, JSON.stringify(notes(h, mark)));
    G.abortSaid = true;
    await send(h, "hello", {});
    ok("its setup aborted: told at the next moment (a hello)", notes(h, mark).length === 1, JSON.stringify(notes(h, mark)));
    harness.restore();
  }
  // 6c. "null clears it": a game end's owed note goes too, so the same tag offered again later is not told again on this
  // connection (once per tag per connection)
  {
    const h = harness.load();
    await send(h, "hello", {});
    await post(h, { available: TAG, whatsNew: [] });
    const seat = playing(h);
    await wait(h, 4 * MIN);
    await gameOver(h, seat); // (held back by the 10-minute floor: owed)
    h.B._setGame(null);
    await post(h, { available: null });
    await wait(h, 11 * MIN);
    const mark = h.effects.length;
    await post(h, { available: TAG, whatsNew: [] });
    ok("null clears a game end's owed note: the same tag again is not told on this connection", notes(h, mark).length === 0, JSON.stringify(notes(h, mark)));
    harness.restore();
  }
  // 6d. the 10-minute floor's edge: held back 1 ms short of it, told at it (Date.now() - lastAt < COMPANION_NOTE_GAP_MS)
  {
    const h = harness.load();
    await send(h, "hello", {});
    const t0 = Date.now();
    await post(h, { available: TAG, whatsNew: [] });
    await wait(h, h.B.COMPANION_NOTE_GAP_MS - 1 - (Date.now() - t0));
    const m1 = h.effects.length, at1 = Date.now() - t0;
    await send(h, "hello", {});
    ok("the floor: a new connection 1 ms short of 10 minutes is held back", at1 === h.B.COMPANION_NOTE_GAP_MS - 1 && notes(h, m1).length === 0, `${at1} ${JSON.stringify(notes(h, m1))}`);
    await wait(h, h.B.COMPANION_NOTE_GAP_MS - (Date.now() - t0));
    const m2 = h.effects.length, at2 = Date.now() - t0;
    await send(h, "hello", {});
    ok("the floor: at exactly 10 minutes a new connection is told", at2 === h.B.COMPANION_NOTE_GAP_MS && notes(h, m2).length === 1, `${at2} ${JSON.stringify(notes(h, m2))}`);
    harness.restore();
  }
  // 7. the route over a real socket: answers, bad JSON, a browser's request refused
  {
    process.env.MTG_DEBUG_PORT = "48993";
    const h = harness.load();
    harness.restore(); // (real network for the requests below; no table connected, so nothing is sent to TTS)
    await new Promise((r) => h.B.debugServer.listen(48993, "127.0.0.1", r));
    const http = require("http");
    const call = (body, headers = {}) => new Promise((resolve) => {
      const r = http.request({ host: "127.0.0.1", port: 48993, path: "/companion-update", method: "POST", headers: { "Content-Type": "application/json", ...headers } }, (res) => {
        let t = ""; res.setEncoding("utf8"); res.on("data", (d) => { t += d; }); res.on("end", () => resolve({ status: res.statusCode, body: t }));
      });
      r.on("error", (e) => resolve({ status: 0, body: e.message })); if (body != null) r.write(body); r.end();
    });
    try {
      const good = await call(JSON.stringify({ available: TAG, current: "v2026.12.06-1405", whatsNew: [] }));
      same("POST /companion-update: 200 with ok", [good.status, JSON.parse(good.body || "{}")], [200, { ok: true }]);
      const bad = await call("{ not json");
      same("POST /companion-update: a body that isn't JSON", [bad.status, JSON.parse(bad.body || "{}")], [200, { ok: false, message: "The body isn't JSON." }]);
      const badTag = await call(JSON.stringify({ available: "latest" }));
      ok("POST /companion-update: a bad tag is 200 with ok false and why", badTag.status === 200 && JSON.parse(badTag.body).ok === false && /release tag/.test(JSON.parse(badTag.body).message), badTag.body);
      const evil = await call(JSON.stringify({ available: null }), { Origin: "https://evil.example" });
      ok("a browser's request (Origin) is refused, nothing changed", evil.status === 403 && h.B._companionUpdate.available === TAG, `${evil.status} ${h.B._companionUpdate.available}`);
    } finally {
      h.B.debugServer.close();
      delete process.env.MTG_DEBUG_PORT;
    }
  }
  console.log(failed ? `\n${failed} failed, ${passed} passed` : `all ${passed} passed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log(`FAIL crashed: ${e.stack}`); process.exit(1); });
