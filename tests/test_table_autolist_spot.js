// The Auto-resolve list opens under its button (tools/engine-renderer.lua engineAutoListDraw, engineDockX; the dock
// row is Choices, Graveyards, Undo, Settings, Log, Auto-resolve, Fix, Taxes, and a hidden button drops out of it).
// Until 2026-12-09 the list sat at a fixed x 404, under the button only while Undo was hidden: for most of a game
// (Undo showing) it opened 60 px left of its button.
//  - the list's x equals the button's x as this test works it out from the dock's own XML (widths, spacing, start)
//    and the buttons now showing, with and without Undo
//  - an open list follows the button when Undo comes or goes; a list opened while Undo shows opens there
//  - buttons right of Auto-resolve (Taxes' longer words) do not move it
//   node tests/test_table_autolist_spot.js
const fs = require("fs");
const path = require("path");
const { simulate } = require("./lua/run-sim");
const { buildSave } = require("./golden/table-run");

const save = process.env.TABLE_SAVE ? JSON.parse(fs.readFileSync(process.env.TABLE_SAVE, "utf8")) : buildSave();
let failed = 0, passed = 0;
const ok = (name, cond, why) => { if (cond) passed++; else { failed++; console.log(`FAIL ${name}${why !== undefined ? `: ${String(why).slice(0, 500)}` : ""}`); } };
const q = (lua, mark) => ({ lua, mark });
const valueOf = (r, mark) => (r.steps.find((s) => s.step === mark) || {}).value;

const s1 = JSON.parse(fs.readFileSync(path.join(__dirname, "golden", "fixtures", "table-stream-1v1.json"), "utf8"));
const DOCK = ["eng_toggle_", "eng_browse_", "eng_undo_", "eng_set_", "eng_logbtn_", "eng_autores_", "eng_fixcall_", "eng_tax_"];
// what the table holds now: each dock button's active + preferredWidth, the list's offsetXY + active, and the row's own
// offsetXY + spacing (read back from the UI, not from the script's tables)
const look = (mark) => q(`local out = {}
  for _, p in ipairs({ ${DOCK.map((d) => `"${d}"`).join(", ")} }) do
    out[#out + 1] = p .. "=" .. tostring(UI.getAttribute(p .. "Blue", "active")) .. "/" .. tostring(UI.getAttribute(p .. "Blue", "preferredWidth"))
  end
  out[#out + 1] = "list=" .. tostring(UI.getAttribute("eng_autolist", "offsetXY")) .. "/" .. tostring(UI.getAttribute("eng_autolist", "active"))
  out[#out + 1] = "row=" .. tostring(UI.getAttribute("eng_dock_Blue", "offsetXY")) .. "/" .. tostring(UI.getAttribute("eng_dock_Blue", "spacing"))
  return table.concat(out, ";")`, mark);
const parse = (s) => Object.fromEntries(String(s).split(";").map((kv) => kv.split("=")));
// (the fake TTS keeps no layout and getAttribute knows only what was set: the XML's own widths, start and spacing come
// from the built XML, a class's attributes included, like test_table_claims.js's top-left row)
let xml = "";
const tagOf = (id) => (xml.match(new RegExp(`<\\w+ id="${id}"[^>]*>`)) || [""])[0];
const cls = (tag) => { const m = /class="(\w+)"/.exec(tag); return m ? (xml.match(new RegExp(`<\\w+ class="${m[1]}"[^>]*>`)) || [""])[0] : ""; };
const xmlAttr = (id, a) => { const m = new RegExp(` ${a}="([^"]*)"`).exec(tagOf(id) + " " + cls(tagOf(id))); return m ? m[1] : "nil"; };
// the Auto-resolve button's x worked out from what the UI holds: the row's start, then every showing button before it
const buttonX = (v) => {
  const [rowSet, gapSet] = v.row.split("/");
  const rowXY = rowSet !== "nil" ? rowSet : xmlAttr("eng_dock_Blue", "offsetXY");
  const gap = gapSet !== "nil" ? gapSet : xmlAttr("eng_dock_Blue", "spacing");
  let x = Number(rowXY.split(" ")[0]);
  for (const d of DOCK) {
    if (d === "eng_autores_") return x;
    const [active, w] = v[d].split("/");
    if (active === "true") x += Number(w !== "nil" ? w : xmlAttr(d + "Blue", "preferredWidth")) + Number(gap);
  }
  return NaN;
};
const listX = (v) => Number(v.list.split("/")[0].split(" ")[0]);
const listOpen = (v) => v.list.split("/")[1] === "true";

