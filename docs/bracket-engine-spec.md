# Local Commander bracket engine

Plain English: [docs/plain-english/bracket-engine.md](plain-english/bracket-engine.md).

A Commander bracket calculated on the host's PC from the deck's card names, with the reasons, in about a millisecond per
deck. Phase 1 (this document): the data, the engine, a CLI and tests, as new files only. Phase 2 (proposed at the end,
not built): the bridge calls it at "mtg ready" and the table shows it beside the DeckCheck/site bracket.

| File | What |
|---|---|
| `bridge/bracket-data.js` | Downloads the three data files, compacts them into one local index, refreshes it once a day |
| `bridge/bracket-engine.js` | `estimate(deck, index)`: pure; the Commander Spellbook ladder plus WotC's card rules; `parseDeckText` |
| `tools/bracket-check.js` | CLI: `node tools/bracket-check.js <deck file or list>` and `--refresh [--force]` |
| `tests/test_bracket_engine.js` | Hand-made index and bulk files; every rule on both sides; relations; refresh rules; optional live part |
| `tools/mutate-bracket-engine.js` | Break-it run: 45 mutations on copies, caught/escaped table, sha256 restore check |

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

## 5. Phase 2 (proposed, not built)

1. **When**: the bridge calls `estimate` where a deck is checked for "mtg ready" (`checkDeck` in `bridge/bridge.js`,
   right after `readyDecks[color] = {...}`), with the checked `cards` and `commanders` (names, as already resolved).
   Also for the DeckCheck/Moxfield import paths, which end in the same check. The index is loaded once
   (`loadIndex()` caches it by file time). Cost: one call, ~1 ms.
2. **Refresh**: at bridge start and then daily, `refresh()` in a `worker_threads` worker like
   `bridge/legality-worker.js` (the build is ~18 s of CPU), never while a game is running; the bridge keeps answering
   with the last good index meanwhile. A missing index just means no local bracket.
3. **To the table**: `readyDecks[color].bracket = { bracket, label, orLower, floor, top: [first three reasons' short
   text] }`, sent in the existing `deckReport` message (`brackets: { [color]: {...} }`) and appended to the ready chat
   line: `ready. 99 cards + commander X; ... Bracket 3 (local: 2 Game Changers: Rhystic Study, Cyclonic Rift)`.
4. **The label**: the commander-zone label that `tools/deckcheck.lua` `deckcheckLabel` draws today
   (`Bracket 3 | Threat 54 (32-51)`, docs/deckcheck-spec.md) gains the local floor: `Bracket 3 | Threat 54 (32-51) | Local 3`.
   A deck with no site bracket shows `Local 3` alone (replacing "No tag: no label. We don't estimate brackets ourselves").
   Hovering (or "mtg bracket" in chat) lists the reasons.
5. **Disagreement**: the local number is a floor, so flag `!` when the site or owner bracket is **below** the local
   floor (a claim the cards contradict, e.g. site 2 with 4 Game Changers), or when the two differ by 2 or more either
   way. The flag is shown in the label (`Local 4 !`) and said once in chat with the reason that sets the floor. A site
   number above the local floor by 1 is normal (power and intent the rules don't see) and is not flagged.
6. **Not touched**: the engine stays pure; bridge.js only calls it. No TTS-side calculation.
