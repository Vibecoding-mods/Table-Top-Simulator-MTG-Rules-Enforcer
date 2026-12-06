# Turn timer spec: two minutes a turn, and a vote for one more minute

Status: decided 2026-12-06 (the owner answered the five questions in section 7). Not built yet.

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
