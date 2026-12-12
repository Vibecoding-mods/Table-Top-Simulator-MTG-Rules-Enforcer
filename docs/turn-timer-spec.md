# Turn timer spec: two minutes a turn, and a vote for one more minute

Status: decided 2026-12-06 (the owner answered the five questions in section 7); built 2026-12-06 on branch turn-timer, section 8 lists what differs. Later the same day the owner made the turn 3:30 and added the More time button (section 8, "More time"). On 2026-12-08 the owner changed the clocks after Arena's timer (section 9).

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
  1.6 s when a turn starts. Grey while stopped, white while running, red and white swapping each second in the last minute (red while it waits); PAUSED, TIME UP and
  "+1 MIN?" while the others vote. A responder's 10 s show after it ("BLUE 0:07"). There's no tick sound and no
  "+1 min (vote 2-1)" on the banner; the vote's result is said in chat.
- **The vote pop-up** is the rewind vote's pop-up with its buttons relabelled "One more minute" / "No". Its buttons and
  `mtg vote yes/no` reach the bridge as a rewind vote, and an open timer vote takes them first. A rewind vote already
  open keeps the pop-up.
- **Settings:** chat only. `mtg timer` shows them (anyone); the host has `mtg timer [seconds|off|pause|resume]`
  (10 to 600 seconds). The bridge keeps the setting across games until it restarts, which turns it back on at the
  default: 3:30 since 2026-12-06 (the owner: "make the timer 3 mins 30 seconds"; it was 2:00).
  **Not built:** the setup-tile switch and the "Extra minute: vote / never / automatic" setting.
- **No clock before turn 1 or on a mulligan:** a mulligan isn't anybody's turn, and a 10 s response clock would have
  kept hands for people.
