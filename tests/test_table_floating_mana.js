// Floating mana you can see at a glance (PLAN.md 2026-11-13; tools/engine-renderer.lua enginePoolChips,
// enginePoolTotal, engineUpdateCorner): each player's pool is a row of chips on their life counter, between the heart
// and their mat, one a colour that has mana (W U B R G C order, "G2"), hidden while the pool is empty, redrawn only
// when it changes, gone when the game's counters go; everyone's pool shows, an AI's too. The pass button says how much
// you have floating ("Next (3 floating)"). Boards are made up here (two players: Blue seated, White an AI), as the
// bridge sends them (bridge.js: a row's `pool` is { W = n, ... } without the empty colours, or null for another
// player's empty pool); the geometry check puts six chips on all four trackers of the save.
// (The chips are what a table without the original's mana counters shows: the built table has them since 2026-11-24,
// tests/test_table_mana_counters.js, so every chip run here sets ENGINE_MANA_PIECES to nil first, as an older save has
// it. The "tokens" and "fit four seats" / "fit six seats" parts at the end run the built table as it is: the counters
// as mana tokens off each mat, 2026-12-11; the six-seat part needs the Workshop tables, else it says SKIP.)
//   node tests/test_table_floating_mana.js
const { simulate } = require("./lua/run-sim");
const { buildSave } = require("./golden/table-run");

const save = process.env.TABLE_SAVE ? JSON.parse(require("fs").readFileSync(process.env.TABLE_SAVE, "utf8")) : buildSave();
let failed = 0, passed = 0;
const ok = (name, cond, why) => { if (cond) passed++; else { failed++; console.log(`FAIL ${name}${why !== undefined ? `: ${String(why).slice(0, 500)}` : ""}`); } };
const q = (lua, mark, frames) => ({ lua, mark, ...(frames != null ? { frames } : {}) });
const valueOf = (r, mark) => (r.steps.find((s) => s.step === mark) || {}).value;
const fxOf = (r, mark) => (r.steps.find((s) => s.step === mark) || {}).fx || [];
const json = (r, mark) => { try { return JSON.parse(String(valueOf(r, mark))); } catch (e) { return null; } };

const TRACKER = { Blue: "395037", White: "23e485", Red: "448880", Yellow: "37e533" };
const cards = { bl1: { n: "Forest", f: "https://example.invalid/bl1.jpg", b: "", tl: "Land", ty: ["Land"] } };
// a board with Blue's and White's pools (undefined: {} for Blue, null for White, as the bridge sends an empty one);
// White's row first, so a count that read the first row instead of Blue's own would show
function board(bluePool, whitePool, extra = {}) {
  const pl = (color, slot, pool) => ({
    color, slot, name: color === "White" ? "AI 1" : color, ai: color === "White", life: 40, status: "playing", pool, poison: 0, energy: 0,
    cmdDamage: {}, tax: [0, 0], library: 50, handCount: 0, hand: color === "Blue" ? [] : null,
    battlefield: color === "Blue" ? [{ s: 1, id: "bl1", ctl: color, dmg: 0, ctr: {} }] : [], graveyard: [], exile: [], command: [],
  });
  return { msg: { t: "table", json: JSON.stringify({ t: "table", turn: 3, step: "main1", active: "Blue", activeTurnNo: 2, priority: "Blue", gameOver: false,
    winner: null, players: [pl("White", "player-1", whitePool ?? null), pl("Blue", "player-0", bluePool ?? {})], stack: [], cards, ...extra }) }, frames: 20 };
}
const STARTED = JSON.stringify({ t: "started", colors: { "player-0": "Blue", "player-1": "White" }, names: { "player-0": "Blue", "player-1": "AI 1" }, ai: ["White"] });
const PRELUDE = 'ENGINE_MANA_PIECES = nil engineAutoPace.Blue = false engineChat("mtg start ai 1", Player.Blue) return "ok"';
const ask = (p) => ({ msg: { t: "prompt", json: JSON.stringify({ t: "prompt", color: "Blue", ...p }) }, frames: 5 });
const PRIO = (id, label = "Next") => ask({ promptId: id, kind: "priority", title: "Your priority", mode: "single", options: [{ id: "__pass", label }, { id: "__endturn", label: "End turn" }] });
// the chips on a seat's tracker: { label, tip, x, z, w, h, color } each, in button order
const CHIPS = (color, mark) => q(`local out = {} for _, b in ipairs(getObjectFromGUID("${TRACKER[color]}").getButtons() or {}) do if enginePoolIsChip(b) then local p = b.position or {} out[#out + 1] = { label = b.label, tip = b.tooltip, x = p[1] or p.x, z = p[3] or p.z, w = b.width, h = b.height, c = b.color } end end return JSON.encode(out)`, mark);
const BIG = (mark) => q('engineUpdateCorner("Blue", enginePrompts.Blue) return tostring(UI.getAttribute("eng_big_Blue", "text") or UI.getValue("eng_big_Blue"))', mark);
const run = (steps) => simulate({ save, steps: [q(PRELUDE, "prelude"), { msg: { t: "started", json: STARTED } }, ...steps] });
const labels = (list) => (Array.isArray(list) ? list.map((c) => c.label).join(" ") : "none read");

