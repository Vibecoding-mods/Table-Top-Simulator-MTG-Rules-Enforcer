# Test notes: latency (SPEC.md §6)

All tests were run on 2026-10-17 on the host PC: HP Pavilion Gaming TG01, Ryzen 5 3500 (6 cores), Windows 11. The stack (relay, web client and Forge room) runs in Docker Desktop through WSL2, started from `stack/compose.yml`. Manabrew v3.56.1 images; Forge loads 35,237 cards.

Percentiles: p50 is the typical value; p95 means 95% of samples were faster.

## Before any test

```bash
cd stack
docker compose up -d
```

Docker Desktop must be running ("Engine running"). Virtualization (SVM) has to be enabled in the BIOS: Esc, then F10, then Advanced → System Options. The web client is at http://localhost:8080.

---

## Test 1: TTS ↔ bridge echo

**Question:** is TTS's External Editor API (localhost TCP, ports 39999/39998) fast enough to carry game traffic?

**How:**
- `bridge/echo-bridge.js` listens on 39998 and answers every `ping` with a `pong`.
- `tts/echo-test.lua` goes in the Global script. It sends 500 pings one after another and times each round trip with `os.clock`.

**Run:**
```bash
node bridge\echo-bridge.js
```
Then, in TTS: Modding → Scripting → Global, paste `tts/echo-test.lua`, click Save & Play, and type `echotest` in chat. You can add a count, as in `echotest 2000`.

**Result:**

| p50 | p95 | p99 | max |
|---|---|---|---|
| 10.4 ms | 12.8 ms | 13.7 ms | 17.0 ms |

- The chat timestamps agree: 500 round trips took about 5 s.
- The bridge accounts for about 2–3 ms of each round trip. The rest is TTS handling the message on its main thread, which takes about one frame.
- **Pass** (target < 30 ms). The External Editor API is the transport; the WebRequest fallback isn't needed.

**Gotchas:**
- The red "Error no save found" on Save & Play appears when the table was loaded from the Games menu instead of a save. It's harmless.
- Only one program can listen on port 39998. Close the VSCode/Atom TTS plugin while the bridge runs.

---

## Test 2: engine round trip

**Question:** how long from answering a prompt until the engine's next message reaches that seat?

**How:** `bridge/engine-test.js` connects to the relay as one seat in the `tts-commander` Forge room and auto-plays it:
- keeps its opening hand;
- plays lands;
- casts spells about 60% of the time;
- auto-pays mana;
- picks the first legal targets;
- attacks with everything and never blocks.

It writes a CSV with one row per response: `n, turn, prompt, reply, rtt_ms, engine_ms, emit_ms, bytes`. `engine_ms` is the engine host's own processing time; the relay hop is `rtt − engine_ms − emit_ms`.

**Options:**

| Option | Meaning |
|---|---|
| `--seats N` | total seats in the game |
| `--bots N` | Forge AI seats to request (default N−1) |
| `--turns N` | stop after this turn |
| `--minutes N` | time limit |
| `--deck <preset id>` | deck from `decks/` (ours) or `manabrew/public/preset_decks` (bridge/presets.js) |
| `--full` | old full-state mode |
| `--tag x` | adds a suffix to the CSV file name |

"Direct" replies are answers the engine acts on immediately (mana payment, targets, reveals). `chooseAction` samples are mostly priority passes.

### 2a: one client against Forge AI, full states (first run)
```bash
node engine-test.js --seats 2 --turns 6
node engine-test.js --seats 4 --turns 12
```

| Seats | Direct reply p50 / p95 | chooseAction p50 / p95 | Message size | Game |
|---|---|---|---|---|
| 2 | 13 / 33 ms | 26 / 45 ms | ~13 KB | 7 turns in 2.8 s, 0 rejections |
| 4 | 40 / 91 ms | 86 / 142 ms | ~20 KB | 13 turns in 13.5 s, 0 rejections |

At first I concluded that the relay hop dominated. **That was wrong** (see 2b): in full-state mode, the `engineMs` on states the relay expanded doesn't mean anything.

### 2b: change-only patches vs full states (4 seats, 3 Forge AI, 2 runs each)
```bash
node engine-test.js --seats 4 --turns 12          # patches (client_version 3.56.0)
node engine-test.js --seats 4 --turns 12 --full   # full states
```
The client announces `client_version` ≥ 3.17.0, so the relay sends it `stateDelta` patches. `bridge/state-delta.js` applies each patch and checks the result against the engine's FNV-1a fingerprint.

| | Patches | Full states |
|---|---|---|
| Message size, avg / max | ~2 KB / 8 KB | ~19 KB / 26 KB |
| Relay hop p50 | ~4 ms | up to 50–90 ms |
| Total, direct reply p50 | ~29 ms | ~30 ms |
| Total, chooseAction p50 | ~60 ms | ~55–63 ms |
| Correctness | 283 patches, 0 mismatches, 0 resyncs, apply ≈ 0.05 ms | — |

**Conclusions:**
- Patches remove the hop cost and make messages about 9× smaller.
- The remaining time is inside the engine host, and with Forge AI seats that includes the AI deciding on every priority pass.
- **Decision:** the bridge always uses patches.

Data: `latency-4p-delta-run1/2.csv`, `latency-4p-full-run1/2.csv`.

### 2c: four test clients, no AI (pure engine)
```bash
# four terminals, or in background; one per seat
node engine-test.js --seats 4 --bots 0 --turns 12 --deck neheb_minotaur_commander --tag client0
node engine-test.js --seats 4 --bots 0 --turns 12 --deck ashling_limitless_commander --tag client1
node engine-test.js --seats 4 --bots 0 --turns 12 --deck ramses_commander --tag client2
node engine-test.js --seats 4 --bots 0 --turns 12 --deck real_teval_commander --tag client3
```
One shared 12-turn game produced 500 responses. Each seat received 494 patches, with 0 mismatches and 0 resyncs. Messages averaged about 0.9 KB.

| | p50 | p95 | p99 | max |
|---|---|---|---|---|
| **Total** | **21.5 ms** | 91 ms | 162 ms | 359 ms |
| Engine (`engineMs`) | 14 ms | 83 ms | 159 ms | 353 ms |
| Relay hop | 4 ms | 16 ms | 37 ms | 94 ms |
| Direct replies only | 34 ms | 119 ms | — | 131 ms |

