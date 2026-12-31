// What each player did in one game, counted from the engine's own event feed (GameViewDto.events: damage entries with
// their source card, moves with their cause) and the board's cards (docs/leaderboard-tile-and-stats-spec.md).
// One collector per game: feed(pub) on every board, result() at the end gives { slot: stats }. Nothing here reads
// or writes a file. A feed that has fallen behind (a gap in the numbers) is not guessed at: that stretch is skipped
// and counted in `missed` (a figure is never more than what was seen, and may be less: a spell that came and went
// between two boards was never on one, so its cast, colours and damage are not counted).
const TYPE_KEYS = ["creature", "instant", "sorcery", "enchantment", "artifact", "planeswalker"];
const COLORS = ["W", "U", "B", "R", "G"];
const FOG = /\bprevent all combat damage\b/i;

const newStats = () => ({
  cast: { creature: 0, instant: 0, sorcery: 0, enchantment: 0, artifact: 0, planeswalker: 0 },
  tokens: 0, fogs: 0, removal: 0, kills: 0, deaths: 0,
  dmg: { total: 0, creature: 0, planeswalker: 0, spell: 0, enchantment: 0, other: 0 },
  colors: { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 }, ctypes: {}, commanders: [],
});

// the kind of source a damage entry has: creature, planeswalker, spell (instant or sorcery), enchantment, other
function sourceKind(types) {
  if (types.includes("Creature")) return "creature";
  if (types.includes("Planeswalker")) return "planeswalker";
  if (types.includes("Instant") || types.includes("Sorcery")) return "spell";
  if (types.includes("Enchantment")) return "enchantment";
  return "other";
}

function createCollector() {
  const stats = {}; // slot -> stats
  const info = new Map(); // card id -> { name, types, subtypes, cost, text, ctl, owner, token }
  let seq = null; // the last event number seen
  let missed = 0;
  let started = false;
  const of = (slot) => (slot ? (stats[slot] ??= newStats()) : null);
  const ctlOf = (id) => { const c = info.get(id); return c ? c.ctl || c.owner : null; };
  let feeds = 0; // boards fed so far
  const lastHit = {}; // player slot -> { by: slot, feed } the latest damage to them

  function learn(pub) {
    for (const z of pub.zones || []) for (const c of z.cards || []) {
      if (!c || !c.id || !c.identity) continue;
      const was = info.get(c.id);
      const ctl = z.zone === "battlefield" || z.zone === "stack" ? (c.controllerId || z.ownerId) : was?.ctl || null;
      info.set(c.id, { name: was?.name || c.identity.name, types: c.types || was?.types || [], subtypes: c.subtypes || was?.subtypes || [],
        cost: String(c.manaCost || was?.cost || ""), text: String(c.text || was?.text || ""), ctl: ctl || was?.ctl || null, owner: was?.owner || z.ownerId || null,
        token: !!c.identity.isToken, zone: z.zone, seen: was?.seen || false });
    }
  }

  function noteCast(id, slot) {
    const c = info.get(id), s = of(slot);
    if (!c || !s || c.types.includes("Land")) return;
    for (const t of TYPE_KEYS) if (c.types.some((x) => String(x).toLowerCase() === t)) s.cast[t]++;
    const pips = new Set([...c.cost.matchAll(/[WUBRG]/g)].map((m) => m[0]));
    if (pips.size) for (const p of pips) s.colors[p]++; else s.colors.C++;
    if (c.types.includes("Creature")) for (const t of c.subtypes) s.ctypes[t] = (s.ctypes[t] || 0) + 1;
    if ((c.types.includes("Instant") || c.types.includes("Sorcery")) && FOG.test(c.text)) s.fogs++;
  }

  // a token that arrived: a battlefield token not seen on a board before (count: false marks them without counting)
  function tokensPass(pub, count) {
    for (const z of pub.zones || []) if (z.zone === "battlefield") for (const c of z.cards || []) {
      const k = info.get(c.id);
      if (!k || k.seen) continue;
      k.seen = true;
      if (count && k.token && k.ctl) of(k.ctl).tokens++;
    }
  }

  return {
    // one board's pub (the zones, the players, the events since the last board)
    feed(pub) {
      learn(pub);
      feeds++;
      const events = Array.isArray(pub.events) ? pub.events : null;
      // (the commanders: the command zone's non-plane cards, noted once per game, when the first board shows them)
      if (!started) {
        started = true;
        for (const z of pub.zones || []) if (z.zone === "command") for (const c of z.cards || []) {
          const s = of(z.ownerId);
          if (s && c.identity && !(c.types || []).some((t) => t === "Plane" || t === "Phenomenon" || t === "Scheme" || t === "Conspiracy") && !s.commanders.includes(c.identity.name) && s.commanders.length < 4) s.commanders.push(c.identity.name);
        }
      }
      for (const p of pub.players || []) of(p.id);
      if (!events) return;
      if (seq == null) { seq = events.length ? events[events.length - 1].seq : 0; tokensPass(pub, false); return; } // (the first board: nothing before it counts)
      if (events.length && events[0].seq > seq + 1) missed += events[0].seq - seq - 1;
      const fresh = events.filter((e) => e.seq > seq);
      if (events.length) seq = Math.max(seq, events[events.length - 1].seq);
      for (const e of fresh) {
        if (e.kind === "damage") {
          if (!(e.amount > 0) || !e.sourceCardId) continue;
          const dealer = ctlOf(e.sourceCardId), src = info.get(e.sourceCardId);
          if (!dealer || !src) continue;
          const victim = e.targetPlayerId || ctlOf(e.targetCardId);
          if (victim === dealer) continue; // (one's own side: not damage output)
          const s = of(dealer);
          s.dmg.total += e.amount;
          s.dmg[sourceKind(src.types)] += e.amount;
          if (e.targetPlayerId) lastHit[e.targetPlayerId] = { by: dealer, feed: feeds };
          continue;
        }
        if (!e.cardId) continue;
        if (e.to === "Stack" && e.from && e.from !== "Stack") { noteCast(e.cardId, ctlOf(e.cardId) || e.ownerId); continue; } // (whoever controls it on the stack cast it: Bribery, Gonti)
        if (e.from === "Battlefield" && (e.how === "destroyed" || e.to === "Exile") && e.causeCardId && e.causeCardId !== e.cardId) {
          const by = ctlOf(e.causeCardId), mine = ctlOf(e.cardId);
          if (by && mine && by !== mine && !info.get(e.cardId)?.token) of(by).removal++;
        }
      }
      tokensPass(pub, true);
      // (a player who is out now: a death; a kill only for the player whose damage was the last to hit them, in this board or
      // the one before: a poisoning or a deck-out long after some old damage is nobody's kill)
      for (const p of pub.players || []) {
        const s = of(p.id);
        if (!s || s.out || (p.status !== "lost" && p.status !== "conceded")) continue;
        s.out = true;
        s.deaths++;
        const hit = p.status === "lost" ? lastHit[p.id] : null;
        if (hit && hit.by !== p.id && hit.feed >= feeds - 1) of(hit.by).kills++;
      }
    },
    missed: () => missed,
    // { slot: stats } with the bookkeeping left out; ctypes cut to the most played
    result() {
      const out = {};
      for (const [slot, s] of Object.entries(stats)) {
        const types = Object.entries(s.ctypes).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 8);
        out[slot] = { ...s, out: undefined, ctypes: Object.fromEntries(types) };
        delete out[slot].out;
      }
      return out;
    },
  };
}