// the pools along a game, with Blue's pass button
{
  const r = run([
    board({}, null), { ...PRIO(901), mark: "ask empty" }, CHIPS("Blue", "blue empty"), CHIPS("White", "white empty"), BIG("big empty"),
    board({ G: 2 }, null), CHIPS("Blue", "blue green"), BIG("big green"),
    { ...board({ G: 2 }, null), mark: "same board" },
    board({ W: 1, U: 2, C: 3 }, null), CHIPS("Blue", "blue three"), BIG("big three"),
    board({}, { R: 2, B: 1 }), CHIPS("Blue", "blue theirs"), CHIPS("White", "white theirs"), BIG("big theirs"),
    board({ G: 1 }, { R: 2, B: 1 }), PRIO(902, "Resolve"), BIG("big resolve"),
    ask({ promptId: 903, kind: "cards", title: "Choose up to two creatures", mode: "multi", min: 0, max: 2, options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] }), BIG("big multi"),
    ask({ promptId: 904, kind: "choice", title: "Pay {1}?", mode: "single", options: [{ id: "yes", label: "Pay" }, { id: "no", label: "Don't" }] }), BIG("big other"),
    board({}, null), PRIO(905), CHIPS("Blue", "blue emptied"), CHIPS("White", "white emptied"), BIG("big emptied"),
  ]);
  ok("pools: no script errors", !r.errors.length, r.errors.slice(0, 3).join(" | "));
  ok("empty pool: no chips on Blue's counter", Array.isArray(json(r, "blue empty")) && json(r, "blue empty").length === 0, valueOf(r, "blue empty"));
  ok("empty pool: none on the AI's (its empty pool comes as null)", Array.isArray(json(r, "white empty")) && json(r, "white empty").length === 0, valueOf(r, "white empty"));
  ok("empty pool: the pass button says only Next", valueOf(r, "big empty") === "Next", valueOf(r, "big empty"));
  const green = json(r, "blue green") || [];
  ok("one colour: one chip, G2, green, centred on the heart", labels(green) === "G2" && green[0].x === 0 && green[0].z === 1.5 && green[0].c[1] > green[0].c[0] && green[0].c[1] > green[0].c[2], valueOf(r, "blue green"));
  ok("one colour: its hover text names the player and the mana", green[0] && green[0].tip.startsWith("Floating mana in Blue's pool: 2 green.") && /Everyone sees every pool/.test(green[0].tip), green[0] && green[0].tip);
  ok("one colour: the pass button says Next (2 floating)", valueOf(r, "big green") === "Next (2 floating)", valueOf(r, "big green"));
  const same = fxOf(r, "same board").filter((l) => /(create|edit|remove)Button/.test(l) && /\b[WUBRGC]\d+\b/.test(l));
  ok("unchanged pool: the next board draws no chip again", same.length === 0, same.slice(0, 3).join(" | "));
  const three = json(r, "blue three") || [];
  ok("several colours: W1 U2 C3, in W U B R G C order, left to right as their owner reads them", labels(three) === "W1 U2 C3" && three[0].x < three[1].x && three[1].x < three[2].x, valueOf(r, "blue three"));
  ok("several colours: the row is centred on the heart, the chips apart", three.length === 3 && Math.abs(three[0].x + three[2].x) < 1e-9 && three[1].x - three[0].x > three[0].w / 480, valueOf(r, "blue three"));
  ok("several colours: colourless is grey, white is light", three.length === 3 && Math.abs(three[2].c[0] - three[2].c[2]) < 0.1 && three[0].c[0] > 0.9, JSON.stringify(three.map((c) => c.c)));
  ok("several colours: the hover text lists each", three[0] && three[0].tip.startsWith("Floating mana in Blue's pool: 1 white, 2 blue, 3 colourless."), three[0] && three[0].tip);
  ok("several colours: the pass button counts them all, Next (6 floating)", valueOf(r, "big three") === "Next (6 floating)", valueOf(r, "big three"));
  ok("another player's pool: the AI's B1 R2 on its own counter", labels(json(r, "white theirs")) === "B1 R2", valueOf(r, "white theirs"));
  ok("another player's pool: its hover text names the AI", (json(r, "white theirs") || [])[0]?.tip.startsWith("Floating mana in AI 1's pool: 1 black, 2 red."), valueOf(r, "white theirs"));
  ok("another player's pool: Blue's own chips went when Blue's pool emptied", Array.isArray(json(r, "blue theirs")) && json(r, "blue theirs").length === 0, valueOf(r, "blue theirs"));
  ok("another player's pool: Blue's pass button counts only Blue's own", valueOf(r, "big theirs") === "Next", valueOf(r, "big theirs"));
  ok("pass button: Resolve says it too, Resolve (1 floating)", valueOf(r, "big resolve") === "Resolve (1 floating)", valueOf(r, "big resolve"));
  ok("other buttons: a pick's Done has no count", !/floating/.test(String(valueOf(r, "big multi"))), valueOf(r, "big multi"));
  ok("other buttons: a question's first answer has no count", valueOf(r, "big other") === "Pay", valueOf(r, "big other"));
  ok("pool emptied: Blue's chips are gone", Array.isArray(json(r, "blue emptied")) && json(r, "blue emptied").length === 0, valueOf(r, "blue emptied"));
  ok("pool emptied: the AI's are gone", Array.isArray(json(r, "white emptied")) && json(r, "white emptied").length === 0, valueOf(r, "white emptied"));
  ok("pool emptied: the pass button says Next again", valueOf(r, "big emptied") === "Next", valueOf(r, "big emptied"));
}

