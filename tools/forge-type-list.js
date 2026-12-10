// Shared by tools/build-forge-plane-list.js and tools/build-forge-scheme-list.js: the [types, name] row of every Forge
// card script whose Types: line matches a pattern. Reads the card scripts inside the running engine container
// (argv[2], default stack-forge-room-1), or a local Forge checkout's cardsfolder with --dir <path>.
const { execFileSync } = require("child_process");

// typeGrep: the grep -E pattern for the Types: line, e.g. "(Plane|Phenomenon)( |$)"
function listByType(typeGrep) {
  const at = process.argv.indexOf("--dir");
  const SCRIPT = `grep -rlE '^Types:${typeGrep}' --include='*.txt' . | xargs awk 'FNR==1{if(n)print t "\\t" n; n=""; t=""} /^Name:/{sub(/^Name:/,""); sub(/\\r$/,""); n=$0} /^Types:/{sub(/^Types:/,""); sub(/\\r$/,""); t=$0} END{if(n)print t "\\t" n}'`;
  const raw = at > 0
    ? execFileSync("sh", ["-c", SCRIPT], { cwd: process.argv[at + 1], maxBuffer: 16 * 1024 * 1024, encoding: "utf8" })
    : execFileSync("docker", ["exec", process.argv[2] || "stack-forge-room-1", "sh", "-c", `cd /build/forge/forge-gui/res/cardsfolder && ${SCRIPT}`],
      { maxBuffer: 16 * 1024 * 1024, encoding: "utf8" });
  return raw.split("\n").map((line) => line.split("\t")).filter(([, name]) => name);
}

module.exports = { listByType };
