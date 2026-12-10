// Checks for the 2026-12-09 swarm fixes in tools/ (group tools-1): each one fails when its fix is taken out.
//   node tests/test_swarm1209_tools1.js
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
let failed = 0, n = 0;
const check = (name, fn) => {
  n++;
  let why = null;
  try { why = fn(); } catch (e) { why = `threw: ${String(e.message).split("\n")[0]}`; }
  if (why === true || why === undefined) console.log(`ok   ${name}`);
  else { failed++; console.log(`FAIL ${name}: ${why}`); }
};
const node = (args, opts = {}) => spawnSync(process.execPath, args, { cwd: ROOT, encoding: "utf8", ...opts });
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "swarm1209-"));

// ───────── c48-1: tools/add-exported-objects.js adds one object per GUID ─────────
{
  const dir = path.join(scratch, "export"); fs.mkdirSync(dir);
  const obj = { GUID: "abc123", Name: "Deck", Nickname: "A deck", Transform: { posX: 0, posY: 2, posZ: 0 }, ContainedObjects: [] };
  fs.writeFileSync(path.join(dir, "abc123.json"), JSON.stringify(obj));
  fs.writeFileSync(path.join(dir, "abc123-again.json"), JSON.stringify(obj));
  fs.writeFileSync(path.join(scratch, "base.json"), JSON.stringify({ SaveName: "base", ObjectStates: [] }));
  const r = node(["tools/add-exported-objects.js", path.join(scratch, "base.json"), dir, path.join(scratch, "out.json")]);
  check("add-exported-objects: two export files with one GUID give one object", () => {
    if (r.status !== 0) return `exit ${r.status}: ${r.stderr.slice(0, 200)}`;
    const out = JSON.parse(fs.readFileSync(path.join(scratch, "out.json"), "utf8"));
    return out.ObjectStates.length === 1 || `${out.ObjectStates.length} objects`;
  });
}

// ───────── c56-5: tools/extract-tts-scripts.js keeps two scripts whose 31*h hashes collide ─────────
{
  // ("Aa" and "BB" hash alike under h = 31 * h + c, and so do the same texts with the same tail)
  const save = { SaveName: "s", LuaScript: "", XmlUI: "", ObjectStates: [
    { GUID: "g1", Name: "Custom_Model", Nickname: "one", LuaScript: "Aa", XmlUI: "" },
    { GUID: "g2", Name: "Custom_Model", Nickname: "two", LuaScript: "BB", XmlUI: "" }] };
  fs.writeFileSync(path.join(scratch, "save.json"), JSON.stringify(save));
  const out = path.join(scratch, "scripts");
  const r = node(["tools/extract-tts-scripts.js", path.join(scratch, "save.json"), out]);
  check("extract-tts-scripts: two different scripts with the same 32-bit hash both come out", () => {
    if (r.status !== 0) return `exit ${r.status}: ${r.stderr.slice(0, 200)}`;
    const idx = JSON.parse(fs.readFileSync(path.join(out, "_index.json"), "utf8"));
    return idx.scripts.length === 2 || `${idx.scripts.length} scripts`;
  });
  fs.writeFileSync(path.join(scratch, "empty.json"), JSON.stringify({ SaveName: "e" }));
  const r2 = node(["tools/extract-tts-scripts.js", path.join(scratch, "empty.json"), path.join(scratch, "scripts2")]);
  check("extract-tts-scripts: a save with no ObjectStates is read, not a crash", () => r2.status === 0 || `exit ${r2.status}: ${r2.stderr.slice(0, 160)}`);
}

// ───────── c49-1/2/3: tools/bridge-map/build.js builds with descriptions missing, areas by name, today's date ─────────
{
  fs.rmSync(path.join(ROOT, "tmp", "bridge-map.html"), { force: true }); // (so the page checked below is this build's)
  const r = node(["tools/bridge-map/build.js"]);
  check("bridge-map build: exits 0 although many functions have no description line", () => r.status === 0 || `exit ${r.status}: ${r.stderr.slice(0, 200)}`);
  const html = fs.existsSync(path.join(ROOT, "tmp", "bridge-map.html")) ? fs.readFileSync(path.join(ROOT, "tmp", "bridge-map.html"), "utf8") : "";
  const m = /(\{"fns":.*\});?\s*(?:<\/script>|$)/m.exec(html);
  let data = null;
  try { data = m && JSON.parse(m[1]); } catch { /* checked below */ }
  check("bridge-map build: the page carries its data", () => !!data && data.fns.length > 500);
  if (data) {
    const fn = (name) => data.fns.find((f) => f.n === name);
    check("bridge-map build: a function with no description line shows its comment or a placeholder, never nothing", () => data.fns.every((f) => f.d && f.d.length > 0));
    check("bridge-map build: sendTable is in the 'send' area, not the debug channel", () => fn("sendTable")?.a === "send" || `area ${fn("sendTable")?.a}`);
    check("bridge-map build: a late function (after the old fixed line 5493) is not all labelled debug", () => data.fns.filter((f) => f.l > 5493 && f.a !== "debug").length > 100);
    check("bridge-map build: built is today's date, not a fixed one", () => data.built === new Date().toISOString().slice(0, 10) || data.built);
  }
}

