-- [engine copy] Moxfield and Archidekt brackets in the Card Importer (docs/bracket-links-spec.md, "Import").
-- make-engine-copy.js appends this after tools/deckcheck.lua and tools/bracket-links.lua, renames the importer's own
-- Moxfield reader to fetchMoxfieldDeckV2 (kept as the fallback) and has its Archidekt reader call
-- bracketLinkArchidektNotes with the /small/ answer it already asks for (Card Importer 6.6, the 4-player table's), or
-- bracketLinkArchidektFirst before its /cards/ request (6.4, the 6-player table's, which never asks /small/).
-- Uses the importer's own WebGetSSL, safeJSON, spawnDeckEntries, USER_AGENT and fetchMoxfieldDeckV2. Moxfield and
-- Archidekt are not affiliated with this project.

-- Archidekt: the deck's GM-notes tag from the /small/ answer (nil when that request failed: then no label at all)
function bracketLinkArchidektNotes(deckId, small)
  return bracketLinkTag(bracketLinkFromArchidekt(deckId, small))
end

-- Archidekt in an older importer (6.4, the 6-player table's) that never asks /small/: ask it first, put the tag in
-- qTbl.gmNotes, then go() on to the importer's own /cards/ request. Whatever /small/ answers (an error, no answer
-- within WebGetSSL's timeout), go() still runs: the bracket never costs the import.
function bracketLinkArchidektFirst(deckId, qTbl, go)
  if not deckcheckIdOk(deckId) then return go() end
  WebGetSSL('https://archidekt.com/api/decks/' .. deckId .. '/small/', function(wr)
    local status = deckcheckStatus(wr)
    local small = nil
    if status >= 200 and status < 300 and type(wr.text) == "string" then small = safeJSON(wr.text) end
    qTbl.gmNotes = bracketLinkArchidektNotes(deckId, small)
    go()
  end)
end

-- "Importer deck https://moxfield.com/decks/<id>": ONE GET to Moxfield's v3 deck endpoint, which has the cards and
-- the brackets; the deck spawns named as on Moxfield with the bracket tag in its GM notes. A link with no readable
-- id, or a v3 answer that fails or has no boards, goes to the importer's own v2 reader instead (as before this
-- change: its words for errors, no tag), so a bracket can never cost the import.
function fetchMoxfieldDeck(deckUrl, qTbl)
  local id = bracketLinkMoxfieldId(deckUrl)
  if id == nil then return fetchMoxfieldDeckV2(deckUrl, qTbl) end
  WebGetSSL(BRACKET_MOXFIELD_API .. id, function(wr)
    local status = deckcheckStatus(wr)
    local data = nil
    if status >= 200 and status < 300 and type(wr.text) == "string" then data = safeJSON(wr.text) end
    local entries = bracketLinkMoxfieldEntries(data)
    if entries == nil or #entries == 0 then return fetchMoxfieldDeckV2(deckUrl, qTbl) end
    if type(data.name) == "string" and data.name ~= "" then
      qTbl.deckName = data.name
      qTbl.full = data.name
    end
    qTbl.gmNotes = bracketLinkTag(bracketLinkFromMoxfield(id, data))
    spawnDeckEntries(entries, qTbl)
  end, {
    ['User-Agent'] = USER_AGENT,
    ['Accept'] = 'application/json',
    ['Referer'] = 'https://www.moxfield.com/',
  })
end
