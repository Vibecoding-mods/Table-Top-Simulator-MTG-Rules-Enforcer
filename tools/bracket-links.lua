-- Moxfield and Archidekt deck brackets: pure functions, no TTS calls (docs/bracket-links-spec.md).
-- Needs tools/deckcheck.lua first (deckcheckWhole, deckcheckIdOk, deckcheckReadTag, deckcheckLabel). Put into the Card
-- Importer's script (with tools/bracket-links-import.lua) and into Global (the label beside the commander) by
-- tools/make-engine-copy.js; tested headless by tests/test_bracket_links.js.
-- MoonSharp-safe: plain string.find + sub (no captures over long text), no goto, `local x = nil` in for-in bodies.
-- Moxfield and Archidekt are not affiliated with this project; their public deck endpoints are read only at import time
-- (tools/bracket-links-import.lua), never by this file.

BRACKET_TAG = "[bracket]"
BRACKET_SOURCES = { moxfield = "Moxfield", archidekt = "Archidekt" }
BRACKET_MOXFIELD_API = "https://api2.moxfield.com/v3/decks/all/"

-- a Commander bracket, a whole number 1 to 5, or nil
function bracketLinkNum(v)
  local n = deckcheckWhole(v)
  if n == nil or n < 1 or n > 5 then return nil end
  return n
end

-- the public id in a Moxfield deck link (moxfield.com/decks/<id>, cut at "/", "?" or "#"), checked as deckcheckIdOk,
-- or nil
function bracketLinkMoxfieldId(url)
  if type(url) ~= "string" or string.len(url) > 2000 then return nil end
  local key = "moxfield.com/decks/"
  local at = string.find(string.lower(url), key, 1, true)
  if at == nil then return nil end
  local id = string.sub(url, at + string.len(key))
  local cut = string.len(id) + 1
  for _, ch in ipairs({ "/", "?", "#", " ", ">" }) do
    local hit = string.find(id, ch, 1, true)
    if hit and hit < cut then cut = hit end
  end
  id = string.sub(id, 1, cut - 1)
  if not deckcheckIdOk(id) then return nil end
  return id
end

-- the decoded Moxfield v3 deck -> { source = "moxfield", id, bracket, auto, ignore }, or nil. bracket is the owner's
-- (userBracket; v3's own "bracket" is the owner's when set, else Moxfield's estimate, so it counts as the owner's only
-- when it differs from autoBracket and userBracket is missing); auto is Moxfield's estimate (autoBracket); ignore is
-- true when the owner turned brackets off (ignoreBrackets), and then nothing else is kept.
function bracketLinkFromMoxfield(id, json)
  if type(json) ~= "table" or not deckcheckIdOk(id) then return nil end
  if json.ignoreBrackets == true then return { source = "moxfield", id = id, ignore = true } end
  local auto = bracketLinkNum(json.autoBracket)
  local owner = bracketLinkNum(json.userBracket)
  if owner == nil and json.userBracket == nil then
    local b = bracketLinkNum(json.bracket)
    if b ~= nil and b ~= auto then owner = b end
  end
  return { source = "moxfield", id = id, bracket = owner, auto = auto }
end

-- the decoded Archidekt /small/ answer -> { source = "archidekt", id, bracket } (edhBracket, set by the owner; nil when
-- none), or nil
function bracketLinkFromArchidekt(id, json)
  if type(json) ~= "table" or not deckcheckIdOk(id) then return nil end
  return { source = "archidekt", id = id, bracket = bracketLinkNum(json.edhBracket) }
end

-- the GM-notes line: "[bracket] src=moxfield id=<id> bracket=3 auto=4", "[bracket] src=archidekt id=<n>" (no bracket
-- set), "[bracket] src=moxfield id=<id> ignore=1"; nil for an unknown source or a bad id
function bracketLinkTag(info)
  if type(info) ~= "table" or BRACKET_SOURCES[info.source] == nil or not deckcheckIdOk(info.id) then return nil end
  local line = BRACKET_TAG .. " src=" .. info.source .. " id=" .. info.id
  if info.ignore == true then return line .. " ignore=1" end
  local b = bracketLinkNum(info.bracket)
  if b ~= nil then line = line .. " bracket=" .. string.format("%d", b) end
  local a = bracketLinkNum(info.auto)
  if a ~= nil then line = line .. " auto=" .. string.format("%d", a) end
  return line