- **The clock message:** `clock {turn: {color, left, running, out?, extras?}, resp: [{color, left}], vote:
  {color, waiting, yes, ask?}, paused?}` or `{none}`, sent when what it shows changes; the bridge looks 4 times a second
  while a clock runs. `vote.ask` (added 2026-12-06) is the minutes of a More time request (1, 2 or 3); absent, the vote
  is the time-up minute. The vote is now sent on any turn of the game, an AI's too (a responder's request), and a
  message with only a vote is sent too. A `resp` entry's `left` can be over 10 once More time was given.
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
- **More time (the owner, 2026-12-06):** "add ask for more time button (1min, 2 min, 3min) in the ui next to auto
  resolve at 20 seconds". A player whose own clock runs (their turn clock, or their response clock while they answer on
  someone else's turn) and shows 0:20 or less (`MORE_TIME_AT`) gets a More time button in the dock's row right of
  Auto-resolve (x 622); it opens +1 / +2 / +3 minutes, and a pick sends `moretime {color, minutes}`. `mtg time 1|2|3`
  sends the same. The bridge (`onMoreTime`) decides: refused above 0:20, with no running clock, while paused, while a
  vote on time is open (one at a time), or for any other amount, each with a line in chat. Otherwise the clock is held
  (a response clock keeps what it had for that question, `seat.respHold`) and the time-up vote's machinery runs:
  `fixVoters`, `voteWindow` (15 s), `onTimerVote` (the pop-up's buttons, relabelled "Give N min" / "No", and `mtg vote`).
  The asker can't act while it is open (as with the time-up vote). Unanimous yes adds the minutes to the clock they were
  on (a response's 10 s becomes 1:10 to 3:10 for that question, a response clock given more time also gets the 10 s
  warning); a no or a missing answer lets the clock run on from where it was held. Nobody else to ask: given at once,
  every time (it is the player's own game against the AI). The phase bar says "+N MIN?" on the turn clock, or after the
  responders for a responder's request. The table shows one shared button and list (their visibility is who may see
  them), not one per seat, for the 60 KB screen-UI limit.
  Review fixes the same day (jr-programmer-suite): a refused ask (no, or not everyone answered) marks that clock
  (`seat.moreNo` = `turn|<clock key>` or `resp|<promptId>`) and a second ask on it is refused, since each ask held the
  clock up to 15 s; a granted one may be followed by another. A response hold is dropped when that response's time runs
  out (`timerExpired`), so a question that keeps its id for its next step gets 10 s again. A responder's vote sits on the
  turn clock (`game.clock.vote`): `turnTimeUp` leaves it alone (the turn clock waits at 0) and the vote's end arms every
  seat with an open question and no running clock, which brings the turn player's own time-up vote after it.
  `stopTimer(seat, keep)` lowers a held response's `left` too (keep spares only the turn clock).
- **The button row (2026-12-06):** the whole row (dock tabs, Auto-resolve, More time, Fix, Taxes) moved from y -140 to
  y -166 (26 px lower), the window under it from -176 to -202 and the Auto-resolve list from -174 to -200: at -140 it
  ran into the turn bar and the name plate and Scoop button, which end at 158 px. Fix moved from x 622 to 714 (More
  time takes 622) and Taxes from 724 to 782, right beside Fix.
- **Tests:** tests/golden/bridge-cases.js "turn timer: ..." (14 cases, the rewind reset among them; 29 of 30 mutations of
  the jr-programmer-suite pass caught, the one left equivalent: a response run's key is null and never matches a turn
  clock's) and tests/test_table_turn_timer.js (24 checks; 15 of 17 mutations caught, the two left equivalent: a `none` message
  draws nothing either way, and TIME UP with an open vote is never sent, the vote ends before a turn plays out). Not
  covered: a real game. More time (2026-12-06) added 6 "turn timer: more time ..." golden cases (6 of 6 mutations
  caught: the 0:20 line, the turn minutes added, a response clock's hold, one vote at a time, the clock held, a no adding
  nothing) and 23 table checks in test_table_turn_timer.js (the 20 s line, the list, the request, the vote's words, the
  row's offsets; 2 of 2 mutations caught: the 20 s edge and the minutes sent).

## 9. Arena-style clocks (2026-12-08)

The owner: "Make turn timers 5 min in the last min make it flicker red and white, for 'ok'/'resolves' pause the main
timer the make that 30 seconds long, for choices pause the main timer until a choice was made look up MTGA turn timer
and how it works", then "Pause the turn timer when a spell and resolves is cast and or a permanent actives an ability".

**Arena, for comparison** (community guides; Wizards publishes no exact numbers): each turn has a time budget that grows
with the actions taken; when it runs low a burning rope shows; a rope that burns out spends a timeout (an extension,
about 30 s by player reports), and with none left the player is passed. Playing turns without roping earns timeouts back.
The common complaint is that Arena's clock keeps running while the stack resolves; this table's does not.

What changed (bridge.js clockKindOf, armTimer; engine-renderer.lua engineClockTag):

- **The phase bar shows the round** (ROUND n: one more each time every player has had a turn, the bridge's roundOf; the owner, 2026-12-11).
- **The turn clock is 4:00** (TIMER_DEFAULT 240 since 2026-12-11, the owner: "make the timer 4 min"; it was 5:00 from 2026-12-08; mtg timer still sets 10 to 600 s).
- **Each question runs one of three clocks** (clockKindOf):
  - **turn**: the turn player's priority with an empty stack, and their attackers. The turn clock runs.
  - **quick, 30 s** (QUICK_SECONDS, was RESPONSE_SECONDS 10): a priority with anything on the stack (Resolve), anyone's
    priority on someone else's turn, a question whose only answer is OK. Whoever is asked, the turn player too. The turn
    clock waits. At 0 the safe answer is taken (Resolve/pass, OK). More time works on it as on the old response clock.
  - **choice, 2:00** (CHOICE_SECONDS; no clock at all until the owner's "Do that" the same day): everything else
    (targets, modes, a may, Pay or not, blockers, discards, orders, mana payment, X). The turn clock waits; at 0 the
    safe answer is taken (No, cancel the payment, no blockers, keep the order, the first legal pick). More time works on
    it from 0:20.
- **The turn player's own Resolve** (later the same day, the owner: "Turn clock paused while anything is on the
  [stack] for 30 seconds until something new is placed then it's pause for 15 then 7 then 3 then 0"): no 30 s clock of
  its own; the turn clock is held for a grace, STACK_GRACE 30 s for the first thing put on the stack, and each time
  something new goes on it the grace grows by 15, then 7, then 3, then 0 s (the owner: "No it adds 15 s, then 7, then 3,
  then 0"), so a chain holds the clock 55 s at most (a look at the board that finds new stack ids is one placement,
  however many: a spell and the triggers it causes, seen together, count once). The grace is shared by every Resolve on
  that chain: what one used is gone for the next. When it runs out the turn clock runs, the question still open. An
  empty stack, or a stack holding none of the items seen, starts a new chain at 30 s. Shown after the turn clock as the
  player's own ("BLUE 0:12"); More time is refused during it (the turn clock is held). A responder's Resolve keeps its
  own 30 s each question. Golden case "turn timer: the turn player's Resolve holds the turn clock ...".
- So from casting a spell or activating an ability (its costs and targets are choices) until it resolves (Resolve is
  quick), the turn clock is stopped. Triggers too: they go on the stack.
- **The 10 s warning** goes to every timed question over 10 s (it went to the turn clock and a held response only), but not to a stack hold: the turn clock runs after it, and that clock warns.
- **The phase bar**: the turn clock in its last minute flickers red and white, one swap per second (odd seconds white),
  while it runs, and is red while it waits; a responder's clock shows yellow, red from 0:10 (was 0:03).
- **Stalling:** the choice clock caps a choice at 2:00 (plus any More time the table votes), so nobody can sit on one
  for ever; it was untimed for a few hours on 2026-12-08.
- **Tests:** golden case "turn timer: a choice runs 2:00 and a Resolve or an OK 30 s, the turn clock waiting for both" (the kinds for own turn, own turn with a stack, someone
  else's turn; a choice open 2:00 costs the turn clock nothing and then takes its default answer; an OK on the player's own turn runs 30 s and leaves
  the turn clock alone); the response cases now ask an OK (a yes/no is a choice); test_table_turn_timer.js checks the
  flicker's edges (1:01 white, 1:00 red, 0:59 white, 0:58 red), a waiting last minute red, a quick clock red from 0:10.
- **Review (jr-programmer-suite, 2026-12-08, bridge side):** `armTimer` arms the stack hold through the same path as
  every other clock (it had its own copy of the timer arming); a hold that runs out while a manual fix or a rewind vote
  holds the game is given back like every other run (it was used up: `timerExpired` checked the grace before the hold);
  `mtg timer`'s words take the hold's steps from `STACK_GRACE`. Claims now checked in tests/test_bridge_claims.js: two
  new stack ids in one look are one placement; 30, 45, 52, 55, 55, 55 s over six placements; a stack of only unseen ids
  is a new chain at 30 s; after an empty stack, ids seen before start a new chain too (a rewind brings old ids back);
  the turn player's OK over a stack runs its own 30 s, not the hold; an OK with Back is quick, an OK beside another
  answer is a choice. Known gap: the table shows More time on a hold at 0:20 or less (it is in the clock's `resp`
  list), and the bridge refuses it in chat.

## 10. The freeze (2026-12-10) and the timer on by default again

The owner, 2026-12-10: with the timer on, games "freeze a lot", with "a lot of Thinking..."; `mtg timer off` fixed it,
and a hotfix release turned the timer off by default (main 2d4de8d). Investigated 2026-12-10; the timer is on by
default again (`timerSetting.on`), with these two fixes.

- **A played-out turn could loop for ever** (armTimer, `playOutRepeat`). Once a turn has run out, every question of
  that turn is answered unseen with its passive answer, at once (`playOut`). When the engine refuses that answer it
  asks the same question again (an attack the passive answer declares that a goad or another requirement makes
  illegal, Forge's "Attack declaration invalid"), and the bridge answered it again at once: an endless bridge-engine
  ping-pong, the table flooded with the question and its close and the player on "Thinking...". Proven on the harness
  (tests/test_bridge_claims.js: the old bridge sent 50 answers at the same instant until the check stopped it). Now the
  same question (type, title and answers) asked `PLAYOUT_REPEATS` (2) times in a row in a played-out turn is the
  player's: shown, on a choice clock (2:00), said once in chat. Its timeout answer is still the passive one, so a
  refusal now costs one round every 2:00 instead of every few milliseconds, and the player can answer it meanwhile.
  The count is kept on the turn clock (`c.seen`), so a new turn or a rewind starts afresh; another question resets it.
- **The clock messages held the questions back** (toTTS). The clock is sent each second a clock runs (and on every
  arm and stop), and a question could pass waiting boards, log lines and rules texts but not a clock, so it stopped at
  the newest clock and waited behind every board queued before it (undoing the 2026-11 slow-tail fix whenever a clock
  ran), and while TTS was busy the clocks piled up, each a message TTS takes on a frame of its own. Now a newer clock
  replaces a waiting one, and a question goes ahead of a waiting clock. In a live run (below) clocks were 35-40% of
  every message sent to TTS.

**What was checked and found sound** (code read in full, the paths below, and the live runs): a timer of a stopped or
replaced run, of a closed or replaced question, of a replaced seat, after a game over or a new game does nothing (each
timer checks its run and question id); a player's answer and the timeout's for the same question can't both go (the
first closes it, stopping the other's timer; a late table answer to a closed question is dropped by its id); the time-up
and More time votes re-show the asker's question on every refused click and end by themselves after 15 s with nobody
voting; a manual fix or rewind vote's hold ends with the board; the stack hold has no hold of its own to release; AI
seats have no clock. A timeout answer the bridge's own checks refuse (a count out of range) leaves the question open
for the player (no clock until the next question), not hidden.

**Live runs** (a private relay and Forge node, a copy of the bridge with 8 s OKs, 15 s choices and a 20 s turn, a fake
table that answers after 0.3-18 s or never, votes yes or no, asks for more time, and takes 16 ms a message and 60-120
ms a board like TTS): two humans and an AI for 6.5 min and three humans and an AI for 5.5 min, every kind of clock
running out, votes and More time; no seat was ever left on "Thinking..." for more than 6 s.

**Not settled:** the owner's freezing games were not in the logs here (tmp/bridge-live.log and tmp/tts-stream.jsonl have
no game with the timer on after 2026-12-06 but tests), so which of the two the owner met, or whether TTS's own cost of
the per-second clock redraw in a four-human game (a Global UI text per seat each second, sent to every client) was part
of it, is not known. The table's Lua work per clock message is one UI call per seated person's phase bar (fake TTS).

Golden record (2026-12-10): scenarios 356, 357, 551 and 1113 changed only by the default; 18 "turn timer: ..."
scenarios and 1082 ("fix from hand: a free play's question ...") changed only by clocks still in line being replaced by
a newer one (every other effect the same and in the same order, the last clock the same). Checks:
tests/test_bridge_claims.js, "outbox: only the newest waiting clock ..." and "played out: ...".
