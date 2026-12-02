# Custom bans spec: a house ban list typed on the table, kept in the Notebook

Status: written 2026-12-01 from the owner's request; being built.

## What the owner wants (2026-12-01, their words condensed)

- A button on the table for **custom bans**. It works **through the Notebook**, with **a search bar**, and/or a
  **link to the card** so the engine knows exactly which card is meant.
- Ban categories: **mana colours**, **cards**, **keywords**, **any text that matches something typed**.
- Text example: typing `that many` gives a **choice**: ban every card that says "that many", **or** a list of the
  matching cards pops up and the host picks any or all of them for the banned list.

## Decisions taken here (defaults; say so in the report, owner may change)

1. **Custom bans apply in every format**, Casual ones included, on top of the format's own list. They are house rules.
   The "Banned cards: Allowed" switch does not lift them (it is about the format's list). An empty list = no custom bans.
2. **Only the host** (host, admin or promoted, as every setup switch) changes them. Anyone can read the Notebook tab.
3. **Kept by the bridge** in a file (`bridge/custom-bans.json`, git-ignored; it is the owner's house list), so a
   table reload or a bridge restart keeps them. Not in the TTS save. A file that can't be read as a rules list is
   copied to `custom-bans.json.broken` before anything saves over it (if that fails, nothing is saved that run), and
   the next host to change something is told; a BOM and a bare array of rules are read.
4. **Colour = colour identity** (Commander's meaning): banning Blue bans every card with U in its colour identity,
   hybrid and blue activation costs included, and any commander with blue. `colorless` bans cards with an empty
   identity (lands like Wastes, artifacts) — offered, but only when typed explicitly.
5. **Text match** = case-insensitive substring of the card's oracle text (all faces) **or** type line, whitespace
   collapsed. `that many` matches "that many", "That many". A text rule also bans cards printed later.
6. **Keyword** = Scryfall's `keywords` array (Flying, Cascade, Storm, Landfall, Ward, ...), case-insensitive whole value.
7. Human seats only. AI preset decks are not checked against custom bans (they are fixed lists the host can't fix).
8. A change of the custom bans clears every READY between games (as a format change does); mid-game it is "for the
   next game".

## How the host uses it

### The search bar
- On the setup tile, beside the Banned list button (east strip, a new spot `spots.custombans` in
  `tools/table-profile.js`, both tables), an **object input** (`tile.createInput`) labelled "Ban search" and a
  **Custom bans** button under it (`Custom bans\n3 rules`).
- Hidden during a game, as the other setup buttons.
- The host types into the box: a card name, a Scryfall link, `colour: blue`, `keyword: cascade`, or any text. When
  the box loses focus (Enter or a click away: TTS calls the input function with `selected == false`), the table sends
  the text as a search. Typing in it by a non-host: "Only the host can change custom bans." and the box is cleared.
- Typed alternative: `mtg ban <text>` (host) does the same; `mtg bans` shows the count and points at the Notebook.

### The Notebook tab "Custom bans"
Written by the table from the body the bridge sends. Example after searching `that many`:

```
Custom bans (house rules, every format): 3 rules, 41 cards. Host only.
Search with the box on the setup tile (or: mtg ban <text>). To pick from a list, change [ ] to [x], then press
the Custom bans button. To lift a ban, change its [x] to [ ] (or delete the line) and press the button.
You can also write new lines under "Add:" and press the button:
  a card name or a Scryfall link | colour: blue | keyword: flying | text: that many

Add:


Banned now:
[x] Card: Sol Ring
[x] Colour: Blue (every card with blue in its colour identity)
[x] Text: "that many" (38 cards today, and any printed later)

Search "that many": 38 cards. Tick what to ban, then press Custom bans:
[ ] ALL: every card whose text says "that many" (also cards printed later)
[ ] Abhorrent Overlord
[ ] ...
```

- **Pressing Custom bans** (host): the table reads the tab's body (`Notes.getNotebookTabs`, found by title) and sends it.
  The bridge reads it:
  - every `Banned now` line still `[x]` stays; one turned `[ ]` or deleted is lifted;
  - every `[x]` in the search section is added (`ALL` adds the text rule, a name adds that card, a `Colour:` /
    `Keyword:` option adds that rule);
  - every non-empty line under `Add:` is resolved as a search would be: an exact card name or a link is added at
    once; anything ambiguous becomes a new search section;
  - then the bridge sends the new body back and the table rewrites the tab. A non-host pressing it gets the count
    and the Notebook pointer only.
- Anyone pressing it when the tab is missing or empty just gets it written.

### What a search finds (the bridge decides)
In order, for the typed text `q`:
1. **A link**: `scryfall.com/card/<set>/<number>/...` → the card (Scryfall API `/cards/<set>/<number>`, else the
   slug matched against names). Also `scryfall.com/search?q=` is not supported (said so). Other sites' links
   (Moxfield, DeckCheck, Archidekt card pages): the last path part as a slug, matched against names; not found → said.
   Added at once.
2. **`colour:` / `color:` prefix**: white, blue, black, red, green, colorless (and W U B R G C) → that rule, added at once.
3. **`keyword:` prefix** → that keyword rule if any card has it, added at once; unknown keyword → said, nothing added.
4. **`text:` prefix** → a search section for that text (always the choice: ALL or the list).
5. **`card:` prefix or plain text equal to a card's name** (the bridge's name normalisation, front faces and split
   halves count) → that card, added at once.
6. **Anything else** → a search section: `ALL` (text rule), then `Colour:` if `q` is a colour word, `Keyword:` if `q`
   is a keyword, then the cards whose **name** contains `q`, then the cards whose **text** contains `q`,
   alphabetical, at most 150 listed ("... and 212 more: narrow the search, or take ALL"). No match at all → said.

### The deck check
At READY, after the format's checks, every human seat's deck (commanders, main, and in 60-card formats the sideboard)
is matched against the rules. Problems line (one, names grouped by rule):
`custom bans (house rules): Sol Ring; blue in colour identity: Rhystic Study, Counterspell; says "that many": Abhorrent Overlord`
It makes the seat red (FIX DECK) like any other problem. `readyDecks[c].rules` includes a hash of the custom bans, so
a deck checked under older custom bans can't start ("press READY again"). A change re-checks the ready decks between
games, as a ban-list refresh does (§6.3 of format-banlist-spec.md).

## Data the bridge needs

The legality cache (`tmp/legality-cache.json`) has names, per-format status and colour identity but no text. The
legality worker already streams Scryfall's `oracle_cards`; it also writes **`tmp/card-text.json`**:
`{ updatedAt, cards: { <normName>: { n: display name, t: type line, o: oracle text (faces joined by "\n//\n"),
k: [keywords], ci: "WU" } } }` (front face / split names as the legality cache keys them). ~8-10 MB. Loaded lazily the
first time a search or a custom-ban check needs it. If it doesn't exist yet (first run after this ships) a search says
"the card text isn't downloaded yet; it is being fetched" and triggers a refresh (force) once. Card-name bans work
without it (names are in the legality cache / `forge-cards.json`).

## Messages

Table → bridge:
- `custombans`: `{ color, host: true|false, body: <the tab's text or "">, search: <text or nil> }`. The table sends
  `host` from `engineChat`'s rule; the bridge refuses changes when `host` is false (answers with the body only).
  Added 2026-12-01 (review): `list`, the hash of the list the table last wrote the tab from (absent before the table
  has written one). When it isn't the bridge's current hash the tab is stale (two presses before the first answer, or
  another host's change): its "Banned now" lines lift and re-add nothing, the host is told, and its search ticks and
  Add: lines still count.
- `hello` gains nothing; the bridge sends `customBans` after hello.

Bridge → table:
- `customBans`: `{ rules: N, cards: M, body: <text>, list: <hash, with rules>, write: false (a non-host's press with a
  tab), said: <one line for the presser or nil>, color, changed: bool }`.
  The table rewrites the "Custom bans" tab (`Notes.editNotebookTab` / `addNotebookTab`, by title, as the Banned list
  tab; with `write: false` only when the tab is missing or empty) and keeps `list` from a tab it wrote, sets the button
  label to `Custom bans\nN rules` (`None` at 0), broadcasts `said` to `color`, and when
  `changed` and no game is running clears every READY and broadcasts to all:
  "[MTG] Host changed the custom bans: N rules (see the Notebook, tab 'Custom bans'). Everyone presses READY again."

## Lua constraints (format-banlist-spec.md §6.4 applies)
No new main-chunk locals (the renderer is near 200); no bare `local x` in for-in loops; plain `find(s, x, 1, true)`
only; no WebRequest; no screen UI (object input + object button on the tile only; `tests/test_ui_budget.js` unchanged);
tile buttons/inputs follow `setupButton`/`tileTurn` placement; raise `engineSetupIntact`'s expected count for the new
button (and check the input is there too); the redraw signature includes the custom-bans label. Global only: no
object scripts, so no wiping push. The fake TTS (`tests/lua/tts-sim.lua`) must learn `createInput`, `getInputs`,
`clearInputs`, `editInput` (and record them as fx), so the table tests can type into the box.

## Tests (project style; each new check broken once by a mutation and failing by name)
- Bridge: parse/resolve unit tests (links, prefixes, exact name, ambiguous → section, ALL, ticking, unticking,
  deleting, Add lines, cap at 150, non-host refused), deck check problem line per rule kind, rules hash makes an old
  READY stale, persistence file round trip, missing card-text path. Golden cases in `tests/golden/bridge-cases.js`.
- Table: input → `custombans` message with search; non-host typing refused; button → body read from the Notebook and
  sent; `customBans` → tab written, label, READY cleared and broadcast; hidden during a game; intact count.
- Live check with the real engine is not needed (no engine change); a live TTS look at the box and the tab is.
