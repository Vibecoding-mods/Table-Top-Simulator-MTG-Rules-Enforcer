// The dev tools fixed in the 2026-12-09 sweep (group tools-3): the TTS probe scripts (tools/tts-*.lua) run on fengari
// with a few stubs, the shell and PowerShell scripts by what they check, the mutation graders by their preflight, and
// the small node tools by their exit codes. Every check names what it guards; each was broken once to see it go red.
//   node tests/test_swarm1209_tools3.js
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { createRequire } = require("module");
const { lua, lauxlib, lualib, to_luastring } = createRequire(path.join(__dirname, "lua", "x.js"))("fengari");

const ROOT = path.join(__dirname, "..");
let failed = 0, passed = 0;
const ok = (name, cond, why) => { if (cond) passed++; else { failed++; console.log(`FAIL ${name}${why !== undefined ? `: ${typeof why === "string" ? why : JSON.stringify(why)}` : ""}`); } };
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

// One probe script on a fresh Lua state: `setup` Lua first (stubs), the script's source in the global SRC, then `body`
// (Lua that returns a string). Returns the string, or "ERROR: ..." when it did not compile or raised.
function runLua(rel, setup, body) {
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  lua.lua_pushstring(L, to_luastring(read(rel)));
  lua.lua_setglobal(L, to_luastring("SRC"));
  const code = `
os.time = function() return 1000 end
Time = { delta_time = 0.016, time = 0 }
Wait = { queue = {}, time = function(f) Wait.queue[#Wait.queue + 1] = f end }
${setup}
local tool = function() return assert(load(SRC, "=tool"))() end
${body}`;
  const st = lauxlib.luaL_dostring(L, to_luastring(code));
  const out = lua.lua_tojsstring(L, -1);
  return st === lua.LUA_OK ? out : `ERROR: ${out}`;
}

// ── tools/tts-frame-counter.lua: installing it twice (run-cpu-contention.sh does, every run) counts each frame once
ok("frame counter: installed twice, one frame is counted once",
  runLua("tools/tts-frame-counter.lua", "calls = 0\nfunction onUpdate() calls = calls + 1 end", "tool() tool() onUpdate() return frameCounter.frames .. '/' .. calls") === "1/1");

// ── tools/tts-latency.lua: installed twice, frames and clicks are counted once, the old clicks are cleared
ok("latency probe: installed twice, one frame, one click, one send",
  runLua("tools/tts-latency.lua", "sends = 0\nfunction onUpdate() end\nfunction engineSend() sends = sends + 1 end\nfunction engineOnPrompt() end\nfunction engineRender() end",
    "tool() tool() onUpdate() onUpdate() engineSend('answer', {}) return latency.frame .. '/' .. #latency.clicks .. '/' .. sends") === "2/1/1");
ok("latency probe: a second install starts with no clicks",
  runLua("tools/tts-latency.lua", "function onUpdate() end\nfunction engineSend() end\nfunction engineOnPrompt() end\nfunction engineRender() end",
    "tool() engineSend('answer', {}) tool() return tostring(#latency.clicks)") === "0");

// ── tools/tts-stress-recorder.lua: a second install doesn't leave the first tick chain logging beside it
ok("stress recorder: installed twice, one window is logged once",
  runLua("tools/tts-stress-recorder.lua", "function onUpdate() end\nfunction getObjects() return {} end",
    "tool() tool() local q = Wait.queue Wait.queue = {} for _, f in ipairs(q) do f() end return tostring(#stressLog)") === "1");

// ── tools/tts-cleanup-test.lua: a destroyed test deck is not read again or counted twice
ok("cleanup test objects: a destroyed test deck is neither read nor counted twice",
  runLua("tools/tts-cleanup-test.lua", "",
    `local function mk(gm, typ, contents)
       local o = { type = typ }
       o.getGMNotes = function() return gm end
       o.destruct = function() o.dead = true end
       o.getObjects = function() if o.dead then error("a destroyed object was read") end return contents or {} end
       return o
     end
     local list = { mk("testcard", "Deck", { { gm_notes = "testcard" } }), mk("testcard", "Card"), mk("other", "Deck", { { gm_notes = "libcard" } }), mk("player", "Deck", { { gm_notes = "x" } }) }
     function getObjects() return list end
     return tool() .. "|" .. tostring(list[4].dead)`) === "removed 3 test objects|nil");