// a turn Blue controls for AI 1 (Mindslaver): the priority the bridge asks Blue for is AI 1's, its prompt's forColor
// White (bridge.js actingFor), and the pass button counts AI 1's pool, the mana that pass loses, not Blue's own
{
  const FOR = (id, label = "Next") => ask({ promptId: id, kind: "priority", title: "AI 1's priority (you control)", mode: "single", forColor: "White", options: [{ id: "__pass", label }, { id: "__endturn", label: "End turn" }] });
  const r = run([
    board({ G: 1 }, { R: 2, B: 1 }), FOR(911), BIG("for theirs"),
    FOR(912, "Resolve"), BIG("for resolve"),
    board({ G: 1 }, null), FOR(913), BIG("for empty"),
    board({ G: 1 }, { R: 2, B: 1 }), PRIO(914), BIG("own again"),
  ]);
  ok("controlled turn: no script errors", !r.errors.length, r.errors.slice(0, 3).join(" | "));
  ok("controlled turn: the pass button counts the controlled player's pool, Next (3 floating)", valueOf(r, "for theirs") === "Next (3 floating)", valueOf(r, "for theirs"));
  ok("controlled turn: Resolve too, Resolve (3 floating)", valueOf(r, "for resolve") === "Resolve (3 floating)", valueOf(r, "for resolve"));
  ok("controlled turn: their empty pool says only Next, whatever is in Blue's", valueOf(r, "for empty") === "Next", valueOf(r, "for empty"));
  ok("controlled turn: Blue's own priority after it counts Blue's own again, Next (1 floating)", valueOf(r, "own again") === "Next (1 floating)", valueOf(r, "own again"));
}

// a counter that lost its buttons (its own onload clears them) gets the chips back on the next board; the end of the
// game takes them away and leaves a button of the counter's own
{
  const r = run([
    board({ R: 1 }, null), q(`getObjectFromGUID("${TRACKER.Blue}").clearButtons() return "cleared"`, "cleared"),
    board({ R: 1 }, null), CHIPS("Blue", "back"),
    q(`getObjectFromGUID("${TRACKER.Blue}").createButton({ click_function = "engineNoop", function_owner = Global, label = "OWN" }) return "own"`, "own"),
    board({ R: 1, G: 4 }, null), CHIPS("Blue", "two"),
    q(`engineCountersReset() local n = {} for _, b in ipairs(getObjectFromGUID("${TRACKER.Blue}").getButtons() or {}) do n[#n + 1] = b.label end return table.concat(n, ",")`, "reset"),
    board({ R: 1 }, null), CHIPS("Blue", "after reset"),
  ]);
  ok("redraw: no script errors", !r.errors.length, r.errors.slice(0, 3).join(" | "));
  ok("redraw: a counter that lost its buttons shows the chip again with the same pool", labels(json(r, "back")) === "R1", valueOf(r, "back"));
  ok("redraw: a second colour is added beside it", labels(json(r, "two")) === "R1 G4", valueOf(r, "two"));
  ok("game end: engineCountersReset takes the chips away and keeps the counter's own button", valueOf(r, "reset") === "OWN", valueOf(r, "reset"));
  ok("game end: the next game's first board draws them again", labels(json(r, "after reset")) === "R1", valueOf(r, "after reset"));
}

