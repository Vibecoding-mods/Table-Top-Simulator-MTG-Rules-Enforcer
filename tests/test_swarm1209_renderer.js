// Checks for the 2026-12-09 swarm fixes in tools/engine-renderer.lua (group "renderer"), run on the fake TTS:
// the Q/E attack gesture's one-target rule, the pile deck's delayed spawn, the GIF "clear" word, the turn check's
// per-game memory, the game-over banners of a finished game, a stale number button, the settings sound line.
//   node tests/test_swarm1209_renderer.js        (TABLE_SAVE=<save.json> to test a given save)
const fs = require("fs");
const path = require("path");
const { simulate } = require("./lua/run-sim");
const { buildSave } = require("./golden/table-run");

const save = process.env.TABLE_SAVE ? JSON.parse(fs.readFileSync(process.env.TABLE_SAVE, "utf8")) : buildSave();
const s1 = JSON.parse(fs.readFileSync(path.join(__dirname, "golden", "fixtures", "table-stream-1v1.json"), "utf8"));
const prefix = [{ lua: 'engineChat("mtg start ai 1", Player.Blue)' }, ...s1.slice(0, 40).map((m) => ({ msg: { t: m.t, json: m.json } }))];
const ask = (p) => ({ msg: { t: "prompt", json: JSON.stringify({ t: "prompt", color: "Blue", ...p }) } });
const q = (lua, mark, frames) => ({ lua, mark, ...(frames != null ? { frames } : {}) });
let failed = 0, passed = 0;
const ok = (name, cond, why) => { if (cond) passed++; else { failed++; console.log(`FAIL ${name}${why !== undefined ? `: ${typeof why === "string" ? why : JSON.stringify(why)}` : ""}`); } };
const run = (steps, extra = {}) => simulate({ save, steps: [...prefix, ...steps], ...extra });
const valueOf = (r, mark) => (r.steps.find((s) => s.step === mark) || {}).value;
const fxOf = (r, mark) => (r.steps.find((s) => s.step === mark) || {}).fx || [];

const blueBf = [];
for (const m of s1.slice(0, 40)) if (m.t === "table") { const pl = JSON.parse(m.json).players.find((x) => x.color === "Blue"); if (pl && pl.battlefield) blueBf.splice(0, blueBf.length, ...pl.battlefield.map((c) => c.id)); }

// c53-1: Q/E on a creature already sent at the SECOND target takes it back (one target per attacker), it does not add the first
{
  const id = blueBf[0];
  const qe = (mark) => q(`local o for _, x in ipairs(getObjects()) do if x.getGMNotes() == "engine:${id}" then o = x end end onPlayerAction(Player.Blue, Player.Action.RotateIncrementalRight, { o })`, mark);
  const attackAsk = ask({ promptId: 9101, kind: "attack", title: "Choose attackers", mode: "multi", min: 0, max: 3, options: [
    { id: "__allattack", label: "All attack" }, { id: "__noattack", label: "No attacks" },
    { id: `${id}|player-1`, label: "Hero → AI 1" }, { id: `${id}|player-2`, label: "Hero → AI 2" }] });
  const sel = (mark) => q(`local n = 0 for k in ipairs(enginePrompts.Blue.options) do if engineSelectedFor("Blue", k) then n = n + 1 end end return tostring(n)`, mark);
  const r = run([attackAsk, { frames: 5 }, q(`enginePickById("Blue", "${id}|player-2") return "ok"`, "pick second"), sel("before"), qe("gesture"), sel("after"), qe("again"), sel("again count")]);
  ok("c53-1 precondition: no errors", !r.errors.length, r.errors.join(" | "));
  ok("c53-1 precondition: the second target is the one picked", valueOf(r, "before") === "1", valueOf(r, "before"));
  ok("c53-1 Q/E: a creature sent at the second target is taken back, no second target added", valueOf(r, "after") === "0", valueOf(r, "after"));
  ok("c53-1 Q/E: pressed again it attacks the first target", valueOf(r, "again count") === "1", valueOf(r, "again count"));
}

// c54-1: two boards that change a graveyard pile inside its 0.5 s spawn wait spawn ONE deck, and no flag is left behind
{
  const ids = ["engine-card-99961", "engine-card-99962", "engine-card-99963"];
  const pile = (n, mark) => q(`local cards = {} for _, id in ipairs({${ids.map((i) => JSON.stringify(i)).join(",")}}) do if #cards < ${n} then cards[#cards + 1] = { id = id, n = "Pile card", f = "https://img.example/1.jpg" } end end
    engineZonePile("Blue", "graveyard", cards, Vector(0, 1, 0), 0, {}) return "ok"`, mark);
  const r = run([q('__decks = 0 local prev = spawnObjectData spawnObjectData = function(p) if p.data and p.data.Name == "Deck" and tostring(p.data.GMNotes) == "engine:graveyard:Blue" then __decks = __decks + 1 end return prev(p) end return "ok"', "spy"),
    pile(2, "board 1"), { frames: 3 }, pile(3, "board 2"), { frames: 120 }, pile(3, "board 3"), { frames: 120 }, q("return tostring(__decks)", "result")]);
  ok("c54-1 precondition: no errors", !r.errors.length, r.errors.join(" | "));
  ok("c54-1 pile: two changes inside the wait spawn one deck, and the same pile again spawns none", valueOf(r, "result") === "1", valueOf(r, "result"));
}

