// bridge/playerstats.js: what each player did in a game, counted from the engine's events and the boards' cards, and the
// stats a kept game may hold (docs/leaderboard-tile-and-stats-spec.md).   node tests/test_playerstats.js
const S = require("../bridge/playerstats");
const L = require("../bridge/leaderboard");

let failed = 0, passed = 0;
const ok = (name, cond, why) => { if (cond) passed++; else { failed++; process.stdout.write(`FAIL ${name}${why ? `: ${why}` : ""}\n`); } };
const same = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

const card = (id, name, over = {}) => ({ id, identity: { name, isToken: !!over.token }, types: over.types || ["Creature"], subtypes: over.subtypes || [], manaCost: over.cost ?? "{1}{R}", text: over.text || "",
  controllerId: over.ctl || null });
const zone = (zone, ownerId, cards) => ({ zone, ownerId, cards });
const players = (a = "playing", b = "playing") => [{ id: "player-0", status: a }, { id: "player-1", status: b }];
const board = (zones, events = [], pl = players()) => ({ zones, players: pl, events });
const ev = (seq, o) => ({ seq, ...o });

const bolt = card("bolt", "Lightning Bolt", { types: ["Instant"], cost: "{R}" });
const gob = card("gob", "Goblin Guide", { types: ["Creature"], subtypes: ["Goblin"], cost: "{R}", ctl: "player-0" });
const bear = card("bear", "Grizzly Bears", { types: ["Creature"], subtypes: ["Bear"], cost: "{1}{G}", ctl: "player-1" });
const fog = card("fog", "Fog", { types: ["Instant"], cost: "{G}", text: "Prevent all combat damage that would be dealt this turn." });
const ench = card("ench", "Pacifism", { types: ["Enchantment"], subtypes: ["Aura"], cost: "{1}{W}" });
const wrath = card("wrath", "Swords to Plowshares", { types: ["Instant"], cost: "{W}" });
const base = (extra = []) => [zone("battlefield", "player-0", [gob]), zone("battlefield", "player-1", [bear]), ...extra];

// ── casts, colours, types, fogs ──
{
  const c = S.createCollector();
  c.feed(board(base([zone("hand", "player-0", [])]), [ev(1, { kind: "move", cardId: "x", from: "Hand", to: "Stack", ownerId: "player-0" })])); // (the first board: nothing before it counts)
  c.feed(board([...base(), zone("stack", "player-0", [card("gob2", "Goblin Chieftain", { subtypes: ["Goblin"], cost: "{1}{R}{R}" })])],
    [ev(2, { kind: "move", cardId: "gob2", from: "Hand", to: "Stack", ownerId: "player-0" })]));
  c.feed(board([...base(), zone("graveyard", "player-0", [bolt, fog, ench])],
    [ev(3, { kind: "move", cardId: "bolt", from: "Hand", to: "Stack", ownerId: "player-0" }), ev(4, { kind: "move", cardId: "fog", from: "Hand", to: "Stack", ownerId: "player-0" }),
      ev(5, { kind: "move", cardId: "ench", from: "Hand", to: "Stack", ownerId: "player-0" }), ev(6, { kind: "move", cardId: "bolt", from: "Stack", to: "Graveyard", ownerId: "player-0" })]));
  const r = c.result()["player-0"];
  same("a first board counts nothing", r.cast.creature, 1);
  same("a creature, two instants and an enchantment cast", [r.cast.creature, r.cast.instant, r.cast.enchantment, r.cast.sorcery], [1, 2, 1, 0]);
  same("a card leaving the stack is not a second cast", r.cast.instant, 2);
  same("the colours of what was cast (a fog is green, Pacifism white)", [r.colors.R, r.colors.G, r.colors.W], [2, 1, 1]);
  same("the creature type cast", r.ctypes, { Goblin: 1 });
  same("a fog: counted from its text", r.fogs, 1);
  same("a land cast-move adds no colour or type", [r.colors.C, Object.keys(r.ctypes).length], [0, 1]);
  same("the other player cast nothing", c.result()["player-1"].cast.creature, 0);
}
// a land play and a card moved from the stack are not casts; a copy (no zone it came from) is not a cast
{
  const c = S.createCollector();
  c.feed(board(base(), [ev(1, { kind: "move", cardId: "z", from: "Hand", to: "Battlefield", ownerId: "player-0" })]));
  const land = card("land", "Mountain", { types: ["Land"], cost: "" });
  c.feed(board([...base(), zone("stack", "player-0", [land])], [ev(2, { kind: "move", cardId: "land", from: "Hand", to: "Stack", ownerId: "player-0" }), ev(3, { kind: "move", cardId: "gob", from: null, to: "Stack", ownerId: "player-0" })]));
  same("a land and a copy are not casts", [Object.values(c.result()["player-0"].cast).reduce((a, b) => a + b, 0), c.result()["player-0"].colors.C], [0, 0]);
  const rock = card("rock", "Mind Stone", { types: ["Artifact"], cost: "" });
  c.feed(board([...base(), zone("stack", "player-0", [rock])], [ev(4, { kind: "move", cardId: "rock", from: "Hand", to: "Stack", ownerId: "player-0" })]));
  same("a spell with no coloured mana is colourless", [c.result()["player-0"].colors.C, c.result()["player-0"].cast.artifact], [1, 1]);
}