// Fit: six colours on all four trackers of the save, with the longest marks and an extra turn beside them. Each chip
// lies in the strip between its counter and its own mat (not on any mat), meets none of the counter's own buttons (read
// from its script, as test_table_claims "badge fit"; the life-change line at its shown size, engineLifeChange 760 x 440),
// no marks box, no extra-turn badge, no commander-damage icon, and no other chip, its own seat's or another's.
{
  const SEATS = Object.fromEntries(Object.entries(TRACKER).map(([c, g]) => [g, c]));
  const buttonBox = (t, b) => {
    const a = (t.ry * Math.PI) / 180, hw = (b.w * (b.scx ?? 1)) / 2 / 480, hh = (b.h * (b.scz ?? 1)) / 2 / 480;
    const xs = [], zs = [];
    for (const [lx, lz] of [[b.bx - hw, b.bz - hh], [b.bx + hw, b.bz - hh], [b.bx - hw, b.bz + hh], [b.bx + hw, b.bz + hh]]) {
      xs.push(t.x + t.sx * lx * -Math.cos(a) + t.sz * lz * Math.sin(a));
      zs.push(t.z + t.sx * lx * Math.sin(a) + t.sz * lz * Math.cos(a));
    }
    return [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
  };
  const meets = (a, b) => a[0] < b[1] && b[0] < a[1] && a[2] < b[3] && b[2] < a[3];
  const icons = save.ObjectStates.filter((o) => o.Nickname === "Commander Damage").map((o) => ({ g: o.GUID, box: [o.Transform.posX - 0.6, o.Transform.posX + 0.6, o.Transform.posZ - 0.6, o.Transform.posZ + 0.6] }));
  const mats = save.ObjectStates.filter((o) => o.Name === "ScriptingTrigger" && o.Transform.scaleX > 30)
    .map((o) => { const t = o.Transform; return [t.posX - t.scaleX / 2, t.posX + t.scaleX / 2, t.posZ - t.scaleZ / 2, t.posZ + t.scaleZ / 2]; });
  ok("fit: precondition, the save's twelve commander-damage icons and four mat zones", icons.length === 12 && mats.length === 4, `${icons.length} icons, ${mats.length} mats`);
  const own = {};
  for (const g of Object.keys(SEATS)) {
    const src = String((save.ObjectStates.find((o) => o.GUID === g) || {}).LuaScript || "");
    const num = (re) => { const m = re.exec(src); return m ? m.slice(1).map(Number) : null; };
    const X = num(/^x=([-\d.]+)\s*$/m), Z = num(/^z=([-\d.]+)\s*$/m), SC = num(/^scale\s*=\s*\{([\d.]+),1,([\d.]+)\}/m), SC2 = num(/^scale2\s*=\s*\{([\d.]+),1,([\d.]+)\}/m);
    const MAIN = num(/-- the main button[\s\S]*?height=(\d+),\s*width=(\d+),[\s\S]*?position=\{0,y,z\}/);
    const CHANGE = num(/-- moved the change value[\s\S]*?position=\{0-([\d.]+),y,z\+([\d.]+)\}/);
    const SHOWN = num(/function engineLifeChange[\s\S]*?index = 1, width = (\d+), height = (\d+),/);
    const SIDE = num(/-- the side buttons[\s\S]*?height=(\d+),\s*width=(\d+),/);
    const SIDES = [...src.matchAll(/\{n=-?\d+,l='[^']*',p=\{(-?)x\*?([\d.]*),y,z([+-][\d.]+)\}\}/g)].map((m) => [(m[1] ? -1 : 1) * (m[2] === "" ? 1 : Number(m[2])), Number(m[3])]);
    const RST = num(/-- reset life to 40 button[\s\S]*?position=\{x\*([\d.]+),y,z-([\d.]+)\},\s*height=(\d+),\s*width=(\d+),/);
    const all = [X, Z, SC, SC2, MAIN, CHANGE, SHOWN, SIDE, RST];
    ok(`fit, ${SEATS[g]}: precondition, the counter's own buttons read from its script (four side buttons)`, all.every(Boolean) && SIDES.length === 4, JSON.stringify([...all, SIDES]));
    if (!all.every(Boolean)) continue;
    own[g] = {
      "the life number": { bx: 0, bz: Z[0], w: MAIN[1], h: MAIN[0], scx: SC[0], scz: SC[1] },
      "the life-change line": { bx: -CHANGE[0], bz: Z[0] + CHANGE[1], w: SHOWN[0], h: SHOWN[1], scx: SC[0], scz: SC[1] },
      "the [R]": { bx: X[0] * RST[0], bz: Z[0] - RST[1], w: RST[3], h: RST[2], scx: SC2[0], scz: SC2[1] },
    };
    SIDES.forEach(([mx, dz], i) => { own[g][`side button ${i + 1}`] = { bx: X[0] * mx, bz: Z[0] + dz, w: SIDE[1], h: SIDE[0], scx: SC2[0], scz: SC2[1] }; });
  }
  const MARKS = ["TURN RUN BY YELLOW", "RING TEMPTED 4", "SPEED 4 (MAX)", "MONARCH", "YOU CAN'T LOSE THE GAME"];
  const SIX = { W: 12, U: 3, B: 10, R: 99, G: 7, C: 20 };
  const four = `{ ${Object.values(TRACKER).map((g) => `"${g}"`).join(", ")} }`;
  const set = `for _, g in ipairs(${four}) do local o = getObjectFromGUID(g) enginePlayerCounters(o, JSON.decode([==[${JSON.stringify({ allMarks: MARKS })}]==])) engineExtraTurnBadge(o, { extraTurns = 10, name = "P" }) enginePoolChips(o, JSON.decode([==[${JSON.stringify({ name: "P", pool: SIX })}]==])) end return "set"`;
  const read = `local out = {} for _, g in ipairs(${four}) do local o = getObjectFromGUID(g) local p, r, s = o.getPosition(), o.getRotation(), o.getScale() local row = { g = g, x = p.x, z = p.z, ry = r.y, sx = s.x, sz = s.z, chips = {}, others = {} } for _, b in ipairs(o.getButtons() or {}) do local q = b.position or {} local e = { label = b.label, w = b.width, h = b.height, f = b.font_size, bx = q[1] or q.x, bz = q[3] or q.z } if enginePoolIsChip(b) then row.chips[#row.chips + 1] = e else row.others[#row.others + 1] = e end end out[#out + 1] = row end return JSON.encode(out)`;
  const r = simulate({ save, steps: [q("ENGINE_MANA_PIECES = nil return 0", "chips table"), q(set, "set"), q(read, "read")] });
  ok("fit: precondition, no script error", !r.errors.length, r.errors.slice(0, 2).join(" | "));
  const rows = json(r, "read") || [];
  ok("fit: precondition, four trackers, each with six chips, five marks and a badge", rows.length === 4 && rows.every((t) => t.chips.length === 6 && t.others.length === 6), String(valueOf(r, "read")).slice(0, 300));
  const every = [];
  for (const t of rows) {
    const seat = SEATS[t.g], world = t.chips.map((c) => ({ who: `${seat} ${c.label}`, box: buttonBox(t, c) }));
    every.push(...world);
    ok(`fit, ${seat}: six chips in W U B R G C order with their amounts`, labels(t.chips) === "W12 U3 B10 R99 G7 C20", labels(t.chips));
    // (TTS's button text is about 0.583 of its font size a letter, as engineMarksWidth reckons it)
    const tight = t.chips.filter((c) => c.label.length * 0.583 * c.f > c.w);
    ok(`fit, ${seat}: each chip's label fits its width`, tight.length === 0, JSON.stringify(tight));
    const onMat = world.filter((w) => mats.some((m) => meets(w.box, m)));
    ok(`fit, ${seat}: no chip lies on a mat`, onMat.length === 0, onMat.map((w) => `${w.who} ${w.box.map((n) => n.toFixed(2))}`).join(" | "));
    const sideOf = world.filter((w) => Math.sign(w.box[2] + w.box[3]) !== Math.sign(t.z) || Math.abs(w.box[2] + w.box[3]) / 2 < Math.abs(t.z));
    ok(`fit, ${seat}: every chip lies between the counter and its own mat`, sideOf.length === 0, sideOf.map((w) => w.who).join(" "));
    for (const [what, o] of Object.entries(own[t.g] || {})) {
      const hit = world.filter((w) => meets(w.box, buttonBox(t, o)));
      ok(`fit, ${seat}: clear of ${what}`, hit.length === 0, hit.map((w) => w.who).join(" "));
    }
    const under = world.filter((w) => t.others.some((m) => meets(w.box, buttonBox(t, m))));
    ok(`fit, ${seat}: clear of every marks box and the extra-turn badge`, under.length === 0, under.map((w) => w.who).join(" "));
    const icon = world.filter((w) => icons.some((c) => meets(w.box, c.box)));
    ok(`fit, ${seat}: clear of every commander-damage icon`, icon.length === 0, icon.map((w) => w.who).join(" "));
  }
  const clash = [];
  for (let i = 0; i < every.length; i++) for (let j = i + 1; j < every.length; j++) if (meets(every[i].box, every[j].box)) clash.push(`${every[i].who} / ${every[j].who}`);
  ok("fit: no two chips meet on the table, one seat's or two seats'", every.length === 24 && clash.length === 0, clash.slice(0, 4).join(" | "));
}

// ───────── mana tokens (2026-12-11, the user: "we need to show tap floating as object as mana tokens") ─────────
// On the built table (ENGINE_MANA_PIECES: the original's W U B R G C mana counters, one per seat, parked under it) a
// pool shows as those counters, now laid as 1.5-wide tokens in a row on the seat's own mat along its near edge, below
// its land row (engineManaSpot; the box the user drew 2026-12-12), not chip-sized on the life counter. Here: a token comes out with the mana, is changed in place
// (never moved again, nothing at all on an unchanged board), goes when the pool empties and when the game's counters go,
// a big pool stays readable, and every seat's row on the four- and the six-seat table lies clear of the mats, the life
// counters, the commander-damage icons, the middle (planes, the die) and the other rows.
// (the counters are moved, never spawned: live-spawning many objects crashed TTS, pinned by test_table_mana_counters)
const TOKENS = (color, mark) => q(`local out = {} for _, k in ipairs({ "W", "U", "B", "R", "G", "C" }) do local e = engineManaObj(k, "${color}") local o = e and getObjectFromGUID(e.g)
  if o ~= nil then local p, s, t = o.getPosition(), o.getScale(), o.getColorTint() local b = {} for _, x in ipairs(o.getButtons() or {}) do
  b[#b + 1] = { label = x.label, tip = x.tooltip, w = x.width, h = x.height, f = x.font_size, s = x.scale and (x.scale[1] or x.scale.x) or 1 } end
  out[#out + 1] = { k = k, g = e.g, x = p.x, y = p.y, z = p.z, s = s.x, a = t.a or 1, hidden = #(o.__d.invisibleTo or {}), inter = o.interactable, lock = o.getLock(), ry = o.getRotation().y, b = b } end end return JSON.encode(out)`, mark);
const tokOf = (list, k) => (list || []).find((c) => c.k === k) || {};
const shown = (c) => c.a === 1 && c.hidden === 0;
const gone = (c) => c.a === 0 && c.hidden > 0 && (c.b || []).length === 0;
const numbers = (c) => (c.b || []).filter((b) => b.label !== "").map((b) => b.label).join(",");
const hover = (c) => ((c.b || []).find((b) => b.tip) || {}).tip || "";
{
  const PRE = 'engineAutoPace.Blue = false engineChat("mtg start ai 1", Player.Blue) return "ok"';
  const r = simulate({ save, steps: [q(PRE, "prelude"), { msg: { t: "started", json: STARTED } },
    board({}, null), TOKENS("Blue", "tok empty"),
    board({ G: 2 }, { R: 1 }), TOKENS("Blue", "tok green"), TOKENS("White", "tok white"), CHIPS("Blue", "tok chips"),
    { ...board({ G: 2 }, { R: 1 }), mark: "tok same" },
    { ...board({ G: 5, U: 1 }, { R: 1 }), mark: "tok more" }, TOKENS("Blue", "tok more read"),
    board({ G: 150 }, { R: 1 }), TOKENS("Blue", "tok 150"),
    board({ G: 123456789 }, { R: 1 }), TOKENS("Blue", "tok huge"),
    { ...board({}, null), mark: "tok emptied" }, TOKENS("Blue", "tok emptied read"), TOKENS("White", "tok white emptied"),
    board({ W: 3 }, null), TOKENS("Blue", "tok again"),
    q("engineCountersReset() return 'reset'", "tok reset"), TOKENS("Blue", "tok after reset"),
  ] });
  ok("tokens: no script errors", !r.errors.length, r.errors.slice(0, 3).join(" | "));
  const empty = json(r, "tok empty") || [];
  ok("tokens: an empty pool shows no token (all six out of sight)", empty.length === 6 && empty.every(gone), JSON.stringify(empty.map((c) => [c.k, c.a, c.hidden])));
  const green = json(r, "tok green") || [], g = tokOf(green, "G");
  ok("tokens: G 2 brings out the green token, seen by everyone, with 2 on it", shown(g) && numbers(g) === "2,2", JSON.stringify(g));
  ok("tokens: only the green one; the other five stay out of sight", green.filter((c) => c.k !== "G").every(gone), JSON.stringify(green.map((c) => [c.k, c.a])));
  ok("tokens: nobody can pick it up or click it (locked, not interactable)", g.lock === true && g.inter === false, JSON.stringify([g.lock, g.inter]));
  ok("tokens: its hover names the player and the amounts", hover(g).startsWith("Floating mana in Blue's pool: 2 green.") && /Everyone sees every pool/.test(hover(g)), hover(g));
  ok("tokens: a 1.5-wide token lying on the table (the sim's model is 2 x 2 at scale 1)", Math.abs(2 * g.s - 1.5) < 1e-9 && g.y > 1.1 && g.y < 1.5, JSON.stringify([g.s, g.y]));
  const w = tokOf(json(r, "tok white"), "R");
  ok("tokens: the AI's pool too, on its own side, its hover naming it", shown(w) && numbers(w) === "1,1" && hover(w).startsWith("Floating mana in AI 1's pool: 1 red.") && w.z < 0 && g.z > 0, JSON.stringify([w.z, hover(w)]));
  ok("tokens: no chips on the life counter beside them", Array.isArray(json(r, "tok chips")) && json(r, "tok chips").length === 0, valueOf(r, "tok chips"));
  const same = fxOf(r, "tok same").filter((l) => green.some((c) => l.includes(c.g)));
  ok("update in place: an unchanged pool changes no token at all", same.length === 0, same.slice(0, 3).join(" | "));
  const more = fxOf(r, "tok more").filter((l) => green.some((c) => l.includes(c.g)));
  ok("update in place: G 2 -> 5 and a U 1 move no token (no flicker: nothing destroyed, spawned, moved, scaled or turned)",
    more.length > 0 && !more.some((l) => /"(setPosition|setScale|setRotation|destruct|destroy)/.test(l)) && !fxOf(r, "tok more").some((l) => /spawnObject/.test(l)), more.slice(0, 4).join(" | "));
  const mr = json(r, "tok more read") || [];
  ok("update in place: the green token says 5 where it lay, the blue one came out in its own slot", numbers(tokOf(mr, "G")) === "5,5" && tokOf(mr, "G").x === g.x && tokOf(mr, "G").z === g.z
    && shown(tokOf(mr, "U")) && numbers(tokOf(mr, "U")) === "1,1" && hover(tokOf(mr, "U")).startsWith("Floating mana in Blue's pool: 1 blue, 5 green."), JSON.stringify(mr.map((c) => [c.k, numbers(c)])));
  // (big pools: Gaea's Cradle's 150, stress catalog #6, and a nine-digit one. The black box with the real number, the
  // number at least 0.35 world units high, inside the token, and fitting its box: TTS's letters about 0.583 of the font)
  for (const [mark, want] of [["tok 150", "150"], ["tok huge", "123456789"]]) {
    const t = tokOf(json(r, mark), "G"), box = (t.b || []).find((b) => b.label !== "") || {};
    const high = (box.f || 0) * t.s / 480, wide = (box.w || 0) * t.s / 480;
    ok(`big pool ${want}: one black box with the real number, its hover the same`, (t.b || []).length === 1 && box.label === want && String(box.tip).includes(`${want} green`), JSON.stringify(t.b));
    ok(`big pool ${want}: readable, the number ${want.length > 3 ? "0.2" : "0.35"}+ world units high, fitting its box, inside the 1.5 token`,
      high >= (want.length > 3 ? 0.2 : 0.35) && box.label.length * 0.583 * box.f <= box.w && box.f <= box.h && wide <= 1.5 + 1e-9, JSON.stringify({ high, wide, f: box.f, w: box.w, h: box.h }));
  }
  const emptied = json(r, "tok emptied read") || [];
  ok("pool emptied (end of step): every token out of sight, no number, left where it lay", emptied.length === 6 && emptied.every(gone) && tokOf(emptied, "G").x === g.x, JSON.stringify(emptied.map((c) => [c.k, c.a, c.hidden, (c.b || []).length])));
  ok("pool emptied: the AI's too", tokOf(json(r, "tok white emptied"), "R").a === 0 && gone(tokOf(json(r, "tok white emptied"), "R")), JSON.stringify(tokOf(json(r, "tok white emptied"), "R")));
  ok("pool emptied: nothing was destroyed", !fxOf(r, "tok emptied").some((l) => /"(destruct|destroy)/.test(l)), "");
  ok("again: W 3 brings the white token out", shown(tokOf(json(r, "tok again"), "W")) && numbers(tokOf(json(r, "tok again"), "W")) === "3,3", JSON.stringify(tokOf(json(r, "tok again"), "W")));
  const reset = json(r, "tok after reset") || [];
  ok("game reset (engineCountersReset): every token back under the table, out of sight, no number", reset.length === 6 && reset.every((c) => c.y < -20 && gone(c) && c.inter === false), JSON.stringify(reset.map((c) => [c.k, c.y, c.a])));
}

// every seat's row, on the four-seat table and (with the Workshop files) the six-seat one: a full pool for every seat,
// then each token's world square (1.5) checked against the table's mats (the battlefield), the life counters (3.2
// square), the commander-damage icons (1.2 square, as the chips' fit), the middle (planes lie at |z| < 1.65, the die on
// x 0), each other; W nearest its life counter; turned as its life counter
// the land row's spots in a mat's own frame, read from the renderer (its GRID and ROWS.land: gridPos(g, col, ROWS.land))
const LAND = (() => {
  const src = require("fs").readFileSync(require("path").join(__dirname, "..", "tools", "engine-renderer.lua"), "utf8");
  const grid = src.match(/local GRID = \{ colStep = ([\d.]+), colStart = ([\d.]+), rowStep = ([\d.]+), rowStart = (-?[\d.]+)/);
  const row = src.match(/local ROWS = \{[^}]*land = ([\d.]+)/);
  return { colStep: +grid[1], colStart: +grid[2], rowStep: +grid[3], rowStart: +grid[4], row: +row[1] };
})();
function tokenFit(name, tsave) {
  const SIX = JSON.stringify({ W: 12, U: 3, B: 10, R: 150, G: 7, C: 20 });
  const lua = `ENGINE_MODE = true local out = { seats = {}, mats = {}, trackers = {}, icons = {} }
    for _, c in ipairs(TABLE_PROFILE.seats) do local o = getObjectFromGUID(TABLE_PROFILE.life[c]) engineManaCounters(o, { name = c, color = c, pool = JSON.decode([==[${SIX}]==]) })
      local p, r = o.getPosition(), o.getRotation() out.trackers[#out.trackers + 1] = { c = c, x = p.x, z = p.z, ry = r.y }
      local m = data[c].playmat local mp, ms, mr, mf = m.getPosition(), m.getScale(), m.getTransformRight(), m.getTransformForward()
      out.mats[#out.mats + 1] = { c = c, x = mp.x, z = mp.z, w = ms.x, d = ms.z, rx = mr.x, rz = mr.z, fx = mf.x, fz = mf.z }
      local row = {} for _, k in ipairs({ "W", "U", "B", "R", "G", "C" }) do local e = engineManaObj(k, c) local t = e and getObjectFromGUID(e.g)
        if t ~= nil then local tp, tt = t.getPosition(), t.getColorTint() row[#row + 1] = { k = k, x = tp.x, z = tp.z, s = t.getScale().x, ry = t.getRotation().y, a = tt.a, n = #(t.getButtons() or {}) } end end
      out.seats[c] = row
      for _, g in pairs(TABLE_PROFILE.cmdDamage[c] or {}) do local i = getObjectFromGUID(g) if i then local ip = i.getPosition() out.icons[#out.icons + 1] = { x = ip.x, z = ip.z } end end
    end return JSON.encode(out)`;
  const r = simulate({ save: tsave, steps: [q(lua, "fit")] });
  ok(`fit ${name}: precondition, no script error`, !r.errors.length, r.errors.slice(0, 2).join(" | "));
  const d = json(r, "fit") || { seats: {}, mats: [], trackers: [], icons: [] };
  const seats = Object.keys(d.seats);
  ok(`fit ${name}: precondition, every seat (${seats.length}) has its six tokens out with their numbers`, seats.length === d.trackers.length && seats.length >= 4
    && seats.every((c) => d.seats[c].length === 6 && d.seats[c].every((t) => t.a === 1 && t.n > 0)), JSON.stringify(Object.entries(d.seats).map(([c, l]) => [c, l.length])));
  const sq = (x, z, h) => [x - h, x + h, z - h, z + h];
  const meets = (a, b) => a[0] < b[1] && b[0] < a[1] && a[2] < b[3] && b[2] < a[3];
  const all = [];
  for (const c of seats) {
    const row = d.seats[c], tr = d.trackers.find((t) => t.c === c);
    const boxes = row.map((t) => ({ who: `${c} ${t.k}`, box: sq(t.x, t.z, 0.75 * (2 * t.s) / 1.5) }));
    all.push(...boxes);
    // (on its own mat, in the box the user drew 2026-12-12: along the near edge, below the land row. In the mat's own
    // frame: a = along it from its centre, f = out from its centre toward the player)
    const own = d.mats.find((m) => m.c === c);
    const local = row.map((t) => { const dx = t.x - own.x, dz = t.z - own.z; return { k: t.k, a: dx * own.rx + dz * own.rz, f: dx * own.fx + dz * own.fz, h: 0.75 * (2 * t.s) / 1.5 }; });
    ok(`fit ${name}, ${c}: every token wholly on its own mat`, local.every((t) => Math.abs(t.a) + t.h <= own.w / 2 && Math.abs(t.f) + t.h <= own.d / 2), JSON.stringify(local.map((t) => [t.a.toFixed(2), t.f.toFixed(2)])));
    ok(`fit ${name}, ${c}: along the mat's near edge (the player's side), within 2 of it`, local.every((t) => t.f > 0 && own.d / 2 - (t.f + t.h) < 2), JSON.stringify(local.map((t) => t.f.toFixed(2))));
    const lands = Array.from({ length: 10 }, (_, col) => ({ a: LAND.colStart - col * LAND.colStep, f: LAND.row * LAND.rowStep + LAND.rowStart, ha: 1.1, hf: 1.53 }));
    const onLand = local.filter((t) => lands.some((l) => Math.abs(t.a - l.a) < t.h + l.ha && Math.abs(t.f - l.f) < t.h + l.hf));
    ok(`fit ${name}, ${c}: clear of a full land row (ten upright lands)`, lands.length === 10 && onLand.length === 0, onLand.map((t) => t.k).join(" "));
    const onMat = boxes.filter((b) => d.mats.some((m) => m.c !== c && meets(b.box, [m.x - m.w / 2, m.x + m.w / 2, m.z - m.d / 2, m.z + m.d / 2])));
    ok(`fit ${name}, ${c}: on no other seat's mat`, onMat.length === 0, onMat.map((b) => b.who).join(" "));
    const onLife = boxes.filter((b) => d.trackers.some((t) => meets(b.box, sq(t.x, t.z, 1.6))));
    ok(`fit ${name}, ${c}: clear of every life counter`, onLife.length === 0, onLife.map((b) => b.who).join(" "));
    const onIcon = boxes.filter((b) => d.icons.some((i) => meets(b.box, sq(i.x, i.z, 0.6))));
    ok(`fit ${name}, ${c}: clear of every commander-damage icon`, d.icons.length > 0 && onIcon.length === 0, onIcon.map((b) => b.who).join(" "));
    const mid = boxes.filter((b) => b.box[2] < 1.65 && b.box[3] > -1.65);
    ok(`fit ${name}, ${c}: clear of the middle (planes, the die)`, mid.length === 0, mid.map((b) => `${b.who} z ${b.box[2].toFixed(2)}..${b.box[3].toFixed(2)}`).join(" | "));
    ok(`fit ${name}, ${c}: on its own half of the table`, row.every((t) => Math.sign(t.z) === Math.sign(tr.z)), JSON.stringify(row.map((t) => t.z)));
    const lifeA = (tr.x - own.x) * own.rx + (tr.z - own.z) * own.rz;
    const inward = local.map((t) => t.a * Math.sign(lifeA));
    ok(`fit ${name}, ${c}: W U B R G C in a row from the mat's corner on its life counter's side inward, W within 1 of that side`, lifeA !== 0
      && inward.every((v, i) => i === 0 || v < inward[i - 1]) && own.w / 2 - (inward[0] + local[0].h) < 1, JSON.stringify(inward.map((v) => v.toFixed(2))));
    const turn = (a, b) => { const v = (((a - b) % 360) + 360) % 360; return Math.min(v, 360 - v) < 1e-3; };
    ok(`fit ${name}, ${c}: turned as its life counter (its number reads as the life does)`, row.every((t) => turn(t.ry, tr.ry)), JSON.stringify(row.map((t) => t.ry)) + " vs " + tr.ry);
  }
  const clash = [];
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) if (meets(all[i].box, all[j].box)) clash.push(`${all[i].who} / ${all[j].who}`);
  ok(`fit ${name}: no two tokens meet, one seat's or two seats'`, all.length === 6 * seats.length && clash.length === 0, clash.slice(0, 4).join(" | "));
}
tokenFit("four seats", save);
{
  const fs = require("fs"), os = require("os"), path = require("path"), { spawnSync } = require("child_process");
  const WS = process.env.MTG_WORKSHOP_DIR || path.join(process.env.USERPROFILE || process.env.HOME || "", "Documents", "My Games", "Tabletop Simulator", "Mods", "Workshop");
  const FOUR = path.join(WS, "2296042369.json"), SIXT = path.join(WS, "2293586471.json");
  if (!fs.existsSync(FOUR) || !fs.existsSync(SIXT)) console.log(`SKIP fit six seats: the Workshop tables aren't in ${WS}`);
  else {
    const ROOT = path.join(__dirname, "..");
    const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "mtg-six-mana-")), "six.json");
    const profile = require(path.join(ROOT, "tools", "table-profile.js")).profilePath("2293586471");
    const b = spawnSync(process.execPath, [path.join(ROOT, "tools", "make-engine-copy.js"), SIXT, out, "--profile", profile, "--tracker-source", FOUR], { encoding: "utf8", maxBuffer: 1 << 26 });
    ok("fit six seats: precondition, the six-seat table builds", b.status === 0 && fs.existsSync(out), (b.stdout || "").split("\n").filter((l) => /^FAIL/.test(l)).join(" | "));
    if (b.status === 0) tokenFit("six seats", JSON.parse(fs.readFileSync(out, "utf8")));
  }
}

console.log(`${failed ? failed + " failed, " : ""}${failed ? "" : "all "}${passed} passed`);
process.exit(failed ? 1 : 0);
