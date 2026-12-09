# tools/bracket-links.lua and tools/bracket-links-import.lua, in plain English

Commander decks are sorted into power "brackets" from 1 (casual) to 5 (as strong as it gets). Moxfield and Archidekt,
two deck-building websites, let a deck's owner pick the deck's bracket, and Moxfield also works out its own estimate.
These two files bring that number onto the table when someone imports a deck from one of those sites with the Card
Importer. The technical notes are in the comments in the Lua and in docs/bracket-links-spec.md.

`tools/bracket-links-import.lua` is the part that talks to the websites. For a Moxfield link the importer now asks
Moxfield's newer address for the deck, which sends the cards and the brackets in one answer, so it still makes just
one request. If that newer address fails for any reason, the importer quietly falls back to the older one it always
used: the deck still arrives, only without a bracket. For an Archidekt link the importer already asked for a short
summary of the deck to get its name; the bracket is in that same summary, so nothing new is asked. The 6-player
table has an older importer that never asked for the summary, so there it is asked for first, and then the card list
as before; if the summary doesn't come, the deck still does.

`tools/bracket-links.lua` is the part that only works with text, never with the internet. It reads the id out of a
Moxfield link, turns each website's answer into one short note line such as `[bracket] src=archidekt id=123
bracket=3`, writes that line into the deck's hidden notes, reads it back later, and turns it into the words beside the
commander: "Bracket 3 (Archidekt)", "Bracket 3, Moxfield estimates 4", "No bracket set (Archidekt)", and so on. If a
Moxfield deck's owner chose to ignore brackets, it shows nothing. A deck that also has a DeckCheck note shows
DeckCheck's label instead. Ids are checked letter by letter before they are used, so a strange link can't sneak
anything into the request or the note.

Neither website is connected with this project; their deck addresses are used read-only, and nothing from them is kept
but the one bracket line in the deck's notes.

Since 2026-12-09 the same file also reads the website's bracket out of a deck's note so the table can send it to the
bridge with the deck, and puts the bridge's own "PC" bracket after the website's label ("Bracket 3 (Moxfield) | PC 3").
Anything that isn't plain English letters, digits or punctuation is shown as "?", because the real table can't draw it.
