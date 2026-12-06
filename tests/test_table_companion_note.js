// The companion's update note on the table (tools/engine-renderer.lua engineCompanion; the bridge's side is bridge.js
// companionNote, tests/test_bridge_companion_note.js). The bridge's "companionNote" { text, lines }:
//  - shown only to the host: a broadcast in the table's gold, the release's lines in their chat
//  - a host who isn't seated (Grey, a spectator) is told too; nobody else is, seated or not
//  - a note with no text shows nothing; other messages still reach the table
//   node tests/test_table_companion_note.js
const fs = require("fs");
const { simulate } = require("./lua/run-sim");
const { buildSave } = require("./golden/table-run");

const save = process.env.TABLE_SAVE ? JSON.parse(fs.readFileSync(process.env.TABLE_SAVE, "utf8")) : buildSave();
let failed = 0, passed = 0;
const ok = (name, cond, why) => { if (cond) passed++; else { failed++; console.log(`FAIL ${name}${why !== undefined ? `: ${String(why).slice(0, 500)}` : ""}`); } };
const fxOf = (r, mark) => (r.steps.find((s) => s.step === mark) || {}).fx || [];
const said = (r, mark) => fxOf(r, mark).filter((l) => /Player\.broadcast|Player\.print|broadcastTo|printTo/.test(l));

const TEXT = "MTG Companion: update v2026.12.09-1800 is ready. Open the companion (tray icon) and press Update now; it never installs during a game.";
const note = (mark, extra = {}) => ({ msg: { t: "companionNote", json: JSON.stringify({ t: "companionNote", text: TEXT, lines: ["Faster start", "Fixes"], ...extra }) }, mark });

{
  // Blue (the host) and White seated, Grey watching
  const r = simulate({ save, seated: ["Blue", "White"], host: "Blue", steps: [
    { lua: '__sim.present = { Grey = true } return "ok"', mark: "spectator" },
    note("note"),
    note("no text", { text: "" }),
    { msg: { t: "chat", json: JSON.stringify({ t: "chat", text: "[MTG] still here", color: null }) }, mark: "chat after" },
  ] });
  const s = said(r, "note");
  ok("no script errors", !r.errors.length, r.errors.slice(0, 3).join(" | "));
  ok("the host is told: the note broadcast to Blue", s.some((l) => l.includes("Player.broadcast") && l.includes("Blue") && l.includes("v2026.12.09-1800 is ready")), JSON.stringify(s));
  ok("the host's chat gets the release's lines", s.filter((l) => l.includes("Player.print") && l.includes("Blue")).length === 2 && s.some((l) => l.includes("Faster start")), JSON.stringify(s));
  ok("nobody else is told (White seated, Grey watching), and not to everyone", !s.some((l) => /White|Grey/.test(l) || /broadcastToAll|printToAll/.test(l)), JSON.stringify(s));
  ok("a note with no text: nothing shown", said(r, "no text").length === 0, JSON.stringify(said(r, "no text")));
  ok("other messages still reach the table", said(r, "chat after").some((l) => l.includes("still here")), JSON.stringify(fxOf(r, "chat after")));
}
{
  // the host isn't seated (Grey): told all the same; the seated player isn't
  const r = simulate({ save, seated: ["Blue"], host: "Grey", steps: [
    { lua: '__sim.present = { Grey = true } return "ok"', mark: "spectator" },
    note("note"),
  ] });
  const s = said(r, "note");
  ok("grey host: no script errors", !r.errors.length, r.errors.slice(0, 3).join(" | "));
  ok("grey host: told", s.some((l) => l.includes("Player.broadcast") && l.includes("Grey") && l.includes("is ready")), JSON.stringify(s));
  ok("grey host: the seated player is not", !s.some((l) => l.includes("Blue")), JSON.stringify(s));
}

console.log(failed ? `\n${failed} failed, ${passed} passed` : `all ${passed} passed`);
process.exit(failed ? 1 : 0);
