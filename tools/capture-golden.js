// The shared body of the tools/capture_<name>_golden.js scripts that record a run module's runAll(): run it twice, refuse
// unless both runs are byte-identical (writing .run1 / .run2 beside the output to diff), then write the golden file.
// With --check it only runs twice and compares. `name` is the golden's stem (tests/golden/<name>_golden.json); `run` is
// the run module's path relative to tools/ (it exports runAll).
const fs = require("fs");
const path = require("path");

function captureGolden(name, runModule) {
  const { runAll } = require(runModule);
  const OUT = path.join(__dirname, "..", "tests", "golden", `${name}_golden.json`);
  return (async () => {
    const a = JSON.stringify(await runAll(), null, 1);
    const b = JSON.stringify(await runAll(), null, 1);
    if (a !== b) {
      fs.writeFileSync(OUT + ".run1", a); fs.writeFileSync(OUT + ".run2", b);
      console.error("NOT DETERMINISTIC: the two runs differ (see .run1 / .run2)");
      process.exit(1);
    }
    if (process.argv.includes("--check")) { console.log("deterministic: two runs identical"); return; }
    fs.writeFileSync(OUT, a + "\n");
    const rows = JSON.parse(a);
    const thrown = rows.filter((r) => r.threw).map((r) => `${r.name}: ${r.threw.type} ${r.threw.message}`);
    console.log(`recorded ${rows.length} cases -> ${path.relative(process.cwd(), OUT)} (${(a.length / 1024).toFixed(0)} KB); ${thrown.length} record a throw${thrown.length ? ":\n  " + thrown.join("\n  ") : ""}`);
  })();
}

module.exports = { captureGolden };
