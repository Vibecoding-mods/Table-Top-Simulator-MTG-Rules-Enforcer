# tools/engine-renderer.lua, in plain English

`tools/engine-renderer.lua` is the Lua that runs inside Tabletop Simulator (TTS) and draws the engine's game onto the
table. The bridge sends it the board ("table"), the questions a player must answer ("prompt") and a few other messages.
It moves card objects, lights them up, draws the buttons and the screen panels, and turns a player's clicks back into
answers. This file explains, without code, what each part changed since 2026-11-18 does. The technical notes sit in the
comments above each function in the Lua itself.

## Formats and ban lists (2026-11-18)

The host picks a format with the Format button on the middle tile. This is where the Game mode button used to be.
A left-click goes to the next format and a right-click goes back. The host can also type `mtg format <name>`. Each
format decides the game mode, so it also decides the deck size, the starting life and whether there is a commander.
Most formats also have a ban list, which the bridge downloads. A format whose list the bridge hasn't downloaded yet is
skipped by the button, and refused with a reason when typed.

Formats with a list get a "Banned cards" switch, and the formats that also have a restricted list get a "Restricted"
switch. Only the host can flip them. A flipped switch is a house rule and shows yellow. Every change is announced to
everyone and sent to the bridge. Everyone has to press READY again, because their deck was checked under the old rules.
The "Banned list" button is for anyone: it says how many cards are banned and writes the names into a Notebook tab called
"Banned list".

The table only states the rules. The bridge checks the decks. Casual Commander, the default, sends nothing, so an older
bridge still understands the table.

## Custom bans (2026-12-01)

Next to the Banned list button there is a "Ban search" box and a "Custom bans" button. Custom bans are the group's
own house list, used in every format. The host types a card name, a Scryfall link, `colour: blue`, `keyword: flying`
or any text into the box and presses Enter (or clicks away). The box empties and the text goes to the bridge, which
does the searching. `mtg ban <text>` does the same. When someone who isn't the host types in the box, the table tells
them only the host can change custom bans and empties the box.

The bridge writes the list into a Notebook tab called "Custom bans". When the bridge isn't sure which card was meant,
the tab lists the choices with boxes to tick. The host ticks or unticks lines, or writes new ones under "Add:", and
then presses the Custom bans button, which sends the tab back. Anyone can press the button. The table never changes the
list itself. The button shows how many rules there are, and `mtg bans` says the same. When the list changes between
games, everyone has to press READY again. A change during a game applies to the next one. Like the other setup
buttons, the box and the button are hidden while a game runs. The table remembers which version of the list it last
wrote into the tab and sends that back, so the bridge can tell an out-of-date tab from the host's edits. When someone
who isn't the host presses the button, the table leaves an existing tab alone.

## Taxes button (2026-11-22)

Beside the Fix button there is a Taxes button for each seated player. It decides how the bridge answers the other
players' "unless you pay" questions for you (Rhystic Study, Smothering Tithe and the like). Each click moves it along:
ask, then always pay, then never pay, then back to ask. Only your own button works for you. The setting goes to the
bridge whenever the table says hello.

## Look-only library top (2026-11-23)

Some cards let you look at the top of your library without letting you play it, for example Citadel's top card. That card
is shown to its owner but never gets the green "you can play this" glow.

## Drawing a card (2026-12-03)

A drawn card is the real card from the start. It leaves the library face down, so everyone sees only its back, slides
to its owner's hand, and turns face up once it is there, where only its owner sees the face. The library's blank backs
for those cards just go, under the deck. (Before, a blank card flew to the hand and vanished, then the real card
appeared there.) A player who isn't seated, an AI seat, and a table with animations off still get the old way or no
slide at all. The test is `tests/test_table_draw_slide.js`.

## Looking at a card's other side turns back by itself (2026-12-05)

You can flip a two-faced permanent to read its other face. After 5 seconds it goes back to the face
the engine says it has, with its real power and toughness badge. In a real game Neo Exdeath, 9/3, stayed on its 3/3
front face and its owner read it as a 3/3. Cards in your hand and in the command zone stay the way you left them,
because there the side you show is the side you cast.

## No State button on the battlefield or in the command zone (2026-12-08)

