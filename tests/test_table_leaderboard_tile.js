// The leaderboard tile on the table (docs/leaderboard-tile-and-stats-spec.md; the "LEADERBOARD TILE" block of
// tools/engine-renderer.lua), run on the fake TTS: made on the bridge's first word (one behind Blue and Yellow, one behind White and Red; the old Table Instructions tile removed),
// its text, the two flip buttons, a table with no pod or no games, bad messages, a reload.
// The bridge's words are made up in the shape bridge.js boardTile() sends (tests/test_bridge_leaderboard.js covers that side).
//   node tests/test_table_leaderboard_tile.js
const { simulate } = require("./lua/run-sim");
const { buildSave } = require("./golden/table-run");

const save = process.env.TABLE_SAVE ? JSON.parse(require("fs").readFileSync(process.env.TABLE_SAVE, "utf8")) : buildSave();
let failed = 0, passed = 0;
const ok = (name, cond, why) => { if (cond) passed++; else { failed++; console.log(`FAIL ${name}${why !== undefined ? `: ${typeof why === "string" ? why : JSON.stringify(why)}` : ""}`); } };

const same = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
const lua = (code, mark, frames) => ({ lua: code, mark, ...(frames != null ? { frames } : {}) });
const msg = (body, frames) => ({ msg: { t: "lb_tile", json: JSON.stringify({ t: "lb_tile", ...body }) }, ...(frames != null ? { frames } : {}) });
const val = (r, mark) => { const s = r.steps.find((x) => x.step === mark); return s && s.value ? JSON.parse(s.value) : null; };
const TILE = (mark, frames) => lua(`local out = {}
  for _, o in ipairs(getObjects()) do
    if tostring(o.getGMNotes()) == "mtglb" or tostring(o.getGMNotes()) == "mtglb2" then
      local d = o.getData() local p = o.getPosition() local r = o.getRotation()
      out[#out + 1] = { guid = o.getGUID(), notes = tostring(o.getGMNotes()), x = p.x, y = p.y, z = p.z, rx = r.x, ry = r.y, sx = d.Transform and d.Transform.scaleX, name = o.getName(), locked = o.getLock(), xml = o.UI.getXml() }
    end
  end
  local g = getObjectFromGUID("e40450")
  return JSON.encode({ list = out, view = engineBoard.view, card = engineBoard.card, guide = g ~= nil and not g.isDestroyed(), named = (function() for _, o in ipairs(getObjects()) do if o.getName() == "Table Instructions" then return true end end return false end)() })`, mark, frames ?? 4);
const CLICK = (id, mark) => lua(`engineBoardUiClick(Player.Blue, "-1", ${JSON.stringify(id)}) return "ok"`, mark, 2);
const texts = (xml) => [...String(xml).matchAll(/<Text [^>]*>([^<]*)<\/Text>/g)].map((m) => m[1]);

const POD = { title: "This table's pod", rows: [{ h: "1v1", l: ["1. Anne  2-1  (66.7%)", "2. Ben  1-2  (33.3%)"] }, { h: "bracket 3", l: ["1. Anne  1-0  (100%)"] }],
  stat: { title: "Anne, the latest winner", lines: ["Anne: 2-1 in 3 games.", "Cast: 7 creatures, 2 instants.", "damage: 31", "Most played: red, Goblin, creature, Krenko"] } };
const ALL = { title: "Everyone", rows: [{ h: "free for all", l: ["1. Cara  3-0  (100%)"] }], stat: null };

