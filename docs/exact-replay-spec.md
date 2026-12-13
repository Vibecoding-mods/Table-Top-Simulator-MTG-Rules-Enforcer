# Exact replay: crash-proof saves for human-only games (spec, 2026-12-13)

Status: design only. No code, image, container or git state was changed to write this. Line numbers are for the trees as
they were on 2026-12-13: the deployed engine tree `tmp/eb-1136` (stack/deployed.json `engineBuild eb-469287f366d4`),
`bridge/bridge.js` (16456 lines), `tools/engine-renderer.lua` (14350 lines).

## 0. Verdict

**Feasible, with one gate.** Every source of nondeterminism found in a human-only game can be either seeded, journaled
as an input, or journaled as an "oracle" outcome (a clock or heap decision recorded where it happened and read back on
replay). The design never trusts that a replay is identical: a state digest is checked before every replayed input, so
an unknown source shows up as a refusal at a named step, never as a silently different game.

The gate: the deployed engine runs Forge as a **GraalVM native image** (node Dockerfile stage 2,
`manabrew-rs/crates/self-hosted-node/Dockerfile:100-160`). The only determinism evidence we have is for the **JVM jar**:
the engine golden master runs every seeded game twice on fresh containers, the second time in reverse order, and none
differed (`tests/golden/engine/meta.json`: `"unstable": []`, includes `java-game-planechase`, `java-game-archenemy`,
2HG, 4p Commander). Its wire layer (native node) cannot check the shuffle because the hosted seed is unhookable
(TESTING.md:356-359). Whether hash-ordered collections keyed by identity hashes (e.g. `Objects.hash(Trigger.class, id)`,
`forge-game/.../trigger/Trigger.java:484`; `SpellAbility.java:225`; `ReplacementEffect.java:313`; any `HashMap` keyed by
an enum) iterate the same way in two runs of the native image is **unverified**. Package A's first deliverable is the
native record-then-replay soak test (A-T1). If it shows divergences, the per-component digest names the first one and
the fix is local (LinkedHashMap/EnumMap in the offending spot); if it showed divergences on most games and they could not
be fixed, the feature would be infeasible on the native image, and the plan says so before B and C ship.

Correction of the earlier finding ("the engine records the shuffle seed and every answer"): **it does not, for hosted
games.** The seed is `rand::random()` (`self-hosted-node/src/engine_backend/java_backend.rs:1591-1597`) and is logged
nowhere (the `info!` at :1601 logs game and session ids only); Java wraps it in `CountingRandom(seed, "hosted")`
(`forge-harness/.../host/ManaBrewEngineAdapter.java:86`) and does not log it either. Answers are logged only at `debug!`
(`java_backend.rs:1735`, `:1745`) while compose runs `RUST_LOG=self_hosted_node=info` (`stack/compose.yml:45`).
`DecisionLog`/`ParityLog` (`forge-harness/.../common/DecisionLog.java`) are the parity tool's (`forge/harness/Main.java:490`),
not the hosted session's. The relay's `GameReplayCache` (`manabrew-server/src/replay.rs:25-37`) is an in-memory
reconnect cache (last state, pending prompts), lost with the relay. The bridge's game log is human text.

## 1. Determinism audit

The hosted game runs on one Java thread, `mana-brew-forge-<session>` (`ManaBrewInteractiveSession.java:368`). Every
player input reaches it through one queue, `actions`, filled by `submitAction` (`:473-482`, called from the Rust loop at
`java_backend.rs:1737/1747/1658/1831`) and emptied in exactly one place, `pollAction` (`:2363-2372`), called only from
`takeAction` (`:2277-2361`). This single consumption point is what makes the design possible: the order in which the
game thread *consumed* inputs is the order that mattered, whatever the relay, the Rust loop or the network did.