// ───────── c49-5: the caller lists leave out 'x.name(' method calls ─────────
{
  const src = path.join(scratch, "calls.js"), out = path.join(scratch, "calls.json");
  fs.writeFileSync(src, ["function log(a) {", "}", "function real() {", "  log(1);", "}", "function viaMethod() {", "  console.log(2); thing.log(3);", "}", ""].join("\n"));
  node(["tools/bridge-map/extract.js", src, out]);
  const defs = JSON.parse(fs.readFileSync(out, "utf8"));
  check("bridge-map extract: log( is a call from real(), and 'thing.log(' is not a call from viaMethod()", () => {
    const c = (name) => defs.find((d) => d.name === name).calls;
    return (c("real").includes("log") && !c("viaMethod").includes("log")) || JSON.stringify(defs.map((d) => [d.name, d.calls]));
  });
}

// ───────── c50-7/8: the plane and scheme lists share one reader; legalNames reads a printings Map ─────────
{
  const cards = path.join(scratch, "cardsfolder"); fs.mkdirSync(cards);
  const card = (f, name, types) => fs.writeFileSync(path.join(cards, f), `Name:${name}\nManaCost:no cost\nTypes:${types}\n`);
  card("a.txt", "Akoum", "Plane Dominaria"); card("b.txt", "Chaotic Aether", "Phenomenon"); card("c.txt", "Your Fate Is Sealed", "Scheme"); card("d.txt", "Realms Befitting My Majesty", "Ongoing Scheme");
  card("e.txt", "Bear", "Creature Bear");
  const run = (grep) => node(["-e", `const { listByType } = require("./tools/forge-type-list.js"); console.log(JSON.stringify(listByType(${JSON.stringify(grep)}).sort()))`, "--", "--dir", cards]);
  check("forge-type-list: planes and phenomena", () => { const r = run("(Plane|Phenomenon)( |$)"); return r.stdout.trim() === JSON.stringify([["Phenomenon", "Chaotic Aether"], ["Plane Dominaria", "Akoum"]]) || `${r.stdout} ${r.stderr.slice(0, 120)}`; });
  check("forge-type-list: schemes and ongoing schemes", () => { const r = run("(Ongoing )?Scheme( |$)"); return r.stdout.trim() === JSON.stringify([["Ongoing Scheme", "Realms Befitting My Majesty"], ["Scheme", "Your Fate Is Sealed"]]) || `${r.stdout} ${r.stderr.slice(0, 120)}`; });
  const { legalNames } = require("../tools/build-forge-card-index.js");
  const fmt = { sets: ["AAA", "BBB"], banned: ["Banned One"], restricted: [], additional: [], rarities: [] };
  const withMap = new Map([["AAA", new Map([["Good One", new Set(["C"])], ["Banned One", new Set(["R"])]])]]);
  const withSet = new Map([["AAA", new Set(["Good One", "Banned One"])]]);
  check("legalNames: a printings Map (name -> rarities) gives the legal names and the missing set", () => {
    const a = legalNames(fmt, withMap, {}), b = legalNames(fmt, withSet, {});
    return (JSON.stringify(a.legal) === JSON.stringify(["Good One"]) && JSON.stringify(a.missingSets) === JSON.stringify(["BBB"]) && JSON.stringify(a) === JSON.stringify(b)) || JSON.stringify(a);
  });
}

// ───────── c50-9: the capture scripts share tools/capture-golden.js ─────────
for (const name of ["accomplishments", "editor_forward", "gifs", "state_delta", "versions"]) {
  check(`capture_${name}_golden.js --check: two identical runs`, () => { const r = node([`tools/capture_${name}_golden.js`, "--check"]); return (r.status === 0 && /deterministic/.test(r.stdout)) || `exit ${r.status} ${r.stdout}${r.stderr.slice(0, 160)}`; });
}

