# DeckCheck pairs AI grades with fixed math

DeckCheck sets a Commander deck's bracket in three steps. First it applies a deterministic **card-list floor** from the official WotC rules: Game Changers, mass land denial, extra turns, two-card infinite combos, and combos Commander Spellbook rates "Ruthless". Next an **unnamed AI model (an LLM)** grades 12 benchmarks from S to F. Fixed code converts those grades into the **0–96 Deck Threat Index (DTI)**, and the DTI can raise the bracket through score bands and turn-based "Gates" but **can never lower it** ([FAQ](https://deckcheck.co/faq); [DTI post](https://deckcheck.co/blog/deckcheck-threat-index)). There is no game simulation. The developer turned that down as "a mountain of work" and accepts that AI scores drift a few points between scans ([Replacing CRISPI](https://deckcheck.co/blog/replacing-crispi)).

Every other bracket calculator found, closed or open, is essentially DeckCheck's floor without the AI layer. They are deterministic ladders, almost all built on Commander Spellbook's MIT-licensed `estimate_bracket` logic. A few add a hand-weighted or simulated 1–10 "power" layer on top, and ScrollVault is the only one that publishes an accuracy figure. Our engine already matches the part everyone agrees on. The open question is whether to add a soft "plays like" hint, and the evidence favours one that is transparent, deterministic and low-weight. It should be calibrated on precons and cEDH lists, and it should never change the legal bracket.

Almost no independent community discussion of DeckCheck could be retrieved: no third-party reviews and no user misclassification reports. Everything said here about DeckCheck's behaviour is therefore the developer's own description.

## DeckCheck's bracket: floor first, then a score that only raises it

