// Break-it for the table's side of saved games continued exactly (docs/exact-replay-spec.md 5, package C): each rule
// broken in a COPY of the built table script; the named checks of tests/test_table_exact_replay_lua.js must fail BY
// NAME. Sources never edited (checked by sha256 after).
//   node tools/mutate-exact-replay-table.js        (MUT_ONLY=<pattern> for some)
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFileSync } = require("child_process");
const { buildSave } = require("../tests/golden/table-run");

const ROOT = path.join(__dirname, "..");
const TEST = path.join(ROOT, "tests", "test_table_exact_replay_lua.js");
const SAVE_FILE = path.join(ROOT, "tmp", "table-build", "mutant-exact-replay.json");
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");
fs.mkdirSync(path.dirname(SAVE_FILE), { recursive: true });
const save = buildSave();
const pristine = save.LuaScript;
const LUA_SHA = sha(pristine);

const M = [
  // the spec's five (docs/exact-replay-spec.md, package C break-it)
  ["the question shown to a non-save colour", "  if S.seatOf(o, c) == nil then return S.ASK end\n", "",
    ["offer: Blue, seated but not in the saved game, sees one line and no buttons", "rebuild: Blue's line is back"]],
  ["buttons for a non-save colour", "local mine = S.seatOf(o, c) ~= nil and S.waits(o, c)", "local mine = S.waits(o, c) or S.seatOf(o, c) == nil",
    ["offer: Blue, seated but not in the saved game, sees one line and no buttons"]],
  ["Continue sends the wrong colour", 'engineSend("saveVote", { color = c, id = o.id,', 'engineSend("saveVote", { color = o.seats[1].color, id = o.id,',
    ["vote: Red's New game sends saveVote { color Red, accept false }"]],
  ["Continue sends the wrong id", 'engineSend("saveVote", { color = c, id = o.id,', 'engineSend("saveVote", { color = c, id = o.turn,',
    ["vote: White's Continue sends saveVote"]],
  ["the banner never cleared after done", "HOLD = { progress = 60, done = 3, refused = 15 }", "HOLD = { progress = 60, done = 1e9, refused = 15 }",
    ["banner: done: cleared after a few seconds"]],
  ["started.replay plays the new-game effects", '  if engineEffectsJump ~= nil then engineEffectsJump() end -- (the bridge sends "started" again before a resend: no effects for it)\n', "",
    ["started.replay: the next board is a jump, no deaths and no effects"]],
  ["no signature check (redraw every message)", "  if sig == S.sig then return end\n", "",
    ["redraw: the same offer again draws nothing"]],
  // the rest of what the test guards
  ["Continue and New game swapped", 'accept = id == "eng_voteyes_" .. c, seated', 'accept = id == "eng_voteno_" .. c, seated',
    ["vote: White's Continue sends saveVote", "vote: Red's New game sends saveVote"]],
  ["a press doesn't hide the buttons", "    S.voted[c] = true\n", "", ["vote: after pressing, White's buttons go", "vote: a second press sends nothing"]],
  ["another colour's button counts", '(id == "eng_voteyes_" .. c or id == "eng_voteno_" .. c)', '(id:find("^eng_vote") ~= nil)',
    ["vote: White pressing Red's button sends nothing"]],
  ["none ignored", "  if d.none == true or d.id == nil then S.offer = nil else S.offer = d end\n", "  if d.id ~= nil then S.offer = d end\n",
    ["none: the pop-up shuts everywhere"]],
  ["closing hides nothing", '      setAttr("eng_vote_" .. c, "active", "false")\n    end\n    -- (a game under way', "    end\n    -- (a game under way",
    ["none: the pop-up shuts everywhere"]],
  ["your own name in Waiting for", "    if w ~= c then\n      local s = S.seatOf(o, w)", "    if true then\n      local s = S.seatOf(o, w)",
    ["offer: White's words", "offer: Red's words"]],
  ["no when", '    .. (when ~= "" and (" - " .. when) or "")\n', "", ["offer: White's words"]],
  ["the note dropped", '    .. (o.note ~= nil and ("\\n" .. tostring(o.note)) or "")\n', "", ["offer 2: White voted"]],
  ["not built between games", '    if o ~= nil then engineRenderPanels("none") end\n', "", ["offer: White, a save colour still to vote", "offer: Blue, seated"]],
  ["not drawn after a rebuild", "  if engineSaves.offer ~= nil then\n    engineSaves.sig = nil\n", "  if false then\n    engineSaves.sig = nil\n",
    ["offer: White, a save colour still to vote", "rebuild: Yellow"]],
  ["no rebuild for a player sitting down", "  if engineSaves.offer ~= nil or engineSaves.banner ~= nil then\n    Wait.frames", "  if false then\n    Wait.frames",
    ["rebuild: Yellow (a save colour) sees the question and its buttons"]],
  ["replay starting keeps the offer", "    S.offer, S.voted = nil, {} -- (the vote is over)\n", "", ["banner: the replay starting shuts the offer"]],
  ["progress without the step", '" (" .. tostring(d.step or 0) .. "/" .. tostring(d.total or "?") .. ")"', '""', ["banner: progress: the turn and the step", "banner: progress follows"]],
  ["refusal cleared too soon", "done = 3, refused = 15 }", "done = 3, refused = 5 }", ["refused: still up after 10 s"]],
  ["refusal never cleared", "done = 3, refused = 15 }", "done = 3, refused = 1e9 }", ["refused: cleared after 15 s"]],
  ["refusal at the result's size", 'S.show(tostring(d.text or "The saved game could not be continued."), "#FF8A7A", 28,', 'S.show(tostring(d.text or "The saved game could not be continued."), "#FF8A7A", 120,',
    ["refused: the bridge's text in the result box, small enough to fit"]],
  ["refusal said in the chat again", 'elseif st == "refused" then S.show(', 'elseif st == "refused" then broadcastToAll(tostring(d.text)) S.show(', ["refused: not said in the chat again"]],
  ["replay messages not routed", '(m.t == "saveOffer" or m.t == "replay")', '(m.t == "saveOffer")', ["banner: starting", "banner: done"]],
  ["started.replay says nothing", '  if m.replay == true and S.replay ~= "starting"', '  if false and S.replay ~= "starting"', ["started.replay: every seated player is told"]],
  ["started without replay says Restoring", "  if m.replay ~= true then return end\n  S.offer, S.voted = nil, {}\n  S.draw()\n  if m.replay == true and", "  S.offer, S.voted = nil, {}\n  S.draw()\n  if",
    ["started without replay: no Restoring banner"]],
  ["anyone may use the saves commands", "  if not isHost then\n    pl.broadcast(\"[MTG] Only the host can list or discard saved games", "  if false then\n    pl.broadcast(\"[MTG] Only the host can list or discard saved games",
    ["chat: not the host: nothing sent, told why"]],
  // (2026-12-13, the jr-programmer suite: a resend's started, the in-game guard, mtg continue / mtg discard)
  ["a resent started (no replay) closes the offer", "  if m.replay ~= true then return end\n", "", ["resend: a started without replay leaves the offer open"]],
  ["a press in a running game is a saveVote", "  if between and o ~= nil and S.seatOf(o, c)", "  if o ~= nil and S.seatOf(o, c)", ["in a game: White's press is not a saveVote"]],
  ["mtg continue not routed", '  if cmd == "continue" then\n', '  if cmd == "continue_" then\n', ["chat: mtg continue (any player)"]],
  ["mtg continue the host's only", '  if cmd == "continue" then\n    engineSend', '  if cmd == "continue" and isHost then\n    engineSend', ["chat: mtg continue (any player)"]],
  ["mtg continue sends the wrong text", '    engineSend("saves", { color = pl.color, text = "continue" })', '    engineSend("saves", { color = pl.color, text = "yes" })', ["chat: mtg continue (any player)"]],
  ["mtg discard not routed", '  if cmd == "discard" then cmd, text = "saves", "discard" end\n', "", ["chat: mtg discard (host)"]],
  ["mtg discard anyone's", '  if cmd == "discard" then cmd, text = "saves", "discard" end\n', '  if cmd == "discard" then engineSend("saves", { color = pl.color, text = "discard" }) return true end\n',
    ["chat: mtg discard, not the host"]],
  ["mtg saves retry lower-cased", "engineSavesChat(cmd, message:sub(restAt), pl, isHost)", "engineSavesChat(cmd, rest, pl, isHost)", ["chat: mtg saves retry <id> keeps the id as typed"]],
  ["saves text dropped", "  engineSend(\"saves\", { color = pl.color, text = rest })", "  engineSend(\"saves\", { color = pl.color })",
    ["chat: mtg saves continue / mtg saves discard", "chat: mtg saves retry"]],
  ["saveVote without the seated colours", ', seated = getSeatedPlayers() })', " })", ["vote: White's Continue sends saveVote"]],
  ["hello without the seated colours", "  m.seated = getSeatedPlayers()\n", "", ["hello: carries the seated colours"]],
  ["starting without the turn", '"Restoring the saved game..." .. (d.turn ~= nil and (" turn " .. tostring(d.turn)) or "")', '"Restoring the saved game..."', ["banner: starting"]],
];

