# Engine changes log

A retroactive log (written 2026-11-12) of every change made to the rules engine behind the TTS table. Facts come from the
engine git logs, `engine/`, the Docker image list and the dated memory notes. Where a source did not show a fact, it says
"(unconfirmed)". Image "created" times are Docker's, in EST (-0500).

## 1. What "the engine" is

The engine is the part that enforces the rules. It has four pieces:

- **Forge** (GPL-3.0): the rules code and card scripts. Our base is the Manabrew fork `witchesofthehill/forge` at
  `e7d2b93`.
- **Manabrew** (AGPL-3.0-or-later) at upstream `fd16e2f` (2026-10-16): the **relay** (`mtg-relay`) that seats players and
  passes messages, and the **self-hosted node** (`mtg-forge-node`) that runs Forge in a game room.
- **forge-harness**: the Java glue inside the node (`forge-harness/src/main/java/forge/harness/...`). It turns Forge's
  state and questions into DTOs and turns answers back into Forge calls. Most engine changes are here.
- **Protocol** (`manabrew-rs/crates/manabrew-protocol`, plus `manabrew-agent-interface`): the DTOs and directives. The
  relay parses every player directive against its own copy of the protocol and drops unknown ones.

Where the source lives:

| Place | What |
|---|---|
| `C:\Users\you\mtg-tts\tmp\mb-pc` | Old working checkout (2026-11-12), branch `pc-on-batch1` (tip `4753e36`). Built batch1112 and batch2-1112. Since then every engine is built from its own tree `tmp/eb-<tag>` (newest, 2026-11-27: `tmp/eb-1134c`; section 3 names each tree). |
| `C:\Users\you\mtg-tts\tmp\mb-batch1` | Worktree of branch `tts-engine` (tip `ba5ad41`). Origin of the batch 1 commits. |
| `C:\Users\you\mtg-tts\manabrew` | Older shared checkout, branch `tts-engine` (tip `6186d11`, 2026-11-09). Also holds `planechase-1111` (tip `09d608b`) in `tmp/wt-planechase/manabrew`. Its `main` is upstream `fd16e2f`. |
| `tmp/mb-wt-cards`, `tmp/mb-wt-game`, `tmp/mb-wt-damage` | Worktrees of `mb-pc` for branches `card-flags-1112`, `game-state-1112`, `damage-events-1112`. |
| `tmp/mb-wt-merge` | Worktree of branch `engine-1112` (tip `ecf76ab`): the three branches merged on `4753e36`. Built engine1112. |
| `engine/manabrew.patch`, `engine/forge.patch` | The published form: our whole change as a patch on top of the pinned upstream commits. `engine/forge-trek-files.txt` lists the imported Star Trek files. |
| `engine/build-images.sh`, `engine/make-patches.sh`, `engine/checks/` | Build the images from public source; remake the patches; headless checks (`harness-tests.sh`, `TrekCardsLoadCheck.java`, `ExtraTurnCountCheck.java`). |

The git history in `mb-pc` has only 24 commits. Before 2026-11-05 nothing was committed there. The first commit `b7a42c8`
(2026-11-05) is a snapshot of all earlier harness work. For the earlier images the real record is the memory notes and the
outer repo's `engine/manabrew.patch` history (`git -C mtg-tts log -- engine/manabrew.patch`).

### How an image is built and deployed

1. Edit the harness, protocol and (rarely) Forge in a Manabrew checkout.
2. Build the node image: `docker build -f manabrew-rs/crates/self-hosted-node/Dockerfile -t mtg-forge-node:<tag> .`
   (about 20 minutes; the GraalVM native step is about 15). Build the relay with
   `-f manabrew-rs/crates/manabrew-server/Dockerfile -t mtg-relay:<tag> .`. `*.sh` files need LF endings first or the
   native step fails with `env: 'bash\r'`. One docker build at a time. Use a new tag each time. A `TaskStop` on a
   background build does not stop the docker client (2026-11-04), so kill `docker.exe` build processes first.
3. Run the headless tests: `engine/checks/harness-tests.sh` in a `mtg-harness-test:<tag>` container (the `java-builder`
   stage of the node Dockerfile). It recompiles the mounted harness, so the test image only needs a rebuild when
   Forge's own Java changes. Run the live checks against the built tag with `sh tools/live-check.sh <tag> <test.js>`.
4. Regenerate `engine/manabrew.patch` (and `forge.patch`) with `engine/make-patches.sh` in a clean tree made by
   `build-images.sh`.
5. Deploy with `node tools/deploy.js --image <tag>` (TTS closed, no game running). Since 2026-11-24 it needs
   `MTG_MANABREW` (the tree going out) and runs that tree's harness tests itself after the gates: every class of
   `harness-tests.sh` in `mtg-harness-test:<build id>` (built from the tree's java-builder stage, cached when Forge is
   unchanged); a failed or un-runnable run stops it, and so does a `*Test.java` missing from the script's default list
   (`tests/test_deploy.js`). It runs the gates, retags
   `mtg-forge-node:<tag>` as `:exile`, and retags `mtg-relay:<tag>` too when that tag exists. It writes
   `stack/deployed.json`. A deploy of an engine from a tree without the newest protocol fields needs
   `MTG_MANABREW=tmp/mb-pc` (batch 2 did).
6. The stack (`stack/compose.yml`) runs `mtg-relay:exile` and `mtg-forge-node:exile`. Stock digests are kept as comments
   there for rollback.

### Comparing a new build with the deployed one (engine golden master, 2026-12-10)

Before a deploy, a build that should play exactly like the deployed engine (a port onto a new upstream, a refactor)
is compared with the golden master recorded from the deployed images (TESTING.md, "Engine golden master"):

1. Build `mtg-harness-test:<tag>` (`--target java-builder`), `mtg-forge-node:<tag>` and `mtg-relay:<tag>` from the tree.
2. `ENGINE_TAG=<tag> node C:/Users/bruhm/mtg-tts/tmp/slot.js node tests/test_engine_golden.js` (`--layer java` alone
   needs only the harness image). Every case that differs is named with its first differing step.
3. A difference that is a wanted change: say it in the change's entry below, then re-capture from the new build
   (`tools/capture-engine-golden.js --tag <tag>`) when it is deployed.

It cannot see Forge AI decisions, timing, the native image's own differences on the java layer, or cards no case plays.
Graded with `tools/mutate-engine-golden.js` (careless edits of forge-harness copies compiled over the image's jar).
Grade 2026-12-10: 22 mutations, 18 caught by name, 4 escaped (18%, SOUND). The first pass let 11 through; 9 cases were
added or fixed for them (the Time Walk case never paid for its spells, the commander-damage cases passed a player
where the op wants the commander card, the damaged-blocker case shot its own controller). Still escaping: `>` for
`>=` in the trample all-blockers-lethal check and the dropped game-over check after a concede (both invisible at the
protocol: a refused assignment falls back to the same lethal-then-rest split, and the next state check ends the game),
autopay's sacrifice-itself ordering and mana abilities offered at priority (no case where the order or the extra
action changes a choice the policy makes).

First compare against the upstream port `up1209` (2026-12-10, 192 cases then, `ENGINE_RETRIES=0`, 1128 s): 188 differ.
Most are representation: new card fields (`isSolved`, `isSuspended`, `isOnAdventure`, `isPrototyped`, `keywordLabels`,
`grantedKeywords`, `faceIndex`, `zone`), a new view field `decidingPlayerId`, `activePlaneNames` gone, newest-printing
defaults (TRK -> MDD), `isClassLevelUp` gone from actions, stack items carry `sourceCard` and lose `isDoubleFaced`, ability
costs ordered `{4}, {T}` instead of `{T}, {4}`, stack text and target oracle now the card's rules text instead of Forge's
resolved sentence. With those taken out 49 cases match; the rest: Foretell/suspend/adventure/morph offered as cast actions
with a mode (live-1113, kw-14, mech-hp02/04, live-timer ...), autopay choosing other lands (all long games diverge from
there), the Planar Dice as a card in the command zone, `events.*.how`, player-choice prompts now hostile, card text and
type updates (Station, Soldier -> Bard, Arena of Glory), mairsil-7's choose becoming optional (min 1 -> 0), the
Archenemy scheme's "may pay X" asked as a number, bug-citadel's pay-0-life question gone, the passive AI seat
keeping 5 cards (a mulligan, apparently), and on the wire the room staying "Game has already started" after a game ends, so only the first wire case
runs. The upstream `chooseStartingPlayer` question never came (the start names the first player).

### Rules

- No comments in Manabrew Java (`manabrew/AGENTS.md`). The patch history shows one reviewer fix for a Java comment (`75844bc`).
  Not held since engine1130-ff (checked 2026-11-27): `engine/manabrew.patch` adds a Javadoc on the exhaust-pass class
  in `PriorityFastForward.java` and `//` comments in `AttackTaxLethalTest` and `ReplacementIndexTest`. The engine1115b
  entry's "only comment" was true on 2026-11-14 only.
- Never push Manabrew (no upstream PR until TTS fully works). Local commits are allowed; `mb-pc`'s `origin` is a local clone.
  The public form is `engine/manabrew.patch` in `Vibecoding-mods/Table-Top-Simulator-MTG-Rules-Enforcer`.
- When the protocol changes (a new directive, StateOp variant, prompt field the relay must carry), rebuild **both** images
  from the same source. Node-only changes (extra optional DTO fields the relay passes through) need only the node.
- Never swap images in the middle of a game. Restart the relay as well as `forge-room` after a swap, or the room stays
  on the relay ("Game has already started").
- Keep a rollback tag (`:<tag>-prev` or the previous tag name) for every swap.
- Open debt noted 2026-11-02/03: `yarn gen:types`, `build:harness` and `gen:protocol-docs` were not run for the early
  protocol additions (still open as far as the sources show; unconfirmed).

## 2. Pending / in progress (2026-11-13; status checked 2026-11-27)

**Status 2026-11-27:** everything in this section was built and has since been deployed (planechase-fix-1113 inside
`engine1114-rejoin`, live on `engine1115b`; engine1115-2hg, then `engine1115b`). What is still open is the engine1113
follow-up list and the planechase break-it step below. The live engine is the top row of section 3. The text is kept as
the record of why; it is not the queue.

`engine1113` (the four engine1112 review follow-ups, section 4) is **deployed** (2026-11-13 09:37 UTC with main `75fc8a2`,
`tools/deploy.js --image engine1113`; its live tests passed; live-checked on the table the same morning). Merged to main
`e64787f` after an independent review (verdict: merge, no blockers; bridge claims 1395 pass). Backed up to
`D:\MTG-Engine-Backup\2026-11-13`.