| # | Source | Where | Made reproducible by |
|---|---|---|---|
| 1 | Library shuffles, "at random", coin flips, dice, planar die, who goes first | All through `MyRandom.getRandom()` (thread-local, `forge-core/.../util/MyRandom.java`; default `SecureRandom`). Set on the game thread to the seeded `CountingRandom` at `ManaBrewInteractiveSession.java:374`. Users: `GameAction.java:2436` (shuffle), `:2619` (player order), `Player.java:1748`, `PlanarDice.java:45`, `Aggregates.java` (random picks), effects (`FlipCoinEffect`, `RollDiceEffect`, ...), harness `ManaBrewInteractiveController.java:805-807` | Seed journaled in the header (the whole StartGameRequest). The Rust seed (`java_backend.rs:1595`) stays random for new games; a replay passes the journaled one. `CountingRandom` counts only `nextInt` (`CountingRandom.java:21-64`): A adds an override of `next(int bits)` so every draw is counted, and the count goes in the digest (catches one extra or missing draw at the step it happens). |
| 2 | Planechase planar decks | `Planechase.java:35-67`: own `new Random(seed)` | Seed (as 1). Covered. |
| 3 | Random art when a deck card has no collector number | `CardPool.java:144` `MyRandom.splitIntoRandomGroups`, reached from `ManaBrewEngineAdapter.buildDeck` (`:238-285`) on the **Rust caller's thread** (before `session.start`), whose `MyRandom` is an unseeded `SecureRandom` | Can change card-id order (ids are assigned in `CardPool` iteration order before the by-name sort, `Match.java:200-221`), so the shuffle lands differently. A: in `startGame`, set `MyRandom` on the calling thread to `new Random(seed ^ 0x5EEDDEC0L)` for `buildDeck` and restore it after. Header also stores a per-seat deck digest (sorted `name|set|artIndex|foil`), checked on replay. |
| 4 | Random foil at deal | `Match.java:209` (`MyRandom.percentTrue(5)`), in `prepareAllZones` on the game thread | Seeded already (game thread). |
| 5 | Static id counters (SpellAbility, stack instance, Trigger, ReplacementEffect, StaticAbility, Game ids) | Reset only when the process has no other session (`ManaBrewEngineAdapter.java:110-114`, `ForgeEngineReset.java`) | Header records each counter's value at game start (`idBase`). Replay sets them to exactly those values by reflection (a `ForgeEngineReset.setCounters(Map)` beside `resetAllIdCounters`) and refuses unless the process is idle (`sessions.isEmpty()`). Card ids are per-`Game` (`Game.nextCardId`), reproduced by the deal. Counters go in the digest. |
| 6 | Card-script lazy loading, token art pins, token art index | `LOAD_CARD_SCRIPTS_LAZILY` (`ManaBrewEngineAdapter.java:72`); `TokenInfo.java:29-36` (per-game WeakHashMap pins); `TokenDb.java:142,166,176,214`, `PaperToken.java:211` (random art) | Consumes the game RNG only when first computed **on the game thread**. During a live game the snapshot thread (`getSnapshotJson`, `:428-438`, called between inputs under `gameLock`) may compute a pin first with its own `SecureRandom`; during replay no snapshots are taken, so the game thread would compute it and draw from the game RNG: a divergence. **Risk R2**, detected by the RNG count in the digest at the exact step. Fix if seen: pin token art from the game thread at token creation (or from a per-game `Random` derived from the seed that is not the game RNG). A must grep every `MyRandom`/`Aggregates.random` reachable from view code (`InteractiveSnapshotExtractor`) and close each. |
| 7 | Hash iteration order | `GameEntity.hashCode` is the id (`GameEntity.java:401-410`, stable). `Trigger`, `SpellAbility`, `ReplacementEffect` hash `Objects.hash(X.class, id)`: the `Class` identity hash. Enum keys in `HashMap`/`HashSet` hash by identity. `CardPool` is a `ConcurrentHashMap` (comment `Match.java:216-218`) | JVM: stable in practice (golden master, §0). Native image: **unverified, the gate (A-T1)**. Prompt option order and trigger order are in the digest (the prompt JSON is hashed), so a difference is refused at the first prompt it changes. |
| 8 | Wall clock: runaway question deadline | `awaitRunawayAnswer` arms `actionDeadlineNanos` (`ManaBrewInteractiveSession.java:305-327`); `takeAction` synthesizes `{"kind":"timeout"}` when it passes (`:2290-2297`) | The synthesized timeout is journaled as an input (`origin: "engine-timeout"`) at the point it was consumed. Replay returns it from the journal; the deadline is not consulted. |
| 9 | Wall clock: held-pass "long run" | `ManaBrewInteractiveController.heldClock` (`:98`), `heldRunLong()` (`:184-186`, 60 s, `PriorityFastForward.java:120`), reset in `holdPass` (`:276`) | Oracle site `heldLong` (per seat): record the call indices where the value changes; replay reads them back. |
| 10 | Wall clock: no-progress loop watchdog | `Game.checkLoopWatchdog` (`forge-game/.../Game.java:1478-1490`), `loopClock` (`:1467-1474`, a test hook exists) | Oracle site `watchdog`: record the call index where it fired; replay fires exactly there (the question it asks is then answered by a journaled input). |
| 11 | Heap pressure | `Game.checkHeap` (`:1318-1330`, rate-limited by `loopClock`, `HEAP_READ_MILLIS`), `heapNearlyFull` (`:1286`, used in `askOrDraw` `:1338` and `nextCardId` `:1505`), `heapShareAfterFree` (`:1295-1310`, JVM-wide, `System.gc`) | Oracle sites `heapTrip` (checkHeap ended the game) and `heapFull` (each `heapNearlyFull()` that returned true). Replay never reads the heap; it returns the recorded outcomes. |
| 12 | Wall clock: autopay budget | `AutoPay.Budget` (`common/AutoPay.java:59-75`): after `getAIPayTimeoutMs()` (`Game.java:1916`) it holds static-ability checks for the rest of the payment, which can change what is available mid-payment | Oracle site `autopayHold`: record the `beforeActivation` call index where it held. |
| 13 | Checkpoint timing metrics | `ManaBrewInteractiveSession.java:2477-2486` | Metrics only, no game effect. Nothing to do. |
| 14 | Checkpoints (rewind) | `recordCheckpoint` (`:2465-2486`), `addCheckpoint`/`checkpointCap` by card count (`:2641-2656`), `MAX_CHECKPOINTS` 40 (`:96`); the copies allocate static ids | Deterministic (phase- and card-count-driven). Kept running during replay, so ids match and rewind works after a recovery. `set_snapshot_recording` (host directive, `:2348-2353`) is a journaled input. |
| 15 | Thread timing of answers | `submitAction` stamps `answersPrompt` with a `promptSeq` read off the game thread (`:479`); the runaway filter uses it (`:2300-2303`) | The decoded action is journaled **with** its stamp, at consumption. |
| 16 | Out-of-band directives (rewind request/vote, tie vote, apply_state, concede, release_hold) | Processed inside `takeAction` (`:2304-2360`) | Consumed from the same queue: journaled like answers. |
| 17 | Relay ordering, Rust stale-prompt filter, dice-roll ack aggregation | Rust loop `java_backend.rs:1640-1750` (filter `:1665-1728`, ack `:1650-1659`) | Irrelevant: only what reached the game thread is journaled. |
| 18 | Concessions the transport makes | Rust concedes a seat when the relay says its player left (`host.rs:1312-1323`) or is absent (`host.rs:1950-1960` → `concede_seat` `:1963`), after the relay's forfeit (`manabrew-server/src/cleanup.rs:244-330`) | These are what turns "the bridge was down for > 65 s" into a finished game. A tags them `origin: "transport"` (see §4.3); replay drops a **trailing** run of transport concessions (and the game over they caused). Transport concessions followed by later play are replayed (the game really went on without that seat). |
| 19 | Turn timer, auto-resolve, harmless bots, "time ran out" play-outs | Bridge-side (`bridge.js:13787-13800` `playOut`, `:2335-2413` harmless seats) | All arrive as ordinary answers: journaled. |
| 20 | Forge AI seats | `LobbyPlayerAi` / `PassiveLobbyPlayerAi` (`ManaBrewEngineAdapter.java:131-134`), `rules.setSimTimeout(120)` (`:100`), AI time budgets (TESTING.md:361) | **Refused.** Header `replayable:false, why:"ai"`. Node bots (`bot:true`) also refused. Bridge harmless seats are people to the engine (`ManaBrewInteractiveLobbyPlayer`), and every answer they give is journaled, so they are **covered** (the bridge logs them back in as `resumeGame` does, `bridge.js:2535`). If the owner prefers "any AI seat refused", that is one condition in B. |
| 21 | Engine version | Image retag on deploy (`docs/engine-changes.md` §1 step 5) | Header `engineBuild` = `SELF_HOSTED_NODE_ENGINE_BUILD` (`config.rs:154`, Dockerfile:216). Replay on any other build is refused up front ("the engine was updated since this game was saved"). The old image tag can still replay it (deploy keeps tags). |
| 22 | GC-dependent weak references | `Game.lastStateZones` (`Game.java:230-268`): releases zone copies that are still reachable; unreachable ones cannot be seen anyway | No game effect. `Planechase.LAST_ROLLS`, `TieOffer.VIEWS` (WeakHashMap) are view state rebuilt by the replay itself. |
| 23 | Game-thread-only Forge threading | `GameAction.invoke` posts to a pool unless `ThreadUtil.isGameThread()` (`GameAction.java:2762-2768`, name must start with "Game"); used only by `GameState.applyToGame` (`GameState.java:583,703`), which the harness never calls (its `apply_state` is its own code) | Nothing to do; A-T3 asserts no `MyRandom` draw off the game thread during a recorded game (trace flag on `CountingRandom`). |

