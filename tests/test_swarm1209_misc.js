// The 2026-12-09 sweep of the small tools: the tutorial PDF/crop/capture scripts, the engine shell scripts and the two
// legacy Lua files (tts/echo-test.lua, tts/mtg-board.lua). Each check is for something that was wrong, and fails by name
// when the old behaviour comes back.
//   node tests/test_swarm1209_misc.js
// (needs bash and git; the Lua checks need fengari, found in tests/lua/node_modules or on NODE_PATH; the crop check
// needs Windows PowerShell and is skipped elsewhere)
const fs = require("fs");
const os = require("os");
const path = require("path");
const cp = require("child_process");

const ROOT = path.join(__dirname, "..");
const ENG = path.join(ROOT, "engine");
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), "utf8");
let failed = 0;
function check(name, fn) {
  let why = null;
  try { why = fn(); } catch (e) { why = `threw: ${String(e.message).split("\n")[0]}`; }
  if (why === true || why === undefined) console.log(`ok   ${name}`);
  else { failed++; console.log(`FAIL ${name}: ${why}`); }
}
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const bashPath = (p) => p.replace(/\\/g, "/");
const bash = (args, opts) => cp.spawnSync("bash", args, { encoding: "utf8", timeout: 120000, ...opts });
const cleanup = [];

// ── build-pdf.js: the companion tutorial's source is tutorial.html, and it is found
{
  const d = tmp("swarm-pdf-"); cleanup.push(d);
  fs.copyFileSync(path.join(ROOT, "docs", "tutorials", "build-pdf.js"), path.join(d, "build-pdf.js"));
  fs.mkdirSync(path.join(d, "companion")); fs.writeFileSync(path.join(d, "companion", "tutorial.html"), "<html></html>");
  fs.mkdirSync(path.join(d, "table")); fs.writeFileSync(path.join(d, "table", "index.html"), "<html></html>");
  // (node itself stands in for Edge: it refuses the flags, so a folder that is found ends in "Edge failed", not in "skip")
  const run = (...folders) => cp.spawnSync(process.execPath, [path.join(d, "build-pdf.js"), ...folders], { encoding: "utf8", env: { ...process.env, EDGE: process.execPath } });
  check("build-pdf: `companion` is found (tutorial.html), not skipped for lack of index.html", () => {
    const r = run("companion");
    return !/skip companion/.test(r.stderr) && /companion: Edge failed/.test(r.stderr) ? true : `stderr: ${r.stderr.slice(0, 200)}`;
  });
  check("build-pdf: with no folder named, both tutorial folders are tried", () => {
    const r = run();
    return /companion: Edge failed/.test(r.stderr) && /table: Edge failed/.test(r.stderr) ? true : `stderr: ${r.stderr.slice(0, 300)}`;
  });
  const src = read("docs", "tutorials", "build-pdf.js");
  check("build-pdf: a PDF cut short by a timeout is a failure, not a build (only %%EOF counts)", () =>
    /e\.killed/.test(src) && /%%EOF/.test(src) ? true : "the catch accepts any file that exists");
  check("build-pdf: the header comments say what the code does", () =>
    !/no folder: every folder in PDF_NAMES/.test(src) && !/prints the pages whose content runs past/.test(src) ? true : "the old sentences are back");
}

// ── make-crops.ps1: a rectangle outside its source is a failure, not a blank crop
if (process.platform === "win32") {
  check("make-crops: a rectangle outside the source image is reported and skipped (exit 1, no file)", () => {
    const d = tmp("swarm-crops-"); cleanup.push(d);
    const png = path.join(d, "src.png");
    const mk = cp.spawnSync("powershell", ["-NoProfile", "-Command", `Add-Type -AssemblyName System.Drawing; $b = New-Object System.Drawing.Bitmap 100,80; $b.Save('${png}'); $b.Dispose()`], { encoding: "utf8" });
    if (!fs.existsSync(png)) return `could not make a test image: ${mk.stderr}`;
    const list = path.join(d, "list.txt");
    fs.writeFileSync(list, `${png}|0|0|50|40|good.jpg\n${png}|60|0|100|40|bad.jpg\n`);
    const out = path.join(d, "out");
    const r = cp.spawnSync("powershell", ["-NoProfile", "-File", path.join(ROOT, "docs", "tutorials", "table", "make-crops.ps1"), list, out], { encoding: "utf8" });
    if (!fs.existsSync(path.join(out, "good.jpg"))) return `the good crop was not made: ${r.stdout} ${r.stderr}`;
    if (fs.existsSync(path.join(out, "bad.jpg"))) return "a crop outside the image was written";
    return /bad rect for bad\.jpg/.test(r.stdout) && r.status === 1 ? true : `status ${r.status}: ${r.stdout}`;
  });
}

