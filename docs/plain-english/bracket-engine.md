# The local bracket calculator in plain English

Technical notes: [docs/bracket-engine-spec.md](../bracket-engine-spec.md), and the header comments of
`bridge/bracket-engine.js` and `bridge/bracket-data.js`.

## What it does

Commander decks are sorted into five "brackets", Wizards' power scale: 1 Exhibition, 2 Core, 3 Upgraded, 4 Optimized,
5 cEDH. This calculator reads a deck's card list on the host's PC and says which bracket the cards put it in, and why,
in a millisecond or two. It doesn't need DeckCheck or any website while it runs.

It checks the things Wizards' rules name:

- **Game Changers**, Wizards' list of the 53 strongest cards: none allows bracket 1 or 2, one to three means at least
  3, four or more means 4.
- **Mass land denial**, cards like Armageddon: bracket 4.
- **Extra turns** (the table's own rules): any number of one-off extra-turn cards keeps a deck out of bracket 1, but
  never pushes it higher on their own. Cards whose extra turn goes to someone else, like a gift to an opponent or a
  vote the opponents decide, don't count as the deck's at all; they are listed for information. If the deck also has
  a card that replays spells every turn (Arcane Bombardment, for example), the extra turns could chain: that makes it
  at least 3 and shows a warning naming both cards. Only a true never-ending extra-turn combo makes it 4.
- **Two-card combos**, two cards that together win or go infinite: at least 3, and 4 when they cost little mana.
  Combos that need a particular commander only count when that card really is the commander.
- **Banned cards**: the deck isn't Commander-legal; it also says what bracket it would be without them.

The combo rules are a copy of the free, open-source formula from Commander Spellbook, the big community combo site, so
the answer matches theirs for the same list (they kindly publish their code under the MIT licence).

## What it can't do

- It never says 5. Whether a deck is cEDH is about how its owner means to play it, so a 4 reads "4 (5 is intent)".
- Bracket 1 versus 2 is also about intent and theme, so a deck with nothing flagged reads "2 or lower".
- About one combo in twenty is described by a kind of card ("any clone") rather than by names. Those are skipped for
  now, so the calculator can miss them, but it never invents one.
- It doesn't judge how good the deck is beyond these rules. A strong deck with no flagged cards still reads 2.
- It is different from DeckCheck: DeckCheck asks an AI to grade the deck, which takes a minute and can change between
  scans. This one follows fixed rules, always gives the same answer, and lists every reason.

## Where the data comes from

Once a day at most, the host's PC downloads three free files: Scryfall's card list (names, the Game Changer mark and
Commander legality), Scryfall's community card tags (land denial, extra turns, tutors) and Commander Spellbook's combo
list. It squeezes them into one 10 MB file in the host's own app-data folder, never in this project's files. If a
download fails, the last good file is kept. A refresh takes about 20 seconds.

Each refresh also checks that our copy of Commander Spellbook's formula still gives the same answers as Spellbook does
on its own combos. If more than 1 in 200 disagree, Spellbook has probably changed its rules, and the refresh writes a
warning so we know to update our copy. A small tool, `tools/spellbook-upstream-check.js`, lists any changes to
Spellbook's code since we last looked.

## On the table

When a player presses READY and their Commander deck passes the check, the host's bridge works out the deck's bracket
(a few thousandths of a second at most) and the table shows it beside the commander until the game starts, after the bracket the deck's site gave
it: "Bracket 3 (Moxfield) | PC 3", or "PC 3" alone for a deck imported some other way. "PC" means the host's PC worked
it out. The ready message in chat says it too, with the main reason, and pointing at the label (or typing
`mtg bracket`) lists every reason; warnings start with "!".

If the site's number is lower than the cards allow (say Moxfield says 2 but the deck has four Game Changers), or the
two are 2 or more apart, the label gets a "!" and the chat says so once, to everyone. A site number one above the PC's
is normal: the site may judge power or intent that these rules don't, so that isn't flagged.

The bridge downloads the data when it starts and then once a day, never while a game is being played (a download a
game starts during is stopped and tried again later). Until the first download has finished there is simply no PC
bracket. Duel Commander, Pauper Commander, PreDH and the 60-card formats get none: brackets are about multiplayer
Commander.

## By hand

`node tools/bracket-check.js --refresh` downloads the data. `node tools/bracket-check.js decks/kykar_winds_fury.json`
(or a pasted list) prints the bracket and the reasons.
