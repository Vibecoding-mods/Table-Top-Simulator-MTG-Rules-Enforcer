// "Select all (N)" on the table (the user 2026-11-30: "if a card says any number of target x make sure there's a
// select all button for it"). The bridge offers a pick-many question that may take every choice an All (N) option
// (__pickall, addQuickPicks; from 2 options when the card says "any number of", test_bridge_stress_catalog2.js).
// tools/engine-renderer.lua: the corner's third button reads "Select all (N)" beside Done / Cancel, and its press
// answers __pickall (the bridge turns it into every pick). A question without it has no third button.
//   node tests/test_table_select_all.js
// (RENDERER_LUA=<a copy> builds the table from a copy, as test_table_attack_split.js.)
const fs = require("fs");
const path = require("path");
const { simulate } = require("./lua/run-sim");
const { buildSave } = require("./golden/table-run");

function saveWith() {
  const save = buildSave();
  if (!process.env.RENDERER_LUA) return save;
  const real = fs.readFileSync(path.join(__dirname, "..", "tools", "engine-renderer.lua"), "utf8");
  if (!save.LuaScript.includes(real)) throw new Error("the built table doesn't hold tools/engine-renderer.lua as is");
  save.LuaScript = save.LuaScript.split(real).join(fs.readFileSync(process.env.RENDERER_LUA, "utf8"));
  return save;
}
const save = saveWith();
let failed = 0, passed = 0;
const ok = (name, cond, why) => { if (cond) passed++; else { failed++; console.log(`FAIL ${name}${why !== undefined ? `: ${String(why).slice(0, 500)}` : ""}`); } };
const q = (lua, mark) => ({ lua, mark });
const stepOf = (r, mark) => r.steps.find((s) => s.step === mark) || {};
const sentOf = (r, mark) => (stepOf(r, mark).fx || []).filter((l) => l.includes("WebRequest")).join(" ").split("\\").join("");

const STARTED = JSON.stringify({ t: "started", colors: { "player-0": "Blue", "player-1": "White" }, names: { "player-0": "Blue", "player-1": "White" }, ai: [] });
const PRELUDE = 'engineAutoPace.Blue = false engineChat("mtg start ai 1", Player.Blue) return "ok"';
const ask = (p) => ({ msg: { t: "prompt", json: JSON.stringify({ t: "prompt", color: "Blue", ...p }) }, frames: 5 });
const run = (steps) => simulate({ save, steps: [q(PRELUDE, "prelude"), { msg: { t: "started", json: STARTED } }, ...steps] });
const targets = [{ id: "card|engine-card-800", label: "Grizzly Bears" }, { id: "card|engine-card-801", label: "Hill Giant" }];
const TARGETS = (id, all = true) => ask({ promptId: id, kind: "target", title: "Aetherize: choose which creatures?", mode: "multi", min: 0, max: 2, cancel: true,
  options: [...(all ? [{ id: "__pickall", label: "All (2)" }, { id: "__picknone", label: "None" }] : []), ...targets], ...(all ? { quick: true } : {}) });
const corner = (mark) => q('local g = function(id, a) return tostring(UI.getAttribute(id, a)) end return g("eng_big_Blue", "text") .. "|" .. g("eng_big2_Blue", "text") .. "|" .. g("eng_big3_Blue", "active") .. "|" .. g("eng_big3_Blue", "text")', mark);

{
  const r = run([
    TARGETS(910), { frames: 60 }, corner("offered"),
    q('onMtgBig3(Player.Blue, nil, "eng_big3_Blue") return "clicked"', "press"),
    TARGETS(911, false), { frames: 60 }, corner("not offered"),
  ]);
  const v = (m) => String(stepOf(r, m).value).split("|");
  ok("select all: no script errors", !r.errors.length, r.errors.slice(0, 3).join(" | "));
  ok("offered: Done, Cancel, and the third button Select all (2)", v("offered")[0].startsWith("Done") && v("offered")[1] === "Cancel" && v("offered")[2] === "true"
    && v("offered")[3] === "Select all (2)", String(stepOf(r, "offered").value));
  ok("offered: its press answers __pickall", sentOf(r, "press").includes('"choice":["__pickall"]') && sentOf(r, "press").includes('"promptId":910'), sentOf(r, "press").slice(0, 300));
  ok("not offered: no third button", v("not offered")[2] !== "true", String(stepOf(r, "not offered").value));
}

console.log(`${failed ? "FAILED: " : "PASSED: "}${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