// ── companion/capture: the example update section has the real one's shape and words
{
  const S = require("../docs/tutorials/companion/capture/states.js");
  const web = read("companion", "src", "WebUi.cs");
  const body = web.slice(web.indexOf('{ "mode", "friend" }'), web.indexOf("// ──", web.indexOf('{ "mode", "friend" }')));
  const real = [...body.matchAll(/\{ "([a-zA-Z]+)", /g)].map((m) => m[1]).filter((k) => k !== "possible" && k !== "target" && k !== "from" && k !== "why" && k !== "self" && k !== "waiting");
  check("states.js: the update section carries every field WebUi.UpdateSection sends in friend mode", () => {
    const have = Object.keys(S.ready.update);
    const missing = real.filter((k) => !have.includes(k));
    return real.length > 15 && !missing.length ? true : `missing: ${missing.join(",")} (read ${real.length} real keys)`;
  });
  check("states.js: up to date says \"Up to date\", the check button \"Check now\", and the revert button is there", () => {
    const u = S.ready.update, ids = u.actions.map((a) => a.id);
    return u.title === "Up to date" && u.actions.find((a) => a.id === "update-check").label === "Check now" && ids.includes("update-revert") ? true : JSON.stringify(u.actions.map((a) => a.label));
  });
  check("states.js: no example update button says \"Check for updates\"", () => !/label: "Check for updates"/.test(read("docs", "tutorials", "companion", "capture", "states.js")) ? true : "the old label is back");
  check("states.js: the Docker cores button of the current setting is marked (now) and disabled", () => {
    const m = S.ready.menu.find((x) => x.id === "wsl-cores-2");
    return /\(now\)/.test(m.label) && m.enabled === false && /2 CPUs/.test(S.ready.lights[0].text) ? true : JSON.stringify(m);
  });
  const shoot = read("docs", "tutorials", "companion", "capture", "shoot.js");
  check("shoot.js: the fake answers match by path, so a query string on the poll still gets them", () => /new URL\(request\.url\)\.pathname/.test(shoot) && !/request\.url\.endsWith/.test(shoot) ? true : "endsWith on the whole URL");
  check("shoot.js: no page target is a clear error, and a failed Fetch answer cannot crash the run", () =>
    /!list\.some\(\(t\) => t\.type === "page"\)/.test(shoot) && /try \{[\s\S]*Fetch\.continueRequest[\s\S]*\} catch/.test(shoot) ? true : "the guards are gone");
}

// ── engine/engine-build-id.sh: a CRLF build-images.sh gives the same id as the JS recipe
{
  const { engineBuildId } = require("../tools/engine-build-id");
  // (Git Bash's sed and $(...) drop a CR on their own, so on Windows the run below cannot go red: the text check can)
  check("engine-build-id.sh: both pins are read through tr -d '\\r', as the patches are", () =>
    (read("engine", "engine-build-id.sh").match(/tr -d '\\r' < "\$dir\/build-images\.sh"/g) || []).length === 2 ? true : "a pin is read with the CR left on");
  check("engine-build-id.sh: a build-images.sh with CRLF line ends gives the same id (pins read without the CR)", () => {
    const d = tmp("swarm-ebid-"); cleanup.push(d);
    for (const f of ["manabrew.patch", "forge.patch"]) fs.copyFileSync(path.join(ENG, f), path.join(d, f));
    fs.writeFileSync(path.join(d, "build-images.sh"), read("engine", "build-images.sh").replace(/\r?\n/g, "\r\n"));
    const sh = bash([path.join(ENG, "engine-build-id.sh"), bashPath(d)]).stdout.trim();
    return sh === engineBuildId(d) ? true : `${sh} vs ${engineBuildId(d)}`;
  });
}

// ── a fake toolchain on PATH, to run the engine scripts without the network, Docker or Java
function fakeTools(extra) {
  const bin = tmp("swarm-bin-"); cleanup.push(bin);
  const log = path.join(bin, "calls.log");
  const mk = (name, body) => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  // git: logs every call; `log -1 --format=%s` answers like a finished tree's; everything else succeeds quietly
  mk("git", `echo "git $*" >> "${bashPath(log)}"\ncase "$*" in *"log -1"*) echo "\${FAKE_GIT_SUBJECT:-nothing}" ;; esac\nexit 0`);
  mk("docker", `echo "docker $*" >> "${bashPath(log)}"; exit 1`);
  for (const [n, b] of Object.entries(extra || {})) mk(n, b);
  return { bin, log, calls: () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "") };
}
const envWith = (bin, more) => ({ ...process.env, PATH: `${bashPath(bin)}:${process.env.PATH}`, ...more });

