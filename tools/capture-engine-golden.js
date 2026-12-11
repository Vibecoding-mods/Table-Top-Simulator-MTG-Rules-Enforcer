// Captures the engine golden master (tests/golden/engine-run.js drives it) into tests/golden/engine/.
//   node C:/Users/bruhm/mtg-tts/tmp/slot.js node tools/capture-engine-golden.js [--tag deployed|<tag>] [--layer java|wire|all] [--only <text>]
// --tag: the engine build (default "deployed": the images stack/deployed.json names, what :exile is; else
// mtg-harness-test:<tag>, mtg-forge-node:<tag>, mtg-relay:<tag or ENGINE_RELAY>). Runs the whole drive TWICE (fresh
// engine containers each time, the second in reverse order); a case whose two runs are not byte-identical is not a behaviour: it is left out, named
// in meta.json's "unstable" and the exit code is 1 (--strict: nothing written at all). --only re-captures the matching cases and keeps the rest.
// About 25 minutes for both runs of both layers on this PC (one engine container at a time, 2 CPUs each).
const fs = require("fs");
const path = require("path");
const R = require("../tests/golden/engine-run");

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const TAG = arg("tag", process.env.ENGINE_TAG || "deployed");
const LAYER = arg("layer", "all");
const ONLY = arg("only", null) ? new RegExp(arg("only")) : null; // (a regex on the case name)
const DIR = path.join(__dirname, "..", "tests", "golden", "engine");

// the file a case lives in (each a few MB at most): a game per file, scenarios by their name's family
function fileOf(name) {
  const [kind, rest] = name.split("/");
  if (kind === "game") return `java-game-${rest}`;
  if (kind === "scenario") { const fam = rest.split("-")[0]; return `java-scenario-${["live", "mech", "kw"].includes(fam) ? fam : "other"}`; }
  return `java-${kind}`;
}

// one run of the chosen layers: { file: [records] }
// reversed: the java cases in the opposite order, so a case whose record depends on what the engine ran before it
// (Forge's counters) differs between the two runs and is caught here, not later in a subset run
async function runOnce(img, label, reversed) {
  const out = {};
  if (LAYER !== "wire") {
    const order = R.javaCases(ONLY ? (n) => ONLY.test(n) : null);
    const cases = reversed ? [...order].reverse() : order;
    const got = new Map();
    let eng = R.javaEngine(img.harness);
    await eng.ready;
    for (const c of cases) {
      const t0 = Date.now();
      let r;
      try { r = await R.javaCase(eng, c); } catch (e) {
        r = { name: c.name, crash: String(e.message).split("\n")[0] };
        eng.quit(); eng = R.javaEngine(img.harness); await eng.ready; // (a dead engine: a fresh one for the next case)
      }
      got.set(c.name, r);
      console.log(`${label} ${c.name}: ${r.steps?.length ?? 0} steps, ${r.end || r.start || r.crash} (${Date.now() - t0} ms)`);
    }
    eng.quit();
    for (const c of order) (out[fileOf(c.name)] ||= []).push(got.get(c.name));
  }
  if (LAYER !== "java") {
    const cases = R.wireCases().filter((c) => !ONLY || ONLY.test(c.name));
    if (cases.length) {
      const stack = await R.wireStack(img);
      try {
        for (const c of cases) {
          const t0 = Date.now();
          let r;
          try { r = await R.wireCase(stack, c); } catch (e) { r = { name: c.name, crash: String(e.message).split("\n")[0] }; }
          (out.wire ||= []).push(r);
          console.log(`${label} ${c.name}: ${r.steps?.length ?? 0} steps, ${r.end || r.crash} (${Date.now() - t0} ms)`);
        }
      } finally { stack.down(); }
    }
  }
  return out;
}

(async () => {
  const img = R.images(TAG);
  for (const i of [LAYER !== "wire" && img.harness, LAYER !== "java" && img.node, LAYER !== "java" && img.relay].filter(Boolean)) {
    if (!R.imageExists(i)) { console.log(`no image ${i}`); process.exit(2); }
  }
  const t0 = Date.now();
  const a = await runOnce(img, "run 1");
  const t1 = Date.now();
  const b = await runOnce(img, "run 2", true);
  const bad = [];
  for (const f of Object.keys(a)) for (let k = 0; k < a[f].length; k++) {
    const x = a[f][k], y = b[f]?.[k];
    if (JSON.stringify(x) === JSON.stringify(y)) continue;
    bad.push(x.name);
    const i = (x.steps || []).findIndex((s, j) => JSON.stringify(s) !== JSON.stringify(y?.steps?.[j]));
    console.log(`unstable ${x.name} at step ${i}: ${R.diff(x.steps?.[i] || {}, y?.steps?.[i] || {}).slice(0, 6).map((l) => l.slice(0, 300)).join(" | ")}`);
  }
  // (a case that differs between the two runs is left out of the golden and named in meta.json's "unstable";
  // --strict writes nothing instead)
  if (bad.length) {
    console.log(`NOT DETERMINISTIC: ${bad.join(", ")}`);
    // (both runs of each, to read: <main checkout>/tmp/engine-golden-unstable.json)
    const both = bad.map((n) => Object.values(a).flat().find((r) => r.name === n)).map((r) => [r, Object.values(b).flat().find((q) => q.name === r.name)]);
    fs.writeFileSync(path.join(R.mainCheckout(), "tmp", "engine-golden-unstable.json"), JSON.stringify(both));
    if (process.argv.includes("--strict")) { console.log("nothing written (--strict)"); process.exit(1); }
    for (const f of Object.keys(a)) { a[f] = a[f].filter((r) => !bad.includes(r.name)); if (!a[f].length) delete a[f]; }
  }
  fs.mkdirSync(DIR, { recursive: true });
  for (const f of Object.keys(a)) {
    const file = path.join(DIR, `${f}.json`);
    let recs = a[f];
    if (ONLY && fs.existsSync(file)) { const old = fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)); const got = new Map(recs.map((r) => [r.name, r])); recs = [...old.map((r) => got.get(r.name) || r), ...recs.filter((r) => !old.some((o) => o.name === r.name))]; got.clear(); }
    fs.writeFileSync(file, `${recs.map((r) => JSON.stringify(r)).join("\n")}\n`);
  }
  const meta = { capturedFrom: { tag: TAG, harness: img.harness, node: img.node, relay: img.relay, build: img.build }, at: new Date().toISOString().slice(0, 10),
    files: Object.fromEntries(fs.readdirSync(DIR).filter((f) => f.endsWith(".json") && f !== "meta.json").map((f) => [f, fs.statSync(path.join(DIR, f)).size])),
    runSeconds: Math.round((t1 - t0) / 1000), unstable: bad };
  // (with --only, the cases not re-run keep their old verdict)
  if (ONLY && fs.existsSync(path.join(DIR, "meta.json"))) {
    const old = JSON.parse(fs.readFileSync(path.join(DIR, "meta.json"), "utf8"));
    meta.unstable = [...new Set([...(old.unstable || []).filter((n) => !ONLY.test(n)), ...bad])];
    meta.runSeconds = old.runSeconds;
  }
  fs.writeFileSync(path.join(DIR, "meta.json"), `${JSON.stringify(meta, null, 1)}\n`);
  console.log(`both runs identical; written ${Object.keys(a).map((f) => `${f}.json (${a[f].length} cases)`).join(", ")}; one run ${meta.runSeconds} s`);
  process.exit(bad.length ? 1 : 0);
})().catch((e) => { console.log(`FAIL capture-engine-golden: ${e.stack}`); process.exit(2); });