// ── damage ──
{
  const c = S.createCollector();
  c.feed(board([...base(), zone("graveyard", "player-0", [bolt])], []));
  c.feed(board([...base(), zone("graveyard", "player-0", [bolt])], [
    ev(1, { kind: "damage", sourceCardId: "gob", targetPlayerId: "player-1", amount: 2, combat: true }),
    ev(2, { kind: "damage", sourceCardId: "bolt", targetPlayerId: "player-1", amount: 3 }),
    ev(3, { kind: "damage", sourceCardId: "gob", targetCardId: "bear", amount: 2 }),
    ev(4, { kind: "damage", sourceCardId: "gob", targetPlayerId: "player-0", amount: 5 }), // (to its own player: not output)
    ev(5, { kind: "damage", sourceCardId: "bear", targetPlayerId: "player-0", amount: 4 }),
    ev(6, { kind: "damage", sourceCardId: "gob", targetPlayerId: "player-1", amount: 0 }),
  ]));
  const a = c.result()["player-0"], b = c.result()["player-1"];
  same("damage by what dealt it: creatures 4, a spell 3", [a.dmg.total, a.dmg.creature, a.dmg.spell, a.dmg.planeswalker, a.dmg.enchantment, a.dmg.other], [7, 4, 3, 0, 0, 0]);
  same("the other player's creature damage", [b.dmg.total, b.dmg.creature], [4, 4]);
}
{
  const c = S.createCollector();
  const pw = card("pw", "Chandra", { types: ["Planeswalker"], ctl: "player-0" }), en = card("en", "Sulfuric Vortex", { types: ["Enchantment"], ctl: "player-0" }), art = card("art", "Mind Stone", { types: ["Artifact"], ctl: "player-0" });
  const zs = [...base(), zone("battlefield", "player-0", [pw, en, art])];
  c.feed(board(zs, []));
  c.feed(board(zs, [ev(1, { kind: "damage", sourceCardId: "pw", targetPlayerId: "player-1", amount: 2 }), ev(2, { kind: "damage", sourceCardId: "en", targetPlayerId: "player-1", amount: 3 }), ev(3, { kind: "damage", sourceCardId: "art", targetPlayerId: "player-1", amount: 1 })]));
  const a = c.result()["player-0"];
  same("planeswalker, enchantment and other damage", [a.dmg.planeswalker, a.dmg.enchantment, a.dmg.other, a.dmg.total], [2, 3, 1, 6]);
}