// ── what a kept game's stats may hold (an imported file is never trusted) ──
const num = (v) => (Number.isInteger(v) && v >= 0 && v <= 100000 ? v : 0);
const word = (s) => String(s ?? "").replace(/<[^>]*>/g, "").replace(/[\x00-\x1f\x7f<>\[\]"`\\&{}]/g, "").trim().slice(0, 40);
function cleanStats(s) {
  if (!s || typeof s !== "object") return null;
  const out = newStats();
  for (const k of TYPE_KEYS) out.cast[k] = num(s.cast?.[k]);
  for (const k of ["tokens", "fogs", "removal", "kills", "deaths"]) out[k] = num(s[k]);
  for (const k of Object.keys(out.dmg)) out.dmg[k] = num(s.dmg?.[k]);
  for (const k of Object.keys(out.colors)) out.colors[k] = num(s.colors?.[k]);
  if (s.ctypes && typeof s.ctypes === "object") for (const [k, v] of Object.entries(s.ctypes).slice(0, 8)) { const w = word(k); if (w && num(v)) out.ctypes[w] = num(v); }
  if (Array.isArray(s.commanders)) out.commanders = s.commanders.slice(0, 4).map(word).filter(Boolean);
  return out;
}

// the sum of many games' stats for one player, and the "most played" answers
function addUp(list) {
  const t = newStats();
  t.games = 0;
  for (const s of list) {
    if (!s) continue;
    t.games++;
    for (const k of TYPE_KEYS) t.cast[k] += s.cast[k];
    for (const k of ["tokens", "fogs", "removal", "kills", "deaths"]) t[k] += s[k];
    for (const k of Object.keys(t.dmg)) t.dmg[k] += s.dmg[k];
    for (const k of Object.keys(t.colors)) t.colors[k] += s.colors[k];
    for (const [k, v] of Object.entries(s.ctypes)) t.ctypes[k] = (t.ctypes[k] || 0) + v;
    for (const c of s.commanders) t.commanders.push(c);
  }
  const top = (o) => Object.entries(o).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] || null;
  const count = {};
  for (const c of t.commanders) count[c] = (count[c] || 0) + 1;
  t.most = { color: top(t.colors), creatureType: top(t.ctypes), spellType: top(Object.fromEntries(TYPE_KEYS.map((k) => [k, t.cast[k]]))), commander: top(count) };
  return t;
}

const COLOR_WORDS = { W: "white", U: "blue", B: "black", R: "red", G: "green", C: "colourless" };
// chat words for a player's card: a few short lines
function statsLines(name, rec, t) {
  if (!t.games) return [`${name}: no stats yet.`];
  const m = t.most;
  const casts = TYPE_KEYS.filter((k) => t.cast[k]).map((k) => `${t.cast[k]} ${k}${t.cast[k] === 1 ? "" : "s"}`).join(", ") || "none";
  return [
    `${name}: ${rec.wins}-${rec.losses}${rec.draws ? `-${rec.draws}` : ""} in ${t.games} game${t.games === 1 ? "" : "s"}; ${t.kills} kill${t.kills === 1 ? "" : "s"}, ${t.deaths} death${t.deaths === 1 ? "" : "s"}`,
    `cast: ${casts}; ${t.tokens} token${t.tokens === 1 ? "" : "s"}; ${t.fogs} fog${t.fogs === 1 ? "" : "s"}; ${t.removal} destroy/exile`,
    `damage: ${t.dmg.total} (creatures ${t.dmg.creature}, planeswalkers ${t.dmg.planeswalker}, instants/sorceries ${t.dmg.spell}, enchantments ${t.dmg.enchantment})`,
    `most played: ${[m.color ? COLOR_WORDS[m.color] : null, m.creatureType, m.spellType, m.commander].filter(Boolean).join(", ") || "nothing yet"}`,
  ];
}

module.exports = { createCollector, cleanStats, addUp, statsLines, newStats, TYPE_KEYS };
