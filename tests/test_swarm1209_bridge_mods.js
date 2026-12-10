// Swarm 2026-12-09, group bridge-mods: one check per fix, each named by what it holds.
//   node tests/test_swarm1209_bridge_mods.js
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const zlib = require("zlib");

const root = path.join(__dirname, "..");
let failed = 0, passed = 0;
const ok = (name, cond, why) => { if (cond) passed++; else { failed++; console.log(`FAIL ${name}${why !== undefined ? `: ${String(why).slice(0, 400)}` : ""}`); } };
const check = async (name, fn) => { try { await fn(); } catch (e) { ok(name, false, `threw ${e.stack || e.message}`); } };

const { createAccomplishments } = require("../bridge/accomplishments.js");
const BD = require("../bridge/bracket-data.js");
const CB = require("../bridge/custom-bans.js");
const T = require("../bridge/teams.js");

(async () => {
  // c02-1: an unreadable accomplishments file is never written over
  await check("accomplishments: a read that throws blocks every later write", async () => {
    const writes = [];
    const a = createAccomplishments({ store: { read: () => { throw Object.assign(new Error("busy"), { code: "EBUSY" }); }, write: (o) => writes.push(o) }, log: () => {} });
    const e = a.earn("76561198000000001", "forced-tie");
    ok("accomplishments: the earn still answers when the read failed", e && e.count === 1, JSON.stringify(e));
    ok("accomplishments: nothing was written over the unreadable file", writes.length === 0, `${writes.length} writes`);
  });
  await check("accomplishments: a readable (or missing) file is still written", async () => {
    const writes = [];
    const a = createAccomplishments({ store: { read: () => null, write: (o) => writes.push(o) }, log: () => {} });
    a.earn("76561198000000001", "forced-tie");
    ok("accomplishments: a missing file is saved", writes.length === 1 && writes[0].players["76561198000000001"]["forced-tie"].count === 1, JSON.stringify(writes));
  });

  // c02-2: a source error while gunzipping ends the stream with that error, not a hang
  await check("bracket-data: maybeGunzip passes a dropped download's error on", async () => {
    const gz = zlib.gzipSync(Buffer.from("x".repeat(100000)));
    async function* dropped() { yield gz.subarray(0, 12); throw new Error("connection dropped"); }
    const run = (async () => { try { for await (const _ of BD.maybeGunzip(dropped())) { /* drain */ } return "ended"; } catch (e) { return `threw ${e.message}`; } })();
    const got = await Promise.race([run, new Promise((r) => setTimeout(() => r("hung"), 3000))]);
    ok("bracket-data: maybeGunzip passes a dropped download's error on", got !== "hung" && got !== "ended", got);
    const good = [];
    async function* whole() { yield gz; }
    for await (const c of BD.maybeGunzip(whole())) good.push(c);
    ok("bracket-data: a whole gzip body still comes out unzipped", Buffer.concat(good.map((c) => Buffer.from(c))).length === 100000);
  });

  // c09-2: names inherited from Object.prototype are not colours
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "swarm1209-"));
  const mk = (extra = {}) => {
    const w = { logs: [], file: path.join(dir, `cb-${Math.random().toString(36).slice(2)}.json`), textFile: path.join(dir, `ct-${Math.random().toString(36).slice(2)}.json`) };
    w.cb = CB.createCustomBans({ file: w.file, textFile: () => w.textFile, log: (s) => w.logs.push(s), names: () => [], refreshText: async () => {}, onTextFetched: () => {}, ...extra });
    return w;
  };
  await check("custom-bans: 'colour: constructor' is not a colour and nothing throws", async () => {
    const w = mk();
    await w.cb.handle({ host: true, search: "colour: constructor", body: "" });
    await w.cb.handle({ host: true, search: "constructor", body: "" });
    ok("custom-bans: no rule from 'constructor'", w.cb.rules().length === 0, JSON.stringify(w.cb.rules()));
    ok("custom-bans: the Notebook text still builds", typeof w.cb.message().body === "string");
  });
  await check("custom-bans: a hand-edited colour rule 'constructor' is dropped and the body builds", async () => {
    const w = mk();
    fs.writeFileSync(w.file, JSON.stringify({ version: 1, rules: [{ k: "colour", v: "constructor" }, { k: "card", v: "Sol Ring" }] }));
    let body = null;
    try { body = w.cb.message().body; } catch (e) { body = `threw ${e.message}`; }
    ok("custom-bans: a hand-edited colour rule 'constructor' is dropped and the body builds", typeof body === "string" && !body.startsWith("threw") && w.cb.rules().every((r) => r.k !== "colour"), body);
  });

  // c09-5: a read error on the card text keeps the file
  await check("custom-bans: a card text that can't be read (EBUSY) is kept, not deleted", async () => {
    const w = mk();
    await w.cb.handle({ host: true, search: "colour: red", body: "" });
    ok("(test) the colour rule is in", w.cb.rules().length === 1, JSON.stringify(w.cb.rules()));
    fs.writeFileSync(w.textFile, JSON.stringify({ cards: {} }));
    const real = fs.readFileSync;
    fs.readFileSync = function (p, ...a) { if (p === w.textFile) throw Object.assign(new Error("resource busy"), { code: "EBUSY" }); return real.call(this, p, ...a); };
    try { w.cb.deckProblems(["Sol Ring"]); } finally { fs.readFileSync = real; }
    ok("custom-bans: a card text that can't be read (EBUSY) is kept, not deleted", fs.existsSync(w.textFile), "the file was unlinked");
  });
  await check("custom-bans: a card text that is cut off is still deleted", async () => {
    const w = mk();
    await w.cb.handle({ host: true, search: "colour: red", body: "" });
    fs.writeFileSync(w.textFile, "{ cut off");
    w.cb.deckProblems(["Sol Ring"]);
    ok("custom-bans: a card text that is cut off is still deleted", !fs.existsSync(w.textFile));
  });

  // c10-9: blank and boolean Juggernaut fields take the default
  await check("teams: juggOf takes the default for a blank, boolean or array field", async () => {
    const d = T.JUGG_DEFAULTS;
    for (const bad of ["", "  ", false, true, [], [3]]) {
      const j = T.juggOf({ hand: bad, draw: bad, land: bad });
      ok(`teams: juggOf(${JSON.stringify(bad)}) gives hand/draw/land defaults`, j.hand === d.hand && j.draw === d.draw && j.land === d.land, JSON.stringify(j));
    }
    const j = T.juggOf({ hand: "7", draw: 2, land: "1.0", life: " 50 " });
    ok("teams: juggOf still reads numbers and numeric strings", j.hand === 7 && j.draw === 2 && j.land === 1 && j.life === 50, JSON.stringify(j));
    ok("teams: juggOf still takes a real 0", T.juggOf({ hand: 0, land: "0" }).hand === 0);
  });

  // c09-1: priority-check fails the run when nothing passed (a relay that isn't there: every verdict is NOT REACHED)
  await check("priority-check: a run with no passing verdict exits non-zero", async () => {
    fs.mkdirSync(path.join(root, "tmp"), { recursive: true }); // (its report goes to tmp/, which a fresh checkout lacks)
    const r = spawnSync(process.execPath, [path.join(root, "bridge", "priority-check.js"), "--relay", "ws://127.0.0.1:1", "--minutes", "0.02"], { encoding: "utf8", timeout: 30000, cwd: path.join(root, "bridge") });
    ok("priority-check: the run got as far as its verdicts", /NOT REACHED/.test(r.stdout), `${r.stdout.slice(0, 100)} ${r.stderr.slice(0, 200)}`);
    ok("priority-check: a run with no passing verdict exits non-zero", r.status === 1, `status ${r.status}`);
  });
  // c10-2, c10-1: rules-check's exit code and the concede verdict need a live relay; their code is held by shape here
  const rc = fs.readFileSync(path.join(root, "bridge", "rules-check.js"), "utf8");
  ok("rules-check: finish() exits 1 on a FAIL verdict", /const bad = v\.some\(\(r\) => r\.result === "FAIL"\);[\s\S]{0,200}process\.exit\(bad \? 1 : 0\)/.test(rc));
  ok("rules-check: the concede verdict is a boolean (no winner is FAIL, not NOT REACHED)", rc.includes("a ? !!(a.gameOver && a.winner && a.winner !== slot) : null"));
  ok("rules-check: only --game cmddmg runs the commander-damage verdicts", rc.includes('} else if (GAME === "cmddmg") {'));
  ok("rules-check.sh: passes the node exit code through", /rc=\$\?\ntail[^\n]*\nexit \$rc/.test(fs.readFileSync(path.join(root, "tools", "rules-check.sh"), "utf8").replace(/\r\n/g, "\n")));

  console.log(failed ? `${failed} FAILED, ${passed} passed` : `all ${passed} swarm1209 bridge-mods checks pass`);
  process.exit(failed ? 1 : 0);
})();
