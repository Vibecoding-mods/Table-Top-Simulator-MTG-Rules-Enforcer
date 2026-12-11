// 2026-12-09 swarm, tools-2 group: checks for the tools/ fixes that carry release or build logic.
//   node tests/test_swarm1209_tools2.js
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const ROOT = path.join(__dirname, "..");
let failed = 0, passed = 0;
const ok = (name, cond, why) => { if (cond) passed++; else { failed++; process.stdout.write(`FAIL ${name}${why !== undefined ? `: ${JSON.stringify(why)}` : ""}\n`); } };

// c61-1: --release --no-images is refused at once (a release's full zip must hold the images)
{
  const r = spawnSync(process.execPath, [path.join(ROOT, "tools", "make-friend-package.js"), "--release", "--no-images"], { encoding: "utf8", timeout: 120000 });
  ok("friend package: --release --no-images refused", r.status === 1 && /--no-images: a release's full zip must hold the images/.test(r.stderr || ""), { status: r.status, err: (r.stderr || "").slice(0, 200) });
}

// c61-6: the companion's version hash covers app.ico (build.cmd embeds it in the exe), so an icon-only change is a new part
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "swarm1209-ico-"));
  const argv = process.argv;
  try {
    fs.mkdirSync(path.join(root, "companion", "src"), { recursive: true });
    fs.writeFileSync(path.join(root, "companion", "src", "a.cs"), "class A {}");
    fs.writeFileSync(path.join(root, "companion", "app.ico"), "icon one");
    process.argv = [...argv, "--companion", root];
    const { companionVersion } = require("../tools/make-friend-package.js");
    const one = companionVersion();
    fs.writeFileSync(path.join(root, "companion", "app.ico"), "icon two");
    const two = companionVersion();
    ok("companion version: an icon-only change is a new version", typeof one === "string" && one !== two, { one, two });
  } finally { process.argv = argv; fs.rmSync(root, { recursive: true, force: true }); }
}

// c61-3, c63-1, c62-4: the in-place test-file graders must not count a crashed or timed-out test run as a catch: the synthetic
// "exit N" entry carries the CRASH: prefix and the caught/survived decision goes through graded() (a source contract: the
// mutators themselves need a full test run each, so this reads them)
for (const f of ["mutate-3hg", "mutate-archenemy", "mutate-3hg-table", "mutate-extra-turns", "mutate-loop-quiet", "mutate-stress-caps", "mutate-shared-turn-looks", "mutate-custom-art-2", "mutate-big-turns-2"]) {
  const src = fs.readFileSync(path.join(ROOT, "tools", `${f}.js`), "utf8");
  ok(`${f}: a crash entry is marked CRASH:`, /failed\.push\(`CRASH: [^`]*exit \$\{/.test(src));
  ok(`${f}: caught is decided by graded()`, /require\("\.\/mutate-golden-lib"\)/.test(src) && /graded\(failed\)/.test(src) && !/if \(failed\.length\) \{ caught\+\+/.test(src) && !/if \(!failed\.length\) survived\+\+/.test(src));
}
for (const f of ["mutate-shared-turn-looks", "mutate-custom-art-2", "mutate-big-turns-2"]) {
  const src = fs.readFileSync(path.join(ROOT, "tools", `${f}.js`), "utf8");
  ok(`${f}: a restore mismatch stops the run (exit 100)`, /if \(!ok\) \{.*process\.exit\(100\)/.test(src));
}

// c62-1, c62-2: the bracket mutators run the test green first and count a crash as no catch
for (const f of ["mutate-bracket-engine", "mutate-bracket-local"]) {
  const src = fs.readFileSync(path.join(ROOT, "tools", `${f}.js`), "utf8");
  ok(`${f}: a baseline run first`, /is red on (unchanged copies|the live files)/.test(src));
  ok(`${f}: a crash is CRASHED, not caught`, /crashed \? "CRASHED"/.test(src) && !/anyFail = [^;]*r\.status !== 0/.test(src));
}

// c61-2: every row of the accomplishments grader still matches the file exactly once
{
  const src = fs.readFileSync(path.join(ROOT, "bridge", "accomplishments.js"), "utf8");
  const rows = fs.readFileSync(path.join(ROOT, "tools", "mutate-accomplishments-golden.js"), "utf8");
  const m = /const MUTATIONS = \[([\s\S]*?)\n\];/.exec(rows);
  ok("accomplishments grader: its rows are readable", !!m);
  if (m) {
    const list = (new Function(`return [${m[1]}\n]`))();
    const stale = list.filter(([, from]) => src.split(from.replace(/\r?\n/g, src.includes("\r\n") ? "\r\n" : "\n")).length - 1 !== 1).map((r) => r[0]);
    ok("accomplishments grader: every row's `from` text is in the file exactly once", stale.length === 0, stale);
  }
}

// c60-4: a Node archive with no SHASUMS256.txt is refused unless --allow-unchecked-node; a wrong or unlisted one always is
{
  const { nodeSumsVerdict } = require("../tools/make-friend-package-unix.js");
  const hash = "a".repeat(64), name = "node-v24.22.1-linux-x64.tar.xz";
  ok("node sums: no file is a problem", !!nodeSumsVerdict({ name, hash, sumsText: null, allowUnchecked: false }).problem);
  ok("node sums: no file, allowed", nodeSumsVerdict({ name, hash, sumsText: null, allowUnchecked: true }).problem === undefined);
  ok("node sums: listed and matching", nodeSumsVerdict({ name, hash, sumsText: `${hash}  ${name}\n`, allowUnchecked: false }).listed === hash);
  ok("node sums: a wrong hash is refused even when unchecked is allowed", !!nodeSumsVerdict({ name, hash, sumsText: `${"b".repeat(64)}  ${name}\n`, allowUnchecked: true }).problem);
  ok("node sums: not listed is refused even when unchecked is allowed", !!nodeSumsVerdict({ name, hash, sumsText: `${hash}  other.tar.xz\n`, allowUnchecked: true }).problem);
}

(async () => {
  // c60-5: a truncated tar (no gzip error: the gzip layer is whole) is an error, not a short list
  const { Readable } = require("stream");
  const zlib = require("zlib");
  const { readTarGz, writeTarGz } = require("../tools/make-friend-package-unix.js");
  const chunks = [];
  const sink = new (require("stream").Writable)({ write(c, _e, cb) { chunks.push(c); cb(); } });
  await writeTarGz([{ name: "P/a.txt", mode: 0o644, data: Buffer.alloc(3000, 7) }], sink, { mtime: 1700000000 });
  const raw = zlib.gunzipSync(Buffer.concat(chunks));
  const whole = await readTarGz(Readable.from([zlib.gzipSync(raw)]));
  ok("tar reader: a whole archive reads", whole.some((e) => e.name === "P/a.txt" && e.size === 3000));
  let threw = false;
  try { await readTarGz(Readable.from([zlib.gzipSync(raw.subarray(0, 512 + 1000))])); } catch { threw = true; }
  ok("tar reader: an archive cut inside an entry is an error", threw);
  threw = false;
  try { await readTarGz(Readable.from([zlib.gzipSync(raw.subarray(0, 512 + 3072 + 100))])); } catch { threw = true; }
  ok("tar reader: an archive cut inside a header is an error", threw);
  console.log(`${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