Planechase and Archenemy: **covered.** Their randomness is items 1 and 2; their setup (planes, schemes, team rules,
`archenemy`) is in the StartGameRequest (`ManaBrewEngineAdapter.java:88-98`, `:610-621`); rewind is off in both
(`recordCheckpoint` `:2470-2473`), which replay does not need. The golden master's seeded Planechase and Archenemy games are
stable across two JVM runs. Their bridge display state (`planeOwners`, `schemesSeen`, `schemeNow`) is already in the
bridge's resume snapshot (`bridge.js:2496-2502`) and travels in the bridge sidecar (§2.4).

## 2. Journal

### 2.1 Location

- Host folder `<MTG_HOME>/saves/journal` (repo: `saves/journal` in the checkout; `bridge/home.js:11` gives
  `MTG_HOME`). Add `saves/` to `.gitignore` (the repo is public; a journal holds every hand and the seed).
- Compose (`stack/compose.yml`, service `forge-room`, lines 31-46), delivered by A as a patch, applied at deploy:
  ```yaml
      environment:
        SELF_HOSTED_NODE_JOURNAL_DIR: /var/lib/mtg/journal
      volumes:
        - ../saves/journal:/var/lib/mtg/journal
  ```
  Relative to `stack/`, so it also works in the friend package (its `stack/` sits in `MTG_HOME`). The image runs as root
  (no `USER` in the Dockerfile), so the mount is writable. Unset variable: no journal (old behaviour).
- Remote engine (`REMOTE_ENGINE` in the bridge, docs/cloud-aws-spec.md): the bridge cannot read the folder; v1 offers
  nothing there and says so once.

### 2.2 Files

One writer per file: the node writes `*.mtgj`; the bridge writes only its sidecars. Names:
`<journalId>.mtgj`, `journalId = <UTC yyyyMMdd-HHmmss>-<gameId with [^A-Za-z0-9-] → _, max 40>`.

- `<id>.mtgj`: the journal (node).
- `<id>.bridge.json`: the bridge's display snapshot (bridge; §2.4).
- `<id>.closed.json`: the bridge's "never offer" marker `{at, why: "reset"|"discarded"|"new game"|"refused", detail?}`.

### 2.3 Format (`.mtgj`, version 1)

UTF-8 lines. Each line: `<crc32 of the JSON, 8 lowercase hex> <json>\n`. A reader stops at the first line whose CRC
fails or that has no newline (a torn last write) and treats the file as ending there.

Record types (`t`):

```jsonc
// H: header, line 1, written and fsynced before the game thread starts (atomic: <id>.mtgj.tmp, fsync, rename)
{"t":"H","v":1,"journalId":"20261213-201502-abc","gameId":"abc","createdAt":"2026-12-13T20:15:02Z",
 "engineBuild":"eb-469287f366d4","replayable":true,"why":null,          // why: "ai" | "bot" | "noJournalDir" ...
 "request":{ /* the StartGameRequest JSON exactly as Java parsed it (ManaBrewEngineAdapter.parseStartGameRequest :553-621),
              incl. seed, players[] (name, deck, sideboard, commanderNames, planes, schemes, team, perks, openingCards...),
              variant, startingLife, teamRules, firstPlayer, archenemy */ },
 "idBase":{"SpellAbility.maxId":0,"SpellAbilityStackInstance.maxId":0,"Trigger.maxId":0,
           "ReplacementEffect.maxId":0,"StaticAbility.maxId":0,"Game.maxId":0},
 "deckDigest":["9f2c...","..."],                                          // per seat, sha256/16 of sorted name|set|art|foil
 "continues":null}                                                        // journalId this one was replayed from
// I: one consumed input (everything takeAction returned or acted on), in game-thread order
{"t":"I","n":812,"seq":455,"turn":7,"phase":"main1","seat":2,"origin":"player",   // player|host|transport|engine-timeout
 "a":{ /* the decoded action JSON as consumed, incl. answersPrompt */ },
 "d":"3b9e0c51a7d2f044",                                                  // digest of the state it was consumed in (§3)
 "p":{"rng":"0c1f","ids":"a2b4","turn":"77e1","stack":"9010","prompt":"55aa","pl0":"..","pl1":"..","z0":"..","z1":".."}}
// O: an oracle outcome (clock/heap decision), written when it happens
{"t":"O","n":812,"site":"heldLong","seat":2,"k":3051,"v":true}           // k: that site's call index since game start
// S: a snapshot taken while waiting for an input; replay takes it again at the same point; readers other than the engine skip it
{"t":"S","n":812,"w":3,"v":1}                                            // n: inputs so far, w: the waiting window, v: viewer seat
// E: end (trailer)
{"t":"E","n":2210,"reason":"gameOver","transportTail":0}                 // gameOver|engineError|closed|continued|replayDiverged
{"t":"E","n":2210,"reason":"continued","next":"20261213-214410-def"}
```