Open follow-ups from that review (none a regression of engine1113; the table is protected by the bridge for 1 and 2;
checked 2026-11-27: 1 is still open, `EffectsView.effects(player)` has no `shownTo` filter in `engine/manabrew.patch`):
1. `EffectsView.effects(player)` has no viewer filter: an effect whose source card went to a hand or library still sends
   that card's id, name and text in every seat's raw view (the bridge filters it: claims check "engine1112 hidden: an
   effect from a hand card"). Fix: give `effects` the same `shownTo` predicate `delayed` got.
2. The delayed-trigger filter treats a face-down permanent as shown (`CardView.canBeShownTo` is true on the battlefield),
   and `Trigger.toString` can name the real card through `getHostName`. Fix: `shownTo(c) && (!c.isFaceDown() ||
   faceShownTo(c, viewer))`. Rare (a permanent turned face down after its trigger was made); the bridge's
   `publicCardIds` already excludes face-down cards.
3. bridge `delayedOf`: a host in seat 0's own hand vs another seat's hand gives different player marks (no card named
   either way).
4. `CardStateFlagsTest.seatsWhileTheGameWaitsShareOneRound` can fail spuriously if a 1 s `pollAction` timeout falls
   between its snapshots.
5. The engine1113 entry below says a prompt's `cardDto` "still shares the defenders per controller": outside a snapshot
   each card gets its own round, so nothing is shared (output unchanged).

Planechase engine bugs found by the live spike `tests/live_planechase_check.js` on 2026-11-13 (engine1113 /
`mtg-forge-node:exile`). **Fixed in source 2026-11-13, built 2026-11-14 in `engine1114-rejoin`** (branch `planechase-fix-1113`, below). On engine1113 the
spike passes 41 of 41 checks by setting its cases up around them.
Node log evidence is from the test stack, run 2026-11-13 18:54 and 19:00-19:07 local.
1. **Abort (ConcurrentModificationException) in Forge `Game.onPlayerLost`, the 901.10 block** (`Game.java:1019`):
   `for (Card c : getActivePlanes()) { ... planarController.removeCurrentPlane(c); }`. `Game.activePlanes` is the same
   list object as the `currentPlanes` of the last player to planeswalk (`Player.planeswalkTo` calls
   `game.setActivePlanes(currentPlanes)`). When that player is also the planar controller and the plane's owner is
   someone else, the loop removes from the list it is iterating, the engine thread dies, and the room aborts the game.
   - Natural play never gets this shape: the list holder walked from their own deck, so they are the owner.
   - The harness's debug `planeswalk` op does get it: `Planechase.applyOp` walks the op's player to a plane from any
     deck. The bridge's debug scenarios send it as the seat's own player (a `"planechase"` scenario's `"current"`, or
     `"planeswalk"`), and the plane may be in an AI's dealt deck. If that AI leaves on the seat's turn (or on its own
     turn, with the seat next) before anyone planeswalks again, the game aborts. Debug games only.
   - Fix (forge patch): iterate a copy, `for (Card c : new CardCollection(getActivePlanes()))`, in that loop. The 901.6
     loop above it only reads, but could take a copy too.
2. **Priority goes round for ever after a debug planar op's player leaves.** `ManaBrewInteractiveSession.applyState`
   treats `planeswalk` and `chaos` like free plays: `lastPlayer = statePlayer(op.player)`, then
   `handler.setPriority(lastPlayer)`, which sets `pFirstPriority` too. If that player then leaves the game,
   `PhaseHandler.mainLoopStep`'s "everyone passed" test (`pFirstPriority == nextPlayer`) can never be true, because
   `getNextPlayerAfter` skips a lost player. The step never ends, every seat is asked again and again, and Forge's
   runaway cap ends the game as a draw ("5001 triggers fired in one turn"). Seen with H asked 814 times in main 1,
   the board unchanged.
   - Harness fix: leave `PLANAR_OPS` out of `lastPlayer`. A planeswalk or chaos is not a play, so the player who had
     priority keeps it.
   - The same Forge gap exists without Planechase (source reading only, not run). A non-active player who holds
     `pFirstPriority` (they cast something and keep priority) and then leaves before the others pass leaves the loop
     the same way; the only exit Forge has is for the ACTIVE player (`mainLoopStep`'s "Active player is no longer in
     the game"). Fix (forge patch): at the `pFirstPriority == nextPlayer` test, treat a lost `pFirstPriority` as the
     next player in the game after it.
3. **The debug `planeswalk` op leaves the plane under its owner's control**, not the active player's (rule 901.6).
   `Player.planeswalkTo` sets no controller; Forge only moves the planes at the next turn (PhaseHandler,
   `p.setController(next, 0)` + `controllerChangeZoneCorrection`). Natural planeswalks are made by the active player
   from their own deck, so they are right; the op is wrong until the turn ends. Harness fix in `Planechase.applyOp`:
   walk as the card's owner (`destination.getOwner().planeswalkTo(...)`, the natural shape, which also avoids 1), then
   give control to `game.getPhaseHandler().getPlayerTurn()` the same way PhaseHandler does.
What a fix takes: fix 1 and the Forge half of 2 go in `engine/forge.patch`; the harness half of 2 and fix 3 go in
`Planechase.java` / `ManaBrewInteractiveSession.java`, plus a `PlanechaseTest` case for each. No protocol change, so a
node rebuild only (about 20 minutes). After the rebuild, the spike's case set-ups can go back to the simple shape (the
seat walks on its own turn), and both must pass.
**planechase-fix-1113 (source only, not built, 2026-11-13).** All three fixes, in `engine/forge.patch` and
`engine/manabrew.patch` (regenerated with `engine/make-patches.sh`; the diff against the engine1113 patches is only these
hunks). Worktree `tmp/mb-pcfix` (Manabrew branch `planechase-fix-1113` from `2af9fe9`, commit `b2e59fd`; its `forge/` is a
clone at the patch base `8f3f705d` + commit `ae1e586c`). Node only, no protocol change.
- Forge `Game.onPlayerLost` 901.10: iterates `new CardCollection(getActivePlanes())` (fix 1).
- Forge `PhaseHandler.mainLoopStep`, just before the `pFirstPriority == nextPlayer` test: if `pFirstPriority` has lost
  and is not the player passing now, it becomes `game.getNextPlayerAfter(pFirstPriority)` (the Forge half of fix 2).
  Conservative on purpose: nothing changes unless the first player to act has left. Every player between the lost one and
  the one passing now has already passed in turn, so the step still ends only after each remaining player passed once.
  It waits while the lost player itself holds priority (moving `pFirstPriority` then would end the step before anyone
  else passed). Forge's own "Active player is no longer in the game" branch runs earlier in the same call and leaves
  `pFirstPriority` on a player still in the game, so the two never meet.
- Harness `ManaBrewInteractiveSession.applyState`: `planeswalk` and `chaos` no longer set `lastPlayer` (fix 2).
- Harness `Planechase.applyOp`: walks `destination.getOwner()`, then gives every active plane to the turn player with
  `setController(active, 0)` + `controllerChangeZoneCorrection`, as PhaseHandler does (fix 3). Side effect, debug only:
  `planeswalkedToThisTurn` and the PlaneswalkedTo trigger's player are the owner, not the op's player.
- `PlanechaseTest`, five new checks: `planeswalkOpWalksAsTheOwnerAndGivesControlToTheActivePlayer`,
  `planarOpsLeavePriorityWithThePlayerWhoHadIt`, `anOwnerLeavingWhileThePlanarControllerHoldsTheirPlanePlaneswalksOn`
  (the raw Forge shape, fix 1), `anOwnerLeavingAfterThePlaneswalkOpPlaneswalksOn`, `theStepEndsWhenTheFirstPlayerToActHasLeft`
  (no Planechase, three passive AIs, fix 2's Forge half). **Not run yet**: there is no JDK here and the tests need the
  java-builder image. The break-it proof (each check fails by name with its fix removed) is part of the build steps.
- `tests/live_planechase_check.js --raw`: the spike in the simple shape (the seat's own walks, the controller checked on
  op turns). It must pass on the new image and fail (abort or runaway) on engine1113.
Build and check (bash, from `C:/Users/you/mtg-tts`, when no other agent is building):
1. `ENGINE_BUILD_DIR=$PWD/tmp/engine-build-pcfix bash engine/build-images.sh pcfix1113` (fetches the pinned upstream
   commits, applies both patches in a clean LF tree, builds node and relay; relay source is unchanged).
2. `docker build --target java-builder -f tmp/engine-build-pcfix/manabrew-rs/crates/self-hosted-node/Dockerfile -t
   mtg-harness-test:pcfix1113 tmp/engine-build-pcfix`, then `MSYS_NO_PATHCONV=1 docker run --rm -v
   "C:/Users/you/mtg-tts/tmp/engine-build-pcfix/forge-harness:/src:ro" -v
   "C:/Users/you/mtg-tts/engine/checks/harness-tests.sh:/harness-tests.sh:ro" --entrypoint sh
   mtg-harness-test:pcfix1113 /harness-tests.sh PlanechaseTest`, then with no class name (every class).
3. Break-it: revert one fix at a time and re-run PlanechaseTest. The harness fixes can be reverted in the mounted
   `forge-harness`; a Forge fix needs the java-builder image rebuilt with that hunk removed.
4. `LIVE_STACK=1 LIVE_TIMEOUT=600 bash tools/live-check.sh pcfix1113 tests/live_planechase_check.js`, then the same with
   `LIVE_ARGS=--raw`. Both must pass.
Then the usual: a row in section 3 and an entry in section 4, a rollback tag, `deploy.js --image pcfix1113`.
**Update 2026-11-14:** this source is now **built inside `engine1114-rejoin`** (section 4), whose `engine/manabrew.patch`
starts from the planechase-fix-1113 patch. In `mtg-harness-test:engine1114-rejoin` the five new `PlanechaseTest` checks
pass (whole suite 16 of 16 classes, 140 checks). Steps 3 (break-it) and 4 (the live spike, plain and `--raw`) are still
to do, on `engine1114-rejoin` in place of `pcfix1113`, before that image is deployed.
**Update 2026-11-15:** step 4 done on the deployed `engine1115b` (`:exile`, `c298b620cfd8`, which carries this source):
`tests/live_planechase_check.js` passed 38 of 38 plain and 38 of 38 with `LIVE_ARGS=--raw` (LIVE_STACK=7). In the plain
run the op left the plane with the active player at once (fix 3). Step 3 (the harness break-it) is still to do.

**engine1115-2hg (Two-Headed Giant Level 1 and team plumbing, built 2026-11-14).** Section 4's
"2026-11-14 engine1115-2hg" entry. On top of engine1114-rejoin. Branch `2hg` of the outer repo (worktree `tmp/wt-2hg`).
Superseded the same day by `engine1115b` (the same code minus one Java comment), which is deployed; its patches are in main.

## 3. Summary table (newest first)

"Protocol?" says which images carry the change. "Source" gives commits in `tmp/mb-pc` (Manabrew) and the outer `mtg-tts`
repo (`engine/manabrew.patch`). Image ids are node / relay. The image list below is what Docker still holds (2026-11-12);
older ids come from the notes.

| Date (image created) | Tag (node id / relay id) | What changed | Protocol? | Source commits | Live since (deploy) | Rollback tag |
|---|---|---|---|---|---|---|
| 2026-12-06 (tree `tmp/eb-1136`, build id `eb-469287f366d4`) | `trample2` (node `d9eb0e5fdb45`; relay unchanged, `engine1135`'s) | `trample` plus the review's fix: with trample over planeswalkers (Thrasta, Tempest's Roar; Kevin, Questing Dragon) Forge puts the attacked planeswalker last in the assignment list, and the rules lethal for that noncreature entry is its loyalty less damage already assigned to it (CR 702.19e), not `getLethalDamage()` (0 or less). Supersedes `trample`. Section 4 entry. | no (node only) | `engine/manabrew.patch` regenerated (work tree `tmp/eb-1136`) | not deployed | engine1135 (`--image engine1135`, `MTG_MANABREW=tmp/eb-1135`) |
| 2026-12-06 (tree `tmp/eb-1136`, build id `eb-44f8b45e0a51`) | `trample` (node `f56db4d98766`; relay unchanged, `engine1135`'s) | On top of engine1135: a trample damage assignment over a blocker with a shield counter (or indestructible) no longer ends the game. The harness's validator and default assignment measure lethal damage by the rules (CR 702.19c: toughness less marked damage, 1 with deathtouch) instead of forge-ai's kill estimate, and a refused assignment falls back to the default one instead of throwing. New `CombatDamageAssignmentTest`. Section 4 entry. Superseded by `trample2` (do not deploy). | no (node only) | `engine/manabrew.patch` regenerated (work tree `tmp/eb-1136`) | not deployed | engine1135 (`--image engine1135`, `MTG_MANABREW=tmp/eb-1135`) |
| 2026-11-28 (tree `tmp/eb-1135`, build id `eb-56c52844554c`) | `engine1135` (node `f0cccf63c2d0` / relay `26c9944116e4`; harness test `ebf1aa8c1f88`) | On top of engine1134c: the 2026-11-27 sweep's 22 engine findings. Restricted pool mana no longer counts as payable for any spell, an effect from a card the viewer may not see goes out unnamed, `applyState` restores trigger suppression in a `finally`, a hidden-source effect goes out with no id or duration, the TRK booster sheets name real cards, the relay logs an unusable `seat_order`; 13 tests repaired so they can fail (counted work in place of wall-clock ratios), golden re-recorded; 3 findings skipped with reasons. Section 4 entry. | no | both patches regenerated (work tree `tmp/eb-1135-work`) | deployed 2026-11-28 (table 5f31bd7a, save f0f33c10, main 40f55bd) | engine1134c (`--image engine1134c`, `MTG_MANABREW=tmp/eb-1134c`) |
| 2026-11-26 (tree `tmp/eb-1134c`, build id `eb-1b51db47fea9`) | `engine1134c` (node `4d4ee3f8a82f` / relay `ced675d235c0`; harness test `40c4732d7633`) | On top of engine1134b. The live slowdown blamed on engine1134b is the AI opponent's hand (damage spells), seen on engine1131 and engine1133-heapdraw too; engine1134b plays the identical game in the same time. Made cheaper: the AI's block prediction stops when no creature can block, damage predictions read each card's name once, and `Card.getName` skips an empty changed-name table (29% less game time on the slow headless seed, the game unchanged). Section 4 entry. | no | outer branch `engine1134c`; both patches regenerated | deployed 2026-11-26 evening (main `cc1d646`; live as of 2026-11-27); deploy `--image engine1134c` with `MTG_MANABREW=tmp/eb-1134c` | engine1133-heapdraw (`--image engine1133-heapdraw`, `MTG_MANABREW=tmp/eb-heapdraw`) |
| 2026-11-26 (tree `tmp/eb-1134b`, build id `eb-b0494608ff19`) | `engine1134b` (node `b28a69581f33` / relay `9eb23cee5e46`; harness test `bea0066eb45d`) | engine1134 after its jr-programmer-suite review: the cast-board reader gate also reads every card's current states (a copy of a reader whose original left the game) and the `CastSA>` route to the board; the game scan visits cards instead of listing them; `heldRunBatches` reuses `asksHuman`. Section 4 entry. | no | outer branch `engine1134`; both patches regenerated | deployed 2026-11-26 18:47, replaced the same evening by engine1134c; deploy `--image engine1134b` with `MTG_MANABREW=tmp/eb-1134b` | engine1133-heapdraw (`--image engine1133-heapdraw`, `MTG_MANABREW=tmp/eb-heapdraw`) |
| 2026-11-26 (tree `tmp/eb-1134`, build id `eb-9da4ad19cd07`) | `engine1134` (node `cb20db51db12` / relay `b666051b13d6`; harness test `09578c9d5af8`) | On top of engine1133-heapdraw. A cast spell keeps the board as cast only when a script in the game can read it (the castSA board growth of the Kykar loop); a held run Forge can batch has no 20-cut and resolves in one step when every player is a person holding it; review nits (the resolving flag on a throw, Moved replacements that cannot touch a token entering no longer stop token batching, cleared cost-copy references pruned). Section 4 entry. | no | outer branch `engine1134`; both patches regenerated | not deployed; deploy `--image engine1134` with `MTG_MANABREW=tmp/eb-1134` | engine1133-heapdraw (`--image engine1133-heapdraw`, `MTG_MANABREW=tmp/eb-heapdraw`) |
| 2026-11-26 (tree `tmp/eb-heapdraw`, build id `eb-91ece5ec6e5e`) | `engine1133-heapdraw` (node `3efcf079a507` / relay `59e0bd228a4e`; harness test `6a2243c0852e`) | On top of engine1132-heap. A runaway draw thrown from inside the game loop (the heap guard at a resolution or a trigger, and any limit drawn there) now ends the session as a normal game over, a draw with its `drawReason`, instead of an engine error the node reported as `fatal`. `checkHeap` also skips a game already over, and the heap share it draws on is the one it read. Section 4 entry. | no | outer branch `engine1132-heap`; both patches regenerated | deployed 2026-11-26 (table `d1d68fff`, save `75d78b1b`; live Kykar stress ended as a clean game over); deploy `--image engine1133-heapdraw` with `MTG_MANABREW=tmp/eb-heapdraw` | engine1132-heap (`--image engine1132-heap`, `MTG_MANABREW=tmp/eb-heap`) |
| 2026-11-26 (tree `tmp/eb-heap`, build id `eb-e4bd2113f096`) | `engine1132-heap` (node `1c1e208bf129` / relay `7f852af6e36a`; harness test `5b5821c4d701`) | On top of engine1131-batch. (1) The heap guard reads the heap between the limits too: at every trigger fired, ability resolved and replacement run, at most once every 50 ms (`HEAP_READ_MILLIS`), so a long turn is drawn (`drawReason` "heap") before an OutOfMemoryError; before, the heap was read only when a limit asked, and a Kykar + Mentor stress turn died of OOM 40 minutes after its one question. (2) A card that left the battlefield or graveyard no longer keeps a whole board of last-state copies alive for the rest of the turn (`Game.copyLastState` releases the zone copies it replaces). Section 4 entry. | no | outer branch `engine1132-heap`; both patches regenerated | deployed 2026-11-26 (table `d1d68fff`, save `75d78b1b`); deploy `--image engine1132-heap` with `MTG_MANABREW=tmp/eb-heap` | engine1131-batch (`--image engine1131-batch`, `MTG_MANABREW=tmp/eb-batch`) |
| 2026-11-25 (tree `tmp/eb-batch`, build id `eb-04829797aeeb`) | `engine1131-batch` (node `abc03f5d3012` / relay `eedcbb724704`; harness test `6b5580206108`) | On top of engine1130-ff. Trigger batching: while every player holds a run (the existing held-pass gate, asked again after every item), Forge `StackMerge` resolves a run of identical simple triggers in one engine step: fixed life gain for you, a self pump by +N/+N (prowess), +1/+1 counters on itself, plain tokens for you, fixed mana; each only when nothing active watches or replaces that event and no conditional static grant is in play. The log says "N × <card> resolved at once: <ability>". The merge is no longer capped at 20 by itself; the 20-cut, the minute rule and the response probe still end it. Section 4 entry. | no | outer worktree branch; both patches regenerated | deployed 2026-11-26 (main `47642f7`, table `d1d68fff`, save `75d78b1b`); deploy `--image engine1131-batch` with `MTG_MANABREW=tmp/eb-batch` | engine1130-ff (`--image engine1130-ff`, `MTG_MANABREW=tmp/eb-1130-ff`) |
| 2026-11-25 17:36 (tree `tmp/eb-1130-ff`, build id `eb-3a5bee0d4000`) | `engine1130-ff` (node `ed30edf4b227` / relay `eab59c676c92`; harness test `c87bd1cd4350`) | On top of engine1129. Long chains: (1) a heap read over 85% first frees unused memory (`System.gc()`, at most once in 5 s) and only a heap still over 85% ends the game; (2) the per-turn trigger limit counts triggers that really fire, not every waiting event (the Kykar loop was asked after about 65 spells); (3) a held exhaust pass covers the run on top of the stack (a spell under it no longer stops the bridge holding) and, once the same run has been held for 60 s, is no longer cut every 20: the rest resolves and the table sees the result. Bridge `heldPass` holds a run on top of a spell. Section 4 entry. | no | outer branch `worktree-agent-ab1b273006f20c952`; both patches regenerated | deployed 2026-11-25 19:40 (main `6845532`); deploy `--image engine1130-ff` with `MTG_MANABREW=tmp/eb-1130-ff` | engine1129 (`--image engine1129`, `MTG_MANABREW=tmp/eb-1129`) |
| 2026-11-24 23:36 (built as `engine1129`, tree `tmp/eb-1129`, build id `eb-07211d1b4974`) | `engine1129-jr` (node `4d8a2b3da23a` / relay `6e05f8c02bcf`) | On top of engine1128. A review pass over `forge-harness/.../host` with golden-master photographs first. New tests `GoldenFileTest` (the recorder, 8 checks), `ProtocolGoldenTest` (353 rows: every protocol decode, agent prompts, game-start checks, checkpoint caps and thinning, runaway wording, held-pass phase rules, perks) and `SnapshotGoldenTest` (70 rows: 14 boards x 4 viewers + revisions); the recorded files are in `forge-harness/src/test/resources/golden`. Fixes: a colour answer `{"R":0,"G":1}` decoded as `R`, now the first colour with a count above 0 (`{"W":0}` still `W`); an `applyState` directive with no `ops` array refused at decode, and refused by the session with "the fix has no ops array" (before, a `ClassCastException`/NPE on the game thread); a spectator now reads a delayed trigger's text when its host is an LKI copy (Sneak Attack's end-step sacrifice), from `getLastKnownZone`. Tidy, no behaviour change: the controller's held pass is set and cleared through `holdPass`/`clearPassUntil`/`clearExhaust`; `AutoPay.payBudget` and `InteractiveSnapshotExtractor.shareCards` are `volatile`; the unused public 10-argument `snapshotJson` removed. Harness guide: five team rules listed, the game-level poison/commander limits read only with `sharedLife`/`sharedTurns`. `tools/mutate-engine-docker.js --set golden` 37 mutations, 36 caught by name, the one miss an equivalent program. Section 4 entry. | no | outer branch `worktree-agent-a3467a42910472022`; `engine/manabrew.patch` regenerated; `engine/forge.patch` unchanged | deployed 2026-11-24 23:36 (`--image engine1129`, `MTG_MANABREW=tmp/eb-1129`; the deploy's engine tests passed, 59 classes); table `46f58b44`, save `dc11c2c0` | engine1128 (`--image engine1128`, `MTG_MANABREW=tmp/eb-1128`) |
| 2026-11-18 07:25 | `engine1128` (node `83edeb7f04e5` / relay `fe8ef72497aa`; harness test `171ba63f644b`) | engine1125 + engine1126 (team choices, chump-team) + engine1127-longtail + engine1128-gift, from main's patches (`cb1cbfc`), tree `tmp/eb-1128`, build id `eb-efe5e365beb2`. Harness 56 of 56 classes; live on test stack 3: phasing 29/29, events 51/51, new `tests/live_gift_check.js` 6/6 (fails on engine1125). Section 4 entry. | no | main `cb1cbfc` (patches from `43ebaad`) | not deployed; deploy `--image engine1128` with `MTG_MANABREW=tmp/eb-1128` | engine1125 (`tmp/eb-1125`) |
| 2026-11-18 (no image; built in a cloud session) | `engine1128-gift` (no image ids) | On top of engine1126 + engine1127-longtail (`cloud/engine1126-combined`). A Gift spell whose targets depend on the gift (`TargetMin$ X` with `X:Count$PromisedGift`) is offered when it has legal targets with the gift promised. Long River's Pull (counter target creature spell; with the gift, instead target spell) was never offered with only a noncreature spell on the stack, and Into the Flood Maw (return a creature an opponent controls; with the gift, a nonland permanent) with only a noncreature permanent. `ActionSpace.hasValidTargets` read the target count before the cast: `Count$PromisedGift` reads `getCastSA().isGiftPromised()`, not promised until the gift is chosen at cast time (`HarnessPlayPlumbing.chooseOptionalAdditionalCosts`). Now a spell whose targets don't fit, and that has a `PromiseGift` optional cost not yet chosen, is checked again on a copy with the gift added. The copy is made the card's cast ability for the check and put back after. The action offered is the spell as it was, not promised, so its cast still asks the gift. Not checked here: a cast where the player declines the gift and the ungifted half has no legal target (Forge's own targeting step decides it). The other 24 Gift cards with `PromisedGift`: a larger count with the gift (Peerless Recycling, Wear Down: 2/1), an up-to count (Dewdrop Cure), or a target only with the gift (Consumed by Greed, Mind Spiral, Sazacap's Brew, Valley Rally, Wildfire Howl: 1/0) already passed, the count without the gift being the lower; the rest use it outside targeting. New harness test `common.GiftTargetsTest`, 11 checks: Long River's Pull and Into the Flood Maw offered for the gift's kind of target and not with none, a creature spell as before; the offered spell not promised with its gift still to choose; the card's cast ability put back; Wear Down with one target and not with none; Valley Rally with no gift target; Essence Scatter, no gift, not offered against a noncreature spell. `tools/mutate-gift-targets.js` 10 of 10 caught by name. Harness `--all` 56 of 56, `common.ActionSpaceTest` among them. | no | outer branch `cloud/gift-targets`; `engine/manabrew.patch` regenerated (`ActionSpace`, `GiftTargetsTest`); `engine/forge.patch` unchanged; `git apply --check` clean on `fd16e2f` / `e7d2b93b` | not deployed | engine1126-combined |
| 2026-11-18 (no image; built in a cloud session) | `engine1127-longtail` (no image ids) | On top of engine1126 (`cloud/l2-team-choices`). The shared-turn long tail of 2HG Level 2 (plan §1.5 step 3), two Forge `PhaseHandler` fixes. (1) CR 800.4m with shared team turns: when a player leaves, their "until your next turn" effects (and the other until-their-turn durations `handleMultiplayerEffects` ends) last until their team's next turn would have begun. Before, they ended as the turn order passed the player's seat: a partner who left during her own team's turn had them end at the start of the other team's turn (one turn early), and a defender who left had them last a whole turn past her team's turn. Now a gone player with a teammate still in the game is ended when that team's turn begins; with the whole team gone, the seat walk stays as before; without shared team turns nothing changes. (2) `getActiveTeam` drops a player of the active team who left mid-turn (CR 800.4a takes the player out; that the partners carry on the turn is a design choice for team turns without shared life, since 2HG teams leave together, CR 810.8b), so when the first seat (the player whose turn Forge tracks) leaves, the turn goes on for the partner alone (she may still play a land, the team's steps run for her only); before, the gone first seat stayed on the active team. New harness test `LongTailTest` (18 checks: "until your next turn" for the controller and a partner, the three CR 800.4m cases (a gone partner, a gone defender, a whole gone team still on the seat walk), delayed triggers at the next end step / your next upkeep / the next upkeep firing once, a partner's extra combat with both partners attacking in each, the active team conceding mid-turn at six seats, a partner and the first seat leaving mid-turn in team turns (labelled `teamTurns`), teams of three untapping, drawing, playing lands, passing priority and attacking together, three teams of two taking turns in order), in `engine/checks/harness-tests.sh`; the two CR 800.4m checks and the first-seat check failed before the fixes. `tools/mutate-long-tail.js` 15 of 15 caught by name, every check named by one. Harness `--all` 55 of 55. Report: `docs/handoff/l2-long-tail-report.md`. | no | outer branch `cloud/l2-long-tail`; `engine/forge.patch` (`PhaseHandler`) and `engine/manabrew.patch` (`LongTailTest`) regenerated with `engine/make-patches.sh`; `git apply --check` clean on `fd16e2f` / `e7d2b93b` | not deployed | engine1126 |
| 2026-11-18 (no image; built in a cloud session) | `engine1126-teamchoices` (no image ids; with `engine1126-chumpteam` this is engine1126, branch `cloud/l2-team-choices`) | On top of `engine1126-chumpteam`. With shared team turns, "the active player" (CR 805.9) "attacking player" when no attacking or blocking creature is named (CR 805.10c) and "defending player" when no attacking creature is named (CR 805.10e) each mean one player, and the controller of the spell or ability chooses which one as its effect is applied. Before: the active player was the step's own player or the triggering player when there was one, else the controller when on the active team, else the active team's first seat, and nobody was asked; "attacking player" with no creature named was the active team's first seat; "defending player" with no attacker was nobody (`null`). Now Forge `PhaseHandler.chooseTeamPlayer` asks the controller (a person, through the existing `chooseFromSelection` question: "Choose the active player for <card> (rule 805.9)" / "Choose the attacking player for <card> (rule 805.10c)" / "Choose the defending player for <card> (rule 805.10e)") once per resolution, with the answer kept for every reference in that effect and its sub-abilities (`AbilityUtils.resolve` opens and closes the resolution's choices). The other players are told "<X> chooses <Y> as the active player (rule 805.9)". The rule references with no controller in the game go to the active team's leader (CR 805.2). An AI controller keeps the old default (the active player: the controller if active, else the first seat; the attacking player: the first seat; the defending player: the defending team's leader); anything read before the effect is applied (AI checks, descriptions) keeps the default and asks nobody. A step's own player (805.4d) and a trigger's player still decide the active player, with no question; an attacking creature still names the player it attacks, and its controller as the attacking player (a blocker, the attacker's controller); without shared team turns nothing changes. New harness test `TeamChoiceTest` (18 checks), in `engine/checks/harness-tests.sh`; `tools/mutate-team-choices.js` 21 of 21 caught by name. Harness `--all` 54 of 54. **Review fixes** (`cloud/l2-team-choices-fixes`, same tag, combined with `engine1127-longtail` on `cloud/engine1126-combined`): `AbilityUtils.defendingPlayerFor` returns `null` for a null card before reading anything (it read `card.getGame()` first; `getDefendingPlayerRelatedTo(null)` throws on its own too, and `getDefinedPlayers` takes the game from the card, so no reference reached it); `PhaseHandler.teamChoices` is `transient`, beside `pPlayerPriority` and `teamStepPlayer`; `AbilityUtils.resolve` opens a resolution's choices only with shared team turns (`ph.isSharedTeamTurns()`), nothing in any other game; only a spell or ability that resolves asks, a static ability, a replacement effect or a cost check reads the default silently (said in `getActivePlayerFor`'s comment). In Archenemy, `hasSharedTeamTurns()` is **true** with engine1125's `teamRules` "teamTurns" (904.2's shared team turns, each player's own life), so its team choices ask the controller there too; false with "teams" (own turns). `TeamChoiceTest` 18 -> 31 checks; `tools/mutate-team-choices.js` 21 -> 34, all caught by name. Harness `--all` 54 of 54. | no (the question is the existing `chooseFromSelection`; no protocol field, no Rust change) | outer branch `cloud/l2-team-choices`; `engine/forge.patch` regenerated (`PhaseHandler`, `AbilityUtils`); `engine/manabrew.patch` regenerated (`TeamChoiceTest`); `git apply --check` clean on `fd16e2f` / `e7d2b93b` | not deployed | `engine1126-chumpteam` |
| 2026-11-18 (no image; built in a cloud session) | `engine1126-chumpteam` (no image ids) | On top of `engine1125`. The past-the-deadline chump pass (`AiBlockController.makeChumpBlocksPastDeadline`, big-board-fixes) took only `combat.getAttackersOf(ai)` against `ai.getLife()`, so in 2HG and team-turn games a partner's attackers were ignored past the deadline, though `lifeInDanger` and the sort already read the whole team. It now takes `ComputerUtilCombat.attackersOfBlockingTeam` (CR 805.10d), each attacker's damage at the player it attacks, counted against the life it threatens: the team's one total with shared team life, else the attacked player's own (team turns without shared life, Archenemy's opponents); only attackers at a life that would fall are chump-blocked. Outside team blocks the team is the AI alone, as before. `BlockBudgetTest` 8 → 11 checks: past the deadline, 4 Hill Giants at the partner with the team at 6 life are chump-blocked by the AI's 4 Elves; the same at 20 life, no forced blocks; team turns with the partner at 6 and the AI at 20, chump-blocked. `tools/mutate-ai-block-budget.js` 8 → 11, caught by name (the old attacker list among them). Node only. |
| 2026-11-18 (not built; harness-tested in a cloud session) | `engine1125` (no image ids) | The merge of eight branches on main's `engine1124` (e814bab), branch `cloud/merge-engine-1125`, in `open-after-1124.md`'s order: `archenemy-six` (Archenemy on the six-seat table), `archenemy-team-turns` (`engine1121-archenemyteamturns`: the opponents take one turn together, CR 904.2), `stress-extra-turns` (table only), `snapshot-viewers` (`engine1124-snapviewers`), `team-block-2` (a test), `ai-attack-budget` (its engine change is `engine1117-aibudgets`, already in engine1124; only its report is new), `ai-block-budget` (`engine1124-blockbudget`), `autopay-big-boards` (`engine1124-autopay`). Combined at source level: each branch's own patches were committed on fresh pins (fd16e2f / e7d2b93b) and checked to regenerate byte for byte; each branch's delta over its own base was applied in order, three-way, onto engine1124's state (no conflict, the overlaps were in different regions: `AiBlockController` and `ComputerUtilCombat` (archenemy-team-turns, ai-block-budget), `InteractiveSnapshotExtractor` (archenemy-team-turns, snapshot-viewers)); ai-attack-budget's delta was checked to be ai-budgets' (followups-3 → ai-budgets) line for line and skipped. Both patches regenerated from that tree with its new files; their file lists are the union of main's and the branches' (forge 490, manabrew 104); `git apply --check` clean on fresh pins. No protocol or Rust file changed. `engine/test-harness-local.sh --all` 53 of 53; every merged branch's break-it caught by name (archenemy-team-turns 11, snapshot-viewers 6, team-block-2-engine 7, ai-block-budget 8, autopay 7, ai-budgets 20, archenemy-six 13, archenemy-team-turns-bridge 7, archenemy 39, extra-turns 6, team-block-2 8). Node only. |
| 2026-11-18 (no image; built in a cloud session) | `engine1124-autopay` (no image ids) | On top of `engine1124-blockbudget`. The human's Auto payment (`forge-harness` `AutoPay.floatManaForCost`, the payment prompt's Auto button) and the payment without a prompt (`AutoPay.payManaCostWithTrace`) activate one mana ability at a time, each through `MagicStack.add`'s full static pass: at 6 × 120 a {8} took 21.3 s. Both now have the AI payment's budget (`Game.getAIPayTimeoutMs`, 2 s): past it the rest of the payment holds the static checks, and one pass runs when it ends. The cards tapped are the same (bench and test, both ways). Bench (`BigBoardCheck autopay`, a human seat with 10 Plains added, the Auto part of the payment): {3} 1.8 / 3.7 / 8.1 → 1.4 / 3.5 / 5.6 s, {8} 3.0 / 8.9 / 21.4 → 2.8 / 3.5 / 5.1 s, {3}{W}{W} 2.0 / 6.2 / 13.4 → 1.9 / 3.2 / 6.2 s at 6 × 60 / 90 / 120; what is left past 2 s is the pass after the first mana ability (before the budget is checked) and the one at the end. `AutoPay.payBudget` (true) switches it off; `AutoPay.getHolds()` counts. New `AutoPayBudgetTest` (8 checks: past the budget one static pass and one hold, within it one pass per mana ability, the checks not left held, the payment without a prompt held too; the same cards tapped both ways for {8}, {3}{W}{W} and {G}{U} from duals, Gates, basics, Llanowar Elves and Birds of Paradise, the board after the payment the same with Glorious Anthem and Gaea's Liege, and a payment that can't be made cancelled both ways). Break-it `tools/mutate-autopay.js`: 7 of 7 caught by name. `BigBoardCheck` gets an `autopay` mode (`-Dbb.autopayBudget`). `manabrew.patch` only. Node only (no protocol change). |
| 2026-11-18 (no image; built in a cloud session) | `engine1124-blockbudget` (no image ids) | On top of `engine1117-aibudgets` (`cloud/ai-attack-budget`). The AI's block declaration on big boards. (1) For every attacker and blocker pair it asks whether either side could pay for a pump ability (`ComputerUtilCombat.predictPowerBonusOfAttacker` / `…OfBlocker` / the toughness ones → `ComputerUtilCost.canPayCost`, a scan of the board's mana sources); half of a 6 × 120 declaration was that. A real declaration (`AiBlockController.declareBlockers`) changes only the combat, so within it each ability's answer for a player is worked out once (`beginPumpCosts` / `endPumpCosts`, `ComputerUtilCombat.pumpCostMemo`, true; `getPumpCostChecks()` counts). Predictions outside a declaration are unchanged. (2) The past-the-deadline chump pass (big-board-fixes) sorted its attackers and blockers with `damageIfUnblocked` and `evaluateCreature` inside the comparators; each is now worked out once per card (`getChumpEvaluations()`), the same order. Bench (`BigBoardCheck decisions`, the slowest defender's declaration): 6 × 60 5.23 → 5.14 s, 6 × 90 5.88 → 5.60 s, 6 × 120 7.05 → 5.41 s against the 5 s budget (the declaration now runs to its budget at each size and makes more of its blocks within it); `sample block 120` 6.37 → 5.32 s, of which about 0.3 s after the deadline. New `BlockBudgetTest` (8 checks: pump costs once per declaration, nothing kept outside one; the same blocks with and without the memo for pumpers at 6 and 20 life and for flyers, first strike, trample and deathtouch; past the deadline 40 Hill Giants at 6 life against 25 blockers leave no blocker free that could save the AI, and a safe attack gets no forced blocks; the chump pass's values worked out once). Break-it `tools/mutate-ai-block-budget.js`: 8 of 8 caught by name. `BigBoardCheck` gets a `sample block` mode. Node only (no protocol change). |
| 2026-11-17 (no image; built in a cloud session) | `engine1124-snapviewers` (no image ids) | On top of main's `engine1121` patches. The snapshot each viewer gets (`InteractiveSnapshotExtractor.snapshotJson`) built every battlefield card and serialized it again for every viewer. Within one snapshot round (`SnapshotRound`, a wait for an action: the state is frozen and the viewers of that wait share it) each battlefield card's JSON is now built once and kept, by its choices as the viewer sees them (`choices`, the one viewer-dependent part of a face-up battlefield card that isn't playable from outside a hand); the kept text is written into the snapshot with Gson's `jsonValue` (`RawJson`), so each viewer's bytes are the same as building it alone. Face-down cards (redacted per viewer), mutate piles (their members ride the top card) and anything outside the battlefield are built per viewer as before. At 10,000 tokens one viewer's snapshot is 268 ms built alone; in a round the first viewer 270 ms and each next one 49 ms (4 viewers: about 1,070 → 420 ms). `InteractiveSnapshotExtractor.shareCards` (true) switches it off; `sharedBuilds()` counts the battlefield cards built; `ManaBrewInteractiveSession.beginSnapshotRound` / `endSnapshotRound` are what `pollAction` uses. New `SnapshotViewersTest` (10 checks: every viewer's and a spectator's snapshot byte for byte the same in a round as alone, for a mixed board, combat, 2,000 tokens, a face-down creature, a secret type shown to its chooser only, a mutate pile, and a board changed between rounds; each card built once per round, nothing kept outside one; viewers after the first at least 3x faster at 10,000 tokens). Break-it `tools/mutate-snapshot-viewers.js`: 6 of 6 caught by name. `manabrew.patch` only. Node only (no protocol change). |
| 2026-11-18 (no image; built in a cloud session) | `engine1121-archenemyteamturns` (no image ids) | On top of `engine1121-archenemyaudit`. CR 904.2: the archenemy's opponents take one turn together, each with their own life. `teamRules` "teamTurns" (`ManaBrewEngineAdapter`): Forge's shared team turns (805, the Two-Headed Giant Level 2 machinery) without shared life; teams of any size, each team's players next to each other (805.1); the board's `teamRules.rule` says "teamTurns". Archenemy accepts it (still refuses sharedLife and sharedTurns). CR 805.10d under shared team turns: `GameRules.hasTeamBlocks()` (shared life or shared turns) for a block of a creature attacking a teammate (`CombatUtil.canBeBlocked`) and the AI's (`ComputerUtilCombat.blockingTeam`, `AiBlockController`, `AiAttackController.getOpponentCreatures`); unchanged with shared life. `ArchenemyTest` 29 checks | Node only (a new teamRules value; the bridge sends it) | outer branch `cloud/archenemy-team-turns` | not deployed | `engine1121-archenemyaudit` |
| 2026-11-17 (not built yet; harness-tested as `mtg-harness-test:1124`) | `engine1124` (no image ids) | The merge of six branches on main's `engine1123` patches, merged at source level (scratch trees `tmp/m1124-mb`, `tmp/m1124-fg`): token batch (`engine1122-tokenbatch`), prompt shapes, one replacement lookahead per run (`engine1124-staticpass`), dependency scans once per search (`engine1124-depscans`), the cheap assault estimate (`engine1117-cheapassault`) and the Archenemy CR 904.10 audit (`engine1121-archenemyaudit`). Review fixes made in the merge: the cheap assault's trample bound (gang blocks), the next turn's blockers, a 2HG partner who can't lose, a Fog; the dependency scans' player check read before the static applies. Harness 48 of 48 classes; break-its in the section below | No (no protocol field changed; no Rust struct touched) | outer branch `merge-engine-1124`; `engine/manabrew.patch` and `engine/forge.patch` regenerated; `git apply --check` clean on fresh clones of `fd16e2f` / `e7d2b93b` | not deployed | `engine1123` |
| 2026-11-17 (no image; built in a cloud session) | `engine1121-archenemyaudit` (no image ids) | On top of `engine1121-ownerdecisions`. Archenemy rules audit against the Comprehensive Rules of 2026-11-06. CR 904.10 / 314.6: a non-ongoing scheme goes back under its scheme deck only once no triggered ability of any scheme is on the stack or waiting to be put on it (`MagicStack.hasSchemeTrigger`, used by `GameAction.stateBasedAction_Scheme`; before, only the scheme's own abilities kept it). `ArchenemyTest` 2 new (`cr904_10 ...`), red first; break-it `tools/mutate-archenemy-audit.js` 4 of 4 | No | outer branch `cloud/archenemy-audit`; `engine/forge.patch` (`GameAction`, `MagicStack`) and `engine/manabrew.patch` (`ArchenemyTest`) regenerated; `git apply --check` clean on `fd16e2f` / `e7d2b93b` | not built | `engine1121-ownerdecisions` |
| 2026-11-17 (no image; built in a cloud session) | `engine1121-ownerdecisions` (no image ids) | On top of `engine1121-costbadge4`. The owner's decisions of 2026-11-17. (1) Forge `PhaseHandler`: the team-block cap's notice reads "<Primary> decides (team leader)" (was "... settles the team's blocks (rule 805.2)"); the bridge reads both. (2) `ManaBrewInteractiveSession.thinCheckpoints`: past the cap, the oldest older turn's in-between points go first, then the oldest turn's first; the current turn's points go only when it is the only turn left (never its newest), and a pending rewind vote's point is never thinned; the size cap is unchanged. (3) Relay protocol: `CreateRoom.engine_build` and `RoomInfo.engine_build` (optional): the node says its build (`SELF_HOSTED_NODE_ENGINE_BUILD`: the engine build id, `engine/engine-build-id.sh`'s hash of the pins and the patches, never the tag) and the relay lists it, so an own-server companion can compare it with the table's (`stack/deployed.json` `engineBuild`, recorded by `tools/deploy.js`). `SharedCombatTest`, `BigBoardFixesTest`, `StressCapsTest` (a pending vote's point kept), `room::tests` (2 new), networking `a_rooms_engine_build_is_listed`; break-it 12 of 12 | **Relay protocol** (`CreateRoom.engine_build`, `RoomInfo.engine_build`, optional, absent from an older node or relay; every Rust literal: `host.rs`, `room.rs`, `connection.rs`, `networking-tests` support) | outer branch `cloud/owner-decisions-1117`; `engine/manabrew.patch` regenerated (relay protocol, server `room.rs` / `lobby.rs` / `connection.rs`, node `config.rs` / `host.rs` / `Dockerfile`, networking tests; harness `ManaBrewInteractiveSession`, `BigBoardFixesTest`, `StressCapsTest`, `SharedCombatTest`); `engine/forge.patch` regenerated (`PhaseHandler`); `git apply --check` clean on `fd16e2f` / `e7d2b93b` | not deployed | `engine1121-costbadge4` |
| 2026-11-17 (no image; built in a cloud session) | `engine1121-costbadge4` (no image ids) | On top of `engine1121`. What a way costs besides mana, and the tie-break of the cheapest way. `SpellCostDto.extra` and `CardDto.playCostExtra` (optional): the way's non-mana cost parts in Forge's words (`CostPart.toString()`, joined with ", "), for the way cast now, each other way and each half. `PlayCost.cheapest`: lower mana value, then fewer non-mana parts, then less life, then Forge's order. `CostBadgeTest` 29 checks; break-it 9 of 9 (and the phase 2 break-it, updated for the new comparison, 24 of 24) | **Protocol** (`SpellCostDto.extra`, `CardDto.playCostExtra`, optional; the full `CardDto` literal in `manabrew-agent-interface` `game_view_dto.rs` gains the field) | outer branch `cloud/cost-badge-4`; `engine/manabrew.patch` regenerated (protocol `game/mod.rs`, agent-interface `game_view_dto.rs`; harness `PlayCost`, `InteractiveSnapshotExtractor`, `CostBadgeTest`); `engine/forge.patch` unchanged; `git apply --check` clean on `fd16e2f` / `e7d2b93b` | not deployed | `engine1121` |
| 2026-11-17 (no image; built in a cloud session) | `engine1117-cheapassault` (no image ids) | On top of `engine1117-aibudgets`. The AI's assault estimate past the combat deadline (`AiAttackController.cheapAssault`) reads more of the board, still with no attacker × blocker checks (sorts and bins, O(attackers + blockers)): blockers that can't block are none; an attacker no counted blocker could block (flying, shadow, horsemanship, protection from the blockers' colours, or a "can't be blocked" static, read once from the game's statics, since `CombatUtil.canBeBlocked` with no combat never says "can't") is unblocked; double strike counts twice; trample counts what is past its blocker's toughness, the toughest blockers on the biggest tramplers; menace takes two blocks; infect counts nothing; the blocks go where they stop the most damage per block, half a block allowed, so the estimate never says lethal when the defender could stop it. After review: a blocker that can block any number blocks as many as there are attackers (an extra-block count capped the same); lethal only past life plus every lifelink blocker's power; a trampler a first striker could kill lets nothing through. Counters `getCheapAssaultsLethal` / `getCheapAssaultsSafe`. `BigBoardFixesTest` 22 → 36 checks (two 6 × 120 boards lethal by trample and evasion, one that isn't; can-block-any, lifelink, first strike, the 2HG partner); break-it `tools/mutate-cheap-assault.js` 24 of 24, `tools/mutate-ai-budgets.js` 20 of 20 | No | outer branch `cloud/cheap-assault`; `engine/forge.patch` (`AiAttackController`) and `engine/manabrew.patch` (`BigBoardFixesTest`) regenerated; `git apply --check` clean on `fd16e2f` / `e7d2b93b` | not built | `engine1117-aibudgets` |
| 2026-11-17 (not built; tested in the cloud on the source tree) | mana-sources: the held check's mana probes shared per call | `ActionSpace.getPossibleActions` now works out the board's mana once per call and reuses it for every ability: each player's mana sources (`MANA_SOURCES`, `BATTLEFIELD_SOURCES`, with only the per-ability checks — mana restrictions, the ability's own host, reserved sacrifices — left per ability), the target-dependent cost statics (`TARGET_COST_STATICS`), and each ability's adjusted mana cost (`PROBED_COSTS`, copied out; skipped while an X or a target is being tried). Forge: `ComputerUtilMana.beginSharedSources`/`endSharedSources` share `groupSourcesByManaColor` per player and `checkPlayable` (copied out), and the new `StaticSourceScope` lets `CostAdjustment`, `StaticAbilityAlternativeCost` and `StaticAbilityManaConvert` walk only the cards that have a static of the mode they look for, in the same order, the host read live; cleared after the stack statics are applied. Without a scope everything runs as before. `ActionSpace.shareManaSources` (default on) switches it all off. HeldPassBench new state, before / after: 161 / 14–19 ms at 500 Clues, 34 / 1.2–2.4 ms at 500 + 500 Treasures, Soldiers unchanged (0.3, 1.7, 2–3.5 ms). New `ManaSourcesTest` (10 checks): the same action list with sharing off and on, with and without the life fallback, on 6 boards, direct memo checks, and the 500-Clue held check under 30 ms. Break-it 12 of 13 caught | No | outer branch `cloud/mana-sources`; `engine/forge.patch` (`ComputerUtilMana`, `CostAdjustment`, `StaticAbilityAlternativeCost`, `StaticAbilityManaConvert`, new `StaticSourceScope`) and `engine/manabrew.patch` (`ActionSpace`, new `ManaSourcesTest`) regenerated | not built | the patches before it |
| 2026-11-17 (not built; tested as an overlay in `mtg-harness-test:l2-ai`) | big-turns-2 follow-up: a late runaway answer | Every queued action is tagged with the prompt it answers (`answersPrompt`, the session's prompt counter; internal to the harness, not the protocol). When the runaway question times out, its id is kept, and a yes/no tagged with it is dropped, so a click after the engine's 90 s can't answer the next yes/no question. The bridge takes the question down at 90 s (`RUNAWAY_ANSWER_SECONDS`) and tells the player that no answer counts as Keep going. New `BigTurnsTest` check `aLateAnswerToATimedOutQuestionIsDropped` (39); `anAnswerBetweenTimeoutsStartsTheCountOver` now answers the second question, not the timed-out one | No | outer branch `big-turns-2`; `engine/manabrew.patch` (Session) regenerated; branch `big-turns-2` (`cbe0365`, with `cloud/tie-offer`), merged on `engine-1120`: both patches regenerated from a source-level merge in a clean `fd16e2f` / `e7d2b93b` tree (base `82dc867`, no source conflicts), `git apply --check` clean; `ReplacementIndexTest` no longer calls the removed `Game.setRunawayTokensPerEffectCap` and makes its 1,000 and 2,500 timing tokens as piles of at most `Game.UNBOUNDED_TOKENS`, one effect each; `TieOfferTest`, `UnboundedTokensTest` and `HeldPassResponseTest` added to the `harness-tests.sh` defaults | not built | the patches before it |
| 2026-11-17 (not built; tested as an overlay in `mtg-harness-test:l2-ai`) | big-turns-2 follow-up: the held check's cost | `heldActionsChanged` measured with `HeldPassBench` (new, not a default class). Before: 13 ms at 500 Soldiers, 48 ms at 500 + 500, 586 ms at 500 Clues, 719 ms at 500 + 500 Treasures. Now it (1) skips the held actions before `canPlay` (`Card.getAllPossibleAbilities(..., skipIds)`, `ActionSpace.getPossibleActions(..., skipIds)`), (2) reads each card's mana abilities once a call (`ActionSpace.MANA_ABILITIES`), and (3) keeps its answer for one game state (`heldStateStamp`: the game's timestamp, the stack, turn, phase, priority player, mana pool, life, battlefield, hand and untapped counts), so the StackMerge gate and the held priority share one look. New state: 0.4 ms / 2.8 ms / 4.8 ms / 249 ms (500 Clues) / 95 ms (Treasures); same state: 0.1 to 0.2 ms. New `HeldPassResponseTest` check `aHeldInstantKeepsTheHold` (6) | No | outer branch `big-turns-2`; `engine/forge.patch` (`Card`) and `engine/manabrew.patch` (`ActionSpace`, Controller) regenerated | not built | the patches before it |
| 2026-11-16 (not built; tested as an overlay in `mtg-harness-test:l2-ai`) | big-turns-2 item 1 (infinite tokens) | One pile of tokens alike (`TokenPile.key`: controller, name, base P/T) and one token effect each make at most `Game.UNBOUNDED_TOKENS` = 500 (the benchmark's number), clamped in `TokenEffectBase.makeTokenTable` after the CreateToken replacements (doublers count). A clamped pile is marked in `Game.unboundedTokenKeys` (copied by `GameSnapshot`, pruned when the pile empties) and sent as `CardDto.unbounded`; the bridge sends it as `inf`, its log says "creates infinitely many X tokens (the engine stops counting at 500)", the table's stack badge says "x∞" with the hover "Infinitely many (the engine keeps 500 real tokens)". The token-limit ask and draw (`recordTokenRequest`, 100 a effect) are removed. New `UnboundedTokensTest` (15 checks) | **Protocol** (`CardDto.unbounded`, added in step 0) | outer branch `big-turns-2`; `engine/forge.patch` (`Game`, `GameSnapshot`, `TokenEffectBase`, new `card/TokenPile`) and `engine/manabrew.patch` (`InteractiveSnapshotExtractor`) regenerated, `git apply --check` clean | not built | the patches before it |
| 2026-11-16 (not built; tested as an overlay in `mtg-harness-test:l2-ai`) | big-turns-2 item 2 (runaway limits) | Every limit asks; the automatic draw at the fourth limit of a turn is gone. Limits: 5,000 triggers a turn, 2,500 cards a turn (the benchmark's numbers; were 25,000), and Forge's 1,000 items on the stack, which drew silently and now asks the same question. A timeout (`Session.RUNAWAY_ANSWER_SECONDS` = 90) counts as Keep going; two missed in a row in one turn draw (`RUNAWAY_MISSES_TO_DRAW` = 2). AI-only games still draw. A heap over 85% (`Game.RUNAWAY_HEAP_LIMIT`) draws at a limit without asking, and two card limits before an ask draw only then. Every engine draw sets `Game.getDrawReason` (chosen, unanswered, noPerson, heap, stuckLoop, tieForced, tieAgreed), sent as `gameView.drawReason`; the bridge's game-over words say it. The table's turn timer leaves the runaway question to the engine. Held passes: an exhaust hold ends when the held player's playable non-mana actions gain one (`ManaBrewInteractiveController.heldActionsChanged`). `BigTurnsTest` 38 checks, new `HeldPassResponseTest` (5) | **Protocol** (`drawReason`, added in step 0) | outer branch `big-turns-2`; both patches regenerated (`Game`, `MagicStack`; Session, Controller, extractor, `TieOffer`) | not built | the patches before it |
| 2026-11-16 (not built; tested as an overlay in `mtg-harness-test:l2-ai`) | big-turns-2 decision 8 (stuck-loop watchdog) | A mandatory loop that fires no trigger and makes no card (stress catalog #19) is caught: every ability resolution (`AbilityUtils.resolve`) and replacement run (`ReplacementHandler.run`) checks how long the game has gone without progress (a trigger, a card, a stack resolution starting, a priority, an answered question); past `Game.LOOP_WATCHDOG_SECONDS` = 60 it asks the same Keep going / End in a draw question. A yes gives it another 60 s; nobody answering draws (stuckLoop). 8 new `BigTurnsTest` checks on a fake clock | No | outer branch `big-turns-2`; both patches regenerated (`Game`, `AbilityUtils`, `ReplacementHandler`, `MagicStack`, `PhaseHandler`; Session) | not built | the patches before it |
| 2026-11-16 (not built; tested as an overlay in `mtg-harness-test:l2-ai`) | big-turns-2 + tie offer (merge) | `cloud/tie-offer` (`4e43c56`) merged into big-turns-2. One tie protocol, the cloud's: `GameViewDto.tieOffer` (`TieOfferDto`, `TieLockDto`, `TieOfferStatus`) and the directive `tieVote {voteId, accept}`. Step 0's overlapping `tieVote` view field (`TieVoteDto`, `TieVoteStatus`), `stalemate` (`StalemateDto`) and the `offerTie` directive are removed (`ProtocolDefaultsTest` now checks `offerTie` is refused); `drawReason` and `releaseHold` stay. The user's three open tie questions are built as the current behaviour, each behind one constant: `TieOffer.OFFER_WAITS_UNTIL_ONE_CAN_LOSE` (true: with three or more players the offer waits until at most one living player can still lose; a 2-player game is unchanged), `TieOffer.DECKING_BREAKS_LOCK` (true: a lock that doesn't stop a loss for drawing from an empty library, `cantLoseCheck(Milled)` false, isn't a lock; Platinum Angel still is), bridge `STALEMATE_EARNED_BY` ("everyone"; "locked" and "decliners" are the other two). `TieOfferTest` 27 checks (5 new; the per-signal checks pass the decking flag off, the vote and forcing checks build `TieOffer(game, false, false)`, the session checks take Red out first) | **Protocol** (the merged protocol; node and relay rebuilt together) | outer branch `big-turns-2`; `engine/manabrew.patch` regenerated from a source-level merge in a clean `fd16e2f` tree (side commits from big-turns-2's, the tie branch's and the merge-base `b9d3c34`'s patches, merged with git; conflicts in the Session constructor, `game/mod.rs`, `game_view_dto.rs` and `host.rs`), `git apply --check` clean; `forge.patch` unchanged; `TieOfferTest` added to the harness-tests.sh defaults | not built | the patches before it |
| 2026-11-17 (no image; built in a cloud session) | replacement last-state index (on the stress caps) | `ReplacementHandler.getReplacementList` finds each card's last-known state through a hash lookup built once per call (`LastStateIndex`; `FCollection.get` was a linear search per card), the same answer by construction; 1000 tokens 1.7 -> 1.2 s, 2500 tokens 7.5 -> 6.5 s. The quadratic cost left is the static-ability recompute per entering card (not changed: not provably identical). `ReplacementIndexTest` (a mixed doubler / Rest in Peace / Leyline / Master Chef board both ways), 3 break-its | Node only | outer branch `cloud/replacement-index`; branch `cloud/replacement-index` (`a6b5c84`), merged on `engine-1120`: both patches regenerated from a source-level merge in a clean `fd16e2f` / `e7d2b93b` tree (base `f0e03e5`, no source conflicts), `git apply --check` clean; `ReplacementIndexTest` added to the `harness-tests.sh` defaults | not deployed | the stress caps |
| 2026-11-16 (not built; tested as an overlay in `mtg-harness-test:l2-ai` with hand-mirrored generated classes) | engine-1120 merge: attack damage overflow | Found merging the stress caps onto the attack tax: a power at the 2^30 counter cap doubled by double strike wrapped to -2147483646 in `ComputerUtilCombat.damageIfUnblocked`, which the attackers question sends as `damage` (a u32 on the wire). `damageIfUnblocked` and `poisonIfUnblocked` now add the power bonus, double and add toxic poison in long, clamped with `GameEntity.capped`. `AttackTaxLethalTest.aHugeDoubleStrikerStaysAtTheCap` (fails on the unfixed file) | Node only (no protocol change) | branch `engine-1120` | not deployed | main's engine |
| 2026-11-17 (no image; built in a cloud session) | engine stress caps (on `engine1117-3hg`) | A human's mana X up to 999 by binary search (`ComputerUtilMana.determineLeftoverMana(..., cap)`; the AI keeps its own 99); at most 40 restore points, oldest dropped (about 2.8 MB and 11-16 ms a copy on a 2-player board); life, counters and Twice/Thrice/Times clamped at 2^30 (`GameEntity.capped`), sent clamped; the event ring 4096 (a full-ring snapshot about 463 KB and 14 ms). `StressCapsTest` 8 checks, 16 break-its | Node only (no protocol change) | outer branch `cloud/engine-stress-caps`; branch `cloud/engine-stress-caps` (`f0e03e5`), merged on `engine-1120`: both patches regenerated from a source-level merge in a clean `fd16e2f` / `e7d2b93b` tree (base `b9d3c34`, no source conflicts), `git apply --check` clean; `StressCapsTest` added to the `harness-tests.sh` defaults | not deployed | `engine1117-3hg` |
| 2026-11-17 (no image; built in a cloud session) | `engine1117-costbadge3` (no image ids) | On top of `engine1117-costbadge2`. Split and adventure halves, and the cheapest way. A split card in hand no longer gets `effectiveManaCost`: its first half was compared with the whole card's printed cost and always read cheaper (Fire // Ice untaxed read {1}{R}). New `SpellCostDto { name, cost, printed, mode }`. `CardDto.spellCosts`: each half of a split or adventure card where it may be cast, when one half's cost changed (the fuse whole left out). `PlayCost` now prices every way from a graveyard or exile: a permission, an alternative cost from that zone, aftermath, and each half. It sends the cheapest as `playCost`, `playCostName` (the half), `playCostPrinted` (the half's own printed cost) and `playCostOthers` (the rest). A half is priced in its own state: the card is set to it with no view update and set back, as Forge does when casting it (Stomp under Thalia, {2}{R}). `CostBadgeTest` 22 checks; break-it 24 of 24 | **Protocol** (`SpellCostDto`; `CardDto.spellCosts`, `playCostName`, `playCostOthers`, optional) | outer branch `cloud/followups-1`; `engine/manabrew.patch` regenerated (protocol `game/mod.rs`; harness `PlayCost`, `InteractiveSnapshotExtractor`, `CostBadgeTest`); `engine/forge.patch` unchanged; `git apply --check` clean on `fd16e2f` / `e7d2b93b` | not deployed | `engine1117-costbadge2` |
| 2026-11-17 (no image; built in a cloud session) | `engine1117-costbadge2` (no image ids) | The cost badge, phase 2 (docs/cost-badge-spec.md Step 5). New harness class `PlayCost`: a card its seat may play from a graveyard, exile or the library's top carries `CardDto.playCost` (the mana it costs cast from there now), `playCostMode` (`flashback`, `escape`, `foretold`, `plotted`, ..., `may play` for a permission, `free`) and, for a foretold card face down in exile, `playCostPrinted` (its face's printed cost), from that seat's view only. Phase 1's `effectiveManaCost` now shows reductions too: both costs go through `CostAdjustment.adjust(ManaCostBeingPaid, ...)` after the raises, except a spell whose reduction is a choice (assist, delve, convoke, improvise, waterbend, offering, emerge), which keeps the raised cost so no chooser is reached; a cost reduced to nothing reads `{0}`. `CostBadgeTest` 14 checks, break-it 13 of 13 | **Protocol** (`CardDto.playCost`, `playCostMode`, `playCostPrinted`, optional) | outer branch `cloud/cost-badge-2`; `engine/manabrew.patch` regenerated (protocol `game/mod.rs`; harness `PlayCost` new, `InteractiveSnapshotExtractor`); `engine/forge.patch` unchanged; `git apply --check` clean on `fd16e2f` / `e7d2b93b` | not deployed | the patches before it |
| 2026-11-17 (no image; built in a cloud session) | `engine1117-planarowners` (no image ids) | Each plane's owner from the engine. `Planechase.planarState` sends `ownerIds`, plane id -> its owner's player id (Forge's `Card.getOwner`, the player whose planar deck it came from; the plane card's own `ownerId` in a snapshot is its command zone's player). It is left out while no plane is in play. The bridge's 901.10 line ("<plane> leaves the game with <player>") takes it over its own tracking, which stays for an engine without it. `PlanechaseTest` 2 new checks (owner Blue's, controller White's, after White planeswalks to Blue's plane; none before the planes); break-it 4 of 4 | **Protocol** (`PlanarStateDto.owner_ids`, `Record<string, string>`, omitted when empty) | outer branch `cloud/followups-2`; `engine/manabrew.patch` regenerated (protocol `game/mod.rs`; harness `Planechase`, `PlanechaseTest`); `engine/forge.patch` unchanged; `git apply --check` clean on `fd16e2f` / `e7d2b93b` | not deployed | the patches before it |
| 2026-11-17 (no image; built in a cloud session) | `engine1124-depscans` (no image ids) | On top of `engine1124-staticpass`. The CR 613.8 dependency detection in a static pass (`GameAction.findStaticAbilityToApply`) tries each pair of a layer's statics: it applies one, filters the battlefield again for the other's affected cards, then undoes it. Every pair starts from the same state, so `DependencyScans` works out each static's battlefield filter (`getAffectedCards`) and conditions once per search, not once per pair; a static with an `Affected$` that applies to no card and no player changes nothing, so its pairs are skipped (no dependency possible); and the results are kept for the layer's next search while the static applied in between changed nothing. The rescan of a static after another is applied is still done in full. The order the pass settles on and Forge's dependency table are unchanged. On the 6 × 120 big board (714 permanents, 68 continuous statics, 46 in layer 6 with Titania's Song's real dependencies) one pass after a tap is 4.7 → 1.4 s (4,890 → 1,142 filters run), 2.6 → 0.6 s at 6 × 90 and 0.77 → 0.28 s at 6 × 60; the AI's {8} payment is 10.0 → 4.5 s at 6 × 120 and 5.0 → 2.7 s at 6 × 90. `GameAction.dependencyScanCache` (true) switches it off for tests; `getDependencyScans()` counts the filters run. `StaticAbility.appliesBefore` (the check `applyContinuousAbilityBefore` makes first) and `StaticAbilityContinuous.getAffectedPlayers` are public for it. New `DependencyScanTest` (9 checks: at most half the scans after a tap on a 33-static board, each static scanned once when none applies; the board and Forge's dependency table the same both ways for Titania's Song over attached equipment (its effect lasting the turn), Levitation / Sephara / Gravity Sphere in both orders, Sephara then Toby's conditional flying off and on, Humility and Opalescence, Mycosynth Lattice with Titania's Song and March of the Machines, and the big board through a tap and an untap). Break-it `tools/mutate-dependency-scans.js`: 7 of 7 caught by name. `BigBoardCheck` gets `-Dbb.depScans` and a `sample pass` mode. Node only (no protocol change). |
| 2026-11-17 (no image; built in a cloud session) | `engine1124-staticpass` (no image ids) | On top of `engine1122-tokenbatch`. A card moving to the battlefield runs the CR 614.12 lookahead (two full static passes: the card as it would be on the battlefield, and the reset) once per `ReplacementHandler.run`, not once for each of the 5 replacement layers: `replacementsByLayer` makes one list (`getReplacementList` with no layer) and splits it by each effect's layer, and the layers are still tried in their order (614.17 can't-happen, then 616.1b-e Control, Copy, Transform, Other). Until a layer has a replacement to apply nothing in the game changes, so each layer's list is the one its own lookahead found; once one applies, the event is run again with fresh lists, as before; a move a replacement itself made (`AbilityKey.ReplacementEffect`) keeps the old per-layer path (its own other choices). 12 → 4 static passes for a card entering; one effect's tokens 13 → 5. `ReplacementHandler.lookaheadPerRun` (true) switches it off for tests. The view's ability text per pass (`CardView.updateAbilityText`, most of a pass's cost in the benches) is already off in the harness (`GameRules.setRenderAbilityText(false)`, `ManaBrewEngineAdapter`): a pass on 2,045 permanents is 107 ms with it off, 3.5 s on; the benches now run as the harness does. New `StaticPassTest` (7 checks: the passes; the outcome the same both ways for Clone and Essence of the Wild under Authority of the Consuls, Grumgully, Doubling Season, Rest in Peace and Leyline of the Void, anthems, Humility then Opalescence, Urborg under Blood Moon, Painter's Servant, cards with their own enters-tapped and enters-with-counters); break-it `tools/mutate-static-pass.js` | No | outer branch `cloud/static-pass`; `engine/forge.patch` (`ReplacementHandler`) and `engine/manabrew.patch` (new `StaticPassTest`) regenerated; `git apply --check` clean on `fd16e2f` / `e7d2b93b` | not built | `engine1122-tokenbatch` |
| 2026-11-17 (no image; built in a cloud session) | `engine1122-tokenbatch` (no image ids) | On top of `engine1122-openinghand`. Making many tokens at once was quadratic: each token entering the battlefield ran 12 full static passes (`ReplacementHandler.getReplacementList`'s CR 614.12 lookahead and its reset, for each of the 5 replacement layers, plus `changeZone`'s two), each over the whole board, so 200 soldier tokens on a board of 4 anthems and lords took 20.7 s (2,400 passes). `TokenEffectBase` now makes one effect's tokens of one kind as a batch: the first enters as before; when no replacement effect could apply to it at any layer (`ReplacementHandler.MovedBatch`, decided by that token's own outer check only), the rest skip the enter-the-battlefield replacement check (copies entering at the same time: replacement effects of permanents entering simultaneously don't apply to each other, CR 614.12) and enter with the static checks held (`GameAction.setHoldCheckingStaticAbilities`, as Forge's state-based actions do for simultaneous deaths), and one pass runs after them. Each still triggers on its own (the zone change triggers wait and are collected and checked after the effect, as before) and gets its ETB counters. Not batched: copies of permanents, tokens attached as they're made, tokens made with counters (`WithCountersType`), and a kind where a replacement applied to the first. 13 static passes per effect at any size: 200 tokens 20.7 s → 0.33 s, 500 in 0.44 s. After review: a batched token's entry is taken again after the pass (`Zone.refreshAddedLKI`), because the enters triggers test that copy (CR 603.6b, `TriggerChangesZone`): before it, Elemental Bond and Garruk's Uprising missed 19 of 20 tokens made 4/4 by anthems; a batch starts only with the static checks off and always turns them back off, and an exception from the batch comes out as itself (a failure of the pass after it is added to it, suppressed). Known theoretical gap: a replacement effect whose applicability depends on how many creatures entered this turn (or another count the batch changes) is checked for the first token of a kind only; no card in the pool was found with such a Moved replacement. Counters for the tests: `TokenEffectBase.getTokensBatched`, `ReplacementHandler.getMovedChecks`. New `TokenBatchTest` (17 checks: also +3/+3 power triggers, an exception mid-batch, Torpor Orb, Hushbringer, Humility, a hold already on); `engine/checks/TokenBench.java` (measurement); break-it `tools/mutate-token-batch.js` 13 of 13 | No | outer branch `cloud/token-quadratic`; `engine/forge.patch` (`TokenEffectBase`, `ReplacementHandler`, `AbilityKey`, `Zone`) and `engine/manabrew.patch` (new `TokenBatchTest`) regenerated; `git apply --check` clean on `fd16e2f` / `e7d2b93b` | not built | `engine1122-openinghand` |
| 2026-11-17 (no image; built in a cloud session) | `engine1122-openinghand` (no image ids) | On top of `engine1117-aibudgets`. A picked starting hand (`mtg hand`, the companion page's Starting hand) is dealt as the opening hand, before the keep-or-mulligan question, instead of swapped in at the first priority. The bridge's `gameConfig` gives a player `openingCards` (card names); the node copies it to that player's start (`GameConfigPlayer.opening_cards` → `PlayerConfig.opening_cards`, `java_card_name`, left out when empty); the harness reads it (`PlayerConfig.withOpeningCards`) and sets it on Forge's `RegisteredPlayer` (`setOpeningCards`). Forge's `GameAction.startGame` puts the named cards on top of each player's shuffled library before the deal (`stackOpeningCards`): the deck's own copy where it has one, else a card created there (the deck grows by it); only the first starting-hand-size names count. A name is read as the card database reads it (`CardDb.getRules(name, true)`: any case, either face of a double-faced card, either half of a split card or the whole name), so a deck's split or double-faced card is its own copy; a name the database doesn't know is skipped. The keep-or-mulligan question shows them, and the London mulligan acts on them as on any hand. Other players are dealt as usual. A rewind to turn 1 keeps the hand (it is in the checkpoint). The node takes the `gameConfig` for one game. New `OpeningHandTest` (12 checks, after review: split and double-faced names, an unknown name, the created card in the game's tracking); Rust test `a_game_config_seat_gives_its_player_opening_cards`; bridge `test_bridge_opening_hand` in GATES (23 checks; the bridge compares hand names as the database does, `sameCardName`); break-it `tools/mutate-opening-hand.js` 22 of 22 | **Node only** (a `gameConfig` field the node reads; the relay passes `gameConfig` through unchanged, so it needn't be rebuilt) | outer branch `cloud/opening-hand`; `engine/forge.patch` (`GameAction`, `RegisteredPlayer`) and `engine/manabrew.patch` (`ManaBrewEngineAdapter`, `java_backend.rs`, new `OpeningHandTest`) regenerated; `git apply --check` clean on `fd16e2f` / `e7d2b93b` | not built | `engine1117-aibudgets` |
| 2026-11-17 (no image; built in a cloud session) | `engine1117-aibudgets` (no image ids) | On top of `engine1117-bigboard`. AI budgets on big boards (`docs/handoff/open-after-1121.md` §3). (1) The attack declaration: the defender choice (`AiAttackController.choosePreferredDefenderPlayer`, one combat prediction per opponent) runs on half of what is left of the declaration's budget (`AiController.halveCombatDeadline`, put back after) and, past it, takes the opponent with the least life with no prediction; `doAssault`'s attacker × blocker loops check the deadline and past it answer a cheap estimate (`cheapAssault`: each possible blocker, and its extra blocks, takes the biggest attacker it could, ground blockers only attackers without flying; is the rest lethal?). A combat prediction no longer makes the past-the-budget chump blocks: they are the real declaration's only (`AiBlockController.declareBlockers`). (2) The AI's real mana payment has its own budget, `Game.AI_PAY_TIMEOUT_MS` = 2000 (`getAIPayTimeoutMs`, never longer than `AI_TIMEOUT`; copied by `GameCopier`). Counters for the tests: `ComputerUtil.getCombatPredictions`, `getBoardEvaluations`, `AiAttackController.getAssaultChecks`, `AiController.getCombatShares`. Tests: `BigBoardFixesTest` 11 → 22 checks; `SharedTurnsPlayTest`'s full game records each combat when declared (a defender who can't block was never asked, so the white team's flyers went unseen) and runs with a 60 s AI budget; `ManaSourcesTest`'s 500-Clue held check is measured against the unshared path in the same run (under a tenth) instead of an absolute 30 ms. Break-it `tools/mutate-ai-budgets.js` 20 of 20; `tools/mutate-big-board-fixes.js` 13 of 13 | No | outer branch `cloud/ai-budgets`; `engine/forge.patch` (`AiAttackController`, `AiController`, `AiBlockController`, `ComputerUtil`, `ComputerUtilMana`, `GameCopier`, `Game`) and `engine/manabrew.patch` (`BigBoardFixesTest`, `SharedTurnsPlayTest`, `ManaSourcesTest`) regenerated; `git apply --check` clean on `fd16e2f` / `e7d2b93b` | not built | `engine1117-bigboard` |
| 2026-11-17 (no image; built in a cloud session) | `engine1117-bigboard` (no image ids) | On top of mana-sources. The big-board fixes from `docs/big-board-measurements.md`. (1) Checkpoints are capped by size: `min(40, CHECKPOINT_BUDGET_BYTES (250 MB) / (27 KB × cards in the game))`, oldest first as before; for example 23 at 400 cards, 10 at 900. (2) The AI's real mana payment has `Game.AI_TIMEOUT` as its budget: past it the rest of the payment holds the static checks (`GameAction.setHoldCheckingStaticAbilities`) and one pass runs when it ends, with the sources chosen as before. (4) `GameActionUtil.getAlternativeCosts` returns at once for the play ability of a land on the battlefield, which can't be played: on a board with a static affecting the stack it made a stack copy and ran two full static passes for every land in play. The action list is identical (`skipInPlayLandAlternatives` off compares). `MagicStack.add`'s per-mana-ability pass is left as it is, because skipping it isn't identical (a tap can change what statics apply); the payment budget bounds it. (5) Past the block declaration's budget, when the unblocked attack would be lethal, `AiBlockController` chump-blocks with its least valuable blockers, the biggest attackers first, until it wouldn't. `GameAction.getStaticPasses` counts passes for the tests. New `BigBoardFixesTest` (11 checks); BigBoardCheck before/after in `docs/handoff/big-board-fixes-report.md`; break-it 13 of 13 | No | outer branch `cloud/big-board-fixes`; `engine/forge.patch` (`GameAction`, `GameActionUtil`, `ComputerUtilMana`, `AiBlockController`) and `engine/manabrew.patch` (`ManaBrewInteractiveSession`, `ActionSpace`'s ThreadLocal setup inside its `try`, new `BigBoardFixesTest`) regenerated; `git apply --check` clean on `fd16e2f` / `e7d2b93b` | not built | mana-sources |
| 2026-11-17 (no image; built in a cloud session) | `engine1117-snapspeed` (no image ids) | On top of `engine1117-3hg`: the snapshot's combat flags (`cantBlock`, `cantAttack`, `mustAttack`) no longer rescan every card's statics for each creature. New harness class `CombatStatics` collects the active `CantAttack`, `CanAttackDefender`, `CantBlock` and `MustAttack` statics once per snapshot round (`SnapshotRound`, shared by the viewers of one wait) and runs Forge's own `apply*` checks on that list. A goaded creature and a "can't block alone" creature still go through Forge's `CombatUtil`. The output is byte-identical (the whole snapshot JSON at 1,000, 3,000 and 10,000 tokens). One viewer's snapshot: 102 → 42 ms at 1,000 tokens, 987 → 114 ms at 3,000, 13.4 s → 0.30 s at 10,000. `SnapshotSpeedTest` 9 checks, break-it 12 of 12 | no | outer branch `cloud/snapshot-speed` (engine/manabrew.patch only; forge.patch unchanged); branch `cloud/snapshot-speed` (`2e2b442`), merged on `engine-1120`: `engine/manabrew.patch` regenerated from a source-level merge in a clean `fd16e2f` tree (base `b9d3c34`, no source conflicts), `git apply --check` clean | not deployed | `engine1117-3hg` |
| 2026-11-16 (not built; tested as an overlay in `mtg-harness-test:l2-ai` with hand-mirrored generated classes) | big-turns-2 B (attack tax, split stacks) | The attack question now fills the step-0 fields: per attacker and legal defender `damage` (`ComputerUtilCombat.damageIfUnblocked`: pumps, double strike, prevention, 0 for infect and for a player who can't lose life), `poison` (`poisonIfUnblocked`) and, in Commander, `commander`; per defender `life` (a planeswalker's loyalty, a battle's defense; team life is mirrored), `poisonLeft`, `commanderLeft` per attacking commander (`getCommanderDamageToLose` minus the team's damage) and `canLose` (false under `cantLose` or `cantLoseForZeroOrLessLife`). Fix: cancelling one attack-tax payment no longer asks the whole declaration again (the mana-payment snapshot's restore replaced the combat with a copy whose attack constraints counted the already-tapped attackers as unable to attack, so `validateAttackers` failed and Forge re-asked and charged every attacker again); `payCombatCost` rebuilds the copy's constraints with the attackers untapped for the count. New `AttackTaxLethalTest` (12 checks: damage, pump, double strike, infect, prevention, commander, Platinum Angel, a planeswalker's loyalty, payment order follows the declaration order, a cancel leaves only that attacker home, 200 attackers in about 0.5 s). Bridge: the lethal-minimum tax question and its automatic payments; a token stack waiting for "whom?" splits among the players | node only (no new protocol field) | outer branch `big-turns-2b`; engine/manabrew.patch (ManaBrewInteractiveSession.java, ManaBrewInteractiveController.java, AttackTaxLethalTest.java, harness AGENTS.md) regenerated in a clean `fd16e2f` tree, `git apply --check` clean; `forge.patch` unchanged; `AttackTaxLethalTest` added to the harness-tests.sh defaults | not built | big-turns-2 step 0 |
| 2026-11-16 (not built; tested as an overlay in `mtg-harness-test:l2-ai` with hand-mirrored generated classes) | big-turns-2 step 0 (protocol fields) | Every protocol field of `docs/big-turns-2-spec.md` added with its default, so nothing changes yet: `CardDto.unbounded`; `AttackerOptionDto.damage` (`AttackDamageDto`); `AttackTargetDto.life`/`poisonLeft`/`commanderLeft` (`CommanderLeftDto`)/`canLose`; directives `offerTie`, `tieVote`, `releaseHold` (the harness reads and drops them); `GameViewDto.tieVote` (`TieVoteDto`), `stalemate` (`StalemateDto`), `drawReason`. Harness sends none of them (null/false). Bridge: `inf` on a card when `unbounded`, and `engineAttackData` keeps `damage`/`defenders`; nothing reads them. New `ProtocolDefaultsTest` (6 checks) | **Protocol** (node and relay must both be rebuilt: the relay drops a directive it doesn't know, and the java-builder image must regenerate the Java DTOs) | outer branch `big-turns-2`; `engine/manabrew.patch` regenerated in a clean `fd16e2f` tree, `git apply --check` clean; `forge.patch` unchanged | not built | the patches before it |
| 2026-11-16 (no image; built in a cloud session) | `engine1117-tie` (no image ids) | On top of `engine1117-3hg`: a tie offer when a player can't lose. New harness class `TieOffer`, rechecked at every priority question (`awaitPriorityAction`): Forge's `Player.cantLose()`, `canLoseLife()` false, `cantLoseForZeroOrLessLife()` with no poison (`canReceiveCounters(POISON)` false) and no opponent's commander, or a plain `DamageDone` / `Prevent$ True` replacement for that player. It offers the people a tie (an AI seat accepts); all yes ends the game as `GameEndReason.Draw` with each player's `intentionalDraw`. After a no, three full rounds (the turn coming back to the player whose turn it was at the no) with no progress (a life total down, poison, commander damage, a permanent leaving, a card from a library into a graveyard, a player losing) force the same draw. `TieOfferTest` 22 checks, break-it 24 of 24 | **Yes, optional:** `GameViewDto.tieOffer` (`TieOfferDto`, `TieLockDto`, `TieOfferStatus`; `serde(default)`, skipped when absent) and the directive `DirectiveInput::TieVote { voteId, accept }`. The relay parses directives against the protocol, so the relay must be rebuilt with the node | outer branch `cloud/tie-offer` (engine/manabrew.patch only; forge.patch unchanged) | not deployed | `engine1117-3hg` |
| 2026-11-16 (no image; built in a cloud session) | `engine1117-3hg` (no image ids) | main's engine + Three-Headed Giant: a revise round's title names the partner who changed the team's block (a team of three); `ThreeHeadedGiantTest` | Node only (no protocol change) | outer branch `cloud/three-headed-giant`; branch `cloud/three-headed-giant` (`b9d3c34`) merged on `engine-queue`: both patches regenerated from a source-level merge in a clean `fd16e2f` / `e7d2b93b` tree (base `1558cdb`, no source conflicts), `git apply --check` clean; `ThreeHeadedGiantTest` added to the harness-tests.sh defaults | not deployed | main's engine |
| 2026-11-16 (not built; tested as an overlay in `mtg-harness-test:l2-ai`) | big-turns (on top of Archenemy rules) | Big turns (`docs/big-turns.md`): a held exhaust pass also ends after 20 resolutions; at the runaway limit the active person is asked "Keep going" / "End in a draw" (3 a turn) instead of a silent draw; Forge `StackMerge` resolves up to 20 allowlisted alike items (fixed-number GainLife, nothing watching) back to back while every player is a person holding a pass | node only (no protocol change) | branch `big-turns` (outer repo); branch `big-turns` (`cee1f5f`) merged on `engine-queue`: both patches regenerated from a source-level merge in a clean `fd16e2f` / `e7d2b93b` tree (base: main's patches, no source conflicts), `git apply --check` clean | not deployed | engine1117-cap |
| 2026-11-16 (not built yet) | rewind card state (on top of the Archenemy patches) | A rewind now puts back what Forge's `GameSnapshot` never copied. Each card's state is copied both ways (`GameSnapshot.copyCardState`): counters (a creature kept counters put on after the point, and one that died came back with none; a planeswalker that died came back with no loyalty and died again), marked damage, the turn it entered its zone, its controllers (`Card.copyControllersFrom`: a creature stolen after the point stayed with the thief and sat on both battlefields; the zone move now takes a card out of whatever zone holds it), activation counts (`Card.copyActivationsFrom`: loyalty activations, "activate only once each turn", "triggers only once each turn"; trigger abilities mapped by trigger), remembered (it was appended, never cleared, and mapped into the snapshot's own game), imprinted, exiled cards, exiled-with/by, chosen cards/player/type/name/number; and, on the same card object only, until-end-of-turn effects with no static ability behind them (`Card.copyEffectsFrom`: power/toughness boosts and set P/T, keywords, hidden keywords, types, colours). Game state: the zones' entered-this-turn history (`Zone.copyTurnHistoryTo`: morbid, landfall counts, gravestorm), `Game`'s left-the-battlefield/graveyard lists and counters put on/removed this turn (`Game.copyTurnHistoryTo`: revolt, void), the phase counts (`PhaseHandler.copyTurnCountsTo`: first combat, first upkeep), extra phases (extra combats), the delayed triggers (`TriggerHandler.copyDelayedTriggersTo`: a Sneak Attack sacrifice that fired after the point comes back, one made after it goes), the until-phase commands (`Phase.restoreCommands`: the point's commands come back, commands made since are kept, so a pump from before the point still ends at cleanup), the monarch, initiative and day/night going back to nobody/neither (day/night set without firing its trigger, `Game.dangerouslySetDayTime`), the Ring's tempt count and ring-bearer, speed. New harness test `CardStateRewindTest` (23 checks; all 26 `harness-tests.sh` default classes pass on the overlay of `mtg-harness-test:l2-ai`); on the patches before it 21 fail; the other two (the monarch passing between players, a foretell undone) already passed there and stay as regression checks; with each fix taken out on its own, every fix fails its own checks by name (counters 3, damage 1, effects 3, activations 3, zone history 2, game history 3, controllers 1, zone move 1, monarch/day 1, remembered 1, exiled-with 1, delayed triggers 2, phase commands 1, turn in zone 1, Ring/speed 1, phase counts 1). Not changed: an until-end-of-turn effect on a card that changed zones after the point is dropped (its ending command holds the older object), `CardDamageHistory` (attacked/blocked/dealt damage this turn per creature), the per-card leaves-play/untap command lists, clone states of a clone that died after the point, the plotted flag, player keyword changes (still ended by their kept command), the achievement tracker and the Archenemy flag (set once per game) | no | outer repo engine/forge.patch (GameSnapshot.java, Game.java, card/Card.java, phase/Phase.java, phase/PhaseHandler.java, trigger/TriggerHandler.java, zone/Zone.java), engine/manabrew.patch (CardStateRewindTest.java, harness AGENTS.md); `CardStateRewindTest` added to the `harness-tests.sh` defaults; branch `rewind-audit` (`02496f5`), merged on `engine-queue`: both patches regenerated from a source-level merge in a clean `fd16e2f` / `e7d2b93b` tree (base `b68aae7`, no source conflicts), `git apply --check` clean | not yet | the patches before it |
| 2026-11-16 (not built; harness jar built in a cloud session) | First player | `gameConfig.firstPlayer` (seat index; node -> start request `firstPlayer`) names who takes the first turn in any game; in an Archenemy game without it the archenemy goes first (CR 904.6); absent, nothing changes. Refused: a seat that isn't one, or a seat that disagrees with a player's `goesFirst`. `FirstPlayerTest` 7 checks and a node test, each with a break-it | Node only (new optional `gameConfig.firstPlayer`; relay unchanged) | outer branch `cloud/first-player` (`8b1c3ec`), merged on `engine-queue`: both patches regenerated from a source-level merge in a clean `fd16e2f` / `e7d2b93b` tree (base `1e3882e`, no source conflicts), `git apply --check` clean; `FirstPlayerTest` added to the harness-tests.sh defaults | not deployed | the patches before it |
| 2026-11-16 (not built; harness jar built in a cloud session) | Archenemy view | Each player in an Archenemy game carries `isArchenemy`, `schemeDeckCount` (the order is never sent) and `schemes` (`{id, name, ongoing}`) while any are in motion; events get `how: setInMotion`, `abandoned` or `returned`. Forge `AbandonEffect` now fires the zone-change event. `ArchenemyViewTest` 7 checks and 2 protocol tests, each with a break-it | **Protocol** (`PlayerDto` gains three optional fields and `SchemeDto`; the node must be rebuilt, or it drops them) | outer branch `cloud/archenemy-view` (`3748b53`), merged on `engine-queue`: both patches regenerated from a source-level merge in a clean `fd16e2f` / `e7d2b93b` tree (base `1e3882e`, no source conflicts), `git apply --check` clean; `ArchenemyViewTest` added to the harness-tests.sh defaults | not deployed | the patches before it |
| 2026-11-16 (not built; harness jar built in a cloud session) | Archenemy scheme sweep | `ArchenemySchemeSweepTest` sets each of the 102 Forge schemes in motion through the session's prompts; all pass. Fix: `ManaBrewInteractiveController.chooseCardsToDiscardFrom` asks nothing for a discard of zero or fewer cards (Your Nightmares Are Delicious asked an opponent with 3 cards to discard -2, and the prompt refused every answer) | Node only (harness; no protocol change) | outer branch `cloud/archenemy-spike`, merged on `archenemy-spike-merge`: `engine/manabrew.patch` regenerated from a source-level merge in a clean `fd16e2f` tree (no conflicts), `git apply --check` clean; `ArchenemySchemeSweepTest` added to the `harness-tests.sh` defaults | not deployed | the patches before it |
| 2026-11-16 (not built; harness jar built in a cloud session) | Archenemy rules (on top of Archenemy plumbing) | A game is an Archenemy game when the start request says `"archenemy": true` (node: `gameConfig.archenemy`) or any player brings schemes. `Archenemy.schemeDecks` refuses a start with no archenemy, two archenemies, a scheme deck under 20 or with 3+ copies of a scheme, or shared team life (`sharedLife`, `sharedTurns`). `Archenemy.seat`: the archenemy starts at 80 in Commander and 40 otherwise unless the host named a life; the archenemy is alone on team 1 and everyone else on team 2 (request team numbers are overridden), so the others win together. No restore points in scheme games, as in Planechase (`recordCheckpoint` and the fix-op checkpoint). Non-scheme games: no change (every new path is behind a scheme deck or the flag). `ArchenemyTest` 14 checks (9 new), node test `a_game_config_archenemy_flag_reaches_java`; report `docs/handoff/archenemy-rules-report.md` | Node only (new optional `archenemy` in the start request and `gameConfig`; relay unchanged) | outer branch `cloud/archenemy-rules` (`5f71d19`), merged on `archenemy-rules-merge`: `engine/manabrew.patch` regenerated from a source-level merge in a clean `fd16e2f` tree (merge-base, branch and main patches each applied and committed, merged with git; one conflict, the `appliedVariants` signature line, taken from the branch with main's indentation), `git apply --check` clean; `forge.patch` unchanged | not deployed | the patches before it |
| 2026-11-16 (not built; harness jar built in a cloud session) | Archenemy plumbing (on top of the 2026-11-16 patches) | A player's scheme list reaches Forge: the node copies a deck's `schemes` section (as it does `planes`) or a `gameConfig.players[].schemes` name list into `players[].schemes`; the harness resolves each name to a Forge scheme (refusing any other card), applies `GameType.Archenemy` when any player has one, and gives the deck through the new `RegisteredPlayer.setSchemes`, so life stays what the request says (the 80/40 house rule goes through `startingLife`). Forge: `Player.isArchenemy` stays true once a scheme deck was dealt, even with every scheme in motion (plan §2.4), and `setSchemeInMotion` does nothing on an empty scheme deck instead of reading past it. `ArchenemyTest` 5 checks and 2 node unit tests, each with a break-it | Node only (new optional `players[].schemes` and `gameConfig.players[].schemes`; relay unchanged) | outer branch `cloud/archenemy-engine`, merged on `archenemy-merge` after the AI team attack and relay seat cap rows: both patches regenerated from a source-level merge in a clean `fd16e2f` / `e7d2b93b` tree (main and the branch each applied and committed, then merged with git; no conflicts in the Java, Rust or Forge sources), `git apply --check` clean; `ArchenemyTest` added to the `harness-tests.sh` defaults | not deployed | the patches before it |
| 2026-11-16 (not built yet) | engine1117-cap + AI team attack | On top of engine1117-cap + rewind draw count, in the same patches. The Forge attack AI now counts every creature the defending team can block with: with shared team life a defender's partner may block a creature attacking the defender (CR 805.10d, already in `CombatUtil.canBlock`), but `AiAttackController.getOpponentCreatures` listed only the chosen defender's creatures, so an AI sent a Grizzly Bears at a defender with no blockers into the partner's untapped Hill Giant. It now lists both partners' possible blockers when the game has shared team life (Level 1 and Level 2 2HG); free-for-all is unchanged. New harness test `SharedTurnsPlayTest` (5 checks): a rewind after the partner declared keeps the team's attack and drops a team extra turn taken after the point; a rewind to the partner's priority passes as a team; two AI partners attack together; the AI attacker counts the defending partner's blockers; a full AI-vs-AI 2HG Level 2 game (4 Forge AI, white flyers against green) plays to the end with one team winning, team turns alternating and both partners attacking in most combats. The rewind and team-attack checks passed before any change. Without the AI fix `anAiAttackerCountsTheDefendingPartnersBlockers` fails. `engine/checks/harness-tests.sh` now runs `SharedTurnsTest`, `SharedTurnsDevTest`, `SharedCombatTest` and `SharedTurnsPlayTest` by default | no | outer repo engine/forge.patch (forge-ai AiAttackController.java), engine/manabrew.patch (SharedTurnsPlayTest.java) | not yet | engine1116-teams3 |
| 2026-11-16 (not built yet) | relay seat cap 8 (M6 step 7) | The relay's `SetMaxPlayers` (`manabrew-server/src/lobby.rs` `set_max_players_sync`) clamps to 8 instead of 4, the same cap as room creation (`room.rs`), so the bridge's request for 5 or 6 seats works in a room the relay reset to 4 after a game. `reset_lobby_settings` still puts 4 back after each game. Only the lobby.rs section of `engine/manabrew.patch` changed (one hunk added, regenerated in a clean `fd16e2f` tree with the whole patch applied; `git apply --check` clean). No comment in the code; no relay test asserts the 4. `stack/compose.yml` default `SEATS` 4 → 6 (the node's room size; it spawns at most 5 AI) | Relay only (no protocol change); node unchanged. Rebuild the relay with the next engine image | outer repo branch `m6-seats` (engine/manabrew.patch, stack/compose.yml) | not yet | the relay tag before it |
| 2026-11-16 (not built yet) | engine1117-cap + rewind draw count | On top of engine1117-cap, in the same patches. A rewind now restores how many cards each player drew this turn: Forge's `GameSnapshot.assignPlayerState` never copied `Player.numDrawnThisTurn`, so after a rewind the count kept its later value and "second card each turn" triggers (Faerie Mastermind, live 2026-11-15, `bridge/game-log.txt` ~5473-5510) stopped firing. It now also copies the extra-draw count, cards drawn last turn and lands played last turn (new `Player.setNumDrawnThisTurn(drawn, extra)` and `getNumExtraDrawnThisTurn()`). Test `DrawCountRewindTest` (3 checks); with the copy line removed, `rewindRestoresTheCardsDrawnThisTurn` and `faerieMastermindTriggersOnTheSecondDrawAfterARewind` fail. Second pass, same day: the snapshot now copies every other per-turn player counter that `Player.onCleanupPhase` resets: draws this draw step, hand size at turn start, rolls and dice rolls, flips, explored, foretold, tokens created, investigated, scry, surveil, attractions visited, descended, ventured, tapped a land for mana, life-gain times, life gained by the team (the 2HG life house rule reads it), dealt combat damage since last turn, elemental bends, last turn number, spells cast this game (new setters on Player). Discarded and sacrificed this turn and spells cast since your last turn are lists of last-known-information copies that are in no zone, so they are copied as they are, not mapped; planes walked to, attacked players this and last turn and the creatures that attacked this turn are mapped to the other game's cards and players (new `Player.copyTurnHistoryToSnapshot`). Spells cast this turn (the storm count) was never restored: it is the stack's cast list, which the snapshot did not copy, and the old `addSpellCastThisTurn` loop only raised the spells-cast-this-game count (it ran 0 times on a restore, so nothing was double counted, and nothing was rolled back either). The stack's this-turn and last-turn cast lists are now copied (new `MagicStack.setSpellsCast`). Not copied: the zones' cards-added-this-turn history and the achievement tracker. Test `TurnCounterRewindTest` (8 checks); removing the team life-gain copy fails `rewindRestoresLifeGainedByTeam`, the scry copy fails `rewindRestoresTheScryCount`, the stack copy fails `rewindRestoresTheSpellsCastThisTurn` and `stormCountsFromTheCheckpointAfterARewind` | no | outer repo engine/forge.patch (GameSnapshot.java, player/Player.java, zone/MagicStack.java), engine/manabrew.patch (both tests) | not yet | engine1116-teams3 |
| 2026-11-15 (not built yet) | engine1117-cap | engine1117-block (2HG level 2, life house rule, joint team blocks) plus the runaway caps back to Forge's default 25,000 per turn: the harness no longer lowers them to 1,000 new cards / 5,000 triggers (Main and ManaBrewEngineAdapter). A real Second Harvest turn (about 112 tokens doubled) hit 5,000 and the game was ended as a draw, live 2026-11-15. The owner chose 25,000 | no | outer repo engine/*.patch (team-block patches from cloud/team-block + this hunk) | not yet | engine1116-teams3 |
| 2026-11-15 12:08 / (relay layers cached, 2026-11-14 12:51 stamp) | `engine1116-teams3` (`c156f48555ce` / `5b2f8fd69dc8`) | engine1116-teams2 + the 2HG house rule: a partner's life gain or loss counts as yours (triggers, this-turn counts, first time each turn, lifegain replacements), behind `GameRules.teamLifeEvents`, on in every `sharedLife` game | Node only (relay source unchanged) | tree `tmp/wt-2hghouse/tmp/eb-house`, branch `2hg-house` (`1806dd9` on `ba4da9e`), its `forge/` `2hg-house` (`02c1dad1` on `85bc8c3d`); outer branch `2hg-house-life` | not deployed | `engine1116-teams2` (`a904893325fc` / `5173c7e692c2`) |
| 2026-11-15 04:21 / (relay layers cached, 2026-11-14 12:51 stamp) | `engine1116-teams2` (`a904893325fc` / `5173c7e692c2`) | engine1116-teams + engine1115-2hgrules in one engine (the four 2hg-rules Forge commits and their harness tests cherry-picked) | Node only, as both parts | tree `tmp/wt-teams/tmp/eb1116-teams`, branch `teams-1116` (+ `6c97e3b`..`ba4da9e`), its `forge/` + `e7b32d36`..`85bc8c3d`; outer branch `teams-2v2-juggernaut` | not deployed | `engine1115b` |
| 2026-11-15 03:16 / (relay layers cached, 2026-11-14 12:51 stamp) | `engine1116-teams` (`0966b1c0d6cb` / `b07cf1600b20`) | Per-player rules for 2v2 Team Commander and Juggernaut: perks (hidden effect cards from Forge script lines), a player's own commander-damage limit, a named first player, `ReplaceBeginTurn` `ExtraTurn$ False`; on top of engine1115b | Node only (`gameConfig` fields through the node's serde structs; relay source unchanged) | tree `tmp/wt-teams/tmp/eb1116-teams`, branch `teams-1116` (`0569073`, `36617e3`, `4eb95da` on `44de312`), its `forge/` branch `teams-1116` (`7451885e` on `19931d89`); outer branch `teams-2v2-juggernaut` | not deployed | `engine1115b` (`c298b620cfd8` / `8f10863542e6`) |
| 2026-11-15 (2026-11-15 03:46 / relay layers cached, 2026-11-14 12:51 stamp) | `engine1115-2hgrules` (`01be70a2e78f` / `b3d530c62920`) | Two-Headed Giant rules audit against CR 810: team pay life (810.9h), can't win (810.8a), can't get poison (810.10c), opponents' poison once a team (810.10a), set life and redistribution one member a team (810.9d, 810.9f), proliferate one poison a team (701.34b) | Both rebuilt, no protocol change | tree `tmp/wt-2hgrules/tmp/eb-rules`, branch `2hg-rules` (`8b33391` on `44de312`), its `forge/` branch `2hg-rules` (`ec4266d5` on `19931d89`); outer branch `2hg-team-rules` | not deployed | `engine1115b` (`c298b620cfd8` / `8f10863542e6`) |
| 2026-11-14 16:00 / (relay layers cached, 12:51 stamp) | `engine1115b` (`c298b620cfd8` / `8f10863542e6`) | engine1115-2hg with the one Java comment taken out of `ActionSpace.getStackTargetCandidates` (the AGENTS.md rule); no code change | Both rebuilt, no protocol change (relay source unchanged) | tree `tmp/eb1115b`, branch `nocomment-1115` (`44de312` on `f995fab`), its `forge/` branch `nocomment-1115` = `19931d89`; outer branch `engine-nocomment` | deployed (the `:exile` image on 2026-11-15, see section 2; later engines replaced it) | `engine1115-2hg` (`fcb808036400` / `034587f1f7b1`) |
| 2026-11-14 12:49 / 12:51 | `engine1115-2hg` (`fcb808036400` / `034587f1f7b1`) | Two-Headed Giant Level 1 (shared life and poison, team loss, team blocks, team-lead start, 2HG Commander numbers) and the team plumbing (`gameConfig`, `teamRules`); the Forge AI blocks for its partner; on top of engine1114-rejoin | **Both** (protocol: `StartGameRequest` team fields, `GameViewDto.teamRules`, relay allow-list `gameConfig`) | tree `tmp/eb1115-2hg` in `tmp/wt-2hg`, branch `2hg-1115` (`4f4411c`, `f995fab`), its `forge/` branch `2hg-1115` (`ef17522a`, `7f3026cb`, `19931d89`); outer branch `2hg` | not deployed on its own; replaced by engine1115b, which carries it | `engine1114-rejoin` (or `engine1113`, the live one) |
| 2026-11-14 03:25 / (relay cached, 2026-11-12 20:07 stamp) | `engine1114-rejoin` (`3e8f2005bda9` / `4e47919e1966`) | A rewind brings back players who conceded or lost after the point; also carries planechase-fix-1113 (first build) | Node only (no protocol change; relay source unchanged) | tree `tmp/eb1114-rejoin` in worktree `agent-ac7d563c775ca72fd`, branch `rejoin-1114` (`866240c`, `0d6dfa3`, `df0e503`); bridge "is back in the game" line | not deployed | `engine1113` (`4d0f4dcaa0f7` / `d88922ebdd9f`) |
| 2026-11-13 02:07 / (relay layers all cached, 20:07 stamp) | `engine1113` (`4d0f4dcaa0f7` / `d88922ebdd9f`) | Combat flags once per snapshot round; delayed-trigger ids per viewer; face-down `unlockedDoors` blanked; no ownerless or targetless damage entries | Node only (no protocol change; relay rebuilt from the same tree, source unchanged) | tree `tmp/eb1113` in the outer worktree (`engine/manabrew.patch` regenerated); bridge `delayedOf` reads an empty text as hidden | **deployed 2026-11-13 09:37 UTC** (main 75fc8a2) | `engine1112` (`0306d683de26` / `58cf2e3da251`) |
| 2026-11-12 20:03 / 20:07 | `engine1112` (`0306d683de26` / `58cf2e3da251`) | Per-permanent card flags; effects, delayed triggers, storm and per-turn counts in the view; damage events in the feed | Node needed; relay optional (the old relay passes the new fields, proved live) | mb-wt-merge `86b9279`, `6b6d362`, `8fac2bb`, merge `ecf76ab`; no compile fix needed | **deployed 2026-11-12** (main `f66ba5e`, table `01875e13`, save `30d57321`) | `batch2-1112` (`975d62f6279e` / `57aa07a9b314`) |
| 2026-11-12 05:02 / 05:05 | `batch2-1112` (`975d62f6279e` / `57aa07a9b314`) = `:exile` now | Dungeon rooms and Planechase in the view; dungeon, initiative, planeswalk, chaos fix ops | Both | mb-pc `5356a42`, `62ac39e`, `4753e36`; outer `96e2c4c`, `044f77e`, `f46b12c` (bridge) | 2026-11-12 ~05:50, main `3ae38c3` | `batch1112` (`00d0a4d243ed` / `e6156e135032`) |
| 2026-11-12 03:39 / 02:59 | `batch1112` (`00d0a4d243ed` / `e6156e135032`) | Attack taxes, refusals and limits sent; defender choice names the attacker; draw and mill fix ops; mill triggers | Both | `a7d187a`, `efde6c7`, `6c06a04`, `5a13c18`, `30bd56e`, `ba5ad41`; outer `248165d`, `8d496c4`, `f44b8a4`, `153a6fc` | 2026-11-12 ~04:00, main `dd9f12c` | `walker` node (`c9295fcc7e1c`), relay `exile` as before (`dbfe69213fff`) |
| 2026-11-11 14:12 | `walker` (`c9295fcc7e1c`) | Debug-created planeswalker or battle enters with its printed loyalty or defense | Node only | outer `8fb86e6`; mb-pc sync `f8068c5` | 2026-11-11 14:40, main `bff272c` | `bugs1111` (`d718c138b924`) |
| 2026-11-11 02:53 | `bugs1111` (`d718c138b924`) | Harmless AI never casts; mayPlay for Mayhem, Harmonize, Beam me up, plotted cards | Node only | outer `4f1cbdf`; mb-pc sync `f8068c5` | 2026-11-11 ~05:00, main `496bc24` | `trek2` (`7d14533e3b79`) |
| 2026-11-10 20:30 | `trek2` (`7d14533e3b79`) | Four Star Trek card script fixes (Forge data only) | Node only | outer `8f741ad` | 2026-11-10 23:08, main `9ab42d3` | `trek2-prev` = `reveal` (`a8c9de3ee222`) |
| 2026-11-09/10 (unconfirmed) | `reveal` (`a8c9de3ee222`) | `mayPlay` only for cards the viewer may really play (Courser scry glitch) | Node only | `49450f1`, `6186d11`; outer `ee8caaf` | 2026-11-10, with release-1110 | `trek` (`ef61822078a0`) |
| 2026-11-09 12:08 | `trek` (`ef61822078a0`; relay `trek` `dbfe69213fff`) | Extra-turn queue kept on rewind; `extraTurnCount` counts the queue; Mindslaver prompts routed to the controller | Node only | `b2d3dd7`, `20770d2`; outer `bfba2e0` | 2026-11-09 ~15:00, main `829c900` | `trek-prev` (`d2b8b59eda17`) |
| 2026-11-07 | `trek` first build (`d2b8b59eda17`; relay `trek` `dbfe69213fff`) | Star Trek (TRK, TRC) data and Java in Forge | Node only | outer `bfba2e0` (patch, 11-09); forge-update doc | (unconfirmed; before 2026-11-09) | `forage` (`369481787d62`) (unconfirmed) |
| 2026-11-07 early | `forage` (`369481787d62`) | Optional exactly-N card choices decline instead of aborting the game | Node only | `f9b43fb`; outer `86d69c4` (patch matches this image) | 2026-11-07 early | (unconfirmed) |
| 2026-11-06 night | `dungeon2` (`07b502f6be48`) | Rewind restores dungeon rooms, completed dungeons and `venturedThisTurn` | Node only | `ebed03e`, `29d4c5c` | 2026-11-06 night | `dungeon` / `fixhand` (unconfirmed) |
| 2026-11-06 | `fixhand` (`2cc86784314b` / `d6d8b4f0f314`) | Free casts, lands and activations in the fix directive; `stateFix.dropped`; `free_cards` on a mulligan | Both | `20770d2` (committed 11-09); outer `86d69c4` | 2026-11-06 early | `fixhand-prev` (`a5533acce30c` / `da97369c8be0`) |
| 2026-11-05 | `cleave` (`a5533acce30c`) | "Cast X (Cleave)" and "(Prototype)" labels; optionalCosts | Node only | in `b7a42c8` | 2026-11-05 late | `altcost` (`09de165c85db`) |
| 2026-11-05 | `altcost` (`09de165c85db`) | Static alternative cost sent as `PlayCardMode_staticAlternative` | Node only | in `b7a42c8` | 2026-11-05 early | `debug2` (`c54eae420b74`) |
| 2026-11-04 night | `debug2` (`c54eae420b74`) / relay `debug` (`da97369c8be0`) | `createCard` state op for debug scenarios | Both | in `b7a42c8` | 2026-11-04 night | `debug-prev` (node `2fd9095ae6c8`, relay `4654279a025f`) |
| 2026-11-04 | `optcost` (`00d61a16cc50`) | Optional costs on the stack (unconfirmed detail) | Node only | in `b7a42c8` | 2026-11-04 | `trig` (`2fd9095ae6c8`) |
| 2026-11-04 | `trig` (`2fd9095ae6c8`) | `isTrigger` on stack items; clone `printedName` | Node only (relay unchanged) | in `b7a42c8` | 2026-11-04 | `costs`/`cause` line (unconfirmed) |
| 2026-11-03 later | `costs` (`a8f8030f17d6`) | Cost causes, foretell/plot/suspend `how`, draws settled per move | Node only | in `b7a42c8` | before 2026-11-04 (superseded by `optcost`) | `cause` (`e9760ef3ec03`) |
| 2026-11-03 | `cause` (`e9760ef3ec03`) | Move `cause`, `causeName`, `causeCardId`, `how: "mill"` on events | Node only | in `b7a42c8` | not swapped alone | `events2` (`a64692989fe2`) |
| 2026-11-02 later | `events2` (`a64692989fe2`) | `wasDestroyed`, owner from card, event ids | Node only | in `b7a42c8` | 2026-11-02 evening (first `deploy.js`) | `events` (`8e7f0717e2fa`) |
| 2026-11-02 | `events` (`8e7f0717e2fa`) | `GameViewDto.events` from `EngineEventLog` | Node only | in `b7a42c8` | 2026-11-02 | `events-prev` (`0523af3103a1`) |
| 2026-11-02 | `table` (`0523af3103a1`) | Phased-out cards sent; forced rewind; `gameLock` | Node only | in `b7a42c8` | 2026-11-02 | `table-prev` (`55db8188ff14`) |
| 2026-11-01 late | `race-fix` (`c8790f298f75`) | Snapshot-vs-game lock (rewind race) | Node only | in `b7a42c8` | folded into `table` | (n/a) |
| 2026-11-01 evening | `phase` (`55db8188ff14`) | Attack defender order; rewind restores phasing | Node only | in `b7a42c8` | 2026-11-01 evening | `phase-prev` (unconfirmed id) |
| 2026-10-31 evening | `friendly` (relay/node ids unconfirmed) | `free_cards` on a mulligan (friendly mulligans) | Both | none kept | 2026-10-31; **rolled back 2026-11-01** to `fm-prev` (node `5558c6183a27`, relay `4654279a025f`) | `fm-prev` |
| 2026-10-31 | `pt` | `printedPower`, `printedToughness` on CardDto | Node only | none kept | 2026-10-31 | `pt-prev` |
| 2026-10-30 | `rel` (`9b2708d7c2ca`) | Engine rebuilt from a clean upstream clone plus `engine/*.patch` | Both | outer `93e46d6` | 2026-10-30 (unconfirmed) | `rel-prev` (both) |
| 2026-10-29 | `animist`, `npe` (`8b8d6ff33d14` was the rebuilt npe image; `63789b68057e` animist) | Spider-Sense NPE guard; mana-99 playability; Animist's Awakening script cleanup | Node only | none kept | 2026-10-29 | `npe-prev`, `animist-prev` |
| 2026-10-27 | `text` | `currentText`, `printedName`, `encodedOn` on CardDto | Both | none kept | 2026-10-27 | `text-prev` |
| 2026-10-26 | `mana` | StateOp `mana { player, mana }` | Both | none kept | 2026-10-26 | `mana-prev` (both) |
| 2026-10-25 evening | `seat` | `seat_order` on StartGame; AutoPay ranks self-sacrificing sources last | Both | none kept | 2026-10-25 | `seat-prev` (relay), `rewind-prev` (node) |
| 2026-10-25 | `filter`, rewind fix | Filter-land playability; `Checkpoint.zoneOrder` | Node only | none kept | 2026-10-25 | `filter-prev`, `fd-prev`, `cc2-prev` |
| 2026-10-23 evening | `cc`/`cc2` | Cost Cancel (`ChooseCardsInput.cancellable`) | Both | none kept | 2026-10-23 | `sac`, `prev` (node); `prev` (relay) |
| 2026-10-23 | `exile` (first own images) | CardDto exile fields, `applyState` / `stateFix` directive | Both | none kept | 2026-10-23 | stock digests in `compose.yml` |

Docker images present on 2026-11-12 (read-only listing):

```
mtg-forge-node:engine1113               4d0f4dcaa0f7  2026-11-13 02:07:15   (added 2026-11-13)
mtg-relay:engine1113                    d88922ebdd9f  2026-11-12 20:07:48   (added 2026-11-13; every layer from cache)
mtg-relay:engine1112                    58cf2e3da251  2026-11-12 20:07:48
mtg-forge-node:engine1112               0306d683de26  2026-11-12 20:03:48
mtg-harness-test:engine1112             5a8646db5b1f  2026-11-12 19:36:54
mtg-relay:batch2-1112 / :exile          57aa07a9b314  2026-11-12 05:05:31
mtg-forge-node:batch2-1112 / :exile     975d62f6279e  2026-11-12 05:02:49
mtg-harness-test:batch2-1112            00474462f02a  2026-11-12 04:41:31
mtg-forge-node:batch1112                00d0a4d243ed  2026-11-12 03:39:22
mtg-relay:batch1112                     e6156e135032  2026-11-12 02:59:32
mtg-harness-test:batch1112              f53e6e4e2a57  2026-11-12 02:18:28
mtg-forge-node:walker                   c9295fcc7e1c  2026-11-11 14:12:29
mtg-harness-test:bugs1111               7f02a000edfd  2026-11-11 02:56:55
mtg-forge-node:bugs1111                 d718c138b924  2026-11-11 02:53:11
mtg-forge-node:trek2                    7d14533e3b79  2026-11-10 20:30:03
mtg-harness-test:trek2                  b1115850f1e4  2026-11-10 19:28:45
mtg-forge-node:trek                     ef61822078a0  2026-11-09 12:08:50
mtg-relay:trek                          dbfe69213fff  2026-11-05 23:00:04
mtg-relay:walker                        671e6315789a  2026-11-05 23:00:04
```

Older tags (`reveal`, `forage`, `fixhand`, `*-prev`, and so on) are no longer in the local image list, so their rollback
needs a rebuild. Their ids above come from the notes. `mtg-relay:walker` has a different id from `:trek` but the same
creation stamp; it was not the deployed relay (unconfirmed what differs).

## 4. Changes, newest first

### 2026-12-06 trample2: trample over planeswalkers owes the planeswalker its loyalty (built, not deployed)
- **The review's finding:** an independent verifier of `trample` found a rules regression. With "trample over
  planeswalkers" (`Trample:Planeswalker`: Thrasta, Tempest's Roar; Kevin, Questing Dragon) attacking a planeswalker,
  Forge's `Combat.assignAttackersDamage` appends the attacked planeswalker to the ordered blockers and makes the player
  the defender. `trample`'s `lethalDamageForAssignment` read `Card.getLethalDamage()` for it, which is 0 or less for
  a noncreature, so the validator accepted skipping the planeswalker (Thrasta chump-blocked by a 1/1 at a 3-loyalty
  walker: 1 to the blocker and the rest to the player). CR 702.19e: damage equal to the planeswalker's loyalty must be
  assigned to it before the rest goes to its controller. The old AI estimate returned the loyalty, so this was a
  regression of `trample`, never live.
- **Fix (`ManaBrewInteractiveController.lethalDamageForAssignment`):** a planeswalker that is not a creature is owed
  `max(0, loyalty - damage already assigned to it)` (Forge's `VAssignCombatDamage` reads the loyalty too). The
  default assignment uses the same function, so it now gives the walker its loyalty before the player.
- **Test:** `CombatDamageAssignmentTest.trampleOverPlaneswalkersOwesTheLoyaltyFirst` (Thrasta, Llanowar Elves blocking,
  Jace Beleren at 3 loyalty, 7 damage): the walker's lethal is 3, 1 / 6-to-the-player is refused, 1 / 3 / 3 is accepted
  and is the default assignment. **Break-it** (scratch copy without the planeswalker branch): caught by name
  ("planeswalker lethal: expected 3, got 0"); the other 8 checks pass either way.
- **Proof:** full `harness-tests.sh` in `mtg-harness-test:engine1135` on `tmp/eb-1136/forge-harness`: all 61 classes
  passed, 1,345 `ok` lines, log `tmp/harness-1136b.log`.
- **Build:** `engine/manabrew.patch` regenerated (115 files; forge.patch unchanged, 492). `docker build -f
  eb-1136/manabrew-rs/crates/self-hosted-node/Dockerfile --build-arg ENGINE_BUILD=eb-469287f366d4 -t
  mtg-forge-node:trample2 eb-1136` (log `tmp/build-1136-trample2.log`): node `d9eb0e5fdb45`, created 2026-12-06 11:53 EST. Not live-checked.
- **Deploy (not done):** `MTG_MANABREW=tmp/eb-1136 node tools/deploy.js --image trample2` with TTS closed and no game
  running. `trample` (`f56db4d98766`) is superseded and must not be deployed. **Rollback:** engine1135.

### 2026-12-06 trample: a trample assignment over a shield counter ended the game (built, not deployed)
- **The report:** table log 2026-12-06 10:04:54-59. White attacked with everything (Craterhoof Behemoth gave trample);
  Ashling, the Limitless (2/3, one shield counter since 10:03:04) blocked Neo Exdeath, Dimension's End (8/3). White
  answered "Auto-assign" to "assign 8 combat damage"; the bridge sent 3 to Ashling and 5 to AI 1, which is the rules'
  assignment. The engine thread died with `IllegalArgumentException: trample damage assigned before all blockers have
  lethal damage` (`ManaBrewInteractiveController.validateCombatDamageAssignment`), `runMatch` recorded the engine error,
  the relay reset the room, and the game was lost.
- **Root cause:** the validator (and the default assignment, `fallbackCombatDamage`) measured "lethal" with forge-ai's
  `ComputerUtilCombat.getEnoughDamageToKill(blocker, damageDealt, attacker, false, false)`, which is the AI's estimate
  of the damage that would actually destroy the blocker: for an indestructible blocker or one with a shield counter it
  returns `maxDamage + 1` (no amount kills it), and it also counts prevention. So no trample assignment of 8 could ever
  pass over Ashling, and the default would have put all 8 on her. CR 702.19c (and 510.1c) define lethal damage without
  any of that: toughness less the damage already marked and already assigned this step, 1 from a deathtouch source.
  Forge's own human dialog uses exactly that (`VAssignCombatDamage.getDamageToKill`: `Card.getLethalDamage()`, at most 1
  with deathtouch). The same game would have died over any indestructible blocker or a damage-prevention shield.
- **Fixed in the engine (`forge-harness`, `ManaBrewInteractiveController`):** `lethalDamageForAssignment(blocker,
  attacker)` mirrors `VAssignCombatDamage`'s rule and is used by both `validateCombatDamageAssignment` and
  `fallbackCombatDamage`. An assignment the harness still refuses (wrong total, out of order, trample before lethal, an
  unknown assignee, a refused skip) no longer leaves the game thread: `assignCombatDamage` logs it to stderr
  (`[mana-brew] combat damage assignment for ... refused, default assignment used`) and returns the default assignment
  (lethal to each blocker in order, the rest to the defender with trample, else to the last blocker). The parity
  runner's `DeterministicController` keeps forge-ai's estimate on purpose (the Rust engine mirrors it).
- **Test:** `CombatDamageAssignmentTest` (8 checks, added to `engine/checks/harness-tests.sh`'s default list): a shield
  counter blocker and an indestructible one need only their toughness; less than lethal before trample is refused;
  marked damage counts; deathtouch makes 1 lethal; the default assignment tramples over a shielded blocker; the live
  case end to end (the bridge's 2-and-4 answer over a shielded Grizzly Bears through the session and the controller is
  kept); a refused 1-and-5 answer comes back as the default 2-and-4 instead of throwing. **Break-it** (scratch copy, the
  old `getEnoughDamageToKill` lethal and no fallback): 5 of 8 fail, the end-to-end check with the exact live exception.
- **Proof:** full `harness-tests.sh` in `mtg-harness-test:engine1135` (Forge unchanged) on `tmp/eb-1136/forge-harness`:
  all 61 classes passed, 1,344 `ok` lines (1,336 on engine1135; the new class adds 8), log `tmp/harness-1136.log`.
- **Build:** tree `tmp/eb-1136` (a local clone of `tmp/eb-1135`'s pinned commits with main's patches applied, checked
  identical to `tmp/eb-1135/forge-harness` before the change), clean tree `tmp/eb-1136-clean`. Patches regenerated
  (`ENGINE_WORK_DIR=tmp/eb-1136 ENGINE_BUILD_DIR=tmp/eb-1136-clean bash engine/make-patches.sh`; forge.patch unchanged,
  492 files; manabrew.patch 115). Node only (no protocol change): `docker build -f
  eb-1136/manabrew-rs/crates/self-hosted-node/Dockerfile --build-arg ENGINE_BUILD=eb-44f8b45e0a51 -t
  mtg-forge-node:trample eb-1136` (log `tmp/build-1136-trample.log`): node `f56db4d98766`, created 2026-12-06 11:09 EST. Not live-checked against a running stack (the live stack was left alone).
- **Bridge (same day, not an engine change):** after an engine death the table stayed on "Thinking..." with the phase
  bar and turn clock up, and the concede and rewind went to the relay ("You are not in a room"). `stopGame` in
  `bridge/bridge.js` now ends such a game on the table (see its comment). A rewind after an engine death is not
  possible: the restore points are Forge snapshots inside the dead game, and the relay has reset the room.
- **Deploy (not done):** `MTG_MANABREW=tmp/eb-1136 node tools/deploy.js --image trample` with TTS closed and no game
  running (the relay keeps `engine1135`'s image; deploy retags the relay only when `mtg-relay:trample` exists).
  **Rollback:** engine1135 (`--image engine1135`, `MTG_MANABREW=tmp/eb-1135`).

### 2026-11-28 engine1135: the 2026-11-27 sweep's 22 engine findings (deployed 2026-11-28)
- **Source:** `tmp/swarm-2026-11-27/batches/engine.json` (22 findings). On top of engine1134c; work tree
  `tmp/eb-1135-work` (a copy of `tmp/eb-1134c-work`, which stays the rollback source), clean tree `tmp/eb-1135-clean`.
- **Fixed in the engine:**
  - `ActionSpace.canPayWithManaCostSources` (the payability fast path) counted every floating mana in the pool; it now
    counts only pool mana whose restrictions the spell meets (`Mana.meetsManaRestrictions`), as the battlefield sources
    already were. A Lightning Bolt was offered with only "creature spells" red mana floating and a Signet. The
    review's follow-up: the second path, `addFloatingManaSources` (behind `canPayManaCostFromCurrentSources`: an
    ability with a reserved sacrifice, `canPayManaCostWithReservedSacrifices`, `canPayManaOnly` and
    `DeterministicController`), counted every floating mana too; it now applies the same filter, so restricted pool
    mana no longer pays Mind Stone's draw ability.
  - `EffectsView.effects` has the viewer filter `delayed` got (open follow-up 1 of the engine1113 review): an effect
    whose source card the viewer may not see (a hand or library card) goes out with the name `Effect`, empty text, no
    `sourceCardId`, no `duration` and `untilEndOfTurn` false; an emblem stays whole. The review's follow-up: the first
    version kept the id and the source ability's fields, but a library card's id is in no zone entry (the library is a
    count) and a raw `Duration$` such as `UntilHostLeavesPlay`, or the Effect / Fog api behind `untilEndOfTurn`, tells
    what the card is; `delayed` already leaves a hidden `hostCardId` out, and the two now match. **Bridge:** with no
    `sourceCardId`, `effectMark` (`bridge/bridge.js`) treated the effect as open ("EFFECT", hover "Effect: (no
    text)"); the bridge now treats a non-emblem "Effect" with no text and no id as hidden, so it reads "RULES EFFECT"
    with no hover as on engine1134c (tests/test_bridge_hidden_effects.js, a deploy gate, broken and caught by name).
    A hidden skip or fog no longer reads "SKIPS NEXT TURN" / "FOG THIS TURN". Nothing leaks either way.
  - `applyState` resets the trigger suppression and the resolving flag in a `finally` (an `Error` from an op left all
    triggers off for the rest of the game). No `restoreState(before)` after an `Error`: the `Error` leaves
    `applyState` and the priority loop and ends the match in `runMatch` (`catch (RuntimeException | Error)`,
    `recordEngineError`), so no one plays on the half-applied state, and catching it to restore and play on would keep
    a game going after a StackOverflowError inside Forge (the heap guard owns out-of-memory).
  - TRK custom booster sheets: eight entries had a space before the `|` (`Dominion Infiltration |TRK|[349]` and seven
    more). Not dropped, as the finding said, but worse: `CardPool` makes a placeholder card with no set for a name that
    matches none, so those boosters held set-less placeholders. Spaces removed (`forge-gui/res/editions/Star Trek.txt`).
  - Relay: a `seat_order` that is not the room's players is logged (`warn`) instead of silently ignored; the game
    still starts in join order.
  - Doc fixes: the harness `AGENTS.md` said the event ring is 512 (it is 4096, `EngineEventLog.CAPACITY`, the stress
    caps' choice) and that a pass or timeout at the runaway question is the draw. The code is right and the doc was
    stale: big-turns-2 item 2 (2026-11-16, section 3) deliberately made a timeout Keep going with
    `RUNAWAY_MISSES_TO_DRAW` = 2 misses in a turn drawing, and dropped the per-turn ask count and the per-effect token
    limit; the prompt text, `docs/big-turns.md` and `BigTurnsTest` (`aTimeoutKeepsGoing`,
    `twoTimeoutsInARowInATurnDraw`) all say so. The doc now says it (and that the stuck-loop question's timeout is the
    draw). The first engine1135 build's `AGENTS.md` had the package-boundaries part of the file pasted into the effects
    paragraph (a JavaScript `replace` read the `$` + backtick in "`Duration$`" as "the text before the match"); the
    rebuild has the paragraph whole, with the effects filter sentence. The Rust doc comments on `engine_build` said "the image's tag"; it is `engine-build-id.sh`'s hash.
- **Fixed in mtg-tts (`engine/`):** `checks/HeadlessGameServer.java` answers an `Error` too (it caught only
  `RuntimeException`, so a StackOverflowError ended the server with no reply and the driver waited out its timeout;
  after a `VirtualMachineError` it replies and exits 3). `test-harness-local.sh` compiles the harness main sources
  fresh on every run, ahead of the jar, as `harness-tests.sh` does (it tested the jar's stale copies unless `REBUILD=1`).
  `checks/TrekCardsLoadCheck.java` fails with no edition named and on an edition with no cards (both passed checking
  nothing) and checks that every custom sheet line names a card of its set.
- **Tests repaired (each now able to fail; break-its below):**
  - `BigTurnTimingTest` printed PASS with no assertion: now 10 named checks (landfall and Second Harvest at 25 to 400
    Scute Swarms): every Scute's landfall on the stack, the triggers make tokens, Second Harvest under Adrix and Nev
    makes exactly `min(2n, 500 - n)` (the token pile cap).
  - `SnapshotGoldenTest`: the golden master re-recorded for the effects change (rows `snapshot effects viewer 1/2/-1`; the
    only rows that differed).
  - `PassiveAiTest`: new control `theAiAttacksWhereThePassiveAiHolds` (the plain AI attacks with the Hill Giant), so
    `thePassiveAiDeclaresNoAttack` no longer passes vacuously.
  - `PlayerRulesTest.perksAreHiddenFromTheCommandZoneAndEffects` first checks the view lists White's command zone and a
    commander in it.
  - `MayPlayVisibilityTest`: the 14 negative checks go through `notPlayable`, which fails when the card is missing from
    the view.
  - `ManaSourcesTest`: `sameBothWays` restores `shareManaSources` in a `finally`; the 10x wall-clock check became
    `theHeldCheckOn500CluesBuildsTheManaSourcesOnce`, counted work (`ActionSpace.getSourceBuilds`, Forge
    `StaticSourceScope.getIndexed`, both new counters): the shared held check builds the source lists at least 50
    times fewer than the unshared one and uses the static scope, which the unshared one never does, plus a generous
    half-the-time bound; new `restrictedPoolManaPaysOnlyTheSpellsItMay` and
    `restrictedPoolManaDoesNotPayAnAbilityThatSacrificesItsSource` (Mind Stone's draw: not offered with Beastcaller
    Savant's creature-spell mana floating, offered with a Forest's). `tools/mutate-ai-budgets.js` follows the
    rename.
  - Wall-clock ratios: `SnapshotSpeedTest` (1,000 tokens 3x, 3,000 vs 1,000 under 7x) keep their bounds (measured
    about 20x and 3x) and add counted work (one statics scan and one flag computation per creature per round, at
    every size); `SnapshotViewersTest`'s 10,000-token check counts the cards built (the first viewer builds every
    battlefield card, the next ones none) and its ratio drops from 3x to 2x (measured 5.5x); `TriggerBatchTest`
    `batchingIsFaster` counts the merged resolutions (at least 299 of 300 batched, none one by one) and only needs
    batched to be faster; `TokenBatchTest` timing sanity counts 399 of 399 batched and its bound goes from 15 to 60 s.
  - `EffectsViewTest`: new `anEffectFromAHandCardIsNotNamedToAnotherSeat` (Teferi's Protection from White's hand: White
    sees it with its source id and duration, Blue gets `Effect` with no text, id or duration, and the text once the
    card is in a graveyard) and `anEffectFromALibraryCardSendsNoSourceIdOrDuration` (the same card moved to White's
    library: neither seat gets the id, duration or name).
- **Skipped, with reasons:** a wrong-size answer to an optional card choice becoming "none chosen" is deliberate
  (2026-11-07 "optional exactly-N card choices", as Forge's human controller does; `OptionalCardChoiceTest` pins it).
  The `answersPrompt` stamp race is closed one layer up: the node refuses a response whose `prompt_id` is not the open
  prompt (`java_backend.rs`, `StalePrompt`), so a late click for prompt N never reaches the session once N+1 is out.
  A team block still invalid after the retries stands by design (`aRefusedTeamBlockIsAskedAgainThenStands`,
  `theTeamsBlockIsCheckedForTheSecondDefenderToo`): restrictions are cleaned by `finishBlockersDeclaration`, only an
  unmet requirement (Watchdog) can remain, and there is no safe legal-block generator to fall back to. The other
  wall-clock findings (`batched is not 3x faster`, the 15 s token bound) are covered above.
- **Break-its** (`tools/mutate-engine-docker.js --set sweep`, on `mtg-harness-test:engine1134c` with the Forge
  overlay, mutated copies only; log `tmp/mutate-1135-sweep.log`): 14 of 14 caught by name, every baseline passing (13 in the first run; the half-tokens row was redone after the `BigTurnTimingTest` bound became `min(2n, 500 - n)`, 1 of 1, replacing a pile-cap row the exact bound made unreachable): the
  passive AI attacking like the plain one (`thePassiveAiDeclaresNoAttack`); the command zone renamed
  (`perksAreHiddenFromTheCommandZoneAndEffects`); graveyards / exile not sent (`mayhemCardNotDiscardedIsNotPlayable`,
  `unplottedCardInExileIsNotPlayable`, both passed by absence before); the battlefield memo always rebuilt and no
  static scope (`theHeldCheckOn500CluesBuildsTheManaSourcesOnce`: 501 shared builds; 0 static indexes); restricted
  pool mana counted (`restrictedPoolManaPaysOnlyTheSpellsItMay`); the combat statics scanned per creature (both
  `SnapshotSpeedTest` timing checks, by count); every viewer building the cards again (the 10,000-token check, by
  count); nothing batchable (`batchingIsFaster`); no token batched (the token timing sanity, by count); an effect
  making half its tokens (`secondHarvest 25 Scute Swarms`); a hand card's effect named to every seat
  (`anEffectFromAHandCardIsNotNamedToAnotherSeat`). `TrekCardsLoadCheck` (run by hand in both images, scripts in
  `tmp/trek-check`): with no edition the old one printed PASS and the new one fails ("no edition named"); its sheet
  check fails on engine1134c's data naming all eight spaced entries and passes on engine1135's. The review's
  follow-ups (`--set review`, on `mtg-harness-test:engine1135`, log `tmp/mutate-1135-review.log`; the four files'
  sha256 the same before and after, `tmp/review-1135-hashes-before.txt`): 5 of 5 caught by name, every baseline
  passing: the pool filter off on the reserved-sacrifice path
  (`restrictedPoolManaDoesNotPayAnAbilityThatSacrificesItsSource`); a hidden effect's `sourceCardId` sent, and its
  source ability's duration sent (each caught by `anEffectFromAHandCardIsNotNamedToAnotherSeat` and
  `anEffectFromALibraryCardSendsNoSourceIdOrDuration`).
- **Build:** patches regenerated (`ENGINE_WORK_DIR=tmp/eb-1135-work ENGINE_BUILD_DIR=tmp/eb-1135-clean bash
  engine/make-patches.sh`; forge.patch 492 files, manabrew.patch 114), then `ENGINE_BUILD_DIR=tmp/eb-1135 bash
  engine/build-images.sh engine1135` (log `tmp/build-1135.log`, build id `eb-56c52844554c`): node `f0cccf63c2d0`, relay
  `26c9944116e4`; harness test `ebf1aa8c1f88` (`docker build --target java-builder`, log `tmp/build-harness-1135.log`).
  **Proof:** full `harness-tests.sh` in `mtg-harness-test:engine1135` on `tmp/eb-1135/forge-harness`: all 60 classes passed, 1,336 `ok` lines (1,321 on engine1134c; the new checks add 15)
  (`tmp/harness-1135.log`); `tools/live-check.sh engine1135 tests/live_phasing_check.js` (test stack 3) 29 of 29;
  `tests/test_engine_build_record.js` 18/18, `tests/test_alignment.js` 121/121, `tests/test_deploy.js` 52/52 (53/53 with
  `MTG_MANABREW=tmp/eb-1135-work`), all rerun on the rebuild after the review follow-ups (the first build,
  `eb-064bfc1c95dc`, is replaced under the same tag). The bridge is unchanged.
- **Deploy (not done):** `--image engine1135` with `MTG_MANABREW=tmp/eb-1135`. **Rollback:** engine1134c (`--image
  engine1134c`, `MTG_MANABREW=tmp/eb-1134c`).

### 2026-11-26 engine1134c: the AI's slow hand on a big board costs less; the 1134b "regression" was the AI's hand (deployed 2026-11-26 evening, main cc1d646)
- **The report:** the live Kykar stress (`tmp/stress/kykar-loop.js`) was much slower on engine1134b than on
  engine1133-heapdraw (pass 40 23.86 s against 9.76 s, pass 70 115.6 s against 30.5 s; `tmp/stress/run-1133.log`,
  `run-1134b.log`).
- **Cause: not an engine1134 change.** The game turns slow whenever the AI opponent's hand holds damage spells, which
  happens on every engine. On a private relay + node pair (`tmp/perf1134/prun.sh`, the driver's copy stopped at pass
  30, runs alternated between the two images), pass 30 took 15.27 / 16.56 (pass 29) / 13.48 / 6.20 / 6.07 s on
  engine1133-heapdraw and 1.77 / 6.75 / 17.96 (pass 28) / 15.27 / 5.79 s on engine1134b. Earlier engines show it too:
  engine1131's stress log has 15.14 s at pass 30, engine1132 and engine1133 5.49 and 6.03 s. Counters in a throwaway
  instrumented engine1134b node: a fast run spent 2.3 s in 1,952 AI decisions, a slow one 113.6 s in 2,117; the same
  number of decisions, about 50 times the cost each. Headless (`tmp/perf1134/bench-probe-x.js`, the Neheb deck the node
  gives its AI, a fixed seed) the three engines play the identical game (the same prompts and tokens every pass) and
  engine1133-heapdraw and engine1134b take the same time: seed 1 (a slow hand) 84.7 s against 86.4 s of game time,
  seeds 2 and 3 (fast hands) 41.3 / 44.2 s and 44.1 / 42.5 s.
- **Where the slow hand's time goes:** each AI decision runs `DamageDealAi` for every damage spell in hand, before the
  cost is checked (Forge's `canPlayAndPayForFace` order). That predicts the next combat (`ComputerUtil.evaluateBoardPosition`,
  `aiLifeInDanger`), and with no creature that can block, `AiBlockController.assignBlockers` still ran about ten full
  danger checks over every attacker (the Kykar board's 120 tokens); every damage prediction (`Card` and
  `Player.staticReplaceDamage`) also read each permanent's name up to 18 times, through the changed-name table.
- **Fix (Forge, behaviour unchanged):** `AiBlockController.assignBlockers` stops once no creature that can block is left
  (nothing it does after that can add a block); the two `staticReplaceDamage` loops read each card's name once;
  `Card.getName` skips the changed-name table when a card has no changed name. The headless games stay identical
  (prompts and tokens of every pass, three seeds). Seed 1 game time 86.4 s on engine1134b, 60.6 s with the fix (pass 19
  9.34 s to 6.16 s, 29% less); the fast seeds are unchanged (42.6 and 41.1 s). It does not remove the slow hand: the
  AI still weighs its damage spells every decision.
- **Tests:** `BlockBudgetTest` gains 3 checks (14 in all). Fails by name on engine1134b:
  `no blockers: a defender with no creature that can block works out no combat damage for its blocks` (the blocks asked
  120 pump costs where one danger check asks 12). Guards that pass on both: a defender with a Giant Spider still works
  the damage out; a Hill Giant renamed Furnace of Rath doubles predicted damage to a creature and to a player, and a
  Furnace of Rath renamed Hill Giant does not.
- **Break-its** (`engine/checks/mutate-in-image.sh` on `mtg-harness-test:engine1134b` with the Forge overlay, mutated
  copies only, originals checked by sha256 after, the unchanged control passes 14/14): 6 mutations, 6 fail named
  checks (no early return; an early return every time, which also fails 4 older checks; an early return only with no
  creature at all; `getName` ignoring changed names; the card loop reading the printed name; the player loop reading
  the source's name).
- **Build:** patches regenerated (`ENGINE_WORK_DIR=tmp/eb-1134c-work ENGINE_BUILD_DIR=tmp/eb-1134c-clean bash
  engine/make-patches.sh`; forge.patch 492 files, manabrew.patch 114), then `ENGINE_BUILD_DIR=tmp/eb-1134c bash
  engine/build-images.sh engine1134c` (log `tmp/build-1134c.log`, build id `eb-1b51db47fea9`): node `4d4ee3f8a82f`, relay `ced675d235c0`; harness test `40c4732d7633`
  (`docker build --target java-builder`, log `tmp/build-1134c-harness.log`). **Proof:** full `harness-tests.sh` in
  `mtg-harness-test:engine1134c` on `tmp/eb-1134c/forge-harness`: all 60 classes passed, 1,321 `ok` lines
  (`tmp/harness-1134c.log`); `tools/live-check.sh engine1134c tests/live_phasing_check.js` 29 of 29. The headless seed
  1 on the built test image: 61.8 s of game time (pass 19 5.96 s), the same game, heap 99 MB at pass 19 as on
  engine1134b. The bridge is unchanged. Deploy `--image engine1134c` with `MTG_MANABREW=tmp/eb-1134c`.
- **Live stress on engine1134c** (`tmp/stress/run-1134c.log`): 116 passes, 465 tokens, 231 mana, 5 runaway questions; pass 60 16.8 s, pass 90 38.9 s; no heap draw in 43 minutes; the driver's Crackle (X 78) won the game at 2604 s. engine1134b's run (`run-1134b.log`) drew the slow AI hand: 73 passes.
- **Rollback:** engine1133-heapdraw (`--image engine1133-heapdraw`, `MTG_MANABREW=tmp/eb-heapdraw`); engine1134b was live
  from 18:47 that evening until engine1134c replaced it.

### 2026-11-26 engine1134 / engine1134b: cast spells keep no board, batchable held runs go to the end (engine1134b deployed 2026-11-26 18:47, replaced the same evening by engine1134c)
- **engine1134b (jr-programmer-suite review of engine1134, same day):** the reader gate missed two cases and is fixed
  (Cast board below): a card that has rules was not read from its states (a copy of a reader whose original had left
  the game), and the `CastSA>` route to a cast ability's board was not a reader. The game scan now visits the cards
  (`Game.forEachCardInGame`, stopping at the first reader) instead of building `getCardsInGame()` per permanent cast.
  `heldRunBatches` uses the session's own `asksHuman` instead of a second copy of it. StackMerge's Moved-replacement
  exemption was checked against every script: no static grants a `Card.Self` Moved replacement to other cards entering
  (the only granted ones are a commander's own and Pulmonic Sliver's graveyard one), and every Moved `Destination` /
  `ExcludeDestination` value is a zone name, so nothing that can touch a token entering is let through.
  Two new `HeapGuardTest` checks (29 in all), both failing by name on engine1134:
  `aPermanentCastWithACopyOfAPresenceCardInTheGameKeepsTheBoard` (a Clone copying Orator of Ojutai, the Orator out of
  the game: engine1134 kept `null`) and `aSpellReadingItsCastAbilitysBoardStillReadsIt` (a `CastSA>Count$LastStateBattlefield`
  SVar reads the 4 Mountains as cast after two left). Break-its on `mtg-harness-test:engine1134` with the Forge
  overlay, originals checked by sha256 after, an unchanged control passes 29/29: 6 mutations, 6 fail named checks
  (engine1134's gate; no `CastSA>` clause; rules-only when a card has rules; the scan stopping at the first non-reader;
  `heldRunBatches` without `asksHuman` fails `anAiSeatKeepsTheTwentyCut`; without `holdsTopRun` fails
  `aRunOnePersonHoldsKeepsTheTwentyCut`).
  **Build:** patches regenerated (`ENGINE_WORK_DIR=tmp/eb-1134-work ENGINE_BUILD_DIR=tmp/eb-1134b-clean bash
  engine/make-patches.sh`, a clean worktree of `tmp/eb-1134`, forge.patch 492 files), then `ENGINE_BUILD_DIR=tmp/eb-1134b
  bash engine/build-images.sh engine1134b` (log `tmp/build-1134b.log`, build id `eb-b0494608ff19`): node
  `b28a69581f33`, relay `9eb23cee5e46`, harness test `bea0066eb45d`. **Proof:** full `harness-tests.sh` in
  `mtg-harness-test:engine1134b` on `tmp/eb-1134b/forge-harness`: all 60 classes passed, 1,318 `ok` lines
  (`tmp/harness-1134b.log`); `tools/live-check.sh engine1134b tests/live_phasing_check.js` 29 of 29. The bridge is
  unchanged from engine1134. Deploy `--image engine1134b` with `MTG_MANABREW=tmp/eb-1134b`; rollback as below.
- **Why:** engine1133's Kykar stress still grew per cast spell: every spell's cast ability (`MagicStack.addAndUnfreeze`,
  `cause`) kept the whole battlefield and graveyard as cast, and the stale card objects of the turn (through
  `thisTurnActivated` and token `triggeringObjects`) kept those boards alive, so a long turn on a big board grew about
  quadratically. The owner also approved dropping the 20-cut for held runs the engine can batch.
- **Cast board (Forge `MagicStack`):** four readers of a cast ability's board, all in `AbilityUtils`:
  `Count$LastStateBattlefieldWithFallback`, `Count$LastStateGraveyardWithFallback` (through the stack ability this one
  always falls back to the current graveyard, a Forge quirk kept as is), `Count$Presence_`, and the `CastSA>` prefix in
  front of `Count$LastStateBattlefield` / `Count$LastStateGraveyard` (`adjustTriggerContext`; no card uses it today,
  found in the engine1134b review). 17 cards use the first three. The
  cast ability now keeps the board only when the card's own script contains one of them, or, for a permanent spell,
  when any card in the game does (a clone entering as Orator of Ojutai). Every card is read from its rules (all faces)
  and from its current states (SVars, keywords, ability parameters), so a token, an effect, a copy and a mutated
  permanent count by what they are now (engine1134b: engine1134 read only the rules of a card that has rules, so a
  Clone copying an Orator of Ojutai that had left the game did not count). Not covered: a reader that enters the game
  after the spell is cast from outside it (a wish, a conjured card) and is then copied by that spell as it resolves.
  What the readers return is unchanged. A first try
  that only stored board-free copies in `thisTurnCast` changed nothing (the stale cards held the cast abilities) and
  was dropped.
- **Batchable held runs (harness `ManaBrewInteractiveSession.heldRunBatches`, `ManaBrewInteractiveController.heldUnlimited`):**
  when every player still in the game is a person whose hold covers the top item, and that item is one
  `StackMerge` would batch (eligible and not watched), the hold is not cut at 20 and the run resolves in one step. Any
  other run keeps the 20-cut until the minute rule. The bridge keeps `HELD_RESOLUTIONS = 20` and only rewords its
  chat lines; `docs/big-turns.md` section 6 records the decision (4.8).
- **Review nits:** `resolveAlike` clears the resolving flag in a `finally` (a draw thrown mid-batch left it set).
  `StackMerge` no longer counts a Moved replacement that cannot apply to a token entering (`ValidCard$ Card.Self`, a
  destination without the battlefield, or the battlefield excluded), so a land's own "enters tapped" and Rest in Peace
  stop no token batching; taplands without `ActiveZones` had stopped it from every zone, the library included.
  `Game.copyLastState(ZoneType)` prunes cleared weak references once the list doubles (64 minimum).
- **Heap (headless bench `tmp/heap1132/bench-probe.js --tokens 0 --cards "Monastery Mentor" --opponent person --held
  --passes 21 --probe 20`):** engine1133-heapdraw 119 / 137 / 182 MB at passes 0 / 8 / 20, 5,620 cards held of which
  5,323 not live, 2.04 M objects, 2,100 cards through `thisTurnCast > lastStateBattlefield`; engine1134 119 / 128 /
  143 MB, 3,520 cards (3,223 not live), 1.38 M objects, none through a cast ability's board.
- **Tests:** `TriggerBatchTest` gains 14 checks (47 in all) and `HeapGuardTest` 9 (27 in all); one `BigTurnsTest` check (`theSessionMergesOnlyWhileEveryoneHolds`) now expects a batchable run both players hold to go to the end. Failed by name on engine1133-heapdraw (9 checks): `restInPeaceDoesNotStopTokenBatching`, `aLandsOwnEntersTappedDoesNotStopTokenBatching`, `twoPeopleHoldingABatchableRunResolveItInOneStep`, `aThrowInABatchLeavesNothingResolving`, `theSpellsCastThisTurnKeepNoBoard` (10 board copies), `aLongTurnOfSpellsKeepsNoBoardPerSpell` (1,065), `aPermanentCastWithAPresenceCardInTheGameKeepsTheBoard`, `cardsWithoutRulesInTheGameDoNotMakeAPermanentKeepTheBoard` (Raise the Alarm tokens and a Fog effect), `costCopiesNothingKeepsAreLetGo` (10,006 references). Guards that pass on both and fail under a break-it: the refused-batching checks (Divine Visitation, Mondrak, Parallel Lives, Vorinclex, Blind Obedience), the 20-cut checks (a watched run, a run the engine would not batch, one holder, an AI seat), and the reader pins (Jaws of Stone, Undercity Upheaval, Orator of Ojutai, Scaleguard Sentinels's keyword). Scaleguard Sentinels does not get its counter in the headless test on either engine (Forge side, unchanged), so its check pins that its keyword keeps the board. Full `harness-tests.sh`: all 60 classes passed on `mtg-harness-test:engine1134` (09578c9d5af8); `tools/live-check.sh engine1134 tests/live_phasing_check.js` 29 of 29; bridge `test_bridge_big_turns` 44/44, `test_table_golden` 7 games / 1228 steps, `test_bridge_golden` 1106/1106.
- **Break-its** (`mutate-in-image.sh` runner on `mtg-harness-test:engine1134`, originals checked by sha256 after,
  unchanged controls pass): 20 mutations, 20 fail named checks (cast board: every cast keeps it, none does, a permanent ignores the other cards, keywords not read, only `Presence_` read, a card with no rules counts as a reader; the batch leaves the resolving flag on a throw; Moved replacements: all stop token batching, a card's own does, one to another zone does, none does; CreateToken and AddCounter dropped from `REPLACED_BY`; the prune never runs, the prune drops live references; the 20-cut: kept for a batchable run, dropped for a watched run, for a run off the allowlist, with one holder, with an AI seat).
- **Rollback:** engine1133-heapdraw (`--image engine1133-heapdraw`, `MTG_MANABREW=tmp/eb-heapdraw`).

### 2026-11-26 engine1133-heapdraw: a heap draw ends the game as a draw, not an engine error (not deployed)
- **Why:** on engine1132-heap the live stress rerun (`tmp/stress/run-1132.log`, `tmp/stress/run-1795679898100/`) went
  89 passes, about 350 tokens and 3 runaway questions in 24 minutes, and the new heap guard fired at 85% of 1,100 MB. The
  game was drawn in Forge, but the node logged `[mana-brew] interactive game error: Runaway game: 85 % of the heap in use
  ...` and `hosted engine exited with a fatal error`, and the client got kind `fatal`, not a game over.
- **Cause:** `endRunawayGame` ends the game (`setGameOver(Draw)`) and then throws `RunawayGameException` to unwind the
  game thread. Thrown from `checkHeap` inside `MagicStack.resolveStack` in `PhaseHandler.mainLoopStep`, nothing in
  Forge catches it, so it reached `ManaBrewInteractiveSession.runMatch`, which records every exception as the engine
  error, and the node's game-over poll (`getGameOver`) throws on an engine error. The older limit draws reached from
  the game loop took the same path (the 2026-11-25 stress runs' `30001 triggers` and `10001 triggers` draws were also
  `fatal` at the client); only draws tested by calling `Game` directly looked clean.
- **Fix (harness `ManaBrewInteractiveSession.runMatch`):** a `RunawayGameException` with the game over is the end of
  the game, not an error: no engine error is recorded, so the session reads game over, the outcome is a draw and the
  snapshot's `drawReason` says why. One that ended no game is still an engine error.
- **Review nits (Forge `Game.java`):** `checkHeap` returns at once for a game already over (it read the heap of a won
  game and turned it into a draw). The heap share now comes back from `heapShareAfterFree()` instead of being read
  from the static `heapAfterFree` after the lock, which another game's thread could overwrite. The free state stays
  static on purpose: the heap and the collector belong to the JVM, so one `System.gc()` every 5 s serves every game.
- **Tests:** `HeapGuardTest` gains 4 checks (18 in all). Two play a whole AI game in a real session
  (`ManaBrewInteractiveSession.start`, 20 Forest + 20 Llanowar Elves each, the heap reader full once an Elves is out).
  `aHeapDrawEndsTheSessionAsADraw`: no engine error, game over, outcome a draw, snapshot `drawReason` "heap".
  `aGameAlreadyWonReadsNoHeap`: a won game reads no heap. Both failed by name on engine1132-heap. Guards that pass on
  both: `anEngineFaultStillEndsTheSessionWithAnError` (a reader that throws) and
  `aRunawayExceptionThatEndedNoGameIsAnError`. Full `harness-tests.sh`: all 60 classes passed on `mtg-harness-test:engine1133-heapdraw` (6a2243c0852e); `tools/live-check.sh engine1133-heapdraw tests/live_phasing_check.js` 29 of 29.
- **Break-its** (`engine/checks/mutate-in-image.sh`, originals checked by sha256 after, an unchanged control passes):
  6 mutations, 6 fail named checks: the session reports a heap draw as an error, swallows every engine error, swallows
  every runaway exception, `checkHeap` reads a game already over, skips the free, returns the share before the free.
- **Rollback:** engine1132-heap (`--image engine1132-heap`, `MTG_MANABREW=tmp/eb-heap`).

### 2026-11-26 engine1132-heap: the heap guard between limits, a departed card keeps no board (not deployed)
- **Why:** on engine1131-batch the live stress run `node tmp/stress/kykar-loop.js --goal 500 --minutes 45` (Kykar +
  Monastery Mentor, one long turn, 60 held passes, 236 tokens, about 120 mana) ended at 2499 s with
  `java.lang.OutOfMemoryError: Garbage-collected heap size exceeded` ("hosted engine exited with a fatal error") instead
  of a draw. Passes slowed 82 s -> 126 s -> 185 s -> 310 s first (the collector thrashing). Output:
  `tmp/stress/run-1131.log`, `tmp/stress/run-1795669924038/`.
- **Cause 1, the guard:** `Game.heapNearlyFull` was read only in `askOrDraw`, that is when a limit asked (5,000 triggers,
  the card or stack cap, the watchdog). That turn reached one question (724 s) and never another, so the heap filled
  unchecked. The node is a GraalVM native image (G1, `-R:MaxHeapSize=1100m`, `FORGE_MAX_HEAP` in the node Dockerfile);
  the message is native-image's. The harness now logs `[mana-brew] heap at game start: max .. MB, in use .. MB` so the
  node log shows what `Runtime.maxMemory()` reports there.
- **Fix 1 (Forge `Game.java`):** `checkHeap()` at every `recordTriggerFired` and `checkLoopWatchdog` (each ability
  resolution and replacement run), at most once every `HEAP_READ_MILLIS` (50 ms of the loop clock), never after the game
  ended. Over `RUNAWAY_HEAP_LIMIT` (0.85) it frees first (`System.gc()`, at most once in 5 s, as before) and draws only a
  heap still over the limit: `drawReason` "heap", no question. Not at `nextCardId` (a game copy, such as a rewind
  checkpoint, makes cards too). The draw path is the existing one (`endRunawayGame`).
- **Cause 2, what grew** (headless bench below with a reflective walk from the adapter, `HeadlessGameServer` `heap` and
  `retainers` commands): `Game.copyLastState` makes LKI copies of every battlefield and graveyard into a new `Zone`, and
  each copy's zone is that `Zone`, which lists the whole board. A card that leaves the battlefield or graveyard keeps
  its copy for the turn (`leftBattlefieldThisTurn`, `leftGraveyardThisTurn`, the new zone's cards added this turn), and
  so a whole board of copies. Sacrificing a Spirit for mana (the cost's own copy, `copyLastState(ZoneType)`), Hullbreaker
  bouncing Sol Ring and the Top all did it, twice or more a pass, on a board that grew 4 tokens a pass: the heap grew
  with the square of the pass count. Top retainer at pass 20: 4,284 board copies through
  `Game.leftBattlefieldThisTurn > Card.currentZone > Zone.cardList` (of 9,514 copies not in the live game).
- **Fix 2 (Forge `Game.copyLastState`, `Zone.releaseLastStateCards`):** every zone copy made since the last
  `copyLastState()` (its own and `copyLastState(ZoneType)`'s, held weakly) has its card list emptied when the next one
  is made. The copies stay readable through the lists that hold them (`lastStateBattlefield`, a cost's table, a cast
  spell's last state); only `lki.getZone().getCards()` of an old copy is now empty (its zone type is unchanged).
- **Not fixed, the second retainer:** each cast spell's `castSA` keeps the whole last-state battlefield it was cast
  with (`MagicStack.addAndUnfreeze`, kept in `thisTurnCast`): 2,100 copies at pass 20, still growing with the square.
  Forge reads it after the spell resolves (`Count$LastStateBattlefieldWithFallback`, `Count$Presence_` for the
  "revealed or controlled a Dragon as you cast" cards' enters triggers), so dropping it is a rules change.
- **Measured** (`tools/kykar-loop-bench.js --tokens 0 --opponent person --held --cards "Monastery Mentor"`, the live
  driver's loop, headless HotSpot, heap after `System.gc()` each pass): engine1131-batch 120 MB at pass 0, 154 at 8,
  266 at 20 (146 MB in 20 passes, the step growing every pass); engine1132-heap 119, 137, 182 (63 MB, 57% less). Copies
  outside the live game at pass 20: 9,514 -> 5,323 (the rest: 2,100 cast spells' last state, about 2,100 in the 11
  rewind checkpoints, which do not grow within a turn). The native node reports `max 1100 MB, in use 46 MB, committed 394 MB` at game start (live-check, so `Runtime.maxMemory()` there is the 1,100 MB the 0.85 limit is taken of).
- **Tests:** new `HeapGuardTest` (14 checks): a full heap draws at a trigger between limits, at an ability resolving
  and at a replacement run, without asking; a card made reads no heap; 84% does not draw; a heap the collector frees
  does not draw; the heap is read once per 50 ms (1,000 triggers in one instant read it once, 49.999 ms later not
  again, 50 ms later again); an ended game reads none; a card that left the battlefield, one moved with a cost's copy
  and one that left the graveyard keep at most one copy; the latest last state keeps its board; Count$LeftBattlefieldThisTurn
  and revolt count the same; 60 departures from a 40-card board keep 60 copies (2,400 before). 11 of the 14 failed by name on
  engine1131-batch; the other three (a card made, the latest last state, the counts) hold on both. Full `harness-tests.sh`: all 60 classes passed on `mtg-harness-test:engine1132-heap` (5b5821c4d701); `tools/live-check.sh engine1132-heap tests/live_phasing_check.js` 29 of 29.
- **Break-its** (copies of Game.java/Zone.java compiled over the image with `engine/checks/mutate-in-image.sh`,
  originals checked by sha256 after): 12 mutations, 12 fail named checks: no check at a trigger, none at a resolution,
  no read throttle, the throttle off by one, reads after the game ended, no draw reason, no free before the draw, the
  old zones kept, a cost's copy not tracked, the new zones released, the release a no-op, graveyard zones kept.
- **Rollback:** engine1131-batch (`--image engine1131-batch`, `MTG_MANABREW=tmp/eb-batch`).

### 2026-11-25 engine1131-batch: a held run of identical simple triggers resolves in one step (not deployed)
- **Why:** a held run of hundreds of identical triggers (Monastery Mentor's prowess on 150 or 900 Monk tokens) still
  resolved one at a time in Forge, each with a priority round, a state-based-action check, a static pass and an LKI
  copy. The user: "33 triggers take a min but there's 600 triggers left so on that 34th trigger skips to 600", with
  the result identical to one by one.
- **Forge `StackMerge.java` (the big-turns merge, rewritten):** the allowlist is now GainLife (a fixed number, you),
  Pump (Defined Self, NumAtt/NumDef `+N`), PutCounter (Defined Self, P1P1, a fixed number, and the source has no -1/-1
  counter), Token (a fixed number, you, a plain token: one script, not legendary/world/planeswalker, toughness 1 or
  more, no triggers, statics or replacements, keywords only from `TOKEN_KEYWORDS`) and Mana (fixed colours, a fixed
  amount). Every item must be a `WrappedAbility` with no decider, no sub-ability, no targets, not optional, no
  intervening "if" or resolving check on its trigger (`IsPresent`, `CheckSVar`, `ResolvingCheck`, `OptionalDecider`
  ...), no controller change, and only the listed parameters; `alike` also needs the same API, the same activating
  player and equal parameters. `watched` turns it off when an active trigger answers the event (AbilityResolves and
  Always for every API; LifeGained; counter added/removed; ChangesZone other than a card's own "this enters",
  TokenCreated; ManaAdded), when an active replacement of the event exists (GainLife; AddCounter/RemoveCounter;
  CreateToken/Moved; ProduceMana), or when an active continuous static grants abilities, keywords or triggers on a
  condition or to cards picked by power, toughness, counters or life. "Active" is Forge's own `zonesCheck`: a card in
  a library does not count.
- **Forge `MagicStack.resolveAlike`:** the merge is no longer stopped at 19 by itself; the gate (`heldByEveryone`) is
  asked again after every item (`left = min(left - 1, gate)`), so a batch ends exactly where the held pass would: at
  the 20 before a run has been held a minute, at the end after it, and as soon as any player gains a new possible
  response. It also ends on a waiting or simultaneous trigger (a new object for the stack), on an item not alike, on a
  fizzle and at game over. One log line per batch: "N × <card> resolved at once: <ability>". Every item still calls
  `AbilityUtils.resolve` with its own source, so every trigger is counted when it fires and every card when it is
  made (the runaway caps see a batch as one by one).
- **Forge `TriggerHandler.watches(Predicate<Trigger>)`:** whether an active or delayed trigger passes a test.
- **Not proved, guarded:** static abilities are not re-applied between batched items. The guard is the static check
  above (condition parameters and words in `Affected`); a static that reads a batched change some other way would see
  the board only at the end. Targeted triggers are never batched. An AI or Manabot seat turns batching off.
- **Tests:** new `TriggerBatchTest` (33 checks): one by one twice and batched on the same board give one digest (life,
  poison, life gained, counters, mana pool, every card's zone, P/T, counters, keywords, tapped, controller, the
  per-turn trigger and card counts, the log) for prowess, self counters, Soldier and Monk tokens, mana, life gain, a
  source gone mid-run and watchers sitting in a library (those batched); and, not batched, with the guard that stops
  it named: a "creature enters" watcher, Anointed Procession, Doubling Season, Hardened Scales, a -1/-1 counter on the
  source, an optional trigger, a targeted trigger whose target left, a conditional static grant (Goddric), damage, a
  token with a trigger, an intervening "if", an extra parameter, a shrinking pump; 300 triggers in one step; the log
  line; the gate asked after every item; another player's run and the spell under the run not batched; the card and
  trigger caps; two people holding batch 20 at a time; a run held a minute goes to the end; an AI seat stops it; a
  response the mana pays for ends it; 300 prowess triggers 20.8 s one by one, 0.67 s batched. `BigTurnsTest` 48
  (the 20-at-once check now expects the whole run). Full `harness-tests.sh` on the new image: 59 classes, 58 passed
  first time; the 59th, `SnapshotViewersTest`, failed only its 3x timing check (2.8x, with a build and a bench
  running) and passed alone.
- **Break-its** (`tmp/make-mutants.js` style, copies of StackMerge/MagicStack compiled over the image, originals
  checked by sha256 after): 18 mutations, 17 fail named checks: no gate after each item, one more than allowed, the
  gate not counted down, across controllers, damage allowed, no trigger watchers, no replacement watchers, no -1/-1
  check, choices and intervening "if" allowed, no static-grant guard, any token, the log count off by one, every
  ChangesZone trigger ignored, other parameters allowed, a negative pump allowed, inactive replacements watching,
  inactive statics watching. The one that survives, dropping `hasFizzled` per item, is equivalent: an eligible item
  has no targets, and `hasFizzled` can only be true for a targeted one.
- **Measured** (`tools/kykar-loop-bench.js --opponent person --held --token w_1_1_monk_prowess --cards "Monastery
  Mentor"`, headless, harness-test images, a second job running in both): 150 Monks, 3 passes: engine1130-ff 29.5 s a
  pass (104 s game, 16.8 s snapshots), engine1131-batch 26.1 s (72 s game, 23.7 s snapshots), 72 prompts a pass both
  (one per 20-cut per person: the cut is kept). 900 Monks, 1 pass: engine1130-ff 894 s (863 s game, 30 s snapshots,
  67 prompts), engine1131-batch 341 s (292 s game, 49 s snapshots, 117 prompts): 2.6x faster; more prompts because
  each 20 now takes a fraction of the time, so the run reaches the one-minute rule later.

### 2026-11-25 engine1130-ff: heap check, trigger count, held runs go to the end after a minute (not deployed)
- **Why:** the Kykar stress runs (Kykar + Hullbreaker Horror + Third Path Iconoclast + Sensei's Divining Top loop, and a
  Monastery Mentor variant with 150 prowess Monk tokens) were asked "keep going?" long before anything ran away, and long
  chains of triggers took minutes. The user: anything longer than a minute should give the result.
- **Forge `Game.java` (Endstep patch 24 area):** `heapNearlyFull` reads the heap share; over `RUNAWAY_HEAP_LIMIT` (0.85)
  it runs `heapFreer` (`System.gc()`) at most once every `HEAP_FREE_SECONDS` (5) and reads again; only a share still
  over the limit counts as full. Tests: `Game.setHeapFreer` (null = `System.gc()`); `setHeapReader` now also resets the
  free time.
- **Forge `TriggerHandler.java`:** `runWaitingTriggers` called `game.recordTriggerFired()` once per `TriggerWaiting`,
  so every event counted, whether or not a trigger answered it (about 75 a spell in the Kykar loop for 3-4 triggers).
  Now `runSingleTriggerInternal` counts each trigger it runs (`triggersFired`, after `regtrig.triggerRun()`), and
  `runWaitingTriggers` records that many after each `runWaitingTrigger`. The caps (5,000 triggers, 2,500 cards, 1,000
  stack), the 60 s watchdog and the heap guard are unchanged, so a real loop of triggers still trips the limit.
- **Harness `PriorityFastForward`:** `topRunIds`/`topRunKey`/`runKey` (the top item and the items under it with the
  same controller, source name and `sourceAbilityText`; a spell is a run of one); `exhaustEnded(game, ids, unlimited)`,
  `limitReached`, `heldResolutionsLeft(game, ids, unlimited)`, `LONG_RUN_SECONDS = 60`. The held pass now ends when the
  item under the run is on top.
- **Harness `ManaBrewInteractiveController`:** `heldRunKey`, `heldRunSince`, `heldEndedAtLimit`, `heldClock`
  (`System::nanoTime`, swapped by tests), `heldRunLong()`. `holdPass` keeps the run's start time when the hold follows a
  hold of the same run that ended at the 20; any other answer starts it over. Once `heldRunLong()` the pass is not cut
  at 20 and goes to the end of the run. Every trigger still resolves in Forge, every player still gets priority after
  each, questions are still asked, and a new object on the stack still ends the pass.
- **Bridge `heldPass`:** holds when the top of the stack is a run of 5 or more (the whole stack had to be the run);
  `resolveStack.held` is the run's ids; the chat line now says "and after a minute only once the rest are done".
- **Repeat ×N is not skipped engine-side:** each Kykar pass needs the player's own answers (cast, pay, order), so there
  is no stretch of passes to hold.
- **Measured** (`tools/kykar-loop-bench.js`, new; `engine/checks/HeadlessGameServer.java` gained a `profile` command,
  a 2 ms sampler of the game thread): Kykar loop 23 prompts a pass, 1.92 s with 0 tokens (69.6 ms game + 21.2 ms
  snapshots a prompt), 3.09 s with 150 tokens (114.6 + 52.7 ms; the node builds about 4 snapshots a prompt); game
  thread at 150 tokens: Forge 38%, harness 56% (mana-payment snapshot, mana abilities, card-map sorting, action list),
  AI 6%. Mentor + 150 Monks (about 300 triggers a pass): 324 prompts, 30.6-33.4 s a pass without a hold (what the bridge sent before: the spell under the run blocked it), 39.7
  prompts and 18.6 s with the top-run hold (1.8x). Mentor + 900 Monks (about 1,800 triggers a pass, about 215 ms each),
  one pass held: engine1129 117 prompts, 415 s (385 s game, 30.3 s snapshots); engine1130-ff 54 prompts (29 held instead
  of about 90), 404 s (387 s game, 16.4 s snapshots): the minute rule halves prompts and snapshots, 3% faster headless,
  more live (4 node snapshot builds, a relay hop and a table redraw per prompt; not measured live). What is
  left is Forge's own resolution (about 69%: `CardCopyService.getLKICopy`, `Card.getTempToughnessBoost`), AI 8%, the
  response probe 4%.
- **Tests:** `BigTurnsTest` 48 checks (9 new: everyTriggerThatFiresCounts, anEventNoTriggerAnswersCountsNothing,
  aHeapTheCollectorFreesDoesNotDraw, theHeapIsFreedAtMostOnceInAWhile, aHeldPassEndsAtTheItemUnderTheRun,
  aLongHeldRunIsNotCutAtTwenty, aRunHeldForAMinuteGoesOnToTheEnd, aCatchUpKeepsTheMinute,
  anotherAnswerStartsTheMinuteOver); full `harness-tests.sh` on the new image and the published patches: 58 of 58 classes passed. Break-its (copies, originals
  checked by sha256), each failing named checks: engine1129's TriggerHandler (2 checks), no free before the draw (2),
  free on every read (1), the held pass covers the whole stack (1), a long run still cut at 20 (2), every hold starts
  the minute over (1), a plain pass keeps the minute (1). Bridge `tests/test_bridge_big_turns.js` 44 checks; the old
  whole-stack rule fails "a run on top of the spell under it: held".
- **Rollback:** engine1129.

### 2026-11-24 engine1129-jr: golden masters for the host package, three fixes (not built)
- **Why:** the first review pass (photograph, structure, simplify, correctness, claims, docs) over
  `forge-harness/src/main/java/forge/harness/host`, mainly `ManabrewProtocolAdapter`, `ManaBrewInteractiveSession`,
  `ManaBrewInteractiveController`, `InteractiveSnapshotExtractor`, `ManaBrewEngineAdapter`, `Perks`, `TieOffer` and
  `PriorityFastForward`. Plain-English summary: `docs/plain-english/engine.md`.
- **Photographs (stage 0), new test classes, all in `engine/checks/harness-tests.sh`'s default list:**
  - `GoldenFileTest`: the recorder. Rows are `<key>\t<escaped value>`; a changed value, a missing row, a row no
    longer produced, an empty recording, a missing file and a duplicate key each fail by name; an exception is
    recorded as `THROWS <class>: <message>`. 8 self-checks.
  - `ProtocolGoldenTest` (`protocol_golden.txt`, 353 rows): `decodeAction` over about 115 messages (every canonical
    type, malformed ones, and markers for a decoder that returns its input or changes it), `agentPrompt`,
    `runawayWords`, `describeEngineError`, `checkpointCap` on both sides of every boundary, `thinCheckpoints`,
    `invalidatedByExtraPhase`, `Perks.check`, and game starts through `parseStartGameRequest` +
    `configureTeamRules` + `configurePlayerRules` + `configurePlayer` for Constructed and Commander (every team
    rule, refusals, options, first player). Constants are read by reflection, so a compile-time constant changed in
    the source is seen.
  - `SnapshotGoldenTest` (`snapshot_golden.txt`, 70 rows): 14 boards (quiet, mixed, combat, hidden, flags, effects,
    stack, moves, secrets, tokens, lost, delayed, fixnoops, fixopsobject) on a three-seat game, each snapshot for
    viewers 0, 1, 2 and the spectator, plus the revision.
  - Both files were captured twice in separate containers, byte-identical. Re-record after a deliberate change:
    `-v "<dir>:/out" -e GOLDEN_WRITE=/out ... /harness-tests.sh ProtocolGoldenTest SnapshotGoldenTest` (the
    script's header), then read the diff before copying the files in.
  - **Graded:** `tools/mutate-engine-docker.js --set golden` (new set, copies only, the trees are never written):
    37 mutations, 36 caught by name. The miss is an equivalent program: removing `faceShownTo`'s
    `card.getController() == viewerPlayer` changes nothing, since it is called only for battlefield cards and
    Forge's `canFaceDownBeShownTo` already shows a face-down permanent to its controller there.
  - **Blind to:** concurrency (every fixture is single-threaded), the Rust side and the relay, real games over the
    wire, and Forge AI decisions (AI seats take no turns in the fixtures).
- **Fixes (stage 3, the golden rows changed on purpose):**
  - `translateColorDecision`: a single-colour answer takes the first colour with a count above 0; with none above
    0, the first key as before. `{"R":0,"G":1}` decoded as `R`, now `G`; `{"W":0}` (the shape every table sender
    uses, `{[colour]: amount}`) is still `W`.
  - `applyState`: a directive with `ops` missing, `null` or not an array is refused at decode
    (`IllegalArgumentException: applyState needs an ops array`, on the submitting thread, as other malformed
    directives are). Before, `"ops":null` reached `ManaBrewInteractiveSession.applyState`, whose
    `getAsJsonArray("ops")` threw outside its try on the game thread. The session also refuses a flat action
    without one, publishing `stateFix` `{applied:false, message:"the fix has no ops array"}`.
  - `InteractiveSnapshotExtractor.shownTo` for the spectator reads `getLastKnownZone()` when the card has no zone.
    Forge registers an `AtEOT` delayed trigger on an LKI copy of its host (`SpellAbilityEffect.registerDelayedTrigger`,
    `CardCopyService.getLKICopy`, which copies the last known zone but not the zone), so the spectator saw Sneak
    Attack's "Sacrifice Hill Giant at the beginning of the next end step." as a hidden entry with no text, while
    every player saw it.
- **Structure and tidy (stages 1 and 2, no behaviour change; the photographs and the full list pass unchanged):**
  - `ManaBrewInteractiveController`: the held pass (seven fields) is set in one place, `holdPass`, and cleared by
    `clearPassUntil` and `clearExhaust`, which `clearHeldPass` composes; before, three sites each cleared a
    different subset by hand.
  - `AutoPay.payBudget` and `InteractiveSnapshotExtractor.shareCards` are `volatile`, as
    `ActionSpace.shareManaSources` already was (tests flip them while a game thread reads them).
  - The public 10-argument `InteractiveSnapshotExtractor.snapshotJson` overload, unused, is removed.
  - Not applied: `TieOffer.VIEWS`, a static weak map the snapshot reads instead of being passed the session's offer
    (moving it means changing the snapshot entry point and every `TieOfferTest` read, and two offers on one game,
    as that test makes, overwrite each other's view; in a real game there is one offer per game, so it is harmless
    today); and the 11-parameter `snapshotJson` (a session-view record would fix its shape, together with the tie
    offer's view).
- **Claims (stage 3b), `forge-harness/src/main/java/forge/harness/AGENTS.md`:** the team-rules paragraph said
  `configureTeamRules` refuses a `poisonToLose` or `commanderDamageToLose` below 1; only `sharedLife` and
  `sharedTurns` read or check the game-level limits (`teams` and `teamTurns` ignore them; a seat's own
  `commanderDamageToLose` is refused below 1 in every game). The sentence was corrected rather than the code,
  since refusing ignored values could stop a room's start; it also lists all five rules now (`sharedTurns` and
  `teamTurns` were missing). The golden rows `start teams poison zero`, `start sharedLife poison zero`, `start
  commanderDamage zero` and `start teamTurns apart` pin each part. Reported, not changed (upstream code): the guide
  says never to call `checkGameOverCondition()` from inside an await, and upstream's concede path in the take core
  does.
- **A hole the grading found:** `HeldPassResponseTest`'s fixture set the held fields by reflection, mirroring the
  assignment, so a `holdPass` that forgot the offered actions passed. The fixture now holds through the real
  `holdPass` with an exhaust-stack `PriorityChoice`; that mutation fails `aNewInstantEndsTheHold`.
- **Tests:** `engine/checks/harness-tests.sh`'s default list (47 classes, 44 before) in `mtg-harness-test:engine1128`,
  `--cpus 2`: 47 of 47 before the fixes (1137 `ok` lines, 589 s) and 47 of 47 after (1150 `ok` lines, 457 s).
- **Files:** `ManabrewProtocolAdapter`, `ManaBrewInteractiveSession`, `ManaBrewInteractiveController`,
  `InteractiveSnapshotExtractor`, `common/AutoPay`, `AGENTS.md` (harness), `HeldPassResponseTest`; new tests `GoldenFileTest`,
  `ProtocolGoldenTest`, `SnapshotGoldenTest` and `src/test/resources/golden/*`. Outer repo:
  `engine/manabrew.patch`, `engine/checks/harness-tests.sh` (default list, `GOLDEN_WRITE`),
  `tools/mutate-engine-docker.js` (`--set golden`). No protocol, Rust or Forge change.
- **Rollback:** engine1128 (`tmp/eb-1128`). (Written as "not built or deployed" on 2026-11-24; it was built and deployed 2026-11-24 23:36 as `engine1129`, 59 classes passing, see the section 3 row.)

### 2026-11-18 engine1128: engine1125 + engine1126 + engine1127-longtail + engine1128-gift, built (not deployed)
- **What:** the engine local main carries in `engine/manabrew.patch` and `engine/forge.patch` at `cb1cbfc` (the patches
  last changed in `43ebaad`, the merge of `cloud/gift-targets`):
  - `engine1125` (the live engine, the eight-branch merge);
  - `engine1126` (`engine1126-chumpteam` + `engine1126-teamchoices` with its review fixes: the controller chooses
    "the active / attacking / defending player" with shared team turns, CR 805.9, 805.10c, 805.10e);
  - `engine1127-longtail` (CR 800.4m durations of a player who left, with shared team turns; `getActiveTeam` drops a
    gone first seat);
  - `engine1128-gift` (a Gift spell whose targets depend on the gift is offered when its targets fit with the gift
    promised: Long River's Pull against a noncreature spell, Into the Flood Maw against a noncreature permanent).
  No protocol or Rust change; the relay is rebuilt from the same tree as for earlier images.
- **Before the build (cloud agent s2, on a tree built from these patches):** harness `--all` 56 of 56,
  `common.GiftTargetsTest` 11 of 11, mutations `tools/mutate-gift-targets.js` 10 of 10, `tools/mutate-team-choices.js`
  34 of 34, `tools/mutate-long-tail.js` 15 of 15 caught.
- **Build** (as engine1125; a fresh tree from the pinned sources, both patches applied, LF line endings, since
  `build-images.sh` fetches with `core.autocrlf false`):
  `ENGINE_BUILD_DIR=$PWD/tmp/eb-1128 bash engine/build-images.sh engine1128` (log `tmp/build-1128.log`). That first run
  fetched and patched the tree, then the node build stopped at once with BuildKit's "frontend grpc server closed
  unexpectedly" (a Docker hiccup, nothing in the tree). Re-run by hand on the same tree with the same build id
  (`tmp/build-1128b.log`): `docker build -f tmp/eb-1128/manabrew-rs/crates/self-hosted-node/Dockerfile --build-arg
  ENGINE_BUILD=eb-efe5e365beb2 -t mtg-forge-node:engine1128 tmp/eb-1128`, then the relay with
  `-f tmp/eb-1128/manabrew-rs/crates/manabrew-server/Dockerfile -t mtg-relay:engine1128`. Then the test image:
  `docker build --target java-builder ... -t mtg-harness-test:engine1128 tmp/eb-1128`. One build at a time.
- **Images:** node `mtg-forge-node:engine1128` `83edeb7f04e5` (sha256:83edeb7f04e57a0180a49eb9594bf90cf06b1754c87f1566a26b83f89fd31cbd,
  created 2026-11-18 07:25 EST), relay `mtg-relay:engine1128` `fe8ef72497aa`
  (sha256:fe8ef72497aaed414bcc72bf717b75e9e020ef1e79f056005d0506f33dc84740; its layers come from the cache, the creation
  stamp is engine1124's/1125's 2026-11-17 13:43:41, relay source unchanged), harness test `mtg-harness-test:engine1128`
  `171ba63f644b`. Engine build id `eb-efe5e365beb2` (engine1125: `eb-a26991097a96`).
- **Proof (local, 2026-11-18):**
  - Harness: every class under `forge-harness/src/test/java` (56, the same set as `test-harness-local.sh --all`) through
    `engine/checks/harness-tests.sh` in `mtg-harness-test:engine1128`: **56 of 56 classes passed**, 803 `ok` lines;
    `common.GiftTargetsTest` 11 of 11, `TeamChoiceTest` 31, `LongTailTest` 18, `BlockBudgetTest` 11 (log
    `tmp/harness-1128.log`).
  - Live, on test stack 3 (`LIVE_STACK=3`, port 9447, containers `mtg-test-*-3`; the live stack untouched):
    `tools/live-check.sh engine1128 tests/live_phasing_check.js` **29 of 29**, `tests/live_events_check.js` **51 of 51**
    (engine1125's own counts), and the new `tests/live_gift_check.js` **6 of 6**: two human seats; T casts Divination,
    C is offered "Cast Long River's Pull", is asked "Promise Gift – Gift something", the only target is the spell
    (`engine-stack-4`), Divination goes to T's graveyard, Long River's Pull to C's, and T's hand goes 7 -> 8 (the gift's
    card, not Divination's two). The same check on `engine1125` fails its first check ("Long River's Pull not offered").
    Logs `tmp/live-live_*_check-engine1128-3.log`. (`tests/live_gift_check.js` is in the working tree, not in this
    commit.)
- **Not checked live:** Into the Flood Maw, the team choices and the long-tail rules (harness only; no live check of
  them exists yet).
- **Backup:** `D:\MTG-Engine-Backup\2026-11-18` (578 MB): both images (`docker save`), the pinned source archives,
  both patches, `build-images.sh` + `engine-build-id.sh`, a bundle of mtg-tts main, README.txt, SHA256SUMS.txt.
- **Deploy:** `node tools/deploy.js --image engine1128` with `MTG_MANABREW=tmp/eb-1128` (TTS closed, no game running).
- **Rollback:** `--image engine1125` with `MTG_MANABREW=tmp/eb-1125`.

### 2026-11-16 big-turns-2 items 1 and 2, decision 8: infinite tokens, runaway limits, the stuck-loop watchdog (not built)
- **Why:** `docs/big-turns-2-spec.md` items 1 and 2 and the user's decision 8; the numbers are the benchmark's
  (`docs/big-turns-benchmark.md`): 500 tokens a pile and an effect, the trigger ask at 5,000, the card ask at 2,500, the
  exhaust batch still 20.
- **Infinite tokens (item 1):**
  - `Game.UNBOUNDED_TOKENS = 500`. `TokenEffectBase.makeTokenTable` counts each pile on the battlefield
    (`TokenPile.key`: controller id, name, base power/toughness; tapped, counters and damage left out) and makes at most
    `min(500 - pile, 500 - made by this effect)` of each cell, after the CreateToken replacements, so doublers count.
  - A cut cell marks its pile in `Game.unboundedTokenKeys`: game state, copied by `GameSnapshot.copyGameState`
    (rewinds keep it), pruned when no token of the pile is left (a wipe clears it, a sacrifice keeps it).
  - Cut tokens are never made, so they never fire enter triggers or count toward the card limit; counts (`Count$Valid`)
    see the real 500. A stolen token gets its new controller's key and isn't infinite.
  - `InteractiveSnapshotExtractor` sets `CardDto.unbounded`; the bridge sends `inf` and logs "creates infinitely many
    X tokens (the engine stops counting at 500)"; the renderer's stack badge says "x∞" (`engineInfText()`, which reads "xINF" when
    `ENGINE_INF.ascii` is set, for TTS's font drawing a box: not yet seen on real TTS) with the hover "Infinitely many (the engine keeps 500 real tokens)".
  - Removed: `recordTokenRequest` and its per-effect ask (100 copies), `DEFAULT_RUNAWAY_TOKENS_PER_EFFECT`.
  - **Rules note:** with an optional loop the shortcut rules (CR 732.2a in recent Comprehensive Rules, the user's
    "732?"; the number was not checked against the current document here) have the player name how many times it repeats.
    500 is that number, named for them. A loop of mandatory actions nobody can stop is a draw (CR 104.4b).
- **Runaway limits (item 2):**
  - Every limit asks; `RUNAWAY_CONTINUES_PER_TURN` (the draw at the fourth limit) is gone. The words: "Keep going allows
    as many again. The engine asks again at the next limit. ... No answer in 90 seconds counts as Keep going; two
    unanswered in a row this turn end the game in a draw."
  - `DEFAULT_RUNAWAY_TRIGGERS_PER_TURN = 5_000`, `DEFAULT_RUNAWAY_CARDS_PER_TURN = 2_500`.
  - `MagicStack.add`'s stock draw at 1,000 items (`Game.RUNAWAY_STACK_ITEMS`) asks through `Game.recordStackSize`;
    a yes allows 1,000 more this turn.
  - Timeouts: the Session waits `RUNAWAY_ANSWER_SECONDS` = 90 for the answer (`takeAction` returns a timeout past
    its deadline). A miss is Keep going; `RUNAWAY_MISSES_TO_DRAW` = 2 misses in a row in one turn draw; an answer or a
    new turn starts the count over. The bridge's turn timer no longer answers the question (it said End in a draw).
    The WASM build's blocking bridge exchange never times out; only the node path does.
  - Kept: AI-only games draw at a limit (noPerson); the players' End in a draw button.
  - Memory backstop: before any ask, a heap over `RUNAWAY_HEAP_LIMIT` = 0.85 draws (heap). Two card limits passed
    before an ask draw only with the heap that full; otherwise the ask waits for the next trigger or token effect.
  - `Game.getDrawReason`: chosen, unanswered, noPerson, heap, stuckLoop (and the tie's tieForced, tieAgreed), sent as
    `gameView.drawReason` at game over; `gameEndWords` says it ("a draw: the engine was running out of memory").
  - Held passes: `chooseSpellAbilityToPlay` keeps the non-mana actions the player had when an exhaust pass began;
    the hold ends (and `heldResolutionsLeft` is 0, so StackMerge stops) when a new one appears mid-run. A lost action
    or a new mana ability doesn't end it.
- **The stuck-loop watchdog (decision 8, stress catalog #19):** `Game.checkLoopWatchdog` in `AbilityUtils.resolve`
  and `ReplacementHandler.run`. Progress: a trigger fired, a card made, a stack resolution starting, a priority
  (`PhaseHandler`), an answered question, a yes. Past `LOOP_WATCHDOG_SECONDS` = 60 without one it asks the same
  question ("The engine has spent N seconds on one action ..."); a yes gives it another 60 s, End in a draw or no
  answer in 90 s draws (stuckLoop).
- **Tests:** `BigTurnsTest` 38, `UnboundedTokensTest` 15, `HeldPassResponseTest` 5, with every default class of
  harness-tests.sh; break-its `tools/mutate-engine-docker.js --set tokens|runaway|held|watchdog`;
  `test_bridge_unbounded_tokens` (new, in the GATES), `test_bridge_big_turns`, `test_table_trigger_groups` (6 new
  checks); `tools/mutate-big-turns-2.js` for the bridge and table.
- **Follow-ups (2026-11-17):**
  - A late runaway answer: actions carry `answersPrompt`. A yes/no tagged with a timed-out runaway question is
    dropped. Once a newer prompt is published, the node's own StalePrompt check also refuses an old id. The bridge closes
    the question at 90 s.
  - The held check's cost: it skips the held actions before `canPlay`, memoizes mana abilities within a call, and keeps
    its answer per game state. Still over 20 ms at a new state with 500 unpayable activated abilities (Clues: 249 ms),
    because each one rescans every mana source (`canTap` walks every card's replacements). That costs once per
    resolution, not once per check.

### 2026-11-16 big-turns-2: the tie offer merged, one tie protocol (not built)
- **Merge:** `cloud/tie-offer` (`4e43c56`) into big-turns-2. The cloud's shape is the protocol: `gameView.tieOffer` and the
  `tieVote` directive. Removed from step 0: `GameViewDto.tieVote`, `stalemate`, `TieVoteDto`, `TieVoteStatus`, `StalemateDto` and
  the `offerTie` directive (the offer is raised by the engine; `mtg tie yes/no` answers it). Kept: `drawReason`, `releaseHold`.
- **The user's open tie questions,** built as the current behaviour, each one constant to flip:
  - `TieOffer.OFFER_WAITS_UNTIL_ONE_CAN_LOSE = true`: with 3+ players the offer waits until at most one living player
    can still lose (one Platinum Angel among four: no offer while the other three can knock each other out).
  - `TieOffer.DECKING_BREAKS_LOCK = true`: a player who can still lose for drawing from an empty library
    (`cantLoseCheck(GameLossReason.Milled)` false) isn't locked by Platinum Emperion, Phyrexian Unlife + Solemnity or a
    full prevention: the game ends by itself when they deck. A `cantLose` lock covers decking already.
  - bridge `STALEMATE_EARNED_BY = "everyone"` (or "locked", "decliners").
- **Tests:** `TieOfferTest` 27 of 27, `ProtocolDefaultsTest` 6 of 6; break-its `tools/mutate-engine-docker.js --set tie`
  (4 of 4) and `--set tie-cloud` (the cloud's 24, run in the image); `tools/mutate-tie-offer.js` all caught;
  `test_bridge_tie_offer` 52, `test_table_tie_offer` 24.

### 2026-11-16 engine-1120: attack damage stays at the cap (not built)
- **Problem:** with `cloud/engine-stress-caps`, +1/+1 counters stop at 2^30, so a 1/1 double striker can reach power
  2^30 + 1. `ComputerUtilCombat.damageIfUnblocked` doubled that in int: -2147483646. big-turns-2b sends it as the
  attacker's `damage` per defender (`AttackDamageDto.damage`, a u32), which the bridge sums for the lethal minimum.
- **Change** (forge-ai `ComputerUtilCombat`): the power bonus, the double-strike doubling and the toxic poison are added
  in long and clamped with `GameEntity.capped`, in `damageIfUnblocked` and `poisonIfUnblocked`. Forge's AI uses
  both too, so its own lethal checks no longer see a wrapped number. The bridge's sums are JavaScript numbers (exact
  far past 2^30 times any attacker count), so they need nothing.
- **Not covered:** a power past 2^31 before any doubling (for example 2^30 counters plus a 2^30 pump) still wraps in
  Forge's own `getNetPower`; nothing here caps power itself.
- **Tests:** `AttackTaxLethalTest.aHugeDoubleStrikerStaysAtTheCap` (damage 2^30, not negative); it fails on the
  unfixed file.

### 2026-11-17 engine1124: six branches merged, with review fixes (not built yet)
- **What:** main's `engine1123` patches plus these branches, merged at source level (each branch's patch applied to a fresh
  pin checkout, the trees merged with git, the patches regenerated by `git add -N` + `git diff`):
  - `cloud/token-quadratic` (token creation no longer quadratic), `cloud/prompt-shapes` (twelve prompt shapes,
    bridge only), `cloud/static-pass` (one CR 614.12 lookahead per replacement run): all three come in through
    `cloud/static-pass`.
  - `cloud/dependency-scans` (layer dependency scans cached for one search; 6 x 120 pass after a tap 4.7 s to 1.4 s).
  - `cloud/cheap-assault` (the assault estimate past the combat deadline reads trample, menace, evasion, double strike,
    can't-block, lifelink and first-strike blockers, and the 2HG partner).
  - `cloud/archenemy-audit` (CR 904.10: a scheme stays while a trigger of any scheme is on the stack or waiting).
- **Fixes made in the merge (after review):**
  - **Cheap assault, trample.** The branch paired one blocker with each trampler. Two blockers can gang-block one
    trampler, so it could call an attack lethal that wasn't (a Dreadmaw into two Craw Wurms at 2 life). Now the tramplers
    deal at least their total less every blocker's toughness (each capped at the biggest trampler's damage, times its
    blocks), and they take none of the blocks counted for the other attackers. This is a lower bound for every way of
    blocking.
  - **Cheap assault, the next turn.** Blockers are read with `CombatUtil.canBlock(b, nextTurn)`, as the blocker list
    was built. Before, the prediction for the next turn dropped blockers that are tapped now.
  - **Cheap assault, can't lose and Fog.** No lethal when anyone on the defender's shared-life team can't lose (Platinum
    Angel on the partner), or when the defender may have a Fog (`ComputerUtil.hasAFogEffect`, as the full path checks).
  - **Dependency scans.** Whether a static affects no players is now read before it is applied. After the apply, a
    player-affecting static whose own filter it had changed could look like "nothing" and keep the cache.
  - **Tests.** `BigBoardFixesTest`: `cheapGangBlock` (4 cases) and `cheapPartnerCantLose` (a Lich's Mastery on either seat; Platinum Angel can't test it, since its "opponents can't win" stops the attack earlier, at `ai.cantWin()`);
    the trample check renamed for the new rule. `tools/mutate-cheap-assault.js` and `tools/mutate-dependency-scans.js`
    follow the new code.
- **Reviews (Sonnet, read-only, given the code):** static-pass equivalent (one theoretical stale-list case, needing a
  Moved replacement that returns NotReplaced after running, which no card does today); archenemy matches CR 904.10;
  dependency scans exact after the fix above; cheap assault correct after the fixes.
- **Tests:** harness 48 of 48 classes in `mtg-harness-test:1124` (every class with a `main`, not only the default list).
- **Not covered:** the attack-cost filter (Propaganda) is still not read past the deadline (as in `engine1123`); no
  scenario has a player-affecting `Affected$` in a searched layer, so the dependency scans' player-check fix has no
  mutation.

### 2026-11-17 engine1121-ownerdecisions: the owner's decisions (built in the cloud, no image)
- **Problem:** four questions were open (`docs/handoff/open-after-1121.md` §4); the owner decided them on 2026-11-17.
- **Change:**
  - **Team-block notice.** At the team-block cap (4 revise rounds), Forge's `PhaseHandler` now tells both defenders
    "Yellow decides (team leader)". It used to say "Yellow settles the team's blocks (rule 805.2)".
    - The bridge's `teams.teamBlockNotice` reads both wordings, so an older engine still reads the new way.
  - **Restore-point thinning.** Past the cap (`checkpointCap`: at most 40, fewer on big boards), `thinVictim` picks:
    1. the in-between points of the oldest turn that isn't the current one;
    2. once the older turns hold only their firsts, the oldest turn's first;
    3. only when the current turn is the only one left, its oldest in-between point, never its newest.
    - A pending rewind vote's point is never thinned (`thinCheckpoints(..., keep)`).
    - `restore` does nothing for a point no longer kept (it can't empty the deque).
    - The size cap itself is unchanged.
    - (A review found the first version could drop the newest point: turns 1, 2, 3, 3 at a cap of 3 lost id 4.)
  - **The engine build in the room list.**
    - `CreateRoom` and `RoomInfo` gain an optional `engine_build`.
    - The node sends `SELF_HOSTED_NODE_ENGINE_BUILD`, which the image sets from `ARG ENGINE_BUILD`. The relay keeps it
      on the room and lists it.
    - The value is the engine build id, `eb-` and 12 hex: a hash of the two pins and the two patches, carriage returns
      removed (`engine/engine-build-id.sh`, and its twin `tools/engine-build-id.js`). `engine/build-images.sh` passes
      it, never the tag.
    - `tools/deploy.js` records the tree's id, and refuses when the running node reports another. So a server built
      with the default tag `exile` and the owner's `engine1122` compare equal when their patches are.
    - (A review found the first version compared tags: an amber light on every connect, or none at all.)
    - An older node or relay simply leaves it out.
- **Tests:**
  - `SharedCombatTest` `cr805.2 thePrimarySettlesTheBlocksAtTheCap`: the new words.
  - `BigBoardFixesTest`, four checks:
    - turns 1,1,1,2,2,3,3,3 at caps 8 down to 1;
    - turns 1, 2, 3, 3 at a cap of 3 keep 2, 3, 4;
    - a pending vote's point kept;
    - a session of 45 points in one turn keeps 1 and 7..45.
  - `StressCapsTest`:
    - `restorePointsAreCappedAt40KeepingTheTurnsFirst`: 60 points in one turn keep 1 and 22..60;
    - `aPendingRewindVotesPointIsNeverThinned`: a real session.
  - `manabrew-server` `room::tests`: the build in the room list (and none without one), and an older node's
    `CreateRoom` without the field.
  - Networking `a_rooms_engine_build_is_listed`: the relay binary, a create and a list.
  - `tools/mutate-owner-decisions-engine.js <tree>`: 12 of 12 caught by name, restored by sha256.
  - `tools/mutate-big-board-fixes.js`: its "newest dropped" mutation now breaks the new fallback; 4 of 4 checkpoint
    mutations caught.
- **Not covered:**
  - The node's reading of `SELF_HOSTED_NODE_ENGINE_BUILD`: the networking scenarios that start a real node need the
    `self-hosted-node` binary with Forge, which isn't built here.
  - A room restored after a relay restart (`GameStartedSpec`) doesn't carry the build: it reads as unknown, so no
    warning shows.

### 2026-11-17 engine1121-costbadge4: what a way costs besides mana, the tie-break (built in the cloud, no image)
- **Problem:**
  - The hover said only the mana of a way. Escape's exiled cards, flashback's life (Deep Analysis), Dread Return's
    sacrificed creatures (its flashback read {0}) and a discard were never said.
  - The cheapest way was chosen by mana value alone, the first of a tie in Forge's order. Beside Kess, Flash of
    Defiance's flashback ({1}{R} and 3 life) could be picked over the plain cast at {1}{R}.
- **Change:**
  - Protocol: `SpellCostDto.extra` and `CardDto.playCostExtra` (both optional). The explicit `CardDto` literal in
    `manabrew-agent-interface/src/game_view_dto.rs` gains `play_cost_extra: None`.
  - `PlayCost.Way` carries the way's non-mana parts: their words (`extraOf`: each `CostPart` but `CostPartMana`,
    `toString()`, joined with ", "), their count and the life they pay (`CostPayLife.convertAmount`).
  - `PlayCost.cheapest`: lower mana value; on a tie fewer non-mana parts, then less life, then the first in Forge's
    order. Life isn't turned into mana: the hover says both.
  - `InteractiveSnapshotExtractor` sends `playCostExtra` for the way cast now; each other way and each half sends its
    own `extra`.
- **Tests:**
  - `CostBadgeTest`, 29 checks. The 7 new ones: Ox of Agonas's escape, Deep Analysis's life, Dread Return's
    sacrifices at {0}, Twinned Vision's discard, Faithless Looting with none, Flash of Defiance beside Kess (the plain
    way, the flashback listed with its life), and a unit check of `PlayCost.cheapest` on built ways.
  - `tools/mutate-cost-badge-4-engine.js <tree>`: 9 of 9 caught by name, restored by sha256. The phase 2 break-it's
    "the first way, not the cheapest" now breaks the new comparison (24 of 24).
- **Not covered:** an alternative-cost permission's extra (no card in the test has one), a half's extra in hand (the
  bridge test has it, the engine test doesn't), and the life count read from a real card on a tie of parts (the unit
  check covers the rule).
### 2026-11-17 engine1117-cheapassault: the assault estimate past the combat deadline reads trample and evasion (built in the cloud, no image)
- **Problem:** past the deadline, `doAssault` answered `cheapAssault`, which knew only flying and reach. Trample,
  menace, evasion, double strike and creatures that can't block counted as nothing. At 6 × 120 the AI went from 61
  attackers to 0 (`docs/handoff/ai-budgets-report.md`).
- **Change** (`AiAttackController.cheapAssault`, `readUnblockable`, `anyBinBlocks`, `protectedColors`):
  - **Blockers:** each is read once. One that can't block is dropped. The rest are counted in 256 bins (flying or
    reach, shadow, horsemanship, colours), and their toughness, each extra block included, is sorted.
  - **Attackers:** each is read once.
    - It is unblocked when no counted bin can block it (flying, shadow, horsemanship, protection from every blocker's
      colour), when a "can't be blocked" static without a blocker condition holds for it, or when it assigns combat
      damage as unblocked.
    - The "can't be blocked" statics are read once per assault. `CombatUtil.canBeBlocked(a, null, defender)` asks
      `applyCantBlockByAbility` with no blocker, which always answers "can be blocked", so Phantom Warrior counted as
      blockable.
    - Double strike counts twice; infect counts nothing toward life.
  - **Trample:** the biggest tramplers take the toughest blockers. This pairing lets the least through, the minimum
    over all pairings, since the excess is convex. A menace trampler is held by the two toughest.
  - **The blocks:** the defender's blocks go where they stop the most damage per block. Ground blocks go to ground
    attackers first, then flying or reach blocks to any. Menace takes two blocks, with half a block allowed. That is at
    least what the defender can stop.
  - **The answer** is lethal only if what is left reaches the defender's life.
  - **After review:** a blocker that can block any number makes as many blocks as there are attackers; the
    threshold is life plus every lifelink blocker's power (twice with double strike); a trampler a first or double
    striker could kill lets nothing through.
  - **Not counted:** deathtouch, the attackers' own first strike, fear, intimidate, skulk, protection
    from a quality other than colour, and "can't be blocked by" rules with a blocker condition. Each errs on not
    attacking.
  - **Cost:** sorts plus bins, O(attackers + blockers). The statics read costs one pass over the game's static
    abilities. No attacker × blocker check is made.
- **Tests:** `BigBoardFixesTest`, 10 new "cheap assault" checks. Each has a lethal and a not-lethal board, read from
  `getCheapAssaultsLethal` / `getCheapAssaultsSafe` and the assault-check counter (zero), never from timing:
  - trample, including the pairing;
  - menace, including half a block and blocks by damage per block;
  - can't be blocked, shadow and protection from black;
  - protection from another colour;
  - Juggernaut ("can't be blocked by Walls") against non-Walls;
  - double strike;
  - can't block;
  - infect;
  - reach;
  - 6 × 120: lethal by trample and evasion (all 120 attack), lethal by 10 Phantom Warriors among 110 Hill Giants, and
    120 Hill Giants into 120 Craw Wurms (no assault).
- **Break-its:**
  - `tools/mutate-cheap-assault.js <tree>`: 18 of 18 caught by name, restored by sha256.
  - `tools/mutate-ai-budgets.js`: 20 of 20. Its three cheap-assault mutations were updated for the new code; its
    flyers one now names the reach check.
- **BigBoardCheck at 6 × 120** (the ai-budgets measurement, this container): still 0 attackers, 6.0 s. That is right
  by the estimate: the defender has 64 blockers against 61 attackers (55 ground blocks for 53 ground attackers, 9 air
  blocks for 8 flyers), and only one trampler. Every attacker can be blocked, so no sound estimate says lethal.

### 2026-11-17 engine1117-costbadge3: split and adventure halves, the cheapest way (built in the cloud, no image)
- **Problem:**
  - A split card in hand showed a false "cheaper" badge. `effectiveManaCost` priced its first half (Fire, {1}{R})
    against the whole card's printed cost ({2}{R}{U}).
  - The second half of a split card and the adventure of an adventure card were never priced.
  - From a graveyard or exile, the first way Forge listed was shown, not the cheapest. A permission beat a cheaper
    flashback (Deep Analysis beside Kess read {3}{U}, not {1}{U}).
  - An aftermath half had no cost at all.
- **Change:**
  - Protocol: `SpellCostDto { name, cost, printed, mode? }`. `CardDto` gains `spell_costs`, `play_cost_name` and
    `play_cost_others` (all optional).
  - `effectiveManaCost` is left out for a split card.
  - `PlayCost.halves` lists each spell of a split or adventure card that may be cast from its zone, with its cost now
    and its own printed cost. It is sent as `spellCosts` when one of them changed. A fuse card's whole is not a half.
  - `PlayCost.of` collects every way:
    - a free or alternative-cost permission;
    - a paid permission's normal spells (each half);
    - each alternative cost restricted to the card's zone;
    - a plain spell restricted to a zone other than the hand (aftermath).
  - It sends the cheapest by mana value (the first on a tie), the half's name and printed cost, and the other ways.
  - A half is priced in its own state. `PlayCost.mana` sets the card to the spell's state with no view update and sets
    it back in a `finally`, as Forge does when casting a half; Thalia's "noncreature" sees Stomp. A check makes sure
    the card is back in its own state after two snapshots.
- **Tests:**
  - `CostBadgeTest`, 22 checks. The 8 new ones were written first and failed first:
    - split, taxed and untaxed;
    - adventure;
    - the state put back;
    - fuse;
    - aftermath;
    - the cheapest of a permission and flashback;
    - a permission on a split card.
  - The whole harness suite.
  - Break-it: `node tools/mutate-cost-badge-2-engine.js <tree>`, every mutation caught by name.
- **Not done:** no image, no live game. The cheapest is by mana value only, so life or other costs aren't compared.

### 2026-11-17 engine1117-costbadge2: the cost of a card cast from a graveyard or exile, and reductions (built in the cloud, no image)
- **Problem:** the cost badge (phase 1) covered the hand, the command zone and the library's top only, through
  `effectiveManaCost`, which is the card's first spell. A card castable from a graveyard or exile (flashback, escape,
  foretell, plot, "you may cast it from exile") had no cost the table could show. And `effectiveManaCost` never showed a
  reduction: `CostAdjustment.adjust(Cost, sa, false)` applies only `RaiseCost` statics and the commander tax. Reductions,
  `SetCost`, and the rest are applied by the `ManaCostBeingPaid` form at payment.
- **Change:**
  - Protocol: `CardDto` gains `play_cost`, `play_cost_mode` and `play_cost_printed` (optional; absent when not set).
  - `forge-harness/.../host/PlayCost.java` (new). For a card the extractor already marks `mayPlay`, outside the hand,
    and for the viewer's own view:
    - a `mayPlay` permission (`Card.mayPlay`): a free one (`PayManaCost.NO`) is `{0}` / `free`; one naming an
      alternative mana cost is that cost; else the card's own spell / `may play`;
    - otherwise the first alternative-cost spell (`GameActionUtil.getAlternativeCosts`) restricted to the card's zone,
      by Forge's `AlternativeCost` name in lower case;
    - a face-down card in exile (foretold) is read from its original state, and that state's printed cost is sent as
      `play_cost_printed`.
  - The cost: `CostAdjustment.adjust(Cost, ...)` for the raises, then
    `CostAdjustment.adjust(new ManaCostBeingPaid(raised), sa, viewer, new CardCollection(), true, false)` for the
    reductions, with `test` set. A spell whose reduction is a choice keeps the raised cost: the host has assist, delve,
    convoke or improvise, or the spell has `TapCreaturesForMana`, a waterbend amount, offering or emerge. Those paths
    call `chooseCardsToDelve`, `choosePlayerToAssistPayment` or the convoke chooser, which could ask a question during a
    snapshot. Nothing left reads `{0}`.
  - `InteractiveSnapshotExtractor.effectiveManaCost` uses the same cost (`PlayCost.mana`), so phase 1 shows reductions
    and a `{0}`.
- **Tests:**
  - `CostBadgeTest`, 14 checks: flashback (Faithless Looting `{2}{R}`); Thalia's tax on it (`{3}{R}`); escape (Ox of
    Agonas `{R}{R}`); foretell (Saw It Coming `{1}{U}`, printed `{1}{U}{U}`); plot (Slickshot Show-Off `{0}`); a
    permission (Kess, Dissident Mage with Lightning Bolt, `{R}` / `may play`); none for a plain graveyard card and for
    the other player's view; Goblin Electromancer on a flashback cost (`{1}{R}`) and a hand cost (Divination `{1}{U}`);
    Helm of Awakening taking Sol Ring to `{0}`; a delve card and an assist card (Huddle Up) in hand answered within 60 s with no question (without the guard the assist card waits on `choosePlayerToAssistPayment`, which asks; the interactive controller's delve and convoke choosers already decline outside payment, so delve stays guarded as a choice, not for a question); no play
    cost on a hand card.
  - The whole harness suite (44 classes), run here.
  - Break-it: `node tools/mutate-cost-badge-2-engine.js <tree>`, every mutation caught by name.
- **Not done:** no image, no live game. A card with two ways from one zone shows the first Forge lists; a split or
  adventure card's second half is not priced; non-mana parts of a cost are not shown.

### 2026-11-17 engine1117-planarowners: each plane's owner in the planar block (built in the cloud, no image)
- **Problem:** rule 901.10's "Akoum leaves the game with AI 1" needs each plane's owner. A snapshot gives a plane card
  its command zone's player as `ownerId`, because the plane follows the planar controller's command zone. So the
  bridge guessed: the player who planeswalked to it, or a trigger's `ownerId` on the stack. A plane walked to from
  another player's deck (Interplanar Tunnel's pick, a debug planeswalk) was taken as the walker's.
- **Change:**
  - Protocol: `PlanarStateDto.owner_ids` (`HashMap<String, String>`, `#[serde(default, skip_serializing_if =
    "HashMap::is_empty")]`).
  - `Planechase.planarState` puts `ownerIds` (plane id -> `player-N` of `Card.getOwner()`) beside `planeIds`, and
    leaves it out when no plane is in play.
  - Bridge (`logSnapshot`, `logEvents`): a plane's owner is the engine's, from the board it was last on, else the
    bridge's tracking, which an older engine still uses.
- **Tests:**
  - `PlanechaseTest` (2 new checks, written first, red first):
    - after White planeswalks to Akoum from Blue's planar deck: `ownerIds` names Blue, `controllerId` White;
    - no `ownerIds` before a plane is in play.
  - The whole harness suite.
  - Break-it `node tools/mutate-planar-owners-engine.js <tree>`: 4 of 4 by name.
  - Bridge: `tests/test_bridge_planar_owners.js`.
- **Not done:** no image, no live game.

### 2026-11-17 engine1117-snapspeed: combat flags from one static scan per snapshot (built in the cloud, no image)
- **Problem:** on big boards most of each snapshot's time went to `InteractiveSnapshotExtractor.combatFlags`. Forge's
  `CombatUtil.canBlock`, `canAttackNextTurn` (for each possible defender) and `StaticAbilityMustAttack.entitiesMustAttack`
  each walk every static ability of every card in the static zones, for every creature. That is quadratic in the board
  size.
- **Change:**
  - `forge-harness/.../host/CombatStatics.java` (new) walks the static zones once. It keeps the statics whose
    `checkMode` is `CantAttack`, `CanAttackDefender`, `CantBlock` or `MustAttack` and whose `checkConditions()` holds.
  - It then answers each creature with Forge's own per-ability checks (`applyCantAttackAbility`,
    `applyCanAttackDefenderAbility`, `applyCantBlockAbility`, and the `MustAttack` loop with its CR 506.2 turn rule).
    The keyword and detained checks keep Forge's order.
  - A defender's `CantAttack` keyword static is answered from the cached `CanAttackDefender` list, since Forge's own
    `canAttackDefender` would rescan.
  - A goaded attacker and a "can't block alone" blocker fall back to Forge's `CombatUtil`.
  - `SnapshotRound` holds one `CombatStatics` and builds it on first use. The flags were already cached per card in the
    round.
- **Tests:**
  - `SnapshotSpeedTest`, 9 checks. It compares every creature's three flags in the snapshot with Forge's own functions,
    for each viewer and on each player's turn. The boards cover:
    - a mixed board: two Walls, Rolling Stones, Blazing Archon, Moat, Ensnaring Bridge, Pacifism, Hulking Goblin,
      Bloodrock Cyclops, Goblin Rabblemaster, Public Enemy, Propaganda, and a Peacekeeper in a graveyard;
    - Peacekeeper;
    - defenders without and then with Rolling Stones;
    - Ensnaring Bridge as the hand goes from 0 to 7 cards;
    - a goaded creature;
    - can't block alone, alone and then with a partner.
  - Further checks: one static scan for a round of 1,000 creatures; the cached flags at least 3x faster than Forge's
    per-creature scans at 1,000 tokens (about 5 ms against 105 ms here); and 3,000 creatures taking under 7x the time of
    1,000.
  - `CardStateFlagsTest` and the whole harness suite (29 classes) pass.
  - Break-it: `node tools/mutate-snapshot-speed.js <tree>`, 12 of 12 caught by name.
- **Not done:** no image, no live game.

### 2026-11-16 big-turns-2 B: attack tax at the lethal minimum, one stack per defender (not built)
- **Reversed 2026-11-27 (the user):** the automatic split by defending player (decision 7, and `attackSplit` below) is
  removed. The bridge asks "whom?" once for the stack; a split happens only through the "Attack all split evenly" button
  (`attackSplitEvenly`; `docs/big-turns-2-spec.md` has the reversal). Read the lines below as the original design.
- **Why:** `docs/big-turns-2-spec.md` items 3 and 4, with the user's decisions 5 ("Pay for all" next to the lethal
  minimum) and 7 (attacks split into one stack per defending player automatically).
- **Harness** (`publishAttackersPrompt`): each attacker's `damage` per legal defender, from Forge's own AI helpers:
  `damageIfUnblocked(attacker, defender, combat, false)` (net combat damage, known pumps, double strike, prevention; 0
  with infect and for a player who can't lose life), `poisonIfUnblocked` (0 at a planeswalker or battle) and, when the
  Commander variant applies and the attacker is a commander attacking a player, `commander` = its damage. Each
  defender: `life` (a player's life, mirrored team life in 2HG; a planeswalker's loyalty; a battle's defense),
  `poisonLeft` (`GameRules.getPoisonCountersToLose` minus the player's poison), `commanderLeft` (one entry per
  commander among the offered attackers, Commander only: the player's `getCommanderDamageToLose` minus
  `getTeamCommanderDamage`), `canLose` (false when `cantLose()` or `cantLoseForZeroOrLessLife()`; true for a
  planeswalker or battle).
- **Fix:** cancelling one attack-tax payment asked the whole declaration again. The payment's `GameSnapshot` restore
  replaces the combat with a copy (`Combat(Combat, map)`) whose `AttackConstraints` are built while the attackers are
  already tapped (CR 508.1f taps them before the taxes), so `validateAttackers` counted every attacker as illegal;
  Forge then cleared the attack and asked again, and the mana already paid for the others was gone (Forge's own TODO:
  no refund). `ManaBrewInteractiveController.payCombatCost` now rebuilds the restored combat's constraints with its
  tapped attackers untapped for the count (`initConstraints`), then taps them again. Found by `AttackTaxLethalTest`.
- **Measured:** the attack question for 200 attackers under Ghostly Prison is built in about 0.5 s (`time attackPrompt200`).
- **Proved:** Forge pays the taxes in declaration order within a defender (`combat.getAttackers()` walks each
  defender's bands in the order they were added, and the controller adds the declaration in the order sent), so the
  bridge sending its plan highest damage first makes Forge charge those first.
- **Bridge:** `attackTaxPlan` asks once per taxed defender with two or more attackers: "Pay {X} for k" (the fewest
  attackers lethal by life, 10 poison or one commander's 21, highest damage first), "Pay for all n", "Don't attack",
  Back. `taxPlanPay` answers the payments by itself (auto-pay, then the pool; the first that can't finish and every later
  one at that defender are cancelled) and priority says "Paid for 9 of 14 attackers at Blue; the other 5 stay home."
  `attackSplit` splits a token stack waiting for "whom?" among the players (seat order from the attacker's left,
  floor(N/k) and the first N mod k one more; one share per team with shared life), and the log says it in one line.
  The plan never picks paying life itself; what Forge's auto-pay does with Norn's Annex's {W/P} is unchecked. A player
  under `cantLoseForZeroOrLessLife` (Phyrexian Unlife) is sent `canLose: false`, so the poison and commander routes are
  not offered for them either (the fail-safe side: "Pay for all").
- **Tests:** `AttackTaxLethalTest` (harness, in the defaults); `tests/test_bridge_attack_tax_lethal.js` (57),
  `tests/test_bridge_stack_split.js` (24) in the deploy gates; a table check in `test_table_claims.js` that a split
  stack draws as three stacks. Break-its fail by name; an adversary pass of 27 bridge mutations caught all but one
  equivalent program after five new checks (poison order, planned-first order, a full share, sizes, a gone target).

### 2026-11-16 big-turns-2 step 0: the protocol fields (not built)
- **Why:** a new protocol field needs a new `java-builder` image, so every field the five big-turns-2 items need goes in
  one step (`docs/big-turns-2-spec.md` section 7, with the user's decisions at its end). Nothing fills them yet.
- **New fields** (all optional; an old relay, node or bridge ignores them):
  - `CardDto.unbounded: bool` (skipped when false; the harness's Gson writes `"unbounded": false` like the other card
    flags).
  - `AttackerOptionDto.damage: [AttackDamageDto { defenderId, damage: u32, poison: u32, commander?: u32 }]` (skipped
    when empty; the harness passes null, so the attack question's JSON is unchanged).
  - `AttackTargetDto.life?: i32`, `poisonLeft?: i32`, `commanderLeft: [CommanderLeftDto { commanderId, left: i32 }]`,
    `canLose?: bool` (all null from the harness).
  - `GameViewDto.tieVote?: TieVoteDto { voteId, requestedByPlayerId? (none = the engine offered it on a stalemate),
    awaitingPlayerIds, status: pending | accepted | declined { playerId } }`, `stalemate?: StalemateDto { playerId, lock
    (cantLose, lifeCantFall, damageCantKill, damagePrevented or fogLock), cardId?, cardName?, roundsWithoutProgress? }`,
    `drawReason?: string` (why the engine drew a game: the missed runaway questions, the heap backstop, a forced or an
    agreed tie; the bridge's `gameEndWords` says no reason today). The harness's snapshot map doesn't add them.
  - Directives `{type: "offerTie"}`, `{type: "tieVote", voteId, accept}`, `{type: "releaseHold"}`: the node routes them
    to the seat like `restoreVote`; `ManabrewProtocolAdapter` turns them into `offer_tie`, `tie_vote`, `release_hold`;
    the session's `takeAction` drops them.
- **Not protocol** (the decisions' "Pay for all" button, the automatic split per defender): bridge-only, no field needed.
- **Files:** manabrew-protocol `game/mod.rs`, `prompts/choose_attackers.rs`, `prompts/common.rs`, `transport/mod.rs`;
  manabrew-agent-interface `game_view_dto.rs`, `agent_impl/mod.rs`, `agent_impl/combat.rs`; self-hosted-node `host.rs`;
  `src/lib/gameCard.ts`; harness Session, `ManabrewProtocolAdapter`, new `ProtocolDefaultsTest`; bridge.js.
- **Not checked here:** no Rust toolchain or image was used, so `cargo check` and the real `gen-protocol` run happen at
  the next image build. The harness tests compiled against hand-made copies of the generated Java (`AttackerOptionDto`,
  `AttackTargetDto`, `CardDto`, new `AttackDamageDto` and `CommanderLeftDto`), written the way
  `scripts/gen-harness-prompts.mjs` writes them (field order = Rust order).

### 2026-11-16 engine1117-tie: a tie offer when a player can't lose (built in the cloud, no image)
- **What:** `forge-harness/.../host/TieOffer.java` (new). `ManaBrewInteractiveSession.awaitPriorityAction` calls
  `TieOffer.update` before each priority question, so the lock is rechecked after every resolution.
  - **A lock** is Forge's own checks: `Player.cantLose()` (Platinum Angel, Angel's Grace, Gideon's emblem);
    `canLoseLife()` false (Platinum Emperion, Teferi's Protection); `cantLoseForZeroOrLessLife()` (Phyrexian Unlife) when
    the player can't get poison counters (Solemnity) and no other player has a commander; or a `DamageDone` replacement
    with `Prevent$ True` for that player and no other condition (Glacial Chasm; not Personal Sanctuary's "during your
    turn").
  - **The offer** is `gameView.tieOffer`: the locks with their reasons, the people still to answer, and who accepted
    (an AI seat accepts at once).
  - **The vote:** the `tieVote` directive. All yes is a draw: `intentionalDraw` for each player, then
    `GameEndReason.Draw`, as `GameDrawEffect` does.
  - **After a no,** full rounds are counted (the turn coming back to the player whose turn it was at the no) while nothing progresses (life down, poison, commander damage, a
    permanent leaving the battlefield, a card from a library into a graveyard, a loss). Any progress starts the count
    over. Three rounds force the same draw, with status `forced`.
  - A broken lock clears the offer; a new lock is a new offer.
- **Protocol (optional fields):**
  - `GameViewDto.tie_offer: Option<TieOfferDto>` (`serde(default, skip_serializing_if = "Option::is_none")`);
  - `TieOfferDto { vote_id, locks: [TieLockDto { player_id, reasons }], awaiting_player_ids, accepted_player_ids, status:
    pending | declined { player_id } | agreed | forced, rounds_without_progress, rounds_to_force }`, every list and count
    `serde(default)`;
  - `DirectiveInput::TieVote { vote_id, accept }`, routed to the seat like `RestoreVote` (`host.rs`, `agent_impl`);
  - `ManabrewProtocolAdapter` maps it to `tie_vote`.
- **Tests:**
  - `TieOfferTest`, 22 checks: each lock card, Unlife alone, Unlife against a commander, a conditional prevention, the
    offer and AI acceptance, the draw, an old vote, a broken lock, the forced tie after three rounds, each kind of
    progress, a life gain not counting, and the session's priority recheck, snapshot and directives.
  - Break-it: `node tools/mutate-tie-offer-engine.js <tree>`, 24 of 24 caught by name.
  - The whole harness suite passes (`engine/test-harness-local.sh --all`, 29 classes), and so do
    `cargo test -p manabrew-protocol -p manabrew-agent-interface`.
- **Not done:** no image, no live game.

### 2026-11-16 engine1117-3hg: Three-Headed Giant checks and the revise title (built in the cloud, no image)
- **Checked:** the team code takes three members as it is: shared life and poison mirror to all three
  (`Player.sharedLifeTeam` is the whole team), a loss or a concession takes the whole team (`GameAction` loops over every
  teammate), the joint block re-asks every partner who already answered, and `configureTeamRules` gives 45 life and 20
  poison (120 and 63 in Commander) for three (`TeamGameTest` already checked those numbers).
- **Changed:** in a team of three a revise round's title named every partner ("Green and Purple changed the blocks").
  `Combat.teamBlockChangedBy` (set by `PhaseHandler` when an answer changes the team's block) now names the one who
  changed; the harness title uses it.
- **Tests:** new `ThreeHeadedGiantTest`, 6 checks (45 life and 20 poison from the request, a Bolt to one head takes it from
  all three, 19 poison doesn't lose and 20 loses all three, a concession concedes all three, the defending team of three
  blocks as one decision, a revise prompt names the partner who changed). Break-it: `node tools/mutate-3hg-engine.js
  <tree>`, 6 of 6 caught by name. `TeamGameTest`, `SharedCombatTest` and `SharedTurnsTest` still pass.
- **Not done:** no image, no live game.

### 2026-11-16 big-turns: held passes end every 20, the runaway limit asks, StackMerge (not built)
- **Problem:** live 2026-11-15 ~23:06: 75 Scute Swarm landfall triggers took 73.5 s (two human priority prompts per
  trigger), then Second Harvest ran 137 s inside Forge and hit the runaway limit: a draw nobody was asked about.
- **What, harness (`engine/manabrew.patch`):** `PriorityFastForward.exhaustEnded` also ends a held exhaust pass once
  `EXHAUST_RESOLUTIONS` (20) declared items have left the stack; `heldResolutionsLeft` (and the controller's) says how
  many are left. `ManaBrewInteractiveSession` installs `keepGoingPastCap` as Forge's `Game.RunawayChoice` (a
  `confirm_action` boolean, title "This turn passed the engine's limit", buttons "Keep going" / "End in a draw", the body
  in `presentation.description`; asks the active person, else the first person) and `heldByEveryone` as the merge gate of
  `MagicStack`. `forge-harness/.../AGENTS.md` says so. No protocol change.
- **What, Forge (`engine/forge.patch`):** `Game`: `RunawayChoice`, `RUNAWAY_CONTINUES_PER_TURN` (3), a per-turn allowance
  for each limit (a yes raises that limit by its own size), the card limit asked at the next trigger or token request
  (`cardsCapPending`), `checkRunawayCap` renamed `endRunawayGame`; with no choice installed the limits draw as before.
  New `forge.game.zone.StackMerge` (the allowlist and why each entry is safe, in its Javadoc and `docs/big-turns.md`),
  `MagicStack.resolveAlike`, `setMergeGate`, `getMergedResolutions`, `TriggerHandler.watches` and `hasWaitingTriggers`.
- **Tests:** `BigTurnsTest` (21 checks, all pass) and `BigTurnTimingTest` (the timings in `docs/big-turns.md`), run as an
  overlay on `mtg-harness-test:l2-ai`; break-its in one container, each mutation failing named checks.
- **Bridge (not engine, same branch):** `heldPass` sends `exhaustStack` on automatic passes over a whole-stack run of 5 or
  more alike untargeted triggers; `mtg stop`; the runaway question shown with the engine's words and announced to all.
- **Rollback:** engine1117-cap.

### 2026-11-15 engine1116-teams3: the 2HG house rule, a partner's life gain or loss is yours (built, not deployed)
- **Problem:** the user's answer to the rules audit's first conflict (2026-11-15): build it as a house rule. In 2HG a
  teammate's life gain or loss also counts as yours for "you gain/lose life" triggers and conditions. CR 810.9 has them
  happen to each player alone, so this is not the CR (`docs/game-modes-spec.md` §5.9.1 says so). Commander damage stays 42
  summed over the team (the user: no change).
- **What, Forge (`engine/forge.patch`, behind the new `GameRules.teamLifeEvents`, which counts only with
  `sharedTeamLife`):** `Trigger.matchesValidLifePlayer` (used by `TriggerLifeGained`, `TriggerLifeLost`,
  `TriggerLifeLostAll`): a gain or loss by a teammate of the trigger's controller is tested as the controller's own, so
  Ajani's Pridemate grows on the partner's gain; the event is still one player's, so each trigger fires once per gain.
  `ReplaceGainLife.gainedByTeammate`: "if you would gain life" replacements (Boon Reflection) apply to the partner's gain,
  each replacement once. `Player.lifeEventTeam` and `getTeamLifeGainedThisTurn`, `getTeamLifeGainedTimesThisTurn`,
  `getTeamLifeLostThisTurn`, `getTeamLifeLostLastTurn` (the team's sums) feed the counts `LifeYouGainedThisTurn`,
  `LifeYouLostThisTurn`, `LifeYouGainedTimesThisTurn`, the player counts `LifeLostThisTurn`, `LifeLostLastTurn`,
  `LifeGainedThisTurn` and the `LostLifeThisTurn` player property; a gain's or loss's `FirstTime` is the team's first that
  turn. Each player's own fields and getters are unchanged, so rewinds and game copies copy them as before. Not changed
  (chosen): "if you would lose life" replacements, opponents' counts (`LifeOppsLostThisTurn`).
- **What, harness (`engine/manabrew.patch`):** `configureTeamRules` turns `setTeamLifeEvents(true)` on with
  `setSharedTeamLife(true)` (no request field: every 2HG game has it); `forge-harness/.../AGENTS.md` says so; 6 new
  `TeamGameTest` checks and one more line in `requestSetsTeamsAndTwoHeadedGiantNumbers` (41 in all). No protocol change.
- **Source:** tree `tmp/wt-2hghouse/tmp/eb-house`, a clone of `tmp/wt-teams/tmp/eb1116-teams` (engine1116-teams2, left
  untouched): branch `2hg-house` = `teams-1116` (`ba4da9e`) + `1806dd9`; its `forge/` branch `2hg-house` =
  `teams-1116` (`85bc8c3d`) + `02c1dad1`. Patches regenerated with `ENGINE_WORK_DIR=tmp/wt-2hghouse/tmp/eb-house
  ENGINE_BUILD_DIR=tmp/wt-2hgrules/tmp/engine-build bash engine/make-patches.sh` (446 and 58 files); against main's
  engine1116-teams2 patches only the house-rule files and hunk offsets differ.
- **Build:** through `tmp/slot.js`, `ENGINE_BUILD_DIR=tmp/wt-2hgrules/tmp/engine-build bash engine/build-images.sh
  engine1116-teams3`: `mtg-forge-node:engine1116-teams3` `c156f48555ce`, `mtg-relay:engine1116-teams3` `5b2f8fd69dc8`
  (relay unchanged); test image `mtg-harness-test:engine1116-teams3` `21ef2452af0c` (`--target java-builder`). The running
  stack was not touched.
- **Proof:** `engine/checks/harness-tests.sh` in `mtg-harness-test:engine1116-teams3` on
  `tmp/wt-2hghouse/tmp/eb-house/forge-harness`: 18 of 18 classes, 194 checks (`TeamGameTest` 41). New checks:
  `aPartnersLifeGainTriggersYourPridemateOnce` (Red gains 3: White's and Red's Pridemates once each, Yellow's not),
  `lifeGainedThisTurnCountsThePartnersGain` (Angelic Accord's count: Red's 4 gained and 2 lost are White's, not Yellow's;
  each player's own record unchanged), `theFirstGainEachTurnIsTheTeams` (Attended Healer once on Red's first gain, not
  again on White's), `aPartnersLifeLossTriggersYourLoseLifeTrigger` (Gonti's Machinations on a Bolt to Red),
  `yourLifegainReplacementDoublesAPartnersGainOnce` (White's Boon Reflection: Red's 2 becomes 4, an opponent's stays 2),
  `partnersLifeEventsAreTheirOwnWithoutTheHouseRule` (shared life with the flag off: no trigger, no count, no doubling).
  Break-it (`tmp/wt-2hghouse/tmp/mutate-house.sh`: the nine changed Forge classes compiled into the harness classpath
  ahead of the engine1116-teams2 jar, one mutation at a time, each file restored and checked by sha256), baseline 41 of
  41: the trigger's partner test removed fails `aPartnersLifeGainTriggersYourPridemateOnce` and
  `theFirstGainEachTurnIsTheTeams`; the first gain the player's own fails `theFirstGainEachTurnIsTheTeams`; gained and
  lost this turn the player's own each fail `lifeGainedThisTurnCountsThePartnersGain`; the replacement's partner test
  removed fails `yourLifegainReplacementDoublesAPartnersGainOnce`; a gain also run as each partner's (the double trigger)
  fails `aPartnersLifeGainTriggersYourPridemateOnce` (2 triggers); the rule on with shared life alone fails
  `lifelinkRaisesTheTeamAndTriggersOnlyItsController` and `partnersLifeEventsAreTheirOwnWithoutTheHouseRule`; the harness
  not setting it fails `requestSetsTeamsAndTwoHeadedGiantNumbers`. Live, `LIVE_STACK=8 LIVE_TIMEOUT=600 sh
  tools/live-check.sh engine1116-teams3 tests/live_2hg_check.js`: 24 of 24. A headless 2HG Commander game to the end on
  test stack 8 (port 9452, `tmp/wt-2hghouse/tmp/headless-2hg.sh`, `bridge/engine-test.js --seats 4 --bots 3 --mode 2hg`):
  80 shared life, 33 turns, 632 responses, Yellow + Blue won. `tests/test_table_golden.js` 6 games match;
  `tests/test_bridge_golden.js` (with `MTG_HOME` at the main checkout, for Manabrew's preset decks) 1072 of 1072.
- **Deploy (when wanted):** TTS closed, no game running, from main after this branch is merged:
  `MTG_MANABREW=tmp/wt-2hghouse/tmp/eb-house node tools/deploy.js --image engine1116-teams3`.
- **Rollback:** `node tools/deploy.js --image engine1116-teams2` (or `engine1115b`, the live one).

### 2026-11-15 engine1116-teams2: engine1116-teams and the 2HG rules audit together (built, not deployed)
- **What:** one engine with both 2026-11-15 changes: engine1116-teams (below) and engine1115-2hgrules (its entry below).
  The 2hg-rules Forge commits `e71b3451`, `a34d23ca`, `5dd8325a`, `ec4266d5` (in `tmp/wt-2hgrules/tmp/eb-rules`) cherry-picked
  onto `forge/` branch `teams-1116` as `e7b32d36`, `4ec7daea`, `6edccf0c`, `85bc8c3d`; its harness tests `a19510f`..`8b33391`
  onto `teams-1116` as `6c97e3b`..`ba4da9e`. No conflicts (both touch `Player.java` in different places). Patches
  regenerated (forge.patch 440 files, manabrew.patch 58); every per-file section from main's engine1115-2hgrules patches
  is unchanged in them, and only the engine1116-teams files differ.
- **Build:** `ENGINE_BUILD_DIR=tmp/wt-teams/tmp/engine-build-teams bash engine/build-images.sh engine1116-teams2` through
  `tmp/slot.js`: `mtg-forge-node:engine1116-teams2` `a904893325fc`, `mtg-relay:engine1116-teams2` `5173c7e692c2`; test image
  `mtg-harness-test:engine1116-teams2` `5e579df9370c`. The running stack was not touched.
- **Proof:** `engine/checks/harness-tests.sh` in `mtg-harness-test:engine1116-teams2`: 18 of 18 classes, 188 checks
  (TeamGameTest with the 2hg-rules checks, PlayerRulesTest 13). `node engine/checks/mutate-player-rules.js
  tmp/wt-teams/tmp/eb1116-teams engine1116-teams2`: 12 of 12 caught. Headless games to the end, `bridge/engine-test.js --seats 4 --bots 3 --mode ...` on test stack 7 (port 9451,
  beside the real stack) through `tmp/slot.js`: **2v2** 35 turns, 40 life each, Yellow + Blue won after White and Red
  lost; **Juggernaut** (Red, defaults) 21 turns, Red started at 80 life with 10 cards, went first and drew 2 a turn,
  Red alone won ("Ramses" deck; White and Yellow were marked lost alive at 36 and 40 when Blue fell, most likely the
  commander's own win line, not checked); **Juggernaut** (White, `--jugg-order after --jugg-cmd 42`) 44 turns, the
  turns went J, Red, J, Yellow, J, Blue, J... (the library 2 shorter on each Juggernaut turn), White lost at -10 life
  and the three won together; **2HG** 26 turns, 80 shared life, Yellow + Blue won. The same four on engine1116-teams
  first (2v2, Juggernaut defaults and 2HG to the end; the "after" run hit the merge in progress and was redone).
  `LIVE_STACK=7 LIVE_TIMEOUT=600 sh tools/live-check.sh engine1116-teams2 tests/live_2hg_check.js`: 24 of 24.
- **Deploy (when wanted):** TTS closed, no game running, from main after this branch is merged:
  `MTG_MANABREW=tmp/wt-teams/tmp/eb1116-teams node tools/deploy.js --image engine1116-teams2`.
- **Rollback:** `node tools/deploy.js --image engine1115b`.

### 2026-11-15 engine1116-teams: per-player rules for 2v2 and Juggernaut (built, not deployed; superseded by engine1116-teams2)
- **Problem:** the next game modes (`docs/game-modes-spec.md` §4.1, §6): 2v2 Team Commander needs nothing the 2HG plumbing
  lacks, but Juggernaut needs per-player rules the engine had no way to take: the Juggernaut's extra draw and land plays,
  its own commander-damage limit (42 as an option, the others 21), the Juggernaut going first (no roll), and the
  optional turn order "the Juggernaut after every challenger".
- **What, Forge (`engine/forge.patch`):** `GameRules.startingPlayer` (-1 by default), read by
  `GameAction.determineFirstTurnPlayer` after the Puzzle check; `RegisteredPlayer.commanderDamageToLose` (0: the game's
  limit) and `Player.getCommanderDamageToLose` (the player's own, else the rules'), used by the commander-damage loss
  check and by forge-ai `ComputerUtilCombat.getLifeThreateningCommanders`; `ReplaceBeginTurn` reads `ExtraTurn$ False`
  (replace only a turn that is not an extra turn; before, `ExtraTurn` could only mean True). Outside these settings
  every path is as before.
- **What, harness and node (`engine/manabrew.patch`):** `gameConfig` / `StartGameRequest` players gain `perks` (Forge
  card-script lines: Name:, Oracle:, SVar:, T:, S:, R:), `commanderDamageToLose` and `goesFirst`.
  `ManaBrewEngineAdapter.configurePlayerRules` refuses an unknown perk line, a limit below 1 and two first players,
  and sets `GameRules.startingPlayer`; `configurePlayer` sets the player's limit; after `match.createGame()`
  `host/Perks.addAll` makes one effect card per player with perks (`GamePieceType.EFFECT`, owner the player, in the
  command zone; an immutable card with no effect source, so neither the command zone nor EffectsView shows it). Node
  `java_backend.rs`: `GameConfigPlayer` and `PlayerConfig` carry the three fields (serde defaults; skipped when empty),
  `apply_game_config` copies them. The relay passes `gameConfig` as it is, so its source is unchanged.
- **The perks the bridge sends** (`bridge/teams.js` `juggPerks`, the same lines `PlayerRulesTest` proves): extra draw, a
  static `Phase` trigger in the draw step (`DB$ Draw`); extra land plays, a continuous `AdjustLandPlays`; turn order
  "after", a static upkeep trigger on each opponent's upkeep (`DB$ AddTurn`, an extra turn after this one) plus a
  `BeginTurn` replacement `ExtraTurn$ False | Skip$ True` on the Juggernaut's own normal turns.
- **Source:** tree `tmp/wt-teams/tmp/eb1116-teams`, a clone of `tmp/eb1115b` (left untouched): branch `teams-1116` =
  `nocomment-1115` + `0569073` (feature), `36617e3` (a missing import found by the first build), `4eb95da` (the test
  helper resets the phase's active triggers, as `PhaseHandler.onPhaseBegin` does); its `forge/` branch `teams-1116` =
  `19931d89` + `7451885e`. No comments in the Manabrew Java. Patches regenerated with `ENGINE_WORK_DIR=tmp/wt-teams/tmp/eb1116-teams
  ENGINE_BUILD_DIR=tmp/wt-teams/tmp/engine-build-teams bash engine/make-patches.sh` (forge.patch 438 files).
- **Build:** through `tmp/slot.js`, `ENGINE_BUILD_DIR=tmp/wt-teams/tmp/engine-build-teams bash engine/build-images.sh
  engine1116-teams`: `mtg-forge-node:engine1116-teams` `0966b1c0d6cb`, `mtg-relay:engine1116-teams` `b07cf1600b20`
  (the same relay layers as engine1115-2hg); test image `mtg-harness-test:engine1116-teams` `f92b8299f270`. The running
  stack was not touched.
- **Proof:** `engine/checks/harness-tests.sh` in `mtg-harness-test:engine1116-teams`: 18 of 18 classes, 178 checks (new
  `PlayerRulesTest`, 13). Break-it `node engine/checks/mutate-player-rules.js tmp/wt-teams/tmp/eb1116-teams`: 12 of 12
  mutations (3 Forge, 5 Perks, 4 adapter) caught by name, the tree unchanged by sha256. Headless results: see engine1116-teams2.
- **Deploy (when wanted):** TTS closed, no game running, from main after this branch is merged:
  deploy engine1116-teams2 instead (it has this and the 2HG rules audit).
### 2026-11-15 engine1115-2hgrules: Two-Headed Giant rules audit (built, not deployed)
- **Problem:** the user (2026-11-15): "In 2 headed giant [an] effect that affects you affects your teammates the same;
  the engine should treat two people [on a team] the same." Every 2HG rule of CR 810 (effective 2026-11-06) and 701.34b
  was checked against the engine (`docs/game-modes-spec.md` §5.9.1 has the whole table). Six places treated the partners
  apart where the rules make them one:
  - 810.9h: a partner of a "can't lose life" player (Platinum Emperion) could still pay life, and paid it for nothing
    (`canPayLife` read only the payer, `loseLife` then lost nothing).
  - 810.8a: the partner of a "can't win" player (Abyssal Persecutor) could win (Thassa's Oracle).
  - 810.10c: a partner of a "can't get poison counters" player (Melira, Sylvok Outcast) still got them.
  - 810.10a: the opponents' poison count (Phyrexian Swarmlord, Mycosynth Fiend, Vishgraz) added both opponents' mirrored
    counts, twice the team's.
  - 810.9d / 810.9f: "each player's life total becomes N" set every member in seat order (the first seat always the one
    affected), and a redistribution could take both partners.
  - 701.34b: proliferating both partners gave the team two poison counters, not one.
- **What, Forge (`engine/forge.patch`, all behind `GameRules.sharedTeamLife`; `cantWin` reads only the player outside
  it):** `Player.canPayLife` refuses a payment above 0 when the team can't lose life; `Player.cantWin` reads every partner
  still in the game; `Player.canReceiveCounters` reads the partners for poison; `getOpponentsTotalPoisonCounters` counts
  each opposing team once; `LifeSetEffect.oneMemberOfEachTeam` asks a team's first listed member which partner a
  "becomes N" sets (the Forge AI takes the first) and keeps the first chosen partner of a redistribution;
  `CountersProliferateEffect.poisonedPlayers` asks the proliferating player which chosen partner gets the poison counter.
  Tried and taken back in the same branch: letting a partner's "can't lose" stop an opponent's alternate win. A player who
  wins ends the game at once (CR 104.1), and Forge's own `loseConditionMet` skips can't-lose effects for that reason, so
  the team check keeps skipping it (guard `anOpponentsAlternateWinBeatsAPartnersCantLose`).
- **What, harness (`engine/manabrew.patch`):** tests only, 10 new `TeamGameTest` checks (35 in all). No node, relay or
  protocol change.
- **Source:** tree `tmp/wt-2hgrules/tmp/eb-rules`, a clone of `tmp/eb1115b`: branch `2hg-rules` = `nocomment-1115`
  (`44de312`) + `a19510f`, `56d31e0`, `adcf6fd`, `742377d`, `8b33391` (tests); its `forge/` branch `2hg-rules` = `19931d89` +
  `e71b3451`, `a34d23ca`, `5dd8325a`, `ec4266d5`. Patches regenerated with `ENGINE_WORK_DIR=tmp/wt-2hgrules/tmp/eb-rules
  ENGINE_BUILD_DIR=tmp/wt-2hgrules/tmp/engine-build bash engine/make-patches.sh` (56 and 438 files: `LifeSetEffect` and
  `CountersProliferateEffect` are new to the patch).
- **Build:** 2026-11-15 through `tmp/slot.js`, `ENGINE_BUILD_DIR=tmp/wt-2hgrules/tmp/engine-build bash
  engine/build-images.sh engine1115-2hgrules`: `mtg-forge-node:engine1115-2hgrules` `01be70a2e78f`,
  `mtg-relay:engine1115-2hgrules` `b3d530c62920` (relay source unchanged, the same layers as engine1115-2hg's); test image
  `mtg-harness-test:engine1115-2hgrules` `32ae2b0f77e2` (`--target java-builder`, same tree).
- **Proof:** in `mtg-harness-test:engine1115-2hgrules` on `tmp/wt-2hgrules/tmp/eb-rules/forge-harness`,
  `engine/checks/harness-tests.sh` with no class name: 17 of 17 classes, 175 checks (`TeamGameTest` 35). Break-it
  (`tmp/wt-2hgrules/tmp/mutate-rules.sh`: the changed Forge classes compiled into the harness classpath ahead of the
  engine1115b jar, one mutation at a time, each file restored and checked by sha256), baseline 35 of 35: pay life without
  the team's can't-lose fails `payingLifeUsesTheTeamTotalAndATeammateWhoCantLoseLifeStopsIt`; can't win on the player
  alone fails `aTeammateWhoCantWinStopsTheTeamsWin`; can't get poison on the player alone fails
  `aTeammateWhoCantGetPoisonKeepsItOffTheTeam`; opponents' poison summed over players fails
  `opponentsPoisonIsCountedOnceATeam`; every partner set fails `settingEachPlayersLifeAffectsTheMemberTheTeamChooses` and
  `aRedistributionTouchesOneMemberOfEachTeam`; the first partner set with no choice fails `settingEach...`; proliferate
  poison on every chosen partner fails `proliferatingBothPartnersGivesTheTeamOnePoison`; can't-lose effects (own and
  partner's) let stop an opponent's win fails `anOpponentsAlternateWinBeatsAPartnersCantLose`; a life loss not shared fails
  10 checks, the new guards `settingOnePlayersLifeMovesTheTeamByTheDifference` and
  `eachOpponentLosingLifeCountsEveryPlayerOfTheTeam` among them. Live, `LIVE_STACK=7 LIVE_TIMEOUT=600 sh
  tools/live-check.sh engine1115-2hgrules tests/live_2hg_check.js`: 24 of 24. `tests/test_table_golden.js`: 6 games
  match; `tests/test_bridge_golden.js`: 1064 of 1066, the two that differ list deck files that are not in the repo
  (`decks/ashling_limitless_commander.json` and others, missing on main too; no bridge file changed here).
- **Known limits:** 810.9d when a card sets each player in a `RepeatEach` (Biorhythm: the last seat's number stands);
  "each player loses a third of their life" (Pox, `RepeatEach`) works the second partner's third out from the lowered
  total; the Forge AI picks the first partner in the two new choices. The Level 1 limits of §5.9 stand (own turns, own
  blocks).
- **Deploy (when wanted):** TTS closed, no game running, from main after this branch is merged:
  `node tools/deploy.js --image engine1115-2hgrules`.
- **Rollback:** `node tools/deploy.js --image engine1115b`.

### 2026-11-14 engine1115b: no comments in the Manabrew Java (built, not deployed)
- **Problem:** `engine/manabrew.patch` shipped one Java comment, against the no-comments rule for Manabrew Java
  (`manabrew/AGENTS.md`): `forge-harness/src/main/java/forge/harness/common/ActionSpace.java` line 395 (in
  `getStackTargetCandidates`, the `catch (NullPointerException upstream)` of the Spider-Sense fix), "Forge's
  SpellAbility.isValid reads root.getCardState() unguarded; ...". It was the only `//` or `/*` comment our patch adds to
  Manabrew Java (the two other `//` hits are the card name "Bottomless Pool // Locker Room" in `CardStateFlagsTest`).
  `engine/forge.patch` has comments (the 2HG CR notes, `AssimilateEffect` javadoc); Forge has no such rule, so they stay.
- **What:** the comment line removed; no code changed. `engine/manabrew.patch` differs from engine1115-2hg's by that line
  and the hunk's line counts; `engine/forge.patch` is unchanged.
- **Source:** tree `tmp/eb1115b`, a clone of `tmp/wt-2hg/tmp/eb1115-2hg` (left untouched as the rollback source): branch
  `nocomment-1115` = `2hg-1115` (`f995fab`) + `44de312`; its `forge/` branch `nocomment-1115` = `19931d89`. Patches
  regenerated with `ENGINE_WORK_DIR=tmp/eb1115b ENGINE_BUILD_DIR=tmp/wt-nocomment/tmp/engine-build-nc bash
  engine/make-patches.sh` (56 and 436 files, as before).
- **Build:** through `tmp/slot.js`, `ENGINE_BUILD_DIR=tmp/wt-nocomment/tmp/engine-build-nc bash engine/build-images.sh
  engine1115b`: `mtg-forge-node:engine1115b` `c298b620cfd8`, `mtg-relay:engine1115b` `8f10863542e6`; test image
  `mtg-harness-test:engine1115b` `81c1bd1b6e81` (`--target java-builder`, same tree).
- **Proof:** in `mtg-harness-test:engine1115b` on `tmp/eb1115b/forge-harness`, `engine/checks/harness-tests.sh` with no
  class name: 17 of 17 classes, 165 checks (the same as engine1115-2hg). Live on test stack 5 (port 9449, beside the real
  stack): `LIVE_STACK=5 LIVE_TIMEOUT=600 sh tools/live-check.sh engine1115b tests/live_2hg_check.js` 24 of 24, and
  `LIVE_STACK=5 sh tools/live-check.sh engine1115b tests/live_events_check.js` 51 of 51. `tests/test_table_map.js` with
  `MTG_MANABREW=tmp/eb1115b`: 615 checks pass.
- **Deploy (when wanted):** TTS closed, no game running, from main after this branch is merged:
  `MTG_MANABREW=tmp/eb1115b node tools/deploy.js --image engine1115b` (retags node and relay).
- **Rollback:** `node tools/deploy.js --image engine1115-2hg`.

### 2026-11-14 engine1115-2hg: Two-Headed Giant Level 1 (built, not deployed)
- **Problem:** the user asked for Two-Headed Giant (`docs/game-modes-spec.md` §5, decisions §12): partners share one
  life total (30, 80 in Commander), poison (15) and a commander's damage (42, the house rule), lose together and block for
  each other; Level 1 keeps each player's own turn, the team's two back to back. Forge has team numbers but none of that.
- **What, Forge (`engine/forge.patch`, all behind `GameRules.sharedTeamLife`, off by default):** life and poison
  mirrored to the teammates after each change (`Player.shareLifeWithTeam`, `setCounters` for poison; 810.9, 810.10),
  can't gain / can't lose life for the whole team (810.9g-h), the poison limit from `GameRules.poisonCountersToLose` instead
  of 10, a new `commanderDamageToLose` with one commander's damage summed over the team (`getTeamCommanderDamage`), a
  player's loss (concession too) is the team's (`loseWithTeammate`, 810.8a-b) and a teammate's "can't lose" protects the
  team, an alternate win is the team's, a defender may block a creature attacking a teammate (`CombatUtil.canBeBlocked`,
  805.10d) and is asked to (`PhaseHandler.isTeammateAttacked`), the starting team skips both first draws (103.8b, kept
  across an extra turn), the first-player roll and Power Play start at the team's first seat (`GameAction.teamLead`).
  **New in this build, forge-ai:** `ComputerUtilCombat` reads the shared-life team for the life, poison and commander
  damage an attack costs (`attackersOfTeam`, `combatDamageTo`, `combatPoisonTo`, `getLifeThreateningCommanders`
  against `getCommanderDamageToLose`), and `AiBlockController.sortPotentialAttackers` sorts a teammate's attackers in
  with its own, so a Forge AI blocks for its partner. Outside a shared-life game every one of these reads the player
  alone, as before (the team is just the player, the limit 21).
- **What, harness and node (`engine/manabrew.patch`):** `StartGameRequest` gains `teamRules` (`none`, `teams`,
  `sharedLife`), `poisonToLose`, `commanderDamageToLose` and per player `team`, `startingLife`, `startingHand`;
  `ManaBrewEngineAdapter.configureTeamRules` refuses an unknown rule, a missing or negative team, fewer than two teams,
  uneven `sharedLife` teams, partners apart in seat order, partners at different starting life and limits below 1; the
  2HG defaults by team size (2 heads: 30 life, 80 in Commander, poison 15, commander damage 42). The roll offers only team
  leads. `GameViewDto.teamRules` (rule and limits) when a team has two players; a teammate's hand shown to the viewer in
  a `sharedLife` game (`InteractiveSnapshotExtractor.sharesHandWith`, 810.5). Node: the room controller's `gameConfig`
  roomRelay message is kept (`HostSnapshot.game_config`) and applied to the next game started; the relay passes it
  (allow-list in `manabrew-server/src/connection.rs`); the Rust backend logs a warning and ignores it.
- **Source:** tree `tmp/eb1115-2hg` in the outer worktree `tmp/wt-2hg`, a clone of `eb1114-rejoin`: branch `2hg-1115`
  = `rejoin-1114` (`df0e503`) + `4f4411c` (the harness, protocol, node and relay work of `tmp/mb-2hg` branch
  `2hg-1113`, `fc28388..3badb9c`, applied as one diff with no conflicts) + `f995fab` (new checks). Its `forge/` is a
  clone of `tmp/mb-2hg/forge` (`ef17522a`, `0d5e213f` planechase, `7f3026cb` review fixes) + `19931d89` (the AI).
  `engine/manabrew.patch` is `git diff fd16e2f` of that branch (56 files), `engine/forge.patch` is `git diff e7d2b93`
  of its `forge/` (436 files with the Star Trek import). Main's forge patch plus this work differs from it only in the
  2HG files (checked by applying main's patch to `e7d2b93` and diffing against `7f3026cb`).
- **Build:** 2026-11-14 through `tmp/slot.js`, `ENGINE_BUILD_DIR=tmp/wt-2hg/tmp/engine-build-2hg bash
  engine/build-images.sh engine1115-2hg` (clean tree from the pinned upstream commits + both patches):
  `mtg-forge-node:engine1115-2hg` `fcb808036400`, `mtg-relay:engine1115-2hg` `034587f1f7b1` (relay rebuilt: the
  allow-list changed). Test image `mtg-harness-test:engine1115-2hg` `0097fcf338ed` (`--target java-builder`, same tree).
  Older images `mtg-forge-node:2hg` / `mtg-harness-test:2hg` (2026-11-13, on engine1113, no AI change) are superseded.
- **Proof:** in `mtg-harness-test:engine1115-2hg`, `engine/checks/harness-tests.sh` with no class name: 17 of 17 classes,
  165 checks (`TeamGameTest` 25, `RejoinRewindTest` 6, `PlanechaseTest` with the five planechase-fix checks). New
  `TeamGameTest` checks: `theAiCountsAttacksOnItsPartnerAgainstTheTeam`, `anAiDefenderBlocksForItsPartnerWhenTheTeamWouldLose`,
  `theAiSeesACommanderThreatenTheTeamsTotal`, `aRewindPutsTheTeamsLifeBackOnBothPartners` (rewind x shared life, the
  merge with engine1114-rejoin). Break-it (`tmp/wt-2hg/tmp/mutate-2hg.sh`: the two forge-ai classes compiled into the
  harness classpath ahead of the image's Forge jar, one mutation at a time, each file restored and checked by sha256):
  block sort on own attackers fails `anAiDefenderBlocks...`; remaining life on own attackers fails `theAiCounts...` and
  `anAiDefenderBlocks...`; poison on own attackers, and `attackersOfTeam` on the player alone, each fail
  `theAiCounts...`; the commander threat on own damage at 21, and on the player alone, each fail
  `theAiSeesACommander...`; a restore without the snapshot fails `aRewindPuts...`. Baseline 25 of 25.
  Live, `LIVE_STACK=5 LIVE_TIMEOUT=600 sh tools/live-check.sh engine1115-2hg tests/live_2hg_check.js` (four human seats,
  2HG Commander): 24 of 24 (partners see each other's hands and no one else's, 80 life, poison 15, commander damage 42,
  the team's first seat starts and its turns come back to back, both first draws skipped, shared life and poison, 41 over
  the team stays in, 42 loses both, the other team wins). The check now waits for the dealt hands before looking at them
  (its first run here read a board from before the deal, 0 of 0 cards) and fails if it never did.
- **Known limits:** spec §5.9 (each defender still declares blocks on their own; 810.9d, 810.9f and 701.34b left out;
  poison set in bulk is not mirrored; the Rust backend has no team rules).
- **Deploy (when wanted):** protocol changed, so both images: TTS closed, no game running, from the merged checkout
  `node tools/deploy.js --image engine1115-2hg` (retags node and relay). The bridge and table changes are on branch `2hg`
  and work on the old engine for free-for-all games; a 2HG start on an engine without `gameConfig` would start a plain
  free-for-all, so deploy the engine with the branch.
- **Rollback:** `node tools/deploy.js --image engine1113` (the live one, node `4d0f4dcaa0f7`, relay `d88922ebdd9f`), or
  `engine1114-rejoin` if that went live first.

### 2026-11-14 engine1114-rejoin: a rewind brings back a player who conceded or lost after the point (built, not deployed)
- **Problem:** the user asked that a player who conceded can get back into the game when the table rewinds. A rewind to a
  point from before a concession (or any loss) left that player out: `Game.onPlayerLost` (CR 800.4a) sets the outcome,
  takes the player out of `Game.getPlayers()` into `getLostPlayers()`, and in a game of 3 or more makes every card they own
  cease to exist (zone `None`, in no list) and hands the permanents they controlled back to their owners. `GameSnapshot`
  only walks the players of the live game, so the restore set the others back and left the player out, outcome and all.
- **What (harness only):**
  1. Each restore point (`SavedState`) also keeps the ids of the players still in the game at it (`playersInGame`, a player
     whose outcome is already a loss counts as out) and a `CardPlaces`: every card's zone at the point (stack cards aside)
     and, for a card controlled by someone other than its owner, a copy of `Card.tempControllers` (private, read by
     reflection; listed in `native/extra-config/reflect-config.json` for the native image).
  2. `restoreState` calls `rejoinPlayers` before `GameSnapshot.restoreGameState`. For each registered player the point had
     in the game who is out now: outcome cleared (`getStats().setOutcome(null)`, so `hasLost()` is false and the view's
     `status` is `playing`), `setHasLost(false)` on the view, off `getLostPlayers()`, and `getPlayers()` rebuilt in seat
     order (so `getNextPlayerAfter`, priority and the restore vote see them again). `CardPlaces.putBack` then puts their own
     cards back into the zones the point had them in (the same card objects, with `Zone.add(..., rollback=true)` so no
     zone-change bookkeeping runs), and gives back each permanent they controlled with its original temp-controller
     timestamp, moving it off its owner's battlefield list. The snapshot then sets everything else as it does for any player.
  3. A player already out at the point stays out; a rewind with nobody to bring back does nothing new.
- **Not covered (found on the way, not regressions):** control set by `Card.setController` (an exchange of control) is not
  given back. And for every card, not only a returning player's, **counters added after a point stay after a rewind**:
  `GameSnapshot` builds its copies from the paper card, so they carry no counters, and the restore never sets counters on a
  live card (a probe in `RejoinRewindTest`, 2026-11-14: +1/+1 counters set after the point were still 3 after the rewind,
  same card object). That is a general rewind bug worth its own fix.
- **Bridge:** `checkRestored` says "<names> is/are back in the game." in the chat and the game log for each player the
  rewound board shows playing whom `noteOuts` had seen go out (once; the out record is then forgotten as before). The rest
  of the table already follows the engine's `status`: `isPlaying` (concede, rewind requests, the vote's waiting list, fix
  tools), the life counter relit on a jump (`engine-renderer.lua`, unchanged), and the node's `active_player_usernames`
  (a rejoined seat counts as active again).
- **Files:** harness `ManaBrewInteractiveSession` (`SavedState`, `saveState`, `playersInGame`, `rejoinPlayers`,
  `restoreState`), new `CardPlaces`, `reflect-config.json`, `AGENTS.md` (restore-point paragraph); new test
  `RejoinRewindTest` (6 checks: `aConcededPlayerRejoinsOnARewindToBeforeTheConcession`,
  `aPlayerAtZeroLifeRejoinsOnARewindToBeforeTheLoss`, `aRewindToAfterTheConcessionKeepsThePlayerOut`,
  `aRejoinedPlayerTakesTheirTurnAndVotes`, `aRejoinedCommanderComesBackOnce`,
  `permanentsThatChangedControlComeBackWithTheirController`), added to `engine/checks/harness-tests.sh`. Outer repo:
  `bridge/bridge.js` (`checkRestored`, `onConcede` comment), `tests/test_bridge_claims.js` (+6 "rejoin:" checks), new live check
  `tests/live_rejoin_check.js`. No protocol
  change.
- **Source:** tree `tmp/eb1114-rejoin` in the outer worktree `.claude/worktrees/agent-ac7d563c775ca72fd`, a clone of
  `tmp/eb1113`: branch `rejoin-1114` = `fd16e2f` + `866240c` (the committed `engine/manabrew.patch` of `c1170fe` applied;
  its `git diff fd16e2f` reproduces that patch byte for byte) + `0d6dfa3` (this change). `engine/manabrew.patch` is that
  branch's `git diff fd16e2f` (55 files); `forge.patch` unchanged. So this build **also carries the planechase-fix-1113 source
  (section 2), built for the first time here**. (Branch `rejoin-on-1113`, `1bd7900`, is the same change on `2af9fe9`, where
  it was first written and tested.)
- **Build:** 2026-11-14 through `tmp/slot.js`: `ENGINE_BUILD_DIR=$PWD/tmp/engine-build-rejoin bash engine/build-images.sh
  engine1114-rejoin` (pinned upstream + both patches in a clean LF tree). `mtg-forge-node:engine1114-rejoin` `3e8f2005bda9`
  (03:25 EST); `mtg-relay:engine1114-rejoin` `4e47919e1966` (all layers cached, 2026-11-12 20:07 stamp; relay source
  unchanged). Test image `mtg-harness-test:engine1114-rejoin` (`--target java-builder` from the same tree).
- **Proof:** the built tree in `mtg-harness-test:engine1114-rejoin`: 16 of 16 classes, 140 checks (the five new
  planechase-fix `PlanechaseTest` checks among them, run here for the first time). Live, `tools/live-check.sh
  engine1114-rejoin tests/live_rejoin_check.js` (three human seats, `LIVE_STACK=7`): 9 of 9: a seat concedes on turn 4, its
  permanents leave, it is not awaited in the rewind vote, after the rewind all three seats see it `playing` with the
  point's life and zone counts, it is awaited in the next vote, and it is asked to act on its own next turn. The same
  check on `engine1113` fails 4 of 8 and times out: after the rewind every seat still sees the seat `conceded` (its cards
  back on the board, which the old snapshot already did), and it is not awaited in the next vote. Earlier, on the engine1113 harness in `mtg-harness-test:engine1112`: 16 of 16 classes (135 checks), the new
  class 6 of 6; before the fix 4 of its 5 first checks failed ("Blue has still lost: has conceded", "the turn after White's
  goes to Red"). Break-it, one mutation at a time in the mounted harness, restored by sha256 each time (all restored):
  no `rejoinPlayers` call fails 5 checks (all but the stays-out one); rejoined players appended instead of in seat order
  fails 4 ("players in the game are [White, Red, Blue]", "the turn after White's goes to Red"); no `putBack` fails 4
  ("Blue's state is not the checkpoint's"); lost players counted as in the game at the point fails
  `aRewindToAfterTheConcessionKeepsThePlayerOut`; the outcome left set fails 4 (incl. "White's rewind awaits seats []");
  no temp controllers given back, and no move off the owner's battlefield, each fail
  `permanentsThatChangedControlComeBackWithTheirController`. Bridge: `test_bridge_golden` 1066 of 1066, `test_bridge_claims`
  1451 of 1451, `test_bridge_events` 602 of 602, `test_table_map` 613 of 613 (`MTG_MANABREW=tmp/eb1114-rejoin`); break-it
  without the chat line fails 2 rejoin checks, without the log line 1, naming every playing player 4.
- **Deploy (when wanted):** first the planechase spike on this image (section 2, steps 3 and 4: `LIVE_STACK=1
  LIVE_TIMEOUT=600 bash tools/live-check.sh engine1114-rejoin tests/live_planechase_check.js`, then `LIVE_ARGS=--raw`),
  since the image carries those fixes too. Then, with TTS closed and no game running, from the merged main checkout:
  `node tools/deploy.js --image engine1114-rejoin` (node only, no protocol change; the bridge change is in this commit and
  works on the old engine too, it just never fires there).
- **Rollback:** `node tools/deploy.js --image engine1113` (node `4d0f4dcaa0f7`, relay `d88922ebdd9f`).

### 2026-11-13 engine1113: the engine1112 review follow-ups (deployed 2026-11-13 09:37 UTC)
- **Problem:** the four follow-ups the engine1112 review left (that entry, "Follow-ups, none blocking"): the combat flags cost
  three board-wide static scans per creature on every seat's snapshot; delayed triggers sent `hostCardId`/`cardIds` of hand
  and library cards to every seat; a face-down permanent kept its `unlockedDoors`; a damage entry could say
  `ownerId "player--1"` or name no target.
- **What:**
  1. *Snapshot cost.* `InteractiveSnapshotExtractor.SnapshotRound` caches each controller's `CombatUtil.getAllPossibleDefenders`
     and each creature's `cantBlock`/`cantAttack`/`mustAttack`. The session's `pollAction` opens a round just before it releases
     `gameLock` and drops it when it takes the lock back, so every seat's snapshot while the game waits for one action shares
     it. The game cannot change while it waits (it holds the lock at every other moment), so the output is the same. A
     snapshot outside a wait (tests, the browser bridge, a prompt's `cardDto`) gets a fresh round, which still shares the
     defenders per controller.
  2. *Delayed-trigger ids.* `EffectsView.delayed(game, shown)` takes the viewer's `shownTo`. A host or remembered card the viewer
     may not see is left out of `hostCardId`/`cardIds`, and then `text` is sent empty, because Forge's text names the card. The
     bridge's `delayedOf` now treats an empty text as hidden (fixed words "At end step: a delayed trigger" / "DELAYED TRIGGER"),
     as it already did for a hidden id; without that change it would show "At end step: " (proved below).
  3. `redact()` blanks `unlockedDoors`.
  4. *Damage entries.* `EngineEventLog` drops a damage entry whose source has no owner in the game (or no source), or whose
     player target is unknown, before it takes a `seq`; `view()` leaves out one whose target card has no id in the view (a
     token that died before any snapshot saw it). Those can leave a gap in `seq`; the bridge's gap check reads only the ring's
     first entry, so a gap inside the ring is harmless.
- **Files:** harness `InteractiveSnapshotExtractor`, `ManaBrewInteractiveSession`, `EffectsView`, `EngineEventLog`, `AGENTS.md`
  (lock, delayed, damage and face-down notes); tests `CardStateFlagsTest` (+3: `faceDownRoomHidesItsUnlockedDoors`,
  `seatsWhileTheGameWaitsShareOneRound`, `theNextWaitSeesWhatChanged`), `EffectsViewTest` (+2: `aHostInAHandIsNotNamedToAnotherSeat`,
  `aRememberedCardInAHandIsNotNamedToAnotherSeat`; `pactUpkeepIsOnItsCastersTurn` now reads the caster's view, since its Pact sits
  in a hand), `EngineEventDamageTest` (+2: `damageToACardWithNoIdIsNotSent`, `damageWithNoSourceOwnerIsNotSent`). Outer repo:
  `bridge/bridge.js` (`delayedOf`), `tests/test_bridge_claims.js` (+3 engine1113 checks), `engine/checks/SnapshotTimingCheck.java`
  (new). No protocol change.
- **Build:** the source tree is `tmp/eb1113` inside the outer repo's worktree `.claude/worktrees/agent-adfc665514bd5e1fa`: a clone
  of the clean `tmp/engine-build` (Manabrew `fd16e2f`, Forge `e7d2b93` + `engine/forge.patch`), with engine1112's 53 files copied
  from `tmp/mb-wt-merge` by the make-patches line-ending rule (its diff equalled the committed `manabrew.patch` byte for byte),
  committed there as `engine1112 base`, then these edits. `engine/manabrew.patch` is that tree's `git diff fd16e2f` (53 files, the
  8 touched sections changed); `forge.patch` unchanged. `tmp/mb-wt-merge` itself is untouched (this run could not run git there).
  Two traps on the way: a clone made with Windows' system `autocrlf=true` leaves 2344 Manabrew files CRLF in the working tree
  even after `core.autocrlf false` (every `.sh` too, which breaks the native step), so re-check out with
  `git rm -r --cached . && git reset --hard`; Forge's own `.gitattributes` (`* text=auto`) makes its files CRLF on Windows
  whatever the setting, as in `tmp/engine-build` before. Also, the committed `engine/manabrew.patch` has no CRs (the outer repo's
  `eol=lf`), so it applies only where upstream files are LF (all 53 here are). The node build took about 35 minutes (context
  transfer alone about 6); the relay rebuilt entirely from cache.
- **Timing** (`engine/checks/SnapshotTimingCheck.java` in `mtg-harness-test:engine1112`, HotSpot JVM, 4 players, 120 creatures,
  168 permanents, statics Propaganda, Ghostly Prison, Glorious Anthem, Crusade, Silent Arbiter, Norn's Annex, Pacifism, Lure):
  - A round of 4 seats' snapshots while the game waits for an action: **engine1112 median 98.98 ms (mean 100.28), engine1113
    median 34.06 ms (mean 35.61)**, about 2.9 times faster, 60 rounds each.
  - One snapshot alone (no wait, so no shared round): 100.19 ms vs 95.04 ms per 4 seats; sharing the defenders per controller
    alone saves little.
  - The flag work alone, both ways interleaved in one process: 58.3 vs 12.8 ms (old harness run) and 85.6 vs 16.6 ms (new
    harness run) per 4 seats, so the flags were about 60 to 85 % of a round; the same flags in 60 of 60 rounds.
  - The four snapshots hash the same on both harnesses (`4070d41e8d795c77`), with and without the waiting game thread: the
    output is unchanged.
  - The machine was shared with other agents' runs (a first engine1112 run on a busier machine gave medians of 323 and 136 ms
    for the same code), so take the ratios, not the milliseconds; the native image is slower in absolute terms than HotSpot.
- **Proof:** harness 15 of 15 classes in `mtg-harness-test:engine1112` (CardStateFlagsTest 18, EffectsViewTest 13,
  EngineEventDamageTest 12 checks). Break-it, each fix reverted in a copy of the harness and the touched classes run:
  stale round (never renewed) fails `theNextWaitSeesWhatChanged`; no sharing (a fresh round per snapshot) fails
  `seatsWhileTheGameWaitsShareOneRound` ("computed 0 times"); unfiltered ids fail both EffectsView hidden checks (the other seat
  got `hostCardId` and the Pact's text); `redact` without the line fails `faceDownRoomHidesItsUnlockedDoors`; targetless entries
  fail `damageToACardWithNoIdIsNotSent` (1 event, not 0); the old owner rule fails `damageWithNoSourceOwnerIsNotSent` (2 events,
  not 1). Bridge `delayedOf` without the empty-text rule fails both engine1113 claim checks ("At end step:", "NEXT UPKEEP:").
  Bridge gates with `MTG_MANABREW=tmp/eb1113`: `test_bridge_golden` 1066 of 1066, `test_bridge_claims` 1395 of 1395,
  `test_bridge_events` 597 of 597, `test_table_map` 610 of 610. Live checks against `engine1113` (test stack, port 9444,
  `mtg-relay:engine1113`): `live-check.sh engine1113 tests/live_phasing_check.js` 29 of 29, `live_events_check` 51 of 51 (the same
  counts as engine1112). Run through `bash`: `sh tools/live-check.sh` launched from PowerShell exited 1 with no output here.
- **Deploy (when wanted):** `node tools/deploy.js --image engine1113` (TTS closed, no game), with `MTG_MANABREW` pointing at a tree
  that has the engine1112 protocol (`tmp/eb1113` in that worktree, or `tmp/mb-wt-merge`; the protocol is the same) and the bridge
  change from this commit, which an older bridge lacks (an older bridge would show "At end step: " for a hidden delayed trigger).
- **Rollback:** `node tools/deploy.js --image engine1112` (node `0306d683de26`, relay `58cf2e3da251`).

### 2026-11-12 engine1112: card flags, effects, delayed triggers, damage events (deployed)
- **Problem:** the table guessed several per-permanent states (monstrous, saddled, paired, "can't attack/block") from
  text or counters. It could not show continuous effects (Fog, Teferi's Protection) or delayed triggers (unearth's exile,
  Sneak Attack's sacrifice), had no storm count, and the feed reported no damage.
- **What (`86b9279`, card flags):** `CardDto` gains `skipsNextUntap`, `monstrous`, `saddled`, `saddledBy[]`, `harnessed`,
  `solved`, `unlockedDoors[]`, `pairedWith`, `attachedToPlayer`, `protectorId`, `cantAttack`, `cantBlock`, `mustAttack`
  (booleans and lists left out when false or empty). `exerted` now holds until its controller's next untap step, not
  only the turn it was exerted. The defaults in `src/lib/gameCard.ts` are filled in.
- **What (`6b6d362`, game state):** a new `EffectsView` adds four kinds of field. Each player gets `effects[]` (`EffectDto {id, name, text,
  sourceCardId?, emblem, untilEndOfTurn, duration?}`, from the command-zone effect cards). The game gets `delayed[]` (`DelayedTriggerDto
  {id, text, controllerId, hostCardId?, cardIds[], when?, turnOf?}`, read from `TriggerHandler.delayedTriggers` and
  `playerDefinedDelayedTriggers`, both added to `reflect-config.json`) and `stormCount`. Each player also gets `spellsCastThisTurn`,
  `lifeGainedThisTurn` and `lifeLostThisTurn`. All are left out when empty or 0.
- **What (`8fac2bb`, damage events):** `EngineEventLog` adds one feed entry per damage dealt: `kind: "damage"`, `to: "Damage"`,
  `ownerId` (the source's owner), `sourceCardId`, `targetCardId` or `targetPlayerId`, `amount`, `combat`. Damage to a planeswalker or
  battle is read from its counter drop. Ring capacity 256 -> 512.
- **Files:** harness `InteractiveSnapshotExtractor`, `EffectsView` (new), `EngineEventLog`, `native/extra-config/reflect-config.json`,
  `AGENTS.md`; protocol `manabrew-protocol/src/game/mod.rs`, `manabrew-agent-interface/src/game_view_dto.rs`; tests
  `CardStateFlagsTest` (15), `EffectsViewTest` (11), `EngineEventDamageTest` (10).
- **Build:** this was the first compile of these edits. It compiled on the first try, with **no compile-fix commit**. It took the same route as batch2-1112:
  1. A manabrew patch made from `tmp/mb-wt-merge` against the clean `tmp/engine-build` tree (the manabrew half of make-patches,
     53 files, kept as `tmp/manabrew-engine1112.patch`, sha1 `653b09f9762a`).
  2. That patch applied in `tmp/engine-build` with `engine/forge.patch` (unchanged).
  3. A `docker build` from that tree of the node, the relay and `--target java-builder` (harness-test).

  `engine/manabrew.patch` is **not** regenerated yet. Regenerate it before the deploy commit. The build generates the Java
  protocol classes from the Rust types: the image's generated `CardDto.java` carries the new fields, and the harness tests
  compile against it.
- **Proof:** harness 15 of 15 classes in `mtg-harness-test:engine1112` (the three new ones pass 15, 11 and 10 checks). On a
  test stack (port 9444) the live checks match batch2-1112: `live-check.sh engine1112` (phasing/rewind) 29 of 29, `live_events_check`
  51 of 51, and the draw/mill check 20 of 20. A new wire check, `live_engine1112_check.js` (session scratchpad), passed 22 of 22 twice with
  `mtg-relay:engine1112` and 22 of 22 with `LIVE_RELAY=batch2-1112`. It shows these on the wire, through the real relay:
  - Shock on a Grizzly Bears: a damage event `{kind:"damage", sourceCardId: Shock, targetCardId: bear, amount: 2, combat: false, ownerId, to:"Damage"}`.
  - Moment's Peace: the caster's `effects` gains `{name:"Moment's Peace's Effect", text:"Prevent all combat damage this turn.",
    untilEndOfTurn: true, emblem: false, sourceCardId}`.
  - `stormCount` 2 and `spellsCastThisTurn` 2 after two spells (both absent before).
  - Dregscape Zombie's unearth: `delayed` gains `{text:"Exile Dregscape Zombie at the beginning of the next end step.",
    when:"end step", hostCardId/cardIds: the zombie, controllerId}`.
  - Fleecemane Lion's monstrosity: `monstrous: true`.
  - The other seat sees all of them.
- **Deployed 2026-11-12 ~22:25** with main `f66ba5e` (the four readability merges, the table-side display of these fields, and the
  particle-effects wiring): engine node `0306d683de26`, relay `58cf2e3da251`, table `01875e13`, save `30d57321` (old save backed up as
  `tmp/backup/TS_Save_1.f0c9f91e.json`). Two deploy gates needed fixes first: `test_table_map` (the new fields mapped, `15e15ec`) and
  `live_events_check` (a destroyed token now reads "is destroyed by Doom Blade", `f66ba5e`). Not yet seen in real TTS.
- **Deploy (as planned):** `node tools/deploy.js --image engine1112` (TTS closed, no game) retags both images. The
  relay swap is optional, because the old relay carries every new field. The deploy gate `tests/test_table_map.js` reads the protocol's `game/mod.rs`, so
  the deploy needs `MTG_MANABREW=tmp/mb-wt-merge` (batch 2 used `tmp/mb-pc`). That tree has the new fields; `mb-pc` and the
  shared `manabrew` checkout don't. The bridge does not read the new fields yet.
- **Rollback:** `node tools/deploy.js --image batch2-1112` (node `975d62f6279e`, relay `57aa07a9b314`).
- **Review (Opus, read-only, verdict deploy):** no hidden-info leak, thread-safety or snapshot-crash problem found. Follow-ups, none blocking:
  1. Snapshot cost: `InteractiveSnapshotExtractor.java` ~956-969 calls `canBlock`, `canAttackNextTurn` per defender and
     `entitiesMustAttack` for every creature on every viewer's snapshot; each scans the board's static abilities. Time it on a big
     4-player board live; if it shows, compute defenders once per controller and the flags once per snapshot round.
  2. `EffectsView.java` ~90/95 sends delayed-trigger `hostCardId`/`cardIds` to every seat unchecked, so a hand or library card's id
     can be followed by a raw-protocol client. The table never forwards these ids, and the bridge drops the text for hidden cards.
     Fix in a later image: drop ids `shownTo(card, null)` rejects.
  3. `redact()` (~555) doesn't blank `unlockedDoors` on a face-down permanent (Ixidron on an unlocked Room creature; already public).
  4. A damage entry can carry `ownerId "player--1"` or no target (a token that died before getting an id); the bridge tolerates both.
  Also: delayed entries can have empty `text`; `untilEndOfTurn` is set only for Effect and Fog sources.
  All four are done in `engine1113` (2026-11-13, above).

### 2026-11-12 batch2-1112: dungeons and Planechase in the engine view
- **Problem:** the table guessed a dungeon's room from card text and had no Planechase at all; initiative and venture
  state could not be set for tests.
- **What:** the view carries `dungeonState` with the dungeon card id and its rooms, and each player gets `completedDungeons`.
  A start request's `planes` turn Planechase on, with a dealt planar deck for players who bring none. The view carries a
  `planar` block. The planar die result is recorded once instead of asking every seat to acknowledge it. A Planechase game
  takes no restore points (rewind refused for now).
- **Files:** harness `DungeonView.java` (new), `Planechase.java` (new), `ManaBrewEngineAdapter`,
  `ManaBrewInteractiveController`, `ManaBrewInteractiveSession`, `InteractiveSnapshotExtractor`; protocol `game/mod.rs`,
  `transport/mod.rs`, `game_view_dto.rs`, `java_backend.rs`; tests `DungeonStateTest`, `PlanechaseTest`.
- **New shapes:**
  - `DungeonRoomDto {name, next[], text}`; dungeon state gains `cardId?` and `rooms[]`.
  - `PlanarStateDto {controllerId, planeIds[], dieRollsThisTurn, deckCounts{}, lastRoll?}`; `PlanarRollDto {playerId, result, seq, ...}`.
  - StateOp variants (fix directive): `Dungeon {player, name, room?}`, `CompletedDungeon {player, name}`, `Initiative {player}`,
    `Planeswalk {player, name}`, `Chaos {player}` (the last two run in the free-play pass).
- **Proof:** 12 of 12 harness classes pass; 25 of 25 gates at deploy (run with `MTG_MANABREW=tmp/mb-pc`). `4753e36` adds a
  test that a dungeon set at its last room is completed. The live spike (`rules-check planechase`: rolls per seat, the {0}
  payment, an AI with no deck, rule 901.10) was **not** run as of PLAN's note; unseen live.
- **Known limits:** no rewind in Planechase; "<plane> leaves the game" line, chaos trigger label on the stack, Interplanar
  Tunnel wording, and plane pictures ahead are open (PLAN). The shared `manabrew` checkout lacks these protocol fields.
- **Update 2026-11-13 (branch `planechase-1113`, bridge only, no engine change, no image build):** the deployed
  `engine1113` (`4d0f4dcaa0f7`) already holds every planechase-1111 harness change. Its source `tmp/eb1113` has the same
  `Planechase.java`, planar block and `Planeswalk`/`Chaos` ops, and the image's `libforgeharness.so` has their strings.
  The bridge items are done: the chaos trigger is said as chaos on the stack, in the log and in its target question.
  The 901.10 line "<plane> leaves the game with <player>" is in; the bridge tracks each plane's owner (who planeswalked
  to it, overridden by a trigger's `ownerId` on the stack, kept in the resume file). Forge's "Would you like to
  planeswalk?" and Interplanar Tunnel's "Select a card from your planar deck" are reworded. A debug scenario has a
  `"planechase"` field (`{ "planes": [...], "current": name }`, before a game only), and plane pictures are fetched when
  the pool is set. The live spike is `tests/live_planechase_check.js`:
  `LIVE_STACK=1 LIVE_TIMEOUT=600 bash tools/live-check.sh exile tests/live_planechase_check.js` (`exile` is the
  deployed engine1113 node and its relay; a test stack only; not yet run). Engine follow-up (built 2026-11-17, `engine1117-planarowners`, section 4): a `planar.ownerIds`
  map (`Planechase.planarState` plus a field in the Rust `PlanarStateDto`, which needs a node rebuild); the bridge takes
  it over its own owner tracking, kept for an engine without it.
- **Rollback:** `node tools/deploy.js --image batch1112` (from main `dd9f12c`). The same commits also exist as `2841bf3`,
  `53057d9` on `pc-src` and `09d608b` on `planechase-1111` (rebased copies).

### 2026-11-12 batch1112: attack taxes, defender names, draw and mill
- **Problem:** the table read attack taxes and "can't attack" reasons from card text and missed War Tax and emblems; Hero
  of Bladehold's two tokens asked "attack whom?" with no way to tell them apart; the debug tools had no real draw or mill.
- **What (a7d187a):** the `chooseAttackers` prompt carries each attacker's `costs` per defender (from
  `CombatUtil.getAttackCost`, with the source cards), `unavailable` (creatures that can't attack, with Forge's reason and
  source; an effect card is named after its source card) and `limits` (each AttackRestrict). `unavailable` and `limits`
  are always serialized so a client can tell an engine that sends them. The bridge falls back to text for an older engine.
- **What (efde6c7):** `chooseSingleEntityForEffect` over a mixed list sends Forge's question as the description and its
  Attacker as the one CARD target (Hero's tokens).
- **What (6c06a04):** `applyState` takes `draw` and `mill` ops, run after the other ops with triggers on
  (`Player.drawCards`; `GameAction.mill` with a Mill EmptySa and a CardZoneTable). A player out of the game or `n < 1`
  refuses the whole fix. **ba5ad41:** a mill's waiting zone-change triggers (Syr Konrad) now run.
- **Files:** `ManaBrewInteractiveSession`, `ManaBrewInteractiveController`; protocol `prompts/choose_attackers.rs`,
  `transport/mod.rs`, `agent_impl/combat.rs`, `emit_prompt_fixtures.rs`; tests `AttackDefenderChoiceTest`,
  `ApplyStateDrawMillTest` (7 checks; `millFiresGraveyardTriggers` was red before ba5ad41), `ApplyStateCreateCardTest` extended.
- **New shapes:** `AttackCostDto {defenderId, cost, sourceIds[], sourceNames[]}`; `AttackRefusalDto {cardId, defenderId?, reason,
  sourceId?, sourceName?}`; `AttackLimitDto {max, defenderId?, sourceId, sourceName}`; prompt fields `costs[]`, `unavailable[]`,
  `limits[]`; StateOp `Draw {player, n}`, `Mill {player, n}`.
- **Proof:** 22 of 22 gates and 10 of 10 harness classes at deploy. Live: one debug game owed; live check 1 of batch 1
  gave 17 pass, 3 fail (bridge side, fixed in `446b7e7`), 8 not reached (`tmp/live-checks/RESULTS-batch1.md`).
- **Known limits:** the controller's attack refusal loop (an `error` on a refused declaration) is not built; the bridge
  still names the limit itself. Harness AGENTS.md note added (883611b).
- **Rollback:** `walker` node with the earlier relay (`node tools/deploy.js --image exile` from `71f6557`, per the notes).
  The batch 1 commits were cherry-picked between `tts-engine` and `pc-on-batch1` (duplicate hashes such as `b4e0c44`,
  `f79c02f`, `d87446f` on branch `drawmill`).

### 2026-11-11 walker: debug planeswalkers keep their loyalty
- **Problem:** a debug scenario's planeswalker entered with 0 loyalty and died (live check 2026-11-11).
- **What:** `applyState createCard` moves a card from no zone, and `GameAction.changeZone` takes its dev-mode path, which
  skips the Moved replacements that add the ETB loyalty or defense counters. `createCard` now adds them itself for a
  planeswalker or battle sent to the battlefield, only when it has none.
- **Files:** `ManaBrewInteractiveSession` (createCard), test `ApplyStateCreateCardTest` (Jace Beleren 3 loyalty, Invasion of
  Zendikar 3 defense, Grizzly Bears nothing; the first two failed before).
- **Protocol:** none. **Proof:** whole harness suite passed on a clean `fd16e2f` tree plus this patch (`mtg-harness-test:bugs1111`).
- **Rollback:** `bugs1111`. (The source was committed to `mb-pc` later, in sync commit `f8068c5`. Image-to-commit mapping unconfirmed.)

### 2026-11-11 bugs1111: harmless AI and mayPlay from graveyard and exile
- **Problem:** the "harmless" bot (`ai_passive_lands`) still cast spells; Mayhem, Harmonize, Beam me up and plotted cards
  never got `mayPlay`, so the table's playable row skipped them.
- **What:** `PassiveLobbyPlayerAi` (new): a Forge AI seat whose main deck is all lands only plays lands (no spells, abilities,
  opening-hand cards, or attacks unless forced). `ManaBrewEngineAdapter.startGame` picks it by the deck's shape (no
  protocol field carries the deck name). `InteractiveSnapshotExtractor` checks the viewer's own graveyard and exile whole
  and marks Harmonize, Beam me up, Mayhem (discarded this turn) and plotted cards `mayPlay`.
- **Files:** `PassiveLobbyPlayerAi.java`, `ManaBrewEngineAdapter`, `InteractiveSnapshotExtractor`; tests `PassiveAiTest`
  (13 checks, 3 are preconditions that a plain AI casts, counters Serra Angel and starts with its Leyline),
  `MayPlayVisibilityTest` (+7). `forge.patch` unchanged.
- **Protocol:** none. Node only. Mindslaver was checked at the same time: routing confirmed live against a Forge AI
  (all 17 questions in the controlled turn reached the controller); no code change.
- **Known limits:** `ai_passive_lands` still casts a Counterspell a scenario puts in its hand (PLAN note, 2026-11-11).
- **Rollback:** `trek2`.

### 2026-11-10 trek2: four Star Trek script fixes
- **What:** Kirk, Commanding Officer (destroy costs {2} as well as the sacrifice), Dr. McCoy, Surly Surgeon (replacement
  active on the battlefield only), Cantankerous Captain (targets a creature you control), Starfleet Communicator (its
  AttachedBy count), copied from Card-Forge/forge `2549d11` over our `upcoming/` copies. Listed in `forge-trek-files.txt`.
- **Files:** `forge.patch` only (no Java, no protocol).
- **Proof:** `TrekCardsLoadCheck` TRK 311 of 311, TRC 337 of 337, PASS; harness-tests five classes pass. The image's `/build` differs
  from `:exile` only in those four scripts.
- **Rollback:** `trek2-prev` (`a8c9de3ee222`, = `reveal`).

### 2026-11-10 reveal: mayPlay only for cards the viewer can really play
- **Problem (scry glitch, 2026-11-08 20:23):** Forge lists cards a player may only look at among those playable from
  outside the hand, so Courser of Kruphix's revealed top card was marked playable for both seats; the table put one id in two
  playable rows and threw it across the board.
- **What:** `mayPlayOutsideHand` keeps a card when the viewer has a play permission or, in its own zones, the reasons
  Forge's filter gives besides a look. Another player's hand card is marked too when the viewer may cast from it (Sen Triplets).
- **Files:** `InteractiveSnapshotExtractor`; test `MayPlayVisibilityTest` (233 lines; unearth and foretold cases in `6186d11`).
- **Protocol:** none. Node only (the deploy kept relay `:exile`; no `mtg-relay:reveal`). The tag name "reveal" does not
  match the content shown by the commits; the notes also call it the "reveal fix" (unconfirmed which table-side reveal work shipped with it).
- **Rollback:** `trek` (`ef61822078a0`).

### 2026-11-09 trek: extra turns on rewind, Mindslaver routing
- **Problem:** a Time Walk cast after a restore point still took its turn after a rewind; a controlled player's (Mindslaver)
  questions went to the wrong seat; `extraTurnCount` counted only Forge's unbroken run.
- **What:** a restore point keeps `PhaseHandler.extraTurns` and each player's `isExtraTurn`, `extraTurnCount`,
  `extraTurnsPlayed` (`ExtraTurnState`, by reflection; both private fields are in `reflect-config.json`). Everything a
  point keeps beside the GameSnapshot is one `SavedState`. `PlayerDto.extraTurnCount` counts every extra turn queued.
  Prompts for a controlled player name the controlling seat; `controllingSeat` follows the chain of control, stops below a
  Forge AI and at a seat already visited.
- **Also in this image:** the free-play fix ops and `free_cards` mulligan answer (`20770d2`, already running since `fixhand`; committed 2026-11-09).
- **Files:** `ExtraTurnState.java` (new), `ManaBrewInteractiveSession`, `ManaBrewInteractiveController`,
  `InteractiveSnapshotExtractor`, `reflect-config.json`; tests `MindslaverControlTest`, `ExtraTurnRewindTest`;
  `engine/checks/ExtraTurnCountCheck.java`.
- **Proof:** mutation pass of 25 edits, 23 caught, 2 equivalent. `live_extra_turn_check` 10 of 10, `live_mindslaver_check` 16 of 16,
  `live_phasing_check` 29 of 29, `live_events_check` 51 of 51 (long timeout needed), `rules-check --game dungeon` 10 of 10.
- **Protocol:** none new (node only; relay `trek` `dbfe69213fff`).
- **Rollback:** `trek-prev` (`d2b8b59eda17`).

### 2026-11-07 trek (first build): Star Trek TRK and TRC
- **Problem:** the Star Trek sets (release 2026-11-13) were mostly unscripted (TRK 92 of 311, TRC 40 listed).
- **What:** option 1 of `docs/forge-update-2026-11.md`: copy card data and port only the needed Java from Card-Forge `6d4a175`.
  357 new card scripts (219 TRK, 138 TRC), 10 updated scripts, 8 token scripts, three edition files, 32 more creature
  types, one language key. Java ported: `Assimilate` effect and AI, `PEACE` counter, Scotty's `KeywordSource` and Beam me up
  `ValidSA`, `SharesCardTypes`, `YouFaceDilemmaThisTurn`, `YourExtraTurns`, TapPowerValue amounts, `Optional` EndCombatPhase.
  Not taken: the 1071-commit Forge merge (it would break the harness; FlatMC AI rework touches `ComputerUtilMana`).
- **Files:** `engine/forge.patch` (about 7954 lines added in `bfba2e0`), `engine/forge-trek-files.txt`, `engine/checks/TrekCardsLoadCheck.java`, `harness-tests.sh`.
- **Proof:** TRK 311 of 311 and TRC 337 of 337 cards loaded; `live_mindslaver_check` makes Borg Queen and Perfection Manifest
  by name and assimilates a Grizzly Bears.
- **Protocol:** none. **Live:** before 2026-11-09 (exact deploy date unconfirmed).

### 2026-11-07 early forage: optional exactly-N card choices
- **Problem:** an optional choice whose minimum is above 1 (forage, behold, discard N) was published as 0..max; one card
  reached `awaitCardsFromPublishedPrompt` and threw "selected card count out of range", which aborted the game.
- **What:** published as min..max with Cancel; Cancel or a wrong count on an optional choice is an empty answer (the cost is not
  paid), as Forge's own human controller does. Mandatory choices still refuse a wrong count.
- **Files:** `ManaBrewInteractiveSession`; test `OptionalCardChoiceTest` (258 lines).
- **Protocol:** none. `engine/manabrew.patch` was regenerated to match this image in `86d69c4` (2026-11-06 23:02).
- **Rollback:** (unconfirmed).

### 2026-11-06 night dungeon2: rewind and dungeons
- **Problem:** Forge's GameSnapshot copies neither `Card.currentRoom` nor `Player.completedDungeons`, nor `venturedThisTurn`,
  so a rewind left a dungeon in the wrong room and Keen-Eared Sentry's once-a-turn limit refused the next venture.
- **What:** each restore point (and each `applyState`) keeps and restores rooms, completed dungeons, and `venturedThisTurn`
  for every registered player. The earlier `dungeon` image carried the first two.
- **Files:** `ManaBrewInteractiveSession` (`ebed03e`, `29d4c5c`). **Protocol:** none. **Proof:** `rules-check --game dungeon` (10 of 10 at the later trek check).

### 2026-11-06 fixhand: free plays in the fix directive (protocol)
- **Problem:** the manual-fix tools could not make a free cast, land play or activation, and friendly mulligans were out.
- **What:** `StateOp` gains `freeCast {card, player}`, `freeLand {card, player}`, `freeActivate {card, player, ability?, abilityId?}`.
  The other ops run first, then each free play is checked and made; a play that cannot be made lands in `stateFix.dropped`
  instead of refusing the whole fix. A fix that played something yields priority to that player. `MulliganDecision` gains
  optional `free_cards`, passed to Forge through `takeMulliganFree`.
- **Files:** `HarnessPlayPlumbing`, `ManaBrewInteractiveController`, `ManaBrewInteractiveSession` (+231), `ManabrewProtocolAdapter`;
  protocol `game/mod.rs`, `prompts/mulligan.rs`, `transport/mod.rs`; manabot (`simple_ai.rs`, `choices.rs`).
- **Protocol:** both images (`deploy.js` retags the relay too since this release). Committed in `mb-pc` only on 2026-11-09 (`20770d2`).
- **Rollback:** `fixhand-prev` (node `a5533acce30c`, relay `da97369c8be0`). Live: Fix from hand checked on the real table (free Bolt, AI 40 to 37).

### 2026-11-05 cleave and altcost
- **altcost:** `playCardMode` sends a static alternative cost (`sa.isOptionalCostPaid(OptionalCost.AltCost)`) as
  `PlayCardMode_staticAlternative`. Before, Flare of Duplication's sacrifice way was sent as `normal`. Node only.
  Rollback `debug2` (`c54eae420b74`). Build log `tmp/build-altcost.log`.
- **cleave:** labels "Cast Dig Up (Cleave)" via NonBasicSpell + PrecostDesc, and Prototype ("Cast X (Prototype)"); Cleave and
  Prototype appear in the stack's `optionalCosts`. Node only. Deployed 2026-11-05 as `a5533acce30c`. Rollback `altcost`.
- **Source:** the first Manabrew commit `b7a42c8` (2026-11-05 11:26), which snapshots all harness work since fd16e2f.
  `beef091` (2026-11-05) brought `engine/manabrew.patch` up to date (EngineEventLog, move and cost causes, isTrigger,
  createCard, optional costs, static alternative cost) and fixed `make-patches.sh` to include new files.

### 2026-11-04 night debug2 (protocol): createCard
- **What:** `StateOp createCard {name, player, zone, tapped}`: a card by name, or a token script when no card has that name;
  battlefield cards are not summoning sick. Used by `mtg debug <scenario>`.
- **Protocol:** both images: node `debug2` `c54eae420b74`, relay `debug` `da97369c8be0`. Rollback `debug-prev`
  (node `2fd9095ae6c8` = `trig`, relay `4654279a025f`).
- **Proof:** debug2 run on the real table: Bolt cast and bug e reproduced. Note: a stale background build tagged the same name
  once; a new tag per build is the rule.

### 2026-11-04 optcost and trig
- **trig:** stack items carry `isTrigger` (`StackObjectDto.is_trigger`, optional); a cloned card's `printedName` is its own name.
  Node only. Build log `tmp/build-trig.log`. **optcost** (`00d61a16cc50`): optional costs on the stack (detail unconfirmed; log `tmp/build-optcost.log`).

### 2026-11-03 costs and cause (event feed, part 3)
- **cause (`e9760ef3ec03`):** `EngineEventDto` gains optional `cause` (a replacement's EFFECT_REPLACED text, or the resolving
  ability's ApiType), `causeName`, `causeCardId`, and `how: "mill"` from `Card.wasMilled`. Proof: `live_events_check` 41 checks (old image fails 9).
- **costs (`a8f8030f17d6`):** cost causes (`Cost:Cycling`, `Cost:Delve`, `Cost:Escape`, `Cost:Sacrifice`... from `game.costPaymentStack`),
  `how` foretell/plot/suspend from the card's flags, a foretold card's entry unnamed (first build leaked its name), draws settled at every move.
  Proof: 51 of 51 three times (first build 48 of 51); phasing/rewind check 23 of 23.
- Node only; the old relay passes the optional fields through (proved live).

### 2026-11-02 events, events2, table; 2026-11-01 phase, race-fix
- **events (`8e7f0717e2fa`):** `GameViewDto.events`, Forge's zone changes from `EngineEventLog` (the subscriber must be listed in
  `native/extra-config/reflect-config.json` or it hears nothing). Proof: `live_events_check` 31 of 31 twice.
  **events2 (`a64692989fe2`):** per-card `wasDestroyed`, owner from the card, each event `id: "event-<seq>"` so the relay's
  delta keys them (mean delta 869 bytes). Node only, rollback `events`.
- **table (`0523af3103a1`):** phased cards sent with `phasedOut`, forced rewind (a further `restoreVote` accept once nobody is
  awaited), `gameLock`. Proof: `live-check.sh table` 23 of 23. Rollback `table-prev` (`55db8188ff14`).
- **race-fix (`c8790f298f75`, 2026-11-01 late):** `ManaBrewInteractiveSession.gameLock` held by the game thread except around the poll in
  `takeAction`, taken by `getSnapshotJson`. Before: 6 of 35 same-instant votes hit the race (3 fatal); after: 0 in 52 rewinds.
- **phase (`55db8188ff14`, 2026-11-01):** `getLegalAttackers()`'s defender listed first in `validTargetIds` (so "All attack" works under Kardur);
  `Checkpoint.phasedOut` puts phasing back on rewind. Proof: 19 of 20 runs passed 8 of 8 (the old build fails both checks).
- **friendly (2026-10-31, rolled back 2026-11-01):** `MulliganDecision.free_cards` first built then; taken out at the user's request
  ("it was working before"). The build is tagged `:friendly`; the whole thing is in `tmp/backup/update-2026-10-31/`. It came back as part of `fixhand`.

### 2026-10-31 and earlier (reconstructed from notes; no commits exist for these)
- **2026-10-31 pt:** `CardDto.printedPower` and `printedToughness` (the table badge compares against them). Node only. Rollback `pt-prev`.
- **2026-10-30 rel:** engine rebuilt from a clean upstream clone plus `engine/*.patch` (image `9b2708d7c2ca`). First commit of the
  outer repo `93e46d6`. Forge rules code: `TriggerHandler.removeWaitingTapsForMana`, used when undoing a mana tap also undoes what it triggered.
  Forge card scripts: 29 scripts that remembered cards and never cleared them (audit in `docs/reviews/forge-remembered-audit.md`; the
  Animist's Awakening one found 2026-10-29).
- **2026-10-29 npe / animist:** `ActionSpace.getStackTargetCandidates` skips a stack candidate whose target check throws (Spider-Sense
  NullPointerException in `SpellAbility.isValid` aborted the game; node `8b8d6ff33d14`, rollback `npe-prev`); playability after `mtg mana 99`
  offers every spell; Animist's Awakening cleanup (`63789b68057e`, rollback `animist-prev`). Order of the two builds unconfirmed.
- **2026-10-27 text:** `CardDto` gains `currentText` (Forge's `Card.getAbilityText()`, only when text-changing effects applied), `printedName`
  (renamed by text effect) and `encodedOn` (cipher). Both images, rollback `text-prev`.
- **2026-10-26 mana:** `StateOp mana { player, mana: "W W U C" }` (Forge persistent mana: kept through steps, emptied at cleanup). Both images, rollback `mana-prev`.
- **2026-10-25 evening seat:** `StartGame.seat_order` (the relay reorders `player_order` and decks only when it is a permutation); AutoPay ranks
  self-sacrificing sources (Treasure) last. Both images; rollback `seat-prev` (relay), `rewind-prev` (node).
- **2026-10-25 filter and rewind:** filter-land playability (`ActionSpace` `canPayWithManaCostSources`); rewind zone-order fix (`Checkpoint.zoneOrder`).
  Node only; rollbacks `filter-prev`, `fd-prev`, `cc2-prev`.
- **2026-10-23 evening cost Cancel:** `ChooseCardsInput.cancellable` plus Cancel; cost-payment frames; the cast's mana abilities undone on Cancel
  (not a full GameSnapshot restore, which ends combat and keeps frozen triggers). Both images; rollbacks `sac`, `prev` (node), `prev` (relay).
- **2026-10-23 first own images:** `mtg-relay:exile` and `mtg-forge-node:exile` from Manabrew `fd16e2f`: `CardDto` exile fields
  (`exiledWith`, `returnsWhenHostLeaves`, `isForetold`, `mayPlay` from Forge's `getExiledWith`, `getUntilLeavesBattlefield`,
  `getCardsActivatableInExternalZones`), the `applyState` directive and `stateFix` result. The stock relay drops the new directive
  as "rejected unauthorized game envelope", which is why both images are ours. Proof: `rules-check --game exile` and `--game fix`.

## 5. Things the sources did not settle

- Exact build and deploy dates of `reveal`, the first `trek` (`d2b8b59eda17`), `forage` rollback, and every October image except as stated.
- Which relay each node tag shipped with in the October entries beyond the ids quoted in the notes.
- The content of `optcost`, and the relationship between `animist`, `npe` and `rel` ids.
- Whether `mtg-relay:walker` (`671e6315789a`) was ever deployed.
- Image-to-commit mapping for `bugs1111`, `walker` (the commits arrived in `mb-pc` in sync commit `f8068c5` on 2026-11-11 22:59).

## 6. How to add an entry

Log every engine change here the same day it is built.

1. Add a row at the top of the table in section 3 (date, tag with node/relay ids from `docker images`, one-line change, protocol: both or node only,
   source commits in `tmp/mb-pc` and the outer repo, deploy date and main commit, rollback tag).
2. Add a section at the top of section 4: the table-side problem, what changed, files touched, new DTO fields or directives with their shape, tests and
   counts, known limits, rollback.
3. Remove the branch from section 2 when its work is built.
4. Commit in `tmp/mb-pc` (no Java comments, never push), regenerate `engine/manabrew.patch` with `engine/make-patches.sh`, rebuild both images when the
   protocol changed, and keep a rollback tag before `deploy.js --image <tag>`.