- **Slow tail:** 56 of the 500 samples took more than 60 ms of engine time, mostly after `chooseAction`, spread across all turns. These are probably spells resolving and turn-step processing.
- **CPU contention:** 4 Node clients and Docker were sharing 6 cores, which may add to the tail.
- **Conclusion:** the typical action takes about 22 ms (engine plus relay).

Data: `latency-engine-4p-client0..3.csv`.

---

## Combined estimate: 4 human players, click → update reaches TTS

| | Typical | p95 |
|---|---|---|
| TTS ↔ bridge hop (test 1) | ~10 ms | ~13 ms |
| Engine + relay (test 2c) | ~22 ms | ~91 ms |
| **Total before rendering** | **~32 ms** | **~105 ms** |

The target is < 150 ms including rendering. TTS rendering time hasn't been measured yet; that's test 3, which needs the board (M4).

## Bridge integration test (M3, headless)

```bash
node bridge/bridge.js --tts-in 48998 --tts-out 48999
node bridge/test-fake-tts.js
```

The fake TTS takes TTS's place on spare ports. It sends `hello`, then `start` with seat White plus 1 AI, and answers every prompt: first or second option, minimum picks, lowest number.

Result on 2026-10-17: 9 turns, 74–79 board views, and 72–78 prompts answered, including Mulligan ×4 and "Put 3 cards on the bottom". There were no engine rejections. At the end, `reset` restarts the Forge room.

## Engine on the group's table: live TTS test (M4 steps 2–3), 2026-10-17

Run by Claude through the bridge's **debug channel**, without a person at the keyboard. TTS was open with the engine-mode copy; seated: White (host).

- **Run Lua in the open game:** `tools/tts-exec.sh file.lua` posts to `http://127.0.0.1:48787/exec`. The reply carries the return value plus any TTS prints and errors (all of them are also written to `bridge/tts-console.log`).
- **Bridge view of the game:** `GET /state` shows each seat's board and its raw engine prompt.
- **Reload Global after a rebuild:** `node tools/tts-push-global.js`, the same "Save & Play" the VSCode plugin uses. Only Global is replaced. **Note:** this reloads the game, so anything spawned since the last save disappears.
- **Board summary:** `tools/tts-inspect.lua` lists engine cards per zone, the open prompt and the trackers.
- **Autoplay:** `node tools/tts-autoplay.js [steps] [stopTurn]` plays White by pressing the engine panel's buttons.

**Result:** the full flow works in real TTS.
1. A test deck was spawned in the Card Importer format (99 cards + commander).
2. `mtg ready` reported *"ready, 99 cards + commander Neheb"*.
3. `mtg start ai 1` started the game; engine mode switched on and the imported deck moved aside.
4. The 7-card hand landed in the TTS hand zone; both players got a library marker.
5. Commanders appeared next to their tax labels, and the mulligan prompt showed in the panel.
6. 8 turns played through the panel: lands played, Neheb cast from the command zone, Anaba Bodyguard cast, attack and block prompts answered.
7. **Board:** creatures in the front row of each playmat, lands in the back row, tapped cards turned 90°. The AI's graveyard filled up, and the stack card floated over the centre.
8. **Trackers:** life 37 and 39, commander tax 2 and 2, and 2 commander damage on White from Red, all following the engine. `Turns.turn_color` followed the active player.
9. `mtg reset` removed all engine cards and brought the imported deck back. It now also switches engine mode off.
10. No errors from the table's code during the game. All 4 console errors came from Claude's own debug commands.

**Bugs found and fixed during the run:**
1. **TTS only passes flat External Editor messages.** Nested tables sent from Lua are silently dropped; nested data from the bridge arrives as C# objects that Lua can't use. **Fix:** every message now carries its payload as a JSON string, `{ t, json }`, in both directions.
2. **Auto-pay looped forever.** After auto-paying, the mana sits in the pool and the engine waits for "pay from pool" (`canConfirmFromPool`), but the panel offered Auto-pay again. **Fix:** the bridge confirms automatically after an Auto-pay, and "Pay from mana pool" becomes the first button when the pool already covers the cost. Undo actions get readable labels.
3. **Played lands stayed in the hand.** TTS re-lays-out hand cards, so a smooth move never leaves the hand. **Fix:** cards leaving a hand jump out instantly.
4. **Test-setup only, not a code bug:** repeated commander spawns stacked into a deck on the command zone. Real play has one commander card there.

**Round 2, after the user's first look (screenshots, 2026-10-17).** The user reported:
- the deck and commander were floating;
- card pictures were missing;
- the panel was white and unreadable;
- the panel didn't match the cards in hand;
- cards could still be moved by hand.

Causes found through the debug channel, and their fixes:
1. **Pictures.** TTS can't load Scryfall's redirecting `named?format=image` links ("unsupported format UNKNOWN"). The imported deck's own pictures were also being missed, because the Card Importer stores images only on the **deck** (`CustomDeck` keyed by `CardID / 100`), not on each card.
   - **Fix:** `mtg ready` reads the deck's images.
   - **Fix:** any other card (AI decks, tokens) gets a direct `cards.scryfall.io/...jpg` link from Scryfall's card API. It's looked up in batches of 75 and cached in `bridge/image-cache.json`, and cards are redrawn when their picture arrives.
2. **Floating cards.** Cards were placed at the zone objects' height (y 2.4 for the library). **Fix:** every card now sits on the table surface (y 1.15).
3. **White panel.** TTS doesn't accept `rgba(10,12,16,0.9)` with 0–255 values. **Fix:** the panel uses hex colours.
4. **Hand mismatch.** The 7 imported cards the user had drawn before starting stayed in the TTS hand next to the engine's hand, and `mtg ready` didn't count them (the deck read as 92). **Fix:** `mtg ready` counts the hand too, and `mtg start` moves hand cards aside with the deck.
5. **Manual moves.** **Fix:** `onPlayerAction` refuses pick-up, flip, delete and the like on engine cards. Selecting, and rearranging your own hand, are still allowed. A card dropped elsewhere snaps back.
6. **Dice-roll prompt showed raw JSON.** **Fix:** it now shows "White: 19 (goes first)".

