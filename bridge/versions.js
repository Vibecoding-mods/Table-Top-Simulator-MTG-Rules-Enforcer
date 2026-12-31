// Are the bridge, the table script and the engine the ones the last deploy put together? They are built and started
// separately, and each works alone, so a table from last week against a new engine fails only in play. tools/deploy.js
// writes stack/deployed.json; this file compares what is running with it. It warns and never blocks.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");

const home = require("./home");

const ROOT = path.join(__dirname, "..");
const MANIFEST = home.data("stack", "deployed.json");
const COMPOSE = home.data("stack", "compose.yml");
const BRIDGE_FILES = ["bridge.js", "state-delta.js", "presets.js", "versions.js", "editor-forward.js", "home.js", "gifs.js", "teams.js", "accomplishments.js", "leaderboard.js", "playerstats.js", "legality.js", "legality-worker.js", "format-rules.js", "custom-bans.js", "bracket-local.js", "bracket-engine.js", "bracket-data.js", "bracket-worker.js"].map((f) => path.join(__dirname, f));
// the table's source: every file that makes it (tools/make-table.js PATCHER_FILES). Until 2026-12-08 only the two Lua
// files make-engine-copy.js appends to Global were counted, so a change to make-engine-copy.js's own patches (the
// Scryfall User-Agent one) left the hash equal while the table changed
const TABLE_SOURCE = ["make-table.js", "make-engine-copy.js", "table-profile.js", "colour-range.js", "engine-json.lua", "engine-renderer.lua", "deckcheck.lua", "deckcheck-import.lua", "deckcheck-rik.lua", "bracket-links.lua", "bracket-links-import.lua"].map((f) => path.join(ROOT, "tools", f));
// The engine's containers, named as compose names them: COMPOSE_PROJECT_NAME, else the compose file's `name:`, else its
// folder ("stack": stack-forge-room-1). The friend package's file says `name: mtg-table`.
const PROJECT = process.env.COMPOSE_PROJECT_NAME || (() => { try { return /^name:\s*["']?([\w.-]+)/m.exec(fs.readFileSync(COMPOSE, "utf8"))[1]; } catch { return null; } })() || path.basename(path.dirname(COMPOSE));
const NODE_CONTAINER = `${PROJECT}-forge-room-1`, RELAY_CONTAINER = `${PROJECT}-relay-1`;

const sha8 = (data) => crypto.createHash("sha256").update(data).digest("hex").slice(0, 8);
// (a list of files: one hash over all of them, in order)
const fileHash = (file) => { try { return Array.isArray(file) ? sha8(file.map((x) => fs.readFileSync(x, "utf8")).join("\0")) : sha8(fs.readFileSync(file)); } catch { return null; } };
// The bridge's code: the .js files of ours it loads (its data files, bridge/*.json, are not hashed: a rebuilt one needs a bridge restart nobody is told about; hashing them means shipping them in the friend package's check too)
const bridgeHash = () => { try { return sha8(BRIDGE_FILES.map((f) => fs.readFileSync(f, "utf8")).join("\0")); } catch { return null; } };
const readManifest = () => { try { return JSON.parse(fs.readFileSync(MANIFEST, "utf8")); } catch { return null; } };

// The image each engine container is running: null for both when Docker can't say (down, or the stack isn't up)
function containerImages(done) {
  execFile("docker", ["inspect", "-f", "{{.Image}}", NODE_CONTAINER, RELAY_CONTAINER], { timeout: 8000 }, (err, out) => {
    const lines = String(out || "").trim().split(/\r?\n/);
    if (err || lines.length !== 2) return done({ node: null, relay: null });
    done({ node: lines[0].trim(), relay: lines[1].trim() });
  });
}

// The engine build id the running node says it is (its image's SELF_HOSTED_NODE_ENGINE_BUILD: engine/engine-build-id.sh's
// hash of the pins and the patches, which engine/build-images.sh bakes in): null when Docker can't say or the image is
// older than the setting
function containerBuild(done) {
  execFile("docker", ["inspect", "-f", "{{range .Config.Env}}{{println .}}{{end}}", NODE_CONTAINER], { timeout: 8000 }, (err, out) => {
    const line = String(out || "").split(/\r?\n/).find((l) => l.startsWith("SELF_HOSTED_NODE_ENGINE_BUILD="));
    const build = line ? line.slice("SELF_HOSTED_NODE_ENGINE_BUILD=".length).trim() : "";
    done(err || !build ? null : build);
  });
}

// now: { bridge, table, node, relay } (or { bridge, table, remote: true }: the engine on the host's own server). bridge: the hash of the code this process loaded. table: the stamp from the
// table's messages: undefined until one came, null from a table older than stamps. Returns what doesn't match, in a
// player's words.
function outOfStep(now, deployed) {
  if (!deployed) return ["No deploy on record: can't tell whether the bridge, table and engine match."];
  const out = [];
  if (now.bridge !== deployed.bridge) out.push("The bridge isn't the deployed one: restart it between games.");
  if (now.table === null) out.push("This table has no version: it is older than the last deploy. Load the save again.");
  else if (now.table === "dev") out.push("This table was built from source, not deployed.");
  else if (now.table !== undefined && now.table !== deployed.table) out.push("This table isn't the deployed one. Load the save again, and don't save over it from an older session.");
  if (now.remote) { /* the engine runs on the host's own server: its images aren't this computer's to check */ }
  else if (now.node === null) out.push("Can't read the engine's containers: is Docker up?");
  else {
    // (an image loaded from the friend package's tar has another id in Docker's classic store: its config digest,
    // which the package's record keeps as nodeConfig / relayConfig)
    if (now.node !== deployed.node && now.node !== deployed.nodeConfig) out.push("The engine isn't the deployed image.");
    if (now.relay !== deployed.relay && now.relay !== deployed.relayConfig) out.push("The relay isn't the deployed image.");
  }
  return out;
}

// Source edited since the deploy: not out of step yet, only waiting for the next one. (No table source here, as in the
// friend package: nothing to wait for.)
const waiting = (deployed) => (deployed ? [
  ...(bridgeHash() !== deployed.bridge ? ["the bridge's code"] : []),
  ...(![null, deployed.tableSource].includes(fileHash(TABLE_SOURCE)) ? ["the table's source (tools/engine-renderer.lua, tools/make-engine-copy.js and the files beside them)"] : []),
] : []);

module.exports = { MANIFEST, COMPOSE, BRIDGE_FILES, TABLE_SOURCE, sha8, fileHash, bridgeHash, readManifest, containerImages, containerBuild, outOfStep, waiting };