What is written when:
- `H` at `startGame` (`ManaBrewEngineAdapter.java:82`), after the request is parsed and before `session.start(rng)`
  (`:152`), synchronously, fsynced. A non-replayable game (AI/bot seat) gets the header with `replayable:false` and no
  inputs, so the bridge can say why it is not offered.
- `I` in `takeAction` at every return of a real or synthesized input and at every directive it handles in place
  (restore request/vote, tie vote, apply_state, release_hold, set_snapshot_recording, concede): one record per
  `pollAction` result that is not null, plus each synthesized `timeout`. Not journaled (derived from state): the
  `syntheticPass` when closed/game over (`:2290`, `:2355-2359`) and the restore-forced passes (`:2279-2284`).
- `O` at the oracle sites of §1 items 9-12.
- `S` at each snapshot taken while waiting for an input (replayable games only). The bridge skips it.
- `E` when the game ends (`game.isGameOver()` after an input), on an engine error (`recordEngineError`, `:388-392`,
  with `n` = the input that caused it), on `close()` (`:395-409`), and on the old file when a replay continues.

Writing: the game thread formats the line and offers it to a `JournalWriter` (own daemon thread, `BlockingQueue`), which
appends with a `FileChannel` opened `APPEND` and calls `force(false)` after each drained batch. The game thread never
waits on disk. Loss window: the lines still in the queue (milliseconds). Losing the last inputs is safe: the replay ends
earlier and those players answer again.

Size: an `I` line is 250-600 bytes (action 60-300, digests ~200). A 4-player Commander game of ~15 rounds is a few
thousand inputs: 1-3 MB. Oracles are rare.

Rotation (bridge, B): keep every journal with no `E` (or with a transport tail) and no `closed` marker; delete finished
or closed journals and their sidecars after 14 days; at most 50 closed journals, oldest closed first (open ones, which can still be offered, are kept, so the folder can hold more than 50 files; an open journal with no sidecar is rotated like a closed one, by age and by the cap). Java never deletes.
An open journal with no sidecar can never be offered (a restore that crashed leaves its new journal so, with no `E`): it
is rotated like a finished one.

### 2.4 Bridge sidecar (`<id>.bridge.json`)

The `saveResume` snapshot (`bridge.js:2484-2517`) as it is, plus `journalId`, `tableSeats`, `slotColor`, `slotNames`,
`playerOrder` (all already in it) and `savedAt`. Written by the same timer that saves the resume file
(`bridge.js:16432`, every 5 s) once the board has told the bridge its `journalId` (§4.1), with the same tmp-and-rename.
Unlike `bridge-game.json` it has no 50 s age limit (`RESUME_MAX_AGE_MS`, `:2483`); it only follows a journal.

## 3. Digest

Computed on the game thread, by a new `ReplayDigest.of(session)` in forge-harness, at the moment an input is consumed
(state as it was when the input was given), and after the `I` record's input in replay mode is compared **before** the
input is applied.

Canonical text (one line per item, fixed order, ids as numbers, sets sorted by id or by string):

