# Local Commander bracket engine

Plain English: [docs/plain-english/bracket-engine.md](plain-english/bracket-engine.md).

A Commander bracket calculated on the host's PC from the deck's card names, with the reasons, in about a millisecond per
deck. Phase 1: the data, the engine, a CLI and tests. Phase 2 (§5, built 2026-12-09, tested on the fake TTS only): the
bridge calls it at "mtg ready" and the table shows it beside the DeckCheck/site bracket.

| File | What |
|---|---|
| `bridge/bracket-data.js` | Downloads the three data files, compacts them into one local index, refreshes it once a day |
| `bridge/bracket-engine.js` | `estimate(deck, index)`: pure; the Commander Spellbook ladder plus WotC's card rules; `parseDeckText` |
| `tools/bracket-check.js` | CLI: `node tools/bracket-check.js <deck file or list>` and `--refresh [--force]` |
| `tests/test_bracket_engine.js` | Hand-made index and bulk files; every rule on both sides; relations; refresh rules; optional live part |
| `tools/mutate-bracket-engine.js` | Break-it run: mutations on copies, caught/escaped table, sha256 restore check |
| `tools/mutate-bracket-local.js` | Phase 2 break-it run: bracket-local/worker/bridge wiring, bracket-links.lua and the built table's Global, on copies |
| `bridge/bracket-local.js` | Phase 2: the PC bracket of a readied deck (label part, hover text, ready line, the site comparison), the refresh schedule |
| `bridge/bracket-worker.js` | Phase 2: `refresh()` in a `worker_threads` worker |
| `tests/test_bracket_local.js` | Phase 2: the label/flag rules, the refresh schedule and worker, the bridge's "mtg ready" wiring |

## 1. What it checks

`estimate({ cards, commanders }, index)` returns

```
{ bracket: 2|3|4|null, orLower, cedhByIntent, label, floor, tag, spellbookTag, spellbookBracket, officialFloor,
  bracketIfLegal?, reasons: [{ kind, cards, detail, bracket, info?, warning?, comboId? }], comboCount, dataDate, unknownCards }
```

- `cards`: names, or `{ name, count }`. Front faces, back faces, split halves, `Fire/Ice`, `Fire /// Ice`, accents,
  `Æ` and curly apostrophes all resolve to the card. Unknown names are listed (`unknownCards`), never guessed.
- `commanders`: an array (an empty one means no commander), or `null` for "unknown" (Spellbook's `unknownCommanders`).
  A commander also listed among the cards counts once (Spellbook's multiset union).

### 1.1 The Commander Spellbook ladder (ported)

A port of `estimate_bracket` (`backend/spellbook/models/variant.py`) and its view (`views/estimate_bracket.py`) from
[SpaceCowMedia/commander-spellbook-backend](https://github.com/SpaceCowMedia/commander-spellbook-backend) (MIT, read
2026-12-09). First match wins:

| Tag | Official | When |
|---|---|---|
| B Banned | none | any card banned or not legal in Commander |
| R Ruthless | 4 | more than 3 Game Changers; 2+ extra-turn cards; an extra-turn combo; a mass-land-denial card or combo; a "you control all opponents" combo; a fast (speed 4+), relevant, definitely-two-card combo |
| S Spicy | 3 | a fast combo that is relevant and arguably two-card, or borderline and definitely two-card; any lock, skip-turns or "control some opponents" combo |
| P Powerful | 3 | a speed 3+ relevant definitely-two-card combo; any Game Changer |
| O Oddball | 2 | a speed 3+ borderline arguably-two-card combo |
| C Core | 2 | any extra-turn card; a speed 2+ relevant definitely-two-card combo |
| E Exhibition | 1 | everything else |

Per combo, as Spellbook:

- **relevant**: a produced feature has status STANDALONE (`S`); **borderline**: STANDALONE or CONTEXTUAL (`C`).
- **Pieces**: a piece starting in the library doesn't count. With known commanders, a piece that is one of the deck's
  commanders doesn't count; with unknown commanders, a must-be-commander piece doesn't count and a card that could be a
  commander (Spellbook's `Card.is_commander`) is arguable. `arguable` also gets +1 for notable prerequisites and +1 when
  not borderline. **definitely two-card**: sure + arguable <= 2; **arguably**: sure <= 2 and sure + arguable <= 3.
- **Speed** from `manaValueNeeded`: 0 -> 5, <=4 -> 4, <=6 -> 3, <=8 -> 2, else 1; +1 when the figure isn't an accurate
  minimum.
- **Feature flags** by name, Spellbook's own patterns: lock (the name contains "lock"; this also matches "block", a
  Spellbook quirk kept on purpose), skip turns, control all / some opponents, mass land denial, infinite turns (not
  "for an opponent").
- **Combos found**: every public combo (status OK or E) whose named cards are all in the deck in the needed copies. With
  known commanders, a combo needing a must-be-commander card that isn't a commander is left out (`needsCommander` info).

### 1.2 WotC's card rules, as a floor

The letter maps to the official bracket (R 4, S/P 3, O/C 2, E 1). Then WotC's rules (Feb 2025 framework, 2025-10-21
revision, 2026-02-09 Game Changers update; tutors no longer limit a bracket) can only raise it:

| Rule | Floor |
|---|---|
| 1-3 Game Changers / 4+ | 3 / 4 |
| a mass-land-denial card or combo | 4 |
| an infinite extra-turn combo (a Spellbook combo whose result is infinite turns) | 4 |
| an extra-turn instant or sorcery of the deck's own plus a repeat engine (§1.2.1) | 3, with a warning |
| a relevant definitely-two-card combo: fast (speed 4+) / any other speed | 4 / 3 (WotC: no two-card combos in brackets 1-2) |

#### 1.2.1 House rules on extra turns (the table's decision, 2026-12-09)

WotC allows extra-turn cards in low numbers as long as they aren't chained or looped. Spellbook reads "2+ extra-turn
cards" as chaining (R, 4). For the bracket, the engine runs Spellbook's ladder without that rung (`tag`; Spellbook's
own letter is still reported as `spellbookTag`):

