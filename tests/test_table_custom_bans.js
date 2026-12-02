// Custom bans on the table (docs/custom-bans-spec.md; tools/engine-renderer.lua onMtgBanSearch / onMtgSetupCustomBans /
// engineCustomBansChat / engineOnCustomBans, make-engine-copy.js's engineChat), on the fake TTS:
//  - the "Ban search" box and the Custom bans button on the setup tile's east strip, "?" before the bridge's count;
//  - the host's search from the box (on losing focus, or at once on Enter's line break), the box cleared, sent once;
//  - a non-host typing: told, cleared, nothing sent; "mtg ban <text>" (host, capitals kept), "mtg bans";
//  - the Custom bans button: the Notebook tab's text sent, with the host flag (a non-host's too);
//  - the bridge's customBans: the tab written then rewritten (found by its title), the label, the presser's line,
//    READY cleared and said between games, kept mid-game ("for the next game");
//  - engineSetupIntact: no redraw over 10 heals; a wiped box or button drawn again; all hidden during a game;
//  - the spots: both tables' profiles, the box 10 from the button, clear of the other east-strip buttons.
//   node tests/test_table_custom_bans.js        (TABLE_SAVE=<save.json> to test a given save)
const fs = require("fs");
const path = require("path");
const { simulate } = require("./lua/run-sim");
const { buildSave } = require("./golden/table-run");

const save = process.env.TABLE_SAVE ? JSON.parse(fs.readFileSync(process.env.TABLE_SAVE, "utf8")) : buildSave();
const s1 = JSON.parse(fs.readFileSync(path.join(__dirname, "golden", "fixtures", "table-stream-1v1.json"), "utf8"));
let failed = 0, passed = 0;
const ok = (name, cond, why) => { if (cond) passed++; else { failed++; console.log(`FAIL ${name}${why !== undefined ? `: ${String(why).slice(0, 600)}` : ""}`); } };
const q = (lua, mark, frames) => ({ lua, mark, ...(frames != null ? { frames } : {}) });
const step = (r, mark) => r.steps.find((s) => s.step === mark) || {};
const valueOf = (r, mark) => step(r, mark).value;
const fxOf = (r, mark) => step(r, mark).fx || [];
const told = (r, mark) => fxOf(r, mark).filter((l) => /broadcast/.test(l)).join(" | ");
const msg = (t, o, mark) => ({ msg: { t, json: JSON.stringify({ t, ...o }) }, ...(mark ? { mark } : {}) });

const sentLog = 'local real = engineSend __sent = {} engineSend = function(t, p) __sent[#__sent + 1] = t .. " " .. JSON.encode(p or {}) return real(t, p) end';
const sent = (mark) => q('local s = table.concat(__sent, "\\n") __sent = {} return s', mark);
const sentOf = (r, mark) => String(valueOf(r, mark) || "").split("\n").filter((l) => l && !l.startsWith('hello {"again":true')).join("\n");
const sentJson = (r, mark) => { const l = sentOf(r, mark); return l.startsWith("custombans ") && !l.includes("\n") ? JSON.parse(l.slice(11)) : null; };
const T = 'local t = nil for _, o in ipairs(getObjects()) do if o.getGMNotes() == "mtgsetup" then t = o end end';
const tile = (mark) => q(`${T} local l = {} for _, b in ipairs(t.getButtons() or {}) do l[#l + 1] = b.click_function .. "=" .. b.label end for _, i in ipairs(t.getInputs() or {}) do l[#l + 1] = "input:" .. i.input_function .. "=" .. i.label .. "=" .. tostring(i.value) end return table.concat(l, ";")`, mark);
// type into the tile's box: value, selected (as TTS calls the input function)
const type_ = (color, value, selected, mark) => q(`__sent = {} ${T} __sim.typeInput(t, 0, "${color}", ${JSON.stringify(value)}, ${selected})`, mark);
const boxValue = (mark) => q(`${T} local i = t.getInputs()[1] return i and ("[" .. tostring(i.value) .. "]") or "no box"`, mark);
const notebook = (mark) => q('local t = {} for _, n in ipairs(Notes.getNotebookTabs()) do t[#t + 1] = n.index .. ":" .. n.title .. "=" .. n.body end return table.concat(t, "\\n####\\n")', mark);
const readyAll = '__sent = {} engineReadyState.Blue = "ready" engineReadyState.White = "ready" ';
const readyLeft = (mark) => q('return tostring(engineReadyState.Blue) .. "," .. tostring(engineReadyState.White)', mark);
const btn = (r, mark, click) => { const m = String(valueOf(r, mark) || "").split(";").find((b) => b.startsWith(`${click}=`)); return m ? m.slice(click.length + 1) : null; };
const box = (r, mark) => String(valueOf(r, mark) || "").split(";").filter((b) => b.startsWith("input:"));
const BODY = "Custom bans (house rules, every format): 3 rules, 41 cards. Host only.\n\nAdd:\n\n\nBanned now:\n[x] Card: Sol Ring\n[x] Colour: Blue (every card with blue in its colour identity)\n[x] Text: \"that many\" (38 cards today, and any printed later)";

