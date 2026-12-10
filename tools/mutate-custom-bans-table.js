// Break-it for the table's custom bans: each rule broken in a COPY of the built table script; the named checks of
// tests/test_table_custom_bans.js must fail BY NAME. Sources never edited (checked by sha256 after).
//   node tools/mutate-custom-bans-table.js        (MUT_ONLY=<pattern> for some)
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFileSync } = require("child_process");
const { buildSave } = require("../tests/golden/table-run");

const ROOT = path.join(__dirname, "..");
const SAVE_FILE = path.join(ROOT, "tmp", "table-build", "mutant-custom-bans.json");
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");
fs.mkdirSync(path.dirname(SAVE_FILE), { recursive: true });
const save = buildSave();
const pristine = save.LuaScript;
const LUA_SHA = sha(pristine);

const M = [
  ["box never drawn (other function)", '"onMtgBanSearch", "Ban search"', '"onMtgBanSearchX", "Ban search"', ["load: one 'Ban search' box", "no redraw loop"]],
  ["typing sends at once", "  if selected and not enter then return end\n", "", ["box: typing (selected) sends nothing"]],
  ["box not cleared", 'obj.editInput({ index = i.index, value = "" })', "", ["box: cleared after the search", "box: Enter (a line break) sends at once", "box: a non-host is told"]],
  ["no second-search guard", "if ENGINE_CUSTOM_BANS.sent == text and", "if false and", ["box: the focus loss after Enter"]],
  ["Enter not seen", 'local enter = value:find("\\n", 1, true) ~= nil', "local enter = false", ["box: Enter (a line break) sends at once"]],
  ["line breaks kept", 'out[#out + 1] = (ch == "\\n" or ch == "\\r") and " " or ch', "out[#out + 1] = ch", ["box: a line break inside the text is sent as a space"]],
  ["no trim at the start", "  while a <= z and ws:find(s:sub(a, a), 1, true) do a = a + 1 end\n", "", ["box: losing focus sends the search, trimmed"]],
  ["anyone searches", '  if not engineIsHost(pl) then pl.broadcast("[MTG] Only the host can change custom bans.", { 1, 0.65, 0.2 }) return end\n', "", ["box: a non-host is told", "mtg ban (non-host)"]],
  ["host flag always true", "host = engineIsHost(pl) and true or false", "host = true", ["button (non-host): sent all the same, host false"]],
  ["the tab not read", 'if t.title == ENGINE_CUSTOM_BANS.tab and body == "" then body = tostring(t.body or "") end', "", ["button (host): the 'Custom bans' tab's text sent"]],
  ["the button sends nothing", "  if pl ~= nil then engineCustomBansSend(pl, nil) end\n", "", ["button: no tab yet", "button (host)", "button (non-host)"]],
  ["mtg ban lower-cased", "engineCustomBansChat(cmd, message:sub(restAt), pl, isHost)", "engineCustomBansChat(cmd, rest, pl, isHost)", ["mtg ban <text> (host): the search as typed"]],
  ["mtg ban empty sent", '    if text == "" then pl.broadcast("[MTG] Use:  mtg ban', '    if false then pl.broadcast("[MTG] Use:  mtg ban', ["mtg ban with no text"]],
  ["customBans not routed", '    if m.t == "customBans" then return engineOnCustomBans(d) end\n', "", ["customBans: the tab 'Custom bans' added", "customBans: the label has the count"]],
  ["the tab never added", "        Notes.addNotebookTab(tab)\n", "", ["customBans: the tab 'Custom bans' added"]],
  ["the tab never edited", "        Notes.editNotebookTab(tab)\n", "", ["customBans: the tab 'Custom bans' rewritten"]],
  ["the tab not found by title", "if t.title == ENGINE_CUSTOM_BANS.tab and found == nil then found = t end", "", ["customBans: the tab 'Custom bans' rewritten"]],
  ["the label ignores the count", 'return "Custom bans\\n" .. n .. (n == 1 and " rule" or " rules")', 'return "Custom bans\\n?"', ["customBans: the label has the count", "label: 1 rule"]],
  ["None never said", 'if n == 0 then return "Custom bans\\nNone" end', "", ["label: 1 rule, then None at 0"]],
  ["said not sent", "    broadcastToColor((m.said:sub(1, 5) == \"[MTG]\" and \"\" or \"[MTG] \") .. m.said, m.color, { 1, 0.85, 0.4 })\n", "", ["customBans: the bridge's line to the presser"]],
  ["[MTG] doubled", '(m.said:sub(1, 5) == "[MTG]" and "" or "[MTG] ")', '"[MTG] "', ["customBans not changed"]],
  ["changed ignored", "  if m.changed then\n", "  if false then\n", ["customBans changed between games", "customBans changed in a game"]],
  ["changed always", "  if m.changed then\n", "  if true then\n", ["customBans not changed", "customBans: the tab 'Custom bans' added"]],
  ["READY kept on a change", "    if not running then for k in pairs(engineReadyState) do engineReadyState[k] = nil end end\n    broadcastToAll(\"[MTG] Host changed", "    broadcastToAll(\"[MTG] Host changed", ["customBans changed between games"]],
  ["READY cleared mid-game", "    if not running then for k in pairs(engineReadyState) do engineReadyState[k] = nil end end\n    broadcastToAll(\"[MTG] Host changed", "    for k in pairs(engineReadyState) do engineReadyState[k] = nil end\n    broadcastToAll(\"[MTG] Host changed", ["customBans changed in a game"]],
  ["not in the redraw signature", ' .. ":" .. engineCustomBansLabel()', "", ["label: 1 rule, then None at 0", "a label change redraws the tile"]],
  ["intact ignores the box", "  if SETUP.drawn.search then\n", "  if false then\n", ["a wiped box: engineSetupIntact sees it"]],
  ["intact one button short", "+ (SETUP.drawn.fmt or 0) then return false end", "+ (SETUP.drawn.fmt or 0) - 1 then return false end", ["a wiped Custom bans button: engineSetupIntact sees it"]],
  ["box kept in a game", "tile.clearButtons() tile.clearInputs() end", "tile.clearButtons() end", ["in a game: the Custom bans button and the box are hidden"]],
  ["no Custom bans button", '  out[#out + 1] = { click = "onMtgSetupCustomBans", label = engineCustomBansLabel(), at = ENGINE_CUSTOM_BANS.at }\n', "", ["load: the Custom bans button says ?"]],
  ["box on the button's spot", "ENGINE_CUSTOM_BANS.at.z + 10)", "ENGINE_CUSTOM_BANS.at.z)", ["the button at the profile's spots.custombans, the box 10"]],
  ["box not quarter turned", 'SETUP.input(tile, "onMtgBanSearch", "Ban search", ENGINE_CUSTOM_BANS.searchAt, 90,', 'SETUP.input(tile, "onMtgBanSearch", "Ban search", ENGINE_CUSTOM_BANS.searchAt, 0,', ["the button at the profile's spots.custombans"]],
  ["mtg bans without the count", '.. (n == 0 and "none" or (n .. (n == 1 and " rule, " or " rules, ") .. tostring(ENGINE_CUSTOM_BANS.cards or 0) .. " cards"))', '.. "some"', ["mtg bans: the count and the Notebook pointer"]],
  // (2026-12-01 jr-programmer-suite: the list hash sent back, write false)
  ["the list hash not sent", ", list = ENGINE_CUSTOM_BANS.list })", " })", ["customBans: the list hash of a written tab is sent back"]],
  ["the list hash not kept", "      ENGINE_CUSTOM_BANS.list = type(m.list) == \"string\" and m.list or \"\"\n", "", ["customBans: the list hash of a written tab is sent back"]],
  ["write false ignored", "      if found ~= nil and m.write == false and engineBanTrim(found.body) ~= \"\" then return end\n", "", ["customBans write false: a tab with text left as the host had it"]],
  ["the list hash kept from an unwritten tab", "engineBanTrim(found.body) ~= \"\" then return end", "engineBanTrim(found.body) ~= \"\" then ENGINE_CUSTOM_BANS.list = m.list return end", ["customBans write false: a tab with text left as the host had it"]],
];

