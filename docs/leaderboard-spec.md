# Leaderboard spec (draft, nothing built yet)

Status: spec for the owner's review. Decisions below come from the owner's answers on 2026-12-30; items under
"Still open" need an answer before building.

## What it is

The host PC's bridge logs every finished game and keeps win/loss records per player, by **Steam ID** (the name shown
is the player's Steam name at the time, kept only as a label). Records are shown on leaderboards, sorted into
categories. The host can merge another host's log in, both ways, for the same group of players.

## Decisions (owner, 2026-12-30)

1. **Ranking is a plain win/loss record**: games, wins, losses, draws, win %. No rating number.
2. **A game's bracket is the highest bracket among the readied decks at the table** (the host PC's own bracket for
   each deck, from the readied deck). A game with no known bracket appears in the 1v1 / free-for-all category only (no
   deck-site fallback was built).
3. **What counts:**
   - Human players only: a game with any AI seat is **not logged**.
   - A player who concedes **takes the loss** (`how:"concede"`). A disconnect is **not detected**: the bridge never hears
     of a player leaving the TTS seat, so `how:"left"` is allowed in a file but nothing produces it (open item).
   - A forced tie (the existing tie offer) is logged as a **draw** for everyone.
4. **Pods.** A *pod* is the exact set of Steam IDs that played. If even one player differs, it is a **different
   pod with its own leaderboard**. Plus one **universal leaderboard** across all pods, kept separate from the pod
   boards. (Both are built from the same game log.)
5. **Categories** on every board (pod and universal): **1v1**, **free for all**, and **bracket 1, 2, 3, 4, 5**.
   A game counts in its player-count category and in its bracket category (so it appears on two lists).