Picking State 2 on a two-faced card on the battlefield or in the command zone made it vanish in real TTS, and every
other card with the same pictures vanished with it. That is TTS's own bug: it happened with all of the table's own
handling switched off. Those cards already show their other face on their back, so now they have one state and you
flip them (F) to read the other side; a flipped commander still casts the side it shows. Cards in your hand keep the
State button, because their back has to stay the plain Magic back for the other players.

## A transformed card stays visible (2026-12-11)

In a real game Neo Exdeath turned invisible on the battlefield right after Exdeath transformed: only its 13/3 badge was
left, floating on the mat. A transform swaps the card for a new one with the same two pictures the other way round, and
the old one used to be thrown away at the very moment the new one appeared, which real TTS can draw as nothing. Now the
old card is hidden first (no badges on it) and thrown away a couple of seconds later, once the new one is there. The
same goes for a rewind that undoes a transform, and for a two-faced card cast from the hand.

## Cards stuck together into a deck of their own (2026-12-05)

If loose engine cards land on each other, TTS merges them into a deck with no name. The table used to miss them: it only
cleaned up loose cards. Now such a deck is thrown away and the pile its cards belong to is drawn again from the
engine's list. A deck that holds anything else, such as a player's own deck, is left alone. Malevolent Rumble and Bojuka
Bog sat on a graveyard this way after Bojuka Bog exiled the rest. The test for both is `tests/test_table_look_back.js`.

## Players promoted before a game (2026-11-23)

Every seated player is promoted, so they can move and delete their own decks before a game too. A player the table
promoted this way still doesn't get the host-only `mtg` commands. That includes `mtg gifs on|off`, whose check is now
the same one, `engineIsHost`, which lives in `tools/make-engine-copy.js`.

## Floating mana as mana tokens on the table (2026-12-11)

The owner asked for floating mana to show as objects, as mana tokens. The table already used the original table's
mana counters for this, but they lay small on the life counter and nobody noticed them. Now they lie on the table as
proper tokens, about the size of a card's width, in a row just in front of each player's mat on the middle side of
the table, past the commander-damage icons. Each colour has its own spot in the row (white first, nearest the life
counter, then blue, black, red, green, colourless), so tokens don't jump around as colours come and go. A token shows
only while that colour has mana, with the amount on it; above 99 it shows a black box with the real number, which
stays readable even at Gaea's Cradle sizes. Hovering a token names the player and lists their whole pool. Nobody can
pick one up. When the pool empties at the end of a step, the tokens disappear, and after a reset they go back under
the table. Everyone sees every player's tokens. The tests check that the row is clear of every mat, life counter,
icon and the middle of the table, on both the four-player and the six-player table.

## Floating mana on the original table's mana counters (2026-11-24)

The original table had a mana counter for each colour (W U B R G C) at every seat. The engine copy keeps them parked
under the table, and now uses them to show each player's floating mana instead of the small chips. Each colour has a fixed
slot on the player's life counter, so the counters don't shift around. A colour with mana shows its counter and the
number. Above 99, which is the most the original counter could show, a black box with the real amount replaces the
number. A colour at zero fades out completely. Nobody can drag or click them, because the engine owns the amount. They
are only moved, never spawned, because spawning many objects mid-game has crashed TTS. They go back under the table
when the game ends, when engine mode goes off, and when the table loads.

## Two-Headed Giant partners see each other's hand (2026-11-24)

In a shared-life team game (Two-Headed Giant, Three-Headed Giant), the table puts each side on its own TTS team
(Hearts, Clubs, ...). TTS lets teammates see each other's hands, so partners see the real cards, live. If a player can't
be put on their team, their partner simply doesn't see that hand: the table never lays copies of it (the old look-only
copies were removed on 2026-11-25). When the game ends, the
table takes off only the teams it set itself.

## Planned attack lines (2026-11-19)

While you choose attackers, each attacker you have picked so far gets a line to whoever it will attack. The line is
drawn like a block line: solid, thin and low, in a light shade of your seat colour.

## Attack all split evenly button (2026-11-25)

When the bridge offers "Attack all split evenly" (more than 10 creatures that can attack), the corner shows it as a
third green button above No attacks and All attack, while no creature is picked yet. Pressing it sends that answer.
Picking a creature hides it, as All attack is replaced by Attack (n). The same purple button is used for "Resolve N×"
at other times, and it turns purple again for those.

## A counterspell's target glows (2026-11-24)