// ── destroy / exile ──
{
  const c = S.createCollector();
  const tok = card("tok", "Soldier", { token: true, ctl: "player-1" });
  const mine = card("mine", "Mine", { ctl: "player-0" });
  const zs = [...base(), zone("battlefield", "player-1", [tok]), zone("battlefield", "player-0", [mine]), zone("graveyard", "player-0", [wrath])];
  c.feed(board(zs, []));
  c.feed(board(zs, [
    ev(1, { kind: "move", cardId: "bear", from: "Battlefield", to: "Graveyard", how: "destroyed", causeCardId: "wrath", ownerId: "player-1" }),
    ev(2, { kind: "move", cardId: "bear", from: "Battlefield", to: "Exile", causeCardId: "wrath", ownerId: "player-1" }),
    ev(3, { kind: "move", cardId: "tok", from: "Battlefield", to: "Exile", causeCardId: "wrath", ownerId: "player-1" }),
    ev(4, { kind: "move", cardId: "mine", from: "Battlefield", to: "Graveyard", how: "destroyed", causeCardId: "wrath", ownerId: "player-0" }),
    ev(5, { kind: "move", cardId: "bear", from: "Battlefield", to: "Graveyard", how: "sacrificed", causeCardId: "wrath", ownerId: "player-1" }),
    ev(6, { kind: "move", cardId: "bear", from: "Battlefield", to: "Graveyard", how: "destroyed", ownerId: "player-1" }),
  ]));
  same("an opponent's permanent destroyed or exiled by my card counts; a token, my own, a sacrifice and a death with no cause do not", c.result()["player-0"].removal, 2);
}

// ── tokens ──
{
  const c = S.createCollector();
  const t1 = card("t1", "Spirit", { token: true, ctl: "player-0" }), t2 = card("t2", "Zombie", { token: true, ctl: "player-1" });
  c.feed(board([...base(), zone("battlefield", "player-0", [t1])], []));
  c.feed(board([...base(), zone("battlefield", "player-0", [t1])], []));
  c.feed(board([...base(), zone("battlefield", "player-0", [t1]), zone("battlefield", "player-1", [t2])], []));
  same("a token on the first board is not created in the game; a later one is, for its controller", [c.result()["player-0"].tokens, c.result()["player-1"].tokens], [0, 1]);
}

// ── kills and deaths ──
{
  const c = S.createCollector();
  c.feed(board(base(), []));
  c.feed(board(base(), [ev(1, { kind: "damage", sourceCardId: "gob", targetPlayerId: "player-1", amount: 20, combat: true })], players("playing", "lost")));
  c.feed(board(base(), [], players("playing", "lost")));
  same("a player out after damage: a death, and the kill to whose damage hit last (once)", [c.result()["player-1"].deaths, c.result()["player-0"].kills, c.result()["player-0"].deaths], [1, 1, 0]);
  const d = S.createCollector();
  d.feed(board(base(), []));
  d.feed(board(base(), [ev(1, { kind: "damage", sourceCardId: "gob", targetPlayerId: "player-1", amount: 1 })], players("playing", "conceded")));
  same("a concede is a death and nobody's kill", [d.result()["player-1"].deaths, d.result()["player-0"].kills], [1, 0]);
  const e = S.createCollector();
  e.feed(board(base(), []));
  e.feed(board(base(), [], players("playing", "lost")));
  same("a loss no damage explains is a death and nobody's kill", [e.result()["player-1"].deaths, e.result()["player-0"].kills], [1, 0]);
}

