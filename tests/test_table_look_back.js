// Two table fixes from a real game, 2026-12-05 (tools/engine-renderer.lua), on the fake TTS:
// 1. A permanent turned over to read (Flip), or turned to its other state, shows its real face again by itself after
//    ENGINE_LOOK_TIME seconds: Neo Exdeath (9/3) lay on its 3/3 front face with its badge on the side down, and the
//    player read it as a 3/3. Only that flip's timer turns it back; cards in a hand (where looking picks the side to
//    cast) and the command zone stay as the player left them.
// 2. Engine cards merged into a deck nobody named (Malevolent Rumble and Bojuka Bog on White's graveyard after Bojuka
//    Bog exiled the rest): the deck goes and the pile that should hold them is drawn again; a deck holding anything else
//    (a player's own deck) is left alone (engineStrayDeckCheck).
//   node tests/test_table_look_back.js
const { simulate } = require("./lua/run-sim");
const { buildSave } = require("./golden/table-run");

let failed = 0, passed = 0;
const ok = (name, cond, why) => { if (cond) passed++; else { failed++; console.log(`FAIL ${name}${why !== undefined ? `: ${String(why).slice(0, 400)}` : ""}`); } };

const PLAIN = "";
const cards = {
  dfc1: { n: "Valki, God of Lies", n2: "Tibalt, Cosmic Impostor", f: "https://img.example/valki.webp", b: PLAIN, o2: "https://img.example/tibalt.webp", tl: "Legendary Creature — God", cmc: 3, ty: ["Creature"] },
  dfc2: { n: "Neo Exdeath, Dimension's End", n2: "Exdeath, Void Warlock", f: "https://img.example/neo.webp", b: "https://img.example/exdeath.webp", o2: "https://img.example/exdeath.webp", tl: "Legendary Creature — Spirit Avatar", cmc: 3, ty: ["Creature"] },
  dfc3: { n: "Emeria's Call", n2: "Emeria, Shattered Skyclave", f: "https://img.example/call.webp", b: "https://img.example/skyclave.webp", o2: "https://img.example/skyclave.webp", tl: "Sorcery", cmc: 7, ty: ["Sorcery"] },
  p1: { n: "Grizzly Bears", f: "https://img.example/bears.webp", b: PLAIN, tl: "Creature — Bear", cmc: 2, ty: ["Creature"] },
  g1: { n: "Malevolent Rumble", f: "https://img.example/rumble.webp", b: PLAIN, tl: "Sorcery", cmc: 2, ty: ["Sorcery"] },
  g2: { n: "Bojuka Bog", f: "https://img.example/bog.webp", b: PLAIN, tl: "Land", cmc: 0, ty: ["Land"] },
  g3: { n: "Retrieve", f: "https://img.example/retrieve.webp", b: PLAIN, tl: "Sorcery", cmc: 4, ty: ["Sorcery"] },
};
const tbl = () => {
  const pl = (color, slot, s) => ({ color, slot, name: color, ai: color === "White", life: 40, status: "playing", pool: {}, cmdDamage: {}, tax: [0], library: 50,
    handCount: (s.hand || []).length, hand: color === "Blue" ? (s.hand || []).map((id) => ({ s: 1, id })) : null,
    battlefield: (s.bf || []).map((id) => ({ s: 1, id, ctl: color, p: 9, t: 3, bp: 0, bt: 3 })), graveyard: (s.gy || []).map((id) => ({ s: 1, id })), exile: [],
    command: (s.cmd || []).map((id) => ({ s: 1, id, ctl: color })) });
  return JSON.stringify({ t: "table", turn: 3, step: "main1", active: "Blue", activeTurnNo: 2, priority: "Blue", gameOver: false, winner: null,
    players: [pl("Blue", "player-0", { hand: ["dfc1"], bf: ["dfc2", "p1"], cmd: ["dfc3"], gy: ["g1", "g2", "g3"] }), pl("White", "player-1", {})], stack: [], cards });
};
const STARTED = JSON.stringify({ t: "started", colors: { "player-0": "Blue", "player-1": "White" }, names: { "player-0": "Blue", "player-1": "AI 1" }, ai: ["White"] });
const lua = (code, mark, frames) => ({ lua: code, mark, ...(frames != null ? { frames } : {}) });
const objOf = (id) => `local o for _, x in ipairs(getObjects()) do if x.getGMNotes() == "engine:${id}" then o = x end end`;
const flip = (id, mark) => lua(`${objOf(id)} if o == nil then return "no object" end return tostring(onPlayerAction(Player.Blue, Player.Action.FlipOver, { o }))`, mark, 1);
const flipped = (id, mark) => lua(`${objOf(id)} return tostring(engineFlipped["${id}"]) .. " rotz=" .. tostring(o and math.floor(o.getRotation().z + 0.5))`, mark, 1);
const turn = (id, mark) => lua(`${objOf(id)} if o == nil then return "no object" end local old = o.getGUID() local n = o.setState(2) onObjectStateChange(n, old) return n.getGUID()`, mark, 10);
const stateOf = (id, mark) => lua(`local n, st, g = 0, nil, nil for _, x in ipairs(getObjects()) do if x.getGMNotes() == "engine:${id}" then n = n + 1 st = x.getStateId() g = x.getGUID() end end
  return "copies=" .. n .. " state=" .. tostring(st) .. " guid=" .. tostring(g)`, mark, 1);
