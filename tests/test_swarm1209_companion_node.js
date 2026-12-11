// The companion-node fixes of the 2026-12-09 swarm that need a process or a fake socket (the rest are in
// companion-node/selftest.js, run by test_companion_node.js):
//   - the bridge loop restarts the bridge after a spawn failure ('error' without 'exit')
//   - relayLogin gives up a connecting socket for good after a connect-stage timeout
//   node tests/test_swarm1209_companion_node.js
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const C = path.join(__dirname, "..", "companion-node");
let failed = 0, passed = 0;
const ok = (name, cond, why) => { if (cond) passed++; else { failed++; console.log(`FAIL ${name}${why ? `: ${why}` : ""}`); } };

async function loopRestarts() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mtg-loop-"));
  const child = spawn(process.execPath, ["-e", `
    const L = require(${JSON.stringify(path.join(C, "mods"))}).logic();
    const layout = L.makeLayout("friend", ${JSON.stringify(tmp.replace(/\\/g, "/"))});
    require(${JSON.stringify(path.join(C, "bridge-loop"))}).run(layout, ${JSON.stringify(path.join(tmp, "no-such-node"))}, {});
  `], { stdio: "ignore" });
  const log = path.join(tmp, "logs", "bridge.log");
  const starts = () => { try { return (fs.readFileSync(log, "utf8").match(/starting the bridge at/g) || []).length; } catch { return 0; } };
  const t0 = Date.now();
  while (starts() < 2 && Date.now() - t0 < 9000) await new Promise((r) => setTimeout(r, 200));
  const n = starts();
  child.kill();
  await new Promise((r) => setTimeout(r, 300));
  let text = ""; try { text = fs.readFileSync(log, "utf8"); } catch { /* none */ }
  fs.rmSync(tmp, { recursive: true, force: true });
  ok("bridge loop: a bridge that can't be spawned is tried again 3 s later (the loop doesn't sit idle)", n >= 2, `${n} start lines in ${Date.now() - t0} ms\n${text.slice(0, 400)}`);
  ok("bridge loop: the failure is in the log", /couldn't start node/.test(text), text.slice(0, 300));
  ok("bridge loop: one restart per failure, not two (error and exit share a single timer)", n <= 3, n);
}

async function relayLoginGivesUp() {
  const probes = require(path.join(C, "probes"));
  const realWs = global.WebSocket;
  let inst = null;
  global.WebSocket = class { constructor() { this.readyState = 0; this.closed = false; this.sent = []; inst = this; } close() { this.closed = true; } send(m) { this.sent.push(m); } };
  try {
    const r = await probes.relayLogin("ws://127.0.0.1:1/", "k", "room", 120);
    ok("relayLogin: a connect-stage timeout is a timeout", r.kind === "timeout", r);
    ok("relayLogin: the still-connecting socket is closed", inst.closed === true, inst.closed);
    inst.onopen && inst.onopen();
    ok("relayLogin: a late open does not log in after the give-up", inst.sent.length === 0, inst.sent);
  } finally { global.WebSocket = realWs; }
}

(async () => {
  await loopRestarts();
  await relayLoginGivesUp();
  console.log(`${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