**Re-tested in TTS** with a deck in the real importer format (images on the deck only, 7 cards already in hand):
- `mtg ready` reported 99 + commander.
- The hand showed only the engine's 7 cards, all with pictures loaded and no image errors.
- The library and commander sit on the table.
- The action block refused pick-up, flip and delete, and allowed select and own-hand pick-up.
- 8 turns of play completed, and the graveyard stacked correctly.

## Bug hunt: automated games in TTS (2026-10-17)

**Tools:**
- `tools/tts-run-game.sh <presetDeck> <stopTurn> <aiCount>` runs one full game: reset, deal the deck in the real importer format to White (7 in hand, commander on the zone), `mtg ready`, `mtg start ai N`, autoplay, then reset and clean up.
- `tools/tts-autoplay2.js` plays like a person. It drags lands and spells onto the battlefield, drags discards to the graveyard, and presses End turn about a third of the time. Everything else goes through the panel.
- `tools/tts-check.lua` runs after every action and compares every zone the engine reports with the objects in TTS: missing, wrong place, wrong tap state, duplicates, leftovers, life trackers.
- `tools/tts-summarize.js` prints a game's report.
- Test cards carry `GMNotes = "testcard"`, and `tools/tts-cleanup-test.lua` removes only those.

| Game | Deck vs | Turns | Result |
|---|---|---|---|
| 1 | Neheb vs 1 AI | 13 | Duplicates and leftovers from the very first check. **Cause:** a Global reload (Save & Play, also loading a save or reloading scripts) keeps all objects but forgets which cards the renderer drew. The previous game's cards stayed as orphans. |
| 3 | Neheb vs 1 AI | 10 | Clean, except a dragged land didn't rotate when tapped. **Cause:** a dropped card rests lower than the planned height, so every redraw started a small move that cancelled the rotation. |
| 4 | Ramses vs 1 AI | 12+ | Stuck: auto-pay for Beseech the Queen ({2/B}{2/B}{2/B}) looped. Forge didn't allow confirming from the pool even with 5 mana floating (an engine quirk with hybrid generic costs). |
| 4 (rerun) | Ramses vs 1 AI | 15 | **Clean**: 7 drags, 20 decisions, no problems, no errors |
| 5 | Teval vs 2 AI (3 players) | 17 | **Clean**, apart from one card caught mid-slide into the graveyard (a checker timing issue). Draw counts were correct for every White turn. |
| Undo test | — | — | A stray copy of a hand card plus a deleted hand card (what Ctrl+Z does) was repaired automatically. |

**Fixes from the bug hunt and the user's round-3 feedback:**
1. **Reload survival.** Starting or resetting a game sweeps every engine card off the table, tracked or not. A reload sweeps leftovers too. The positions of moved-aside decks and hands are saved with the game (`onSave` → `Global.script_state`) and put back after a reload. The bridge redraws a still-running game when the table says hello.
2. **Undo / copy / paste.** Engine cards the renderer didn't make are removed. A deleted engine card triggers a redraw from the engine.
3. **Tap rotation.** Cards are only moved when they're off in x/z (or more than 0.4 off in height). Rotation is updated separately. Positions you arrange are stored at table height.
4. **Auto-pay loop.** Once Auto-pay has failed for a spell, it isn't offered again; the panel says "Auto-pay couldn't finish this payment. Tap other sources, undo some taps, or Cancel."
5. **Round-3 feedback:**
   - End turn button in the panel: passes until the turn number changes, but blocks and targets still stop you.
   - The status line shows each player's own turn number ("White's 5th turn (game turn 10)"); Forge counts turns across all players.
   - Mana abilities removed from the priority panel.
   - "Into your hand: …" message.
   - The commander sits on the command-zone slot itself.

**Mistake during testing (owned):** an earlier test clean-up deleted every card found under the table. After a reload, that included the user's moved-aside Thantis commander from their open session. The user's 99-card deck was found and put back. Since then, clean-up only touches cards marked as test cards.

**Known engine quirks:**
- Hybrid generic costs ({2/B}) sometimes can't be confirmed from the pool. Workaround: Cancel, then tap specific sources.
- The engine sends its game log only to spectators, so there's no game log in chat yet.

**Not checked yet (needs eyes or a second player):**
- how it actually looks: card images, which way the cards face, the panel layout;
- hand privacy against another seated player;
- 4 human players.

## Phase 2 gestures: live TTS test (2026-10-18)
These were real table actions fired through `onPlayerAction` over the debug channel: White against 1 Forge AI, Neheb deck.
- **Tap to pay:** Lightning Visionary {1}{R} and Blades of Velis Vel paid by Q/E on two Mountains. The cards turned 270° and, after the fix, the payment finished by itself.
- **Undo:** Heated Debate {2}{R}. Tapping a Mountain, then turning it back, restored the `tap:` option and the card's rotation (180°).
- **Attack by tapping:** Q on Lightning Visionary selected it as an attacker; Confirm declared the attack.
- **Click to target:** Tainted Strike on our own creature, and Heated Debate on the AI's Ashling. The click went straight to payment after the auto-answer fix.
- **Block by clicking:** Neheb, then the attacking Cavalier of Dawn, selected the right blocker|attacker pair. Neheb died and the commander-return prompt followed.
- **Engine abort found:** an empty Confirm on a "choose 1" (Rottenmouth Viper) gave `IllegalArgumentException: selected option total out of range: 0`, and Forge aborted the game. The test driver caused it, but the same path was reachable. Now guarded in Lua and the bridge.
- **Not testable over the debug channel:** right-click menus (TTS has no API to open one). A human needs to try them.

## Stutter measurement (2026-10-18)
Measured with `engineProfile`: per-handler call counts and average and max times. Neheb test deck against 1 AI, 8 turns.
| | onExternalMessage avg | max | engineRender avg |
|---|---|---|---|
| Full board every update | 73.4 ms | 361 ms | 9.2 ms |
| Card details sent once | 35.5 ms | 251 ms | 9.9 ms |
| + defaults dropped, queue merged | 21.4 ms | 215 ms | 11.0 ms |
Board messages now average about 1.6 KB (bridge `/stats`). The remaining spikes are spawns: new cards and rebuilt piles.

