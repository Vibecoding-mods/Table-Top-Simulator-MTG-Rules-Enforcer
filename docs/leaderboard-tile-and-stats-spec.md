# Leaderboard tile and player stat tracker: spec (decisions made)

Builds on docs/leaderboard-spec.md (pods, boards, export/import, host PC storage, safety). Nothing here is built.

## Part A: the leaderboard tile on the table

- A big flat tile floating behind the Blue and Yellow seats, in the same style and at the same height as the
  "Table Instructions" tile (its place is read from the table save, read-only; the Workshop save is never edited).
- It shows the board for this table's pod: the 1v1 and free-for-all boards, then brackets 1-5 (empty ones hidden), top 5
  rows each, plus the stat card of Part B when asked for.
- Two views, a host chat toggle: `mtg board pod` (this table, default) and `mtg board all` (everyone). Each
  player can also click the tile to flip between boards and stats (a button row on it).
- How it is drawn: the bridge draws the board as a picture (the way the GIF frames reach the table) and the table puts
  it on the tile. It redraws when a game is logged, when the table starts, and when the view is switched. No picture
  is made for a table that has no logged games (the tile says "No games yet. Finish a game to start the board.").
- Added when the table is built (make-engine-copy.js), never by hand-editing the Workshop save. Only on tables started
  from the companion app. A table without the bridge shows nothing.
- Needs: a table deploy (TTS closed), the table golden re-recorded, a look in TTS for position, size and text size.

## Part B: the stat tracker

### What is tracked, per player (by Steam ID), per logged game
Only games the leaderboard logs (people only, no AI seat, no team or Archenemy game). Stats are summed over a player's
logged games. The boards use the same pod rules: a pod's stats, or everyone's.

| Stat | Where it comes from | How exact |
|---|---|---|
| Wins, losses, draws, total games | the leaderboard | exact |
| Creatures cast, instants cast, sorceries cast, enchantments cast (also artifacts, planeswalkers) | the cast record / stack item and the card's types | exact |
| Creatures created (tokens) | tokens arriving on the battlefield under the player's control that no cast produced | exact for tokens; copies count once |
| Fog effects | a spell or ability whose text prevents all combat damage (text match), counted when cast | exact for the text match; a fog the text match misses isn't counted |
| Interaction: destroy / exile effects used | a spell or ability the player controlled left the stack and its target went to the graveyard or exile in that step, with nothing else explaining it | approximate: counted only when certain (one item, one target); doubtful ones not counted |
| Total damage dealt | combat damage and the damage lines the bridge already works out for the table's log and bolts | approximate: damage nothing explains is counted as "unattributed", never given to anyone |
| Damage by source type: creature, planeswalker, instant/sorcery, enchantment | the same damage, by the type of the source card | approximate, same rule |
| Most played colours | colours of the spells the player cast | exact |
| Most played creature type | creature types of the creatures cast (a changeling counts for each type once) | exact |
| Most played spell type | the type with most casts | exact |
| Most played commander | the commanders at game start | exact |
| Players killed, deaths | a player the engine says is out: death is exact; a kill is credited to the player whose damage or effect took the last life, only when certain, else "nobody credited" | deaths exact, kills approximate |

Honest limit: the bridge learns what happened by comparing one board with the next, not from a list of events from
the engine. Casts, types, colours, commanders, tokens, deaths and results are solid. Damage and kill/interaction
credit are best effort. Every approximate stat is shown with a "~" and the page says how many events were left
unattributed. Phase 2 (below) makes them exact.

### Where it is stored
- Each logged game line in games.jsonl gets an optional `stats` per player (small numbers and short lists), so stats
  travel with the games: export, import, undo and the same-pod merge rules all work unchanged, and a game is never
  counted twice. Old lines without stats still count for wins and losses.
- A player's profile is worked out from the log when needed (in memory), never a second file that can disagree.
- Safety stays as in the leaderboard spec: an imported file's stats are re-checked field by field (known fields,
  whole numbers 0 to 10,000 per game, short lists of names cut to 40 characters with markup stripped, at most 30
  entries per list). Stats from a file are shown with the games they came in with, and Undo removes them with the games.

### Where it shows
- Companion app: a "Player stats" part of the Leaderboard section: pick a player (from this pod or everyone) and see their
  card: record, casts by type, damage by source type, interaction, fogs, kills/deaths, most played colour / creature type /
  spell type / commander. A "~" marks approximate figures.
- Table chat: `mtg stats` (your own card in a few lines), `mtg stats <colour>` for a seated player, `mtg stats all`
  for yours across every pod (host-only for other people's).
- The tile (Part A): the pod's top rows by wins, and one stat card (the winner of the last game by default, or the
  clicked player).

### Rules for what counts
- Same as the leaderboard: people only, no AI seat, no team or Archenemy game, a game logged once.
- A concede keeps the stats earned until then.
- Stats are by Steam ID, the name shown is the latest seen, host's own games preferred (as the boards).

## Phase 2 (not part of this build): exact damage and kills
The Forge engine knows who dealt every point of damage, by which card, and what destroyed or exiled what. A small engine
change would send those as structured events (damage with source card id and type, destroy / exile with the source), so
damage by source type, interaction and kill credit become exact and the "~" goes away. This is an engine change in the
Manabrew fork (Java, a deploy with the engine image) and is separate from this build.

## Build order
1. Stats collection in the bridge (casts, types, colours, commanders, tokens, fogs, results, deaths) with the
   exact stats first; tests, including a break-it pass, and the jr-programmer-suite review.
2. The approximate stats (damage, interaction, kills) with their "unattributed" counts.
3. Companion app part and `mtg stats`.
4. The tile (table build, picture, redraw, toggle), table golden re-recorded, a live look in TTS.
5. Release.

## Decisions (the owner, 2026-12-30)
1. Approximate damage, interaction and kill figures are fine now, marked "~"; the exact engine version is phase 2, later.
2. The tile is a clickable card: it flips between the board and a stat card.
3. Stats are kept per pod and as one lifetime profile per player across every pod, like the boards.
