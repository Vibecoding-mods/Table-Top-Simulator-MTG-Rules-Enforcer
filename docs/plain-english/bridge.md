# bridge/bridge.js in plain English

The bridge is the program that sits between the Tabletop Simulator table and the Forge rules engine. The table tells it
what the players click; the engine tells it what is happening in the game and what it needs to ask. The bridge turns the
engine's questions into the buttons the players see, sends their answers back, and draws the board on the table.

This file explains, without code, what the bridge does. It starts with the features added between 2026-11-18 and
2026-11-24; older features are described in [docs/our-code-reference.md](../our-code-reference.md) section 3 (the
technical reference) and in the feature specs under `docs/`.

## Formats and ban lists (2026-11-18 to 11-19)

The host picks a format on the table's Format button (Modern, Pauper Commander, Vintage and so on). When a player presses
READY, the bridge checks their deck against that format: the deck's size and shape, how many copies of each card, and
whether any card is banned, restricted or simply not legal there. A deck that fails is told exactly which cards are the
problem. The ban lists come from Scryfall, refreshed once a day and kept on disk; without them, Standard falls back to
Forge's own list and other formats say they could not be checked.

The host can switch off "banned cards" (so a banned card is allowed) and "restricted cards". A deck is remembered as
ready only for the exact rules it was checked under. If the host changes the format or a switch, or the daily refresh
changes a ban list, a deck checked before is no longer ready: the player is told and presses READY again. A player who
joins a game already running keeps the deck they readied, even if the list was refreshed in between, as long as their
deck still passed the new list. The game log's last line names the format ("Game over: Blue won (Modern)").

The format's name is read the same way everywhere: "Pauper Commander", "pauper commander" and "paupercommander" are one
format, both for the deck check and for the ban-list count the table's Banned list button shows.

### Commander deck rules (2026-12-10)

In the four named Commander formats (Commander, Duel Commander, Pauper Commander, PreDH) the bridge now also checks the
commander and the deck's colours, and a deck that breaks them can't start the game:

- **Colours.** Every card must fit inside the commander's colour identity (both commanders' together for a pair). A
  Killian deck (white and black) with Counterspell and an Island is told "Not in Killian's colours (white/black):
  Counterspell, Island". Basic lands count by their colour; Wastes and other colourless cards fit any deck.