const only = process.env.MUT_ONLY ? new RegExp(process.env.MUT_ONLY) : null;
let named = 0, applied = 0, stale = 0, other = 0, escaped = 0;
const runTest = () => {
  try { execFileSync(process.execPath, [TEST], { env: { ...process.env, TABLE_SAVE: SAVE_FILE }, stdio: "pipe", timeout: 900000, maxBuffer: 1 << 26 }); return []; }
  catch (e) { const f = String(e.stdout).split("\n").filter((l) => l.startsWith("FAIL ") && !l.startsWith("FAIL test_table_exact_replay_lua:")); return f.length ? f : [`(crashed) ${String(e.stderr).split("\n").find((l) => l.trim()) || ""}`]; }
};
// the test must be green on the unmutated save, or every "caught" below could be a check that was red already
fs.writeFileSync(SAVE_FILE, JSON.stringify(save));
{
  const f = runTest();
  if (f.length) { try { fs.unlinkSync(SAVE_FILE); } catch {} console.error("the test is red on the unmutated save:\n" + f.slice(0, 5).join("\n")); process.exit(2); }
}
try {
  for (const [name, from, to, wants] of M.filter(([n]) => !only || only.test(n))) {
    const n = pristine.split(from).length - 1;
    if (n !== 1) { console.log(`NOT APPLIED (found ${n}x)  ${name}`); stale++; continue; }
    applied++;
    fs.writeFileSync(SAVE_FILE, JSON.stringify({ ...save, LuaScript: pristine.replace(from, () => to) }));
    const fails = runTest();
    const missed = wants.filter((w) => !fails.some((l) => l.startsWith(`FAIL ${w}`)));
    if (!missed.length) named++; else if (fails.length) other++; else escaped++;
    console.log(`${!missed.length ? "caught " : fails.length ? "OTHER  " : "ESCAPED"}  ${name}${missed.length ? `   missed "${missed.join('", "')}"${fails.length ? `, got ${fails[0].slice(0, 160)}` : ""}` : ""}`);
  }
} finally { try { fs.unlinkSync(SAVE_FILE); } catch {} }
if (sha(buildSave().LuaScript) !== LUA_SHA) throw new Error("the table's sources changed during the run");
console.log(`\n${applied} applied, ${named} caught by name, ${other} caught by another check, ${escaped} escaped, ${stale} not applied (stale); sources unchanged (sha256)`);
process.exit(stale || other || escaped || applied === 0 ? 1 : 0);