6. **Stored on the host PC**, each game with its date and time (UTC, ISO), in
   `%APPDATA%\MTG-TTS\leaderboard\` (never in the repo). Host only: only the host PC's bridge writes it.
7. **Merging from another host, both ways**, for the same pod only (below). Controlled from the **companion app**,
   host side only; a guest never sees or edits the log.

## Data

One append-only file of games, `games.jsonl` (one JSON line per game), so a crash never damages old lines:

    { "v":1, "id":"<game id>", "at":"2026-12-30T18:42:10Z", "mode":"ffa"|"1v1", "format":"Commander",
      "bracket":3|null, "players":[{"steam":"7656...","name":"label","deckBracket":3,"result":"win"|"loss"|"draw",
      "how":"normal"|"concede"|"left"}] }

- `id` is this host's random id with the engine's game id (`<hostId>:<engine game id>`), so the same game on two hosts has the same id after a merge and
  is **never counted twice**. (Where the id travels to the guests' host copy is the open item on merging.)
- `pod` is not stored: it is computed as the sorted list of Steam IDs.
- No index file: the log is read once when the bridge starts and the boards are worked out in memory.
- File is read-only to everything but the leaderboard module; a damaged line is skipped and counted, never fatal
  (same rule as `token-art.json` and `accomplishments.json`). A bad file is never overwritten.

## Where it hooks in

- Start: `game.steam` already holds each seat's Steam ID (accomplishments use it). If **any seat lacks a Steam ID**,
  the game is not logged and the table is told once in chat why. An AI seat, a team game and Archenemy are not logged and
  only the bridge's log says why.
- End: the end-of-game handling already knows the winner and tie (`matchGameOver`, the tie offer). Log one line
  there; a conceded seat is marked `how`. The engine id, Steam IDs, names and brackets are kept in the resume file, so a
  game that goes through a bridge restart is still logged. The Steam IDs are those at the start (a later message from a
  seat never changes them).
- A multi-game match (Bo3) logs **each game**.
- Viewing: chat command `mtg board` (the pod's board, categories by name: `mtg board ffa`, `mtg board 1v1`,
  `mtg board b3`, `mtg board all` for the universal one). The same lists in the companion app for the host.

## Merging two hosts (both ways)

"Joining each other's tables" does not give the two bridges a link, so the first version needs none:

1. Host A, in the companion app, presses **Export for pod** and names the pod (picks the four players). It writes a
   file holding only the games whose pod matches exactly.
2. Host B presses **Import**, picks the file. Only games with the same pod and an id B doesn't have are added. B's
   own games for that pod are exported the same way and imported by A. Done both directions, both hosts end with
   the same pod board.
3. The file carries only game lines (above), signed with a checksum so a half-copied file is refused.
4. Nothing from the other host's other pods is imported, and **nothing is imported into the universal board unless
   the game is in a pod the importing host plays in**, so a stranger's file cannot fill your universal board. (Open
   question 3.)

A later version can make step 1-2 live (the two companions talk through the relay when both hosts are in each
other's rooms). That needs a new channel, so it is a separate piece of work.

## Privacy (the repo is public)

- Steam IDs and names exist only in the host PC's files and in what the host chooses to export. Never in the repo,
  tests, goldens or release notes; tests use fake IDs (`7656119000000000N`).
- The export file is made only when the host presses the button, and only for the chosen pod.
- No data leaves the PC otherwise. DeckCheck data is not stored (its terms): the leaderboard stores only the
  bracket number from the host PC's own computation, never a DeckCheck response.

## Build plan (small pieces, each tested, each deployable)

1. `bridge/leaderboard.js`: the log, totals, pod and category rules, merge by id. Pure functions + file store.
   Tests: category sorting, pod separation (one player different = other board), draw/concede/AI rules, double
   import never double counts, damaged line skipped. Each check seen failing once.
2. Hook start/end into the bridge; `mtg board` chat command. Bridge golden re-recorded only if lines change.
3. Companion app host page: view boards, Export / Import.
4. Release notes in plain English.

## Answers to the open questions (owner, 2026-12-30)

1. A different player = a different pod and its own board. Yes.
2. Pods of different sizes with the same people are different pods. Yes.
3. Universal board on import: only games from pods the importing host plays in ("your own pods").
4. A changed Steam name: the board shows the latest name seen for that Steam ID.
5. Count from now: no old games are rebuilt.

## As built

- `bridge/leaderboard.js`: the log, pods, boards, export, inspect, import, undo. `tests/test_leaderboard.js`.
- Bridge hooks (`recordGameResult`, `onBoardCmd`, `onBoardHttp`): `tests/test_bridge_leaderboard.js`. The table sends the
  Steam names with the start (`start.steamNames`) for the labels.
- **Companion app is the default way** (the page's *Leaderboard* section: the boards, Export this pod, choose a file to
  import and tick the pods, Undo last import), in the Windows app (`WebUi.cs`) and the Linux/Mac one (`web.js`), both
  passing `/api/board` through to the bridge's `/board`. A file goes up in pieces of 4000 ASCII characters (anything else is sent as a \\u escape) because the
  companion's request limit is 16 KB (kept as it was).
- **The table too:** `mtg board [1v1|ffa|b1..b5] [all]`, `mtg board pods`, and for the host `mtg board export` (writes
  `exports/` in the leaderboard folder) and `mtg board import <name>.json` (reads `inbox/`, a plain file name only).
- "Import for the same players": the page lists the pods in a file; nothing is ticked: the host chooses every pod
  (a pod this host already has is marked as such). The table's import takes only pods
  the host already has or this table's own pod.
- Friends running only the Windows app can leave the leaderboard alone: nothing changes for them.

## Safety (the repo is public: assume strangers use it)

An import file is **data, never code**, and comes from outside, so it is checked as hostile:

- Read only as JSON; every game is rebuilt field by field from known fields (no spreading, no keys copied through, so
  `__proto__` and extra keys are dropped); nothing in a file is ever run, evaluated, written as a path or put in a command.
- An id is `[A-Za-z0-9:_-]` 3-80 characters; a date a strict UTC ISO time; a Steam ID 5-20 digits; a result win, loss or
  draw with exactly one winner or all draws; a bracket 1-5 or none; 2-8 players; names cut to 40 characters with markup,
  quotes, backslashes, braces and colour codes taken out (a name reaches chat, the table and the companion page, which
  uses text only, never HTML).
- A check value (SHA-256 of the games) refuses a half-copied or edited file. It is not a signature: anyone can make a
  consistent file. So **nothing is added without the host choosing**: the page shows the pods and counts first, pods the
  nothing is pre-ticked, a game already held is never counted twice, and **Undo last import** takes a whole
  import back (the log is kept as `games.jsonl.<import>.bak`; damaged lines are carried over). The table's import takes only pods the host already has or the
  table's own, and names must be a plain file name in `inbox/` (no folders).
- Limits: 2 MB and 5,000 games per file (a pod of more games is not exported); 2 uploads at a time that expire in 5 minutes; 200,000 games in the log.
- Where it listens: the bridge's `/board` is on the PC's own loopback only (the debug server refuses other hosts and any
  browser origin); the companion page refuses other sites, needs its per-run token, and in observe mode refuses every change.
- An unreadable log is never written over; a damaged line is skipped and counted.
- Nothing is sent anywhere by this feature: a file moves only when the host presses Export and gives it to someone.
- Steam IDs exist only in files on the host PC and in an export the host makes; never in the repo, tests or goldens.
