// A two-faced permanent that changes face on the battlefield (a transform, or a rewind across one) gets a new object
// whose pictures are the old one's turned round (face <-> back). Live 2026-12-11: White's Exdeath, Void Warlock
// transformed into Neo Exdeath at its end step and drew as nothing on the playmat from then on; only its "13/3" badge
// floated where the card lay (the rewinds after it never touched the card: replaying that game's table messages on the
// fake TTS kept one object, visible, at its spot). Real TTS also drew nothing for a card turned to state 2 there, the same
// pictures turned round, and every card with those pictures vanished with it (docs/card-other-side-spec.md, 2026-12-08).
// So the table never removes the old object in the frame its replacement arrives: it is hidden at once (no buttons, no
// badge left over) and goes to the trash only once the new object is there and a moment has passed.
// Checked here: the transform, a rewind to before it and to before the cast, the plain commander rewound to the
// command zone, a transform after a rewind, and a badge never on an object that isn't the card's own visible one.
//   node tests/test_table_transform_swap.js          (TABLE_SAVE=<save.json> tests a given save instead of a fresh build)
const { simulate } = require("./lua/run-sim");
const { buildSave } = require("./golden/table-run");

let failed = 0, passed = 0;
const ok = (name, cond, why) => { if (cond) passed++; else { failed++; process.stdout.write(`FAIL ${name}${why ? `: ${why}` : ""}\n`); } };

const EXF = "https://img.example/exdeath.webp", NEO = "https://img.example/neo-exdeath.webp";
const FRONT = { n: "Exdeath, Void Warlock", n2: "Neo Exdeath, Dimension's End", f: EXF, b: NEO, o2: NEO, tl: "Legendary Creature — Spirit Warlock", cmc: 3, ty: ["Creature"], bp: 3, bt: 3 };
// (as the bridge sent it live: the back face's picture first, the front as its back and other side, no printed P/T)
const BACK = { n: "Neo Exdeath, Dimension's End", n2: "Exdeath, Void Warlock", f: NEO, b: EXF, o2: EXF, tl: "Legendary Creature — Spirit Avatar", cmc: 3, ty: ["Creature"] };
const BEARS = { n: "Grizzly Bears", f: "https://img.example/bears.webp", b: "", tl: "Creature — Bear", cmc: 2, ty: ["Creature"], bp: 2, bt: 2 };
let points = 10;
// the board: ex1 (Blue's commander) in `where` ("command" or "battlefield") showing `face`; a jump board is a rewind's
function tbl(where, face, { jump = false, turn = 3 } = {}) {
  const ex = { s: 1, id: "ex1", ctl: "Blue", ...(where === "battlefield" ? (face === BACK ? { p: "13", t: "3" } : { p: "3", t: "3" }) : {}) };
  const pl = (color, slot, s) => ({ color, slot, name: color, ai: color === "White", life: 40, status: "playing", pool: {}, cmdDamage: {}, tax: [0], library: 50,
    handCount: 0, hand: color === "Blue" ? [] : null, battlefield: s.bf || [], graveyard: [], exile: [], command: s.cmd || [] });
  if (!jump) points++;
  return JSON.stringify({ t: "table", turn, step: "main1", active: "Blue", activeTurnNo: turn, priority: "Blue", gameOver: false, winner: null,
    ...(jump ? { jump: true } : {}), rewind: { points: [{ id: jump ? points - 3 : points, label: `turn ${turn}` }] },
    players: [pl("Blue", "player-0", { bf: [{ s: 1, id: "bear", ctl: "Blue", p: 2, t: 2 }, ...(where === "battlefield" ? [ex] : [])], cmd: where === "command" ? [ex] : [] }), pl("White", "player-1", {})],
    stack: [], cards: { ex1: face, bear: BEARS } });
}
const STARTED = JSON.stringify({ t: "started", colors: { "player-0": "Blue", "player-1": "White" }, names: { "player-0": "Blue", "player-1": "AI 1" }, ai: ["White"] });
const lua = (code, mark, frames) => ({ lua: code, mark, ...(frames != null ? { frames } : {}) });
const board = (json, mark, frames) => ({ msg: { t: "table", json }, mark, frames });
// every object that is or was ex1's: its GUID, GM notes, face picture, whether it is drawn for everyone, its buttons' labels
const objects = (mark) => lua(`local out = {}
  for _, x in ipairs(getObjects()) do
    local gm = tostring(x.getGMNotes())
    if gm == "engine:ex1" or (__seen[x.getGUID()] and x.type == "Card") then
      local labels = {} for _, b in ipairs(x.getButtons() or {}) do if tostring(b.label or "") ~= "" then labels[#labels + 1] = tostring(b.label) end end
      local inv = x.__d.invisibleTo
      out[#out + 1] = { guid = x.getGUID(), gm = gm, face = (x.getCustomObject() or {}).face, shown = inv == nil or #inv == 0, labels = labels,
        y = x.getPosition().y, z = x.getPosition().z }
    end
    if gm == "engine:ex1" then __seen[x.getGUID()] = true end
  end
  return JSON.encode({ list = out, badge = engineBadge["ex1"] })`, mark, 1);