// ── engine/build-images.sh: ENGINE_BUILD_DIR is only wiped when this script made it
{
  check("build-images: a non-empty ENGINE_BUILD_DIR without the marker is refused before anything runs (git never called, files kept)", () => {
    const t = fakeTools();
    const d = tmp("swarm-bd-"); cleanup.push(d);
    fs.writeFileSync(path.join(d, "my-work.txt"), "mine");
    const r = bash([path.join(ENG, "build-images.sh"), "t"], { env: envWith(t.bin, { ENGINE_BUILD_DIR: bashPath(d) }) });
    if (r.status === 0) return "exited 0";
    if (t.calls().trim() !== "") return `ran: ${t.calls().split("\n")[0]}`;
    return fs.existsSync(path.join(d, "my-work.txt")) && /not empty/.test(r.stderr) ? true : r.stderr;
  });
  check("build-images: an empty ENGINE_BUILD_DIR, and one with the marker, are accepted (git is called)", () => {
    for (const marked of [false, true]) {
      const t = fakeTools();
      const d = tmp("swarm-bd-"); cleanup.push(d);
      if (marked) fs.writeFileSync(path.join(d, ".engine-build-dir"), "x");
      bash([path.join(ENG, "build-images.sh"), "t"], { env: envWith(t.bin, { ENGINE_BUILD_DIR: bashPath(d) }) });
      if (!/git -C .* init/.test(t.calls())) return `${marked ? "marked" : "empty"}: git was not called`;
    }
    return true;
  });
}