const r = simulate({ save, seated: ["Blue", "White"], host: "Blue", steps: [{ lua: "setEngineMode(true)", frames: 120 },
  q(sentLog, "wrap"), tile("tile at load"),
  q(`${T} local i = t.getInputs()[1] local p = t.positionToWorld(Vector(-i.position.x, i.position.y, i.position.z)) local b = nil for _, x in ipairs(t.getButtons()) do if x.click_function == "onMtgSetupCustomBans" then b = x end end
    local w = t.positionToWorld(Vector(-b.position.x, b.position.y, b.position.z)) return string.format("%.1f,%.1f|%.1f,%.1f|%d|%d|%s", p.x, p.z, w.x, w.z, i.rotation[2], b.rotation[2], tostring(i.function_owner == Global))`, "spots"),
  // the host's box: typing does nothing; losing focus sends, clears
  type_("Blue", "Sol R", true, "blue types"), sent("blue types sent"),
  type_("Blue", "  Sol Ring ", false, "blue leaves"), sent("blue leaves sent"), boxValue("box after blue"),
  type_("Blue", "", false, "blue leaves empty"), sent("blue empty sent"),
  // a pasted line break inside the text: a space
  type_("Blue", "keyword:\nflying", false, "blue pastes"), sent("blue pastes sent"),
  // Enter: a line break sends at once; the focus loss that follows with the old text is not a second search
  type_("Blue", "that many\n", true, "blue enter"), sent("blue enter sent"), boxValue("box after enter"),
  type_("Blue", "that many\n", false, "blue leaves after enter"), sent("blue leaves after enter sent"),
  // a non-host: told, cleared, nothing sent
  q('engineReadyState.White = "ready"', "white ready"),
  type_("White", "Sol Ring", false, "white types"), sent("white types sent"), boxValue("box after white"), readyLeft("ready after white"),
  // typed
  q('__sent = {} engineChat("mtg ban  Rhystic Study ", Player.Blue)', "mtg ban"), sent("mtg ban sent"),
  q('__sent = {} engineChat("mtg ban Rhystic Study", Player.White)', "white mtg ban"), sent("white mtg ban sent"),
  q('__sent = {} engineChat("mtg ban", Player.Blue)', "mtg ban empty"), sent("mtg ban empty sent"),
  q('engineChat("mtg bans", Player.White)', "bans before"),
  // the button: the tab as written, with the host flag
  q('__sent = {} onMtgSetupCustomBans(nil, "Blue")', "blue presses no tab"), sent("blue presses no tab sent"),
  q('Notes.addNotebookTab({ title = "Sideboard", body = "4 Duress" })', "own tab"),
  // the bridge's first answer (as after hello): the tab added beside the table's own, no change, nothing said
  q(readyAll, "ready before first"),
  msg("customBans", { rules: 0, cards: 0, body: "Add:\nSol Ring\n[x] ALL", changed: false }, "answer 0"), notebook("tab 0"), readyLeft("ready after answer 0"),
  q('__sent = {} onMtgSetupCustomBans(nil, "Blue")', "blue presses"), sent("blue presses sent"),
  q('__sent = {} onMtgSetupCustomBans(nil, "White")', "white presses"), sent("white presses sent"),
  // the bridge's answer between games: the tab rewritten, the label, the line, READY again
  q(readyAll, "both ready"),
  msg("customBans", { rules: 3, cards: 41, body: BODY, said: "Added Sol Ring.", color: "Blue", changed: true }, "answer 1"),
  notebook("tab 1"), tile("tile 1"), readyLeft("ready after answer 1"),
  q('engineChat("mtg bans", Player.White)', "bans after"),
  // a non-host's press: the body back, no change, READY kept
  q(readyAll, "both ready 2"),
  msg("customBans", { rules: 3, cards: 41, body: BODY, said: "[MTG] Custom bans: 3 rules. Only the host can change them.", color: "White", changed: false }, "answer 2"),
  readyLeft("ready after answer 2"), notebook("tab 2"),
  // the list hash: kept from a written tab and sent back; a non-host's answer (write false) leaves the host's ticking alone
  msg("customBans", { rules: 3, cards: 41, body: BODY, list: "h1", changed: false }, "answer list"),
  q('__sent = {} onMtgSetupCustomBans(nil, "Blue")', "press with list"), sent("press with list sent"),
  q('Notes.editNotebookTab({ index = 1, title = "Custom bans", body = "host ticking", color = "Grey" })', "host ticks"),
  msg("customBans", { rules: 3, cards: 41, body: BODY, list: "h2", write: false, said: "Custom bans: 3 rules", color: "White", changed: false }, "answer no write"),
  notebook("tab no write"), q('__sent = {} onMtgSetupCustomBans(nil, "Blue")', "press after no write"), sent("press after no write sent"),
  msg("customBans", { rules: 1, cards: 1, body: "Banned now:\n[x] Card: Sol Ring", changed: true }, "answer one rule"), tile("tile one rule"),
  // (no change, so nothing else redraws the tile: only the label in the redraw signature does)
  msg("customBans", { rules: 2, cards: 2, changed: false }, "answer quiet"),
  msg("customBans", { rules: 0, cards: 0, body: "Banned now:\n(none)", changed: true }, "answer none"), tile("tile none"), notebook("tab none"),
  // the heal: nothing redrawn over 10 heals; a wiped box or button drawn again
  q('return tostring(engineSetupIntact())', "intact"),
  { frames: 1220, mark: "ten heals" },
  q(`${T} t.removeInput(0) return tostring(engineSetupIntact())`, "wipe box", 130), tile("tile box healed"),
  q(`${T} for i, b in ipairs(t.getButtons()) do if b.click_function == "onMtgSetupCustomBans" then t.removeButton(i - 1) break end end return tostring(engineSetupIntact())`, "wipe button", 130), tile("tile button healed"),
  // in a game: hidden; a change is for the next game, READY kept
  { msg: { t: s1[0].t, json: s1[0].json } }, { msg: { t: s1[3].t, json: s1[3].json } },
  ...s1.slice(4, 12).map((m) => ({ msg: { t: m.t, json: m.json } })),
  tile("tile in game"),
  q('engineReadyState.Blue = "ready"', "ready in game"),
  msg("customBans", { rules: 2, cards: 5, body: BODY, changed: true }, "answer in game"), readyLeft("ready after answer in game"),
] });