- `rng`: the hosted `CountingRandom` draw count (with A's `next(bits)` override).
- `ids`: the six static counters of §1 item 5 and `game.getMaxCardId`-equivalent (next card id).
- `turn`: turn, phase, active player index, priority player index, monarch, initiative, day/night, extra-turn state,
  `promptSeq`, `nextCheckpointId`, the checkpoint id list, restore vote and tie offer status.
- `stack`: in order: stack instance id, SA id, host card id, controller, targets (ids).
- `pl<i>` per player: life, poison, energy and other player counters (sorted), mana pool by colour, lands played,
  hasLost, commander damage (sorted by commander id), commander casts.
- `z<i>` per player: for library, hand, graveyard, exile, command, sideboard: the ordered card-id list. For battlefield
  and command cards also: name, state (face/transformed/flipped/face-down), controller, tapped, summon-sick, phased out,
  attached-to, counters (sorted), damage, net power/toughness.
- `prompt`: the open prompt (`latestPromptJson`, `:424-426`) with keys that can carry wall-clock values removed (A lists
  them; none are expected: the runaway question's seconds are constants, `:282-301`).

Excluded: timestamps, image keys and set codes (cosmetic, §1 item 6), Forge's rendered text, the event log
(`EngineEventLog`, view only), checkpoint timings.

`d` = first 16 hex of SHA-256 of the whole text; `p` = first 4 hex of SHA-256 of each component, so a refusal can say
which part differs ("Red's library", "the random number count", "the question's options"). Stable across a fresh JVM by
construction: only ids (themselves reproduced, §1 item 5), names, numbers and orders that the rules define.

Cost: a 200-card board is ~25-40 KB of text; building it plus SHA-256 is well under 1 ms. Per human answer that is
nothing; during replay it adds ~1 ms per step (a 3000-step game: ~3 s on top of the engine's own time).

## 4. Protocol

### 4.1 Recording (every game)

1. Bridge → relay: unchanged start (`sendStart`, `bridge.js:2793-2808`).
2. Node: `run_hosted_engine_game_inner` (`java_backend.rs:1549`) adds `"journal":{"dir":"/var/lib/mtg/journal"}` to the
   StartGameRequest when `SELF_HOSTED_NODE_JOURNAL_DIR` is set (new `Config` field, `config.rs`). Java writes `H`.
3. Every state the engine publishes carries `gameView.journal`:
   ```json
   {"journalId":"20261213-201502-abc","replayable":true,"why":null,"step":812}
   ```
   (new optional `journal: Option<JournalViewDto>` on `GameViewDto`, `manabrew-protocol/src/game/mod.rs:135-183`, beside
   `draw_reason`; filled by `InteractiveSnapshotExtractor`). Node and relay are built from the same tree, as every
   protocol change so far.
4. Bridge: on the first board with `gameView.journal`, notes `game.journalId`; writes the sidecar every 5 s; when the game
   has `replayable:false`, says once in chat: "[MTG] This game can't be continued after a crash: it has AI seats."
5. Ends: game over → engine writes `E`; "mtg reset" / Start over a running game / a new game → bridge writes
   `<id>.closed.json` (`resetGame`, `bridge.js:7474-7478`; finished game `:13356`; `stopGame` `:2447-2470`).

### 4.2 Offer

When the bridge starts (`resumeGame`, `bridge.js:2520`, called at `:16431`) and finds nothing to rejoin, when a rejoin
fails (relay says the room or game is gone; `GameAborted` `:2238` while `game.resumed`), and when the table connects
(`hello`, `:14517`) with no game running, the bridge scans `saves/journal`:

- candidates: `H.replayable`, no `closed` marker, and either no `E`, or `E.reason == "gameOver"` with `transportTail > 0`,
  or `E.reason == "engineError"` (offered as "from just before the error");
- the newest candidate whose `engineBuild` equals `stack/deployed.json` `engineBuild` and whose `tableSeats` match the
  table's seats; others are listed by "mtg saves" with why they are not offered;
- the turn shown is the last `I` record's `turn` (after dropping the transport tail).

Bridge → table:
```json
{"t":"saveOffer","id":"20261213-201502-abc","turn":7,"savedAt":"2026-12-13T21:40:10Z","mode":"commander",
 "seats":[{"color":"White","name":"White"},{"color":"Red","name":"Red"}],
 "waiting":["White","Red"],"accepted":[],"note":null}
{"t":"saveOffer","none":true}                       // closes the pop-up everywhere
```
Table → bridge: `{"t":"saveVote","color":"Red","id":"...","accept":true,"seated":["White","Red"]}`, and `hello` carries
`"seated":[...]` too: the TTS colours that have a player in them now (optional; not said, every save colour counts as
seated). The bridge sends the offer again when a `seated` list adds a save colour the offer did not wait on. On
`hello` the offer is sent after any `started` the bridge sends the table again. Host chat "mtg saves", "mtg saves continue" (also "mtg continue"),
"mtg saves discard" (also "mtg discard") and "mtg saves retry <id>" (the table sends them as `{t:"saves", color, text}`).
Besides the triggers above, the bridge also offers at once after an engine error and again after a replay that was cut off.

Vote: every save colour that is seated in TTS must press Continue; one "New game" from a save colour declines (bridge
writes `closed.json {why:"discarded"}`; nothing is deleted). A save colour nobody sits in does not block. Pressing the
table's Start while an offer is open declines it too.

### 4.3 Replay start

1. Bridge rebuilds the game from the sidecar as `resumeGame` does (`:2527-2541`): same colours, deck ids, mode, rules,
   pictures, harmless seats; `game.replay = {id, state:"starting"}`. Seats log in (reusing the saved relay usernames,
   `Seat` `:1916`), join the room, ready with their saved decks.
2. Seat order: engine seat i (header `request.players[i]`) ↔ colour `slotColor["player-i"]` from the sidecar ↔ the Seat
   now at that colour. Bridge → node (room relay, as gameConfig is sent at `:2802-2805`):
   ```json
   {"type":"replayGame","journalId":"20261213-201502-abc","seatOrder":["tts-White-k2f9","tts-Red-9xq1"]}
   ```
   then `StartGame` with `seat_order` = that `seatOrder` (instead of `clockwiseOrder`, `:2799`).
3. Node (`handle_state_update`, `host.rs:1435-1480`, next to `gameConfig`): stores it in the snapshot; at game start
   (`host.rs:1720-1723`, where `game_config` is taken) a pending replay request makes the node:
   - read `H`; refuse (§4.5) if: the file or header is unreadable; `engineBuild` differs; `replayable` false; the room's
     `player_order` differs from `seatOrder`; the seat count differs; any ai/bot seat; the engine has another session;
   - start Java with the header's `request` verbatim plus `"replay":{"journalId":"...","path":"..."}` and
     `"journal":{"dir":...,"continues":"<old id>"}` (no `apply_game_config`, no new seed). Java uses the journaled
     player names; the node maps room seat i → engine index i as now.
4. Java (`ManaBrewEngineAdapter.startGame` + session):
   - reads the journal; `stopAt` = last `I` before (a) a trailing run of `origin:"transport"` inputs, (b) the input named
     by an `engineError` trailer, (c) the torn tail;
   - sets the static counters to `idBase`, seeds `buildDeck` (§1 item 3), checks `deckDigest`;
   - writes the new journal's `H` (same request, `continues`), and copies each verified record into it as it goes;
   - runs the game with `InputSource = JournalReplay` and `Oracle = JournalOracle`. In `takeAction`, instead of
     `pollAction`: compute the digest, compare with the record's `d`; equal → return the record's `a`; different →
     divergence (§4.5). Oracle sites return the recorded outcomes;
   - publishes no prompt and no state while replaying: `getLatestPromptJson` returns empty and `getStateRevision` stays
     put (`ManaBrewEngineAdapter.java:171-196`), so the Rust loop sends nothing to the seats (`java_backend.rs:1752-1770`);
   - at `stopAt`: discards anything queued in `actions` while replaying, switches to `InputSource = Live` and
     `Oracle = Clocks`, appends `E{reason:"continued",next}` to the old file, sets status `done`, and announces state
     (the next prompt goes out as usual).
   - New `ManaBrewEngineAdapter.getReplayStatus(sessionId)` (and its native entry point next to `forge_submit_action`,
     `java_backend.rs:706`):
     ```json
     {"state":"replaying","step":812,"total":2210,"turn":7}
     {"state":"done","step":2210,"turn":15}
     {"state":"diverged","step":812,"turn":7,"phase":"main1","seat":2,"prompt":"Choose targets",
      "parts":["rng","z1"],"input":"choose_targets [card 214]","want":"3b9e0c51a7d2f044","got":"7c01..."}
     ```
5. Node → seats while replaying, every 500 ms and on change (the existing `Display` envelope, whose payload is free JSON,
   `manabrew-agent-interface/src/protocol.rs` `StateEnvelope::Display { event: Value }`; no protocol change):
   ```json
   {"kind":"display","event":{"type":"replayProgress","journalId":"...","step":812,"total":2210,"turn":7}}
   {"kind":"display","event":{"type":"replayDone","journalId":"...","step":2210,"turn":15,"newJournalId":"..."}}
   ```
   Responses and directives that arrive while replaying are answered with the existing `Error` envelope, code
   `"replaying"`, and not forwarded.
6. Bridge: on `replayProgress` → `{"t":"replay","state":"progress","step":812,"total":2210,"turn":7}` to the table; on
   `replayDone` → `game.journalId = newJournalId`, copies the sidecar to the new id, marks the old `closed {why:"continued"}`,
   sends `{"t":"replay","state":"done","turn":15}`, then `resendToTable()` (`:2554`) as after a resume (a jump: no
   effects). `onGameStarted` (`:2866-2893`) in replay mode keeps the sidecar's `slotColor`/`slotNames`, does not reset the
   game log, and sends `{"t":"started",...,"replay":true}`.

### 4.4 Transport concessions (A, internal)

`concede_seat` (`host.rs:1963-1971`) and the absent-player concede (`:1950-1960`) must reach Java distinguishable from a
player's concede. The Java action for them is
`{"type":"directive","directive":"concede","player":i,"origin":"transport"}`; `submitAction` (`:473-482`) copies
`origin` onto the decoded action (`ManabrewProtocolAdapter.decodeAction` rebuilds the object, `:38-47`); the journal
records it. Every other input gets `origin` from its path: `player` (a seat's response or directive), `host` (directive
with `player == HOST_SEAT`), `engine-timeout`. The trailer counts the trailing transport inputs (`transportTail`).

### 4.5 Refusal

Node or Java refuses → node sends to every seat, then ends the game as for a fatal error (`host.rs:2045-2070`, but with
this event before it and without `Fatal`):
```json
{"kind":"display","event":{"type":"replayRefused","journalId":"...","reason":"diverged",
  "where":{"step":812,"total":2210,"turn":7,"phase":"main1","seat":2,"prompt":"Choose targets",
           "parts":["rng","z1"],"input":"choose_targets [card 214]"}}}
```
`reason`: `diverged` | `engineBuild` (`want`, `got`) | `notReplayable` (`why`) | `seats` | `busy` | `unreadable` | `deck`.
Java appends `E{reason:"replayDiverged"}` to the new journal; the old journal is left exactly as it was (a fixed
engine may replay it later).

Bridge: `game.replay.state = "refused"`, writes `<old id>.closed.json {why:"refused", detail: where}` (so it is not
offered on every start; "mtg saves retry <id>" deletes that marker), suppresses the usual abort and stop lines for the
`GameAborted` that follows (`:2238-2260`, `stopGame` `:2447`), and sends:
```json
{"t":"replay","state":"refused","reason":"diverged",
 "text":"The saved game could not be continued exactly: at step 812 of 2210 (turn 7, Red's first main phase, Blue's \"Choose targets\") the engine's game differed from the saved one (Red's library, the random numbers). Nothing was changed. Press Start for a new game."}
```

## 5. Work packages

Interfaces shared by all three (frozen before work starts):
- **I1 node ↔ bridge**: `replayGame` room-relay payload (§4.3.2); `Display` events `replayProgress`, `replayDone`,
  `replayRefused` (§4.3.5, §4.5); `Error` code `replaying`; `gameView.journal` (§4.1.3).
- **I2 files**: `.mtgj` v1 (§2.3), read by the bridge (header, last `I` turn, trailer, CRC rule; `O` and `S` records skipped),
  written only by the node; sidecar and `closed` marker (§2.2, §2.4) written only by the bridge.
- **I3 bridge ↔ table**: `saveOffer` (+`none`), `replay` (`starting|progress|done|refused`), `started.replay`, and from
  the table `saveVote` (§4.2-4.5).

Each package builds against fakes of the others (A: a scripted Node WS client or the existing
`tests/golden/engine-run.js` harness; B: journal fixtures and a fake relay; C: recorded bridge messages).

### Package A: engine, harness, node, relay, compose

Rules: work in a copy `tmp/eb-replay` of `tmp/eb-1136`; keep the change as `tmp/exact-replay/engine.patch` (plus
`compose.patch`); new tags `mtg-forge-node:eb-replay`, `mtg-relay:eb-replay`, `mtg-harness-test:eb-replay`; tests only in
their own containers (`mtg-golden-*` style, own network, free ports; `tests/no-live-ports`); never touch `stack-*`, the
`manabrew` git, or deploy; one docker build at a time (docs/engine-changes.md §1).

Changes:
1. `forge-harness/.../host/ReplayJournal.java` (new): writer thread, CRC lines, header/record/trailer, reader with torn-tail
   rule, `stopAt` computation. `ReplayDigest.java` (new): §3. `ReplayOracle` interface with `Clocks`, `Recording` and
   `Replaying` implementations; sites `heldLong`, `watchdog`, `heapTrip`, `heapFull`, `autopayHold`.
2. `ManaBrewInteractiveSession`: `InputSource` seam replacing `pollAction` + the deadline check in `takeAction`
   (`:2277-2361`); journal each consumed input with `origin`, seq, turn, phase, seat, digest; replay status; prompt/state
   suppression while replaying; switch to live at `stopAt` (clear `actions`).
3. `ManaBrewEngineAdapter`: `parseStartGameRequest` reads `journal` and `replay`; `startGame` writes `H` (incl. `idBase`,
   `deckDigest`, `replayable/why`), seeds `buildDeck`, sets counters on replay, `getReplayStatus`. `ForgeEngineReset.setCounters`.
4. `CountingRandom.next(int)` override (count every draw).
5. Forge patches (in the patch, Forge's `Game.java` already carries "Endstep patch 24"): `Game` gets an oracle field;
   `checkLoopWatchdog`, `checkHeap`, `heapNearlyFull` callers consult it. `ManaBrewInteractiveController.heldRunLong` and
   `AutoPay.Budget.beforeActivation` consult it.
6. Rust: `Config.journal_dir` (`SELF_HOSTED_NODE_JOURNAL_DIR`); `journal`/`replay` fields on `StartGameRequest`
   (`java_backend.rs:3041-3063`); `replayGame` payload in `handle_state_update`; replay pre-checks and start at
   `host.rs:1720`; progress polling and `Display` events in the hosted loop (`java_backend.rs:1633-1900`); refuse
   responses while replaying; transport-origin concedes (`host.rs:1312-1323`, `:1950-1971`); `getReplayStatus` FFI.
7. Protocol: `JournalViewDto` and `GameViewDto.journal` (TS export too); relay rebuilt from the tree.
8. `compose.patch`: §2.1.

Tests (in `mtg-harness-test:eb-replay` unless named):
- **A-T1 native soak (the gate):** in a private relay+node pair of `eb-replay`, play 20 seeded scripted games (the golden
  master's policy, `tests/golden/engine-run.js`; 2p, 4p Commander, 2HG, Archenemy, Planechase, Standard; with rewinds,
  a tie vote, apply_state, a runaway question answered and one timed out) to completion or turn 12; for each, kill the
  node mid-game, start a fresh node, replay → zero divergences, and the post-replay prompt equals the prompt open at
  the kill. Repeat each 3 times. Report divergences by component.
- A-T2 JVM unit: `ReplayJournalTest` record a HeadlessGameServer game (`engine/checks/HeadlessGameServer.java`) and replay
  in a new JVM (fresh `java` process), digests equal at every step; `ReplayDigestTest` canonical text stable for a fixed
  game; journal reader torn-tail and CRC cases.
- A-T3 off-thread RNG: a recorded game with `forge.parity.rng.trace`-style tracing asserts no draw from the hosted
  `CountingRandom` off the game thread and no game-affecting `MyRandom` draw from the snapshot thread.
- A-T4 oracles: fake clocks (`Game.setLoopClock` `Game.java:1471`, `setHeapReader` `:1245`, `heldClock` field) make each
  site fire while recording; replay with real clocks frozen reproduces the same prompts and outcome.
- A-T5 transport: kill the seats' relay links during a recorded 2p game until the relay forfeits; journal ends with
  `transportTail >= 1`; replay stops before it and the game is live at the prompt before.
- A-T6 the golden master still passes on `eb-replay` with the journal on and off (`ENGINE_TAG=eb-replay node tmp/slot.js
  node tests/test_engine_golden.js`).
- A-T7 the deploy gates' harness tests (`engine/checks/harness-tests.sh`) pass.

Break-it checks (each must be refused, naming the step and part): one extra `nextInt` injected at a step → `rng`;
two library cards swapped in a journal's header deck order → `deck` or step 0 `z`; one answer's card id edited → the next
step; a record deleted from the middle → the next step; `engineBuild` edited → `engineBuild` before any input; a header
with an `ai:true` seat → `notReplayable`; the CRC of a middle line broken → file read to the line before, then a replay
of that prefix (not a refusal: the tail is treated as torn, logged); an `O` record removed → divergence at or after
that site; a replay started while another session exists → `busy`.

### Package B: bridge.js

Changes:
1. Journal folder (`MTG_JOURNAL_DIR`, default `home.data("saves","journal")`); reader of I2 (header, last turn, trailer,
   CRC, torn tail); candidates and reasons (§4.2); rotation (§2.3).
2. Sidecar writer next to `saveResume` (`:2484-2517`, timer `:16432`); `closed` markers in `resetGame` (`:7474-7478`),
   game end (`:13356`), `stopGame` (`:2447-2470`), Start over a game (`:14545-14590`).
3. `gameView.journal` noted per board (seat board handling); `replayable:false` said once.
4. Offer flow: scan on start (`:16431`), on failed rejoin / `GameAborted` while resumed (`:2238`), on `hello`
   (`:14517`); `saveOffer` to the table; `saveVote` handling (`case "saveVote"` beside `rewindVote`, `:14748`); "mtg
   saves | continue | discard | saves retry <id>".
5. Replay start (§4.3.1-2): rebuild from the sidecar, `replayGame` payload then `StartGame` with the saved seat order
   (a variant of `sendStart`, `:2793-2808`); `onGameStarted` replay mode (`:2866-2893`).
6. `Display` events → `replay` messages; `replayDone` → resend as a jump, sidecar copy, marker; `replayRefused` → refusal
   text, marker, and the following `GameAborted`/`stopGame` lines suppressed. The `Error` code `replaying` is not said in
   chat.
7. Export the new functions on the module list (`:16439`) for tests.

Tests: `tests/test_exact_replay_bridge.js` (fixtures in `tests/fixtures/replay/`: journals finished, open, transport
tail, engine error, AI header, other build, torn tail, bad CRC; sidecars for the 4- and 6-seat tables):
- offer choice and reasons; turn shown; rotation keeps open journals;
- seat mapping: sidecar `slotColor` → `seatOrder`, including a 2HG and a 6-seat sidecar;
- vote: all seated save colours needed, an unseated one does not block, one decline closes, Start closes;
- message shapes to the table (a golden file of the `saveOffer`/`replay`/`started.replay` lines);
- a fake relay: `replayProgress` x3, `replayDone` → one resend, no new-game effects; `replayRefused` then `GameAborted` →
  exactly one refusal line, no "engine stopped" line, marker written.
- `node tests/test_bridge_golden.js` and `test_bridge_six_golden.js` unchanged.

Break-it checks (`tools/mutate-exact-replay-bridge.js`, copies only): offer a journal with a gameOver trailer and no
transport tail; offer another build's journal; ignore the `closed` marker; drop the vote requirement; send `StartGame`
with `clockwiseOrder` instead of the saved order; forget to clear `game.replay` after done; let a refusal also say the
generic abort. Each must fail a named test.

### Package C: table Lua (`tools/engine-renderer.lua`, built by `tools/make-engine-copy.js`)

Changes:
1. A save pop-up per colour modelled on the rewind vote (`rewindXml` `:4980-4988`, added in `cornerXml` `:5002`, drawn
   like `engineRewindUpdate` `:7062-7111`): text "Continue the saved game from turn N?" with the seats and when it was
   saved, "Waiting for ..." names; buttons Continue / New game for a save colour that has not voted; nothing for others
   (a line "A saved game can be continued: the players vote." for a seated non-save colour). Signature check as
   `rewindSig` so it redraws only on change. `saveOffer.none` hides it everywhere.
2. Buttons send `engineSend("saveVote", {color, id, accept})` (as `onMtgVote` `:7481-7486`).
3. Progress: the `replay` message drives a banner like the rejoin banner (`engineRejoin.banner`, `:14124`):
   "Restoring the saved game... turn 7 (812/2210)", "Restored: turn 15", and the refusal text in the result box
   (`eng_result_<c>`) for 15 s and in the chat already sent by the bridge. Chain it through `engineOnMessage` as
   `engineRejoin` does (`:14242-14247`).
4. `started` with `replay:true`: treat as a jump, not a new game (no game-start effects or sounds, `engineEffectsJump`
   `:4785`; keep `engineRunningMode`, `:11053`).
5. A "MTG saves" line in the help text for the host commands.

Tests: `tests/test_table_exact_replay_lua.js` on the Lua harness the other `test_table_*_lua.js` use: pop-up shown to
save colours only, buttons per colour, redraw only on change, `none` hides, `saveVote` payloads, progress banner text,
refusal text shown and cleared, `started.replay` makes no effects; the table golden (`tests/test_table_golden.js`)
unchanged.

Break-it checks (`tools/mutate-exact-replay-table.js`): a pop-up shown to a non-save colour; Continue sending the
wrong colour or id; the banner never cleared after `done`; `started.replay` playing the new-game effects; the
signature check removed (redraw every board). Each must fail a named test.

## 6. Risks

| # | Risk | Effect | Handling |
|---|---|---|---|
| R1 | Native-image hash iteration differs between runs (§0, §1 item 7) | Refusals, possibly frequent | Gate A-T1 before B and C ship. Divergence parts point to the spot; fix with ordered collections in the patch. If unfixable, **infeasible on the native image**: the fallback would be running the replay on the JVM jar of the same tree, which is a different binary than the live one and is not proposed. |
| R2 | Lazy RNG use first triggered by the snapshot thread live, by the game thread on replay (§1 item 6) | Refusal at a token or card-load step | A-T3; pin from the game thread or from a separate seeded `Random`. |
| R3 | `force()` over a Docker Desktop bind mount of a Windows folder may not reach the disk before a power cut | The last inputs lost | Acceptable: the replay ends earlier (never wrong). |
| R4 | Long replays (big boards, thousands of inputs) | Minutes of "Restoring..." | Measured in A-T1; progress shown; no snapshots during replay. If too slow, a later version can add Forge-state keyframes, which this design does not need. |
| R5 | A deploy between the crash and the recovery | Save not offered (other build) | Said by "mtg saves"; rolling back to the old tag replays it. |
| R6 | Live inputs queued during replay (table clicks) | Would be taken as answers after the switch | Cleared at the switch (§4.3.4); node also answers `replaying`. |
| R7 | A relay forfeit that was real (a player left for good) right before the crash | Replay stops before it; that player is back in the game | Their seat can concede again; said in the refusal-free "Restored" chat line when `transportTail > 0`. |
| R8 | Bridge-only state not in the journal (turn timer clocks, the game log lines, Bo3 score) | Clocks restart; the log starts from the sidecar | Same as today's resume; documented. |
| R9 | Hidden information on disk (every hand, the seed) | A player with access to the host PC could read it | The host's own folder; not in git (`.gitignore`). |
| R10 | `engineError` replays reproduce the crash if the same answer is given again | The game stops again at the same point | The offer says "from just before the error"; the player answers differently. |

Nothing found makes the design infeasible on the JVM; on the native image it depends on R1, which A-T1 settles first.