## Still to test
- **Test 3:** how long TTS takes to move and spawn objects for a large board, measured in TTS.
- **5–8 players:** `SEATS=6 docker compose up -d`, then `engine-test.js --seats 6`.
- **WebRequest fallback** (test 4): only needed if the External Editor API causes problems.
- **CPU contention:** rerun 2c with the clients on another machine to separate it from engine cost.

## Golden masters and rule checks (2026-10-20, jr-programmer-suite)

| What | Run | Covers |
|---|---|---|
| Bridge behaviour | `node tests/test_bridge_golden.js` | about 1,150 scenarios (1149 on 2026-12-08; a lower count means cases were lost): every prompt type and answer, gestures, board messages, reload, Scryfall up/down/busy. Network, disk, clock and timers are faked (`tests/bridge-harness.js`). Re-record with `node tools/capture_bridge_golden.js` only for a deliberate behaviour change. |
| Bridge promises | `node tests/test_bridge_claims.js` | hidden hands never sent or logged, outbox merge keeps card details, one-pick answers, one cache writer, debug port refuses browsers |
| Turn timer (table) | `node tests/test_table_turn_timer.js` (gate) | the phase bar's clocks (m:ss, colours, the last minute's red and white flicker, a quick clock red from 0:10), the vote pop-up, More time's button, list and request (none on a stack hold, the clock's `hold` entry, and a low responder beside it still gets it); the bridge side is in the golden master ("turn timer: ...") and test_bridge_claims.js (the stack hold: one placement per look, 55 s at most, a new chain at 30 s, given back during a hold, marked `hold` in the clock the table gets) |
| Companion update note | `node tests/test_bridge_companion_note.js`, `node tests/test_table_companion_note.js` (gates) | bridge: POST /companion-update checked (tag or null, five lines of 120 characters), told only with no game on (a game being set up counts as on), on arrival, hello and each game end, once per tag per connection, never twice in 10 minutes, null clears it, browsers refused; table: shown to the host only |
| Table script | `node tests/test_table_golden.js` | rebuilds the Global script from the sources and replays two recorded games (4-player and 1v1 with clicks) on fengari with a fake TTS (`tests/lua/tts-sim.lua`); ~35 s. Re-record: `node tools/capture_table_golden.js` |
| Table fixes the games don't reach | `node tests/test_table_claims.js` | number questions above 59, crash barrier, select+pickup clicks, one-pause reset, game state forgotten at reset, enchanted tokens not grouped (each check shown to fail on the old script) |
| Mairsil hand test: answers and panels (table) | `node tests/test_table_mairsil_answers.js` | docs/archive/HAND-TEST-MAIRSIL.md 16, 14, 13, 10, 4 on the fake TTS with the live prompts: a line picked in the Engine panel's list answers an exact pick at that click (Reanimate's target, Volrath's Shapeshifter's discard cost), a pick of several still waits for Done; a full exact pick left open turns the corner's "1 of 1 chosen" into a Done that sends it, nothing picked still only counts; the search box is emptied for the next question; graveyard targets partly in a pile with more pictures than the card row holds open the Engine panel and say so (none in a pile: the panel stays shut); a card choice partly in a pile hints both ways and only the pile's cards are drag-out choices, all in a pile hints as before |
| Mairsil hand test: answers (bridge) | `node tests/test_bridge_mairsil_answers.js` | Mairsil's cage choice from the hand and a graveyard: only the graveyard card is a pile choice (sent to the table), the text says both ways, a drag out of the pile answers it; hand only: no pile choice. Reanimate's pick reaches Forge as its target, only `__cancel` cancels |
| A card's other side | `node tests/test_card_other_side.js` | a two-faced card's other face and name sent in a hand too, the side each way plays, a drag plays the side shown or says it can't; on the fake TTS: two states only in a hand (the plain back behind both), one state on the battlefield and in the command zone (its back the other face; flipped, it plays that side; a hand card cast, or an older two-state object, is replaced by a one-state one), the object kept when a player turns it, the side sent with the drop, the right-click list's order; every Forge layout from Scryfall's real cards (modal, transform with MTMtE and Disturb and a battle, meld, flip, split, fuse, aftermath, Room, adventure, omen, prepare with its spell copy, specialize, prototype; a classic card a prepare spell copies, Lightning Bolt, kept without an other side): the other side's picture, name and hover text, the deck's picture for a one-picture card's face name asked of Scryfall once, the side of each way (docs/card-other-side-spec.md, the layouts table). `OTHER_SIDE_BRIDGE_ONLY=1` runs the bridge's checks alone |
| A transformed card stays visible | `node tests/test_table_transform_swap.js` | on the fake TTS: a two-faced commander cast, transformed (the old object hidden at once with no badge, removed only ~2 s after the new one arrives, not in the frame it arrives: live Neo Exdeath drew as nothing), rewound within the turn (same object), rewound to before the transform and to before the cast (back in the command zone, one visible object), transformed again after the rewinds; no label on any object but the card's visible one |
| Foreign printings, non-ASCII names | `node tests/test_foreign_names.js` | a deck's foreign printings get their English names from Scryfall (fake): by the printing id in the picture link, else a search on the printed name; asked once (`bridge/foreign-names.json`), the deck checked again, the translations said; no network keeps the old message; a name that arrives as UTF-8 bytes one character each is read as UTF-8 on both ports, and goes back to TTS encoded once |
| Players' own card art | `node tests/test_bridge_custom_art.js` | a deck line's `#https://...` picture: the link checks (https, png/jpg/jpeg/webp, 500 characters, no quotes or spaces), one picture per name per owner (the first link; basics mix), a bad link falls back, the `mtg ready` lines, every zone, the known-owner rule, the host's `mtg art off/on` and the resume file (docs/custom-art-spec.md) |
| Engine and table map | `node tests/test_table_map.js` (`--gaps` lists them) | every fact Forge sends about a card or a player, every zone and every gesture is in `bridge/table-map.js`: shown, a named gap, or why not; every key and check it names still exists |
| Mechanics by the rules | `sh tools/live-check.sh <node tag>` | real engine, no TTS: expected results written from the Comprehensive Rules (`tests/live_phasing_check.js`: phasing, then a rewind agreed with a question open) |
| Question types | `node tests/test_table_kind_relation.js` | relation: the recorded games with and without the bridge's `kind` on each question make the table do exactly the same (no recorded answer needed) |
| Full games without TTS | `node tests/lua/headless-tts.js --save <save> --seated White` + `node bridge/bridge.js --tts-in 39988 --tts-out 39989 --debug-port 48788`, then `BRIDGE_PORT=48788 BRIDGE_LOG=tmp/bridge2.log bash tools/run-coverage.sh 25 <decks>` | the real table script on fengari behind the External Editor API; real Forge games played by the autoplay driver and checked by tts-check, no TTS window. Uses the Forge room, so not while a real game runs. |
| Hand-play sweep | `bash tools/handplay-sweep.sh [stopTurn=30]` → `tmp/handplay/report.md` | the same headless setup, but `tools/handplay.js` plays with the table's gestures instead of the panel (drag lands/spells/discards, Q/E for mana, {T} abilities and paying, click attackers + life counter, blockers + attacker, targets, cards) and checks after each gesture that the engine did what it meant. 24 decks of 40 (`tools/make-handplay-decks.js`): 2 everyday-mechanics decks against an attacking AI (`decks/ai_handplay_rats.json`), then every keyword in `tmp/kwdecks/keyword-cards.json` (15 per deck) against the passive AI. Blind to TTS's own mouse handling and physics (scripted gestures call the table's handlers directly). Uses the Forge room. |
| Question audit | `node tools/question-audit.js tmp/tts-stream-headless.jsonl <sinceMs> tmp/sweep-decks.txt > tmp/question-audit.md` | every question a sweep asked, per deck, with wording that has meant a bug before flagged (a bare "choose a card", "Use X?", Forge's own marks, empty or repeated labels). A review list, not a test: the card's own question ("Choose one —" on a modal spell, "choose a creature type") is flagged too and is fine. 22-deck sweep 2026-10-28: 61 flagged kinds, fixed generally in `purposeOf` and the optional-cost wording (bridge scenarios "purpose: ..."). |
| DeckCheck links | `node tests/test_deckcheck.js` (gate) | `tools/deckcheck.lua` on fengari with TTS's JSON and pattern limits: every link kind and variant, links rejected (other hosts, `/app/home`, an empty id), the `/deck` response to spawn entries (partner commanders first, quantities, merges, a non-Commander deck's null bracket, an empty mainboard, missing boards and fields), every error status, the web status, the 250-card cap, the decklist for rikrassen's importer (commanders under `Commander`, printings only when plain, a line break in a name can't add a line), the GM-notes tag and the label; no goto, no TTS calls, no bare locals in for-in bodies. The fixture is hand-made, never a recorded response (docs/deckcheck-spec.md). Live API drift, by hand only: `node tools/deckcheck-smoke.js <link>` (one request, nothing saved) |
| Mairsil hand test: placement and look | `node tests/test_bridge_mairsil_look.js`, `node tests/test_table_mairsil_look.js` (gates) | bridge: static goad (an Impetus aura or Mark of the Rani goads its creature by its controller, a Mocking Doppelganger copy goads the others of its name, one that copied nothing goads nothing), a caged card lies under a Mairsil that has its abilities now and says who has them. Table (fake TTS): an aura on another player's creature lies with that creature and stays its controller's card, two or three linked cards side by side under their host, a caged card no permanent lies over goes beside the exile pile, a click on a status box chooses the card, a long corner label wraps to two lines (cut at a word, the whole in the tooltip). Bugs 25, 9, 5, 6, 1, 26 of docs/archive/HAND-TEST-MAIRSIL.md |
| Tie offer after a no | `node tests/test_table_tie_offer.js` (gate) | the "12 tie:" checks: an open offer keeps its full pop-up; after a no it is a one-line strip under the turn bar that clears the centre question's title, with a close button that hides it for that player only and says the words in their chat; `mtg tie` alone says them again; a new offer shows to everyone (bug 12) |
| DeckCheck on the table | `node tests/test_table_deckcheck.js` (gate) | the Card Importer's engine-copy script alone on the fake TTS (`tests/lua/importer-run.js`), its web answered from the hand-made fixture: a `deckcheck.co` link makes ONE request to the `/deck` endpoint by id, spawns the deck commanders first under DeckCheck's name with the tag in its GM notes; every link kind; every error status, the status read from an `HTTP/1.1 403` error, no answer, a non-deck `deckcheck.co` link (no request), a 200 that isn't JSON and an oversized answer, each said in plain words with nothing spawned; Moxfield and Archidekt brackets (docs/bracket-links-spec.md): a Moxfield link makes ONE request to the v3 endpoint with the importer's headers, spawns from v3 (no sideboard) with the bracket tag (owner's and estimate, estimate only, brackets turned off); v3 404, no answer, no boards, boards with no cards, not JSON or over 250 cards falls back to the importer's own v2 reader (no tag), both failing says the importer's own words; an Archidekt link makes the same two requests as before and tags the deck from `/small/` (a bracket, null, `/small/` failing: no tag, deck still spawns); the 6-player table's importer (6.4, built from the host's Workshop file when present, else SKIP said) asks Archidekt `/small/` first then `/cards/` (and still `/cards/` when `/small/` fails), and reads Moxfield v3 with its v2 fallback; a doctored copy whose 6.4 Archidekt request patches at one end only gets no bracket code and the build says FAIL. Then Global: the bracket and threat label beside each seated player's commander zones (where real TTS draws it, x mirrored), only for a tagged deck, only in engine mode, kept in 2HG (each seat its own), back after its buttons are wiped, hidden while a game runs, back after NEW GAME; a Moxfield or Archidekt bracket tag gets its own words and hover text in the same spot, nothing when brackets are turned off, DeckCheck's label wins and is unchanged, a changed tag redraws; the PC bracket (docs/bracket-engine-spec.md §5): the decks sent carry the site's bracket, the deck report's `brackets` add `| PC 4 !` after the site's label or `PC 2 or lower` alone, only on a READY deck, in the same spot, the hover text the site's then the reasons, ASCII only, gone when no longer READY or sent no data; `mtg bracket` says every READY deck's to the one who asked, or how to get one |
| Moxfield and Archidekt brackets | `node tests/test_bracket_links.js` (gate) | `tools/bracket-links.lua` after `tools/deckcheck.lua` on fengari with TTS's JSON and pattern limits: Moxfield link ids (variants, rejects, long junk), the Moxfield v3 and Archidekt `/small/` answers to bracket info (owner's, estimate, ignoreBrackets, null, out of range, floats), the tag and reading it back, every label, the hover text per site, `deckLinkLabel` (DeckCheck first), the v3 board entries (commanders first, no side/maybe board, the 250-card cap); for the PC bracket: `deckLinkSite` (the site's number sent to the bridge: Moxfield's owner's else its estimate, DeckCheck first, none when unset or off), `bracketPcLabel` / `bracketPcTip` (after the site's, alone, none), `bracketAscii`, no "nothing is estimated" in the hover; no goto, no TTS calls, no main-chunk locals, plain finds only, no bare locals in for-in bodies. Every answer hand-made (docs/bracket-links-spec.md) |
| Local Commander bracket (engine) | `node tests/test_bracket_engine.js` (gate) | `bridge/bracket-engine.js` on a hand-made index and `bridge/bracket-data.js` on hand-made bulk files: every rule on both sides of its boundary (Game Changers, mass land denial, the extra-turn house rules, two-card combos by speed, banned), the Spellbook ladder's rungs, commanders known and unknown, name resolution (faces, split cards, accents), the relations (adding a card never lowers it, removing a flagged one never raises it), the streaming parsers, the index build and the refresh rules (fresh, retry, lock, a short download keeps the last good index); with the host's real index (LIVE=0 skips), a few repo decks and their timing (docs/bracket-engine-spec.md). Break-it: `node tools/mutate-bracket-engine.js` |
| PC bracket on the table (bridge) | `node tests/test_bracket_local.js` (gate) | `bridge/bracket-local.js` on a hand-made index: the label's PC part (`PC 2 or lower`, `PC 3`, `PC 4`, `PC not legal`), the ready line, the hover text (reasons highest first, warnings `! `, 8 lines then "and N more", the data date), ASCII only (the ready line and the alarm too); the data folder outside the repo; the flag matrix (below the floor, 2+ apart, one above normal, no site, a broken site); the alarm said once per colour and disagreement; no index (never started, empty folder): none. The refresh: not before start, never while a game runs, one at a time, logged; the worker thread (bridge/bracket-worker.js) on a temp folder with fresh data (nothing downloaded), stopped by a game start (its own lock and .tmp removed, another process's kept) or the time limit. The bridge through the harness: no index = the deck report and ready line as before; the deck report's `brackets`, `readyDecks[c].bracket`, the ready line, the alarm to everyone after it and only once, none for a deck not READY, Duel Commander or Standard, one for the Commander format, a bracket that throws never stops a READY (docs/bracket-engine-spec.md §5). Break-it: `node tools/mutate-bracket-local.js` (49 mutations on copies over the bridge files, bracket-links.lua and the built Global, run through this test, test_bracket_links, test_bridge_claims, test_table_deckcheck and test_table_turn_timer; 49/49 caught 2026-12-09) |
| Scryfall asks with a named User-Agent | `node tests/test_table_scryfall_agent.js` (gate) | on a save built from the current sources (tools/make-engine-copy.js 7b): Global and the "get deck data" tool have no `WebRequest.get` left, each ask the Workshop table made with it is a `scryfallGet`, defined once per script; `scryfallGet` run on fengari asks with GET and a named User-Agent (not TTS's UnityPlayer one) and hands the answer on; each of Global's Scryfall picture reads, run as built, gives the `img.klrmngr.com` link without its query and leaves another host alone. Needs the Workshop table file (as every table build). Not seen: Scryfall's live answer to that User-Agent |
| No raw Scryfall picture link in a built table | `node tests/test_table_scryfall_links.js` (gate) | the 4-player table built from the current sources and the 6-player one (built by make-engine-copy.js when its Workshop file is there, else SKIP): every string in Global and in every object at any depth (bags' contents, alternate states, scripts, script states and the JSON inside them, CustomDeck links) has no Scryfall picture host (cards.scryfall.io, c1-c9 / img.scryfall.com) and no `api.scryfall.com ... format=image`, except as a proxy's `?url=` (wsrv.nl, engineUiImage); a script naming Scryfall's API makes no `WebRequest.get/post/put`. Each hit fails by object name, GUID and field. Self-check first: four links planted in a copy of the built table (a bag's card's script-state `image_uris.large`, an old c1 host in a CustomDeck, an API picture ask in an alternate state's script, Global) are each found by name, an unnamed API ask is found, and a Lua pattern, a proxy query, a scryfall.com page and klrmngr are not; the Workshop table's own dungeon and plane token lists are reached (its token pictures are klrmngr already). Break-it 2026-12-09: 8 mutations (the wsrv proxy swapped for a raw Scryfall link, Global's search ask left a `WebRequest.get`, the 7b patch dropped (the build itself fails), the search skipping JSON / contained objects / alternate states, a proxy counted as raw, the asks check off), 8/8 caught. Curl 2026-12-09: cards.scryfall.io and api.scryfall.com 400 to a UnityPlayer User-Agent, 200 to a named one; the same pictures on img.klrmngr.com and through wsrv.nl 200 to both |
| Auto-resolve list under its button | `node tests/test_table_autolist_spot.js` (gate) | the shared `eng_autolist`'s x equals the Auto-resolve button's x as the test works it out from the built dock XML (start, spacing, each button's width, a class's attributes included) and the buttons showing now: 404 with Undo hidden, 464 once it shows; an open list follows Undo coming and going, a list opened with Undo showing opens at 464, Taxes widening (right of it) doesn't move it, panels rebuilt with the list open put it back under the button. Break-it 2026-12-09: 8 mutations of engineAutoListDraw / engineDockX / engineRewindUpdate / the rebuild order (fixed x 404, no redraw after Undo, hidden buttons counted, Undo's width 0, no gap, the width last set ignored, measured to Fix, the rewind UI redrawn before the tabs after a rebuild), 7 caught; the one left (the width last set ignored) can't show today, since no button before Auto-resolve changes width, and this test reads the real widths so it would catch one that does. Not seen: real TTS (the fake TTS keeps no layout) |
| DeckCheck in rikrassen's importer | `node tests/test_table_rik_deckcheck.js` (gate) | rikrassen's importer (ddf5de), its engine-copy script alone on the fake TTS (`tests/lua/rik-run.js`), its real `M.deck` called with `WebRequest` stubbed and the hand-made fixture as the answer: a `deckcheck.co` link makes ONE GET to the `/deck` endpoint by id, then ONE POST to `/build` with no url and the deck as a decklist (`Commander` part first, then `Deck`, each line count, name and printing), the hand and settings kept; a deck with no commander has the `Deck` part only; 404, 403, 429, 500, no answer, a non-deck `deckcheck.co` link (no GET), a 200 that isn't JSON and an oversized answer are each said in plain words with nothing posted and the window kept open; no seat: no GET; a Moxfield link and a pasted list go to the server unchanged; the Deck tab names deckcheck.co; `importerScripts` (tools/patch-save.js) gives a save's rikrassen importer the built script |
| Lua static scan | `node tools/lua-scan.js` | names used before a later top-level `local` (they resolve to nil globals) |
| Commander rules | `bash tools/rules-check.sh tax`, `bash tools/rules-check.sh cmddmg`, `node bridge/priority-check.js` | tax, 21 commander damage, command-zone choice, turn order after elimination, 4-player priority (needs the Docker stack; restarts the Forge room) |
| Situational keywords | `bash tools/rules-check.sh keywords` (`KW_ONLY=Fuse,Spree` to narrow) | casts Aftermath, Fuse, Enrage, Fight and Spree on purpose (deck `decks/test_rules_keywords.json`); an action the engine undoes 3 times in a turn is dropped |
| Rewind (M4.5) | `bash tools/rules-check.sh rewind` | at turn 8 asks for the turn-6 upkeep checkpoint; checks turn, step, life, commander casts and every zone match what they were |
| Concede (M4.6) | `bash tools/rules-check.sh concede` | concedes at turn 4; the player is marked conceded and the other player wins |
| 5–8 seats (M6) | `SEATS=6 docker compose -f stack/compose.yml up -d forge-room`, then `node bridge/engine-test.js --seats 6 --turns 12` | the engine runs a 6-seat game (set SEATS=4 back afterwards) |
| Mairsil hand test, text and log (bridge) | `node tests/test_bridge_mairsil_text.js` | docs/archive/HAND-TEST-MAIRSIL.md bugs 2, 8, 11, 17, 19, 22, 24, 27, 29, 30, 33, each check named by its number: a two-way "may" (Pestermite's tap or untap) asked as using the ability, then Tap / Untap; a token's trigger past the comma in its name; a card exiled by what became its copy said once; name lists joined with "; " when a name has a comma; Disrupt Decorum's goad and Insurrection's control (and its end, by what ended) one line each, by count; a cast spell's "(nothing)" stack text by its own words; a copy's choice label with the card it is; Forge's object numbers out of titles; Deadpool's swap as it enters logged and named on the card; Fact or Fiction's piles by their cards; Cryptic Command's tap-all and a spell's new controller on the stack logged; "Pay Reveal ..." asked as the reveal |
| Mairsil hand test, text (table) | `node tests/test_table_mairsil_text.js` | on the fake TTS: another player's card the open question offers answers without "You can only touch your own cards" (one it doesn't offer still says it, bug 3); the Engine panel's status line names the turn and priority as the top bar does, "AI 1's 4th turn" (bug 23) |
| Grading the tests | `node tools/mutate-bridge.js`, `node tools/mutate-table.js` | applies plausible careless edits to copies and reports how many the tests miss (bridge: 22 edits, 1 equivalent escape). mutate-table.js (162 edits of the built Global, graded by the table golden, then tests/test_table_golden_gaps.js): 2026-11-24 golden alone 8 escaped of 162 (4.9%, SOUND), 3 of them equivalent programs (replaced with live edits), the 5 real ones (and the replacement long-rows edit) closed in test_table_golden_gaps.js, each re-run caught by name: golden + gaps 0 of 162. It refuses to run when an edit no longer applies (exit 2, `--check` for the preflight alone; gate test_mutate_table_anchors). Run it under one slot: `node tmp/slot.js node tools/mutate-table.js` |
| The fake TTS against real TTS | `node tests/test_tts_sim_contract.js` | named checks for each real-TTS behaviour the fake once missed: zone and tile buttons drawn x-mirrored (`__sim.buttonDrawnAt`), a see-through button hiding its label and UI.setValue ignored on a Button (both errors in every run-sim test), MoonSharp's error(table) as a string and select("#") of nothing as 1 (emulated), pattern too complex (emulated, tests/lua/moonsharp-patterns.js), loop locals and goto (refused statically) |

