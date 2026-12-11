// A second game in the same relay + node: the table plays game after game in one room. A game is played to its end
// (one seat concedes, the other gets "game over"), both seats leave, and two seats join again and start a new game.
// up1209 (upstream's rematch flow) left the room "Finished" after the game and refused the join ("Game has already
// started") until the relay's humanless cleanup, a minute later.
//   ENGINE_TAG=<tag> node C:/Users/bruhm/mtg-tts/tmp/slot.js node tests/test_engine_second_game.js   (default: deployed)
// Needs mtg-forge-node:<tag> and mtg-relay:<tag> (or ENGINE_RELAY=<tag>); the containers are removed at the end.
require("./no-live-ports");
const R = require("./golden/engine-run");

const TAG = process.env.ENGINE_TAG || "deployed";
let failed = 0;
const ok = (cond, what) => { if (!cond) failed++; console.log(`${cond ? "ok  " : "FAIL"} ${what}`); };

(async () => {
  const img = R.images(TAG);
  for (const i of [img.node, img.relay]) if (!R.imageExists(i)) { console.log(`FAIL no image ${i}`); process.exit(2); }
  const stack = await R.wireStack(img);
  try {
    const concede = { done: false };
    const first = await R.wireCase(stack, {
      name: "second-game/1", budget: 40,
      override: (p, gv, s) => {
        if (concede.done || s.slot !== "player-1" || p.input?.type !== "chooseAction") return null;
        concede.done = true;
        return { raw: { directive: { type: "concede" } }, reprompt: false };
      },
    }).catch((e) => ({ end: `crash: ${e.message}` }));
    ok(first.end === "game over", `game 1 is played to its end (end: ${first.end})`);
    const second = await R.wireCase(stack, { name: "second-game/2", budget: 8 }).catch((e) => ({ end: `crash: ${e.message}`, steps: [] }));
    // (a refused JoinRoom: the seat never sees itself in the room, and wireCase stops with "no room golden")
    const refused = [...(second.notes || []).filter((n) => /game_already_started/i.test(n)), ...(/no room/.test(second.end) ? [second.end] : [])];
    ok(!refused.length, `the relay lets the seats into the room again${refused.length ? `: ${refused[0]}` : ""}`);
    ok((second.steps || []).length >= 3 && !/never ready|crash|no prompt/.test(second.end), `game 2 starts and asks its questions (${(second.steps || []).length} steps, end: ${second.end})`);
  } finally { stack.down(); }
  console.log(failed ? `\n${failed} check(s) failed (${img.build})` : `\nsecond game in one room: ok (${img.build})`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log(`FAIL test_engine_second_game: ${e.stack}`); process.exit(2); });