When a question asks which spell or ability on the stack to target (Counterspell, Stifle), the thing that shows it on
the table glows green, like every other target, and clicking it answers. That thing is the spell's own card on the
stack, an ability's "On the stack" card, or the ability's source on the battlefield. If it is folded under the caster's
"+N more" card, it is that card. A pick in a question that takes several turns orange-gold.

The table decides which object stands for each stack item once, while it draws the stack, and the glow and the click
both read that decision. Before, the glow and the click each worked it out again for themselves.

One object can stand for several stack items, for example a "+3 more" card or a permanent with two triggers waiting. If
more than one of them is offered, clicking it can't tell which one you meant. The table then says to pick it in the
Engine panel and answers nothing, rather than guessing and countering the wrong spell.

## DeckCheck bracket label for rikrassen's importer (2026-11-24, tools/deckcheck-rik.lua)

When a deck is imported from a deckcheck.co link through rikrassen's importer, the server only ever sees a plain card
list. So the importer remembers the DeckCheck tag (bracket and threat) for that seat, and writes it into the notes of
the deck the server spawns. The renderer's bracket label reads it from there. A later import from another site clears
the tag. Only the most recent DeckCheck import from a seat may set it: an earlier one whose answer arrives late can't
put its tag on a newer deck.

## The turn timer on the phase bar (2026-12-06)

The bar at the top that says whose turn it is now shows the turn player's time after their name, for example "RED'S TURN
1:42". It's grey while the clock is stopped and white while it runs. In the last minute it flickers red and white, swapping
every second, while it runs, and stays red while it waits (since 2026-12-08; it was yellow from 0:30, red from 0:10). It says PAUSED
when the host paused it, TIME UP when the turn ran out, and +1 MIN? while the others vote. A player answering on someone
else's turn, or the turn player on an OK, a Resolve or a choice, shows after it with their own clock (30 seconds,
or two minutes for a choice), for example "BLUE 0:07"
(yellow, red from 0:10). The extra-minute vote uses the same pop-up as
the rewind vote, with "One more minute" and "No" buttons. The player who ran out sees a line saying the others are
voting. A rewind vote that's already open keeps the pop-up until it's over. The bridge counts all of this. The table
only redraws that one line when a shown second changes. A reset forgets the clock, so the next game's first board
doesn't show the last game's time.

Since 2026-12-06 a More time button appears in the row of buttons at the top left (at its end since 2026-12-08), for the
player whose own clock is running and shows 0:20 or less (their turn, or the 30 seconds of an OK or a
Resolve). It opens a small list of +1, +2 and +3 minutes; a pick asks the bridge, which runs the vote and says the result
in chat. The vote uses the same pop-up ("Blue asks for 2 more minutes", with "Give 2 min" and "No"), and the phase bar
says +2 MIN? meanwhile. The button hides again when the clock is stopped, above 0:20, paused, out of time, while the turn clock is held for the stack (after your own Resolve, 30 seconds and a little more for each new thing on the stack; the bridge gives no more time there, so since 2026-12-09 the button stays hidden), or while a
vote on time is open. On the same day the whole row (Choices, Graveyards, Undo, Settings, Log, Auto-resolve, More time,
Fix and Taxes) moved 26 pixels lower, so it no longer runs into the turn bar or the name plate and Scoop button above
it, and the Taxes button now sits right beside Fix instead of a gap further right.

Since 2026-12-08 Auto-resolve, Fix... and Taxes are part of the same row as the tabs, right after Log, so when Undo is
hidden (no restore points yet) they all slide left with no gap. More time, being one button shared by every player,
can't sit inside each player's own row, so it now appears just past the end of the row, after Taxes.

Since 2026-12-09 the Auto-resolve list opens right under the Auto-resolve button whether Undo is showing or not. Before,
it always opened at the same spot, which was only right while Undo was hidden; for most of a game (once Undo shows) it
opened about 60 pixels to the left of the button. The table now works out where the button really is, from which
buttons before it are showing and how wide each is, and moves the list there, even while the list is open and Undo
appears or disappears.

## Scryfall pictures on the table (2026-12-09 check)

