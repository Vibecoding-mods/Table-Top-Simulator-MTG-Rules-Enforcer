// Drawn cards slide from the library as themselves (tools/engine-renderer.lua engineHandPlace + place, the player
// 2026-12-03: "it draws a double backsided card then it disappears and the real card shows"): on the fake TTS, the
// recorded 4-player game. Every real card spawned on a library leaves it FACE DOWN (rotation z 180), so nobody sees its
// face on the way, and ends face up in its owner's hand. The golden master records spawn spots but not a card's flip,
// so it let "a drawn card shows its face on the way" through (tools/mutate-table.js); this test is the check for that.
//   node tests/test_table_draw_slide.js
const { simulate } = require("./lua/run-sim");
const { buildSave, scenarios } = require("./golden/table-run");

let failed = 0, passed = 0;
const ok = (name, cond, why) => { if (cond) passed++; else { failed++; console.log(`FAIL ${name}${why !== undefined ? `: ${String(why).slice(0, 500)}` : ""}`); } };

// every engine card spawned: its id, the spot, the rotation's z
const prelude = `
__spawns = {}
local real = spawnObjectData
spawnObjectData = function(p)
  local d = p.data or {}
  local gm = tostring(d.GMNotes or "")
  if d.Name == "Card" and gm:find("^engine:") and p.position ~= nil then
    __spawns[#__spawns + 1] = { gm = gm, pos = p.position, z = p.rotation and p.rotation.z or 0 }
  end
  return real(p)
end`;
const probe = `
local libs = {}
for _, o in ipairs(getObjects()) do
  if tostring(o.getGMNotes()):find("^engine:library:") then libs[#libs + 1] = o.getPosition() end
end
local fromLib, faceUp, endedDown, gone, inHand = 0, 0, 0, 0, 0
local function heldBySeat(o)
  for _, c in ipairs({ "Blue", "White", "Red", "Yellow", "Green", "Purple" }) do
    local P = Player[c]
    if P ~= nil and P.getHandObjects ~= nil then
      for _, h in ipairs(P.getHandObjects(1) or {}) do if h.getGUID() == o.getGUID() then return true end end
    end
  end
  return false
end
for _, s in ipairs(__spawns) do
  for _, l in ipairs(libs) do
    if math.abs(s.pos.x - l.x) < 0.05 and math.abs(s.pos.z - l.z) < 0.05 then
      fromLib = fromLib + 1
      if math.abs(((s.z or 0) % 360) - 180) > 1 then faceUp = faceUp + 1 end
      local o = nil
      for _, x in ipairs(getObjects()) do if tostring(x.getGMNotes()) == s.gm then o = x end end
      if o == nil then gone = gone + 1
      else
        if math.abs(((o.getRotation().z % 360) + 180) % 360 - 180) > 1 then endedDown = endedDown + 1 end
        if heldBySeat(o) then inHand = inHand + 1 end
      end
      break
    end
  end
end
return fromLib .. "," .. faceUp .. "," .. endedDown .. "," .. #libs .. "," .. gone .. "," .. inHand`;

const sc = scenarios()[0];
// up to the first board with a hand (step 11 of the recording) and a few seconds more, then look
const steps = sc.steps.slice(0, 14).concat([{ frames: 300 }, { lua: probe, mark: "probe" }]);
const r = simulate({ save: buildSave(), steps, prelude: "engineFxBundle = { fx = nil, sounds = nil }\n" + prelude });
const st = r.steps.find((s) => s.step === "probe") || {};
const [fromLib, faceUp, endedDown, libs, gone, inHand] = String(st.value || "").split(",").map(Number);
ok("draw: the libraries are on the table", libs >= 1, st.value || st.error || JSON.stringify(r.errors).slice(0, 300));
ok("draw: drawn cards leave the library as real cards", fromLib >= 7, `spawned on a library: ${fromLib}`);
ok("draw: a drawn card shows its face on the way", faceUp === 0, `${faceUp} of ${fromLib} spawned face up`);
// (a card that vanished has no rotation to be wrong: "gone" is counted apart, the report 2026-12-03 was a card that disappears)
ok("draw: no drawn card vanishes", gone === 0, `${gone} of ${fromLib} drawn cards are no longer on the table`);
ok("draw: a drawn card lands face up in the hand", endedDown === 0, `${endedDown} still face down in a hand`);
ok("draw: the drawn cards end in a hand (at least the seated players' own)", inHand > 0, `${inHand} of ${fromLib} drawn cards are in a seat's hand`);
ok("draw: no script errors", (r.errors || []).length === 0, (r.errors || []).join(" | "));
console.log(`${failed ? "FAIL" : "PASS"} test_table_draw_slide: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