{
  const c = S.createCollector();
  c.feed(board(base(), []));
  c.feed(board(base(), [ev(1, { kind: "damage", sourceCardId: "gob", targetPlayerId: "player-1", amount: 3 })]));
  c.feed(board(base(), []));
  c.feed(board(base(), []));
  c.feed(board(base(), [], players("playing", "lost")));
  same("old damage then a loss some boards later (poison, deck-out) is nobody's kill", [c.result()["player-1"].deaths, c.result()["player-0"].kills], [1, 0]);
  const d = S.createCollector();
  d.feed(board(base(), []));
  d.feed(board(base(), [ev(1, { kind: "damage", sourceCardId: "gob", targetPlayerId: "player-1", amount: 3 })]));
  d.feed(board(base(), [], players("playing", "lost")));
  same("damage on the board before the loss still is the kill", d.result()["player-0"].kills, 1);
  const e = S.createCollector();
  const stolen = card("steal", "Bribed Bear", { cost: "{1}{G}" });
  e.feed(board(base(), []));
  e.feed(board([...base(), { zone: "stack", ownerId: "player-1", cards: [{ ...stolen, controllerId: "player-0" }] }], [ev(1, { kind: "move", cardId: "steal", from: "Hand", to: "Stack", ownerId: "player-1" })]));
  same("a spell cast by someone else (Bribery) is the caster's, not the owner's", [e.result()["player-0"].cast.creature, e.result()["player-1"].cast.creature], [1, 0]);
}

// ── the feed fell behind, commanders, no feed ──
{
  const c = S.createCollector();
  c.feed(board(base(), [ev(5, { kind: "damage", sourceCardId: "gob", targetPlayerId: "player-1", amount: 1 })]));
  c.feed(board(base(), [ev(9, { kind: "damage", sourceCardId: "gob", targetPlayerId: "player-1", amount: 1 })]));
  same("a gap in the event numbers is counted as missed, not guessed", [c.missed(), c.result()["player-0"].dmg.total], [3, 1]);
  const k = S.createCollector();
  k.feed(board([zone("command", "player-0", [card("cmd", "Kykar, Wind's Fury", { types: ["Creature"] })]), zone("command", "player-1", [card("pl", "Some Plane", { types: ["Plane"] })])], []));
  const many = S.createCollector();
  many.feed(board([zone("command", "player-0", ["a1", "a2", "a3", "a4", "a5", "a6"].map((i) => card(i, "Cmd " + i)))], []));
  same("at most 4 commanders are kept", many.result()["player-0"].commanders.length, 4);
  same("the commander is noted, a plane is not", [k.result()["player-0"].commanders, k.result()["player-1"].commanders], [["Kykar, Wind's Fury"], []]);
  const n = S.createCollector();
  n.feed({ zones: base(), players: players() });
  n.feed({ zones: base(), players: players() });
  ok("no event feed: nothing counted, nothing thrown", n.result()["player-0"].dmg.total === 0);
}

// ── what a kept game may hold ──
{
  const evil = S.cleanStats({ cast: { creature: 5, instant: -1, sorcery: "9", enchantment: 1e9, artifact: 2.5 }, tokens: 3, kills: 1, dmg: { total: 40, creature: 40, __proto__: { x: 1 } },
    ctypes: { "<b>Elf</b>": 4, "Goblin": 2, "": 9, "Wizard": "many" }, commanders: ["<i>Kykar</i>", "Atraxa", "A", "B", "C", "D"], colors: { R: 3, X: 99 }, extra: "junk" });
  same("hostile stats: only known whole numbers kept", [evil.cast.creature, evil.cast.instant, evil.cast.sorcery, evil.cast.enchantment, evil.cast.artifact, evil.tokens, evil.kills, evil.dmg.total], [5, 0, 0, 0, 0, 3, 1, 40]);
  same("hostile stats: names cleaned, a bad count dropped, 4 commanders at most, unknown keys gone", [evil.ctypes, evil.commanders, "extra" in evil, "X" in evil.colors, evil.colors.R], [{ Elf: 4, Goblin: 2 }, ["Kykar", "Atraxa", "A", "B"], false, false, 3]);
  ok("not an object: none", S.cleanStats(null) === null && S.cleanStats("x") === null && S.cleanStats(7) === null);
}