const SEC = 60; // frames per second on the fake TTS
const PRELUDE = `engineAutoPace.Blue = false
engineChat("mtg start ai 1", Player.Blue)
return "ok"`;
// a deck nobody named: engine cards (or a player's own cards) merged on the graveyard spot
const strayDeck = (ids, gm, mark) => lua(`local objs, deckIds, decks = {}, {}, {}
  for i, id in ipairs({ ${ids.map((i) => `"${i}"`).join(", ")} }) do
    decks[tostring(900 + i)] = { FaceURL = "https://img.example/" .. id .. ".webp", BackURL = "b", NumWidth = 1, NumHeight = 1 }
    objs[i] = { Name = "Card", Nickname = id, GMNotes = ${gm ? `"engine:" .. id` : `""`}, CardID = (900 + i) * 100, CustomDeck = { [tostring(900 + i)] = decks[tostring(900 + i)] } }
    deckIds[i] = (900 + i) * 100
  end
  local g for _, x in ipairs(getObjects()) do if x.getGMNotes() == "engine:graveyard:Blue" then g = x end end
  local d = spawnObjectData({ data = { Name = "Deck", Nickname = "", GMNotes = "", DeckIDs = deckIds, CustomDeck = decks, ContainedObjects = objs },
    position = (g and g.getPosition() or Vector(0, 1, 0)) + Vector(0, 0.5, 0) })
  __stray = __stray or {}
  __stray["${mark}"] = d
  return d.getGUID()`, mark, 1);
const strayNow = (mark, as) => lua(`local d = __stray["${mark}"] if d == nil then return "none" end
  if d.isDestroyed() then return "destroyed" end return "gm=" .. tostring(d.getGMNotes())`, as, 1);
const pileNow = (as) => lua(`local g for _, x in ipairs(getObjects()) do if x.getGMNotes() == "engine:graveyard:Blue" then g = x end end
  if g == nil then return "no pile" end local r = {} for _, e in ipairs(g.getObjects()) do r[#r + 1] = e.gm_notes end table.sort(r) return table.concat(r, ",")`, as, 1);