Limits: the table run is Lua 5.3 (fengari), not TTS's MoonSharp; physics, other objects' scripts and rendering are not
modelled. The bridge fakes are inferred from recorded engine messages, not the relay's specification.

### Engine golden master (2026-12-10)

A characterization test of the whole engine (Forge + forge-harness + the Rust node + the relay) as the table sees it,
to prove a new engine build plays exactly like the deployed one. Not a deploy gate (yet).

| What | Run |
|---|---|
| Compare a build | `ENGINE_TAG=<tag> node tmp/slot.js node tests/test_engine_golden.js` (`deployed` by default: the images `stack/deployed.json` names). `--layer java\|wire`, `ENGINE_CASES=<regex>`, `ENGINE_FAIL_FAST=1`, `ENGINE_DIFF_LINES=n`, `ENGINE_RETRIES=n` (re-runs of a differing case, default 2; 0 for a build expected to differ), `ENGINE_SAVE=<file>` (every record as run, to read a difference whole), `ENGINE_WIRE_FRESH=1` (a new relay + node per wire case: up1209's room stays "Game has already started" after a game, so only its first wire case runs otherwise). Fails by case name at the first differing step, with the changed fields (`path: want -> got`) |
| Re-capture | `node tmp/slot.js node tools/capture-engine-golden.js [--tag <tag>] [--layer java\|wire\|all] [--only <text>] [--strict]`, only after a deliberate behaviour change. Runs everything twice on fresh containers, the java cases the second time in reverse order; a case whose two runs differ is left out and named in `tests/golden/engine/meta.json` `unstable` (`--strict`: nothing written) |
| Grade it | `node tmp/slot.js node tools/mutate-engine-golden.js` (22 careless edits of forge-harness on copies, see docs/engine-changes.md) |

Images a tag needs: `mtg-harness-test:<tag>` (`docker build --target java-builder -f manabrew-rs/crates/self-hosted-node/Dockerfile -t mtg-harness-test:<tag> <tree>`) for the java layer, `mtg-forge-node:<tag>` and `mtg-relay:<tag>` (or `ENGINE_RELAY=<relay tag>`) for the wire layer. Everything runs in the test's own containers (`mtg-golden-*`, own network, free ports); the user's stack is never touched.

Two layers, in `tests/golden/engine/` (JSON lines, a game per file, scenarios by family):

- **java** (`tests/golden/engine-run.js` + `engine/checks/HeadlessGameServer.java` in the harness image): every debug
  scenario in `scenarios/` (translated to its `apply_state` by the bridge's own `mtg debug` path, on the scenario's
  table: 2HG for team-block-live, Archenemy for live-archenemy, planes for the planechase ones), 11 seeded games
  (2p Commander x3, 4p Commander, 2HG, 2v2 teams, Archenemy, Planechase, Standard x2, a passive-AI seat), edge cases
  (refused starts, an empty deck, a one-card deck drawing out, garbage / wrong-type / unknown-id / empty answers, an
  unknown directive, concede of another (as itself and of a third seat) and of self, bad, mixed and op-less
  `apply_state`, `apply_state` off priority and on a full stack) and patch rules (extra turns, attack tax, seven trample
  assignments incl. over a planeswalker, a shield counter, a damaged blocker, more than lethal and a short total, Perch
  Protection, autopay of hybrid X, commander tax, the Polyraptor loop, rewind with a restore vote, tie vote, snapshot
  recording off, first player and opening cards, commander damage to lose and of 1, a mulligan per seat, Archenemy's default 80 life, planes pooled when a seat
  brings none). Each step records the question (as the
  change from that seat's last one), the state the deciding seat sees (as the change from its last view: zones, life,
  counters, stack, phase, combat, mana, marks, the patch's fields), the answer and the engine's reply. Answers come
  from one fixed policy (keep unless a case says mulligan, autopay and cancel the third payment prompt, play the first land, cast the first spell, attack with everything, block one-to-one,
  assign lethal then the rest). Seeded: the harness's start takes `seed` (CountingRandom, Planechase's own Random). Forge's id
  counters are not reset when another game was open and the stack's never are, so card ids (and the "(N)" in Forge's
  text) and stack/effect ids are numbered per case by first appearance. A compare re-runs a differing case up to twice
  before failing it (a wall-clock budget under load can change a step; a behaviour change differs every time).