end

-- one tag line -> { source, id, bracket, auto, ignore }, or nil (it needs a known source and an id)
function bracketLinkParseTag(line)
  local n = string.len(BRACKET_TAG)
  if type(line) ~= "string" or string.sub(line, 1, n + 1) ~= BRACKET_TAG .. " " then return nil end
  local info = {}
  local rest = string.sub(line, n + 2) .. " "
  local at = 1
  while at <= string.len(rest) do
    local sp = string.find(rest, " ", at, true)
    local word = string.sub(rest, at, sp - 1)
    at = sp + 1
    local eq = string.find(word, "=", 1, true)
    if eq then
      local k, v = string.sub(word, 1, eq - 1), string.sub(word, eq + 1)
      if k == "src" and BRACKET_SOURCES[v] ~= nil then info.source = v
      elseif k == "id" and deckcheckIdOk(v) then info.id = v
      elseif k == "bracket" then info.bracket = bracketLinkNum(v)
      elseif k == "auto" then info.auto = bracketLinkNum(v)
      elseif k == "ignore" and v == "1" then info.ignore = true end
    end
  end
  if info.source == nil or info.id == nil then return nil end
  return info
end

-- the bracket tag in a deck's GM notes (other lines ignored; the first tag wins), or nil
function bracketLinkReadTag(notes)
  if type(notes) ~= "string" or notes == "" then return nil end
  local at = 1
  local len = string.len(notes)
  while at <= len do
    local nl = string.find(notes, "\n", at, true) or (len + 1)
    local line = string.sub(notes, at, nl - 1)
    if string.sub(line, -1) == "\r" then line = string.sub(line, 1, -2) end
    -- (leading spaces and tabs: counted, then cut once, not a copy of the line per character)
    local lead = 1
    while string.sub(line, lead, lead) == " " or string.sub(line, lead, lead) == "\t" do lead = lead + 1 end
    if lead > 1 then line = string.sub(line, lead) end
    local info = bracketLinkParseTag(line)
    if info then return info end
    at = nl + 1
  end
  return nil
end

-- the label next to the commander: "Bracket 3 (Moxfield)", "Bracket 3, Moxfield estimates 4", "Bracket 4 (Moxfield
-- estimate)" (no owner's bracket), "Bracket 3 (Archidekt)", "No bracket set (Archidekt)"; nil when the owner turned
-- brackets off or there is no info. ASCII only (real TTS reads a Lua string a byte to a letter).
function bracketLinkLabel(info)
  if type(info) ~= "table" or info.ignore == true then return nil end
  local site = BRACKET_SOURCES[info.source]
  if site == nil then return nil end
  local b, a = bracketLinkNum(info.bracket), bracketLinkNum(info.auto)
  if b ~= nil and a ~= nil and a ~= b then
    return "Bracket " .. string.format("%d", b) .. ", " .. site .. " estimates " .. string.format("%d", a)
  end
  if b ~= nil then return "Bracket " .. string.format("%d", b) .. " (" .. site .. ")" end
  if a ~= nil then return "Bracket " .. string.format("%d", a) .. " (" .. site .. " estimate)" end
  return "No bracket set (" .. site .. ")"
end

-- the hover text for a label from `source` ("deckcheck", "moxfield", "archidekt")
function bracketLinkTooltip(source)
  if source == "deckcheck" then
    return "This deck's bracket and Threat Index from DeckCheck (deckcheck.co), with the score range of that bracket. A rule of the bracket can raise it, so the score may sit outside the range."
  end
  if source == "moxfield" then
    return "This deck's bracket from Moxfield (moxfield.com): the one its owner set, with Moxfield's own estimate when it differs or when the owner set none."
  end
  return "This deck's bracket as its owner set it on Archidekt (archidekt.com)."
end