// ── the sum and the most played ──
{
  const a = S.newStats(), b = S.newStats();
  a.cast.creature = 3; a.cast.instant = 1; a.colors.R = 4; a.colors.G = 1; a.ctypes = { Goblin: 3, Elf: 1 }; a.commanders = ["Krenko"]; a.dmg.total = 10; a.kills = 1;
  b.cast.creature = 2; b.cast.instant = 4; b.colors.R = 1; b.colors.G = 3; b.ctypes = { Elf: 3 }; b.commanders = ["Krenko", "Atraxa"]; b.dmg.total = 5; b.deaths = 1;
  const t = S.addUp([a, b, null]);
  same("summed over two games", [t.games, t.cast.creature, t.cast.instant, t.dmg.total, t.kills, t.deaths], [2, 5, 5, 15, 1, 1]);
  same("most played: colour, creature type, spell type, commander", t.most, { color: "R", creatureType: "Elf", spellType: "creature", commander: "Krenko" });
  const tie = S.newStats(); tie.ctypes = { Zebra: 2, Ape: 2 };
  same("a tie goes to the name first in the alphabet", S.addUp([tie]).most.creatureType, "Ape");
  same("nothing played: nothing most played", S.addUp([S.newStats()]).most, { color: null, creatureType: null, spellType: null, commander: null });
  same("no games: the words say so", S.statsLines("Anne", { wins: 0, losses: 0, draws: 0 }, S.addUp([])), ["Anne: no stats yet."]);
  const lines = S.statsLines("Anne", { wins: 3, losses: 1, draws: 1 }, t);
  ok("the chat words: record, casts, damage, most played", lines.length === 4 && /3-1-1 in 2 games/.test(lines[0]) && /5 creatures, 5 instants/.test(lines[1]) && /damage: 15/.test(lines[2]) && /red, Elf, creature, Krenko/.test(lines[3]), lines.join(" | "));
}

// ── through the leaderboard: kept with the game, summed by profile, and the same for an imported file ──
{
  let clock = Date.UTC(2026, 11, 30, 12, 0, 0);
  const lb = L.createLeaderboard({ now: () => (clock += 60000), newId: () => "aaaaaaaaaaaa" });
  const A = "76561190000000001", B = "76561190000000002", C = "76561190000000003";
  const st = (n) => { const s = S.newStats(); s.cast.creature = n; s.dmg.total = n * 2; s.commanders = ["Krenko"]; return s; };
  lb.record({ gameId: "s1", players: [{ steam: A, name: "Anne", result: "win", stats: st(3) }, { steam: B, name: "Ben", result: "loss", stats: st(1) }] });
  lb.record({ gameId: "s2", players: [{ steam: A, name: "Anne", result: "loss", stats: st(2) }, { steam: C, name: "Cara", result: "win", stats: st(5) }] });
  lb.record({ gameId: "s3", players: [{ steam: A, name: "Anne", result: "win" }, { steam: B, name: "Ben", result: "loss" }] });
  const all = lb.profile(A, null), pod = lb.profile(A, [A, B].join(","));
  same("a profile across every pod: record, games, summed stats (a game with no stats adds none)", [all.record, all.games, all.stats.games, all.stats.cast.creature, all.stats.dmg.total], [{ wins: 2, losses: 1, draws: 0 }, 3, 2, 5, 10]);
  same("a profile for one pod", [pod.record, pod.games, pod.stats.cast.creature], [{ wins: 2, losses: 0, draws: 0 }, 2, 3]);
  ok("no games: no profile", lb.profile("76561190000000009", null) === null);
  const file = lb.exportPod([A, B].join(",")).file;
  const other = L.createLeaderboard({ now: () => (clock += 60000), newId: () => "bbbbbbbbbbbb" });
  other.record({ gameId: "own1", players: [{ steam: A, name: "Anne", result: "win" }, { steam: B, name: "Ben", result: "loss" }] });
  const r = other.importFile(file, { pods: [[A, B].join(",")] });
  same("an imported game brings its stats", [r.added, other.profile(A, null).stats.cast.creature], [2, 3]);
}

process.stdout.write(`${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