- **wire** (a private relay + node pair): two seats over the real WebSocket protocol, mono-land decks, a setup by the
  `ApplyState` directive, garbage, wrong prompt type, an unknown directive, concede, resync and reconnect. The hosted
  game's seed is `rand::random()` in the Rust host (no hook), so this layer names cards by their names, groups a
  zone's cards by what they show and sorts the lists the engine orders by id: it sees what the relay and node carry
  and drop, not which copy of a card is which.

What it cannot see: Forge AI seats (their time budgets make them nondeterministic; one passive-AI seat only),
concurrency and real network latency, the GraalVM native image (the java layer runs the JVM jar of the same tree;
the wire layer runs the native node), cards no case plays, the bridge's own translation (scenario ops come from the
bridge at capture time; a bridge change can change them), table-side rules (Bo3, custom bans, the turn timer), and
the hosted game's shuffle on the wire, and spells the policy gave up on (when autopay only fills the pool, the policy
cancels on the third payment prompt unless the case sets `ctx.confirmPool`, so check a new case's record shows its
spell resolving). Runtime and coverage numbers are in `tests/golden/engine/meta.json`.

### Which end of an order list is which (2026-10-22, headless against Forge)

- **Cards put back on the library** (`reorder`, Ponder / Mirri's Guile / Sensei's Top): the LAST id in `orderedIds`
  ends on top. Headless game, deck lib-01: Ponder offered Abundance, Command Tower, Swamp; the bot kept that order and
  declined the shuffle; Ponder then drew Swamp and the next draw was Command Tower. The bridge shows these top first
  and sends the list turned round.