// ───────── c57-1: the keyword sweep pays each keyword's own cost, not its count ─────────
{
  const steps = JSON.parse(fs.readFileSync(path.join(ROOT, "tests", "keyword-sweep.json"), "utf8")).steps;
  const mana = (key) => (steps.find((s) => s.key === key)?.mana || "").split(" ").filter(Boolean);
  check("keyword sweep: awaken pays 4 U (5 mana) on top of the card, not the count 3", () => mana("awaken").length >= 6 || mana("awaken").join(" "));
  check("keyword sweep: impending pays its coloured cost, not a count as generic", () => !mana("impending").includes("C") && mana("impending").length === 8 || mana("impending").join(" "));
  check("keyword sweep: casualty adds no mana for its power threshold", () => !mana("casualty").includes("C") || mana("casualty").join(" "));
  check("keyword sweep: landcycling pays the cycling cost as well as the card's own", () => mana("landcycling").includes("C") || mana("landcycling").join(" "));
  // (pick.js writes the file the checks above read: run it again into a scratch file and compare, where Forge's card scripts are at hand)
  const cardsDir = path.join(process.env.MTG_MANABREW ? path.resolve(ROOT, process.env.MTG_MANABREW) : path.join(ROOT, "manabrew"), "forge", "forge-gui", "res", "cardsfolder");
  if (!fs.existsSync(cardsDir)) console.log("skip the pick.js check: no cardsfolder at " + cardsDir);
  else {
    const picked = path.join(scratch, "kw-sweep.json");
    const r = node(["tools/keyword-sweep/pick.js"], { env: { ...process.env, KW_SWEEP_OUT: picked } });
    check("keyword sweep: pick.js, run again, writes the committed tests/keyword-sweep.json", () => r.status === 0 && fs.existsSync(picked) && fs.readFileSync(picked, "utf8") === fs.readFileSync(path.join(ROOT, "tests", "keyword-sweep.json"), "utf8") || `exit ${r.status} ${r.stderr.slice(0, 160)} (or the file differs)`);
  }
}

// ───────── c60-8: tools/m6-stream.js refuses a seat count that is not 4 or 6 ─────────
check("m6-stream: --seats 5 stops with exit 2 and says why", () => { const r = node(["tools/m6-stream.js", "--seats", "5"]); return (r.status === 2 && /only 4 or 6/.test(r.stderr)) || `exit ${r.status} ${r.stderr.slice(0, 160)}`; });

// ───────── c56-3 / c56-11: the Lua tools (fengari) ─────────
let fengari = null;
try { fengari = require("fengari"); } catch { try { fengari = require(path.join(__dirname, "lua", "node_modules", "fengari")); } catch { /* none */ } }
if (!fengari) console.log("skip the Lua checks: fengari is not installed (tests/lua: npm install)");
else {
  const { lua, lauxlib, lualib, to_luastring } = fengari;
  const runLua = (code) => {
    const L = lauxlib.luaL_newstate(); lualib.luaL_openlibs(L);
    if (lauxlib.luaL_loadbuffer(L, to_luastring(code), null, to_luastring("=swarm")) !== lua.LUA_OK) throw new Error(lua.lua_tojsstring(L, -1));
    if (lua.lua_pcall(L, 0, 1, 0) !== lua.LUA_OK) throw new Error(lua.lua_tojsstring(L, -1));
    return lua.lua_isstring(L, -1) ? lua.lua_tojsstring(L, -1) : null;
  };
  const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
  // the life counter comes from the table's profile: a six-seat table's Green seat has its own tracker
  check("handplay.lua: the life counter of a seat comes from TABLE_PROFILE.life (six seats too)", () => {
    const got = runLua(`TABLE_PROFILE = { life = { White = "w6", Green = "g6" } }
      debugTable = { players = { { slot = 1, color = "White" }, { slot = 5, color = "Green" } } }
      function getObjectFromGUID(g) return g end
      (function() ${read("tools/handplay.lua")}
      end)()
      return tostring(HP.counterOf(1)) .. "," .. tostring(HP.counterOf(5))`);
    return got === "w6,g6" || got;
  });
  const reel = (objects) => runLua(`local objs = ${objects}
    function getObjects() return objs end
    Player = { White = { lookAt = function() error("camera moved") end } }
    Wait = { time = function() end }
    ${read("tools/fx-reel.lua")}`);
  const rig = (note, y) => `{ getGMNotes = function() return "${note}" end, getPosition = function() return { x = 0, y = ${y}, z = 0 } end }`;
  check("fx-reel.lua: a table with no effect rigs says so and moves nothing", () => { const r = reel("{}"); return /no effect rigs/.test(r) || r; });
  check("fx-reel.lua: a rig still out over the table (a reel not finished) is not recorded as home", () => { const r = reel(`{ ${rig("engine:fx", 5)}, ${rig("engine:bolt", -30)} }`); return /still out over the table/.test(r) || r; });
}

// ───────── the edited shell scripts still parse ─────────
for (const f of ["tools/headless-coverage.sh", "tools/keyword-rounds.sh", "tools/kw-batch.sh", "tools/live-check.sh"]) {
  check(`${f}: bash -n`, () => { const r = spawnSync("bash", ["-n", path.join(ROOT, f)], { encoding: "utf8" }); return r.status === 0 || r.stderr.slice(0, 200); });
}

fs.rmSync(scratch, { recursive: true, force: true });
console.log(`\n${n - failed}/${n} checks passed${failed ? `, ${failed} FAILED` : ""}`);
process.exit(failed ? 1 : 0);