// c55-5: "mtg gif clear skies" is a search, not the host's clear command
{
  const CONFIG = { msg: { t: "gif_config", json: JSON.stringify({ t: "gif_config", on: true, credit: "Powered By GIPHY", why: "" }) }, frames: 10 };
  const SPY = q("__sent = {} local prev = engineSend engineSend = function(t, p) __sent[#__sent + 1] = t return prev(t, p) end return 'ok'", "spy");
  const chat = (who, text, mark) => q(`return tostring(engineChat(${JSON.stringify(text)}, Player.${who}))`, mark);
  const r = simulate({ save, seated: ["White", "Blue"], host: "Blue", steps: [SPY, CONFIG, { frames: 10 }, chat("White", "mtg gif clear skies", "word"), q("return table.concat(__sent, ',')", "sent"),
    chat("White", "mtg gif clear blue", "colour"), q("return table.concat(__sent, ',')", "sent2")] });
  ok("c55-5 precondition: no errors", !r.errors.length, r.errors.join(" | "));
  ok("c55-5 gif: 'clear skies' is searched", /gif_search/.test(valueOf(r, "sent") || ""), valueOf(r, "sent"));
  const told = (mark) => fxOf(r, mark).join(" | ");
  ok("c55-5 gif: 'clear skies' is not refused as a host command", !/Only the host can empty/.test(told("word")), told("word").slice(0, 200));
  ok("c55-5 gif: 'clear blue' by a non-host is still refused", /Only the host can empty/.test(told("colour")), told("colour").slice(0, 200));
}

// c55-1: the turn-start check's memory goes with the game
{
  const r = run([q("engineCheckedAt = { turn = 3, attacked = true } engineClear() return tostring(engineCheckedAt)", "cleared")]);
  ok("c55-1 precondition: no errors", !r.errors.length, r.errors.join(" | "));
  ok("c55-1 check: a new game forgets the last game's check", valueOf(r, "cleared") === "nil", valueOf(r, "cleared"));
}

// c52-1: the old game's result banner, 2 s after its end, is not shown when a New game came first (effects off: the step banner)
{
  const r = run([q(`engineEffectsOff.Blue = true engineGameOverBanner({ winner = nil, players = {} }) return "ok"`, "banner"), { frames: 30 },
    q("engineGen = engineGen + 1 return 'new game'", "new game"), { frames: 400, mark: "later" }]);
  ok("c52-1 precondition: no errors", !r.errors.length, r.errors.join(" | "));
  const winsLine = (mark) => fxOf(r, mark).filter((l) => /THE GAME IS A DRAW/.test(l)).length;
  ok("c52-1 banner: the old game's 'wins the game' line is not drawn after a new game", winsLine("later") === 0 && winsLine("new game") === 0, fxOf(r, "later").slice(0, 3));
}

// c53-2: a num: button with no number picker behind it answers nothing
{
  const r = run([ask({ promptId: 9102, title: "Choose X", mode: "number", min: 0, max: 5 }), { frames: 5 },
    q(`engineNumber.Blue = nil engineRowMap.Blue = { btns = { "num:-1" } } __sent2 = {} local prev = engineSend engineSend = function(t, p) __sent2[#__sent2 + 1] = tostring(t) .. tostring(p and p.choice and table.concat(p.choice, ",")) return prev(t, p) end onMtgRowOpt(Player.Blue, "", "eng_rowopt_Blue_1") return table.concat(__sent2, ";")`, "pressed")]);
  ok("c53-2 precondition: no errors", !r.errors.length, r.errors.join(" | "));
  ok("c53-2 row: a stale num: button sends no answer", !/num:/.test(valueOf(r, "pressed") || ""), valueOf(r, "pressed"));
}

// c52-5: Settings names the table's sound switch for everyone, and a guest's press changes nothing
{
  const r = simulate({ save, seated: ["White", "Blue"], host: "White", steps: [...prefix,
    q(`engineBrowse.Blue = "settings" local before = engineSidePrompt("Blue").options[2].label engineSetSounds(Player.Blue, false) local after = engineSidePrompt("Blue").options[2].label return before .. "|" .. after .. "|" .. tostring(engineSoundsMuted)`, "guest")] });
  ok("c52-5 precondition: no errors", !r.errors.length, r.errors.join(" | "));
  ok("c52-5 settings: a guest's sounds line says the table's state and the host's, and stays", valueOf(r, "guest") === "Table sounds: on (the host's)|Table sounds: on (the host's)|false", valueOf(r, "guest"));
}

// c52-5 (second half): the host's Settings press flips the table's switch both ways (onMtgSnd passes the CURRENT state)
{
  const r = simulate({ save, seated: ["White", "Blue"], host: "White", steps: [...prefix,
    q(`onMtgSnd(Player.White, "", "eng_snd_White") local a = tostring(engineSoundsMuted) onMtgSnd(Player.White, "", "eng_snd_White") return a .. "|" .. tostring(engineSoundsMuted)`, "host")] });
  ok("c52-5 precondition (host press): no errors", !r.errors.length, r.errors.join(" | "));
  ok("c52-5 settings: the host's press mutes the table, the next one unmutes it", valueOf(r, "host") === "true|false", valueOf(r, "host"));
}

// c54-4 repair: an exact one-card pick that may be cancelled still says so in the corner hint
{
  const r = run([ask({ promptId: 9103, kind: "cards", title: "Choose a card", mode: "multi", min: 1, max: 1, cancel: true, options: [{ id: blueBf[0], label: "A" }, { id: blueBf[1], label: "B" }] }), { frames: 10 }]);
  ok("c54-4 precondition: no errors", !r.errors.length, r.errors.join(" | "));
  const text = JSON.stringify(r.steps.map((s) => s.fx || []));
  ok("c54-4 hint: an exact pick with Cancel still mentions Cancel", /Or Cancel/.test(text), text.slice(0, 300));
}

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