// ── tools/tts-inspect.lua: the table's own seats (a 6-player table's Green), its command zones, its life tracker
{
  const out = runLua("tools/tts-inspect.lua", `
TABLE_PROFILE = { seats = { "Green" }, life = { White = "lw" }, tax = { Green = { "cz1" } } }
Player = setmetatable({}, { __index = function() return { getHandObjects = function() return {} end } end })
local function pos(x, z) return { x = x, y = 1, z = z } end
data = { Green = { libraryZone = { getPosition = function() return pos(100, 100) end }, graveyard = { getPosition = function() return pos(200, 200) end }, playmat = { getPosition = function() return pos(0, 0) end } },
         White = { libraryZone = {} } }
local at = { cz1 = pos(50, 50) }
function getObjectFromGUID(g) if g == "lw" then return { getVar = function() return 40 end } end local p = at[g] if p then return { getPosition = function() return p end } end end
local function card(p, gm) return { getGMNotes = function() return gm end, getPosition = function() return p end, getRotation = function() return { x = 0, y = 0, z = 0 } end, getName = function() return "C" end, getLock = function() return false end } end
local objs = { card(pos(100, 100), "engine:1"), card(pos(50, 50), "engine:2") }
function getObjects() return objs end
function getDeckFromZone() return nil end
Turns = {}
JSON = { encode = function(t) captured = t return "x" end }`,
    "tool() return (captured.zones['Green:library'] or 0) .. '/' .. (captured.zones['Green:command'] or 0) .. '/' .. tostring(captured.whiteLife)");
  ok("inspect: a seat the table has (Green) is covered, its command zone is named, the life tracker comes from the profile", out === "1/1/40", out);
}

// ── tools/tts-white-clear.lua is run by tools/tts-run-game.sh, and the expected count is not a fixed 92/7
{
  const sh = read("tools/tts-run-game.sh");
  ok("run-game: the white-clear safety check runs first and stops unless it answers clear", /tts-white-clear\.lua/.test(sh) && /grep -q '"clear"' \|\| \{[^}]*exit 1/.test(sh));
  ok("run-game: the deck count is worked out from the deck, not a fixed 92/7", !/92\/7/.test(sh) && /WANT=/.test(sh));
  ok("run-game: a deck that never reaches its count stops the run instead of starting the game", /ready=0/.test(sh) && /\[ \$ready = 1 \] \|\| \{[^}]*exit 1/.test(sh));
}