-- a deck's GM notes -> the label beside its commander and the tag's source, or nil: a DeckCheck tag first
-- (deckcheckLabel, unchanged), else a Moxfield or Archidekt one
function deckLinkLabel(notes)
  if type(notes) ~= "string" or notes == "" then return nil end
  local dc = deckcheckLabel(deckcheckReadTag(notes))
  if dc ~= nil then return dc, "deckcheck" end
  local info = bracketLinkReadTag(notes)
  local label = bracketLinkLabel(info)
  if label == nil then return nil end
  return label, info.source
end

-- a deck's GM notes -> the site's bracket for the bridge to compare with the host PC's: { source = "DeckCheck" |
-- "Moxfield" | "Archidekt", bracket = 1-5 }, or nil. The same tag deckLinkLabel shows (DeckCheck's first); Moxfield's
-- owner's bracket, else its estimate; nil when the tag has no bracket or the owner turned brackets off
function deckLinkSite(notes)
  if type(notes) ~= "string" or notes == "" then return nil end
  local dc = deckcheckReadTag(notes)
  if deckcheckLabel(dc) ~= nil then
    local b = bracketLinkNum(dc.bracket)
    if b == nil then return nil end
    return { source = "DeckCheck", bracket = b }
  end
  local info = bracketLinkReadTag(notes)
  if bracketLinkLabel(info) == nil then return nil end
  local b = bracketLinkNum(info.bracket) or bracketLinkNum(info.auto)
  if b == nil then return nil end
  return { source = BRACKET_SOURCES[info.source], bracket = b }
end

-- text for the table: bytes 32-126 and line breaks kept, any other byte a "?" (the bridge sends ASCII already; this is
-- the table's own guard, real TTS reading a Lua string a byte to a letter)
function bracketAscii(s)
  if type(s) ~= "string" then return "" end
  local out = {}
  for i = 1, string.len(s) do
    local b = string.byte(s, i)
    if b == 10 or (b >= 32 and b <= 126) then out[#out + 1] = string.sub(s, i, i) else out[#out + 1] = "?" end
  end
  return table.concat(out)
end

-- the label beside the commander with the host PC's bracket (pc: the bridge's short text, "PC 3", "PC 4 !"):
-- "Bracket 3 (Moxfield) | PC 3", "PC 3" alone for a deck with no site label; the site label alone without one
function bracketPcLabel(site, pc)
  if type(pc) ~= "string" or pc == "" then return site end
  if type(site) ~= "string" or site == "" then return pc end
  return site .. " | " .. pc
end

-- the label's hover text: the site's, then the PC bracket's reasons (either alone when the other is missing)
function bracketPcTip(siteTip, pcTip)
  if type(pcTip) ~= "string" or pcTip == "" then return siteTip end
  if type(siteTip) ~= "string" or siteTip == "" then return pcTip end
  return siteTip .. "\n\n" .. pcTip
end

-- the board entries of a decoded Moxfield v3 deck (boards.commanders, .companions, .mainboard, each { cards = {...} }),
-- each card `quantity` times, as the importer's entries { uuid, name }; or nil when it has no boards (not a v3 deck)
-- or more than DECKCHECK_MAX_CARDS cards
function bracketLinkMoxfieldEntries(json)
  if type(json) ~= "table" or type(json.boards) ~= "table" then return nil end
  local entries = {}
  for _, key in ipairs({ "commanders", "companions", "mainboard" }) do
    local board = json.boards[key]
    local cards = nil
    if type(board) == "table" then cards = board.cards end
    if type(cards) == "table" then
      for _, e in pairs(cards) do
        local card = nil
        if type(e) == "table" then card = e.card end
        if type(card) == "table" and type(card.scryfall_id) == "string" and card.scryfall_id ~= "" then
          local q = 1
          if e.quantity ~= nil then q = deckcheckWhole(e.quantity) or 0 end
          if #entries + q > DECKCHECK_MAX_CARDS then return nil end
          local name = "Card"
          if type(card.name) == "string" and card.name ~= "" then name = card.name end
          for _ = 1, q do entries[#entries + 1] = { uuid = card.scryfall_id, name = name } end
        end
      end
    end
  end
  return entries
end
