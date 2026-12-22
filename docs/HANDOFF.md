# Handoff: where the work stands (2026-12-22)

For a new maintainer or a fresh Claude Code session. Rules and commands are in `../CLAUDE.md`.

## Live now
- Deployed and released as companion app **v2026.12.19-2013** (main at 86623c8, pushed). Engine image
  `mtg-forge-node:exile`, built from the source tree `tmp/eb-replay-suite` (exact-replay saves).
- In that release:
  - The December 2026 Commander bracket rules, Part 1 (`docs/bracket-update-2026-12-spec.md`).
  - Life totals drawn in full white for every player.
  - Tabletop Simulator 2.0 fixes: TTS's End Turn button switched off (`Turns.pass_turns = false`) and the
    "Screen bar keys" sign deleted.

## Check first
1. **The End Turn button** (top centre, under the turn bar) should be gone in a game. If it isn't, the fallback is to
   stop using TTS's turn system entirely: drop `Turns.enable`/`turn_color` in `updateTrackers` (`engine-renderer.lua`).
   Our own turn bar already shows whose turn it is.
2. **Every life number is bright white**, AI seats included. The first fix failed in live TTS, though it passed the
   simulator: reading a colour table back with `getVar` behaves differently there. The current fix
   (`engineLifeBright` + the life counter's onload patch in `tools/make-engine-copy.js`) is unconfirmed live.

## In progress: bracket update Part 2 (in-game enforcement)
- **Branch:** `bracket-part2` (worktree `.claude/worktrees/agent-abb678f5a0264fcc0`), commits 0ec1c11 and 1f519e3.
  The bridge/table side is done and tested.
- **Table bracket setting:**
  - Choices: auto (default: the lowest READY deck's bracket), 1–5 or off.
  - Set by the Table bracket button and by `mtg bracket table <auto|1-5|off>`.
  - At 1–3: one extra turn of their own per player per game, the "time" vote refused, warnings at READY, and a
    notice when a player's own two cards complete a combo.
- **The owner's four decisions (2026-12-16):**
  - A mid-game change applies from the next game.
  - Built-in AI decks aren't counted by auto.
  - With no bracket data, one start line says auto is off.
  - A deck above the table's number is warned once per deck.
- **Not done:** the engine's Java and Rust changes have never been compiled or run. Engine trees:
  `tmp/eb-bracket` (with clean clones in `tmp/eb-bracket-clean`).
  - Build: `ENGINE_BUILD_DIR=<empty dir> bash engine/build-images.sh <tag>`.
  - Then the harness tests (`engine/checks/harness-tests.sh`, starting with `BracketExtraTurnCapTest`).
  - `cargo test -p self-hosted-node a_game_config_extra_turn_cap_reaches_java`.
  - Live string checks: the skip line, the refused vote as chooseFromSelection "Expropriate", ownExtraTurns in
    /state, and Plea for Power's option order.
  - Then the Java review, and a hand-played Expropriate game.
  - Then merge into main, rerun `test_bridge_claims`/`test_bridge_golden` there, and deploy with `--image <tag>`.
  - About 3–4 hours with TTS closed.
- **Spec gaps G1–G3:** all approved (§4b of the spec).

## Other open items
- About 1% of combos get a different bracket letter than Commander Spellbook gives, because Spellbook's stored
  results still use the old Game Changer list. Re-check after Spellbook recalculates.
- **The "big 0" counter glitch:** came back twice. A counter-watch check logs to `tmp/table-log.log`
  ("counter watch"). No cause has been found in our code.
- `PLAN.md` and `docs/problem-log.md` hold the longer backlog. `docs/handoff/` holds older per-task reports.

## Not in git (copy these with the folder)
- `manabrew/`: the engine fork.
- `tmp/eb-*`: engine source trees; `tmp/eb-replay-suite` is the live one and `tmp/eb-bracket` is Part 2.
- `dist/`: built releases. The next release's `--previous` needs `dist/release-v2026.12.19-2013/`.
- `table-scripts/`, `assets/`, `saves/`.
- `stack/deployed.json`.
- The secrets in `~/.mtg-release/`; see `../CLAUDE.md`.
