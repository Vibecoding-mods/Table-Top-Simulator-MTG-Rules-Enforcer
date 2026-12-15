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
| `tests/test_bracket_engine_golden.js` | Golden master: hand-made bulk data through `buildIndex`, `estimate` and `deckBracket` on 60-odd decks (`tests/golden/bracket-engine-run.js`, `bracket_engine_golden.json`; re-record with `tools/capture_bracket_engine_golden.js`) |
| `tools/mutate-bracket-engine.js` | Break-it run: mutations on copies, caught/escaped table, sha256 restore check |
| `tools/mutate-bracket-local.js` | Phase 2 break-it run: bracket-local/worker/bridge wiring, bracket-links.lua and the built table's Global, on copies |
| `bridge/bracket-local.js` | Phase 2: the PC bracket of a readied deck (label part, hover text, ready line, the site comparison), the refresh schedule |
| `bridge/bracket-worker.js` | Phase 2: `refresh()` in a `worker_threads` worker |
| `tests/test_bracket_local.js` | Phase 2: the label/flag rules, the refresh schedule and worker, the bridge's "mtg ready" wiring |

## 1. What it checks

`estimate({ cards, commanders }, index)` returns

```
{ bracket: 2|3|4|5|null, orLower, label, floor, tag, spellbookTag, spellbookBracket, officialFloor,
  bracketIfLegal?, reasons: [{ kind, cards, detail, bracket, info?, shown?, comboId? }], comboCount, dataDate, unknownCards }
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

The letter maps to the official bracket (R 4, S/P 3, O/C 2, E 1). Then WotC's rules can only raise it: the Commander
brackets update of 2026-12-14 (Good Morning Magic, youtu.be/kfMki9WxhW4; WotC's chart and article of the same day),
on top of the Feb 2025 framework (tutors no longer limit a bracket since 2025-10-21). G is the deck's Game Changers
(by quantity), M those that are permanent fast mana (`F.FAST_MANA`):

| Rule | Floor |
|---|---|
| 1 <= G <= 3 and M = 0 | 3 |
| 4 <= G <= 6, or 1 <= M <= 3 | 4 |
| G > 6, or M > 3 | 5 |
| a mass-land-denial card or combo | 5 ("bracket 5 only") |
| a relevant, definitely-two-card combo, at any speed | 4 |
| a definitely-two-card lock combo ("a loop, a lock, or a win") | 4 |
| extra turns (§1.2.1): 2+ of the deck's own, a recurred one, a repeating permanent, an infinite-turns combo | 4 |

- **Permanent fast mana** (`FAST_MANA` in `bridge/bracket-data.js`, flag set at build time): Chrome Mox, Grim Monolith,
  Lion's Eye Diamond, Mana Vault, Mox Diamond, Serra's Sanctum, Gaea's Cradle, Ancient Tomb, Mishra's Workshop, Mox
  Opal, Mox Amber, Gemstone Caverns. Sol Ring is never on it. M counts only cards that are also Game Changers.
- **Game Changer categories** (`GC_CATEGORY_LISTS`, dated 2026-12-14, DeckCheck's lists of WotC's five: Disruption 17,
  Tutors 15, Resource Advantage 11, Permanent Fast Mana 12, Combo Pieces 4; Tainted Pact and Demonic Consultation are
  Tutors): stored per Game Changer in the index (`gcCategories`) and named in the reason ("Demonic Tutor (Tutor)",
  the reason's `shown`). Only fast mana sets a rule.
- **"Arguably" two-card combos** keep Spellbook's readings (S 3, O 2): they aren't the WotC rule. The reasons give the
  mana value needed as information; speed is no longer a bracket factor.

#### 1.2.1 Extra turns (WotC 2026-12-14; replaces the table's house rules of 2026-12-09)

Brackets 1-3 allow "0-1 intentional extra turns", not recurred; bracket 4 any. The bracket's ladder (`tag`) leaves
Spellbook's two extra-turn-card rungs out ("2+ -> R", "any -> C"); Spellbook's own letter is still `spellbookTag`.

| Deck has | Floor | Reason kind |
|---|---|---|
| 1 extra-turn card of its own | none (bracket 1 allows it) | `extraTurns`, info |
| 2 or more of its own (copies count) | 4 | `extraTurns` |
| 1 extra-turn instant or sorcery of its own, plus one `CHAIN_ENGINES` card or 2+ `RECUR_SOURCES` | 4 | `extraTurnChain` |
| an `ET_REPEATS` permanent | 4 | `extraTurnRepeat` |
| an infinite-turns combo (a Spellbook combo whose result is infinite turns) | 4 | `extraTurnCombo` |
| only an `ET_UNLIKELY` planeswalker | none, never counted | `extraTurnsUnlikely`, info |

- **Whose extra turn**: a Tagger `extra-turn` card is flagged `ET_OTHER` at build time from its oracle text when its
  turn goes to someone else: a gift ("Gift an extra turn") or only "that player / target opponent / they take(s)".
  On 2026-12-14: Perch Protection, Emrakul the Promised End, Timesifter, Eon Frolicker (info reason
  `extraTurnsForOthers`). **A vote is the deck's own** ("will of the council": the caster votes first and can always
  vote time): Expropriate and Plea for Power get `ET_VOTE` (an information bit for the in-game cap) and count.
- **Repeat engines**, all hand-picked lists in `bridge/bracket-engine.js`:
  - `CHAIN_ENGINES` (one is enough): Arcane Bombardment, Narset Enlightened Exile, Kess Dissident Mage, Lier Disciple of
    the Drowned, Lithoform Engine, Primal Amulet, Swarm Intelligence, Riku of Two Reflections, Thousand-Year Storm,
    Dreadhorde Arcanist.
  - `RECUR_SOURCES` (two or more; "a lot of ways to recur instants and sorceries"): Reiterate, Jin-Gitaxias Progress
    Tyrant, Snapcaster Mage, Mizzix's Mastery, Stormchaser's Talent.
  - The chain's reason names every card: "extra turns recurred: Expropriate with Arcane Bombardment, Jin-Gitaxias,
    Reiterate, Snapcaster Mage, Stormchaser's Talent (brackets 1-3 allow one extra turn, not recurred)" (a legend's
    name is said before its comma; `cards` keeps the whole names).
- **`ET_REPEATS`** (2026-12-14; permanents that give a turn again and again on their own, one is already "more than
  one intended"): Medomai the Ageless, Sage of Hours, Magistrate's Scepter, Time Vault, Wanderwine Prophets,
  Lighthouse Chronologist, Teferi Master of Time. Reviewed and left out of the index's 31 non-spell extra-turn cards:
  one-shots (Lost Isle Calling, Search the City, Timestream Navigator, Second Chance, Ugin's Nexus, Gonti's Aether
  Heart, Regenerations Restored, Ultimecia, Kang the Conqueror, Avatar Kuruk, H.M.S. Bounty, Emrakul the Aeons Torn),
  cards that need other pieces every time (Time Sieve, Ichormoon Gauntlet, Wormfang Manta), Magosi the Waterveil
  (skips a turn to take one) and Aetherflux Car (121 charge counters).
- **`ET_UNLIKELY`** (2026-12-14; planeswalkers whose only extra turn is an ultimate, "Ral Zarek on his own? Sure"):
  Ral Zarek, Mu Yanling, Teferi Timebender.

Where the bracket differs from Spellbook's number: a two-card combo at any speed (Spellbook C/P) reads 4; one
extra-turn card (Spellbook C) reads "2 or lower"; the GC/fast-mana/MLD fives. The reasons say so.

### 1.3 Output rules

- **Bracket 5 is a card-list fact**: a deck reads 5 only when it breaks a bracket-4 cap (G > 6, M > 3, mass land
  denial). A deck under every cap reads at most 4, with no "or 5" hint.
- **Labels** use WotC's names: `3 (Clash)`, `4 (High Power)`, `5 (Unlimited)` (`BRACKET_NAME`: 1 Exhibition, 2
  Battlecruiser, 3 Clash, 4 High Power, 5 Unlimited).
- **1 vs 2 is intent**: a deck the cards allow in bracket 1 (`floor` 1) reads `bracket: 2, orLower: true`, label
  `2 or lower`. A deck with a Core or Oddball trigger the WotC rules don't raise (an arguably-two-card combo) reads
  `2 (Battlecruiser)`.
- **Banned**: `bracket: null`, label `not Commander-legal`, plus `bracketIfLegal` (what the rest of the cards give).
- **Reasons**: one per trigger kind, with the cards: `banned`, `notLegal`, `gameChanger` (with `shown`), `fastMana`,
  `massLandDenial`, `extraTurns`, `extraTurnChain`, `extraTurnRepeat`, `twoCardCombo`, `massLandDenialCombo`,
  `extraTurnCombo`, `controlOpponentsCombo`, `lockCombo`, `skipTurnsCombo`, `combo`; combos list their results
  ("Infinite colored mana") and mana value needed, at most 12 then `moreCombos`. Info lines that never raise:
  `extraTurns` (one card), `extraTurnsUnlikely`, `extraTurnsForOthers`, `tutors`, `needsCommander`, `unknownCards`.
- **Spellbook's own number** (`spellbookBracket`, 1-4 in its code on 2026-12-14) is reported beside ours, unchanged.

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
  any failure, or a download that looks cut short (< 10,000 cards or < 50,000 combos), keeps the last good index. An
  index built under older rules (`INDEX_RULES`, recorded as `rules` in `refresh-state.json`; 2 since 2026-12-14) is
  rebuilt at the next look, not after the day. Each refresh logs the Game Changer count and warns when it isn't
  WotC's `GC_EXPECTED` (59 since 2026-12-14).
- **Game Changer override** (`GC_OVERRIDE_2026_12`, 2026-12-14): WotC's 10 additions, 4 removals and 2 unbans
  (Griselbrand, Sylvan Primordial) for data from before Scryfall had them (the host's index that morning had 53
  Game Changers and both cards banned; Scryfall's 22:00 UTC data agreed). Applied only to cards where Scryfall
  disagrees; the refresh logs `game changers: override in use (N cards differ from Scryfall: ...)`, and the first
  refresh where none differ logs `override no longer needed` and records `gcOverrideRetired` in `refresh-state.json`:
  from then on it is never applied, so a later WotC change read from Scryfall is never overridden.
- **Index**: `{ format, version, rules, builtAt, dataDate (the oldest source's date), sources, counts, override (null,
  or the names it changed), cards: {name: flags}, faces: {face: card}, gcCategories: {name: D|T|R|F|C}, comboCards: [names], features: [result names], combos: [[id, tag, manaValueNeeded, bits,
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

- **No intent**: bracket 1 vs 2 is about intent and theme; the engine gives the card floor. Since 2026-12-14 bracket 5
  is a card-list fact (a broken bracket-4 cap); a deck under every cap reads at most 4 whatever its owner intends.
- **Template combos are skipped** in v1: 7,142 of 131,364 combos (5.4%) need a "template" (a Scryfall query such as
  `otag:clone`, `kw:persist t:creature`, or a curated list with no query). Matching them needs a Scryfall query engine;
  skipping can only miss a trigger (a lower floor), never invent one. Counted in `counts.skippedTemplate`.
- **Card lists are community data**: WotC has no official mass-land-denial or extra-turn list; Scryfall Tagger's are
  used, as Spellbook does. The "early" cut-offs (mana 4/6/8) are Spellbook's choice, not WotC's.
- **Speed is the combo's mana, not the deck's**: no tutor density, fast mana or simulation (that is a different
  question: "how fast does it win", the report's stage 4).
- **Differences from Spellbook's live number**: data timing (our Scryfall vs their card table), template combos, and
  the WotC rules in §1.2. On 2026-12-14 evening the drift check read 1.01% (1,272 combos): Spellbook's stored tags
  still used the old Game Changer list (Demonic Consultation, Displacer Kitten not yet Game Changers, Griselbrand still
  banned) against our updated Scryfall data; it should fall back under 0.5% once Spellbook recomputes them.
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
   `PC 3`, `PC 4`, `PC 5`, `PC not legal`; ` !` added when flagged:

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
   (`! Moxfield says 2, below what the cards allow.`), up to 8 reason lines (`- ...`; a reason with `warning` set, none
   since 2026-12-14, would read `- ! ...`;
   then `- and N more (mtg bracket)`) and the data date. `mtg bracket` (engineBracketChat) says every READY deck's
   `<colour>: <short>` and that text to the player who asked. ASCII only (the label, the hover, the ready line and the alarm): the bridge folds accents and spells `Æ`, the
   table turns any other byte into `?` (`bracketAscii`).
6. **Disagreement** (`disagreement`): flagged when the site's number is **below** the PC floor (`floor`, 1-5: site 2
   against a deck with 4 Game Changers is flagged), or 2 or more from the PC's bracket (2-5) either way (site 4 against
   "2 or lower"; site 5 against 3). One above is normal and not flagged (site 3 against "2 or lower", site 5 against
   4). A banned deck is never flagged (it reads "not legal"). The flag is in the label and said once to everyone, after
   the ready line: `[MTG] Bracket check, Blue (Deck): Moxfield says 2, but the cards make it at least 3 on the host's
   PC: 2 Game Changers ...`; far above: `Archidekt says 4, the cards make it 2 or lower on the host's PC (the site may
   see power or intent the card rules don't).` The same disagreement for the same colour isn't said again at the next
   READY (it is again once it changes, or after an agreeing READY).
   **Old site numbers** (`SITE_OLD_FOUR`, 2026-12-14): a site's tag may be from before WotC's update, when its 4
   covered today's 4 and 5. Until a site is seen using the new numbers, a site's 4 agrees with a PC 5 (no "below", no
   "apart"); a site's 3 against a PC 5 is still flagged.
7. **Not touched**: the engine stays pure; bridge.js only calls bracket-local.js. No calculation on the table.
8. **Shipped**: the four bracket files are in `bridge/versions.js` `BRIDGE_FILES`, so the friend packages
   (tools/make-friend-package.js, make-friend-package-unix.js) carry them and the bridge's version hash covers them.
   The index stays in `%APPDATA%\MTG-TTS\bracket-data` (`~/.config/MTG-TTS/bracket-data` without `APPDATA`, the Linux
   and macOS bridge), never in the repo or a package.
