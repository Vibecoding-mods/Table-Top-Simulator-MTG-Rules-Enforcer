# Turn timer spec: two minutes a turn, and a vote for one more minute

Status: decided 2026-12-06 (the owner answered the five questions in section 7); built 2026-12-06 on branch turn-timer, section 8 lists what differs.

## 1. What the owner asked for (2026-12-05)

- A **universal turn timer** of **2 minutes**, the same for every player.
- A **vote to add another minute** when a player runs out.

## 2. How it plays

1. **Every turn has a 2:00 clock.** It starts when the turn's player first gets a question in that turn (their
   upkeep or main phase priority). Their untap step doesn't count.
2. **The clock runs only while the turn's player has to answer.** It stops while an opponent is answering something
   during that turn: a response, blockers, a "pay or not", a vote. It also stops while the engine is working (a long
   loop, a big board update). Nobody burns someone else's time by thinking.
3. **Everyone sees it.** The turn banner shows the time left beside the player's name: "RED'S TURN 1:42".
   It turns yellow at 0:30 and red at 0:10. A short tick sound plays at 0:10 for the timed player only.
4. **At 0:00, the others vote** on whether to give one more minute. A pop-up asks every other seated human player:
   "Give RED one more minute? Yes / No". It works the same way as the manual fix vote, and `mtg vote yes` /
   `mtg vote no` in chat count too.
   - **Everyone votes yes (unanimous):** +1:00. The clock goes on from 1:00, and the banner says "+1 min (vote 3-0)".
   - **Any no, or 15 s without every answer:** the turn ends (section 3).
   - A player can be given more minutes as often as the table votes yes. Each vote adds exactly 1:00.
   - With no other human at the table (playing only against AI), there's no vote: the extra minute is given once
     automatically, then the turn ends.
5. **While the vote is open,** the clock is stopped and the timed player can't act. That stops someone finishing
   their turn while the others are still voting.
6. **A fresh turn means a fresh 2:00.** Unused time doesn't carry over. An extra turn is a new turn with its own clock.

## 3. When time runs out

The bridge plays out the rest of the turn for that player, giving the passive answer to every question:

| Question | Answer the bridge gives |
|---|---|
| Priority | **End turn** (the engine's own option: passes until the turn is over; opponents can still respond) |
| Declare attackers | **No attacks** |
| An order (triggers, scry, library) | **Keep this order** |
| A "may" (yes / no) | **No** |
| Paying a cost the player started | **Cancel** (the spell or ability goes back, as Cancel does now) |
| A choice the rules force (a target for a trigger, a card to discard, sacrifice) | The engine's first legal choice |

The table says so in chat: "[MTG] RED's time ran out: the turn ends." The other players' own questions
during that ending (responses, blocks) keep their own 10 s response clock (7.5).

## 4. Settings (host only, setup tile)

- **Turn timer: Off / 2 min / custom.** It's a switch on the setup tile like the other format switches, and it's
  saved with the table's rules. The default is **2 min** ("universal") (7.1).
- **Extra minute: vote / never / automatic.** The default is **vote**.
- **Chat commands:**
  - `mtg timer pause` / `mtg timer resume` (host, for a break). The banner shows "paused".
  - `mtg timer` shows the settings and the time left.
- The timer is on in every game, AI-only games too, unless the host turns it off.

## 5. Where it lives (technical)

- **The bridge keeps the clock.** It knows when a question goes to the turn's player and when it's answered. It keeps
  the time left per turn, so the clock survives a table reload or a TTS crash. It sends `timer {color, left, running,
  vote}` with each board, and a 1 s tick only while running. The table draws it on the turn banner and never counts
  time itself, so every player's screen agrees.
- **The vote:** the bridge's own vote, like the manual fix vote (`fixVoters`: the seated players still playing, minus
  the timed player).
- **When time runs out:** the bridge answers each of that player's prompts with the section 3 answer as it arrives,
  until the turn changes. It reuses the answer paths Auto-resolve and the AI tools already use.
- **Rewind:** a rewind to an earlier turn gives that turn a fresh 2:00. A rewind vote stops the clock while it's open.
- **Game over, concede, scoop:** the clock stops.
- **Lua:** no new main-chunk locals; the banner text is redrawn only when the shown seconds change.

## 6. Tests