- **Triggers** ("Order triggered abilities"): the first id resolves first, as Manabrew's own client says ("Leftmost
  resolves first") and as Forge's `orderAndPlaySimultaneousSa` adds them to the stack last-to-first.
- **Scry** (`scryDecision`, the `libraryTop` list): the FIRST id ends on top, unlike `reorder`. Headless deck scry-01: Augury Owl scried Island, Omen of the Sea, Island, all kept on top in that order; the next draw was that first Island.
- The bot (`tools/handplay.js`) answers No to "Shuffle your library?" so a Ponder in a sweep shows the order.
- A run stalled once with "no prompt for 60s" right after a payment question reached the headless table: most likely the same crash (see "Ease-of-use review" below). That run's game had in fact ended: Forge threw a NullPointerException writing the game's result (`PlayerOutcome.toString`), the same crash that turns a loss by drawing from an empty library into "game aborted" (the player's live game, 2026-10-22, turn 28, library 0).


### Ease-of-use review of every question (2026-10-22)

`tools/handplay.js` records, for each question, what the player saw (`HP.seen` in tools/handplay.lua: the instruction
line, the corner buttons, the card row and whether the Engine panel had to open). `node tools/question-review.js`
groups them by shape and flags friction (the panel needed, engine jargon, long titles or buttons, many choices) into
tmp/handplay/questions.md. The 24-deck run (turn 18 each): 1,497 questions in 78 shapes; the panel opened 18 times,
all for the combat damage split (now in the card row). Found and fixed from it: the payment ranking against the full
cost (a 1,648-question loop), a 352-way list and library searches with no panel, 15 OK-only notices in one game,
forced one-option choices, and the wordings listed in docs/our-code-reference.md. The sweeps that stopped between decks ("White's zones
hold the player's own things ()") were not a slow table, as first thought: the headless table had crashed. The table
cut a text by bytes (`:sub(1, 220)`) in the middle of a "—" or "…", and the broken character made the headless
table's frame output unreadable JSON, which ended the process. Fixed on both sides: the table cuts whole characters
(`engineCut`; in real TTS the cut showed one garbled character) and the headless table logs an unreadable frame
instead of stopping. The safety checks also wait up to 90 s, 5 tries.