- **Who can be the commander.** A legendary creature, a legendary Vehicle or Spacecraft that becomes a creature, or a
  card that says it can be your commander. In Pauper Commander instead: a creature, Vehicle or Spacecraft that was
  printed at uncommon in a paper or Magic Online set (MTG Arena-only printings don't count).
- **Two commanders** only as a real pair: both with Partner, two cards that "Partner with" each other, the same
  "Partner—" kind (Friends forever, for one), Choose a Background with a Background, or Doctor's companion with a Doctor.
  Three or more commanders is never allowed.

Casual Commander (the table's default) stops the deck for the same things since 10 December 2026, and also for a deck
that isn't exactly 100 cards or has two of a card that isn't a basic land (cards like Relentless Rats, which say you can
have more, are fine).

What the bridge knows about each card comes from Scryfall's card text, downloaded with the daily ban list. Until that
download has happened, the named formats say these checks were not made (the deck isn't stopped for it). Which cards
were printed at uncommon comes from Forge's own set lists, kept in `bridge/forge-uncommons.json`.

## Custom bans (2026-12-01, bridge/custom-bans.js)

The host can keep a house ban list on top of any format's own, Casual Commander included: single cards, a colour (by
colour identity, so banning blue bans every card with blue anywhere in its identity), a keyword such as Cascade, or any
words a card's text says ("that many"). The host types into the box on the setup tile or `mtg ban <text>`: a card's name
or a Scryfall link bans that card at once, `colour: blue` and `keyword: cascade` ban those, and anything else lists the
matching cards in the Notebook tab "Custom bans", where the host ticks what to ban (or ALL, which also catches cards
printed later) and presses the Custom bans button. Unticking or deleting a line lifts that ban. The list is kept in
`bridge/custom-bans.json`, so it survives a reload or a bridge restart. At READY a human player's deck with a banned card
is refused with the names, grouped by ban; AI decks are not checked. A deck readied before the host changed the list must
be readied again. The card text comes with the daily ban list download (`tmp/card-text.json`); until it is there, card
names still work and the bridge fetches it (after the game, if one is running). A damaged card text file is deleted and
downloaded again.

If the list file is damaged (a hand edit gone wrong), the bridge starts with no custom bans but copies the file to
`custom-bans.json.broken` before anything saves over it, and tells the host the next time they change something. A
Notepad-saved file is read fine. If the tab the host sends back was written before the list last changed (two presses
before the first answer came back), the bridge doesn't lift or re-add anything from its "Banned now" lines, says so,
and writes the tab again; new ticks and "Add:" lines still count. A non-host pressing the button doesn't overwrite the
tab, so a host part way through ticking it keeps their ticks.

## Taxes button (2026-11-23)

Some cards make other players pay or let them off: Rhystic Study, Smothering Tithe, Esper Sentinel, Mystic Remora.
Each time, the player is asked "Pay {1}?". The Taxes button lets a player answer those questions once and for all:
always pay (and the payment is made with Auto-pay), never pay, or ask each time. It only answers another player's
question; a player's own card (their Mystic Remora's upkeep cost) is always asked. Changing the setting while such a
question is open answers that question at once. The setting is kept from game to game, and the table repeats it to a
restarted bridge. If the player rewinds the game, a pending "pay this with Auto-pay" is forgotten with the rest.

The bridge knows such a question by its shape (the engine's "pay this or else" question about another player's card),
not by the card's name, so any card that makes others pay works the same way. Until 2026-12-06 it also needed the
engine to say what happens if you don't pay; Smothering Tithe's question doesn't say that ("Pay {2} | Don't pay"), so
the button never answered it. A Ward payment (your own spell is at stake) and an offer to pay for something good ("you
may pay {1}. If you do, draw a card") are not taxes and are always asked.

## The trigger-loop shortcut (2026-11-23 to 11-24)

Some card pairs trigger each other forever (Sanguine Bond with Exquisite Blood). Clicking through every trigger is
tedious, so when the same trigger has gone on the stack three times in one step, all from one player, the bridge offers
that player "Run the loop how many times?" (x10, x100, x1000, all, a number, or answer as usual). The player answers the
loop's question once; the bridge gives the same answer on each later pass.

Everyone else is asked to accept: all of it, fewer, or no. A player who accepts has their priority passed for them, but
only while nothing but the loop's own triggers is new on the stack, and only for as many passes as they accepted. The run
stops at the smallest number anyone accepted. It also stops, and says how many times it ran, when a different spell or
ability goes on the stack (someone responded), the step changes, the game ends, the engine's "this turn passed the limit"
question comes up, or a player types `mtg stop`. A loop that was stopped or declined is not offered again in that step.
For an AI's loop, the other players get "Pass for this loop" instead.

Triggers that come from casting spells are not counted (that is a different rule, CR 732.4), and the same trigger twice on
the stack at once (three creatures entering together) is a batch, not a loop. An Undo forgets the loop and the counting.

Since 2026-12-06 two more kinds of trigger are never offered as a loop. First, a trigger that fires when a player does
something (casts a spell, draws a card, activates an ability, plays a land, cycles): Rhystic Study, Mystic Remora, Esper
Sentinel, Smothering Tithe, Kambal. Each of those triggers is a separate event someone chose, not a cycle, even when it
happens four times in one turn; before this, Rhystic Study triggering on four of an opponent's spells was offered
"Run the loop x10". Second, any loop that draws cards (Niv-Mizzet with Curiosity), so repeating it can never deck the
player by accident. Both are read from the trigger's own wording; a short list of those four cards by name covers a
trigger that arrives without its wording.

## Repeat xN (fixes, 2026-11-24)

"Repeat xN" replays a whole sequence of plays (a combo that comes back to the same board). Two fixes: a sequence that ends
with mana abilities (sacrificing the tokens it made for mana) is still offered, because the sequence began before those
abilities; and the engine's runaway-limit question is never recorded as a step of the sequence, so repeating it no longer
stopped at once.

## Exile link (2026-11-24)

When one card exiles another, the table can lay the exiled card beside the card that exiled it, as Oblivion Ring's prisoner
or a hideaway land's hidden card. The engine names the "exiler" for every exile, though, so The Wandering Emperor's
permanent exile was laid next to her as if she held it. Now the link is shown only when it matters: the card comes back
when the exiler leaves, the player may play it through the exiler, or the exiler's own text talks about what it exiled
("cards exiled with", "until ... leaves the battlefield", hideaway, imprint, cage counters). Everything else goes to the
exile pile. If the exiler's text cannot be read (it is face down), the link is kept.

## Proliferate picks (2026-11-20)

When a player proliferates, the bridge pre-ticks the choices that help them: their own +1/+1 or loyalty counters, an
opponent's -1/-1 or poison counters. Choices that would hurt them, or that it can't judge (time counters, a card with one
good and one bad counter), are left unticked. The player can still change any of them.

## Sacrifice X for mana (2026-11-18)

With several alike sources that sacrifice themselves for mana (five Treasures, three Eldrazi Spawn), the player gets one
"Sacrifice X" button instead of clicking each one: it asks which colour (when there is a choice) and how many, then
sacrifices them one after another, answering each "Sacrifice Treasure?" for the player. Any unexpected question stops the
run and says how many were not sacrificed.

## Smaller changes (2026-11-19 to 11-23)

- A deck's size counts the cards the engine doesn't know: an unknown card is still a card in the deck.
- A harmless bot passes its priority through its own whole turn in one answer, which makes big boards faster.
- Bolas's Citadel and similar: the top card of the player's library they may look at is shown to them even when they
  can't play it right now.
- Zimone and Dina's "Search your hand?" now says "Put a land card from your hand onto the battlefield tapped?".
- A spell still being cast whose target isn't chosen yet reads "a copy of its target (not chosen yet)" instead of "a copy of .".

## Mana you can take back

When a player tapped a land and hasn't spent the mana, the engine lets them untap it ("mana back"). The bridge then asks
them at a priority it would otherwise pass for them, so they don't lose the mana. The passes the player asked for
themselves (End turn, Resolve all, `mtg skip`, Auto-resolve, a repeat or loop they accepted) still pass. Whether mana is
unspent is read from the mana pool, because the engine's undo list can be out of date.

## Attack all split evenly (2026-11-25)

When more than 10 of a player's creatures can attack, the attack question has a third quick choice after All attack:
"Attack all split evenly". It sends every creature that can attack, including ones that must attack, and shares them
out over the opponents it can attack. Each opponent gets the same number of creatures, give or take one, and inside
that the power is kept as even as it can be: the biggest creature goes first, each to the opponent with the least
power so far. A creature that can attack only one opponent goes to that one. Planeswalkers and battles are left out,
except for a creature that can attack nothing else. Nothing more is asked ("whom?" is skipped). It is checked like All
attack: a limit such as Crawlspace stops it with a message that names "Attack all split evenly", and an attack tax is
still asked. Once sent, chat says the split, for example "Split evenly: 6 at Blue (14 power), 6 at Red (13 power).".

## Turn timer (2026-12-06)

Every game now has a turn timer, unless the host switches it off with `mtg timer off`. Each turn gives its player five
minutes (4:00 since 2026-12-11; it was 5:00 from 2026-12-08, 3:30 and 2:00 before that). The turn clock only runs while the turn player has
an ordinary turn question open: their priority with nothing on the stack, and declaring attackers.

Since 2026-12-08 (the owner, after Arena's timer) every other question works one of two ways, and the turn clock stops
for both. An OK or a Resolve (a priority while a spell or ability is on the stack, anyone's priority on someone else's
turn, a question whose only button is OK) gets 30 seconds of its own, whoever is asked; when they run out the bridge
presses Resolve or OK for them. Any other question is a choice (a target, a mode, a yes/no, blockers, a card to discard,
an order, a payment) and gets two minutes of its own, the turn clock waiting meanwhile; if the two minutes run out the
bridge gives the safe answer (no, cancel the payment, no blockers, the first legal pick), so nobody can stall for ever. So casting a spell
or activating an ability stops the turn clock while its costs and targets are asked.

The turn player's own Resolve works a little differently (also 2026-12-08): while something is on the stack their turn
clock is held for 30 seconds; each time something new is put on the stack the hold grows, by 15 seconds, then 7, then
3, then nothing more (55 seconds at most for one stack), and once it is used up the turn clock runs again even with the
stack full. A long back-and-forth on
the stack therefore costs the turn player time, but a single spell resolving doesn't. When the stack empties the next
spell starts at 30 seconds again.

When the turn clock reaches 0:00, every other seated player still in the game is asked whether to give one more minute.
Everyone has to say yes, in the pop-up or with `mtg vote yes`. One no, or anyone not answering within 15 seconds, ends
the turn: the bridge then answers each of that player's questions for the rest of the turn with End turn, no attacks,
keep the order, no, or cancel. While the vote is open, the player who ran out can't answer anything, drag a card to play
it, or use `mtg skip`, `mtg repeat` or the Taxes button, and nobody can ask for a rewind until the vote is over (the
rewind vote would share its pop-up). Pausing the timer pauses the vote too, and it gets its full 15 seconds again on
resume. A player can be given more minutes as many times as the table agrees. Playing only against AI, there is nobody
to ask, so one extra minute is given automatically and then the turn ends.

A player can also ask for more time before running out. Once their own clock shows 0:20 or less, whether it is their
turn clock, the 30 seconds of an OK or a Resolve, or the two minutes of a choice (but not while their own Resolve is holding their turn clock), a More time button appears for them, and `mtg time 1`, `mtg time 2` or `mtg time 3` in chat does the same.
They pick 1, 2 or 3 minutes, and the others vote exactly as for the extra minute: everyone has to say yes within 15
seconds. Their clock is held while the vote is open, and they can't answer until it ends. A yes adds the minutes to the
clock they were on, on top of the 0:20 or less it showed (so an OK or a choice ends up with at most 1:20, 2:20 or 3:20 for that one question); a no, or a missing answer,
just lets the clock run on from where it was held, it doesn't end the turn. With nobody else at the table the minutes
are given at once. Only one vote on time can be open at a time, and asking above 0:20, with no clock running, or while
the timer is paused is refused with a line in chat saying why.

Fixes from the review the same day: once the others say no (or don't answer), the player can't ask again on that same
clock (the rest of that turn, or that one question), because every ask held the clock for up to 15 seconds and asking
over and over was a free way to stall; after a yes they may ask again once the clock is low again. Minutes given for one
question are used up when that question's time runs out, so its next step starts with its usual clock (30 seconds, or two minutes for a choice). And while
someone answering on another player's turn has a vote open, the turn player's clock is not lost: if the turn player is
asked something meanwhile, or their clock reaches 0 meanwhile, their clock is started again (or their time-up vote is
opened) as soon as that vote ends, and the responder's vote is never replaced by theirs.

A new turn always starts at 4:00, and so does a turn the game was rewound to; a rewind also ends an open extra-minute
vote. A manual fix or a rewind vote stops every clock the moment the table sees it: the turn player keeps the time they
had left, anyone else with a question open gets that question's clock afresh when it ends (30 seconds, or two minutes for a choice), and a Resolve holding the turn clock keeps what was left of its hold. The host can type `mtg timer
90` for 1:30 turns (from 10 seconds up to 10 minutes), `mtg timer pause` and `mtg timer resume`. Anyone can type `mtg
timer` to see the settings and the time left. The bridge counts the time and the table only shows it, so every screen
shows the same clock. This replaces the old opt-in timer, which gave seconds per decision plus a time bank.

The freeze (2026-12-10). The owner found games freezing on "Thinking..." with the timer on, so for a day the timer was
off unless the host turned it on. Two things were wrong and are fixed, and the timer is on again by default. First, once
a turn had run out the bridge answered each of that player's questions at once with the passive answer; when the
engine refused that answer (for example an attack a goaded creature isn't allowed to make) it asked again, and the
bridge answered again, forever, flooding the table. Now, when the same question comes back twice in a row like that,
it is shown to the player with the usual two minutes for a choice, and chat says so. Second, the clock is sent to the
table every second, and a question could not get ahead of a waiting clock message in the bridge's queue, so it waited
behind the boards queued before it; now a question goes first and only the newest clock waits. Test games against the
real engine with several players, short clocks and slow or missing answers never left anyone stuck. Whether these were
exactly what the owner met is not certain: their freezing games were not in the logs.

## A game the engine stopped (2026-12-06)

Sometimes the engine's game ends without the usual "game over" question: the relay puts the room back in its lobby, or
the engine stops with an error (a Java exception; the first one seen was a trample damage split the engine refused).
Before this the table kept showing "Thinking..." with the clock running, and a concede or rewind came back as "Relay: You
are not in a room". Now the bridge ends the game on the table itself: every open question closes, the clocks stop and
disappear, any vote on time is dropped, and the top bar says GAME OVER with the reason. The error is said in chat once,
as its first line only (the full stack trace stays in the bridge's log). A concede, a rewind or any other request to the
engine is refused with a line saying the game is over and that Start begins a new one; a rewind can't save it, because
the engine's restore points went with its game. Start then begins a new game straight away. An abort that arrives while
a game is still being set up is left to Start, as before.

## Auto-resolve: "Until my turn" and restarts (2026-12-06)

"Until my turn" used to switch itself off the first time an opponent's spell or ability went on the stack, so the
player then answered every priority of the rest of that turn by hand. Now an opponent's spell only stops it there (so
the player can respond), and passing carries on afterwards until the player's own next turn. Auto-resolve's "other
players' turns" setting also survives a restart on either side: the table says it in its greeting, so a restarted
bridge takes it up, and a reloaded table that forgot it is told the bridge's before the next game. Only real seat
colours are taken from the greeting.

## Companion update note (2026-12-06)

When the MTG Companion app finds a new release, it tells the bridge (`POST /companion-update`, local only like every
other route: a request from a web page is refused). The bridge checks it (a release tag such as v2026.12.09-1800, or
none; at most five short lines about what's new) and then tells the table's host, and only the host, one line on the
table: the update is ready, open the companion from its tray icon and press Update now. It never says it during a
game. It says it when the news arrives with no game on, when the table connects, and after each game ends (so a host
who missed it sees it again), but only once per release for each table connection plus once after each game, and never
twice within ten minutes. When the companion says nothing is waiting any more (installed or gone back), it stops. The
table finds its host itself, so a host who is only watching (not seated) is told too.

## The PC bracket of a READY deck (2026-12-09)

When a Commander deck passes READY, the bridge also works out the deck's Commander bracket from its card list, on the
host's PC, in a few thousandths of a second at most (bridge/bracket-local.js, using the calculator described in
[bracket-engine.md](bracket-engine.md)). The ready message in chat gets one more line, for example "PC bracket 3: 2
Game Changers (bracket 3 allows up to 3): Rhystic Study, Cyclonic Rift.", and the table gets the short form ("PC 3")
and the full list of reasons for the label beside the commander. The table also tells the bridge the bracket the deck's
website gave it. If that number is lower than the cards allow, or 2 or more away from the PC's, the label gets a "!"
and the bridge says so once in chat to everyone. Only casual Commander and the Commander format get a PC bracket.

The calculator needs data files from Scryfall and Commander Spellbook. The bridge fetches them when it starts and then
once a day, in the background so the bridge never freezes, and never while a game is being played: a download a game
starts during is stopped and tried again later. Until the data is there, there is simply no PC bracket.

## The More time button and the stack hold (2026-12-09)

After your own Resolve, the turn clock is held for a while as the stack resolves. The bridge doesn't give more time on
that hold, but the table used to show the More time button on it anyway, and pressing it only got a "no". The clock the
bridge sends now marks that hold, and the table leaves the button out there.

## Saved games continued exactly (2026-12-13)

The engine writes down every game as it is played (its "journal" in the `saves/journal` folder: how the game started,
then every answer each player gave). If a game is lost (the bridge, the engine or the PC went down), the bridge offers
it again on the table: "Continue the saved game from turn N?". Every seated player of that game presses Continue (one
New game, or Start, puts it aside instead), and the engine plays the whole journal back, checking at every step that
the game is exactly the one that was saved. It comes back exactly, or the bridge says plainly that it could not and at
which step, and nothing is changed.

What the bridge decides: which saved game to offer (the newest one that can be continued; `mtg saves` lists the others
and says why each is not offered: finished, put aside, saved by another engine version, saved on another table, a game
with AI seats, and so on), the vote, setting the seats up again exactly as they were (same colours, decks and order),
and keeping the folder tidy (a finished or put-aside game is deleted 14 days after it was last touched, so one put aside
today can still be brought back with `mtg saves retry <id>` for two weeks; at most 50 are kept, and a game that can
still be continued is never deleted; one the bridge has no table snapshot for can never be offered, so it is deleted
like a finished one).

Also offered: right after the engine stops a game with an error (from just before the step it stopped on, so the
players can answer differently), and again when the engine's room ends while a saved game is being restored. If the
engine stops with an error while restoring one, that saved game is put aside, since it would stop on the same step
again. A save whose marker file was cut off mid-write counts as put aside, and a journal that doesn't say it can be
continued is not offered. A player of the saved game who sits down after the offer appeared is shown it again (to vote) as soon
as the table says who is sitting, and when the table is reloaded after a game ended, the offer comes after the table is
shown that game again, so it is the last thing on the table.
