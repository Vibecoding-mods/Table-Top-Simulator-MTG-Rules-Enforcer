# The local bracket calculator in plain English

Technical notes: [docs/bracket-engine-spec.md](../bracket-engine-spec.md), and the header comments of
`bridge/bracket-engine.js` and `bridge/bracket-data.js`.

## What it does

Commander decks are sorted into five "brackets", Wizards' power scale. Since Wizards' update of 14 December 2026 they
are called 1 Exhibition, 2 Battlecruiser, 3 Clash, 4 High Power and 5 Unlimited. This calculator reads a deck's card
list on the host's PC and says which bracket the cards put it in, and why, in a millisecond or two. It doesn't need
DeckCheck or any website while it runs.

It checks the things Wizards' rules name:

- **Game Changers**, Wizards' list of the 59 strongest cards, sorted into five kinds (disruption, tutors, resource
  advantage, fast mana that stays on the table, combo pieces; the reason names each card's kind). None allows
  bracket 1 or 2. One to three means at least 3, four to six means 4, seven or more means 5.
- **Fast mana that stays on the table** (Mana Vault, Mox Diamond, Ancient Tomb and nine more, never Sol Ring): even one
  means at least 4, and more than three means 5.
- **Mass land denial**, cards like Armageddon: bracket 5 only.
- **Extra turns**: brackets 1 to 3 allow one extra turn a game, not repeated. So one extra-turn card doesn't change
  anything. Two or more mean 4. So does a single extra-turn spell when the deck can bring it back: one card that replays
  spells every turn (Arcane Bombardment, for example), or two or more cards that copy or recast spells (Reiterate,
  Snapcaster Mage and the like). The reason names every card involved. A card that gives extra turns again and again
  on its own (Sage of Hours, Time Vault) is 4 by itself. A vote like Expropriate counts as the deck's own extra turn,
  because its caster can always vote for it. A gift of an extra turn to an opponent doesn't count at all, and nor does
  a planeswalker whose only extra turn is its hard-to-reach ultimate (Ral Zarek).
- **Two-card combos**, two cards that together win, lock the table or go infinite: 4, however much mana they need.
  Combos that need a particular commander only count when that card really is the commander.
- **Banned cards**: the deck isn't Commander-legal; it also says what bracket it would be without them.

The combo rules start from a copy of the free, open-source formula from Commander Spellbook, the big community combo
site (they kindly publish their code under the MIT licence); Wizards' newer rules sit on top of it.

## What it can't do

- Bracket 1 versus 2 is about intent and theme, so a deck with nothing flagged reads "2 or lower".
- Bracket 5 now comes from the card list: a deck reads 5 only when it breaks one of bracket 4's limits. A deck within
  every limit reads 4 at most, however its owner means to play it.
- About one combo in twenty is described by a kind of card ("any clone") rather than by names. Those are skipped for
  now, so the calculator can miss them, but it never invents one.
- It doesn't judge how good the deck is beyond these rules. A strong deck with no flagged cards still reads 2.
- It is different from DeckCheck: DeckCheck asks an AI to grade the deck, which takes a minute and can change between
  scans. This one follows fixed rules, always gives the same answer, and lists every reason.

## Where the data comes from

Once a day at most, the host's PC downloads three free files: Scryfall's card list (names, the Game Changer mark and
Commander legality), Scryfall's community card tags (land denial, extra turns, tutors) and Commander Spellbook's combo
list. It squeezes them into one 10 MB file in the host's own app-data folder, never in this project's files. If a
download fails, the last good file is kept. A refresh takes about 20 seconds. When this calculator's rules change, the
next look downloads at once instead of waiting for the day to pass.

Wizards' Game Changer changes of 14 December 2026 (ten added, four removed, Griselbrand and Sylvan Primordial no longer
banned) are also written into the calculator itself, for data downloaded before Scryfall had them. That fix applies
only where Scryfall still disagrees and switches itself off for good the first time Scryfall agrees. Each refresh
also says how many Game Changers it found, and warns if it isn't Wizards' 59.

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
is normal: the site may judge power or intent that these rules don't, so that isn't flagged. A site's 4 is also
accepted for a deck the PC calls 5: tags set before Wizards' update used 4 for both.

The bridge downloads the data when it starts and then once a day, never while a game is being played (a download a
game starts during is stopped and tried again later). Until the first download has finished there is simply no PC
bracket. Duel Commander, Pauper Commander, PreDH and the 60-card formats get none: brackets are about multiplayer
Commander.

## By hand

`node tools/bracket-check.js --refresh` downloads the data. `node tools/bracket-check.js decks/kykar_winds_fury.json`
(or a pasted list) prints the bracket and the reasons.