- **Someone else's extra turn isn't the deck's.** A Tagger `extra-turn` card whose turn goes to another player is
  flagged `ET_OTHER` at build time from its oracle text: a gift ("Gift an extra turn"), a vote (Expropriate, Plea for
  Power: the opponents decide), or only "that player / target opponent / they take(s)". "Take an extra turn" (an order,
  also after a comma), "you take" and "target player takes" (Time Warp) are the deck's. On 2026-12-09 this marks 6 of 62
  cards: Perch Protection, Emrakul the Promised End, Plea for Power, Timesifter, Expropriate, Eon Frolicker. Listed as
  the info reason `extraTurnsForOthers`; they raise nothing.
- **One-shot extra-turn cards, any number, give 2** (not bracket 1, Spellbook's Core) and never more on their own.
- **Chaining through a repeat engine gives 3 with a warning** (`extraTurnChain`, `warning: true`): an extra-turn
  instant or sorcery of the deck's own, with a permanent that recasts or copies instants and sorceries every turn. The
  engines are a hand-picked list in `bridge/bracket-engine.js` (`CHAIN_ENGINES`): Arcane Bombardment, Narset
  Enlightened Exile, Kess Dissident Mage, Lier Disciple of the Drowned, Lithoform Engine, Primal Amulet, Swarm
  Intelligence, Riku of Two Reflections, Thousand-Year Storm, Dreadhorde Arcanist. One-shot recasters (Mizzix's
  Mastery, Snapcaster Mage) and extra turns on permanents (Ral Zarek, which a spell copier can't repeat) are not.
- **Only a true infinite extra-turn loop gives 4**: a Spellbook combo whose result is infinite turns (`extraTurnCombo`).

Where the bracket differs from Spellbook's number: a slow two-card combo (Spellbook C, 2) reads 3; 2+ one-shot
extra-turn cards (Spellbook R) read 2 unless something else raises them; an extra-turn chain reads at least 3. The
reasons say so.

### 1.3 Output rules

- **Never Bracket 5**: 4 is labelled `4 (5 is intent)` (`cedhByIntent`). cEDH is a statement of intent, not a card list.
- **1 vs 2 is intent**: a deck the cards allow in bracket 1 (`floor` 1, Spellbook E) reads `bracket: 2, orLower: true`,
  label `2 or lower`. A deck with a Core trigger (one extra-turn card, an Oddball combo) reads plain `2`.
- **Banned**: `bracket: null`, label `not Commander-legal`, plus `bracketIfLegal` (what the rest of the cards give).
- **Reasons**: one per trigger kind, with the cards: `banned`, `notLegal`, `gameChanger`, `massLandDenial`,
  `extraTurns`, `extraTurnChain` (a warning), `twoCardCombo`, `massLandDenialCombo`, `extraTurnCombo`,
  `controlOpponentsCombo`, `lockCombo`, `skipTurnsCombo`, `combo`; combos list their results ("Infinite colored mana")
  and mana value needed, at most 12 then `moreCombos`. Info lines that never raise: `extraTurnsForOthers`, `tutors`,
  `needsCommander`, `unknownCards`.

## 2. Data sources, terms, refresh

| Source | File | Used for | Terms |
|---|---|---|---|
| Scryfall Oracle Cards | `api.scryfall.com/bulk-data/oracle-cards` -> `.jsonl.gz` (26 MB) | names and faces, `game_changer`, `legalities.commander`, commander eligibility | [Scryfall API](https://scryfall.com/docs/api): free, not paywalled, User-Agent and Accept on every request, bulk files instead of per-card calls |
| Scryfall Oracle Tags | `api.scryfall.com/bulk-data/oracle-tags` -> `.jsonl.gz` (6 MB) | `mass-land-denial`, `extra-turn`, `tutor` (all rolled up over child tags; tutor minus `tutor-land` and `seek`, mana value <= 3, as Spellbook) | same; the tags are Scryfall Tagger's community data |
| Commander Spellbook | `json.commanderspellbook.com/variants.json.gz` (35 MB, 795 MB unpacked) | combos: cards, zones, commander needs, features and their status, `manaValueNeeded`, `notablePrerequisites`, `bracketTag` | code MIT; **no explicit licence or terms found for the data**: we download it on the host's PC and never redistribute it |

- **Where**: `%APPDATA%\MTG-TTS\bracket-data\bracket-index.json` (`MTG_BRACKET_DATA` or `--dir` overrides). Never in the
  repo. Beside it: `refresh-state.json` (last success/failure) and a `refresh.lock` while a refresh runs.
- **Refresh**: at most once a day after a success; a failure is tried again after an hour; `--force` ignores both. The
  three files are downloaded one after another and streamed (gunzip -> JSON Lines / a hand-written streaming array
  parser: the 795 MB dump never becomes one string). The new index is written to `.tmp` and renamed over the old one;
  any failure, or a download that looks cut short (< 10,000 cards or < 50,000 combos), keeps the last good index.
- **Index**: `{ format, version, builtAt, dataDate (the oldest source's date), sources, counts, cards: {name: flags},
  faces: {face: card}, comboCards: [names], features: [result names], combos: [[id, tag, manaValueNeeded, bits,
  [[cardIdx, qty, pieceBits]...], [featureIdx...]]] }`. All cards are kept (flags 0 for most) so unknown names can be told.
- **A previewed card** (Scryfall `not_legal` before its release date) is not flagged not-legal.
- **Recovered field**: the dump omits `is_mana_needed_an_accurate_minimum`. The dump's `bracketTag` is Spellbook's
  estimate of the combo alone, so the build runs the ported ladder on each combo with the flag true and false and keeps
  the value that reproduces it. This doubles as a check on the port: see §4.
- **Drift check** (added 2026-12-10): every refresh counts the combos whose tag our port can't reproduce. Above 0.5%
  (`PORT_DRIFT_MAX`; 0.02-0.03% on 2026-12-09/10, all card-data differences) Spellbook's rules have probably changed
  under the port: the refresh logs `bracket data: warning: ...`, returns it as `portDrift` and records it in
  `refresh-state.json` (null when fine). The new index is still used. For the code itself,
  `node tools/spellbook-upstream-check.js` lists Spellbook commits to `estimate_bracket.py`, `variant.py` and
  `card.py` since the last one reviewed (exit 1 when there are some). Last reviewed: a4e2ec40a2 (2026-12-10, `id` ->
  `pk` renames only; the 2026-10-27 must-be-commander change is already in the port).

## 3. Limits

- **No intent**: brackets 1 vs 2 and 4 vs 5 are about intent and theme; the engine gives the card floor, never 5.
- **Template combos are skipped** in v1: 7,142 of 131,364 combos (5.4%) need a "template" (a Scryfall query such as
  `otag:clone`, `kw:persist t:creature`, or a curated list with no query). Matching them needs a Scryfall query engine;
  skipping can only miss a trigger (a lower floor), never invent one. Counted in `counts.skippedTemplate`.
- **Card lists are community data**: WotC has no official mass-land-denial or extra-turn list; Scryfall Tagger's are
  used, as Spellbook does. The "early" cut-offs (mana 4/6/8) are Spellbook's choice, not WotC's.
- **Speed is the combo's mana, not the deck's**: no tutor density, fast mana or simulation (that is a different
  question: "how fast does it win", the report's stage 4).
- **Differences from Spellbook's live number**: data timing (our Scryfall vs their card table), template combos, and
  the WotC two-card floor in §1.2.
- **How it differs from DeckCheck**: DeckCheck's bracket and 0-96 threat come from an AI model grading twelve
  benchmarks per scan (a minute, can move a step between scans), with fixed gates on top. This engine is rule-only:
  the same list always gets the same answer, in milliseconds, with every reason named; it does not judge synergy,
  interaction or power beyond the rules.

## 4. Measured (this PC, 2026-12-09, Node 24, 6 logical CPUs)

- Refresh (download + build, three files, one after another): 18-19 s (two runs); peak RSS 344-355 MB; index
  10.2 MB on disk.
- 131,364 variants read; 124,222 kept; 7,142 skipped (templates); 35,749 card names; 53 Game Changers, 112
  mass-land-denial, 62 extra-turn (6 of them for someone else), 83 banned/restricted, 2,998 not legal (Un-cards, digital-only and the like).
- Port check: the ported ladder reproduces the dump's own `bracketTag` for 124,193 of 124,222 combos (99.98%); 1,513
  of them needed the recovered inaccurate-mana flag. The 29 others (28 E -> S, 1 O -> S) involve cards Spellbook's card
  table rates differently from today's Scryfall data (mostly new cards now commander-eligible, so "arguable").
- Index load 250-310 ms; lookup tables built once per index 160 ms; then 1.6 ms per deck (1,000 repo decks);
  RSS 277 MB with the index loaded (heap 104 MB).

## 5. Phase 2: the PC bracket on the table (built 2026-12-09)

Plain English: [docs/plain-english/bracket-engine.md](plain-english/bracket-engine.md), "On the table". Tested on the
fake TTS only (tests/test_table_deckcheck.js "PC bracket"); not yet seen on the real table.

1. **When**: `checkDeck` in `bridge/bridge.js`, once a deck passes "mtg ready" (`readyDecks[color]` set), calls
   `noteBracket` -> `bracket-local.js` `deckBracket({ cards, commanders }, site, color)` with the checked names. Only
   multiplayer Commander: no Format button, Casual Commander or the Commander format (`BRACKET_FORMATS`); Standard,
   Duel/Pauper Commander, PreDH and the 60-card formats get none. The index is the host's file (`loadIndex()` caches it
   by file time); a bridge loaded by a test never reads it (only `start()` enables it; tests pass `configure({ index })`).
   Cost: one `estimate`, ~1-3 ms per deck; the index's first read and lookup tables ~0.4 s, done after each refresh
   look (`warm()`), so the first READY doesn't wait.
2. **Refresh**: `bracketLocal.start({ log, busy })` at bridge start (`require.main` only): a look now and then every
   hour; `refresh()` itself runs at most once a day after a success (an hour after a failure). Each look runs
   `bridge/bracket-worker.js` in a `worker_threads` worker, never while a game runs (`busy`: `game.started` and not `game.over`, as `/state`); a refresh
   still running when a game starts is stopped (checked each second): the worker is terminated and its own lock and
   `.tmp` file removed (a lock with another process id, e.g. `tools/bracket-check.js --refresh`, is left), so the next
   look tries again. A refresh over 15 minutes is stopped the same way. The bridge keeps answering from the last good
   index meanwhile. No index: no PC bracket, silently.
3. **Stored and sent**: `readyDecks[color].bracket = { bracket, label, orLower, floor, top (the first three raising
   reasons, highest first), short, flag, tip }`; the `deckReport` message gains `brackets: { [color]: { short, tip,
   flag } }` for the READY decks that have one (no key at all without the data, so the message is as before). The
   ready chat line (to the player) gains a line: `PC bracket 3: 2 Game Changers (bracket 3 allows up to 3): Rhystic
   Study, Cyclonic Rift. (mtg bracket: every reason)`; `PC bracket 2 or lower (nothing in the list raises it).`; a
   banned card: `PC bracket: not Commander-legal: 1 card banned in Commander: Mana Crypt; without it: bracket 3.`
   A bracket that throws is logged and gives no PC bracket; it never stops the READY (`noteBracket`).
4. **The site's bracket**: the table sends it with the deck (`engineSendDecks`, make-engine-copy.js: `entry.site =
   deckLinkSite(notes)`, tools/bracket-links.lua): `{ source: "DeckCheck" | "Moxfield" | "Archidekt", bracket }`, the
   same tag the label shows (DeckCheck's first); Moxfield's owner's bracket, else its estimate; none when the tag has
   no bracket or the owner turned brackets off. The bridge accepts only a whole 1-5 from those three (`siteOf`).
5. **The label** (`engineDeckCheckLabels`, tools/engine-renderer.lua; `bracketPcLabel`, tools/bracket-links.lua): the
   site's label, then ` | ` and the PC part, while the seat's deck is READY (`engineReadyState`), kept from the deck
   report in `SETUP.pc` (no main-chunk local). The PC part (`short`, from the bridge): `PC 2 or lower`, `PC 2`,
   `PC 3`, `PC 4` (never 5), `PC not legal`; ` !` added when flagged:

   | Deck | Label |
   |---|---|
   | Moxfield owner's 3, PC 3 | `Bracket 3 (Moxfield) \| PC 3` |
   | DeckCheck 3, PC 4 (the site below the PC floor) | `Bracket 3 \| Threat 54 (32-51) \| PC 4 !` |
   | Moxfield owner's 3, estimate 4, PC 3 | `Bracket 3, Moxfield estimates 4 \| PC 3` |
   | No bracket set (Archidekt), PC 3 | `No bracket set (Archidekt) \| PC 3` |
   | no tag, PC 3 | `PC 3` |
   | no tag, nothing raises it | `PC 2 or lower` |
   | no bracket data, or not READY | the site's label alone (none without a tag) |

   Hover text: the site's, a blank line, then `PC bracket <label>: worked out on the host's PC ...`, the flag's words
   (`! Moxfield says 2, below what the cards allow.`), up to 8 reason lines (`- ...`; a warning `- ! warning: ...`;
   then `- and N more (mtg bracket)`) and the data date. `mtg bracket` (engineBracketChat) says every READY deck's
   `<colour>: <short>` and that text to the player who asked. ASCII only (the label, the hover, the ready line and the alarm): the bridge folds accents and spells `Æ`, the
   table turns any other byte into `?` (`bracketAscii`).
6. **Disagreement** (`disagreement`): flagged when the site's number is **below** the PC floor (`floor`, 1-4: site 1
   against an extra-turn deck's 2 is flagged), or 2 or more from the PC's bracket (2-4) either way (site 4 against
   "2 or lower"; site 5 against 3). One above is normal and not flagged (site 3 against "2 or lower", site 5 against
   4). A banned deck is never flagged (it reads "not legal"). The flag is in the label and said once to everyone, after
   the ready line: `[MTG] Bracket check, Blue (Deck): Moxfield says 2, but the cards make it at least 3 on the host's
   PC: 2 Game Changers ...`; far above: `Archidekt says 4, the cards make it 2 or lower on the host's PC (the site may
   see power or intent the card rules don't).` The same disagreement for the same colour isn't said again at the next
   READY (it is again once it changes, or after an agreeing READY).
7. **Not touched**: the engine stays pure; bridge.js only calls bracket-local.js. No calculation on the table.
8. **Shipped**: the four bracket files are in `bridge/versions.js` `BRIDGE_FILES`, so the friend packages
   (tools/make-friend-package.js, make-friend-package-unix.js) carry them and the bridge's version hash covers them.
   The index stays in `%APPDATA%\MTG-TTS\bracket-data` (`~/.config/MTG-TTS/bracket-data` without `APPDATA`, the Linux
   and macOS bridge), never in the repo or a package.