const steps = [lua(PRELUDE, "prelude"), { msg: { t: "started", json: STARTED } }, { msg: { t: "table", json: tbl() }, frames: 90, mark: "board" },
  // 1a. a permanent flipped turns back after ENGINE_LOOK_TIME
  flip("dfc2", "flip bf"), flipped("dfc2", "bf just flipped"), { frames: 4 * SEC }, flipped("dfc2", "bf at 4 s"),
  { frames: 2 * SEC }, flipped("dfc2", "bf at 6 s"),
  // 1b. flipped, flipped back, flipped again 3 s later: only the last flip's timer counts
  flip("dfc2", "flip bf 2"), { frames: 1 * SEC }, flip("dfc2", "unflip bf"), { frames: 2 * SEC }, flip("dfc2", "flip bf 3"),
  { frames: 2.5 * SEC }, flipped("dfc2", "bf 5.5 s after the first flip"), { frames: 3 * SEC }, flipped("dfc2", "bf 5.5 s after the last flip"),
  // 1c. a hand card and a command-zone card stay flipped
  flip("dfc1", "flip hand"), flip("dfc3", "flip command"), { frames: 7 * SEC }, flipped("dfc1", "hand at 7 s"), flipped("dfc3", "command at 7 s"),
  // 1d. the other state: back to state 1 on the battlefield, kept in a hand
  turn("dfc2", "turn bf"), stateOf("dfc2", "bf state just turned"), { frames: 6 * SEC }, stateOf("dfc2", "bf state at 6 s"),
  turn("dfc1", "turn hand"), { frames: 6 * SEC }, stateOf("dfc1", "hand state at 6 s"),
  { msg: { t: "table", json: tbl() }, frames: 30, mark: "board again" }, stateOf("dfc2", "bf state after a board"),
  // 2. stray decks
  pileNow("pile before"),
  // (g1 and g2 out of the pile, as the merged real cards were: taken as the table takes, and the taken objects gone)
  lua(`local g for _, x in ipairs(getObjects()) do if x.getGMNotes() == "engine:graveyard:Blue" then g = x end end
    for i = #g.getObjects(), 1, -1 do local e = g.getObjects()[i] local cid = tostring(e.gm_notes):match("^engine:(g[12])$")
      if cid ~= nil and g ~= nil and not g.isDestroyed() then engineTakingOut[cid] = true local t = g.takeObject({ index = e.index, position = Vector(0, 5, 0), smooth = false }) if t ~= nil then t.destruct() end end end
    return "taken"`, "take two out", 10), pileNow("pile short"),
  strayDeck(["g1", "g2"], true, "stray engine"), { frames: 90 }, strayNow("stray engine", "stray engine after"), pileNow("pile after"),
  strayDeck(["x1", "x2"], false, "players deck"), { frames: 90 }, strayNow("players deck", "players deck after"),
];
const r = simulate({ save: buildSave(), steps });
const val = (mark) => (r.steps.find((s) => s.step === mark) || {}).value;
ok("look back: the script ran", !r.errors.length, r.errors.slice(0, 3).join(" | "));
ok("look back: a flip of your permanent is allowed and marked", val("flip bf") === "true" && /^true/.test(val("bf just flipped") || ""), `${val("flip bf")} / ${val("bf just flipped")}`);
ok("look back: still turned over at 4 s", /^true/.test(val("bf at 4 s") || ""), val("bf at 4 s"));
ok("look back: a flipped permanent turns back by itself", /^nil rotz=0$/.test(val("bf at 6 s") || ""), val("bf at 6 s"));
ok("look back: an earlier flip's timer doesn't turn back a later flip", /^true/.test(val("bf 5.5 s after the first flip") || ""), val("bf 5.5 s after the first flip"));
ok("look back: the last flip's timer turns it back", /^nil/.test(val("bf 5.5 s after the last flip") || ""), val("bf 5.5 s after the last flip"));
ok("look back: a hand card stays flipped (looking there picks the side to cast)", /^true/.test(val("hand at 7 s") || ""), val("hand at 7 s"));
ok("look back: a command-zone card stays flipped", /^true/.test(val("command at 7 s") || ""), val("command at 7 s"));
ok("look back: a permanent turned to state 2 is in state 2", /copies=1 state=2/.test(val("bf state just turned") || ""), val("bf state just turned"));
ok("look back: a permanent on its other state goes back to state 1, one object", /copies=1 state=1/.test(val("bf state at 6 s") || ""), val("bf state at 6 s"));
ok("look back: a hand card stays on its other state", /copies=1 state=2/.test(val("hand state at 6 s") || ""), val("hand state at 6 s"));
ok("look back: the permanent back in state 1 is the card's object (the next board keeps it)", /copies=1 state=1/.test(val("bf state after a board") || ""), val("bf state after a board"));
ok("stray deck: the graveyard pile holds its three cards", val("pile before") === "engine:g1,engine:g2,engine:g3", val("pile before"));
ok("stray deck: (setup) two cards are out of the pile", val("pile short") === "engine:g3" || val("pile short") === "no pile", val("pile short"));
ok("stray deck: an unnamed deck of engine cards goes", /^(destroyed|gm=enginetrash)$/.test(val("stray engine after") || ""), val("stray engine after"));
ok("stray deck: the pile is drawn again with its cards", val("pile after") === "engine:g1,engine:g2,engine:g3", val("pile after"));
ok("stray deck: a player's own deck is left alone", val("players deck after") === "gm=", val("players deck after"));
console.log(`${failed ? "FAIL" : "PASS"} test_table_look_back: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