{
  const r = simulate({ save, seated: ["White", "Blue"], host: "Blue", steps: [
    lua("spawnObjectData({ data = { Name = 'Custom_Tile', Nickname = 'Table Instructions', Transform = { posX = 5, posY = 22, posZ = 111.5, rotX = 82.9, rotY = 180, rotZ = 0, scaleX = 25, scaleY = 1, scaleZ = 25 } }, position = { 5, 22, 111.5 } }) return 'ok'", "extra guide", 3),
    TILE("before"),
    msg({ pod: POD, all: ALL }, 8), TILE("made"),
    msg({ pod: POD, all: ALL }, 8), TILE("said again"),
    CLICK("lbcard", "click stats"), TILE("stats card"),
    CLICK("lbview", "click everyone"), TILE("everyone, stats"),
    CLICK("lbcard", "click boards back"), TILE("everyone, boards"),
    CLICK("lbview", "click pod again"), TILE("pod, boards"),
    CLICK("nonsense", "click other id"), TILE("after other id"),
    msg({ pod: null, all: ALL }, 8), TILE("no pod"),
    CLICK("lbview", "click with no pod"), TILE("view with no pod"),
    msg({ pod: POD, all: ALL }, 4), CLICK("lbview", "click to the pod"),
    msg({ pod: { title: "<b>x</b> & \"y\"", rows: [{ h: "1v1", l: new Array(40).fill("a".repeat(200)) }, ...new Array(12).fill({ h: "z", l: ["q"] })], stat: { title: "t", lines: new Array(20).fill("l") } }, all: ALL }, 8), TILE("hostile"), lua("return JSON.encode({ rows = #engineBoard.data.pod.rows, stat = #engineBoard.data.pod.stat.lines, first = #engineBoard.data.pod.rows[1].l })", "kept", 1),
    msg({ pod: { title: "empty", rows: [], stat: null }, all: { title: "none", rows: [], stat: null } }, 8), TILE("empty"),
    { msg: { t: "lb_tile", json: "{not json" }, frames: 4 }, TILE("bad json"),
    msg({ pod: 5, all: "x" }, 4), TILE("wrong types"),
  ] });
  ok("no errors", !r.errors.length, r.errors.join(" | "));
  const waitErrs = r.steps.flatMap((s) => (s.fx || []).filter((l) => /ERROR/.test(l)));
  ok("no error in a timer", waitErrs.length === 0, waitErrs.slice(0, 3).join(" | "));
  ok("before the bridge's word: no tile", val(r, "before")?.list.length === 0, val(r, "before"));
  const both = val(r, "made")?.list || [];
  ok("the first word makes two tiles, one behind each pair of seats", both.length === 2 && both.filter((x) => x.notes === "mtglb").length === 1 && both.filter((x) => x.notes === "mtglb2").length === 1, both);
  const t = both.filter((x) => x.notes === "mtglb");
  const b = both.find((x) => x.notes === "mtglb2") || {};
  ok("the second tile is behind White and Red: the far edge, middle, same height, tilt and size, turned the other way", b.name === "Leaderboard" && b.locked === true && Math.abs(b.x) < 0.01 && Math.abs(b.y - 22) < 0.01 && Math.abs(b.z + 111.5) < 0.01 && Math.abs(b.rx - 82.9) < 0.1 && Math.abs(b.ry) < 0.1 && b.sx === 25, b);
  ok("the second tile shows the same words and buttons", JSON.stringify(texts(b.xml)) === JSON.stringify(texts((t[0] || {}).xml)) && (String(b.xml).match(/onClick="Global\/engineBoardUiClick"/g) || []).length === 2, b.xml);
  ok("the old Table Instructions tile is gone after the first word, and was there before it", val(r, "made")?.guide === false && val(r, "made")?.named === false && val(r, "before")?.guide === true && val(r, "before")?.named === true, [val(r, "before")?.guide, val(r, "before")?.named, val(r, "made")?.guide, val(r, "made")?.named]);
  const a = t[0] || {};
  ok("the first tile is named, locked, behind Blue and Yellow (middle, 22 high, tilted, 25 wide)", a.name === "Leaderboard" && a.locked === true && Math.abs(a.x) < 0.01 && Math.abs(a.y - 22) < 0.01 && Math.abs(a.z - 111.5) < 0.01 && Math.abs(a.rx - 82.9) < 0.1 && Math.abs(a.ry - 180) < 0.1 && a.sx === 25, a);
  const T = texts(a.xml);
  ok("the pod's boards are on it, headings and rows", T.includes("This table's pod") && T.includes("1v1") && T.includes("1. Anne  2-1  (66.7%)") && T.includes("bracket 3") && T.includes("2. Ben  1-2  (33.3%)"), T);
  ok("the flip buttons say what they do", /id="lbview"[^>]*>Showing: this pod</.test(a.xml) && /id="lbcard"[^>]*>Show stats</.test(a.xml), a.xml);
  ok("both buttons call the global click handler", (a.xml.match(/onClick="Global\/engineBoardUiClick"/g) || []).length === 2, a.xml);
  ok("said again: still the same two tiles", (val(r, "said again")?.list || []).length === 2 && val(r, "said again").list.some((x) => x.guid === a.guid) && val(r, "said again").list.some((x) => x.guid === b.guid), val(r, "said again"));
  const st2 = val(r, "stats card")?.list.find((x) => x.notes === "mtglb2");
  ok("a click flips the second tile too", /Show boards</.test(String(st2?.xml)) && texts(st2?.xml).includes("Anne, the latest winner"), st2);

  const s = val(r, "stats card"), sT = texts(s?.list[0]?.xml);
  ok("stats: the card is the latest winner's, the boards gone", s?.card === "stat" && sT.includes("Anne, the latest winner") && sT.includes("Cast: 7 creatures, 2 instants.") && !sT.includes("bracket 3") && /Show boards</.test(s.list[0].xml), sT);
  const e = val(r, "everyone, stats"), eT = texts(e?.list[0]?.xml);
  ok("everyone + stats: Everyone's title, and no card yet said in words", e?.view === "all" && eT.includes("Everyone") && eT.includes("No finished game with stats yet."), eT);
  const eb = val(r, "everyone, boards"), ebT = texts(eb?.list[0]?.xml);
  ok("everyone + boards: everyone's rows, the pod's gone", ebT.includes("1. Cara  3-0  (100%)") && !ebT.includes("1. Anne  2-1  (66.7%)") && /Showing: everyone</.test(eb.list[0].xml), ebT);
  const pb = val(r, "pod, boards");
  ok("pod again: back to the pod's boards", pb?.view === "pod" && texts(pb.list[0].xml).includes("1. Anne  2-1  (66.7%)"), pb);
  ok("an unknown button id changes nothing", JSON.stringify(val(r, "after other id")?.list[0]?.xml) === JSON.stringify(pb.list[0].xml) && val(r, "after other id").view === "pod", val(r, "after other id"));

  const np = val(r, "no pod"), npx = np?.list[0]?.xml || "";
  ok("no pod: shows everyone, and says there is no pod", np?.view === "all" && texts(npx).includes("Everyone") && /no pod yet/.test(npx), np);
  ok("no pod: the view button cannot go to a pod that isn't there", val(r, "view with no pod")?.view === "all", val(r, "view with no pod"));

  const h = val(r, "hostile"), hx = h?.list[0]?.xml || "";
  ok("hostile: a title's < > & \" are stripped, so no tag can open", texts(hx).includes("bx/b  y") && !/<b>/.test(hx), texts(hx).slice(0, 3));
  ok("hostile: at most 17 text lines, none longer than 56 characters", texts(hx).length <= 17 && texts(hx).every((x) => x.length <= 56) && texts(hx).length > 3, [texts(hx).length, Math.max(...texts(hx).map((x) => x.length))]);
  ok("hostile: at most 5 rows under a heading (40 sent)", texts(hx).filter((x) => /^a{20,}/.test(x)).length <= 5, texts(hx).filter((x) => /^a{20,}/.test(x)).length);

  same("hostile: what is kept: 8 headings, 5 rows, 6 stat lines (the rest dropped before it is drawn)", [val(r, "kept")?.rows, val(r, "kept")?.stat, val(r, "kept")?.first], [8, 6, 5]);
  const em = val(r, "empty"), emT = texts(em?.list[0]?.xml);
  ok("a pod with no games says so, and still shows the buttons", emT.includes("No games yet. Finish a game to start the board.") && /id="lbview"/.test(em.list[0].xml), emT);
  ok("a bad json message changes nothing and is not an error", JSON.stringify(texts(val(r, "bad json")?.list[0]?.xml)) === JSON.stringify(emT));
  ok("wrong types don't break it (nothing to show, the same two tiles)", (val(r, "wrong types")?.list || []).length === 2 && !r.errors.length, val(r, "wrong types"));
}