const POINTS = "{ points = { { id = 1, label = 'Turn 1' } } }";
const r = simulate({ save, steps: [
  q('engineChat("mtg start ai 1", Player.Blue) return "ok"', "prelude"), ...s1.slice(0, 40).map((m) => ({ msg: { t: m.t, json: m.json } })), { frames: 30 },
  q("return __sim.longXml()", "xml"),
  q("engineRewindUpdate(nil, false) return 'no undo'", "no undo"), { frames: 5 },
  q('onMtgAutoResolve(Player.Blue, nil, "eng_autores_Blue") return tostring(engineAutoListOpen.Blue)', "open 1"), { frames: 5 }, look("open, no undo"),
  q(`engineRewindUpdate(${POINTS}, false) return 'undo'`, "undo comes"), { frames: 5 }, look("open, undo came"),
  q('onMtgAutoResolve(Player.Blue, nil, "eng_autores_Blue") return tostring(engineAutoListOpen.Blue)', "close"), { frames: 5 }, look("closed"),
  q('onMtgAutoResolve(Player.Blue, nil, "eng_autores_Blue") return tostring(engineAutoListOpen.Blue)', "open 2"), { frames: 5 }, look("opened with undo"),
  q('onMtgTax(Player.Blue, nil, "eng_tax_Blue") return "tax"', "tax"), { frames: 5 }, look("taxes wider"),
  q("engineRewindUpdate({ points = {} }, false) return 'undo gone'", "undo goes"), { frames: 5 }, look("open, undo gone"),
  // (panels rebuilt, someone sits down: every button is hidden again until drawn, the list still open)
  q(`engineRewindUpdate(${POINTS}, false) ENGINE_TIE_UI = not ENGINE_TIE_UI engineRenderPanels() return "rebuilt"`, "rebuilt"), { frames: 30 }, look("open, rebuilt"),
] });

ok("no script errors", !r.errors.length, r.errors.slice(0, 3).join(" | "));
xml = String(valueOf(r, "xml"));
ok("the dock's XML read: start, spacing, every button's width", /^\d+ /.test(xmlAttr("eng_dock_Blue", "offsetXY")) && /^\d+$/.test(xmlAttr("eng_dock_Blue", "spacing"))
  && DOCK.every((d) => /^\d+$/.test(xmlAttr(d + "Blue", "preferredWidth"))), DOCK.map((d) => xmlAttr(d + "Blue", "preferredWidth")).join(","));
const at = (m) => parse(valueOf(r, m));
for (const m of ["open, no undo", "open, undo came", "opened with undo", "taxes wider", "open, undo gone"]) {
  const v = at(m);
  ok(`${m}: the list is open`, listOpen(v), valueOf(r, m));
  ok(`${m}: the list's x is its button's x`, listX(v) === buttonX(v) && Number.isFinite(listX(v)), `list ${listX(v)}, button ${buttonX(v)}: ${valueOf(r, m)}`);
}
ok("no undo: Undo hidden, list at 404", at("open, no undo")["eng_undo_"].split("/")[0] !== "true" && listX(at("open, no undo")) === 404, valueOf(r, "open, no undo"));
ok("undo shows: the open list moves 60 px right, to 464", at("open, undo came")["eng_undo_"].split("/")[0] === "true" && listX(at("open, undo came")) === 464, valueOf(r, "open, undo came"));
ok("closed: hidden", !listOpen(at("closed")), valueOf(r, "closed"));
ok("opened while Undo shows: at 464", listX(at("opened with undo")) === 464, valueOf(r, "opened with undo"));
ok("Taxes wider (right of it): the list stays", at("taxes wider")["eng_tax_"].split("/")[1] === "160" && listX(at("taxes wider")) === 464, valueOf(r, "taxes wider"));
ok("undo gone: the open list moves back to 404", listX(at("open, undo gone")) === 404, valueOf(r, "open, undo gone"));
{
  const v = at("open, rebuilt");
  ok("panels rebuilt with Undo showing: the list's x is its button's x, 464", listX(v) === buttonX(v) && listX(v) === 464, valueOf(r, "open, rebuilt"));
}

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