const steps = [
  lua(`__seen = {} engineAutoPace.Blue = false engineChat("mtg start ai 1", Player.Blue) return "ok"`, "prelude"),
  { msg: { t: "started", json: STARTED } },
  board(tbl("command", FRONT), "in the command zone", 60), objects("cmd"),
  board(tbl("battlefield", FRONT), "cast board", 60), objects("cast"),
  // the transform: a few frames after (the new object has arrived, and a put made then has landed), then once settled
  board(tbl("battlefield", BACK), "transform", 10), objects("transform +10"),
  lua(`return "wait"`, "settle", 300), objects("transformed"),
  // rewinds within the turn after it (jump boards, the card unchanged): the same object stays
  board(tbl("battlefield", BACK, { jump: true }), "rewind same", 60), objects("rewound same"),
  // a rewind to before the transform: the front again on the battlefield
  board(tbl("battlefield", FRONT, { jump: true, turn: 2 }), "rewind front", 10), objects("rewind front +10"),
  lua(`return "wait"`, "settle 2", 300), objects("rewound front"),
  // a rewind to before the cast: back in the command zone
  board(tbl("command", FRONT, { jump: true, turn: 2 }), "rewind cmd", 60), objects("rewound cmd"),
  // cast again and transformed after the rewind
  board(tbl("battlefield", FRONT, { turn: 2 }), "cast again", 60),
  board(tbl("battlefield", BACK, { turn: 2 }), "transform again", 10), objects("transform again +10"),
  lua(`return "wait"`, "settle 3", 300), objects("transformed again"),
];
const save = process.env.TABLE_SAVE ? JSON.parse(require("fs").readFileSync(process.env.TABLE_SAVE, "utf8")) : buildSave();
const r = simulate({ save, steps });
const get = (mark) => { const s = r.steps.find((x) => x.step === mark); try { return JSON.parse((s && s.value) || "{}"); } catch { return {}; } };
ok("the script ran", !r.errors.length, r.errors.slice(0, 3).join(" | "));
const live = (st) => (st.list || []).filter((o) => o.gm === "engine:ex1");
const one = (mark, face) => {
  const st = get(mark), l = live(st);
  return l.length === 1 && l[0].face === face && l[0].shown && l[0].y > 0 ? l[0] : null;
};
// no object but the card's own visible one carries a label (a P/T badge left on a hidden or parked object floats alone)
const noStrayLabels = (mark) => {
  const st = get(mark);
  const bad = (st.list || []).filter((o) => o.labels.length && !(o.gm === "engine:ex1" && o.shown));
  ok(`${mark}: no label on an object that isn't the card's visible one`, bad.length === 0, JSON.stringify(bad));
};

const cmd = one("cmd", EXF), cast = one("cast", EXF);
ok("in the command zone: one object, Exdeath's face, shown", !!cmd, JSON.stringify(get("cmd")));
ok("cast: the same object goes to the battlefield, shown", !!cast && cast.guid === cmd?.guid, JSON.stringify(get("cast")));

// just after the transformed card's object arrives: the old one is still there (hidden), not yet taken away
const t1 = get("transform +10");
const oldAt1 = (t1.list || []).find((o) => o.guid === cast?.guid);
const newAt1 = live(t1).find((o) => o.guid !== cast?.guid);
ok("transform: the new object (Neo Exdeath's face) is there", !!newAt1 && newAt1.face === NEO, JSON.stringify(t1));
ok("transform: the old object is not removed in the frame its replacement arrives (TTS drew the new one as nothing)", !!oldAt1, JSON.stringify(t1));
ok("transform: the old object is hidden at once, with no buttons", !!oldAt1 && !oldAt1.shown && oldAt1.labels.length === 0 && oldAt1.gm !== "engine:ex1", JSON.stringify(oldAt1));
noStrayLabels("transform +10");
const neo = one("transformed", NEO);
ok("transformed: one object of the card, Neo Exdeath's face, shown", !!neo, JSON.stringify(get("transformed")));
ok("transformed: the old object is gone once the new one has been there a moment", !(get("transformed").list || []).some((o) => o.guid === cast?.guid), JSON.stringify(get("transformed")));
ok("transformed: the 13/3 badge is on the shown object", !!neo && neo.labels.some((l) => l.includes("13")), JSON.stringify(get("transformed")));
noStrayLabels("transformed");

const same = one("rewound same", NEO);
ok("a rewind within the turn after the transform keeps the same shown object", !!same && same.guid === neo?.guid, JSON.stringify(get("rewound same")));
noStrayLabels("rewound same");

const f1 = get("rewind front +10");
ok("rewind to before the transform: the Neo object outlives the front's arrival, hidden", (f1.list || []).some((o) => o.guid === neo?.guid && !o.shown && o.labels.length === 0)
  && live(f1).some((o) => o.face === EXF), JSON.stringify(f1));
const front = one("rewound front", EXF);
ok("rewound to before the transform: one object, the front, shown, no badge", !!front && !front.labels.some((l) => l.includes("/")), JSON.stringify(get("rewound front")));
noStrayLabels("rewound front");

const back = one("rewound cmd", EXF);
ok("rewound to before the cast: the same object back in the command zone, shown", !!back && back.guid === front?.guid, JSON.stringify(get("rewound cmd")));
noStrayLabels("rewound cmd");

const a1 = get("transform again +10");
ok("a transform after the rewinds: the old object outlives the new one's arrival too", (a1.list || []).filter((o) => o.gm !== "engine:ex1").length === 1 && live(a1).some((o) => o.face === NEO), JSON.stringify(a1));
ok("transformed after the rewinds: one shown object, Neo Exdeath", !!one("transformed again", NEO), JSON.stringify(get("transformed again")));
noStrayLabels("transformed again");

console.log(failed ? `\n${failed} failed, ${passed} passed` : `PASSED: ${passed} passed, 0 failed`);
process.exit(failed ? 1 : 0);