// a spectator's click changes nothing; a deleted tile is made again; a long board says there is more
{
  const SPEC = (id, mark) => lua(`engineBoardUiClick(Player.Grey, "-1", ${JSON.stringify(id)}) return "ok"`, mark, 2);
  const many = { title: "Everyone", rows: new Array(6).fill(0).map((_, i) => ({ h: "bracket " + i, l: ["1. a", "2. b", "3. c"] })), stat: null };
  const r = simulate({ save, seated: ["White", "Blue"], host: "Blue", steps: [
    msg({ pod: POD, all: many }, 8),
    SPEC("lbcard", "grey card"), SPEC("lbview", "grey view"), TILE("after grey"),
    lua("for _, o in ipairs(getObjects()) do if tostring(o.getGMNotes()) == 'mtglb' then o.destruct() end end return 'ok'", "delete", 2),
    msg({ pod: POD, all: many }, 8), TILE("remade"),
    CLICK("lbview", "click long"), TILE("long"),
  ] });
  const g = val(r, "after grey");
  ok("a spectator's clicks change nothing", g?.view === "pod" && g?.card === "board", g);
  ok("a deleted tile is made again at the next word (the other one kept, none doubled)", (val(r, "remade")?.list || []).length === 2 && (val(r, "remade").list.filter((x) => x.notes === "mtglb").length === 1) && (val(r, "remade").list.filter((x) => x.notes === "mtglb2").length === 1), val(r, "remade")?.list.map((x) => x.notes));
  const L = texts(val(r, "long")?.list[0]?.xml);
  ok("a board too long for the tile ends with a line that says there is more, at most 15 lines", L.length <= 15 && L[L.length - 1] === "(more boards: the companion app)", L);
  ok("long: no errors", !r.errors.length, r.errors.join(" | "));
}

// a tile in the save is adopted, not made twice
{
  const r = simulate({ save, seated: ["White", "Blue"], host: "Blue", steps: [
    msg({ pod: POD, all: ALL }, 8),
    lua("engineBoard.obj = nil engineBoard.made = false engineBoard.twin.obj = nil engineBoard.twin.made = false return 'ok'", "forget", 1),
    msg({ pod: POD, all: ALL }, 8), TILE("after reload"),
  ] });
  ok("reload: the two tiles in the save are found, none made beside them", (val(r, "after reload")?.list || []).length === 2, val(r, "after reload"));
  ok("reload: no errors", !r.errors.length, r.errors.join(" | "));
}

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