const only = process.env.MUT_ONLY ? new RegExp(process.env.MUT_ONLY) : null;
let named = 0, applied = 0, stale = 0, other = 0, escaped = 0;
// the test must be green on the unmutated save, or every "caught" below could be a check that was red already
{
  fs.writeFileSync(SAVE_FILE, JSON.stringify(save));
  try { execFileSync(process.execPath, [path.join(ROOT, "tests", "test_table_custom_bans.js")], { env: { ...process.env, TABLE_SAVE: SAVE_FILE }, stdio: "pipe", timeout: 900000, maxBuffer: 1 << 26 }); }
  catch (e) { try { fs.unlinkSync(SAVE_FILE); } catch {} console.error("the test is red on the unmutated save (nothing below would mean anything):\n" + String(e.stdout).slice(0, 1500) + String(e.stderr).slice(0, 500)); process.exit(2); }
}
try {
  for (const [name, from, to, wants] of M.filter(([n]) => !only || only.test(n))) {
    const n = pristine.split(from).length - 1;
    if (n !== 1) { console.log(`NOT APPLIED (found ${n}x)  ${name}`); stale++; continue; }
    applied++;
    fs.writeFileSync(SAVE_FILE, JSON.stringify({ ...save, LuaScript: pristine.replace(from, () => to) }));
    let fails = [];
    try { execFileSync(process.execPath, [path.join(ROOT, "tests", "test_table_custom_bans.js")], { env: { ...process.env, TABLE_SAVE: SAVE_FILE }, stdio: "pipe", timeout: 900000, maxBuffer: 1 << 26 }); }
    catch (e) { fails = String(e.stdout).split("\n").filter((l) => l.startsWith("FAIL ")); if (!fails.length) fails = [`(crashed) ${String(e.stderr).split("\n").find((l) => l.trim()) || ""}`]; }
    const missed = wants.filter((w) => !fails.some((l) => l.startsWith(`FAIL ${w}`)));
    const lua = fails.some((l) => l.startsWith("FAIL no Lua errors"));
    if (!missed.length) named++; else if (fails.length) other++; else escaped++;
    console.log(`${!missed.length ? "caught " : fails.length ? "OTHER  " : "ESCAPED"}  ${name}${lua ? " (+Lua error)" : ""}${missed.length ? `   missed "${missed.join('", "')}"${fails.length ? `, got ${fails[0].slice(0, 140)}` : ""}` : ""}`);
  }
} finally { try { fs.unlinkSync(SAVE_FILE); } catch {} }
if (sha(buildSave().LuaScript) !== LUA_SHA) throw new Error("the table's sources changed during the run");
console.log(`\n${applied} applied, ${named} caught by name, ${other} caught by another check, ${escaped} escaped, ${stale} not applied (stale); sources unchanged (sha256)`);
process.exit(stale || other || escaped || applied === 0 ? 1 : 0);