// ── engine/make-patches.sh: CRLF files stay CRLF in the patch; a deleted file does not abort the run
{
  const sh = (cwd, cmd) => cp.execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.autocrlf=false", ...cmd], { cwd, encoding: "utf8", stdio: "pipe" });
  const mkRepo = (dir) => { fs.mkdirSync(dir, { recursive: true }); sh(dir, ["init", "-q"]); };
  const commit = (dir) => { sh(dir, ["add", "-A"]); sh(dir, ["commit", "-qm", "c"]); };
  const D = tmp("swarm-mp-"); cleanup.push(D);
  const here = path.join(D, "engine"), src = path.join(D, "src"), work = path.join(D, "work");
  fs.mkdirSync(here);
  fs.copyFileSync(path.join(ENG, "make-patches.sh"), path.join(here, "make-patches.sh"));
  // a clean tree (upstream) with a big CRLF file whose first byte run holds a CR at once, a small LF file and a file to delete
  const bigCrlf = "// header\r\n" + "int x = 1;\r\n".repeat(200000);
  mkRepo(src); mkRepo(path.join(src, "forge")); fs.writeFileSync(path.join(src, ".gitignore"), "forge/\n");
  fs.writeFileSync(path.join(src, "Big.java"), bigCrlf); fs.writeFileSync(path.join(src, "Small.java"), "a\nb\n"); fs.writeFileSync(path.join(src, "Gone.java"), "bye\n");
  commit(src); fs.writeFileSync(path.join(src, "forge", "F.java"), "f\n"); commit(path.join(src, "forge"));
  // the checkout: same files, edited with LF line ends (a Windows editor's), one deleted
  sh(D, ["clone", "-q", src, work]); sh(D, ["clone", "-q", path.join(src, "forge"), path.join(work, "forge")]);
  fs.writeFileSync(path.join(work, "Big.java"), bigCrlf.replace(/\r\n/g, "\n").replace("int x = 1;\n", "int x = 2;\n"));
  fs.writeFileSync(path.join(work, "Small.java"), "a\nB\n");
  fs.rmSync(path.join(work, "Gone.java"));
  const r = bash([bashPath(path.join(here, "make-patches.sh"))], { env: { ...process.env, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.autocrlf", GIT_CONFIG_VALUE_0: "false", /* (as the trees build-images.sh makes) */ ENGINE_WORK_DIR: bashPath(work), ENGINE_BUILD_DIR: bashPath(src) } });
  const patch = fs.existsSync(path.join(here, "manabrew.patch")) ? fs.readFileSync(path.join(here, "manabrew.patch"), "latin1") : "";
  check("make-patches: a deleted file does not abort the run, and the patch carries the deletion", () =>
    r.status === 0 && /deleted file mode[\s\S]*Gone\.java|Gone\.java[\s\S]*deleted file mode/.test(patch) ? true : `status ${r.status}: ${(r.stderr || "").slice(0, 200)}`);
  check("make-patches: a CRLF upstream file edited as LF keeps its CRLF in the patch (the two changed lines end in CR)", () => {
    const changed = patch.split("\n").filter((l) => /^[-+]int x = [12];/.test(l));
    return changed.length === 2 && changed.every((l) => l.endsWith("\r")) ? true : `changed lines: ${JSON.stringify(changed)}`;
  });
  check("make-patches: the clean tree is put back when the run ends", () => sh(src, ["status", "--porcelain"]).trim() === "" ? true : sh(src, ["status", "--porcelain"]));
}

// ── engine/test-harness-local.sh: a half-built tree is finished, not trusted; a failed class shows its tail
{
  const pins = (() => { const s = read("engine", "build-images.sh"); return `${/^MANABREW_COMMIT=(.*)$/m.exec(s)[1]} ${/^FORGE_COMMIT=(.*)$/m.exec(s)[1]}`; })();
  const mkWork = (stamp, subject) => {
    const w = tmp("swarm-hl-"); cleanup.push(w);
    fs.mkdirSync(path.join(w, "forge", "forge-game"), { recursive: true });
    fs.mkdirSync(path.join(w, ".git")); fs.mkdirSync(path.join(w, "forge", ".git"));
    fs.mkdirSync(path.join(w, "forge-harness", "target"), { recursive: true });
    fs.mkdirSync(path.join(w, "forge-harness", "src", "main", "java"), { recursive: true });
    fs.mkdirSync(path.join(w, "forge-harness", "src", "test", "java"), { recursive: true });
    fs.writeFileSync(path.join(w, "forge-harness", "src", "main", "java", "A.java"), "class A {}");
    fs.writeFileSync(path.join(w, "forge-harness", "src", "test", "java", "ATest.java"), "class ATest {}");
    fs.writeFileSync(path.join(w, "forge-harness", "target", "forge-harness-jar-with-dependencies.jar"), "");
    if (stamp !== null) fs.writeFileSync(path.join(w, ".git", "engine-patched-pins"), stamp);
    return w;
  };
  const run = (w, subject, extra, extraEnv) => {
    const t = fakeTools({ javac: "exit 0", java: 'echo "ok first"; echo "Exception in thread main: boom-trace"; exit 1', ...extra });
    const r = bash([path.join(ENG, "test-harness-local.sh"), "SomeTest"], { env: envWith(t.bin, { ENGINE_WORK_DIR: bashPath(w), FAKE_GIT_SUBJECT: subject || "nothing", FAKE_MB_PARENT: pins.split(" ")[0], FAKE_FORGE_PARENT: pins.split(" ")[1], ...(extraEnv || {}) }) });
    return { r, calls: t.calls() };
  };
  check("test-harness-local: forge-game without the completion marker (a fetch that never got its patches) is set up again", () => {
    const { calls } = run(mkWork(null));
    return /fetch/.test(calls) && /apply/.test(calls) ? true : `git calls: ${calls.replace(/\n/g, " | ").slice(0, 200)}`;
  });
  check("test-harness-local: a tree whose marker names the current pins is used as it is (no fetch)", () => {
    const { calls } = run(mkWork(pins));
    return !/fetch/.test(calls) ? true : "fetched again";
  });
  check("test-harness-local: a tree made before the marker, both heads 'patched', is accepted (no fetch)", () => {
    const { calls } = run(mkWork(null), "patched");
    return !/fetch/.test(calls) ? true : "fetched again";
  });
  check("test-harness-local: a pre-marker tree on OTHER pins is not stamped as current (it stops the run, tree kept)", () => {
    const { r, calls } = run(mkWork(null), "patched", undefined, { FAKE_MB_PARENT: "aaaa", FAKE_FORGE_PARENT: "bbbb" });
    return r.status === 1 && /other pinned commits/.test(r.stderr) && !/fetch/.test(calls) ? true : `status ${r.status}: ${r.stderr}`;
  });
  check("test-harness-local: a marker for other pins stops the run (exit 1, tree kept) unless ENGINE_REBUILD_WORK=1", () => {
    const w = mkWork("aaaa bbbb");
    const { r, calls } = run(w);
    return r.status === 1 && /other pinned commits/.test(r.stderr) && !/fetch/.test(calls) ? true : `status ${r.status}: ${r.stderr}`;
  });
  check("test-harness-local: the pins are read from build-images.sh, not copied (the marker is written with them)", () => {
    const w = mkWork(null);
    run(w);
    return fs.existsSync(path.join(w, ".git", "engine-patched-pins")) && fs.readFileSync(path.join(w, ".git", "engine-patched-pins"), "utf8").trim() === pins ? true : "marker missing or other pins";
  });
  check("test-harness-local: a class that printed ok lines and then died still shows its last lines (the exception)", () => {
    const { r } = run(mkWork(pins));
    return /boom-trace/.test(r.stdout) && /ok first/.test(r.stdout) && r.status === 1 ? true : r.stdout;
  });
  const hs = read("engine", "checks", "harness-tests.sh");
  check("harness-tests.sh: the failing branch prints the tail of the output too (read as text: the script runs only in the image)", () => {
    const failing = hs.slice(hs.indexOf("else\n    echo \"exit=$?\""), hs.indexOf("\n  fi", hs.indexOf("else\n    echo \"exit=$?\"")));
    return /tail -15/.test(failing) ? true : "no tail in the failing branch";
  });
}

// ── engine/checks/mutate-in-image.sh: its header no longer cites an overlay runner harness-tests.sh does not have
check("mutate-in-image: the header does not claim harness-tests.sh has an overlay runner", () =>
  !/as harness-tests\.sh's overlay/.test(read("engine", "checks", "mutate-in-image.sh").replace(/\s*\n#\s*/g, " ")) ? true : "the false sentence is back");

// ── the legacy Lua files, on fengari
let fengari = null;
try { fengari = require(require.resolve("fengari", { paths: [path.join(__dirname, "lua"), ...(process.env.NODE_PATH ? process.env.NODE_PATH.split(path.delimiter) : [])] })); } catch (e) { console.log(`skip the Lua checks: fengari not found (${e.message.split("\n")[0]})`); }
if (fengari) {
  const { lua, lauxlib, lualib, to_luastring } = fengari;
  const sim = () => {
    const L = lauxlib.luaL_newstate(); lualib.luaL_openlibs(L);
    const run = (code, name) => {
      if (lauxlib.luaL_loadbuffer(L, to_luastring(code), null, to_luastring(name || "=chunk")) !== lua.LUA_OK) { const e = lua.lua_tojsstring(L, -1); lua.lua_pop(L, 1); throw new Error(`does not compile: ${e}`); }
      if (lua.lua_pcall(L, 0, 1, 0) !== lua.LUA_OK) { const e = lua.lua_tojsstring(L, -1); lua.lua_pop(L, 1); throw new Error(e); }
      const v = lua.lua_isstring(L, -1) ? lua.lua_tojsstring(L, -1) : null; lua.lua_pop(L, 1); return v;
    };
    // the bits of TTS these two files touch
    run(`
      OUT, SENT, XML = {}, {}, {}
      local realprint = print
      print = function(...) local t = {} for _, v in ipairs({...}) do t[#t + 1] = tostring(v) end OUT[#OUT + 1] = table.concat(t, " ") end
      printToColor = function(s) OUT[#OUT + 1] = s end
      sendExternalMessage = function(m) SENT[#SENT + 1] = m end
      Wait = { frames = function(f) f() end }
      UI = { setXml = function(x) XML[#XML + 1] = x end }
      JSON = { encode = function(t) return "{}" end, decode = function(s) return {} end }
      Player = {}
      getSeatedPlayers = function() return { "White" } end
      broadcastToAll = function() end
      broadcastToColor = function() end
    `, "=sim");
    return { run, last: () => run("return XML[#XML] or ''"), out: () => run("return table.concat(OUT, '\\n')"), sent: () => Number(run("return tostring(#SENT)")) };
  };
  const loadLua = (f) => { const s = sim(); s.run(read("tts", f), `=${f}`); return s; };

  check("echo-test.lua: `echotest 0` runs one ping and finishes without an error", () => {
    const s = loadLua("echo-test.lua");
    s.run('onChat("echotest 0", {})');
    if (s.sent() !== 1) return `sent ${s.sent()} pings`;
    s.run('onExternalMessage({ t = "pong", id = 1 })');
    return /1 pings/.test(s.out()) ? true : s.out();
  });
  check("echo-test.lua: `echotest stop` ends a run a lost pong left waiting, so the next one starts", () => {
    const s = loadLua("echo-test.lua");
    s.run('onChat("echotest 5", {})');
    s.run('onChat("echotest stop", {})');
    const before = s.sent();
    s.run('onChat("echotest 3", {})');
    return s.sent() === before + 1 && !/Already running\.$/m.test(s.out()) ? true : s.out();
  });
  check("echo-test.lua: a pong that arrives after `echotest stop` does not restart the run", () => {
    const s = loadLua("echo-test.lua");
    s.run('onChat("echotest 5", {})');
    s.run('onChat("echotest stop", {})');
    const before = s.sent();
    s.run('onExternalMessage({ t = "pong", id = 1 })');
    return s.sent() === before ? true : `sent ${s.sent() - before} more pings after stop`;
  });
  check("echo-test.lua: a finish with no results prints a note instead of raising", () => {
    const s = loadLua("echo-test.lua");
    s.run("finish()");
    return /no results/.test(s.out()) ? true : s.out();
  });

  const prompt = (s, extra) => s.run(`onExternalMessage(${extra})`);
  check("mtg-board.lua: a number prompt with a minimum and no maximum still shows a button (not none)", () => {
    const s = loadLua("mtg-board.lua");
    prompt(s, '{ t = "prompt", color = "White", promptId = "p1", mode = "number", min = 3, title = "x", text = "y" }');
    return /id="n\|White\|3"/.test(s.last()) ? true : "no button for 3";
  });
  check("mtg-board.lua: a number range over 21 shows a note that it is cut, and no button past the cut", () => {
    const s = loadLua("mtg-board.lua");
    prompt(s, '{ t = "prompt", color = "White", promptId = "p1", mode = "number", min = 0, max = 40, title = "x", text = "y" }');
    const x = s.last();
    return /id="n\|White\|20"/.test(x) && !/id="n\|White\|21"/.test(x) && /showing 0-20 of 0-40/.test(x) ? true : "no note, or buttons past 20";
  });
  check("mtg-board.lua: a multi prompt with no min and max does not say 'need nil'", () => {
    const s = loadLua("mtg-board.lua");
    prompt(s, '{ t = "prompt", color = "White", promptId = "p1", mode = "multi", options = { { id = "a", label = "A" } }, title = "x", text = "y" }');
    return !/nil/.test(s.last()) ? true : "nil in the confirm label";
  });
  check("mtg-board.lua: `clear` (a game reset) expands a panel the player had collapsed", () => {
    const s = loadLua("mtg-board.lua");
    prompt(s, '{ t = "view", color = "White", view = { turn = 1, step = "Main", active = "White", priority = "White", players = {} } }');
    s.run('Player = { White = { color = "White", seated = true } } onMtgClick({ color = "White" }, "", "toggle|White|")');
    if (!/MTG  show/.test(s.last())) return "the panel did not collapse";
    prompt(s, '{ t = "clear" }');
    prompt(s, '{ t = "view", color = "White", view = { turn = 1, step = "Main", active = "White", priority = "White", players = {} } }');
    return /<Panel /.test(s.last()) && /MTG  hide/.test(s.last()) ? true : "still collapsed after the reset";
  });
}

for (const d of cleanup) fs.rmSync(d, { recursive: true, force: true });
console.log(failed ? `${failed} FAILED` : "all passed");
process.exit(failed ? 1 : 0);