- **Bridge:**
  - the clock runs only on the turn player's questions;
  - it stops on an opponent's question and on a vote;
  - warnings at 0:30 and 0:10;
  - the vote at 0:00, with yes, no, tie and timeout;
  - +1:00 more than once;
  - play-out answers for each question kind;
  - AI-only games;
  - a reload keeps the time left;
  - a rewind resets the clock;
  - pause and resume.
- **Table:** the banner shows m:ss and its colours, the vote pop-up and chat votes, the setup switch, and the clock
  stopping at game over.
- **Live:** one real game with the timer on, and one turn left to run out on purpose.

## 7. Owner decisions (answered 2026-12-06)

1. **On by default.** Every game starts with the 2:00 timer. The host can still switch it off on the setup tile.
2. **Responses stop the turn clock, for up to 10 seconds.** When an opponent has to answer during the turn (a
   response, blockers, a "pay or not"), the turn player's clock stops and the opponent gets a 10 s response clock,
   shown on the banner beside their name.
3. **Everyone else votes, and it must be unanimous.** One no, or one missing answer after 15 s, ends the turn.
4. **Running out ends the turn** (the section 3 play-out).
5. **Responses have a clock: 10 s** (the same 10 s as point 2). When it runs out, the bridge gives that player the
   passive answer: pass priority, no blockers, decline to pay, "no" to a may. Nobody's turn clock changes. Each new
   question gets a fresh 10 s, and there's no vote for it.

## 8. What was built (2026-12-06, branch turn-timer)

Built as sections 2, 3 and 7 say, with these differences:

- **Where it shows:** on the phase bar at the top ("RED'S TURN 1:42 ..."), not on the turn banner, which only flashes for
  1.6 s when a turn starts. Grey while stopped, white while running, yellow from 0:30, red from 0:10; PAUSED, TIME UP and
  "+1 MIN?" while the others vote. A responder's 10 s show after it ("BLUE 0:07"). There's no tick sound and no
  "+1 min (vote 2-1)" on the banner; the vote's result is said in chat.
- **The vote pop-up** is the rewind vote's pop-up with its buttons relabelled "One more minute" / "No". Its buttons and
  `mtg vote yes/no` reach the bridge as a rewind vote, and an open timer vote takes them first. A rewind vote already
  open keeps the pop-up.
- **Settings:** chat only. `mtg timer` shows them (anyone); the host has `mtg timer [seconds|off|pause|resume]`
  (10 to 600 seconds). The bridge keeps the setting across games until it restarts, which turns it back on at 2:00.
  **Not built:** the setup-tile switch and the "Extra minute: vote / never / automatic" setting.
- **No clock before turn 1 or on a mulligan:** a mulligan isn't anybody's turn, and a 10 s response clock would have
  kept hands for people.
- **The clock message:** `clock {turn: {color, left, running, out?, extras?}, resp: [{color, left}], vote:
  {color, waiting, yes}, paused?}` or `{none}`, sent when what it shows changes; the bridge looks 4 times a second while
  a clock runs.
- **Replaced:** the old opt-in timer (seconds per decision plus a 120 s time bank).
- **Holds:** a manual fix or a rewind vote stops every clock as soon as the table's board shows it (`noteClockBoard`):
  the turn player keeps the time left at that moment, a responder gets a fresh 10 s afterwards, and a question asked
  during the hold gets no clock until it ends. A timer running out in the moment before the board shows the hold gives
  its run back (as before), and so does any game with no table.
- **While the vote is open** the player who ran out can't answer, drag a card to play, use `mtg skip` or `mtg repeat`, or
  have the Taxes button answer for them; and nobody can ask for a rewind (it would share the pop-up and `mtg vote`).
  `mtg timer pause` holds the vote too, and resuming gives it the whole 15 s again. A rewind, a new `mtg timer` setting
  or the game ending takes an open vote away, unsaid.
- **`mtg timer`** says the turn player's time left after the settings ("Blue: 1:40 left.").
- **Each timer belongs to its clock run:** a timer of a run since stopped or replaced, of a seat no longer in the game, or
  a vote window since replaced does nothing, so a missed clearTimeout can't end someone's turn early.
- **Tests:** tests/golden/bridge-cases.js "turn timer: ..." (14 cases, the rewind reset among them; 29 of 30 mutations of
  the jr-programmer-suite pass caught, the one left equivalent: a response run's key is null and never matches a turn
  clock's) and tests/test_table_turn_timer.js (24 checks; 15 of 17 mutations caught, the two left equivalent: a `none` message
  draws nothing either way, and TIME UP with an open vote is never sent, the vote ends before a turn plays out). Not
  covered: a real game.