Scryfall now turns away picture requests that come from Tabletop Simulator itself, so any card whose picture points
straight at Scryfall would show up blank. A check on 2026-12-09 looked through every object of the tables the deploy
builds (4-player and 6-player), including what is inside bags and saved inside scripts: none of them points straight
at Scryfall any more. The dungeon and plane cards of the original table already take their token pictures from the
same picture site the rest of the table uses, and the engine table removes those cards anyway. The engine's own
pop-up pictures go through a picture proxy that fetches from Scryfall on its own, which still works. A test now fails
by name if a straight Scryfall picture link ever appears in a built table.

## Companion update note (2026-12-06)

When the bridge says the MTG Companion has an update waiting (only ever between games), the table shows that one line
to its host alone, in the table's usual gold, with the release's short "what's new" lines under it in the host's chat.
The table looks up who the host is itself, so a host who is only watching is told too; other players never see it.

## Bracket labels for Moxfield and Archidekt decks (2026-12-08, tools/bracket-links.lua)

The label beside the commander zones used to come only from DeckCheck. A deck imported from a Moxfield or Archidekt
link now gets one too, in the same place and at the same times. It shows the bracket the deck's owner set on that
site, for example "Bracket 3 (Archidekt)". Moxfield also works out its own estimate, so its label can say "Bracket 3,
Moxfield estimates 4" when the two differ, or "Bracket 4 (Moxfield estimate)" when the owner set none. An Archidekt
deck with no bracket says "No bracket set (Archidekt)". If the owner told Moxfield to ignore brackets, nothing shows.
A deck carrying both kinds of note shows DeckCheck's label, worded as before. Hovering the label says which site the
bracket came from. The table itself never guesses a bracket; since 2026-12-09 the host's bridge adds its own from the card list of a READY deck, "| PC 3" after the site's label or "PC 3" alone (see "PC bracket" below).

## PC bracket beside the commander (2026-12-09)

Once a player's Commander deck is READY, the label beside their commander zones gains the bracket the host's PC worked
out from the card list, after the website's: "Bracket 3 (Moxfield) | PC 3", "Bracket 3 | Threat 54 (32-51) | PC 4 !",
or "PC 3" alone for a deck with no website note. The table doesn't work anything out itself: the bridge sends the short
text and the reasons with its answer to READY. A "!" means the website's number is below what the cards allow, or 2 or
more away. Hovering the label shows the website's words, then the reasons, warnings starting with "!".
`mtg bracket` in chat tells the player who typed it the same, for every READY deck. When a deck stops being READY, or
the bridge has no bracket data, only the website's label is left (and nothing at all for a deck with no note).

## Counter watcher and the giant numbers (2026-12-12, 2026-12-13)

Twice the original table's life counters, commander damage trackers and tax labels were drawn as huge glowing
numbers on one player's screen, and a restart cleared it. Nothing in the table's code resizes them. While engine mode
is on, the table looks at each of them every 5 seconds: if one has changed size, tilt or the size of its buttons since
it first looked at it, it writes that to the table log and puts the size back. So that a quiet log can be trusted, the
first look after each game starts writes one line saying how many counters it is watching (and naming any that are
missing or have no buttons yet), and a look that fails says so once. The host can type `mtg counters` at any time to
list how each counter looks right now, in the chat and the table log.

The one oddity the three kinds shared was their text colours: their scripts gave an alpha (how solid a colour is) of
up to 100 where TTS expects 0 to 1. Other pieces had the same (the piMenu, the Table Instructions tile, an importer,
the table's own buttons) and were never reported glowing. The build now puts every one of them in range, reading 100
as fully solid, 50 as half and 2 as fully solid, and the deploy now also puts them right in the installed save, which
it never did before: until now the fix only existed in the built copy. A check fails the build or the deploy if any
script in either still has one, or if a counter's size differs from the Workshop table's.

## Saved games continued (2026-12-13)

When the bridge has a saved game it can continue exactly (one a crash stopped), each player of that game sees
"Continue the saved game from turn N?" with Continue and New game buttons; other seated players see one line saying
the players are voting. Pressing a button hides it until the bridge sends the vote as it now stands. Typing
`mtg continue` counts as pressing Continue. The host can also type `mtg saves` (the list, and why a game isn't
offered), `mtg discard` (put it aside) and `mtg saves retry <id>`. While the game is being rebuilt every seated
player sees "Restoring the saved game... turn 7 (812/2210)", then "Restored: turn 15", or the reason it couldn't be
continued for 15 seconds. A restored game appears in one jump, with none of the effects a normal game start plays.