The order of operations is fixed. The **construction floor** comes first, and "the highest card requirement always applies", so no score can override it. Then the DTI maps to a starting bracket. Then six Gates are checked in order, and the first one that matches sets a minimum ([DTI post](https://deckcheck.co/blog/deckcheck-threat-index)). The v7.0 bands are:

- **below 16**: Bracket 1 for exhibition or themed decks, otherwise Bracket 2
- **16–31**: Bracket 2
- **32–51**: Bracket 3
- **52–67**: Bracket 4
- **68–96**: Bracket 5

The FAQ adds that very fast decks are Bracket 4 whatever their score: a win by turn 4, or a must-answer threat by turn 3 ([FAQ](https://deckcheck.co/faq)). The Gates are:

- **Fast kill**: eliminates or locks all opponents by turn 5. Minimum Bracket 4.
- **Turbo onset**: forces answers by turn 3. Minimum Bracket 4.
- **Early oppression**: proactive restriction graded A by turn 4, or S by turn 5. Minimum Bracket 4.
- **Three cEDH gates**, covering a turn-3 win, a turbo ceiling and an early lock. Minimum Bracket 5.

v7.0 loosened fast kill from turn 4 to turn 5 and tightened early oppression ([DTI post](https://deckcheck.co/blog/deckcheck-threat-index)). Combo data comes from Commander Spellbook, not from a database of DeckCheck's own ([FAQ](https://deckcheck.co/faq)).

DeckCheck's pages disagree on one point. The DTI post says v7.0 dropped the separate cEDH construction label, making Bracket 5 "purely performance-based". The Support page still says Bracket 5 also requires cEDH construction ([Support](https://deckcheck.co/support)). The DTI post is the more recent (updated Dec 1, 2026), so it most likely reflects the live engine.

Tutors and fast mana are **not direct inputs**. They count only when the card is itself a Game Changer, such as Demonic Tutor or Vampiric Tutor ([Commander Brackets](https://deckcheck.co/commander-brackets)). Otherwise they reach the bracket only indirectly, through the AI's grades for mana (R1) and access (A1/A2). That makes the effect of a single tutor subject to run-to-run noise. The public API returns no reason for a bracket bump ([API docs](https://deckcheck.co/docs/api)).

## The 96-point DTI is twelve letter grades times a points table

The DTI sums 12 benchmarks in five groups ([Replacing CRISPI](https://deckcheck.co/blog/replacing-crispi)):

| Group | Benchmarks |
|---|---|
| Resources | R1 mana, R2 card flow |
| Access | A1 selection and redundancy, A2 assembly speed |
| Pressure | P1 onset and lethality, P2 inevitability, P3 exposure |
| Interaction | I1 reactive, I2 proactive restriction |
| Resilience | S1 protection, S2 engine recovery, S3 commander independence |

Grades are worth more on the "clock" benchmarks than on the support or backup ones. Under v7.0 ([DTI post](https://deckcheck.co/blog/deckcheck-threat-index)):

| Benchmarks | S | A | B | C | F |
|---|---|---|---|---|---|
| R1, A2, P1, P2 (clock) | 10 | 6 | 3 | 1 | 0 |
| R2, A1, P3, I1, I2, S1 (support) | 8 | 5 | 2 | 1 | 0 |
| S2, S3 (backup) | 4 | 2 | 1 | 0 | 0 |

**96 is the all-S total.** One tier change on a heavy benchmark moves the score by up to 4 points, so a deck near 31/32, 51/52 or 67/68 can change bracket on a rescan.

The AI grades the **typical (median) game**, and tracks best-draw results separately to catch explosive ceilings ([DTI post](https://deckcheck.co/blog/deckcheck-threat-index)). To dampen noise, the **Omni-Score** takes the median tier per benchmark across two or more scans of the same list, with ties going up. Construction floors are never averaged ([FAQ](https://deckcheck.co/faq)).

Users see:

- the score and bracket, with a high/low-in-bracket marker;
- the 12 tiers;
- for each tier, a reason and a "Card Ledger" of the cards that earned it;
- an AI synopsis;
- a "Disagree with this tier?" button that feeds a manual review queue.

([How to Use DeckCheck](https://deckcheck.co/articles/howto)). The API exposes only the score, the bracket and the 12 letters. It does not include the reasons or the card ledgers ([API docs](https://deckcheck.co/docs/api)).

The roughly one-minute scan time is **not explained anywhere**. It fits one long LLM generation (12 graded reasons plus a primer), but that is an inference. The method has also changed often. DeckCheck went from an AI 1–10 power level (2025), to the Performance Index (Feb/Mar 2026), to CRISPI (Mar 2026, partly deterministic counts from July), to the DTI (Sep 18, 2026), to v7.0 with flat 1-credit pricing (Dec 1, 2026) ([CRISPI deep dive](https://deckcheck.co/blog/crispi-deep-dive); [Quality Maxxing](https://deckcheck.co/blog/quality-maxxing)).

The developer has documented failures of his own systems:

- CRISPI scored an oppressive Cruelclaw attrition deck at **5.19, against 5.13 for a stock precon**. The DTI rates the same deck 42, Bracket 4.
- In the DTI test set, Landless RogSi scored 65 and reached Bracket 5 only through a gate. The score alone under-reads some cEDH decks ([Replacing CRISPI](https://deckcheck.co/blog/replacing-crispi)).

The DTI post itself says scores measure capability, not win rates, and that close scores are effectively equal ([DTI post](https://deckcheck.co/blog/deckcheck-threat-index)).

## Rival calculators share one ladder and differ only in the soft layer

**Commander Spellbook's `estimate_bracket` is the reference implementation that the field restates.** It returns one of seven tags: Banned, Ruthless (B4), Spicy/Powerful (B3), Oddball/Core (B2) and Exhibition (B1). The inputs are four card flags (banned, Game Changer, MLD, extra turn) and combo flags (relevance, definite or arguable two-card, a speed of 1–5 from mana value needed, and lock/skip-turn/control flags). Tutors and fast mana are not inputs ([variant.py](https://github.com/SpaceCowMedia/commander-spellbook-backend/blob/master/backend/spellbook/models/variant.py)).

The ladder changed on 2026-10-27, when must-be-commander pieces stopped counting toward a combo's card count ([CSB repo](https://github.com/SpaceCowMedia/commander-spellbook-backend)). `estimate_bracket.py` was **changed again on 2026-12-10**, and migrations named `bracket_system_v2` and `v3` show at least two rewrites. Any port can drift ([CSB repo](https://github.com/SpaceCowMedia/commander-spellbook-backend)).

TableCommander, Draftsim and Playgroup.gg take Spellbook's combo ratings rather than judging combos themselves.

- **TableCommander** adds fast-mana and free-counterspell thresholds (6+ fast mana or 3+ free counters for B4) and clamps results to 2–4. It admits that "a strong deck without flagged cards" can still read B2 ([TableCommander](https://tablecommander.com/docs/decks/brackets)).
- **Draftsim** "will not intentionally put a deck in bracket 5" ([Draftsim](https://draftsim.com/edh-power-level)).
- **Archidekt** does not output B1 or B5 because the difference is "the players intentions" ([Archidekt forum](https://archidekt.com/forum/thread/14390883)). Moxfield says it doesn't want to be taken "as gospel" ([CoolStuffInc](https://www.coolstuffinc.com/a/cashinds-seo-02252025-pros-and-cons-of-the-beta-commander-bracket)). Neither site's current logic could be verified from first-party pages.

**Commander Template (Rebell Lily)** is the closest non-AI analogue to DeckCheck's two-layer design. Its interface shows a recommended bracket with a one-line reason, and a power score with four facets: Lethality, Speed, Consistency and Interaction ([features](https://commandertemplate.com/features)). The creator's pinned comment on the launch video (the 6/21 update, supplied by the user) is the only primary account of its weights ([YouTube](https://www.youtube.com/watch?v=lA3KXpkdn1A)). It says:

- Draw, ramp and interaction come from Scryfall oracle tags, and cantrips count as draw.
- Speed, consistency and interaction weigh very little and act as density checks.
- **Lethality, meaning combos plus threat density, carries most of the weight.**
- Combo influence was clamped down.
- No score is shown while Commander Spellbook or the tagger is down.
- Showing sub-scores had confused users.

She also calls the B4/B5 line "behavioral" and concedes the analyzer doesn't yet work perfectly ([What is Bracket 4?](https://commandertemplate.com/blog/what-is-bracket-4)).

Among the other closed tools:

- **ScrollVault** combines rules with a **1,000-hand goldfish simulation** that can only raise the bracket. It self-reports **77.1% exact and 99.5% within-one** agreement against 1,229 tournament-assigned decks. That figure is unaudited and comes from an older engine ([ScrollVault](https://scrollvault.net/tools/commander-bracket/)).
- **EDHPowerLevel** scores cards by market-demand "Impact" and has no bracket logic ([EDHPowerLevel](https://edhpowerlevel.com/)).
- **Playgroup** maps a 1–10 power score onto brackets, approximately and on purpose ([Playgroup](https://playgroup.gg/commander/bracket-calculator)).

On GitHub, **no widely used open-source calculator exists**. There are dozens of 0–4-star hobby repos from 2026; Spellbook's backend (39 stars, MIT) is the anchor ([github_calculators notes; CSB repo](https://github.com/SpaceCowMedia/commander-spellbook-backend)). The most relevant are:

- **Commander Forge** (MIT, TypeScript). It has a rules floor plus a separate 0–100 "plays like" estimate with published weights: fast mana 14, tutors 9, Game Changers 12, free interaction 7, combos 12, average MV 16 and card-power tier 30. The weights were calibrated on three fixture decks and 30 auto-builds ([analyze.ts](https://github.com/Egecan33/mtg-commander-deck-builder/blob/main/src/engine/brackets/analyze.ts)).
- **nsmaassel/mtg-deck-builder**, which labels each finding `rule` or `estimate`. It has no licence, so only the idea is reusable ([analyzer.ts](https://github.com/nsmaassel/mtg-deck-builder/blob/main/libs/power-level/src/lib/analyzer.ts)).
- **aeon-scorer**, which reports Monte Carlo P20/median/P80 power. It also has no licence ([README](https://github.com/megazz31/aeon-scorer)).
- **macrae/mana-map** (MIT), which stores DeckCheck DTI readings as dated external evidence and enforces "THE FLOOR GATES; THE DTI NEVER DOES" ([dti.py](https://github.com/macrae/mana-map/blob/main/src/manamap/pilot/dti.py)).

## Side-by-side against DeckCheck

| Tool | Inputs | Method | Weights published? | What users see | Accuracy / known problems | Licence / reuse | Compared with DeckCheck |
|---|---|---|---|---|---|---|---|
| **DeckCheck (reference)** | WotC floor (GC, MLD, extra turns, 2-card/Ruthless combos via Spellbook) + 12 AI-graded benchmarks + optional user "context for the AI" | Rules floor + **LLM grading** + fixed points/bands/Gates; no simulation; about 1 min, 1 credit | Yes for points/bands/Gates; **no** for AI prompt or tier criteria | Bracket 1–5, DTI 0–96, high/low marker, 12 tiers with reasons and card ledgers, synopsis | Scores drift between scans (Omni-Score median mitigates); no outside validation; CRISPI-era misreads admitted | Proprietary; API read-only; terms forbid scraping, bulk download and automation | — |
| Commander Spellbook `estimate_bracket` | GC, MLD, extra turns, banned, combo relevance/two-card/speed/lock flags | Deterministic ladder | Yes (source code) | Tag (E/C/O/P/S/R/B) + every card and combo with flags | Ignores tutors and fast mana; ladder changed 2026-10-27 and 2026-12-10 | **MIT**; API needs a named User-Agent, credit, about 80 req/min | Equals DeckCheck's floor source |
| Commander Template (Rebell Lily) | Oracle tags for draw/ramp/interaction, Spellbook combos, threat density, GC | Deterministic weighted facets (from the creator's pinned comment) | Partly (pinned comment) | Bracket + one-line reason, power score with four facets | No score when Spellbook or tagger is down; sub-scores confused users; creator says it isn't perfect | Closed | Same two-layer idea, no AI; lethality-heavy where DTI is clock-heavy |
| Moxfield | GC, MLD, extra turns, 2-card combos (per its brackets page) | Checklist rules | No | Bracket gauge | Any GC → B3+; "not gospel" | Closed | Floor only |
| Archidekt | GC; later MLD, tutors, extra turns, 2-card infinites (unverified) | Checklist rules | No | Estimate + explanation, manual override | No B1/B5 (intent) | Closed | Floor only |
| TableCommander | Spellbook combo tags, GC, MLD, fast mana, free counters, extra turns | Deterministic thresholds, clamped 2–4 | Yes | Estimate + reasons; warns in lobbies | Strong unflagged decks read B2; precons used for validation | Closed | Floor plus a few soft thresholds |
| ScrollVault | 53 GC, MLD, combos + fast mana, tutors, ramp, draw, interaction, instant ratio | Rules + 1,000-hand goldfish (raises only) | Bands only | Bracket, score ±range, two kill clocks, borderline flag | Self-reported 77.1% exact / 99.5% within one (n=1,229); cannot model locks | Closed | Simulation replaces the AI layer |
| Draftsim | GC, Spellbook combos by speed, MLD, looped turns | Deterministic | Yes (thresholds) | Bracket + triggers | Never B5 on purpose | Closed | Floor only |
| Playgroup.gg | GC, banned, MLD, turn chains, Spellbook combos | Rules + 1–10 power mapped to brackets | Mapping only | Bracket, GC-count win rates | Mapping "approximate on purpose" | Closed | Coarse power layer |
| EDHPowerLevel | Per-card demand "Impact", Scryfall prices | Popularity/price aggregate | No | PL /10, Efficiency, Score /1000 | No bracket logic; popularity ≠ power | Closed | Unrelated method |
| Commander Forge (GitHub) | Scryfall, Tagger tags, Spellbook export | Floor + weighted 0–100 "plays like" | Yes | Floor bracket + "plays like" band | Calibrated on 3 decks + 30 auto-builds | **MIT, TS** | Closest open analogue |
| **Our engine** | Scryfall bulk + oracle tags + Spellbook dump, refreshed daily | Local Node.js port of Spellbook ladder + WotC floor (GC, MLD, extra turns with house chaining rules, 2-card combos); no AI | Yes (our code) | Legal bracket 2–4 with reasons and cards; never B5; B1 vs B2 left to intent | About 1 ms, repeatable; port can drift from upstream; blind to unflagged strength | Our MIT repo | Matches DeckCheck's floor; lacks the score/Gate layer by design |

## Conclusion

The striking result is how little DeckCheck's minute-long, credit-metered scan adds on bracket legality. Its floor is our floor. Everything above that is one AI's grading of speed and lethality, and only the developer's own 23-deck test set supports it. The real gap our engine leaves is the one TableCommander names: **strong decks with no flagged cards read too low**. A "plays like" hint should target exactly that. Following Rebell Lily's experience, it should be **lethality-led** (Spellbook combos by speed, threat density), use fast mana, cheap tutors and free interaction as secondary density checks, and keep draw, ramp and interaction from oracle tags at low weight. It should be shown as **one coarse band with its contributing cards**, not a set of sub-scores, labelled "estimate" beside the "rule" bracket, and **omitted when Spellbook or tag data is stale or missing**. Like DeckCheck's score, it may suggest a deck plays above its bracket. Unlike DeckCheck, it should never change the legal number.

For code, Spellbook's backend and Commander Forge's weighted estimator are both MIT and safe to port with attribution, following Spellbook's credit-and-link etiquette for its data. nsmaassel, aeon-scorer, cedh-power and Melvin have no licence, so take ideas only. Avoid EDHREC, whose terms bar automated queries, and avoid price or popularity proxies and any LLM.

Calibrate on a pinned fixture set covering precons (DeckCheck used 59), upgraded lists and cEDH staples. Golden-master-test the band for each fixture so weight changes show up as diffs. DeckCheck's API DTI can serve as a **manual, occasional spot-check** for a handful of decks, read by a person and noted as dated qualitative evidence. Under its terms it cannot be a stored corpus, a CI dependency or a bulk benchmark, and committing `deckcheck.json` files the way mana-map does is the pattern to avoid. Finally, Spellbook changed `estimate_bracket.py` on **2026-12-10**, after its October commander-piece fix. Diff our port against upstream now and re-run the fixtures, and add an upstream-hash check to the daily data refresh so the next ladder change is caught automatically.
