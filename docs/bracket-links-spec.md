# Moxfield and Archidekt links: the deck's bracket beside the commander

Status 2026-12-08: built and tested on the fake TTS only (tests/test_bracket_links.js, tests/test_table_deckcheck.js).
Not yet seen on the real table.

## What the owner wants

A deck imported through the table's Card Importer from a Moxfield or Archidekt link shows its Commander bracket
beside the commander zones, in the same place and at the same time as a DeckCheck deck's label
([deckcheck-spec.md](deckcheck-spec.md)): engine mode on, no game running.

## The endpoints (checked live with curl, 2026-12-08)

Neither site is affiliated with this project. Both endpoints are unofficial (no published API), read-only, no key.

- **Archidekt** `GET https://archidekt.com/api/decks/<id>/small/`, which the importer already asks for the deck's name:
  `edhBracket` is 1 to 5, set by the deck's owner, or `null` when they set none. No new request.
- **Moxfield** v2 (`https://api2.moxfield.com/v2/decks/all/<publicId>/`, what the importer used) has no bracket
  fields. v3 `https://api2.moxfield.com/v3/decks/all/<publicId>` has the same cards and:
  - `userBracket`: the owner's bracket, missing when they set none;
  - `autoBracket`: Moxfield's own estimate;
  - `bracket`: `userBracket` when set, else `autoBracket` (seen on 12 public decks: 9 with `userBracket`, all
    `bracket == userBracket`; 3 without, all `bracket == autoBracket`);
  - `ignoreBrackets`: true when the owner turned brackets off for the deck.

  v3's cards: `boards.<board>.cards`, an object keyed by an id, each `{ quantity, card: { scryfall_id, name, ... } }`
  (v2 has `<board>` directly). Same card counts as v2 on the deck checked; same size (about 450-490 KB).
  A bad id answers 404 with a JSON problem body.

## Import

