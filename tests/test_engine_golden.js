// Engine golden master: drives an engine build (tests/golden/engine-run.js) and compares with tests/golden/engine/.
//   ENGINE_TAG=<tag> node C:/Users/bruhm/mtg-tts/tmp/slot.js node tests/test_engine_golden.js [--layer java|wire|all] [--only <text>]
// ENGINE_TAG (or --tag): default "deployed" (stack/deployed.json's images). A tag needs mtg-harness-test:<tag> (the java
// layer: docker build --target java-builder of the node's Dockerfile) and mtg-forge-node:<tag> + mtg-relay:<tag> (the
// wire layer; ENGINE_RELAY=<tag> picks another relay). ENGINE_HARNESS_SRC=<forge-harness dir>: compile that harness
// over the image's jar first (the mutation pass). Fails by case name, at the first differing step, with what differs.
// Re-capture after a deliberate change: tools/capture-engine-golden.js (TESTING.md, "Engine golden master").
// What it cannot see: TESTING.md lists it (concurrency, the real network, unseeded hosted randomness, cards not played).
require("./no-live-ports");
const fs = require("fs");
const path = require("path");
const R = require("./golden/engine-run");

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const TAG = arg("tag", process.env.ENGINE_TAG || "deployed");
const LAYER = arg("layer", process.env.ENGINE_LAYER || "all");
const ONLY = arg("only", process.env.ENGINE_ONLY || null);
const SRC = process.env.ENGINE_HARNESS_SRC || null;
// ENGINE_CASES=<regex>: only the cases whose name matches; ENGINE_FAIL_FAST=1: stop at the first case that differs
const CASES = process.env.ENGINE_CASES ? new RegExp(process.env.ENGINE_CASES) : null;
const FAST = !!process.env.ENGINE_FAIL_FAST;
// ENGINE_RETRIES=n: re-runs of a differing case before it fails (default 2; 0 for a build expected to differ);
// ENGINE_SAVE=<file>: every case's record as run, one JSON line each (to read a difference whole)
const RETRIES = Number(process.env.ENGINE_RETRIES ?? 2);
const SAVE = process.env.ENGINE_SAVE || null;
const DIR = path.join(__dirname, "golden", "engine");
const MAX_LINES = Number(process.env.ENGINE_DIFF_LINES || 12);