// ── PowerShell: a failed doctl / aws is not "nothing left" or "stopped"
{
  const down = read("tools/vps-down.ps1"), night = read("tools/night-down.ps1");
  ok("vps-down: a failed doctl list throws instead of saying no droplet is left", /\$LASTEXITCODE -ne 0\) \{ throw "Could not list droplets/.test(down) && (down.match(/Get-Droplet/g) || []).length >= 3);
  ok("vps-down: a failed delete throws", /doctl compute droplet delete[^\n]*\r?\n\s*if \(\$LASTEXITCODE -ne 0\) \{ throw/.test(down));
  ok("night-down: a failed stop-instances, a failed wait and a state that isn't stopped each throw", (night.match(/\$LASTEXITCODE -ne 0/g) || []).length >= 2 && /\$stopFailed -ne 0\) \{ throw/.test(night) && /describe-instances/.test(night) && /-ne "stopped"/.test(night));
  ok("night-down: a failed stop still deletes the droplet first (it bills hourly too)", night.indexOf("vps-down.ps1") > 0 && night.indexOf("vps-down.ps1") < night.indexOf("$stopFailed -ne 0"));
  ok("night-down: the stopped line comes after the state check", night.indexOf("Windows host stopped") > night.indexOf("-ne \"stopped\""));
  const stop = read("tools/stop-bridge.ps1");
  ok("stop-bridge: the node filter doesn't match a mutate-...-bridge.js run", /-match '\(\^\|\[\\s"\\\\\/\]\)bridge\\\.js/.test(stop) && !/-like '\*bridge\.js\*'/.test(stop));
  // the filter's own regex, applied here the way PowerShell does
  const re = /(^|[\s"\\/])bridge\.js(["\s]|$)/;
  ok("stop-bridge: the real bridge's command lines match, the mutation tools' don't",
    re.test('node --report-on-fatalerror --report-directory="C:\\x\\tmp\\node-reports" bridge.js') && re.test("node C:\\x\\bridge\\bridge.js") && !re.test("node tools/mutate-bridge.js") && !re.test("node tools\\mutate-archenemy-team-turns-bridge.js"));
}

// ── shell tools
{
  const ap = read("tools/run-autopilot-game.sh");
  ok("autopilot game: GAME OVER is looked for after the LAST line equal to the marker (as run-coverage.sh does)", /if \(\$0==m\) last=NR/.test(ap) && !/f\{print\} \$0==m\{f=1\}/.test(ap));
  // that awk, run on a log whose marker line repeats: a GAME OVER before the last marker belongs to the previous game
  const awk = "{a[NR]=$0; if ($0==m) last=NR} END{for (i=last+1; i<=NR; i++) print a[i]}";
  const slice = (log, m) => spawnSync("awk", ["-v", `m=${m}`, awk], { input: log.join("\n") + "\n", encoding: "utf8" });
  const r1 = slice(["x", "turn 1", "GAME OVER", "turn 1", "y"], "turn 1");
  if (r1.error) ok("awk is available for the slice check", true); // (no awk here: the text check above stands)
  else {
    ok("autopilot game: a GAME OVER before the last marker line is the previous game's", !/GAME OVER/.test(r1.stdout), r1.stdout);
    ok("autopilot game: a GAME OVER after it ends this one", /GAME OVER/.test(slice(["turn 1", "a", "GAME OVER"], "turn 1").stdout));
    ok("autopilot game: a marker that scrolled out of the log means every line counts", /GAME OVER/.test(slice(["a", "GAME OVER"], "gone").stdout));
  }
  const cpu = read("tools/run-cpu-contention.sh");
  ok("cpu contention: it refuses to start on a table with a game running", /engineTable\(\)/.test(cpu) && /"value":"idle"/.test(cpu) && cpu.indexOf("STOP: a game is running") < cpu.indexOf("$X tools/tts-frame-counter.lua") && /exit 1/.test(cpu));
  ok("cpu contention: the header's idle window matches the loop's 110 s", /1\. 110 s with Forge idle/.test(cpu) && /-lt 110 \]/.test(cpu));
  const rc = read("tools/rules-check.sh");
  ok("rules-check: one GAME variable, so no argument writes tmp/rules-tax.out and not tmp/rules-.out", /GAME="\$\{1:-tax\}"/.test(rc) && !/\$1/.test(rc.replace(/\$\{1:-tax\}/, "")));
}

// ── the mutation graders
{
  for (const f of ["mutate-token-entries", "mutate-tie-offer", "mutate-treachery-bo3"]) {
    const r = spawnSync(process.execPath, [path.join(ROOT, "tools", `${f}.js`), "--check"], { encoding: "utf8" });
    const out = String(r.stdout) + String(r.stderr);
    const stale = out.split("\n").filter((l) => /STALE/.test(l));
    ok(`${f}: every mutation's text is in its file exactly once`, r.status === 0 && !stale.length, stale.length ? stale.map((l) => l.trim()).join(" | ") : out.trim().split("\n").pop());
  }
  const sh = read("tools/mutate-shared-turn-looks.js");
  ok("shared-turn looks grader: a file that did not restore stops the run (exit 100), so it never counts as caught", /if \(!ok\) \{.*process\.exit\(100\)/.test(sh)); // (merged with swarm1209-tools-2: its stricter stop won)
  const tb = read("tools/mutate-treachery-bo3.js");
  ok("treachery grader: a crashed or hung test is a CRASH entry, per test, and doesn't count as caught", /failed\.push\(`CRASH: \$\{t\}/.test(tb) && /graded\(failed\)/.test(tb) && !/r\.status !== 0 && !failed\.length/.test(tb));
  const lt = read("tools/mutate-long-tail.js");
  ok("long-tail grader: a crashed baseline is red, and the check names are read from LongTailTest.java", /return \[`CRASH exit/.test(lt) && /CHECKS\\\.put/.test(lt) && /notInC/.test(lt));
  const tg = read("tools/mutate-tie-golden.js");
  ok("tie-golden grader: no unused `failed`, and the header says what the code does", !/const failed = String\(r\.stdout\)/.test(tg) && /sha256 is checked after each mutant run/.test(tg));
}

// ── the small node tools
{
  const run = (script, args) => spawnSync(process.execPath, [path.join(ROOT, "tools", script), ...args], { encoding: "utf8", timeout: 30000 });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "swarm1209-t3-"));
  let r = run("tts-replay.js", []);
  ok("replay: no arguments is a usage line and exit 1, not a stack trace", r.status === 1 && /usage:/.test(r.stderr) && !/TypeError|at Object/.test(r.stderr), r.stderr);
  const rec = path.join(tmp, "rec.jsonl");
  fs.writeFileSync(rec, JSON.stringify({ at: 1, msg: {} }) + "\n");
  r = run("tts-replay.js", [rec, "5"]);
  ok("replay: a fromIndex past the end is said, exit 1, no TypeError", r.status === 1 && /no messages from index 5/.test(r.stderr) && !/TypeError/.test(r.stderr), r.stderr);
  r = run("tts-replay.js", [rec, "0", "0"]);
  ok("replay: count 0 is refused, not an empty slice that crashes", r.status === 1 && /count must be/.test(r.stderr), r.stderr);
  r = run("tts-replay.js", [path.join(tmp, "missing.jsonl"), "0"]);
  ok("replay: a missing file is said, exit 1", r.status === 1 && /no such file/.test(r.stderr), r.stderr);
  const src = read("tools/tts-replay.js");
  ok("replay: a send that errors is counted and makes the exit status 1", /failed\+\+/.test(src) && /process\.exit\(failed \? 1 : 0\)/.test(src));

  const good = path.join(tmp, "autoplay-x.json");
  fs.writeFileSync(good, JSON.stringify({ questions: [] }));
  r = run("question-review.js", [good, path.join(tmp, "autoplay-missing.json")]);
  ok("question review: an absolute path is read, one that can't be read is said", !new RegExp(`skipped ${good.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}`).test(r.stderr) && /skipped .*autoplay-missing\.json/.test(r.stderr) && r.status === 0, [r.status, r.stderr]);
  ok("question review: the output folder is made", /mkdirSync\(path\.join\(ROOT, "tmp", "handplay"\)/.test(read("tools/question-review.js")) && fs.existsSync(path.join(ROOT, "tmp", "handplay", "questions.md")));
  fs.rmSync(tmp, { recursive: true, force: true });
}

// ── tools/tts-gesture-test.js: life counters from the profile, no opponent left is skipped
{
  const g = read("tools/tts-gesture-test.js");
  ok("gesture test: the life counters come from TABLE_PROFILE (the 4-player GUIDs only as a fall-back)", (g.match(/TABLE_PROFILE and TABLE_PROFILE\.life or LIFE4/g) || []).length === 2 && /LIFE4 = \{ White = "23e485"/.test(g));
  ok("gesture test: no opponent left skips the click instead of erroring", /if opp == nil then return "no opponent left" end/.test(g));
}

// ── tools/patch-save.js header names every other change (three since 2026-12-13: the object scripts' colours)
ok("patch-save: the header names the Card Importer script change and the colours too", /Three other\s*\/\/ changes/.test(read("tools/patch-save.js")) && /importerScripts/.test(read("tools/patch-save.js").slice(0, 1200)) && /colourScripts/.test(read("tools/patch-save.js").slice(0, 1200)));

console.log(`${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