- **Moxfield** (tools/bracket-links-import.lua): the importer now reads v3 instead of v2, **one request per import**
  as before. make-engine-copy.js renames the importer's own reader to `fetchMoxfieldDeckV2` and appends a new
  `fetchMoxfieldDeck`. It takes the id from the link (`bracketLinkMoxfieldId`: after `moxfield.com/decks/`, cut at
  `/ ? # space >`, letters, digits, `_` and `-` only, up to 64 long), asks v3 with the importer's own headers
  (its User-Agent, `Accept: application/json`, Moxfield's Referer), spawns the commanders, companions and mainboard
  (`bracketLinkMoxfieldEntries`; side and maybe boards left out, as v2) through the importer's `spawnDeckEntries`,
  and puts the tag in the deck's GM notes. **A bracket can never cost the import**: a link it can't read, a v3
  answer that fails, isn't JSON, has no boards, no cards in them or more than 250 cards goes to `fetchMoxfieldDeckV2`, the
  importer's own reader, unchanged (its own error words; no tag, so no label).
- **Archidekt**, Card Importer 6.6 (the 4-player table's): one line patched into the importer's `/small/` callback:
  `qTbl.gmNotes = bracketLinkArchidektNotes(deckId, small)`. No new request.
- **Archidekt**, Card Importer 6.4 (the 6-player table's), which never asks `/small/`: its `/cards/` request is
  wrapped in `bracketLinkArchidektFirst(deckId, qTbl, go)`, which asks `/small/` first, sets the tag and then runs
  the importer's own `/cards/` request unchanged: one more small request per Archidekt import there, in series (the
  deck can't spawn before its notes are known). make-engine-copy.js patches both ends of that request; it adds the
  bracket code only to an importer with 6.6's line or both of 6.4's ends, never half of either.
- Either way, when `/small/` fails (or times out after WebGetSSL's 15 s) there is no tag (no label) and the deck
  spawns as before.
- The spawned deck carries `qTbl.gmNotes` through the same patch DeckCheck uses ("a spawned deck keeps the import's
  GM notes").

## The tag (GM notes)

One line, the first `[bracket]` line in the notes wins, other lines are ignored:

| Case | Tag | Label |
|---|---|---|
| Moxfield, owner's 3, estimate 3 | `[bracket] src=moxfield id=<id> bracket=3 auto=3` | `Bracket 3 (Moxfield)` |
| Moxfield, owner's 3, estimate 4 | `[bracket] src=moxfield id=<id> bracket=3 auto=4` | `Bracket 3, Moxfield estimates 4` |
| Moxfield, no owner's bracket | `[bracket] src=moxfield id=<id> auto=4` | `Bracket 4 (Moxfield estimate)` |
| Moxfield, neither | `[bracket] src=moxfield id=<id>` | `No bracket set (Moxfield)` |
| Moxfield, brackets turned off | `[bracket] src=moxfield id=<id> ignore=1` | none |
| Archidekt, set | `[bracket] src=archidekt id=<n> bracket=3` | `Bracket 3 (Archidekt)` |
| Archidekt, null | `[bracket] src=archidekt id=<n>` | `No bracket set (Archidekt)` |

- Brackets are whole numbers 1 to 5; anything else reads as missing. Ids are checked like DeckCheck's
  (`deckcheckIdOk`) before they go into a URL or a tag, so a tag can't break a line.
- When v3 has no `userBracket` field but `bracket` differs from `autoBracket`, `bracket` is taken as the owner's
  (should Moxfield ever drop `userBracket`). JSON `null` reads as missing in TTS, so `userBracket: null` counts the same.
- Labels are ASCII only (real TTS reads a Lua string a byte to a letter). The longest, `Bracket 3, Moxfield estimates
  4`, is 31 letters, about DeckCheck's longest; the font shrinks to fit as for DeckCheck.

## The label beside the commander

tools/engine-renderer.lua `engineDeckCheckLabels` reads each seated player's library-spot deck with `deckLinkLabel`
(tools/bracket-links.lua): a DeckCheck tag first, with DeckCheck's label unchanged, else a bracket tag. Same spot,
same show/hide rules as DeckCheck's. Its hover text names the site (`bracketLinkTooltip`). Nothing is estimated on the
table: no tag, no label. Since 2026-12-09 a READY deck also gets the host PC's bracket after it (`Bracket 3 (Moxfield)
| PC 3`, or `PC 3` alone with no tag), worked out by the bridge and sent in its deck report
([bracket-engine-spec.md](bracket-engine-spec.md) §5); `deckLinkSite` sends the site's number with the deck for the
comparison. tools/bracket-links.lua is appended to Global after tools/deckcheck.lua; it adds functions
and global constants only, no main-chunk locals (Global is near Lua's 200-local limit).

## rikrassen's importer: not done

rikrassen's server reads Moxfield and Archidekt links itself. The tag would need a second request from the table to
the deck site before posting to the server (DeckCheck links already work this way, tools/deckcheck-rik.lua). For
Archidekt that's a small request; for Moxfield it is the whole deck again (v3 is the only source of the bracket, about
half a megabyte decoded in TTS), on top of the server's own download. Left out; the Card Importer is the way to get
the bracket for these two sites.

Both tables' Card Importers get it (tests/test_table_deckcheck.js builds the 6-player copy from the host's own
Workshop file when it is there and runs both importers).

## Tests

- tests/test_bracket_links.js (headless, 83 checks): link ids, both answers to info, tag, read-back, label, tooltip,
  `deckLinkLabel` precedence, v3 entries, MoonSharp rules (no goto, no main-chunk locals, plain finds, no bare local
  in a for-in body).
- tests/test_table_deckcheck.js section 1b (the importer on the fake TTS) and the "bracket label" run (Global).
- Every answer is hand-made; field names as the live endpoints gave them on 2026-12-08. No recorded data in the repo.