const load = (f) => fs.readFileSync(path.join(DIR, f), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const cut = (s = "(none)") => (s.length > 300 ? `${s.slice(0, 300)}...` : s);

// the first difference of one case, said: where (step n, its kind and prompt type) and the changed fields
function explain(w, g) {
  for (const k of ["start", "crash", "ops", "before"]) if (JSON.stringify(w[k]) !== JSON.stringify(g[k])) return [`${k}: want ${cut(JSON.stringify(w[k]))}`, `${" ".repeat(k.length)}  got  ${cut(JSON.stringify(g[k]))}`];
  const n = Math.max(w.steps?.length || 0, g.steps?.length || 0);
  for (let i = 0; i < n; i++) {
    const a = w.steps?.[i], b = g.steps?.[i];
    if (JSON.stringify(a) === JSON.stringify(b)) continue;
    if (!a || !b) return [`step ${i}: ${a ? "missing (the run ended early)" : "extra (the golden ended here)"}; want end "${w.end}", got "${g.end}"`, ...(b ? [`  got step: ${b.kind} ${b.who} ${b.prompt?.type || ""}`] : [])];
    const lines = R.diff(a, b).map((l) => `  ${cut(l)}`);
    return [`step ${i} (${a.kind}, ${a.who}${a.prompt?.type ? `, ${a.prompt.type}` : ""}${a.prompt?.presentation?.title ? ` "${a.prompt.presentation.title}"` : ""}), want -> got:`, ...lines.slice(0, MAX_LINES), ...(lines.length > MAX_LINES ? [`  ... ${lines.length - MAX_LINES} more`] : [])];
  }
  return ["end/final:", ...R.diff({ end: w.end, final: w.final, notes: w.notes }, { end: g.end, final: g.final, notes: g.notes }).map((l) => `  ${cut(l)}`)];
}

(async () => {
  const img = R.images(TAG);
  const files = fs.readdirSync(DIR).filter((f) => f.endsWith(".json") && f !== "meta.json")
    .filter((f) => (LAYER === "all" ? true : LAYER === "wire" ? f === "wire.json" : f.startsWith("java-")));
  const want = files.flatMap((f) => load(f)).filter((r) => (!ONLY || r.name.includes(ONLY)) && (!CASES || CASES.test(r.name)));
  const got = new Map();
  let failed = 0;
  let flaky = 0;
  const check = async (w, g, again) => {
    if (!g) { failed++; console.log(`FAIL ${w.name}: case not run (removed from tests/golden/engine-run.js?)`); return; }
    if (JSON.stringify(w) === JSON.stringify(g)) return;
    // (a few cases differ now and then between two runs of one build: the harness's wall-clock budgets under load.
    // A case that differs is run up to twice more; a behaviour change differs every time)
    for (let k = 0; again && k < RETRIES; k++) if (JSON.stringify(w) === JSON.stringify(await again())) { flaky++; console.log(`  ${w.name}: matched on run ${k + 2}`); return; }
    failed++;
    console.log(`FAIL ${w.name}: ${explain(w, g).join("\n")}`);
  };
  const stop = () => FAST && failed;
  const t0 = Date.now();
  if (LAYER !== "wire") {
    if (!R.imageExists(img.harness)) { console.log(`FAIL no image ${img.harness} (build it: docker build --target java-builder -f manabrew-rs/crates/self-hosted-node/Dockerfile -t ${img.harness} <tree>)`); process.exit(2); }
    // (the cases the capture found unstable, meta.json's "unstable", are not run: they have no golden)
    const unstable = new Set(JSON.parse(fs.readFileSync(path.join(DIR, "meta.json"), "utf8")).unstable || []);
    if (unstable.size) console.log(`not compared (two runs of one build differ): ${[...unstable].join(", ")}`);
    const cases = R.javaCases((n) => !unstable.has(n) && (want.some((w) => w.name === n) || (!ONLY && !CASES && LAYER !== "wire")));
    let eng = R.javaEngine(img.harness, { harnessSrc: SRC });
    await eng.ready.catch((e) => { console.log(`FAIL the engine did not start: ${e.message.slice(0, 1500)}`); process.exit(2); });
    for (const c of cases) {
      let r;
      try { r = await R.javaCase(eng, c); } catch (e) {
        r = { name: c.name, crash: String(e.message).split("\n")[0] };
        eng.quit(); eng = R.javaEngine(img.harness, { harnessSrc: SRC }); await eng.ready;
      }
      got.set(c.name, r);
      if (process.env.ENGINE_VERBOSE) console.log(`  ${c.name}: ${r.steps?.length ?? 0} steps, ${r.end || r.start || r.crash}`);
      const w = want.find((x) => x.name === c.name);
      if (w) await check(w, r, () => R.javaCase(eng, c).catch((e) => ({ name: c.name, crash: String(e.message).split("\n")[0] })));
      if (stop()) break;
    }
    eng.quit();
  }
  if (LAYER !== "java" && !stop() && want.some((w) => w.name.startsWith("wire/"))) {
    for (const i of [img.node, img.relay]) if (!R.imageExists(i)) { console.log(`FAIL no image ${i}`); process.exit(2); }
    let stack = await R.wireStack(img), fresh = true;
    try {
      for (const c of R.wireCases().filter((x) => want.some((w) => w.name === x.name))) {
        // ENGINE_WIRE_FRESH=1: a new relay + node per case (a build whose room stays "in game" after a game ends)
        if (process.env.ENGINE_WIRE_FRESH === "1" && !fresh) { stack.down(); stack = await R.wireStack(img); }
        fresh = false;
        let r;
        try { r = await R.wireCase(stack, c); } catch (e) { r = { name: c.name, crash: String(e.message).split("\n")[0] }; }
        got.set(c.name, r);
        await check(want.find((x) => x.name === c.name), r, () => R.wireCase(stack, c).catch((e) => ({ name: c.name, crash: String(e.message).split("\n")[0] })));
        if (stop()) break;
      }
    } finally { stack.down(); }
  }
  if (!stop()) {
    for (const w of want) if (!got.has(w.name)) await check(w, null);
    for (const name of got.keys()) if (!want.some((w) => w.name === name)) { failed++; console.log(`FAIL ${name}: new case not in the golden (re-capture)`); }
  }
  if (SAVE) fs.writeFileSync(SAVE, [...got.values()].map((r) => JSON.stringify(r)).join("\n") + "\n");
  const s = Math.round((Date.now() - t0) / 1000);
  console.log(failed ? `\n${failed} of ${want.length} engine cases differ (${img.build}, ${s} s)` : `all ${want.length} engine cases match (${img.build}, ${s} s${flaky ? `; ${flaky} matched only on a re-run` : ""})`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log(`FAIL test_engine_golden: ${e.stack}`); process.exit(2); });
