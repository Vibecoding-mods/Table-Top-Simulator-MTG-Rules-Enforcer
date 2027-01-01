// Built-in decks hidden from the AI seat picker (the companion page's "Built-in decks" section): a hide keeps the file and
// every command, leaves the list, and comes back on Restore; custom decks and unknown ids are refused.
//   node tests/test_hidden_decks.js
const fs = require("fs");
const os = require("os");
const path = require("path");
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "mtg-hidden-"));
process.env.MTG_LOG_DIR = DIR; // (before the bridge loads: its state goes here, never to the repo's tmp/)
const harness = require("./bridge-harness");

let failed = 0, passed = 0;
const ok = (name, cond, why) => { if (cond) passed++; else { failed++; process.stdout.write(`FAIL ${name}${why ? `: ${why}` : ""}\n`); } };
const same = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

(async () => {
  // ── the file logic, on the real disk (this run's own folder) ──
  const P = require("../bridge/presets");
  ok("the state is kept in this run's own folder", P.CUSTOM_DIR.startsWith(DIR), P.CUSTOM_DIR);
  const ids = P.presetIds();
  const id = ids.find((x) => P.pickerVisible(x) && x.startsWith("precons/")) || ids.find((x) => P.pickerVisible(x));
  same("precondition: nothing hidden at first", P.hiddenDecks(), []);
  ok("hide: accepted", P.setDeckHidden(id, true) === true);
  same("hide: listed as hidden", P.hiddenDecks(), [id]);
  ok("hide: the deck's file is still there and still a preset", P.presetIds().includes(id) && fs.existsSync(P.presetFile(id)));
  P.setDeckHidden(id, true);
  same("hide: twice changes nothing", P.hiddenDecks(), [id]);
  ok("a deck that does not exist is refused", P.setDeckHidden("no_such_deck_x", true) === false && P.setDeckHidden(["a"], true) === false && P.setDeckHidden(undefined, true) === false);
  same("nothing was hidden by the refusals", P.hiddenDecks(), [id]);
  fs.writeFileSync(path.join(DIR, "hidden-decks.json"), "{not json");
  same("a broken file hides nothing (and does not throw)", P.hiddenDecks(), []);
  fs.writeFileSync(path.join(DIR, "hidden-decks.json"), JSON.stringify({ a: 1 }));
  same("a file that is not a list hides nothing", P.hiddenDecks(), []);
  fs.writeFileSync(path.join(DIR, "hidden-decks.json"), JSON.stringify([id, 5, null]));
  same("only text ids count", P.hiddenDecks(), [id]);
  ok("restore: accepted", P.setDeckHidden(id, false) === true);
  same("restore: nothing hidden", P.hiddenDecks(), []);
  P.setDeckHidden(id, true); // (left hidden: the bridge below reads this file)

  // ── the bridge: the seat list and the POST ──
  const h = harness.load();
  try {
    const st = h.B.toolsState();
    ok("bridge: the hidden deck is out of the seat list", !st.presets.includes(id) && st.presets.length > 3, id);
    same("bridge: and listed as hidden", st.hidden, [id]);
    const other = st.presets.find((p) => !p.startsWith("custom:"));
    const hide = h.B.onToolsPost({ kind: "hide-deck", name: other, hide: true });
    ok("bridge: a hide is accepted", hide.ok === true && /hidden/.test(hide.message), JSON.stringify(hide));
    ok("bridge: it writes hidden-decks.json", h.effects.some((e) => e.writeFileSync === "hidden-decks.json"));
    const back = h.B.onToolsPost({ kind: "hide-deck", name: id, hide: false });
    ok("bridge: a restore is accepted", back.ok === true && /back/.test(back.message), JSON.stringify(back));
    ok("bridge: a deck that does not exist is refused", h.B.onToolsPost({ kind: "hide-deck", name: "no_such_deck_x", hide: true }).ok === false);
    ok("bridge: a custom deck is refused (Delete is its way)", h.B.onToolsPost({ kind: "hide-deck", name: "custom:Mine", hide: true }).ok === false);
    ok("bridge: a name that is not text, or missing, is refused", h.B.onToolsPost({ kind: "hide-deck", name: ["a"], hide: true }).ok === false && h.B.onToolsPost({ kind: "hide-deck", hide: true }).ok === false);
    ok("bridge: a test deck (never in the picker) is refused", h.B.onToolsPost({ kind: "hide-deck", name: "ai_passive_lands", hide: true }).ok === false);
  } finally { harness.restore(); fs.rmSync(DIR, { recursive: true, force: true }); }
  process.stdout.write(`${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
