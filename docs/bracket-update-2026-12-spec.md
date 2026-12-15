# Commander bracket update, December 2026: spec

Status: **spec only, nothing built.** Written 2026-12-14 from the work prompt in
`tmp/bracket-update-2026-12-prompt.md`, checked line by line against the video transcript (Good Morning Magic,
"What's Unbanned?? Unbans, Bracket Changes & More!", https://youtu.be/kfMki9WxhW4, 38:53). Timestamps below are the
video's.

## 0. Corrections to the prompt's summary

- **"Combo pieces: Gavin says 'five'; the list he reads has four."** Wrong. At 25:40 he says "These are the **five
  categories** we divided everything into". The combo-pieces list is four cards and he never calls it five.
- Everything else in the summary matches the transcript: the unbans (1:20, 4:10), the 10 Game Changer additions
  (19:05-21:30), the 4 removals (21:40-23:30), the five categories (24:20-25:40), the extra-turn wording (27:15-28:40),
  permanent fast mana with Sol Ring excluded (28:40-30:40), two-card-combo intent (30:40-31:20) and the five
  brackets (31:25-35:30).
- **One rule the prompt leaves out:** bracket 4 says "no mass land denial" (34:40) and bracket 5 has "no
  restrictions whatsoever" (35:20). So **mass land denial now means bracket 5**, not 4. DeckCheck's post reads it the
  same way.
- **Official chart checked 2026-12-14** (the infographic in Wizards' article, media.wizards.com/2026/images/daily/
  Hsdj38dhhD2.webp). It says, word for word: brackets 1-3 "0-1 Intentional Extra Turns" and "NO Two-Card Combos that
  create a loop, lock, or win"; bracket 3 "0-3 Game Changers, not from Permanent Fast Mana category"; bracket 4 "0-6
  Game Changers, up to three from Permanent Fast Mana category" and "NO Mass Land Denial"; bracket 5 "No deck
  restrictions". Every rule in §1 and §2 matches it.
- **Cross-checked 2026-12-14** against Wizards' article (magic.wizards.com, "Commander Brackets Beta Update -
  December 14, 2026") and DeckCheck's post (deckcheck.co/blog/commander-brackets-december-2026-update). They agree
  with the video on all of the above. They add three points:
  - The Game Changer list is **59 cards** after the change.
  - The written question is "Do you **intend** to take more than one additional turn?" Brackets 1-3 allow **0-1
    intentional extra turns** (DeckCheck's wording of the infographic). So one extra-turn card no longer sets any
    floor: it is allowed in bracket 1 too. This changes §2.6.
  - Barred two-card combos are those that "create a loop, a lock, or a win" (DeckCheck's wording). So a two-card
    **lock** combo is also bracket 4 now. This changes §2.5.

## 1. The rules, as the engine will read them

| Bracket | Name | Game Changers | Permanent-fast-mana GCs | Extra turns | Two-card combos | Mass land denial |
|---|---|---|---|---|---|---|
| 1 | Exhibition | 0 | 0 | 0-1 intended | none | none |
| 2 | Battlecruiser | 0 | 0 | 0-1 intended | none | none |
| 3 | Clash | 1-3 | 0 | 0-1 intended, not recurred | none | none |
| 4 | High Power | up to 6 | up to 3 | any | any | none |
| 5 | Unlimited | any | any | any | any | any |

Every bracket is "unless players agree otherwise" (32:00, 32:45, 33:50, 34:35), which is why nothing in Part 2
blocks a game.

## 2. Part 1: the deck's bracket

Files: `bridge/bracket-engine.js`, `bridge/bracket-data.js`, `docs/bracket-engine-spec.md` (§1.2, §1.2.1, §1.3),
`docs/plain-english/` pages for both files, `tests/` for both.

### 2.1 Game Changer list

- The daily refresh reads Scryfall's `is:gamechanger`. After the refresh, check that the 10 additions (Griselbrand,
  Sylvan Primordial, Entomb, Demonic Consultation, Tainted Pact, Displacer Kitten, Mana Drain, Mox Opal, Mox Amber,
  Gemstone Caverns) are flagged and the 4 removals (Biorhythm, Coalition Victory, Consecrated Sphinx, Panoptic
  Mirror) are not.
- If Scryfall lags, add a dated override in `bridge/bracket-data.js`: `GC_OVERRIDE_2026_12 = { add: [...], remove:
  [...], until: <first refresh where Scryfall agrees> }`. The refresh logs `game changers: override in use (N cards
  differ from Scryfall)` while it applies, and `override no longer needed` once Scryfall matches. The override retires
  itself; nothing else needs to change.
- The banned list: Griselbrand and Sylvan Primordial must stop being `BANNED`. The same lag rule and override apply.
- Test: a deck with each added card reads as having a Game Changer; one with each removed card doesn't. The
  refreshed list has 59 cards; the refresh logs the count and warns when it isn't 59 until the next WotC update.

### 2.2 Permanent fast mana (new flag)

- New bit `F.FAST_MANA` on the 12 cards: Chrome Mox, Grim Monolith, Lion's Eye Diamond, Mana Vault, Mox Diamond,
  Serra's Sanctum, Gaea's Cradle, Ancient Tomb, Mishra's Workshop, Mox Opal, Mox Amber, Gemstone Caverns.
- It's a fixed list in the repo (WotC published it as a category, not a Scryfall tag), dated 2026-12-14, with the
  video as its source.
- Sol Ring is never on it (29:55-30:40). A test pins that.

### 2.3 The floor from Game Changers and fast mana

Let G = Game Changers in the deck (by quantity) and M = those that are permanent fast mana.

| Condition | Floor |
|---|---|
| G = 0 | 1 (1 vs 2 stays intent, §1.3) |
| 1 ≤ G ≤ 3 and M = 0 | 3 |
| 4 ≤ G ≤ 6, or 1 ≤ M ≤ 3 | 4 |
| G > 6, or M > 3 | 5 |

### 2.4 Bracket 5 exists again

- `bracket` can now be 5. Remove the "never bracket 5" rule (§1.3) and `cedhByIntent`.
- A deck only reads 5 when it breaks a bracket-4 cap: G > 6, M > 3, or mass land denial (if D1 is yes). A deck under
  every cap still reads at most 4, with no "or 5" hint: bracket 5 is now a card-list fact, not only intent.
- Labels use the new names: `3 (Clash)`. The short tag beside the commander stays a number. `2 or lower` stays.
- Spellbook's own number (`spellbookBracket`, still 1-4 in its code today) is reported beside ours, unchanged.

### 2.5 Two-card combos

- Any relevant, definitely-two-card combo gives **4**, at any speed. Drop the speed split that let a slow one read 3.
- A definitely-two-card **lock** combo also gives 4 ("a loop, a lock, or a win"). It was 3.
- "Arguably" two-card combos keep their current, lower readings (S → 3, O → 2). They aren't the WotC rule.
- The reason text loses "fast / mid-speed / slow" as a bracket factor. It may keep the mana value needed, as information.

### 2.6 Extra turns (replaces the house rules of 2026-12-09, §1.2.1)

| Deck has | Floor | Reason kind |
|---|---|---|
| 1 extra-turn card of its own | **none** (was 2): bracket 1 allows 0-1 | `extraTurns`, info only |
| 2 or more of its own | **4** (was 2) | `extraTurns` |
| 1 extra-turn instant or sorcery of its own, plus a repeat engine (below) | **4** (was 3 with a warning) | `extraTurnChain`, no longer a warning |
| an infinite extra-turn combo | 4 (unchanged) | `extraTurnCombo` |

**Repeat engines:**
- **Any one** of the existing `CHAIN_ENGINES` (Arcane Bombardment, Narset Enlightened Exile, Kess, Lier, Lithoform
  Engine, Primal Amulet, Swarm Intelligence, Riku of Two Reflections, Thousand-Year Storm, Dreadhorde Arcanist).
- **Or 2 or more** "recur" sources, a new list `RECUR_SOURCES`: Reiterate (buyback), Jin-Gitaxias Progress Tyrant,
  Snapcaster Mage, Mizzix's Mastery, Stormchaser's Talent. "A lot of ways to recur instants and sorceries" (28:00) is
  read as at least 2. One alone is not enough.
- The reason names every card that triggered it: "Expropriate with Arcane Bombardment, Reiterate, Jin-Gitaxias,
  Snapcaster Mage, Stormchaser's Talent".

**Votes are the deck's own (fix).**
- Expropriate, Plea for Power and any other "will of the council" vote with a "time" option: the caster votes first
  (council's dilemma order) and can always vote "time". So the deck can always give itself at least one extra turn.
- Take votes out of `ET_OTHER` in `extraTurnGoesToOthers` (bracket-data.js). Votes keep a new info bit, `ET_VOTE`, so
  Part 2 can find them.
- Gifts ("Gift an extra turn") and turns that only go to an opponent ("target opponent takes", "that player takes")
  stay `ET_OTHER`.
- After the change, the refresh log's ET_OTHER count drops from 6 to 4 (Perch Protection, Emrakul the Promised End,
  Timesifter, Eon Frolicker). The test pins the 4 names and the 2 vote cards.

### 2.7 Mass land denial

- A mass-land-denial card or combo gives **5** (D1, settled by the official chart), and the reason says "bracket 5 only".

### 2.8 Acceptance

- **Kykar Flow** (a copy is `tests/fixtures/bracket/kykar-flow-2026-12-14.txt`) reads **4**, because of Expropriate plus Arcane
  Bombardment (one engine is enough), with Reiterate, Jin-Gitaxias, Snapcaster Mage and Stormchaser's Talent also
  named. The reason lists them.
- A test for every row in §2.3, §2.5 and §2.6, at both sides of each boundary (G = 3/4, 6/7; M = 0/1, 3/4; recur
  sources = 1/2).
- The bracket-engine golden master is re-recorded once, and every changed case is listed in the commit with why.
- The Spellbook drift check keeps comparing our port with Spellbook's code. The new WotC rules sit as a floor on top,
  so a later Spellbook update to the same rules shows as drift to review, not as silent agreement.
- Break it on purpose (§2b of the review suite): at least 15 mutations to the new rules, with the catch rate reported.

## 3. Part 2: the table's agreed bracket, in the game

### 3.1 The setting

- A per-game setting: the bracket the table agreed to play. Values: **auto** (the default, decided 2026-12-14), 1-5,
  or off.
  - **Auto:** at the game's start, the table bracket is the **lowest** bracket among the readied decks (Part 1;
    decided 2026-12-14, replacing "highest"). If that is 1-3, the limits below apply at that number **to every
    player**, including those whose decks read higher, and each higher deck gets the §3.6 warning. If the lowest deck
    reads 4 or 5, nothing is limited. A deck with no bracket (no bracket data, or not Commander-legal) leaves auto off
    for that game, said in chat.
  - The start banner says where it came from: "Table bracket: 3 (Clash), auto from the decks".
  - Auto applies only in multiplayer Commander formats, where Part 1 brackets exist.
- **Table bracket button** on the setup tile, next to Format (host only, like the other setup buttons):
  - Left-click steps Auto → 1 → 2 → 3 → 4 → 5 → Off → Auto; right-click goes back.
  - Its label shows the setting: "Bracket: off", "Bracket: 3 (Clash)". Hover: what the setting enforces.
- **Host command** `mtg bracket table <auto|1-5|off>`: the same setting from chat, also mid-game.
  - With no number, anyone can use it: it says the setting and each player's extra turns used ("Blue 1/1").
  - The plain `mtg bracket` keeps showing each deck's reasons.
- The button and the command both send one bridge message, so they can't disagree. A change is said in chat to
  everyone. HOW-TO-PLAY.md gets a row in the command table and a line in the setup-tile section.
- Shown in the start banner: "Table bracket: 3 (Clash)". Kept in the exact-replay journal header, so a continued
  game keeps it.
- Enforcement (§3.2-3.4) applies only at 1, 2 or 3. At 4, 5 or off, nothing in the game changes.

### 3.2 One extra turn per player per game

- **What counts:** an extra turn counts toward a player's cap when the spell or ability that creates it is
  controlled by that same player. Copies count for whoever controls the copy.
  - My Time Warp, my Expropriate "time" votes, my Jin-Gitaxias copy, my Reiterate copy, my Arcane Bombardment copy:
    mine.
  - An opponent's Twincast copy of my Time Warp, targeting me: not mine (§3.4).
- **First one allowed.** Every later one is stopped (§3.3, §3.4).
- The count lives in the game state and is shown by `mtg bracket table`: "Blue 1/1 extra turn used".

### 3.3 "Time" votes under the cap

- The first "time" vote that resolves for a player is allowed: that is their one extra turn.
- After that, on every later resolution (a second cast or any copy) and on every later vote in the same resolution,
  the "time" option is refused **for every voter**, human or AI. Only "money" (or the vote's other option) can be
  picked.
- A human who clicks "time" sees `Not allowed in Bracket 3: you already took an extra turn this game.` (the table's
  number), and the prompt stays open.
- The cast is never stopped, only the extra turn.

### 3.4 Other extra turns

- Any other spell or ability that would give a capped player another extra turn of their own still resolves, but the
  extra turn is skipped. The log says: `<Player>'s extra turn from <card> skipped: Bracket 3 allows one extra turn a
  game.`
- Extra turns a player didn't cause (§3.2) are never refused and don't use the cap (31:00, "didn't build for").

### 3.5 Where this has to live: the engine

- The bridge only answers its own humans' prompts. An AI voter's "time" vote, and an extra turn added by a resolving
  spell, both happen inside Forge.
- So §3.3 and §3.4 need a Forge change, carried in `engine/forge.patch`:
  - a game option `extraTurnCap` (on, with the table's number);
  - a per-player count of the extra turns that player's own sources gave them;
  - a filter on the vote's options;
  - a skip with a log line where the extra turn is added.
- The bridge only sends the setting and shows the refusal text.
- **Before any scenario is written:** read Forge's live prompt and log text with `GET /card` and `/state` on a real
  Expropriate game, and copy those strings. Don't guess them.
- This means an engine rebuild, the engine golden master, the exact-replay check (the cap must replay the same) and
  a release.

### 3.6 Warning at `mtg ready`

- If a readied deck's bracket (Part 1) is above the table's setting, warn that seat and the table, with the reasons:
  Game Changer count, fast mana, two-card combo, extra turns.
- The game is never blocked.

### 3.7 Two-card-combo notice

- At a table set to 1-3: when a player's own two cards complete a known Spellbook two-card combo on their battlefield,
  tell the table once per combo per game: `Heads up: Blue has <card> + <card> (<result>). Bracket 3 tables agree to
  no two-card combos.`
- Nothing is stopped (30:40-31:20: intent, and good etiquette).
- This can run in the bridge from the battlefield state and the Spellbook index the bracket engine already loads.

### 3.8 Tests

- Expropriate cast twice.
- Expropriate with a Jin-Gitaxias copy.
- Expropriate with a Reiterate copy.
- A 1v1 vote and a 4-player vote, with AI voters included.
- An opponent copies Time Warp: allowed.
- Setting off, setting 4, and auto with every deck at 4 or 5: nothing changes, and the recorded games match byte for
  byte. Auto with decks at 2, 3 and 4: the table is 2, all three players are capped, and the 3 and 4 decks are warned.
- The cap after a crash and Continue: the count survives the replay.
- One Expropriate game played by hand on the real table, and logged.

## 4. Decisions for the owner

- **D1. Mass land denial → bracket 5.** The official chart puts "NO Mass Land Denial" on bracket 4. Settled by the
  chart; no choice left.
- **D2. DECIDED 2026-12-14: yes.** An opponent who copies my extra-turn spell and keeps the turn counts it toward
  their own cap (§3.2: the copy's controller gets the turn). Same for a promised player copying a gift spell.
- **D3. DECIDED 2026-12-14: both.** A Table bracket button on the setup tile plus the `mtg bracket table` command (§3.1).
- **D5. DECIDED 2026-12-14: on by default, as auto from the lowest deck** (§3.1): the new bracket rules are the
  standard.
- **D4. DECIDED 2026-12-14: Part 1 first, then Part 2**, once every open point here is settled.

## 4b. Gaps found 2026-12-14 (spec vs every change): G1-G3 DECIDED yes, 2026-12-14, as proposed

- **G1. Extra-turn cards that repeat on their own.** The spec counts extra-turn *cards*. But several are permanents
  that give a turn again and again by themselves: Medomai the Ageless, Sage of Hours, Magistrate's Scepter, Time
  Vault, Wanderwine Prophets, Lighthouse Chronologist, Teferi Master of Time. One of those is already "intent to take
  more than one additional turn". And a planeswalker whose only extra turns are an unlikely ultimate (Ral Zarek, Mu
  Yanling) is exactly the video's "Ral Zarek on his own? Sure" (28:10). Proposed: a hand-picked `ET_REPEATS` list
  (one card -> 4) and an `ET_UNLIKELY` list (never counts toward the 2+), dated, beside `CHAIN_ENGINES`.
- **G2. Deck-site tags use the old numbers.** Moxfield, Archidekt and DeckCheck tags set before 2026-12-14 mean the
  old brackets (old 4 = new 4 or 5). The PC-vs-site check (`bracket-local.js`, "below" / "2 or more apart") would
  then alarm on decks that are fine. Proposed: until a site is seen using the new numbers, a site's 4 matches our 4
  or 5, and a 4-vs-5 gap never alarms.
- **G3. Categories.** §5 said the categories are stored; only fast mana was. Proposed: store all five (one small
  field per Game Changer) and name the category in the Game Changer reason ("Demonic Tutor (Tutor)"), as DeckCheck
  now does. No rule uses them except fast mana.
- **G4. Today's data is from before the announcement.** The bracket index on this PC (refreshed 2026-12-14 09:01)
  has 53 Game Changers, Griselbrand and Sylvan Primordial still banned, and none of the 10 additions. The §2.1
  override is needed now, not only if Scryfall lags.

## 5. Not covered

- Bracket 1 vs 2 stays intent. The video's "turns of setup before losing" (9/8/7/5) isn't something a card list can
  measure.
- The video's "bracket 3 but no Game Changer tutors" conversations: see G3.
- Spellbook's own bracket code hasn't changed for this update yet. When it does, the drift check flags it.