ok("no Lua errors", r.errors.length === 0, r.errors.join(" / "));
// the tile
ok("load: the Custom bans button says ? before the bridge's count", btn(r, "tile at load", "onMtgSetupCustomBans") === "Custom bans\n?", valueOf(r, "tile at load"));
ok("load: one 'Ban search' box on the tile, empty, calling onMtgBanSearch", JSON.stringify(box(r, "tile at load")) === JSON.stringify(["input:onMtgBanSearch=Ban search="]), valueOf(r, "tile at load"));
const PROF4 = require("../tools/profiles/2296042369.json").spots, PROF6 = require("../tools/profiles/2293586471.json").spots;
const sp = String(valueOf(r, "spots") || "").split("|");
const c = PROF4.custombans;
ok("the button at the profile's spots.custombans, the box 10 toward the strip's middle, both a quarter turned, Global's",
  sp[1] === `${c[0].toFixed(1)},${c[2].toFixed(1)}` && sp[0] === `${c[0].toFixed(1)},${(c[2] + 10).toFixed(1)}` && sp[2] === "90" && sp[3] === "90" && sp[4] === "true", valueOf(r, "spots"));
// (a quarter-turned button or box: its width runs along z, its height along x; world size = units x 2.5 / 480)
for (const [name, P] of [["4p", PROF4], ["6p", PROF6]]) {
  const hx = (620 * 2.5) / 960, hz = (1700 * 2.5) / 960;
  const b = (k, [x, , z]) => ({ k, box: [x - hx, x + hx, z - hz, z + hz] });
  const mine = [b("custombans", P.custombans), b("bansearch", [P.custombans[0], 0, P.custombans[2] + 10])];
  const others = ["banned", "restricted", "banlist"].map((k) => b(k, P[k]));
  const meets = (a, z) => a[0] < z[1] && z[0] < a[1] && a[2] < z[3] && z[2] < a[3];
  const hits = mine.flatMap((m) => [...others, ...mine.filter((o) => o !== m)].filter((o) => meets(m.box, o.box)).map((o) => `${m.k}/${o.k}`));
  ok(`${name}: the Custom bans button and box clear the east-strip buttons and each other, inside the cleared strip (x up to 56, z -26..8.5)`,
    hits.length === 0 && mine.every((m) => m.box[1] <= 56 && m.box[0] >= 44 && m.box[2] >= -26 && m.box[3] <= 8.5), `${hits.join(" ")} ${JSON.stringify(mine)}`);
}
// the box
ok("box: typing (selected) sends nothing", sentOf(r, "blue types sent") === "" && told(r, "blue types") === "", sentOf(r, "blue types sent"));
const s1j = sentJson(r, "blue leaves sent");
ok("box: losing focus sends the search, trimmed, host true, the tab's text (none yet)", s1j && s1j.search === "Sol Ring" && s1j.host === true && s1j.color === "Blue" && s1j.body === "", sentOf(r, "blue leaves sent"));
ok("box: cleared after the search, said to the host", valueOf(r, "box after blue") === "[]" && /broadcast.*Blue.*Custom bans: looking up 'Sol Ring'/.test(told(r, "blue leaves")), `${valueOf(r, "box after blue")} ${told(r, "blue leaves")}`);
ok("box: an empty box losing focus sends nothing", sentOf(r, "blue empty sent") === "", sentOf(r, "blue empty sent"));
const ej = sentJson(r, "blue enter sent");
ok("box: Enter (a line break) sends at once, without the line break, and clears", ej && ej.search === "that many" && valueOf(r, "box after enter") === "[]", `${sentOf(r, "blue enter sent")} ${valueOf(r, "box after enter")}`);
ok("box: the focus loss after Enter with the old text is not a second search", sentOf(r, "blue leaves after enter sent") === "", sentOf(r, "blue leaves after enter sent"));
ok("box: a non-host is told, the box cleared, nothing sent, READY kept", /Only the host can change custom bans\./.test(told(r, "white types")) && sentOf(r, "white types sent") === ""
  && valueOf(r, "box after white") === "[]" && valueOf(r, "ready after white") === "nil,ready", `${told(r, "white types")} ${sentOf(r, "white types sent")} ${valueOf(r, "box after white")}`);
// typed
const tj = sentJson(r, "mtg ban sent");
ok("mtg ban <text> (host): the search as typed (capitals kept, trimmed)", tj && tj.search === "Rhystic Study" && tj.host === true, sentOf(r, "mtg ban sent"));
ok("mtg ban (non-host): refused, nothing sent", /Only the host can change custom bans\./.test(told(r, "white mtg ban")) && sentOf(r, "white mtg ban sent") === "", told(r, "white mtg ban"));
ok("mtg ban with no text: how to use it, nothing sent", /Use:  mtg ban </.test(told(r, "mtg ban empty")) && sentOf(r, "mtg ban empty sent") === "", told(r, "mtg ban empty"));
ok("mtg bans before the bridge's count: said so", /Custom bans: the bridge hasn't sent them yet/.test(told(r, "bans before")), told(r, "bans before"));
// the button
const tab0 = String(valueOf(r, "tab 0"));
ok("customBans: the tab 'Custom bans' added beside the table's own when there is none, READY kept when not changed", tab0 === "0:Sideboard=4 Duress\n####\n1:Custom bans=Add:\nSol Ring\n[x] ALL"
  && fxOf(r, "answer 0").some((l) => /Notes\.addNotebookTab" "Custom bans"/.test(l)) && valueOf(r, "ready after answer 0") === "ready,ready" && !fxOf(r, "answer 0").some((l) => /broadcast/.test(l)), tab0);
const pj = sentJson(r, "blue pastes sent");
ok("box: a line break inside the text is sent as a space", pj && pj.search === "keyword: flying", sentOf(r, "blue pastes sent"));
const n0 = sentJson(r, "blue presses no tab sent");
ok("button: no tab yet, sends an empty body and no search", n0 && n0.body === "" && !("search" in n0) && n0.host === true, sentOf(r, "blue presses no tab sent"));
const bj = sentJson(r, "blue presses sent");
ok("button (host): the 'Custom bans' tab's text sent (found by its title), host true, no search", bj && bj.body === "Add:\nSol Ring\n[x] ALL" && bj.host === true && !("search" in bj), sentOf(r, "blue presses sent"));
const wj = sentJson(r, "white presses sent");
ok("button (non-host): sent all the same, host false", wj && wj.host === false && wj.color === "White" && wj.body === "Add:\nSol Ring\n[x] ALL", sentOf(r, "white presses sent"));
// the bridge's answer
const tab1 = String(valueOf(r, "tab 1"));
ok("customBans: the tab 'Custom bans' rewritten with the bridge's body, beside the table's own, no second tab", tab1 === `0:Sideboard=4 Duress\n####\n1:Custom bans=${BODY}`
  && fxOf(r, "answer 1").some((l) => /Notes\.editNotebookTab" 1 "Custom bans"/.test(l)), tab1);
ok("customBans: the label has the count", btn(r, "tile 1", "onMtgSetupCustomBans") === "Custom bans\n3 rules", valueOf(r, "tile 1"));
ok("customBans: the bridge's line to the presser only, [MTG] put in front", fxOf(r, "answer 1").some((l) => /broadcastToColor" "Blue" "\[MTG\] Added Sol Ring\."/.test(l))
  && !fxOf(r, "answer 1").some((l) => /broadcastToColor" "White"/.test(l)), told(r, "answer 1"));
ok("customBans changed between games: READY cleared, said to everyone", valueOf(r, "ready after answer 1") === "nil,nil"
  && fxOf(r, "answer 1").some((l) => /broadcastToAll" "\[MTG\] Host changed the custom bans: 3 rules \(see the Notebook, tab 'Custom bans'\)\. Everyone presses READY again\."/.test(l)), told(r, "answer 1"));
ok("mtg bans: the count and the Notebook pointer", /Custom bans \(house rules, every format\): 3 rules, 41 cards\. The list is in the Notebook, tab 'Custom bans'/.test(told(r, "bans after")), told(r, "bans after"));
ok("customBans not changed: READY kept, nothing said to all, the line as sent (no second [MTG])", valueOf(r, "ready after answer 2") === "ready,ready" && !fxOf(r, "answer 2").some((l) => /broadcastToAll/.test(l))
  && fxOf(r, "answer 2").some((l) => /broadcastToColor" "White" "\[MTG\] Custom bans: 3 rules\. Only/.test(l)), told(r, "answer 2"));
ok("customBans: the same body again, the tab unchanged", valueOf(r, "tab 2") === valueOf(r, "tab 1"), valueOf(r, "tab 2"));
ok("label: 1 rule, then None at 0", btn(r, "tile one rule", "onMtgSetupCustomBans") === "Custom bans\n1 rule" && btn(r, "tile none", "onMtgSetupCustomBans") === "Custom bans\nNone"
  && /: 1 rule \(see the Notebook/.test(told(r, "answer one rule")), `${valueOf(r, "tile one rule")} ${valueOf(r, "tile none")}`);
ok("customBans with no color: no line to anyone but the change", !fxOf(r, "answer none").some((l) => /broadcastToColor/.test(l)), told(r, "answer none"));
ok("a label change redraws the tile (part of the redraw signature)", fxOf(r, "answer quiet").some((l) => /createButton.*Custom bans[\s\S]{0,3}2 rules/.test(l)), fxOf(r, "answer quiet").filter((l) => /Custom bans/.test(l)).join(" "));
// the list hash and write false
const lj = sentJson(r, "press with list sent");
ok("customBans: the list hash of a written tab is sent back with the next press", lj && lj.list === "h1", sentOf(r, "press with list sent"));
const nw = sentJson(r, "press after no write sent");
ok("customBans write false: a tab with text left as the host had it, and its list hash kept", String(valueOf(r, "tab no write")).endsWith("1:Custom bans=host ticking")
  && nw && nw.list === "h1" && nw.body === "host ticking" && !fxOf(r, "answer no write").some((l) => /editNotebookTab|addNotebookTab/.test(l)), `${valueOf(r, "tab no write")} ${sentOf(r, "press after no write sent")}`);
// the heal
ok("engineSetupIntact: the tile with the box and the Custom bans button is whole", valueOf(r, "intact") === "true", valueOf(r, "intact"));
ok("no redraw loop: 10 heals draw no button or box", !fxOf(r, "ten heals").some((l) => /createButton|clearButtons|createInput|clearInputs/.test(l)), fxOf(r, "ten heals").filter((l) => /Button|Input/.test(l)).slice(0, 4).join(" "));
ok("a wiped box: engineSetupIntact sees it, the next heal draws it again", valueOf(r, "wipe box") === "false" && box(r, "tile box healed").length === 1, `${valueOf(r, "wipe box")} ${valueOf(r, "tile box healed")}`);
ok("a wiped Custom bans button: engineSetupIntact sees it, the next heal draws it again", valueOf(r, "wipe button") === "false" && btn(r, "tile button healed", "onMtgSetupCustomBans") === "Custom bans\nNone", `${valueOf(r, "wipe button")} ${valueOf(r, "tile button healed")}`);
// in a game
ok("in a game: the Custom bans button and the box are hidden", btn(r, "tile in game", "onMtgSetupCustomBans") === null && box(r, "tile in game").length === 0, valueOf(r, "tile in game"));
ok("customBans changed in a game: READY kept, said as for the next game", valueOf(r, "ready after answer in game").startsWith("ready,")
  && fxOf(r, "answer in game").some((l) => /broadcastToAll" "\[MTG\] Host changed the custom bans for the next game: 2 rules \(see the Notebook, tab 'Custom bans'\)\. Everyone presses READY again after this game\."/.test(l)),
  `${valueOf(r, "ready after answer in game")} ${told(r, "answer in game")}`);

console.log(failed ? `FAILED: ${failed} failed, ${passed} passed` : `PASSED: ${passed} passed, 0 failed`);
process.exit(failed ? 1 : 0);
