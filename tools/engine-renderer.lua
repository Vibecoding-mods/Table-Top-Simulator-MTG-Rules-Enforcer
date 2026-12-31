-- [engine copy] ===================== ENGINE RENDERER (PLAN M4 step 3) =====================
-- Draws the rules engine's game on this table: cards in each player's zones (same card format as the
-- Card Importer), life / commander damage / commander tax trackers, the active turn, and a prompt panel.
-- Everything here only runs after "mtg start"; the table is untouched until then.

local ENGINE_BACK = "https://steamusercontent-a.akamaihd.net/ugc/1647720103762682461/35EF6E87970E2A5D6581E7D96A99F8A575B7A15F/"
-- The table's own objects come from its profile (TABLE_PROFILE, written into the Global script by make-engine-copy.js
-- from tools/table-profile.js; docs/m6-six-seat-spec.md §2.3), so the same code runs the 4- and the 6-player table:
-- colour -> life tracker GUID; victim -> attacking colour -> commander damage tracker GUID (they sit on the victim's
-- side; empty on a table without them); colour -> its two commander zones' GUIDs (the tax labels).
local LIFE_TRACKERS = TABLE_PROFILE.life
local CMD_DAMAGE = TABLE_PROFILE.cmdDamage
local TAX_LABELS = TABLE_PROFILE.tax

-- Battlefield grid on each playmat (same spacing as the table's own tools): 10 cards per row, row 0 is the
-- edge nearest the table centre, row 4 the edge nearest the player.
local SURFACE_Y = 1.15 -- table top; cards are placed at this height, not at the height of the zone objects
local function onTable(v, lift) return Vector(v.x, SURFACE_Y + (lift or 0), v.z) end

local GRID = { colStep = 2.4, colStart = 10.75, rowStep = 3.2, rowStart = -8, perRow = 10 }
-- (lands: the centre of the mat's lower box, the mana zone, measured on the real table 2026-11-10: the box runs from
-- 3.46 past the mat's centre to its near edge at 10.375, so a card's 3.06 fits with room; row 3 lay above it)
local ROWS = { creature = 0, other = 2, land = 4.7 }

local engineObjs = {}     -- engine card id -> object
local engineSpawning = {} -- engine card id -> true while its object is being spawned
local enginePlanned = {}  -- engine card id -> planned position (for attachments)
local engineInHand = {}   -- engine card id -> true while the card sits in a player's hand
local engineFace = {}     -- engine card id -> face and back image URLs the object was spawned with (engineFaceKey)
local engineMeta = {}     -- engine card id -> { zone = "hand"|"battlefield"|"command"|..., color = owner/controller colour }
local engineManual = {}   -- engine card id -> position the player arranged it at on their battlefield
engineManualPlay = {} -- engine card id -> true while engineManual only holds a card being cast where it was dropped
local engineHeld = {}     -- engine card id -> os.clock() while a dragged card waits for the engine's answer
local lastTurnSet = nil
local stashed = {}        -- imported deck objects moved aside while the engine plays: guid -> {pos, rot, lock}
local lastTable = nil
local engineColors = {}   -- colour -> true for every colour the engine is playing (humans and AI)

-- ───────── geometry ─────────
local function seatGeometry(color)
  local d = data[color]
  if d == nil or d.playmat == nil or d.libraryZone == nil then return nil end
  local lib = d.libraryZone
  local g = {
    mat = d.playmat.getPosition(), right = d.playmat.getTransformRight(), fwd = d.playmat.getTransformForward(),
    lib = lib.getPosition(), libFwd = lib.getTransformForward(),
    grave = d.graveyard and d.graveyard.getPosition() or lib.getPosition(),
  }
  local hand = Player[color].getHandTransform()
  g.rotY = (hand and hand.rotation.y or d.playmat.getRotation().y) + 180 -- readable for that player
  g.handPos = hand and hand.position or nil
  return g
end

local function gridPos(g, col, row)
  return onTable(g.mat + g.right * (col * -GRID.colStep + GRID.colStart) + g.fwd * (row * GRID.rowStep + GRID.rowStart), 0)
end

-- ───────── card objects ─────────
local function nickname(c)
  if c.n == nil then return "Face-down card" end
  -- (a two-faced card names both its faces, the one it shows first: docs/card-other-side-spec.md)
  return c.n .. (c.n2 and (" // " .. c.n2) or "") .. "\n" .. (c.tl or "") .. "\n" .. tostring(c.cmc or 0) .. "CMC"
end

COMES_BACK = "Comes back when the card that exiled it leaves."
local function description(c)
  -- (its text as changed by Mind Bend, Exchange of Words, Deadpool, Volrath's Shapeshifter: the changed text, and the
  -- printed card under its new name, hp-25 2026-10-27)
  local s = c.ct and ("[b]Text changed:[/b]\n" .. c.ct) or (c.tx or "")
  if c.pn then s = "[b]" .. c.pn .. "[/b], as " .. tostring(c.n) .. "\n" .. s end
  if c.p ~= nil and c.t ~= nil then s = s .. "\n[b]" .. tostring(c.p) .. "/" .. tostring(c.t) .. "[/b]" end
  -- (its other side's text, the engine's being the side it shows: Stomp on Bonecrusher Giant, Tibalt in Valki's state
  -- 2, readable in a hand, docs/card-other-side-spec.md)
  if c.t2 ~= nil and c.n2 ~= nil then s = s .. (s == "" and "" or "\n\n") .. "[b]" .. tostring(c.n2) .. "[/b]\n" .. tostring(c.t2) end
  if c.ew and c.rl then s = s .. "\n[i]" .. COMES_BACK .. "[/i]" end
  -- (what it can still do from a graveyard or exile, and its counters there: flashback, madness, warp, plot, suspend's
  -- time counters, from the bridge's cardNotes)
  for _, line in ipairs(c.nt or {}) do s = s .. (s == "" and "" or "\n") .. "[i]" .. tostring(line) .. "[/i]" end
  -- (what it costs now, when the engine says it isn't its printed cost: the cost badge's words, there too for a hand
  -- TTS might draw no badge on, docs/cost-badge-spec.md)
  if c.ec ~= nil then
    local ch = engineCostChange(c.mc, c.ec, c.em)
    if ch ~= nil then s = s .. (s == "" and "" or "\n") .. "[b]" .. ch.text .. "[/b]" end
  end
  return (s:gsub('"', "'"))
end

-- TTS caches card images by CustomDeck number for the whole save, so two different pictures under the same number
-- show the same image (engine cards once all used 1, which the table's "The Ring" emblem also uses). Each picture
-- gets its own number, counting up from 3000 (above the importer's small numbers).
-- The numbers must stay SMALL: TTS's save/rewind snapshot costs time in proportion to a card's number (measured
-- 2026-10-19: number 1 = 0 ms, 999999 = 2.5 ms, 12517809 = 25 ms per card per snapshot). The old hash numbers
-- (1-20 million) made every rewind snapshot take 2.7 s with ~100 engine cards on the table.
local ENGINE_KEY_BASE = 3000
local engineKeys, engineKeyNext = nil, ENGINE_KEY_BASE
local function seedEngineKeys()
  engineKeys = {}
  -- numbers already used by engine cards in this save keep their picture, so a reloaded game never shows a wrong one
  for _, o in ipairs(getObjects()) do
    if (o.type == "Card" or o.type == "Deck") and (tostring(o.getGMNotes()):find("^engine") or o.getGMNotes() == "libcard") then
      for k, cd in pairs(o.getData().CustomDeck or {}) do
        k = tonumber(k)
        if k ~= nil and k >= ENGINE_KEY_BASE and k < 1000000 then
          engineKeys[tostring(cd.FaceURL) .. "|" .. tostring(cd.BackURL)] = k
          if k >= engineKeyNext then engineKeyNext = k + 1 end
        end
      end
    end
  end
end
function engineDeckKey(face, back)
  if engineKeys == nil then seedEngineKeys() end
  local str = tostring(face) .. "|" .. tostring(back)
  local k = engineKeys[str]
  if k == nil then
    k = engineKeyNext
    engineKeyNext = engineKeyNext + 1
    engineKeys[str] = k
  end
  return k
end

local function deckEntry(face, back)
  return { FaceURL = face, BackURL = back, NumWidth = 1, NumHeight = 1, BackIsHidden = true, UniqueBack = false, Type = 0 }
end

-- A LOCKED deck silently refuses putObject (measured 2026-10-19). Unlock it, put, and lock it again a frame later,
-- once the LAST put into it has landed: a put made while an earlier one's re-lock was still to come found the deck
-- unlocked, scheduled no re-lock of its own, and was refused when that re-lock came first (the trash, 2026-11-06).
enginePutsPending = {} -- deck guid -> { n = puts still landing, relock = it was locked before the first }
function enginePutInDeck(deck, obj)
  if deck == nil or deck.isDestroyed() or obj == nil or obj.isDestroyed() then return end
  local guid = deck.getGUID()
  local p = enginePutsPending[guid]
  if p == nil then
    p = { n = 0, relock = deck.getLock() }
    enginePutsPending[guid] = p
  end
  if p.relock then deck.setLock(false) end
  obj.setLock(false)
  deck.putObject(obj)
  p.n = p.n + 1
  Wait.frames(function()
    p.n = p.n - 1
    if p.n > 0 then return end
    if enginePutsPending[guid] == p then enginePutsPending[guid] = nil end
    if p.relock and deck ~= nil and not deck.isDestroyed() then deck.setLock(true) end
  end, 1)
end

-- Removing objects without the pause: TTS spends ~360 ms in the frame after EVERY destruct() (measured 2026-10-19
-- with PresentMon: one card 358 ms, five in one frame 1807 ms, locked or not, wherever it is; putting a card into a
-- bag costs the same), but a card merged into a DECK with putObject costs nothing. So engine cards that leave the
-- table are merged into a trash deck in a table corner, invisible to everyone and not grabbable. (It must sit on the
-- table: unlocked for the merge, a deck under the table is pushed back up.) Every TRASH_MAX cards the trash is
-- thrown away (one pause) and a new one starts; the game's end clears the rest.
local TRASH_SPOT, TRASH_MAX = Vector(52, 1.5, 33), 300
local engineTrash, trashQueue, trashSpawning = nil, {}, false
function engineEveryone()
  local all = Player.getAvailableColors()
  all[#all + 1] = "Grey"
  all[#all + 1] = "Black"
  return all
end
local function hideTrash(o)
  o.interactable = false
  o.setInvisibleTo(engineEveryone())
end
local function feedTrash()
  local t = engineTrash
  if t == nil or t.isDestroyed() then return end
  for _, o in ipairs(trashQueue) do
    if o ~= nil and not o.isDestroyed() then enginePutInDeck(t, o) end
  end
  trashQueue = {}
end
engineDebugDispose = false -- true: print every engine card the table removes (hunting "missing object" problems)
function engineDispose(o)
  if o == nil or o.isDestroyed() then return end
  if engineDebugDispose and tostring(o.getGMNotes()):find("^engine:") then
    print("[engine] remove " .. tostring(o.getGMNotes()) .. " (" .. (tostring(o.getName()):match("^[^\n]*") or "") .. ")")
  end
  if o.type ~= "Card" and o.type ~= "Deck" then o.destruct() return end
  o.setGMNotes("enginetrash") -- no longer an engine card: the spawn/destroy/container watchers leave it alone
  o.highlightOff()
  o.clearContextMenu()
  hideTrash(o)
  o.setLock(true)
  o.setPosition(TRASH_SPOT + Vector(0, 3, 0))
  trashQueue[#trashQueue + 1] = o
  if engineTrash ~= nil and not engineTrash.isDestroyed() and engineTrash.getQuantity() >= TRASH_MAX then
    engineTrash.destruct() -- one pause per TRASH_MAX cards instead of one per card
    engineTrash = nil
  end
  if engineTrash ~= nil and not engineTrash.isDestroyed() then feedTrash() return end
  if trashSpawning then return end
  trashSpawning = true
  local k = engineDeckKey(ENGINE_BACK, ENGINE_BACK)
  local flat = { posX = 0, posY = 0, posZ = 0, rotX = 0, rotY = 0, rotZ = 0, scaleX = 1, scaleY = 1, scaleZ = 1 }
  local card = { Name = "Card", Nickname = "Trash", GMNotes = "enginetrash", CardID = k * 100, CustomDeck = { [k] = deckEntry(ENGINE_BACK, ENGINE_BACK) }, Transform = flat }
  spawnObjectData({ data = { Name = "Deck", Nickname = "Engine trash", GMNotes = "engine:trash", Locked = true,
    DeckIDs = { k * 100, k * 100 }, CustomDeck = { [k] = deckEntry(ENGINE_BACK, ENGINE_BACK) }, ContainedObjects = { card, card }, Transform = flat },
    position = TRASH_SPOT, callback_function = function(d)
      trashSpawning = false
      hideTrash(d)
      engineTrash = d
      feedTrash()
    end })
end

-- Does object o show a picture (not the plain Magic back) that board card c's new object will show too? A two-faced
-- card changing face on the table (a transform, a rewind across one, cast from the hand) gets an object with the same
-- pictures, often turned round (face <-> back).
function engineSharesPicture(o, c)
  local okCo, cur = pcall(function() return o.getCustomObject() end)
  if not okCo or type(cur) ~= "table" then return false end
  local face, back = c.n == nil and ENGINE_BACK or (c.f or ENGINE_BACK), c.b or ENGINE_BACK
  for _, u in ipairs({ cur.face, cur.back }) do
    if u ~= nil and u ~= ENGINE_BACK and (u == face or u == back) then return true end
  end
  return false
end
-- The old object of card <id> being replaced by one with the same pictures: hidden at once (no buttons, so no badge
-- floats where it was) and thrown away only once the new object is there and a moment has passed. Real TTS drew
-- nothing for a new card whose pictures were those of one removed as it arrived, the same pictures turned round: Neo
-- Exdeath after its transform, live 2026-12-11 (only its 13/3 badge showed), as a card turned to state 2 on the playmat
-- did (docs/card-other-side-spec.md, 2026-12-08). Its GM notes are no engine card's meanwhile: the watchers leave it be.
function engineRetire(o, id)
  if o == nil or o.isDestroyed() then return end
  o.setGMNotes("engineretired")
  o.highlightOff()
  o.clearContextMenu()
  o.clearButtons()
  hideTrash(o)
  o.setLock(true)
  o.setPosition(TRASH_SPOT + Vector(0, 6, 0))
  local function gone() if not o.isDestroyed() and o.getGMNotes() == "engineretired" then engineDispose(o) end end
  Wait.condition(function() Wait.time(gone, 2) end, function()
    local n = engineObjs[id]
    return engineSpawning[id] == nil and n ~= nil and n ~= o
  end, 10, gone)
end

local FLAT = { posX = 0, posY = 0, posZ = 0, rotX = 0, rotY = 0, rotZ = 0, scaleX = 1, scaleY = 1, scaleZ = 1 }
-- The one builder of an engine card's data (what TTS spawns). how: nil, a card on its own (locked, tagged "engine");
-- "inside", a member of a graveyard or exile pile deck; "search", a member of the library deck during a search, with
-- the plain back like the library's other cards. A member is neither locked nor tagged (the deck is locked).
local function engineCardData(c, how)
  local hidden = c.n == nil
  local face, back = hidden and ENGINE_BACK or (c.f or ENGINE_BACK), how == "search" and ENGINE_BACK or (c.b or ENGINE_BACK)
  local key = engineDeckKey(face, back)
  local own = how == nil
  local d = {
    Name = "Card", Nickname = nickname(c), Description = description(c), GMNotes = "engine:" .. tostring(c.id),
    Transform = FLAT, CardID = key * 100, Locked = own or nil, Tags = own and { "engine" } or nil,
    CustomDeck = { [key] = deckEntry(face, back) },
  }
  -- A two-faced card on its own whose back is the plain back (a hand, engineWantsStates) has a second TTS state, its
  -- other face (c.o2) over the same plain back, to read and cast by (docs/card-other-side-spec.md): other players see
  -- only the Magic back, either state. Changing state is looking: the engine's card stays as it is. A card whose back
  -- already is its other face (the battlefield, the command zone) has one state and is flipped to read it: real TTS
  -- drew nothing for a card turned to state 2 lying on the playmat or the commander slots, and every other card with
  -- those pictures vanished with it until a card was turned elsewhere (Exdeath in the command zone, live 2026-12-08).
  -- A member of a pile or the library has one state.
  if own and engineWantsStates(c) then
    local key2 = engineDeckKey(c.o2, back)
    d.States = { ["2"] = { Name = "Card", Nickname = d.Nickname, Description = d.Description, GMNotes = d.GMNotes, Transform = FLAT,
      CardID = key2 * 100, Locked = d.Locked, Tags = { "engine" }, CustomDeck = { [key2] = deckEntry(c.o2, back) } } }
  end
  return d
end

-- Does board card c get a second TTS state (its other face)? A two-faced card known face up whose back is the plain
-- back, i.e. in a hand: elsewhere its back is its other face, read by flipping it (engineCardData)
function engineWantsStates(c)
  if c.n == nil or c.o2 == nil then return false end
  local face, back = c.f or ENGINE_BACK, c.b or ENGINE_BACK
  return c.o2 ~= face and c.o2 ~= back
end
local function firstLine(s) return (tostring(s or ""):match("^[^\n]*") or "") end
-- Is object o still the picture of board card c? Its name line as c's, or c's own name: the other face's name (n2)
-- arriving after the card was drawn renames it, it doesn't replace it. A two-faced card drawn before its other side was
-- known (or taken out of a pile, where cards have one state) is replaced to get its second state.
function engineSameCard(o, c)
  local line = firstLine(o.getName())
  if line ~= firstLine(nickname(c)) and line ~= tostring(c.n) then return false end
  -- (and one with states it shouldn't have, from a hand or an older table: replaced by one without)
  if engineWantsStates(c) ~= (o.getStateId() ~= -1) then return false end
  return true
end

-- seen: a board's render (its `seen` table), whose hand lists are asked once each and kept in engineHandCache until
-- the next render. A render places each card once, so no card's hand changes before it is asked about; asking TTS
-- again for every hand card made a hand of n cards cost n getHandObjects lists of n (slow tail, docs/slow-tail-2026-11.md).
local function isInHand(o, color, index, seen)
  local hand
  if seen ~= nil then
    if engineHandCache == nil or engineHandCache.seen ~= seen then engineHandCache = { seen = seen, lists = {} } end
    local key = color .. "|" .. tostring(index or 1)
    hand = engineHandCache.lists[key]
    if hand == nil then hand = Player[color].getHandObjects(index or 1) or {} engineHandCache.lists[key] = hand end
  else hand = Player[color].getHandObjects(index or 1) or {} end
  for _, h in ipairs(hand) do if h == o then return true end end
  return false
end

-- Put engine card `c` at pos/rot (or into `handColor`'s hand). Spawns it the first time.
-- A seated player may drag their own battlefield and command-zone cards; everything else stays locked.
-- Keeps obj as the only object carrying engine id `id` (pile and library decks are rebuilt often).
local function keepOnly(id, obj)
  local gm = "engine:" .. id
  for _, o in ipairs(getObjects()) do
    if o ~= obj and tostring(o.getGMNotes()) == gm then engineDispose(o) end
  end
end

-- Cards an open question asks someone to click (a target, an attacker to block, a card to choose, a planeswalker to
-- attack): unlocked while it is open, even the AI's. TTS reports no click on a locked object, and the AI's cards are
-- always locked, so its creatures couldn't be targeted or blocked by clicking (2026-10-22 playtest).
engineClickable = {}
local function isFree(meta)
  return meta ~= nil and (meta.zone == "battlefield" or meta.zone == "command" or meta.zone == "playable") and meta.color ~= nil
    and Player[meta.color] ~= nil and Player[meta.color].seated
end

engineOps = {} -- what the last frames asked TTS to do (profiling)
local function op(name) engineOps[name] = (engineOps[name] or 0) + 1 end

-- Counters, damage and changed power/toughness show as a small label on the card (phase 3).
engineBadge = {} -- engine card id -> label currently on its card
enginePhaseTint = {} -- engine card id -> true while its card is dimmed as phased out
engineGroupShown = {} -- engine card id -> the "xN" count its badge last showed (a group that grows flashes gold)

local COUNTER_NAMES = { P1P1 = "+1/+1", M1M1 = "-1/-1", LOYALTY = "Loyalty", POISON = "Poison", SHIELD = "Shield",
  STUN = "Stun", LORE = "Lore", OIL = "Oil", CHARGE = "Charge", TIME = "Time", FADE = "Fade", AGE = "Age", DEFENSE = "Defense" }
-- Every seat colour, in one list: what the pop-ups, the effects, the GIF panels and the tie strip each go through to show
-- something to everyone but the players who closed it (ipairs only: nothing sorts or changes it)
ENGINE_SEATS = { "White", "Brown", "Red", "Orange", "Yellow", "Green", "Teal", "Blue", "Purple", "Pink", "Grey", "Black" }
-- The click of a label drawn on a card (its badges, status box, cost badge, a count): a click on that card, as if the
-- label weren't there. A button takes the click from the object under it, so a tall status box ("At end step:
-- sacrifice Pestermite" on Mairsil) caught the click meant for the card when it was a target (hand test Mairsil bug 1).
-- On anything else (a life counter's marks) it does nothing.
function engineNoop(obj, color)
  if obj == nil or color == nil or Player == nil or Player[color] == nil or onPlayerAction == nil then return end
  local okGm, gm = pcall(function() return tostring(obj.getGMNotes()) end)
  if not okGm or string.sub(gm, 1, 7) ~= "engine:" then return end
  onPlayerAction(Player[color], Player.Action.Select, { obj })
end
-- M5 step 2, Arena's layout: power/toughness bottom right (blue when raised, red when lowered or damaged: the
-- toughness shown is what is left after damage), loyalty/defense there for planeswalkers and battles, +1/+1 and
-- -1/-1 counters as a dark-blue tag top right with other counters under it, "xN" top left on a group of tokens.
-- One string per card (engineBadge) decides whether anything changed; then its buttons are drawn again.
local BADGE = { pt = { 0.62, 0.3, 1.18 }, ctr = { 0.6, 0.3, -1.12 }, grp = { -0.62, 0.3, -1.12 }, cp = { -0.55, 0.3, 1.18 }, cpBg = { 0.42, 0.18, 0.55, 0.95 },
  kw = { 0, 0.3, 0.1 }, kwBg = { 0.05, 0.32, 0.12, 0.95 }, tb = { 0, 0.29, 0.74 }, tbBg = { 0.95, 0.92, 0.84, 0.98 },
  poBg = { 0.1, 0.16, 0.42, 0.95 }, poTint = { 0.38, 0.42, 0.62 }, room = { 0, 0.3, 0.55 }, roomBg = { 0.36, 0.2, 0.05, 0.95 },
  black = { 0, 0, 0, 0.85 }, grew = { 0.8, 0.55, 0.05, 0.95 }, up = { 0.1, 0.35, 0.8, 0.95 }, down = { 0.62, 0.08, 0.08, 0.95 }, ctrBg = { 0.06, 0.16, 0.42, 0.95 } }
local function badgeParts(c)
  local parts = {}
  -- words to lines of at most max characters, onto the end of lines
  local function wrapInto(lines, words, max)
    local cur = ""
    for _, w in ipairs(words) do
      if cur ~= "" and #cur + #w + 1 > max then lines[#lines + 1] = cur cur = w else cur = cur == "" and w or (cur .. " " .. w) end
    end
    if cur ~= "" then lines[#lines + 1] = cur end
    return lines
  end
  -- a dungeon's room, where it leads and the dungeons completed, the bridge's words (dungeonLabel), the room's text as
  -- its tooltip (docs/planechase-dungeon-engine-spec.md D7)
  if type(c.dg) == "string" and c.dg ~= "" then parts[#parts + 1] = { "room", c.dg, BADGE.roomBg, type(c.dgt) == "string" and c.dgt or "" } end
  -- (a stack of a pile the engine stopped counting at its cap, the bridge's inf: "infinitely many" by the rules, the
  -- engine keeping ENGINE_TOKEN_CAP real tokens; docs/big-turns-2-spec.md 1.6)
  if (c.groupN or 1) > 1 then
    if c.groupInf then parts[#parts + 1] = { "grp", "x" .. engineInfText(), BADGE.black, "Infinitely many (the engine keeps " .. ENGINE_TOKEN_CAP .. " real tokens)" }
    else parts[#parts + 1] = { "grp", "x" .. c.groupN, BADGE.black } end
  end
  -- a copy of another card (Phantasmal Image as Kenrith): which of two alike is the copy (legend rule, playtest 2026-10-26)
  if c.cp then parts[#parts + 1] = { "cp", "COPY", BADGE.cpBg } end
  -- its text as changed (Mind Bend's "islandwalk", Deadpool's exchanged text box): a box over the card's own text box,
  -- wrapped to the card's width, at most 4 lines here and the whole text in its tooltip (hp-25 2026-10-27); it stops
  -- under the type line, which no text change touches (Llanowar Elves' "(no text)" hid "Creature - Elf Druid", 2026-11-05)
  if c.ct then
    local lines = {}
    for para in (tostring(c.ct) .. "\n"):gmatch("([^\n]*)\n") do
      local words = {}
      for w in para:gmatch("%S+") do words[#words + 1] = w end
      wrapInto(lines, words, 28)
    end
    if #lines > 4 then
      local cut = {}
      for k = 1, 3 do cut[k] = lines[k] end
      cut[4] = "... (point at it for the rest)"
      lines = cut
    end
    parts[#parts + 1] = { "tb", table.concat(lines, "\n"), BADGE.tbBg, "Text changed: " .. tostring(c.ct), { 0.08, 0.06, 0.04 } }
  end
  -- One status box per card: phased out (it stays where it was, not in any pile; dimmed in updateBadge, and it counts as
  -- not there until it phases in), what changed about it (kw: "Hexproof from red" from Skrelv, hp-07 #31) and its own
  -- always-on keywords (ow). Over the art, its bottom edge just above the type line, growing upward: every status shows,
  -- wrapped card-wide, and none of it covers the text box. Attached cards sit beside the card, clear of it; the ability
  -- buttons are the other box, from the card's top, above this one where they meet. (2026-11-02: "Hexproof +5 more", and
  -- a PHASED OUT box over the text.)
  local status = {}
  for _, list in ipairs({ c.kw or {}, c.ow or {} }) do
    for _, s in ipairs(list) do status[#status + 1] = s end
  end
  if c.po or #status > 0 then
    local words = {}
    for k, s in ipairs(status) do
      local item = k < #status and (s .. ",") or s
      if #item <= 20 then words[#words + 1] = item else for w in item:gmatch("%S+") do words[#words + 1] = w end end
    end
    local lines = wrapInto(c.po and { "PHASED OUT" } or {}, words, 20)
    parts[#parts + 1] = { "kw", table.concat(lines, "\n"), c.po and BADGE.poBg or BADGE.kwBg, table.concat(status, ", ") }
  end
  local dmg = tonumber(c.dmg or 0) or 0
  local ctr, special, names = {}, nil, {}
  for k in pairs(c.ctr or {}) do names[#names + 1] = k end
  table.sort(names)
  local plus = 0
  for _, k in ipairs(names) do
    local n, up = tonumber(c.ctr[k]) or 0, string.upper(k)
    if up == "P1P1" then plus = plus + n
    elseif up == "M1M1" then plus = plus - n
    elseif up == "LOYALTY" or up == "DEFENSE" then special = engineCompact(n)
    else ctr[#ctr + 1] = engineCompact(n) .. " " .. (COUNTER_NAMES[up] or (string.upper(k:sub(1, 1)) .. string.lower(k:sub(2)))) end
  end
  -- (the numbers compact past 9,999, "+12.3K/+12.3K", "∞" at the engine's cap: engineCompact, stress catalog #10)
  if plus ~= 0 then table.insert(ctr, 1, (plus > 0 and "+" or "") .. engineCompact(plus) .. "/" .. (plus > 0 and "+" or "") .. engineCompact(plus)) end
  if #ctr > 0 then parts[#parts + 1] = { "ctr", table.concat(ctr, "\n"), BADGE.ctrBg } end
  if c.p ~= nil and c.t ~= nil then
    -- bp/bt: the numbers on the card's picture, nil when it shows none (an X/X token's */*, a Tarmogoyf) or isn't
    -- known: then the badge always says the numbers, black, or down when damaged, never up (a 6/6 Dinosaur Beast
    -- showed none)
    local p, t, bp, bt = tonumber(c.p), tonumber(c.t), tonumber(c.bp), tonumber(c.bt)
    local known = c.bp ~= nil and c.bt ~= nil
    -- (a nil base is a change: tostring(nil) is "nil")
    local changed = tostring(c.p) ~= tostring(c.bp) or tostring(c.t) ~= tostring(c.bt)
    if changed or dmg > 0 then
      local lower = dmg > 0 or (p and bp and p < bp) or (t and bt and t < bt)
      parts[#parts + 1] = { "pt", engineCompact(c.p) .. "/" .. engineCompact(t and (t - dmg) or c.t), lower and BADGE.down or (known and BADGE.up or BADGE.black) }
    end
  elseif special ~= nil then parts[#parts + 1] = { "pt", special, BADGE.black } end
  return parts
end
local function badgeText(c)
  local out = {}
  for _, b in ipairs(badgeParts(c)) do out[#out + 1] = b[1] .. "=" .. b[2] .. "=" .. table.concat(b[3], ",") .. ((b[1] == "kw" and c.tap) and "=tapped" or "") end
  return table.concat(out, ";")
end
-- The cost badge (docs/cost-badge-spec.md, 2026-11-11): what a card in a hand, a command zone, a playable row or a
-- revealed strip costs now, when the engine says it isn't its printed cost (the bridge's ec beside the printed mc:
-- Forge's own sum of every reduction, increase and the commander tax). A counter like the table's other counters (their
-- box colour, a white number) covers the generic pip with the whole new generic amount ("3", never "+1"); a thin rim
-- under it says cheaper (green) or dearer (red). A change to a coloured symbol (Emerald Medallion's {G} off) is a chip
-- left of the pips ("-G"). Display only: the payment question says what is paid. Never on the battlefield (the counters
-- box sits there). Places: the pips' centres along the title bar, the rightmost at x, one step apart, at z; the counter
-- a little left of the pip's centre so its rim stops at the next pip. Estimates from a real card's proportions (63 x 88
-- mm on a 2.19 x 3.06 card, 480 button units to a local unit), to calibrate on the real table with tools/tts-shot.ps1.
BADGE.cost = { x = 0.85, step = 0.125, y = 0.3, z = -1.28, pip = 0.115, w = 80, h = 80, per = 30, rim = 8, dx = -0.03, fs = 64,
  chipW = 40, chipPer = 30, chipH = 66, chipFs = 52, gap = 0.02, unit = 480 }
BADGE.less, BADGE.more = { 0.15, 0.62, 0.2, 0.95 }, { 0.75, 0.12, 0.1, 0.95 }
ENGINE_COST_ZONES = { hand = true, command = true, playable = true, revealed = true }
-- A mana cost's symbols, "{2}{R}{W/P}" -> { "2", "R", "W/P" } (upper case). Plain find, no pattern: MoonSharp's.
function engineCostPips(s)
  local out, i = {}, 1
  s = tostring(s or "")
  while true do
    local a = string.find(s, "{", i, true)
    if a == nil then break end
    local b = string.find(s, "}", a + 1, true)
    if b == nil then break end
    out[#out + 1] = string.upper(string.sub(s, a + 1, b - 1))
    i = b + 1
  end
  return out
end
-- The printed cost mc against the cost now ec: nil when they say the same (or either is missing), else { generic = the
-- new generic sum or nil when it didn't change, hadGeneric = the printed cost has a generic pip, pips = how many
-- symbols the printed cost has, chip = "-G" / "+BB" / "-W/U +R" or nil, dir = "less" or "more" (dearer anywhere wins),
-- text = the hover words, with em, the way it is cast from a graveyard or exile, as "by flashback" }. Generic is the
-- {N} symbols only: X, hybrid ({2/W}, {W/U}), Phyrexian and {C} are symbols.
function engineCostChange(mc, ec, em)
  if type(mc) ~= "string" or type(ec) ~= "string" or ec == "" or mc == ec then return nil end
  local function split(s)
    local r = { generic = 0, has = false, sym = {}, n = 0 }
    for _, p in ipairs(engineCostPips(s)) do
      r.n = r.n + 1
      if string.find(p, "^%d+$") then r.generic = r.generic + tonumber(p) r.has = true
      else r.sym[p] = (r.sym[p] or 0) + 1 end
    end
    return r
  end
  local a, b = split(mc), split(ec)
  if b.n == 0 then return nil end
  local out, more, less = { pips = a.n, hadGeneric = a.has }, false, false
  if a.generic ~= b.generic then
    out.generic = b.generic
    if b.generic > a.generic then more = true else less = true end
  end
  local keys, chip = {}, {}
  for k in pairs(a.sym) do keys[#keys + 1] = k end
  for k in pairs(b.sym) do if a.sym[k] == nil then keys[#keys + 1] = k end end
  table.sort(keys)
  for _, k in ipairs(keys) do
    local d = (b.sym[k] or 0) - (a.sym[k] or 0)
    if d ~= 0 then
      chip[#chip + 1] = (d > 0 and "+" or "-") .. (#k == 1 and string.rep(k, math.abs(d)) or (k .. (math.abs(d) > 1 and ("x" .. math.abs(d)) or "")))
      if d > 0 then more = true else less = true end
    end
  end
  if not more and not less then return nil end
  out.chip = #chip > 0 and table.concat(chip, " ") or nil
  out.dir = more and "more" or "less"
  out.text = "Costs " .. ec .. " now" .. (type(em) == "string" and em ~= "" and (" by " .. em) or "") .. " (printed " .. (mc ~= "" and mc or "no mana cost") .. ")"
  return out
end
-- The cost badge's buttons for card c, in drawing order: { name, label, colour, tooltip, font colour, { x, y, z, w, h,
-- fs } }. The rim first, a little below the counter, which is drawn over it; the chip last.
-- First, a playable row card's origin when it came from a graveyard or exile (the bridge's og): "FROM GRAVEYARD" or
-- "FROM EXILE" across the top of its art, as it left that pile for the row (readability audit B4; live check 1, an
-- adventure creature on its adventure showed nothing). Its hover says where it is cast from, and why when the bridge
-- knows (ogw: who let it be played, madness, warp).
BADGE.from = { x = 0, y = 0.3, z = -0.8, w = 760, h = 110, fs = 70, bg = { 0.24, 0.2, 0.3, 0.95 } }
function engineCostParts(c)
  local parts = {}
  if c.fd or c.pv then return parts end -- (a card hidden from the others: buttons may show to every player, so none)
  if c.og == "graveyard" or c.og == "exile" then
    local F = BADGE.from
    local tip = c.og == "exile" and "Playable from exile" or "Playable from its owner's graveyard"
    if type(c.ogw) == "string" and c.ogw ~= "" then tip = tip .. ": " .. c.ogw end
    parts[1] = { "costFrom", c.og == "exile" and "FROM EXILE" or "FROM GRAVEYARD", F.bg, tip, { 1, 1, 1 }, { x = F.x, y = F.y, z = F.z, w = F.w, h = F.h, fs = F.fs } }
  end
  local ch = engineCostChange(c.mc, c.ec, c.em)
  if ch == nil then return parts end
  local B = BADGE.cost
  local first = B.x - B.step * (ch.pips - 1) -- (the leftmost pip's centre)
  local left = first - B.pip / 2 -- (the left edge of what the badge covers so far: the chip goes left of it)
  if ch.generic ~= nil then
    -- (over the generic pip, or where one would be: left of the first symbol of a cost with none, Thalia on {R})
    local slot = ch.hadGeneric and first or (first - B.step)
    local label = tostring(ch.generic)
    local w = B.w + B.per * (#label - 1)
    local x = slot + B.dx - (w - B.w) / 2 / B.unit -- (wider to the left: its right edge stays short of the next pip)
    parts[#parts + 1] = { "costRim", "", ch.dir == "more" and BADGE.more or BADGE.less, ch.text, nil, { x = x, y = B.y - 0.01, z = B.z, w = w + 2 * B.rim, h = B.h + 2 * B.rim, fs = 10 } }
    parts[#parts + 1] = { "cost", label, BADGE.ctrBg, ch.text, { 1, 1, 1 }, { x = x, y = B.y, z = B.z, w = w, h = B.h, fs = B.fs } }
    left = math.min(left, x - (w / 2 + B.rim) / B.unit)
  end
  if ch.chip ~= nil then
    local w = B.chipW + B.chipPer * #ch.chip
    local dearer = string.find(ch.chip, "+", 1, true) ~= nil
    parts[#parts + 1] = { "costChip", ch.chip, dearer and BADGE.more or BADGE.less, ch.text, { 1, 1, 1 }, { x = left - B.gap - w / 2 / B.unit, y = B.y, z = B.z, w = w, h = B.chipH, fs = B.chipFs } }
  end
  return parts
end
-- The one string that says whether the cost badge changed (updateBadge's engineBadge)
function engineCostText(c)
  local out = {}
  for _, b in ipairs(engineCostParts(c)) do out[#out + 1] = b[1] .. "=" .. b[2] .. "=" .. table.concat(b[3], ",") .. "=" .. string.format("%.3f", b[6].x) .. "=" .. tostring(b[4]) end
  return table.concat(out, ";")
end
function engineCostDraw(o, c)
  for _, b in ipairs(engineCostParts(c)) do
    local g = b[6]
    o.createButton({ click_function = "engineNoop", function_owner = Global, label = b[2], position = { g.x, g.y, g.z }, rotation = { 0, 0, 0 },
      width = g.w, height = g.h, font_size = g.fs, color = b[3], font_color = b[5] or { 1, 1, 1 }, tooltip = b[4] or "" })
  end
end
local function updateBadge(o, c, zone)
  if o == nil or o.isDestroyed() then return end
  enginePeekShow(o, c, zone) -- (a face-down card's face for the seats that may look at it, and no one else)
  if zone == "battlefield" and c.po then
    if o.getColorTint().r > 0.6 then o.setColorTint(BADGE.poTint) end
    enginePhaseTint[c.id] = true
  elseif enginePhaseTint[c.id] then
    enginePhaseTint[c.id] = nil
    o.setColorTint({ 1, 1, 1 })
  end
  -- (a face-down permanent has badges too, drawn on the side that faces up, its back: one pumped or damaged said nothing.
  -- Its base is the rules' 2/2, bridge tableCard, so a plain morph has none. "=under" in the text redraws it with the next board after a flip.)
  -- (a card in a hand, a command zone, a playable row or a revealed strip shows only its cost badge, and none while its
  -- owner has it turned over: engineCostParts; a dungeon in the command zone shows its room badge instead)
  local room = zone == "command" and type(c.dg) == "string" and c.dg ~= ""
  local costZone = ENGINE_COST_ZONES[zone] == true and not engineFlipped[c.id] and not room
  -- (and a suspended card beside its exile pile, its time counters: engineTimeCounters)
  -- (and a stack card standing for a run of one trigger, its "xN": the bridge's stackGroups)
  local text = (zone == "battlefield" or zone == "suspended" or room or (zone == "stack" and (c.groupN or 1) > 1)) and badgeText(c) or (costZone and engineCostText(c)) or ""
  if text ~= "" and (c.fd == true) ~= (engineFlipped[c.id] == true) then text = text .. "=under" end
  -- (the card's ability buttons are drawn with its badges: one set of buttons per card, engineAbilityButtons)
  local ab = engineAbilitySig ~= nil and engineAbilitySig(c) or ""
  if engineBadge[c.id] == text .. "#" .. ab then return end
  local had = engineBadge[c.id] ~= nil and engineBadge[c.id] ~= "" and engineBadge[c.id] ~= "#"
  engineBadge[c.id] = text .. "#" .. ab
  if had then o.clearButtons() end
  if ab ~= "" then Wait.frames(function() if not o.isDestroyed() and engineBadge[c.id] == text .. "#" .. ab then engineAbilityButtons(o, c) end end, 1) end
  -- a group of identical tokens that just grew ("x2" -> "x3") shows its count in gold for a moment: a new token that
  -- joins a group adds no card, and a player looked for it in vain (Grist's Insect, 2026-10-22 playtest)
  local grew = (c.groupN or 1) > (engineGroupShown[c.id] or 1)
  engineGroupShown[c.id] = c.groupN or 1
  if text == "" then return end
  if costZone then engineCostDraw(o, c) return end
  for k, b in ipairs(badgeParts(c)) do
    if b[1] == "grp" and grew then
      local mark = text .. "#" .. ab
      Wait.time(function() if engineBadge[c.id] == mark and not o.isDestroyed() then o.editButton({ index = k - 1, color = BADGE.black }) end end, 1.5)
    end
    local lines, longest = 1, 0
    for line in (b[2] .. "\n"):gmatch("([^\n]*)\n") do longest = math.max(longest, #line) lines = lines + 1 end
    lines = lines - 1
    local pos = BADGE[b[1]]
    local kwb, tbb = b[1] == "kw" or b[1] == "room", b[1] == "tb"
    -- (the status box: smaller, card-wide at most, its bottom edge fixed, growing upward; the changed text box: smaller
    -- still, card-wide, centred on the card's text box)
    local fs, lineH = tbb and 64 or kwb and 90 or 180, tbb and 78 or kwb and 102 or 165
    local h = tbb and math.max(390, 80 + lineH * lines) or kwb and (60 + lineH * lines) or (180 + lineH * lines)
    -- (a tall counter list grows downward from the top-right corner)
    local where, turn = { pos[1], pos[2], pos[3] + (b[1] == "ctr" and 0.13 * (lines - 1) or kwb and -h / 2000 or 0) }, { 0, 0, 0 }
    -- (a tapped card turns its status box back so it reads the right way up, as engineAbilityButtons does)
    if kwb and c.tap then where, turn = { -where[3], pos[2], 0 }, { 0, -90, 0 } end
    -- (on the back of a card lying face down: turned over with it, so it sits at the same corner as seen from above; the
    -- card's flip about its length reverses a turn about its upright, so a tapped one's status box turns back the other
    -- way: -90 read upside down there)
    if text:sub(-6) == "=under" then where, turn = { -where[1], -where[2], where[3] }, { turn[1], 0 - turn[2], turn[3] + 180 } end
    o.createButton({ click_function = "engineNoop", function_owner = Global, label = b[2],
      position = where, rotation = turn, width = tbb and 880 or kwb and math.min(1000, math.max(340, 50 * longest + 100)) or math.max(340, 112 * longest),
      -- (the changed text box covers the printed one from under the type line to above the power/toughness)
      height = h, font_size = fs,
      color = (b[1] == "grp" and grew) and BADGE.grew or b[3], font_color = b[5] or { 1, 1, 1 }, tooltip = b[4] or "" })
  end
end

engineFlipped = {} -- engine card id -> true while its owner has flipped it over on the table (looks only)
engineFlipAt = {}  -- engine card id -> os.clock() of its last flip (only that flip's timer turns it back)
ENGINE_LOOK_TIME = 5 -- seconds a permanent stays turned over before it shows its real face again (it has no other state)

local ATTACH_SCALE = 0.5
-- The one way an object becomes engine card <id>'s object on the table (docs/core-moves-cleanup-plan.md §3): spawned
-- for board card c (place), or taken over with c nil (a card pulled out of a pile or a search, what is left of a pile
-- deck). The face it shows is recorded, so the next board doesn't mistake it for a changed card and replace it (a
-- tutored card was once thrown away and respawned): a spawned card's from c, a taken one's from the card's details.
-- opts.held: the player just took it; the next boards wait a moment for the engine to say where it goes.
-- opts.zone, opts.lock: a spawned card, drawn as it lies there (its badges, its lock, half size when attached).
function engineCardEntry(id, obj, c, opts)
  opts = opts or {}
  engineObjs[id] = obj
  engineSpawning[id] = nil
  engineFace[id] = engineFaceKey(c or engineStatic[id] or {})
  -- (a taken card is out of its pile; a spawned one was out when place asked for it, and a pile that took it in
  -- meanwhile has marked it again: the late callback must not undo that, or the pile counts and sweeps miss it)
  if c == nil and engineInPile ~= nil then engineInPile[id] = nil end
  if opts.held then engineHeld[id] = os.clock() end
  -- a new object has no badges or buttons yet: drawn again here for a spawned card, on the next board for one taken
  -- over (the text it had when it went into a pile drew nothing, and a reanimated Serra Angel had no status box)
  engineBadge[id] = nil
  engineStackGlow[id] = nil -- (its glow too: the board's on the next board, an open question's on the next frame)
  if c ~= nil then
    updateBadge(obj, c, opts.zone)
    obj.setLock(opts.lock == true)
    -- (its zone's size: a plane larger, a scheme at the oversized card's size, an attached card smaller; engineZoneScale)
    local zs = engineZoneScale(opts.zone)
    if zs ~= 1 then obj.setScale(Vector(zs, 1, zs)) end
  end
  if engineGlowLate ~= nil then engineGlowLate(id) end
end

-- A spawn callback from an earlier game ("mtg reset" while it spawned, gen = engineGen when the spawn was asked): true,
-- and the caller touches nothing. The reset's sweep put the object in the trash already (registering it wrote a trashed
-- object into the next game's bookkeeping and locked it, an error once the trash had merged it); one the sweep missed
-- (still "engine:<id>") goes now. Card spawns (place) and the library deck.
function engineSpawnStale(gen, obj, id)
  if gen == engineGen then return false end
  if obj ~= nil and not obj.isDestroyed() and tostring(obj.getGMNotes()) == "engine:" .. id then engineDispose(obj) end
  return true
end

local function place(c, pos, rot, seen, handColor, meta)
  if c == nil or c.id == nil then return end
  if engineFlipped[c.id] then
    if meta ~= nil and (meta.zone == "battlefield" or meta.zone == "command") then
      rot = Vector(rot.x, rot.y, (rot.z + 180) % 360)
    else engineFlipped[c.id] = nil end
  end
  seen[c.id] = true
  enginePlanned[c.id] = pos
  if meta ~= nil then engineMeta[c.id] = meta end
  local free = isFree(meta) or engineClickable[c.id] == true
  if engineHeld[c.id] ~= nil then
    local decided = meta ~= nil and meta.zone ~= "hand" and meta.zone ~= "command"
    if not decided and os.clock() - engineHeld[c.id] < 3 and engineObjs[c.id] ~= nil then return end -- still waiting
    engineHeld[c.id] = nil
  end
  local o = engineObjs[c.id]
  if o ~= nil and (o.isDestroyed() or not engineSameCard(o, c) or (c.f ~= nil and engineFace[c.id] ~= engineFaceKey(c))) then
    -- the card changed identity (transformed, turned face up, ...) or its back (a double-faced card shows the plain
    -- back in a hand and its other face elsewhere): replace it (the old object kept out of sight until the new one is
    -- there when they share a picture, engineRetire)
    if not o.isDestroyed() then
      if engineSharesPicture(o, c) then engineRetire(o, c.id) else engineDispose(o) end
    end
    engineObjs[c.id], o = nil, nil
  end
  if o == nil then
    if engineSpawning[c.id] then return end
    engineSpawning[c.id] = true
    engineInPile[c.id] = nil -- (placed on its own: in no pile deck now, though it may have left one without being taken out)
    if handColor ~= nil then engineInHand[c.id] = true end
    op("spawn")
    -- (a held mill comes off the library face down and turns face up onto its spot, a moment after the one before)
    local arrive = meta ~= nil and meta.zone == "heldmill" and meta.from ~= nil and not engineAnimOff
    -- (a drawn card leaves the library face down, locked, and slides to the hand, a moment after the one before; it
    -- turns over only there, dropped into the hand as a card spawned on it is, so nobody else sees its face)
    local drawn = meta ~= nil and meta.zone == "hand" and meta.from ~= nil and not engineAnimOff
    if drawn then
      arrive = true
      engineAnimUntil[c.id] = os.clock() + DRAW_TIME + DRAW_GAP * (meta.k or 0) + 1
    end
    local gen = engineGen
    spawnObjectData({ data = engineCardData(c), position = arrive and meta.from or pos, rotation = arrive and Vector(rot.x, rot.y, 180) or rot, callback_function = function(obj)
      if engineSpawnStale(gen, obj, c.id) then return end -- (from before an "mtg reset" while the board was spawning)
      -- (only while the mill is still held, when the card arrives and again when it turns over: one let go while it
      -- spawned or waited its turn (the library clicked, a question naming it, a slow spawn) went to the fan anyway and
      -- hung there beside its copy in the pile, or short of an empty graveyard, until the next board, 2026-11-11)
      local heldMill = meta ~= nil and meta.zone == "heldmill"
      local function stillHeld() return heldMill and heldInList((enginePending[meta.color] or {}).mill or {}, c.id) end
      if arrive and stillHeld() then
        Wait.time(function()
          if obj ~= nil and not obj.isDestroyed() and engineObjs[c.id] == obj and stillHeld() then obj.setRotationSmooth(rot, false, true) obj.setPositionSmooth(pos, false, true) end
        end, math.max(0.01, ((meta.k or 1) - 1) * MILL_GAP))
      end
      if drawn then
        engineCardEntry(c.id, obj, c, { zone = "hand", lock = true })
        Wait.time(function()
          if obj ~= nil and not obj.isDestroyed() and engineObjs[c.id] == obj then obj.setPositionSmooth(pos, false, true) end
        end, math.max(0.01, (meta.k or 0) * DRAW_GAP))
        Wait.time(function()
          engineAnimUntil[c.id] = nil
          -- (still a hand card: one played or discarded meanwhile has been moved on by the board)
          if obj ~= nil and not obj.isDestroyed() and engineObjs[c.id] == obj and (engineMeta[c.id] or {}).zone == "hand" then
            obj.setLock(false) obj.setPosition(pos) obj.setRotation(rot)
          end
        end, (meta.k or 0) * DRAW_GAP + DRAW_TIME)
        return
      end
      -- (unlocked on the hand position: a card spawned there joins that hand)
      engineCardEntry(c.id, obj, c, { zone = meta and meta.zone, lock = handColor == nil and not free })
      -- let go already: the board is drawn again, which sends it where the card is now (into its pile, enginePileStrays,
      -- or onto the graveyard's spot); one redraw for every card of the mill that arrives in the same frame
      if heldMill and not stillHeld() and not engineMillRedrawDue then
        engineMillRedrawDue = true
        Wait.frames(function() engineMillRedrawDue = nil if lastTable ~= nil then engineRender(lastTable) end end, 1)
      end
    end })
    return
  end
  -- (its type line as it is now: Vraska's -2 made Relentless Rats a Treasure artifact, and the card still read
  -- "Creature — Rat", hp-22 #4 2026-10-28)
  local wantName, wantDesc = nickname(c), description(c)
  if o.getName() ~= wantName then op("name") o.setName(wantName) end
  if o.getDescription() ~= wantDesc then op("desc") o.setDescription(wantDesc) end
  local wantScale = engineZoneScale(meta and meta.zone)
  if math.abs(o.getScale().x - wantScale) > 0.01 then op("scale") o.setScale(Vector(wantScale, 1, wantScale)) end
  if handColor ~= nil then
    engineInHand[c.id] = true
    if (engineAnimUntil[c.id] or 0) > os.clock() then return end -- (a drawn card still sliding to the hand)
    if not isInHand(o, handColor, meta and meta.hand2 and 2 or 1, seen) then o.setLock(false) o.setPosition(pos) o.setRotation(rot) end
    -- (its cost badge, each board: one string compare when nothing changed)
    updateBadge(o, c, meta and meta.zone)
    return
  end
  if engineInHand[c.id] then
    -- TTS keeps re-laying-out hand cards, so a smooth move never leaves the hand: jump out first.
    engineInHand[c.id] = nil
    o.setLock(not free)
    o.setPosition(pos)
    o.setRotation(rot)
    -- (a cost badge doesn't leave the hand with its card: a spell cast showed its cost on the stack)
    if tostring(engineBadge[c.id] or ""):find("^cost") then updateBadge(o, c, meta and meta.zone) end
    return
  end
  if o.getLock() ~= (not free) then op("lock") o.setLock(not free) end
  -- (an attacking card swinging at its target: the board update leaves it alone until it is back, engineCombatLunge)
  if engineAnimUntil ~= nil and (engineAnimUntil[c.id] or 0) > os.clock() then updateBadge(o, c, meta and meta.zone) return end
  local cur, curRot = o.getPosition(), o.getRotation()
  local dr = math.abs(((curRot.y - rot.y + 540) % 360) - 180) + math.abs(((curRot.z - rot.z + 540) % 360) - 180)
  -- compare on the table plane: a card resting a little lower than planned must not be "moved" (that would
  -- interrupt its tap/untap rotation every redraw)
  local moved = (cur.x - pos.x) ^ 2 + (cur.z - pos.z) ^ 2 > 0.0025 or math.abs(cur.y - pos.y) > 0.4
  if moved then op("move") o.setPositionSmooth(pos, false, false) end
  if dr > 1 then op("rotate") o.setRotationSmooth(rot, false, false) end
  updateBadge(o, c, meta and meta.zone)
end

-- The id of a stand-in in <color>'s playable row or second hand zone for another player's hand card <id>; dragged onto
-- the battlefield it plays the real card (onObjectDrop reads the real id back out of it).
function engineCastId(color, id) return "cast:" .. tostring(color) .. ":" .. tostring(id) end
-- An object of its own for card c: its details, under the id given (a stand-in, a revealed card), with one hover line
function engineStandIn(c, id, note)
  local r = {}
  for key, v in pairs(c) do r[key] = v end
  r.id = id
  r.nt = { note }
  return r
end
-- The hand of a player another seat controls (Mindslaver's turn: White plays AI 1's turn), in the controller's second
-- hand zone, which only that player sees; its cards are the controller's to drag (Kykar re-test new bug 1). The bridge
-- sends it as ctlHand with the controller's colour, ctlBy. Each id is placed once (enginePlayableRows): a controlled
-- player who is seated keeps the cards in their own hand, and the controller gets stand-ins, cast:<controller>:<id>,
-- which play the real card when dragged onto the battlefield (one id in two hands would jump between them on every
-- board), unless the controller's playable row already has that stand-in.
function engineCtlHands(m, seen)
  local any = false
  for _, pl in ipairs(m.players or {}) do if pl.ctlBy ~= nil and #(pl.ctlHand or {}) > 0 then any = true end end
  if not any then return end
  local _, castOf, inHand = enginePlayableRows(m)
  for _, pl in ipairs(m.players or {}) do
    local by = pl.ctlBy
    local g = by and seatGeometry(by)
    if g ~= nil and #(pl.ctlHand or {}) > 0 and Player[by] ~= nil and Player[by].seated then
      local side = Player[by].getHandTransform(2)
      local base = side and side.position or (g.handPos or g.mat)
      for _, c in ipairs(pl.ctlHand) do
        local stand = engineCastId(by, c.id)
        if inHand[c.id] == by then
          place(c, base + Vector(0, 1, 0), Vector(0, g.rotY, 0), seen, by, { zone = "hand", color = by, hand2 = true })
        elseif castOf[stand] == nil then
          local r = engineStandIn(c, stand, "In " .. engineNameOf(pl.color) .. "'s hand (you control them): drag it onto the battlefield to play it")
          place(r, base + Vector(0, 1, 0), Vector(0, g.rotY, 0), seen, by, { zone = "playable", color = by, hand2 = true })
        end
      end
    end
  end
end

-- ───── The team modes (docs/game-modes-spec.md §4.1, §5.5-5.6, §6): Two-Headed Giant, 2v2, Juggernaut ─────
-- The host's teams for the next games: nil is free-for-all. "mtg mode 2hg" (Two-Headed Giant, Level 1, each player's own turn, unless "mtg 2hg turns shared" asks for Level 2) and "mtg mode
-- 2v2" (2v2, Standard only) set the sides (White + Red against Yellow + Blue, the two seats on each long side), "mtg
-- team <colour> <1|2>" moves a seat; "mtg mode juggernaut" puts the Juggernaut (ENGINE_JUGG.color, "mtg juggernaut
-- <colour>") alone against the other three, with its settings ("mtg juggernaut life|hand|draw|land|cmd|order ...");
-- "mtg mode ffa" ends it. Also the Teams button on the setup tile (onMtgSetupTeams). Sent with every start
-- (engineTeamsSent, engineTeamModeSent, engineJuggSent), so a restarted bridge needs nothing; the bridge checks them
-- (bridge/teams.js) and the engine plays them. A table reload is back on free-for-all, as Free mulligans is back on
-- none. Globals, not locals: the main chunk is at Lua's 200-local limit.
-- (The team modes are four-seat modes: their colour lists below stay White, Red, Yellow, Blue, not TABLE_PROFILE.seats.)
ENGINE_TEAMS = nil
ENGINE_TEAM_MODE = nil -- "2hg" | "2v2" | "juggernaut" while ENGINE_TEAMS is set
-- Two-Headed Giant's level: "shared" Level 2 (one turn for the team, attacks and blocks together: CR 805, 810.2), nil
-- Level 1, the default until Level 2 is checked live (each player's own turn, the team's back to back). "mtg 2hg turns shared|own" (host; "mtg 3hg
-- turns ..." the same setting, and the Team turns button); sent with Start as teamTurns, only in a Two-Headed or
-- Three-Headed Giant game (engineTeamTurnsSent; the bridge's gameConfig says "sharedTurns": CR 810.11, 2HG's rules for
-- a team of three, which the engine plays for any equal team size).
ENGINE_TEAM_TURNS = nil
-- the Juggernaut's settings (bridge/teams.js JUGG_DEFAULTS; life nil: twice the format's, 80 or 40)
ENGINE_JUGG = { color = "White", hand = 10, draw = 1, land = 0, cmd = 21, order = "first" }
ENGINE_TEAM_NAMES = { ["2hg"] = "Two-Headed Giant", ["2v2"] = "2v2", juggernaut = "Juggernaut", ["3hg"] = "Three-Headed Giant" }
-- Three-Headed Giant (3v3, rule 810.11; bridge/teams.js THREE_TEAMS): the six-seat table only, either game mode (not in
-- ENGINE_TEAM_GAME_MODE), the teams its sides in turn order; the bridge sends no life (the engine's 45, 120 in Commander)
ENGINE_3HG_TEAMS = { White = 1, Red = 1, Yellow = 1, Green = 2, Blue = 2, Purple = 2 }
function engineSixSeats() return ENGINE_TABLE_SEATS ~= nil and #ENGINE_TABLE_SEATS == 6 end
-- the one game mode (ENGINE_GAME_MODE) each team mode is played in: 2v2 Standard, the other two Commander (the owner's
-- call; bridge/teams.js TEAM_MODES checks it again at start)
ENGINE_TEAM_GAME_MODE = { ["2hg"] = "commander", ["2v2"] = "standard", juggernaut = "commander" }
-- why team mode m can't be picked in the current game mode, in words for chat; nil when it can
function engineTeamModeRefusal(m)
  local want = ENGINE_TEAM_GAME_MODE[m]
  if want == nil or want == ENGINE_GAME_MODE then return nil end
  local function words(k) return k == "standard" and "Standard" or "Commander" end
  return ENGINE_TEAM_NAMES[m] .. " is played in " .. words(want) .. " only, and the game mode is " .. words(ENGINE_GAME_MODE)
    .. ". Switch with  mtg mode " .. want .. "  first (or the Format button)."
end
function engineTeamsSent() return ENGINE_TEAMS end
function engineTeamModeSent() return ENGINE_TEAMS ~= nil and ENGINE_TEAM_MODE or nil end
function engineJuggSent() return (ENGINE_TEAMS ~= nil and ENGINE_TEAM_MODE == "juggernaut") and ENGINE_JUGG or nil end
function engineTeamTurnsSent() return engineTeamTurnsMode() and ENGINE_TEAM_TURNS or nil end
-- whether the next games are Two-Headed or Three-Headed Giant (the modes with the shared-turns option)
function engineTeamTurnsMode() return ENGINE_TEAMS ~= nil and (ENGINE_TEAM_MODE == "2hg" or ENGINE_TEAM_MODE == "3hg") end
-- "White + Red" from a list of colours, by what the screen calls each player
function engineTeamWords(colors)
  local names = {}
  for _, c in ipairs(colors or {}) do names[#names + 1] = engineNameOf(c) end
  return table.concat(names, " + ")
end
-- the teams as said in chat: "White + Red vs Yellow + Blue" (Juggernaut: "White (Juggernaut) vs Red + Yellow + Blue")
function engineTeamsText()
  local s = { {}, {} }
  for _, c in ipairs(ENGINE_TEAM_MODE == "3hg" and { "White", "Red", "Yellow", "Green", "Blue", "Purple" } or { "White", "Red", "Yellow", "Blue" }) do
    local n = ENGINE_TEAMS[c] or 1
    s[n][#s[n] + 1] = c
  end
  if ENGINE_TEAM_MODE == "juggernaut" then return table.concat(s[1], " + ") .. " (Juggernaut) vs " .. table.concat(s[2], " + ") end
  return table.concat(s[1], " + ") .. " vs " .. table.concat(s[2], " + ")
end
-- the Juggernaut's settings in words (bridge/teams.js juggWords; Juggernaut is Commander only, so life "80")
function engineJuggText()
  local j = ENGINE_JUGG
  local function n(k, one) return tostring(j[k]) .. " " .. one .. (j[k] == 1 and "" or "s") end
  return j.color .. ": " .. (j.life ~= nil and tostring(j.life) or "80") .. " life, " .. tostring(j.hand) .. " cards, "
    .. n("draw", "extra card") .. " each draw step, " .. n("land", "extra land play") .. ", out at " .. tostring(j.cmd)
    .. " commander damage, " .. (j.order == "after" and "a turn after every challenger's" or "goes first")
end
-- the Juggernaut's teams: the Juggernaut on 1, the three on 2
function engineJuggTeams()
  local t = {}
  for _, c in ipairs({ "White", "Red", "Yellow", "Blue" }) do t[c] = c == ENGINE_JUGG.color and 1 or 2 end
  return t
end
ENGINE_JUGG_LIMITS = { life = { 1, 999 }, hand = { 0, 30 }, draw = { 0, 5 }, land = { 0, 5 }, cmd = { 1, 99 } }
-- what each mode means, said when the host picks it
ENGINE_TEAM_HELP = {
  ["2hg"] = ". Partners share life (80 a team), poison (15) and a commander's damage (42), block for each other and see each other's hands; each player takes their own turn. All four seats play (AI players fill the empty ones). Move a seat with  mtg team <colour> 1|2  (host). One turn for each team, attacking and blocking together:  mtg 2hg turns shared  (back:  mtg 2hg turns own).",
  ["2v2"] = ". Standard decks; each player has their own life (20) and turn, no commander; teammates can't attack each other; a team wins when both its opponents have lost. All four seats play (AI players fill the empty ones). Move a seat with  mtg team <colour> 1|2  (host).",
  ["3hg"] = ". Each side of the table is a team of three: they share life (120 a team in Commander, 45 in Standard), poison (20) and losing, block together and see each other's hands; each player takes their own turn, the team's back to back. All six seats play (AI players fill the empty ones). One turn for each team, attacking and blocking together:  mtg 3hg turns shared  (back:  mtg 3hg turns own).",
}
-- "mtg mode 2hg|2v2|juggernaut|ffa", "mtg team <colour> <1|2>" and "mtg juggernaut ..." (host): true when handled
-- (engineChat, make-engine-copy.js); any other "mtg mode" word is left to the other game modes
-- ("mtg 2hg turns shared|own" too: the chat's command word is letters only, so "2hg" comes in rest with cmd "")
function engineTeamChat(cmd, rest, pl, isHost)
  local isMode = cmd == "mode" and (rest == "2hg" or rest == "2v2" or rest == "juggernaut" or rest == "ffa") or cmd == "mode" and rest == "3hg"
  local isLevel = cmd == "" and (rest:sub(1, 3) == "2hg" or rest:sub(1, 3) == "3hg")
  if not isMode and not isLevel and cmd ~= "team" and cmd ~= "juggernaut" then return false end
  if not isHost then pl.broadcast("[MTG] Only the host can set up team games.") return true end
  local who = tostring(pl.steam_name or pl.color)
  local function redraw() if engineSetupButtons ~= nil then pcall(engineSetupButtons) end end
  if isLevel then
    -- (one setting for Two-Headed and Three-Headed Giant: said with the name of the team mode set, else the one typed)
    local word = rest:sub(1, 3)
    local three = (engineTeamTurnsMode() and ENGINE_TEAM_MODE or word) == "3hg"
    local level = rest:sub(4):match("^%s+turns%s+(%a+)$")
    if level ~= "shared" and level ~= "own" then
      pl.broadcast("[MTG] " .. (three and "Three" or "Two") .. "-Headed Giant turns: " .. (ENGINE_TEAM_TURNS == "shared" and "one turn for each team" or "each player's own turn")
        .. ". Use:  mtg " .. word .. " turns shared  (one turn for each team, attacking and blocking together) or  mtg " .. word .. " turns own  (each player's own turn, the team's back to back).")
      return true
    end
    ENGINE_TEAM_TURNS = level == "shared" and "shared" or nil
    local note = engineTeamTurnsMode() and "" or three and " (for Three-Headed Giant games:  mtg mode 3hg, on the six-seat table)"
      or (" (for Two-Headed Giant games:  mtg mode 2hg" .. (ENGINE_GAME_MODE == "standard" and ", in Commander)" or ")"))
    broadcastToAll("[MTG] " .. who .. " set " .. (three and "Three" or "Two") .. "-Headed Giant to " .. (level == "shared"
      and "one turn for each team: partners take their turn together, attack together and block together." or "each player's own turn, the team's back to back.") .. note, { 1, 0.85, 0.4 })
    redraw()
    return true
  end
  if isMode and rest == "ffa" then
    if ENGINE_TEAMS == nil then pl.broadcast("[MTG] The games are already free-for-all.") return true end
    ENGINE_TEAMS = nil
    ENGINE_TEAM_MODE = nil
    broadcastToAll("[MTG] " .. who .. " set the next games to free-for-all (no teams).", { 1, 0.85, 0.4 })
    redraw()
    return true
  end
  local refusal = isMode and engineTeamModeRefusal(rest) or nil
  if refusal ~= nil then pl.broadcast("[MTG] " .. refusal, { 1, 0.85, 0.4 }) return true end
  if isMode and rest == "3hg" then
    if not engineSixSeats() then pl.broadcast("[MTG] Three-Headed Giant is played on the six-seat table (three a side); this table has " .. tostring(ENGINE_TABLE_SEATS ~= nil and #ENGINE_TABLE_SEATS or 4) .. " seats.", { 1, 0.85, 0.4 }) return true end
    ENGINE_TEAM_MODE = "3hg"
    ENGINE_TEAMS = {}
    for c, n in pairs(ENGINE_3HG_TEAMS) do ENGINE_TEAMS[c] = n end
    broadcastToAll("[MTG] " .. who .. " set the next games to Three-Headed Giant: " .. engineTeamsText() .. ENGINE_TEAM_HELP["3hg"], { 1, 0.85, 0.4 })
    redraw()
    return true
  end
  if isMode and rest == "juggernaut" then
    ENGINE_TEAM_MODE = "juggernaut"
    ENGINE_TEAMS = engineJuggTeams()
    broadcastToAll("[MTG] " .. who .. " set the next games to Juggernaut: " .. engineTeamsText() .. " (" .. engineJuggText()
      .. "). The Juggernaut wins when all three have lost; the three win together when the Juggernaut loses. All four seats play (AI players fill the empty ones). The host changes it:  mtg juggernaut <colour>,  mtg juggernaut life|hand|draw|land <n>,  mtg juggernaut cmd 21|42,  mtg juggernaut order first|after.", { 1, 0.85, 0.4 })
    redraw()
    return true
  end
  if isMode then
    if ENGINE_TEAMS == nil or ENGINE_TEAM_MODE == "juggernaut" or ENGINE_TEAM_MODE == "3hg" then ENGINE_TEAMS = { White = 1, Red = 1, Yellow = 2, Blue = 2 } end
    ENGINE_TEAM_MODE = rest
    broadcastToAll("[MTG] " .. who .. " set the next games to " .. ENGINE_TEAM_NAMES[rest] .. ": " .. engineTeamsText() .. ENGINE_TEAM_HELP[rest], { 1, 0.85, 0.4 })
    redraw()
    return true
  end
  if cmd == "juggernaut" then
    local key, value = rest:match("^(%a+)%s*(%w*)$")
    local seat = nil
    for _, c in ipairs({ "White", "Red", "Yellow", "Blue" }) do if key ~= nil and value == "" and c:lower() == key then seat = c end end
    local playing = ENGINE_TEAM_MODE == "juggernaut" and ENGINE_TEAMS ~= nil
    local note = playing and "" or " (for Juggernaut games:  mtg mode juggernaut)"
    if rest == "" then pl.broadcast("[MTG] Juggernaut " .. engineJuggText() .. "." .. note) return true end
    if seat ~= nil then
      ENGINE_JUGG.color = seat
    elseif key == "order" and (value == "first" or value == "after") then
      ENGINE_JUGG.order = value
    elseif key == "life" and value == "auto" then
      ENGINE_JUGG.life = nil
    elseif key == "cmd" and (value == "21" or value == "42") then
      ENGINE_JUGG.cmd = tonumber(value)
    elseif key ~= nil and key ~= "cmd" and ENGINE_JUGG_LIMITS[key] ~= nil and tonumber(value) ~= nil
      and math.floor(tonumber(value)) == tonumber(value) and tonumber(value) >= ENGINE_JUGG_LIMITS[key][1] and tonumber(value) <= ENGINE_JUGG_LIMITS[key][2] then
      ENGINE_JUGG[key] = tonumber(value)
    else
      pl.broadcast("[MTG] Use:  mtg juggernaut <white|red|yellow|blue>,  mtg juggernaut life <1-999|auto>,  mtg juggernaut hand <0-30>,  mtg juggernaut draw <0-5>,  mtg juggernaut land <0-5>,  mtg juggernaut cmd 21|42,  mtg juggernaut order first|after.")
      return true
    end
    if playing then ENGINE_TEAMS = engineJuggTeams() end
    broadcastToAll("[MTG] " .. who .. " set the Juggernaut: " .. engineJuggText() .. "." .. note, { 1, 0.85, 0.4 })
    redraw()
    return true
  end
  if ENGINE_TEAM_MODE == "3hg" then pl.broadcast("[MTG] In Three-Headed Giant the teams are the table's sides: White + Red + Yellow vs Green + Blue + Purple.") return true end
  local col, n = rest:match("^(%a+)%s+([12])$")
  local seat = nil
  for _, c in ipairs({ "White", "Red", "Yellow", "Blue" }) do if col ~= nil and c:lower() == col then seat = c end end
  if seat == nil then pl.broadcast("[MTG] Use:  mtg team <white|red|yellow|blue> <1|2>  (after  mtg mode 2hg  in Commander or  mtg mode 2v2  in Standard)") return true end
  if ENGINE_TEAMS == nil then pl.broadcast("[MTG] Teams are for Two-Headed Giant and 2v2: type  mtg mode 2hg  (Commander) or  mtg mode 2v2  (Standard) first.") return true end
  if ENGINE_TEAM_MODE == "juggernaut" then pl.broadcast("[MTG] In Juggernaut the teams follow the Juggernaut: type  mtg juggernaut <colour>.") return true end
  ENGINE_TEAMS[seat] = tonumber(n)
  broadcastToAll("[MTG] " .. who .. " put " .. seat .. " on team " .. n .. ": " .. engineTeamsText() .. ".", { 1, 0.85, 0.4 })
  return true
end
-- The Teams button on the setup tile (host only, as typed), the game mode's team modes only (ENGINE_TEAM_GAME_MODE):
-- Commander none -> Two-Headed Giant -> Juggernaut -> none; Standard none <-> 2v2; on the six-seat table Three-Headed
-- Giant before none in both
TEAMS_SPOT = Vector(TABLE_PROFILE.spots.teams[1], TABLE_PROFILE.spots.teams[2], TABLE_PROFILE.spots.teams[3]) -- (the table's profile: on the 4-player table -47, 1.1, 17.5, right of Free mulligans on the same strip, 10 apart as the other two: not yet seen on the real table)
function engineTeamsLabel()
  local m = ENGINE_TEAMS ~= nil and ENGINE_TEAM_MODE or nil
  if m == "juggernaut" then return "Juggernaut\n" .. ENGINE_JUGG.color end
  return "Teams\n" .. (m == "2hg" and (ENGINE_TEAM_TURNS == "shared" and "2HG team turns" or "2HG") or m == "2v2" and "2v2" or m == "3hg" and (ENGINE_TEAM_TURNS == "shared" and "3HG team turns" or "3HG") or "None")
end
function onMtgSetupTeams(obj, playerColor)
  local pl = Player[playerColor]
  if pl == nil then return end
  local m = ENGINE_TEAMS ~= nil and ENGINE_TEAM_MODE or nil
  local nextOf = ENGINE_GAME_MODE == "standard" and { ["2v2"] = "ffa" } or { ["2hg"] = "juggernaut", juggernaut = "ffa" }
  -- (the six-seat table: Three-Headed Giant after the game mode's last team mode, then none)
  if engineSixSeats() then
    nextOf[ENGINE_GAME_MODE == "standard" and "2v2" or "juggernaut"] = "3hg"
    nextOf["3hg"] = "ffa"
  end
  engineChat("mtg mode " .. (m == nil and (ENGINE_GAME_MODE == "standard" and "2v2" or "2hg") or nextOf[m] or "ffa"), pl)
end
-- The Team turns button beside it (host only, as typed; docs/game-modes-spec.md §5.12, §8.4): shown while the next
-- games are Two-Headed or Three-Headed Giant (engineTeamTurnsMode), hidden during a game as the other mode buttons;
-- a click is exactly  mtg 2hg turns shared / own  (mtg 3hg ... in 3HG), toggling ENGINE_TEAM_TURNS. Its spot: the
-- profile's spots.teamTurns, else 4 further out than Teams on the same strip (x -51 on the 4-player table, -53 on
-- the six-seat one: inside both cleared west strips, x -56 to -44/-45; not yet seen on the real tables).
function engineTeamTurnsSpot()
  local p = TABLE_PROFILE.spots.teamTurns
  if p ~= nil then return Vector(p[1], p[2], p[3]) end
  return Vector(TEAMS_SPOT.x - 4, TEAMS_SPOT.y, TEAMS_SPOT.z)
end
function engineTeamTurnsLabel() return "Team turns\n" .. (ENGINE_TEAM_TURNS == "shared" and "Shared" or "Own") end
function onMtgSetupTeamTurns(obj, playerColor)
  local pl = Player[playerColor]
  if pl == nil then return end
  engineChat("mtg " .. (ENGINE_TEAM_MODE == "3hg" and "3hg" or "2hg") .. " turns " .. (ENGINE_TEAM_TURNS == "shared" and "own" or "shared"), pl)
end
-- The Archenemy button beside it (docs/team-turns-archenemy-plan.md step 9, host only): off, then each seat in turn as
-- the archenemy, then off, the same as  mtg archenemy <colour> / off  (the bridge keeps the setting and says it in
-- chat). ENGINE_ARCH_SETUP: the colour the table last asked for, nil for off. On either table: the 4-player table's
-- seats, or the six-seat table's six in turn order (engineArchSeats; the bridge takes the table's own colours). Its
-- spot: the profile's spots.archenemy, else 10 past the Teams button on the same strip (on the six-seat table x -49,
-- z 27.5: inside its cleared west strip, z -8.5 to 33).
ENGINE_ARCH_SETUP = nil
ENGINE_ARCH_SEATS = { "White", "Red", "Yellow", "Blue" }
ENGINE_ARCH_SPOT = TABLE_PROFILE.spots.archenemy and Vector(TABLE_PROFILE.spots.archenemy[1], TABLE_PROFILE.spots.archenemy[2], TABLE_PROFILE.spots.archenemy[3])
  or Vector(TEAMS_SPOT.x, TEAMS_SPOT.y, TEAMS_SPOT.z + 10)
function engineArchLabel() return "Archenemy\n" .. (ENGINE_ARCH_SETUP or "Off") end
function engineArchSeats() return engineSixSeats() and ENGINE_TABLE_SEATS or ENGINE_ARCH_SEATS end
function engineArchNext(cur)
  local seats = engineArchSeats()
  if cur == nil then return seats[1] end
  for i, c in ipairs(seats) do if c == cur then return seats[i + 1] end end
  return nil
end
function onMtgSetupArch(obj, playerColor)
  local pl = Player[playerColor]
  if pl == nil then return end
  engineChat("mtg archenemy " .. (engineArchNext(ENGINE_ARCH_SETUP) or "off"), pl)
end
-- what  mtg archenemy <text>  asked for, as the button shows it (a colour, "off", or nothing: unchanged)
function engineArchNoted(text)
  local t = string.lower(tostring(text or ""))
  if t == "off" then ENGINE_ARCH_SETUP = nil return end
  for _, c in ipairs(engineArchSeats()) do if string.lower(c) == t then ENGINE_ARCH_SETUP = c end end
end
-- Treachery (PLAN.md M4.6): the Leader goes first. The identity cards' TTS names carry their role ("Identity — Leader",
-- table-review/notes-variants.md), so the start message says who holds the Leader's card: in a seat's hand, else the
-- one lying nearest that seat's playmat (its command zone). nil when the table holds no identity card (no Treachery
-- game); { leader = nil } when none is the Leader's. Names only, plain finds; the cards themselves are never touched.
function engineTreacheryLeader()
  local found = { any = false, leader = nil }
  for _, o in ipairs(getObjects()) do engineIdentityNote(o, found) end
  if not found.any then return nil end
  return { leader = found.leader }
end
function engineIdentityNote(o, found)
  if o.type ~= "Card" then return end
  local name = tostring(o.getName())
  if name:find("Identity —", 1, true) == nil then return end -- ("Identity ", an em dash: not Identity Crisis; a literal, as real TTS reads "\226\128\148" as three letters)
  found.any = true
  if name:find("Leader", 1, true) == nil then return end
  local seat = engineIdentitySeat(o)
  -- (two Leader cards at different seats: nobody is the Leader; the host names one)
  if found.leader == nil and not found.twice then found.leader = seat
  elseif found.leader ~= seat then found.leader, found.twice = nil, true end
end
function engineIdentitySeat(o)
  for _, c in ipairs(TABLE_PROFILE.seats or {}) do
    if Player[c] ~= nil and engineHoldsCard(Player[c], o) then return c end
  end
  local best, bestD = nil, nil
  local p = o.getPosition()
  for _, c in ipairs(TABLE_PROFILE.seats or {}) do best, bestD = engineNearerMat(c, p, best, bestD) end
  return best
end
function engineHoldsCard(pl, o)
  local ok, held = pcall(function() return pl.getHandObjects() end)
  for _, h in ipairs((ok and held) or {}) do if h == o then return true end end
  return false
end
function engineNearerMat(c, p, best, bestD)
  local mat = data[c] and data[c].playmat
  if mat == nil then return best, bestD end
  local m = mat.getPosition()
  local d = (m.x - p.x) ^ 2 + (m.z - p.z) ^ 2
  if bestD == nil or d < bestD then return c, d end
  return best, bestD
end
-- Two-Headed Giant partners on one TTS team (docs/2hg-shared-hand-spec.md, the user 2026-11-24: "don't duplicate my
-- teammates deck on my side ... I can see their live hand"; Teams chosen, and partners may see face-down cards too):
-- teammates in TTS see each other's hand and hidden zones, so the partner sees the real cards, live. The table lays
-- no copy of a partner's hand anywhere (the look-only stand-ins in the partner's second hand zone were removed,
-- 2026-11-25, the user's request). A shared-life game's sides only (2HG, 3HG: the board's teams without
-- rule "teams"; 2v2 and the other own-life modes keep hands private). Each side gets its own TTS team, in the board's
-- order; a seated player not on theirs is put on it, and a seated player on no side is taken off a team a side uses.
-- engineTtsTeamsSet: colour -> the team the table put them on (kept in the save, onSave), so the end of the game
-- (engineTtsTeamsClear) takes off only what the table set, after a reload too.
ENGINE_TTS_TEAMS = { "Hearts", "Clubs", "Spades", "Diamonds" }
engineTtsTeamsSet = {}
-- true when every seated partner is on their TTS team for this board (false: a team didn't take; the partner then
-- doesn't see that hand, and nothing is laid in its place)
function engineTtsTeams(m)
  local t = m and m.teams
  if t == nil or t.rule == "teams" or type(t.sides) ~= "table" or #t.sides < 2 or m.gameOver then
    engineTtsTeamsClear()
    return false
  end
  local all = true
  local used, onSide = {}, {}
  for i, side in ipairs(t.sides) do
    local want = ENGINE_TTS_TEAMS[i]
    if want ~= nil then used[want] = true end
    for _, c in ipairs(side) do
      onSide[c] = true
      local p = Player[c]
      if p ~= nil and p.seated then
        if want ~= nil and p.team ~= want then pcall(function() p.team = want end) end
        if want ~= nil and p.team == want then engineTtsTeamsSet[c] = want else all = false end
      end
    end
  end
  -- (a seated player on no side, but on a team a side uses, would see that side's hands: taken off it)
  for _, c in ipairs(getSeatedPlayers()) do
    local p = Player[c]
    if not onSide[c] and p ~= nil and used[p.team] then pcall(function() p.team = "None" end) end
  end
  return all
end
-- the save's text of engineTtsTeamsSet ("White=Hearts,Red=Hearts", onSave) read back after a reload
function engineTtsTeamsLoad(text)
  if type(text) ~= "string" then return end
  for pair in text:gmatch("[^,]+") do
    local eq = pair:find("=", 1, true)
    if eq ~= nil then engineTtsTeamsSet[pair:sub(1, eq - 1)] = pair:sub(eq + 1) end
  end
end
function engineTtsTeamsClear()
  for c, team in pairs(engineTtsTeamsSet) do
    local p = Player[c]
    if p ~= nil and p.team == team then pcall(function() p.team = "None" end) end
  end
  engineTtsTeamsSet = {}
end
-- the team of the colour, from the board's teams (bridge/teams.js teamsField), or nil
function engineTeamOf(t, color)
  for _, side in ipairs((t and t.teams and t.teams.sides) or {}) do
    for _, c in ipairs(side) do if c == color then return side end end
  end
  return nil
end
-- after the phase bar's turn: whose team's turn it is ("(YOUR TEAM)", "(TEAM WHITE + RED)", the Juggernaut's
-- "(JUGGERNAUT)", the archenemy's "(ARCHENEMY)"); "" outside a team game
function engineTeamTurnTag(t, viewer)
  local side = t and t.active and engineTeamOf(t, t.active)
  if side == nil then return "" end
  if t.teams.juggernaut ~= nil and t.active == t.teams.juggernaut then
    return "  <color=#FFD27A>" .. (viewer == t.active and "(YOU, THE JUGGERNAUT)" or "(JUGGERNAUT)") .. "</color>"
  end
  if t.teams.archenemy ~= nil and t.active == t.teams.archenemy then
    return "  <color=#FFD27A>" .. (viewer == t.active and "(YOU, THE ARCHENEMY)" or "(ARCHENEMY)") .. "</color>"
  end
  local mine = false
  for _, c in ipairs(side) do if c == viewer then mine = true end end
  return "  <color=#B8D8FF>" .. (mine and "(YOUR TEAM)" or ("(TEAM " .. string.upper(engineTeamWords(side)) .. ")")) .. "</color>"
end
-- ── Two-Headed Giant Level 2: the team's shared turn (CR 805.4-805.5, 805.10) ──
-- The board's activeTeam (bridge.js, a "sharedTurns" game only) lists both partners, the active player first: each of
-- them is on their turn (the phase bar's YOUR TEAM'S TURN, attacking, sorcery timing, untapping). Outside such a game
-- it is the one active player, as before.
function engineMyTurn(t, color)
  if t == nil or color == nil then return false end
  if t.active == color then return true end
  for _, c in ipairs(t.activeTeam or {}) do if c == color then return true end end
  return false
end
-- the colour TTS's turn shows: the active player's when they are seated; in a shared team turn (the board's
-- activeTeam) the first seated player of the team, so the team's turn lights a human partner of an AI; nil when nobody
-- of the turn is seated
function engineTurnColor(m)
  if m == nil or m.active == nil then return nil end
  if Player[m.active] ~= nil and Player[m.active].seated then return m.active end
  for _, c in ipairs(m.activeTeam or {}) do
    if Player[c] ~= nil and Player[c].seated then return c end
  end
  return nil
end
-- the turn, as the turn colour follows it: the active player and their team ("White" or "White+Yellow")
function engineTurnKey(m)
  return tostring(m.active) .. (m.activeTeam ~= nil and ("+" .. table.concat(m.activeTeam, "+")) or "")
end
-- whose turn in a shared-turn game: "YOUR TEAM'S TURN" or "TEAM WHITE + RED'S TURN"
function engineTeamTurnWords(t, color)
  if engineMyTurn(t, color) then return "YOUR TEAM'S TURN" end
  return "TEAM " .. string.upper(engineTeamWords(t.activeTeam)) .. "'S TURN"
end
-- whether colours a and b are partners in a shared-turn game (the board's teams sides; never outside one)
function engineTurnPartners(t, a, b)
  if t == nil or t.activeTeam == nil or a == nil or b == nil then return false end
  local side = engineTeamOf(t, a)
  for _, c in ipairs(side or {}) do if c == b then return true end end
  return false
end
-- the line while another player holds priority in a shared-turn game (805.5: the team has priority, one player at a
-- time decides): to the partner "Team White + Red has priority: White is deciding", to the other team "Waiting for Team
-- White + Red (White is deciding)..."; nil outside such a game
function engineTeamPriorityHint(t, color)
  if t == nil or t.activeTeam == nil or t.priority == nil then return nil end
  local side = engineTeamOf(t, t.priority)
  if side == nil then return nil end
  local who = engineNameOf(t.priority)
  if engineTurnPartners(t, t.priority, color) then return "Team " .. engineTeamWords(side) .. " has priority: " .. who .. " is deciding" end
  return "Waiting for Team " .. engineTeamWords(side) .. " (" .. who .. " is deciding)..."
end
-- ── The team pieces (spec §5.6; looks only), drawn from each board's `teams` while a Two-Headed Giant game runs ──
-- 1. Team tint: a line round each partner's mat, in the team's colour (green for the team with White, violet for the
--    other), lying on the mat's border. Global vector lines, told apart from the target / attack / block lines and a
--    player's own drawing by their exact thickness (`thick`); set only when the teams change, as they go into the save.
-- 2. Team life: in the gap between the partners' mats (1.8 wide; the marks boxes keep 1.04 out from the middle line),
--    centred on the point between the two mats' centres, readable from the team's side: "TEAM", then the team's one
--    life total (810.4) on a box in the team's colour.
-- 3. Commander damage, Commander games only: under it, "CMDR", then one box per opposing commander in its owner's
--    seat colour, "n/42": the team's damage from that commander (the bridge's cmdDamage, the team's total,
--    teams.withTeamDamage; with partners one box per commander, from its cmdTip lines).
-- Buttons on the team's first seat's playmat (a scripting zone, as the READY buttons: positionToLocal, the scale undone
-- so 480 button units are one world unit), click function engineTeamNoop, edited in place when only their words change.
-- Nothing at all in a free-for-all game (no board `teams`); everything goes with the game (engineResetUi) or engine mode,
-- and after a reload (engineTeamLooksLoad: the lines are in the save, the buttons are not). The engineSetupButtons
-- redraw clears the mats' buttons: it calls this again, which sees its buttons gone and puts them back.
do -- (its own scope: the main chunk is at Lua's 200-locals limit; one local here)
local TL = {
  thick = 0.3501, y = 0.98, inset = 0.15, -- (the border lines: thickness, height, how far inside the mat zone's edge)
  tint = { { 0.25, 0.85, 0.55 }, { 0.8, 0.45, 1 }, { 1, 0.72, 0.18 } }, -- (the team with White, the other, the Juggernaut)
  box = { { 0.07, 0.34, 0.2, 0.95 }, { 0.32, 0.14, 0.42, 0.95 } },
  w = 1.75, perWorld = 480, lift = 1.05, -- (the panel's width and height, world units; buttons at the READY buttons' height)
  -- each element's depth along the gap and the gap after it (world units)
  head = 0.7, life = 1.6, cmd = 1.0, gap = 0.08, gapGroup = 0.3, gapCmd = 0.12,
  seat = { White = { { 0.95, 0.95, 0.95, 0.95 }, { 0.1, 0.1, 0.1 } }, Red = { { 0.86, 0.1, 0.09, 0.95 }, { 1, 1, 1 } },
    Yellow = { { 0.9, 0.9, 0.17, 0.95 }, { 0.1, 0.1, 0.1 } }, Blue = { { 0.12, 0.53, 1, 0.95 }, { 1, 1, 1 } } },
  seats = { "White", "Red", "Yellow", "Blue" },
}
engineTeamShown = nil -- { lines = signature of the lines drawn, panels = { [host colour] = the buttons' looks } }, nil: none
engineTeamTL = TL -- (for the tests: its sizes)
function engineTeamNoop() end
function TL.isLine(l) return math.abs((tonumber(l.thickness) or 0) - TL.thick) < 0.00005 end
-- the vector lines: the others kept, ours (a list, or none) after them; only when there are ours to take or add
function TL.setLines(ours)
  local keep, had = {}, false
  for _, l in ipairs(Global.getVectorLines() or {}) do
    if TL.isLine(l) then had = true else keep[#keep + 1] = l end
  end
  if not had and #ours == 0 then return end
  for _, l in ipairs(ours) do keep[#keep + 1] = l end
  Global.setVectorLines(keep)
end
-- our buttons on a mat, their indices (0-based) in order
function TL.mine(mat)
  local at = {}
  for i, b in ipairs((mat and mat.getButtons()) or {}) do if b.click_function == "engineTeamNoop" then at[#at + 1] = i - 1 end end
  return at
end
function TL.clearMat(mat)
  local at = TL.mine(mat)
  for i = #at, 1, -1 do mat.removeButton(at[i]) end
end
-- the largest font (at most `cap`) a label fits in a w x h box, world units (a letter about 0.58 of the font wide)
function TL.font(label, w, h, cap)
  local u = TL.perWorld
  return math.max(60, math.floor(math.min(cap, (w * u - 60) / (0.58 * math.max(1, #label)), h * u * 0.78)))
end
-- "Name: 15" lines (the bridge's cmdTip) -> { { name, n } ... }, by plain finds
function TL.tipLines(tip)
  local out = {}
  local rest = tostring(tip or "") .. "\n"
  while #rest > 0 do
    local nl = rest:find("\n", 1, true)
    local line = rest:sub(1, nl - 1)
    rest = rest:sub(nl + 1)
    local cut, from = nil, 1
    while true do
      local at = line:find(": ", from, true)
      if at == nil then break end
      cut, from = at, at + 1
    end
    local n = cut and tonumber(line:sub(cut + 2)) or nil
    if n ~= nil then out[#out + 1] = { name = line:sub(1, cut - 1), n = n } end
  end
  return out
end
-- one team's panel: { host = colour, rotY = world turn, list = { { label, tip, h, color, font, fcolor, at } ... } }
function TL.panel(m, side, k, byColor, cmdLimit)
  local ga, gb = seatGeometry(side[1]), seatGeometry(side[2])
  if ga == nil or gb == nil then return nil end
  local mid = (ga.mat + gb.mat) * 0.5
  local d = gb.mat - ga.mat
  local u = Vector(-d.z, 0, d.x)
  local len = math.sqrt(u.x * u.x + u.z * u.z)
  if len < 0.001 then return nil end
  u = u * (1 / len)
  if u.x * -mid.x + u.z * -mid.z < 0 then u = u * -1 end -- (the top of the words towards the table's middle)
  local words = engineTeamWords(side)
  local pl = byColor[side[1]] or byColor[side[2]] or {}
  local life = tostring(pl.life == nil and "?" or pl.life)
  local list = {}
  local function add(label, tip, h, color, fcolor, cap, gapAfter)
    list[#list + 1] = { label = label, tip = tip, h = h, color = color, fcolor = fcolor, font = TL.font(label, TL.w, h, cap), gap = gapAfter }
  end
  local tint = TL.tint[k]
  add("TEAM", "Team " .. words, TL.head, { 0, 0, 0, 0.7 }, tint, 340, TL.gap)
  add(life, "Team life: " .. words .. ". One total for both (810.4); either partner's counter shows it too. The team loses at 0.",
    TL.life, TL.box[k], { 1, 1, 1 }, 660, TL.gapGroup)
  if cmdLimit ~= nil then
    add("CMDR", "Commander damage to team " .. words .. ": the team loses at " .. cmdLimit .. " from one commander.", TL.head, { 0, 0, 0, 0.7 }, tint, 340, TL.gap)
    for _, other in ipairs(m.teams.sides) do
      if other ~= side then
        for _, from in ipairs(other) do
          local look = TL.seat[from] or TL.seat.White
          local lines = TL.tipLines((pl.cmdTip or {})[from])
          local owner = engineNameOf(from) .. "'s commander"
          if #lines == 0 then lines = { { n = tonumber((pl.cmdDamage or {})[from]) or 0 } } end
          for _, x in ipairs(lines) do
            add(tostring(x.n) .. "/" .. cmdLimit, (x.name and (x.name .. " (" .. owner .. ")") or owner) .. ": " .. x.n .. " of " .. cmdLimit .. " commander damage to team " .. words .. ".",
              TL.cmd, look[1], look[2], 420, TL.gapCmd)
          end
        end
      end
    end
  end
  local total = 0
  for i, e in ipairs(list) do total = total + e.h + (i < #list and e.gap or 0) end
  local top = mid + u * (total / 2)
  local down = 0
  for _, e in ipairs(list) do
    local c = top - u * (down + e.h / 2)
    e.at = Vector(c.x, TL.lift, c.z)
    down = down + e.h + e.gap
  end
  -- (turned as a seat's g.rotY, which is 180 for White and Red, whose words read up towards +z; MoonSharp has
  -- math.atan2, Lua 5.3 in the fake TTS a two-argument math.atan)
  return { host = side[1], rotY = (180 + math.deg((math.atan2 or math.atan)(u.x, u.z))) % 360, list = list }
end
-- the line round colour c's mat, inset from the zone's edge
function TL.matLine(c, k)
  local g = seatGeometry(c)
  local mat = data[c] and data[c].playmat
  if g == nil or mat == nil then return nil end
  local s = mat.getScale()
  local hx, hz = s.x / 2 - TL.inset, s.z / 2 - TL.inset
  local pts = {}
  for _, f in ipairs({ { 1, 1 }, { -1, 1 }, { -1, -1 }, { 1, -1 }, { 1, 1 } }) do
    local p = g.mat + g.right * (f[1] * hx) + g.fwd * (f[2] * hz)
    pts[#pts + 1] = { p.x, TL.y, p.z }
  end
  return { points = pts, color = TL.tint[k], thickness = TL.thick }
end
-- put a panel's buttons on its host mat: edited in place when the same buttons are there, else drawn again
function TL.put(p, was)
  local mat = data[p.host] and data[p.host].playmat
  if mat == nil then return end
  local at = TL.mine(mat)
  local same = was ~= nil and #was.list == #p.list and #at == #p.list
  if same then
    for i, e in ipairs(p.list) do
      local o = was.list[i]
      if o.at.x ~= e.at.x or o.at.z ~= e.at.z or o.h ~= e.h then same = false end
    end
  end
  if same then
    for i, e in ipairs(p.list) do
      local o = was.list[i]
      if o.label ~= e.label or o.tip ~= e.tip or o.font ~= e.font or tostring(o.color[1]) ~= tostring(e.color[1]) then
        mat.editButton({ index = at[i], label = e.label, tooltip = e.tip, font_size = e.font, color = e.color, font_color = e.fcolor })
      end
    end
    return
  end
  TL.clearMat(mat)
  local s = mat.getScale()
  local rot = (p.rotY - mat.getRotation().y) % 360
  local sx, sz = s.x, s.z
  if math.floor(rot + 0.5) % 180 == 90 then sx, sz = s.z, s.x end -- (TTS stretches a button after turning it: setupButton)
  for _, e in ipairs(p.list) do
    -- (real TTS draws a mat zone's button with its local x mirrored, as on the middle tile: live 2026-11-14 the panel
    -- meant for the gap at x 0 showed on the mat's far edge, x 38.8; so x is negated)
    local pos = mat.positionToLocal(e.at)
    pos.x = -pos.x
    mat.createButton({ click_function = "engineTeamNoop", function_owner = Global, label = e.label, tooltip = e.tip,
      position = pos, rotation = { 0, rot, 0 }, scale = { 1 / sx, 1 / s.y, 1 / sz },
      width = math.floor(TL.w * TL.perWorld), height = math.floor(e.h * TL.perWorld), font_size = e.font, color = e.color, font_color = e.fcolor })
  end
end
-- all of it gone
function TL.clear()
  for _, c in ipairs(TL.seats) do
    local mat = data[c] and data[c].playmat
    if mat ~= nil then TL.clearMat(mat) end
  end
  TL.setLines({})
  engineTeamShown = nil
end
-- From each board (updateTrackers), the end of a game (engineResetUi, m nil) and the setup redraw.
function engineTeamLooks(m)
  -- (2v2, Juggernaut and Archenemy, rule "teams": the tint only, every side, the Juggernaut's and the archenemy's gold;
  -- no team life panel, each player has their own life)
  local sides = ENGINE_MODE and m ~= nil and type(m.teams) == "table" and m.teams.sides or nil
  local shared = sides ~= nil and m.teams.rule ~= "teams"
  if type(sides) ~= "table" or #sides ~= 2 then
    if engineTeamShown ~= nil then TL.clear() end
    return
  end
  local byColor = {}
  for _, pl in ipairs(m.players or {}) do if pl.color ~= nil then byColor[pl.color] = pl end end
  local cmdLimit = (engineModeNow == nil or engineModeNow() ~= "standard") and tonumber(m.teams.cmd) or nil
  local shown = engineTeamShown or { panels = {} }
  local lines, sigs = {}, {}
  for _, side in ipairs(sides) do
    local k = 2
    for _, c in ipairs(side) do if c == "White" then k = 1 end end
    if not shared and #side == 1 and (side[1] == m.teams.juggernaut or side[1] == m.teams.archenemy) then k = 3 end
    if #side == 2 or not shared then
      for _, c in ipairs(side) do
        local l = TL.matLine(c, k)
        if l ~= nil then lines[#lines + 1] = l sigs[#sigs + 1] = c .. k end
      end
    end
    if #side == 2 and shared then
      local p = TL.panel(m, side, k, byColor, cmdLimit)
      if p ~= nil then
        TL.put(p, shown.panels[p.host])
        shown.panels[p.host] = p
      end
    end
  end
  local sig = table.concat(sigs, ",")
  if shown.lines ~= sig then TL.setLines(lines) shown.lines = sig end
  engineTeamShown = shown
end
-- after a load: lines a saved 2HG game left (buttons aren't saved); a board that came in since redraws them
function engineTeamLooksLoad()
  if engineTeamShown == nil then TL.setLines({}) end
end
Wait.frames(function() pcall(engineTeamLooksLoad) end, 20)
end
-- the game's result for a viewer: won when their team won (2HG) or they are the winner
function engineWonBy(m, viewer)
  local won = m.teams and m.teams.won
  if won ~= nil then
    for _, c in ipairs(won) do if c == viewer then return true end end
    return false
  end
  return viewer == m.winner
end
-- "<NAME> WINS THE GAME", "WHITE + RED WIN THE GAME" for a team, "THE GAME IS A DRAW"
function engineWinsWords(m)
  local won = m.teams and m.teams.won
  if won ~= nil then return string.upper(engineTeamWords(won)) .. (#won == 1 and " WINS THE GAME" or " WIN THE GAME") end
  return m.winner ~= nil and (string.upper(engineNameOf(m.winner)) .. " WINS THE GAME") or "THE GAME IS A DRAW"
end

local function hasType(c, t)
  for _, x in ipairs(c.ty or {}) do if x == t then return true end end
  return false
end

-- ───────── doing it yourself: draws, mills and untaps wait for the player (SPEC §10a) ─────────
-- The engine draws, mills and untaps the moment the rules say so. On the table those moves wait for the player:
-- the drawn card stays on top of the library until you click the library, drag it or press Draw; milled cards
-- until you drag them or press Mill; your permanents stay tapped until you press Untap. With "Auto" on in your
-- panel draws and untaps go by themselves after AUTO_DELAY and mills aren't held at all. Anything a decision needs
-- is released at once.
enginePending = {}  -- colour -> { draw = { ids }, mill = { ids }, untap = { [id] = true } }
-- colour -> false: that player turned Auto off. Auto is on by default (2026-10-22): draws and untaps held on the
-- table finish by themselves after AUTO_DELAY (Arena has no holding; a held mill fanned beside the library and a
-- tutored card waiting on top of it looked like glitches to the player), and mills go straight to the graveyard
-- (detectPending, 2026-11-11). Click the library / pile to take them sooner.
engineAutoPace = {}
function engineAutoOn(color) return engineAutoPace[color] ~= false end
local AUTO_DELAY = 2
local autoPaceToken = {} -- colour -> number of the newest auto-release timer (only that one may fire)
paceArmed = {} -- colour -> true once that player had a decision after the opening hand (mulligans are not draws)

local function pendingOf(color)
  enginePending[color] = enginePending[color] or { draw = {}, mill = {}, untap = {} }
  return enginePending[color]
end

function enginePendingCount(color)
  local p = enginePending[color]
  if p == nil then return 0, 0, 0 end
  local u = 0
  for _ in pairs(p.untap) do u = u + 1 end
  return #p.draw, #p.mill, u
end

local function idSet(list)
  local set = {}
  for _, c in ipairs(list or {}) do set[c.id] = true end
  return set
end

-- The one comparison of each board with the board before it, for every player: how many cards the library lost and
-- which graveyard cards are new (nowhere public and not in the hand before). The holder of draws and mills
-- (detectPending) and the mill stand-ins (engineMillDetect) both read it; each kept its own copy of the previous board
-- before, and the copies were taken from different boards (the holder's only while the player was seated).
engineBoardSeen = {}  -- colour -> { hand = {id=true}, handN, lib, public = {id=true}, tapped = {id=true}, turn } of the newest board
engineBoardDiffs = {} -- colour -> { prev, drop, fresh = {card, ...} }: the newest board against the one before
engineBoardNew = false -- whether the board being rendered is a new one (a re-render of the same board detects nothing)
engineBoardLast = nil
function engineBoardDiff(m)
  engineBoardNew = m ~= engineBoardLast
  if not engineBoardNew then engineBoardDiffs = {} return end
  engineBoardLast = m
  local diffs = {}
  for _, pl in ipairs(m.players or {}) do
    local color = pl.color
    if color ~= nil then
      local public = {}
      for _, z in ipairs({ "battlefield", "graveyard", "exile", "command" }) do
        for _, c in ipairs(pl[z] or {}) do public[c.id] = true end
      end
      -- (and a run of one trigger's other sources, srcs: the bridge's stackGroups)
      for _, sItem in ipairs(m.stack or {}) do if sItem.src then public[sItem.src] = true end for _, o in ipairs(sItem.srcs or {}) do public[o] = true end end
      local tapped = {}
      for _, c in ipairs(pl.battlefield or {}) do if c.tap then tapped[c.id] = true end end
      local prev = engineBoardSeen[color]
      if prev ~= nil then
        local fresh = {}
        for _, c in ipairs(pl.graveyard or {}) do
          if not prev.public[c.id] and not prev.hand[c.id] then fresh[#fresh + 1] = c end
        end
        diffs[color] = { prev = prev, drop = (prev.lib or 0) - (pl.library or 0), fresh = fresh }
      end
      engineBoardSeen[color] = { hand = idSet(pl.hand), handN = #(pl.hand or {}), lib = pl.library or 0, public = public, tapped = tapped, turn = m.turn }
    end
  end
  engineBoardDiffs = diffs
end

-- Holds back the newest board's draws, mills and untaps (engineBoardDiff) for seated players.
local function detectPending(m)
  if not engineBoardNew then return end
  for _, pl in ipairs(m.players or {}) do
    local color = pl.color
    if color ~= nil and Player[color] ~= nil and Player[color].seated and pl.hand ~= nil then
      local diff = engineBoardDiffs[color]
      local prev = diff and diff.prev
      local p = pendingOf(color)
      local handSet = engineBoardSeen[color].hand
      -- forget held cards the engine has moved on since (cast, discarded, shuffled away, ...)
      local keep = {}
      for _, id in ipairs(p.draw) do if handSet[id] then keep[#keep + 1] = id end end
      p.draw = keep
      local gy = idSet(pl.graveyard)
      keep = {}
      for _, id in ipairs(p.mill) do if gy[id] then keep[#keep + 1] = id end end
      p.mill = keep
      local tappedNow = engineBoardSeen[color].tapped
      local bf = idSet(pl.battlefield)
      for id in pairs(p.untap) do if not bf[id] or tappedNow[id] then p.untap[id] = nil end end

      if prev ~= nil and paceArmed[color] then
        local libDrop = diff.drop
        -- draws: new cards in hand, the hand grew by as many, and the library shrank
        local newHand = {}
        for _, c in ipairs(pl.hand) do if not prev.hand[c.id] and not prev.public[c.id] then newHand[#newHand + 1] = c.id end end
        local grew = #pl.hand - (prev.handN or 0)
        local drawn = math.min(#newHand, math.max(0, libDrop), math.max(0, grew))
        for i = #newHand - drawn + 1, #newHand do p.draw[#p.draw + 1] = newHand[i] end
        if drawn > 0 then
          engineTableLog(color, "drew " .. drawn .. ": held on the library " .. ((engineAutoOn ~= nil and engineAutoOn(color)) and "(Auto takes it)" or "until the library or Draw is clicked (Auto off)"))
        end
        libDrop = libDrop - drawn
        -- a question already open about these very cards means the player needs them in hand now: the engine sends
        -- the question ~50 ms before the board that draws them (Sylvan Library's "choose 2 cards drawn this turn";
        -- they stayed on the library and the question couldn't be answered on the table, 2026-10-22 playtest)
        local q = enginePrompts[color]
        if q ~= nil and q.promptId ~= nil and #p.draw > 0 then
          local held = {}
          for _, id in ipairs(p.draw) do held[id] = true end
          for _, o in ipairs(q.options or {}) do
            if held[(tostring(o.cardId or o.id or ""):gsub("^card|", ""))] then p.draw = {} break end
          end
        end
        -- mills: new cards in the graveyard that weren't anywhere public before, while the library shrank. Held only
        -- for a player doing it themselves (Auto off). With Auto on they fly face up from the library into the graveyard
        -- as an AI's do (engineMillDetect): held, each one hung face up in the air a quarter of the way to the graveyard
        -- until Auto let it go 2 s later (and longer while boards kept coming), which read as a mill animation stuck
        -- half-way that only a click finished (the player, 2026-11-11).
        if not engineAutoOn(color) then
          for _, c in ipairs(diff.fresh) do
            if libDrop <= 0 then break end
            p.mill[#p.mill + 1] = c.id
            libDrop = libDrop - 1
          end
        end
        -- a big mill (more than 5) goes straight into the graveyard deck: 20 loose face-up cards would be 20 live
        -- objects, each one making Unity's clean-up pauses longer
        if #p.mill > 5 then p.mill = {} end
        -- untaps: your own permanents the engine untapped as your turn began (Forge rarely stops in the untap step
        -- itself, so "a new turn and it is yours" is the sign)
        -- (not for a player who pressed READY: their Untap button is out of the way, so untapping happens at once)
        if engineMyTurn(m, color) and m.turn ~= prev.turn and not (engineReadyState ~= nil and engineReadyState[color] == "ready") then
          for _, c in ipairs(pl.battlefield or {}) do
            if prev.tapped[c.id] and not c.tap then p.untap[c.id] = true end
          end
        end
        local d, mi, u = enginePendingCount(color)
        if (d + mi + u) > 0 and engineAutoOn(color) then
          autoPaceToken[color] = (autoPaceToken[color] or 0) + 1
          local mine, batch = autoPaceToken[color], p
          Wait.time(function()
            if autoPaceToken[color] == mine and enginePending[color] == batch then engineReleasePending(color, "all") end
          end, AUTO_DELAY)
        end
      end
    end
  end
end

function engineExileSpot(d) return d.libraryZone.getPosition() + d.libraryZone.getTransformForward() * 4.16 end
function engineHeldTapped(id)
  for _, p in pairs(enginePending) do if p.untap[id] then return true end end
  return false
end

local function heldIn(list, id)
  for _, x in ipairs(list) do if x == id then return true end end
  return false
end

-- Identical tokens (same name, controller, tapped state, counters, power/toughness, damage, nothing attached) are
-- drawn as ONE card with an "xN" label, like Arena, once there are ENGINE_GROUP_MIN of them; fewer lie side by side
-- (playtest 2026-10-25: "split tokens until it hits five, then stack"). Every live object makes Unity's periodic
-- clean-up pass slower, and token-heavy boards were the worst case. The first token of a group stands for all of
-- them: clicking it to attack sends the whole stack (engineGroupMembers), and in an attack, block or target question
-- the box beside it splits the stack so each token can be picked (engineSplit, until the question closes).
-- The Arena way (docs/token-stacks-spec.md, the user 2026-11-06): one stack per kind, no size cap. In combat a kind's
-- tokens are drawn as one stack per part they play, the board's or the open question's (engineCombatSubs): the ones
-- picked to attack (by target), those blocking (by attacker), each attacker blocked. So picking one token out of a
-- stack of 20 draws a stack of 19 and a card of 1, two objects, never the 20 a split lays out.
ENGINE_GROUP_MIN = 5
-- The infinity sign, in one place (engineInfText): the token stack's "x∞" badge, and engineCompact's "∞" / "-∞" at the
-- engine's cap (the life counter, the counter and P/T badges). It is drawn by TTS's object-button font, which hasn't
-- been seen to have "∞" (U+221E) on a real table: no font file ships with the table, and none of the button labels
-- seen live use a sign from that block. If it draws a box there, set ENGINE_INF.ascii = true: every one of them then
-- reads "INF" ("xINF", "-INF"), and the life counter's font counts its letters as such.
ENGINE_INF = { glyph = "∞", fallback = "INF", ascii = false }
function engineInfText()
  return ENGINE_INF.ascii and ENGINE_INF.fallback or ENGINE_INF.glyph
end
-- the engine's cap on one pile of tokens (Game.UNBOUNDED_TOKENS); a stack past it has the "x" .. engineInfText() badge
ENGINE_TOKEN_CAP = 500
engineGroupOf = {} -- engine card id -> representative id while it is drawn as part of a group
engineGroupKey = {} -- representative id -> its group's key (the kind's: a split splits every stack of the kind)
engineGroupList = {} -- representative id -> the ids of its stack in board order, the representative first
engineSubDrawn = {} -- engine card id of a token in a group -> the combat part its stack was drawn with ("" for none)
engineCombatHeld = {} -- colour -> { kind, ids }: the picks of its combat answer, drawn until the next board
engineSplit = {} -- group key -> the colour whose question split it
function engineTokenKey(c)
  local ctr = {}
  for k, v in pairs(c.ctr or {}) do ctr[#ctr + 1] = k .. v end
  table.sort(ctr)
  -- (kw too: the first token's status box speaks for the stack, so a new Goblin doesn't call the old five summoning sick)
  return table.concat({ tostring(c.n), tostring(c.ctl), tostring(c.tap), tostring(c.p), tostring(c.t), tostring(c.dmg or 0), table.concat(ctr, ","), tostring(c.fd), tostring(c.po), table.concat(c.kw or {}, ",") }, "|")
end
-- the ids of the stack this card leads, in board order (just its own for a card that leads none)
function engineGroupMembers(id)
  local out = {}
  for _, m in ipairs(engineGroupList[id] or { id }) do out[#out + 1] = m end
  return out
end
function groupTokens(list, seen, hosts)
  local out, byKey, count = {}, {}, {}
  local groupable = function(c) return c.tok and c.att == nil and not (hosts and hosts[c.id]) end
  local subs = engineCombatSubs ~= nil and engineCombatSubs() or {}
  for _, c in ipairs(list) do
    if groupable(c) then local key = engineTokenKey(c) count[key] = (count[key] or 0) + 1 end
  end
  for _, c in ipairs(list) do
    local key = groupable(c) and engineTokenKey(c) or nil
    if key ~= nil and count[key] >= ENGINE_GROUP_MIN and engineSplit[key] == nil then
      -- (whether a kind stacks is its whole count's call; the combat parts only cut it into stacks)
      local sub = subs[c.id] or ""
      engineSubDrawn[c.id] = sub
      local rep = byKey[key .. "#" .. sub]
      if rep == nil then
        byKey[key .. "#" .. sub] = c
        c.groupN = 1
        c.groupInf = c.inf == true
        engineGroupOf[c.id] = nil
        engineGroupKey[c.id] = key
        engineGroupList[c.id] = { c.id }
        out[#out + 1] = c
      else
        rep.groupN = rep.groupN + 1
        if c.inf then rep.groupInf = true end
        engineGroupOf[c.id] = rep.id
        engineGroupKey[c.id] = nil -- (it led a stack on an earlier draw)
        engineGroupList[c.id] = nil
        local l = engineGroupList[rep.id]
        l[#l + 1] = c.id
        seen[c.id] = true -- part of the group: no object of its own
        local o = engineObjs[c.id]
        if o ~= nil then
          if not o.isDestroyed() then engineDispose(o) end
          engineObjs[c.id] = nil
        end
      end
    else
      engineGroupOf[c.id] = nil
      engineGroupKey[c.id] = nil
      engineGroupList[c.id] = nil
      engineSubDrawn[c.id] = nil
      c.groupN = nil -- (a redraw of the same board after a split: this card led the stack last time)
      c.groupInf = nil
      out[#out + 1] = c
    end
  end
  return out
end

local ATTACH = { scale = 0.5, extraCols = 0.6 } -- auras/equipment: half size, beside their host
-- A fan's step for its count (stress catalog #5): `step` apart up to `show` cards, then squeezed so the whole fan
-- spans what `show` cards span: Sram's 30 auras reached 28 units from their host, under the next row and seat.
-- (linked: few, how many lie side by side, their centres `across` apart in all: a half-size card is 1.1 wide, so two
-- fill the host's width)
ENGINE_FAN = { attach = { step = 1.0, show = 6 }, linked = { step = 0.35, show = 8, few = 3, across = 1.1 } }
function engineFanStep(count, fan)
  if count <= fan.show then return fan.step end
  return fan.step * (fan.show - 1) / (count - 1)
end
local function layoutRow(g, cards, row, seen, color, hosts)
  local n = #cards
  if n == 0 then return end
  local width = 0
  for _, c in ipairs(cards) do width = width + 1 + ((hosts and hosts[c.id]) and ATTACH.extraCols or 0) end
  local step = width > GRID.perRow and GRID.perRow / width or 1 -- squeeze long rows
  local col = 0
  for i, c in ipairs(cards) do
    -- a permanent that changed controller (Volatile Stormdrake's exchange, a steal) goes to its new controller's
    -- side: the spot its old controller arranged it at is on the other side of the table
    -- (a curse on this row's player is its controller's to move: the seat it is kept for, engineRender's cursed)
    local owner = (c.attP ~= nil and c.attP == color and c.ctl ~= nil) and c.ctl or color
    local was = engineMeta[c.id]
    if was ~= nil and was.color ~= nil and was.color ~= owner then engineManual[c.id] = nil end
    -- a LAND played by dragging it here lands in the mana box: the spot it was dropped on only held it while it was
    -- played (playtest 2026-10-26: "it appears in the middle of the battlefield instead of the lower mana box"). Any
    -- other card stays where it was dropped (2026-11-10: "I also don't want any other cards to snap to the play mat"),
    -- like a permanent you moved yourself on your mat.
    if engineManualPlay[c.id] then
      if row == ROWS.land then engineManual[c.id] = nil end
      engineManualPlay[c.id] = nil
    end
    local pos = engineManual[c.id] or gridPos(g, col * step, row)
    col = col + 1 + ((hosts and hosts[c.id]) and ATTACH.extraCols or 0)
    place(c, pos, Vector(0, g.rotY + ((c.tap or engineHeldTapped(c.id)) and 90 or 0), c.fd and 180 or 0), seen, nil, { zone = "battlefield", color = owner })
  end
end

-- ───────── trackers ─────────
-- M5 step 2: a life change shows as a red "-N" / green "+N" under the counter's number for 3 s (the counter's own
-- change line, see make-engine-copy "engineLifeChange"); changes within those 3 s add up, so a combat with five
-- attackers shows one "-14". Only changes during a game: the first board of a game just sets the number.
-- Compact numbers (docs/stress-catalog.md #10, #12): a number as the table shows it where space is short, the life
-- counter and the counter badges. Up to 9,999 as it is; then "12.3K", "450K", "1.2M", "1B" (floored, so 99,999 is
-- "99.9K", never "100K"); "∞" at ENGINE_HUGE or more (2^30: where the engine is to clamp numbers, catalog #12), "-∞" at minus that. Not
-- a number (a "*" power): as it is. The hover gives the exact number.
ENGINE_HUGE = 1073741824
ENGINE_COMPACT_UNITS = { { 1000000000, "B" }, { 1000000, "M" }, { 1000, "K" } }
function engineCompact(v)
  local n = tonumber(v)
  if n == nil or n ~= n then return tostring(v) end
  if n >= ENGINE_HUGE then return engineInfText() elseif n <= -ENGINE_HUGE then return "-" .. engineInfText() end
  local a = math.abs(n)
  if a < 10000 then return tostring(v) end
  local sign = n < 0 and "-" or ""
  for _, u in ipairs(ENGINE_COMPACT_UNITS) do
    if a >= u[1] then
      -- (the number in tenths of the unit, floored: 12,345 is 123 tenths of a K)
      local tenths = math.floor(a / (u[1] / 10))
      if tenths >= 1000 then return sign .. string.format("%d", math.floor(a / u[1])) .. u[2] end
      local whole, dec = math.floor(tenths / 10), tenths % 10
      return sign .. string.format("%d", whole) .. (dec ~= 0 and ("." .. string.format("%d", dec)) or "") .. u[2]
    end
  end
  return tostring(v)
end
-- The life counter's number (its button 0): the compact label and a font that keeps it clear of the commander-damage
-- icons (the counter's own 1000 up to 3 letters, then 3000 / letters: "9999" 750, "12.3K" 600). compacted
-- false: the label is the counter's own number (life under 10,000), which the counter writes itself.
ENGINE_LIFE_FONT = { font = 1000, letters = 3 }
function engineLifeLook(life)
  local label = engineCompact(life)
  -- (letters as TTS draws them: "∞" is three bytes and one letter; the fallback "INF" three letters)
  local letters = #label - (string.find(label, ENGINE_INF.glyph, 1, true) and (#ENGINE_INF.glyph - 1) or 0)
  local font = letters <= ENGINE_LIFE_FONT.letters and ENGINE_LIFE_FONT.font or math.floor(ENGINE_LIFE_FONT.font * ENGINE_LIFE_FONT.letters / letters)
  return { label = label, font = font, letters = letters, compacted = label ~= tostring(life) }
end
engineLifeSeen = {} -- colour -> { life = last life the engine reported, base = life before the change on show, at = os.clock() }
local function setLife(color, life)
  local o = getObjectFromGUID(LIFE_TRACKERS[color] or "")
  if o == nil or life == nil then return end
  local seen = engineLifeSeen[color]
  engineLifeSeen[color] = seen or { life = life }
  if seen ~= nil and seen.life ~= life then
    if seen.at == nil or os.clock() - seen.at > 3 then seen.base = seen.life end
    seen.at, seen.life = os.clock(), life
    o.setVar("count", life)
    if o.getVar("engineLifeChange") ~= nil then o.call("engineLifeChange", { life = life, delta = life - seen.base })
    else o.call("sL", life) end
    -- (a change of 10,000 or more compact on its change line too, "+1.2M": the counter writes it in full)
    local d = life - (seen.base or life)
    if math.abs(d) >= 10000 then o.editButton({ index = 1, label = (d > 0 and "+" or "") .. engineCompact(d) }) end
    o.call("updateSave")
    return
  end
  if o.getVar("count") == life then return end
  o.setVar("count", life)
  o.call("sL", life)
  o.call("updateSave")
end

local function setCounterVal(guid, val)
  local o = getObjectFromGUID(guid)
  if o == nil or o.getVar("val") == val then return end
  o.setVar("val", val)
  o.call("updateVal")
  o.call("updateSave")
end

-- blank: a Standard game (engineModeNow), where the label shows no number (engineModePieces)
local function setTax(guid, tax, blank)
  local o = getObjectFromGUID(guid)
  if o == nil or o.getVar("val") == tax then return end
  o.setVar("val", tax)
  for i = 0, 9 do pcall(function() o.editButton({ index = i, label = blank and "" or tostring(tax) }) end) end
end

-- A commander damage tracker's tooltip with partners: its name, then each commander's damage, the bridge's cmdTip
-- ("Thrasios, Triton Hero: 15\nTymna the Weaver: 10"); the tracker shows the most from one of them (readability audit
-- D4). On the tracker's number buttons (11-21, the ones its own updateVal words), again after a new value, which puts
-- its plain name back. Untouched while no tip was ever set.
engineCmdTips = {} -- tracker guid -> "tip|value" last put on it
function engineCmdDamageTip(guid, tip)
  local o = getObjectFromGUID(guid)
  if o == nil or (tip == nil and engineCmdTips[guid] == nil) then return end
  local key = tostring(tip) .. "|" .. tostring(o.getVar("val"))
  if engineCmdTips[guid] == key then return end
  engineCmdTips[guid] = tip ~= nil and key or nil
  local text = o.getName() .. (tip ~= nil and ("\n" .. tostring(tip)) or "")
  for i = 11, 21 do pcall(function() o.editButton({ index = i, tooltip = text }) end) end
end

-- The original life counter draws an unseated colour's number at 20% white (its onload, again on every seat change);
-- in an engine game an AI or an empty-but-playing seat is still a player, so its number is drawn in full white. Once
-- per counter per engine game (engineLifeBrightDone, reset by setEngineMode): the counter's own onload is patched to
-- draw full white in engine mode too (make-engine-copy.js), so a later seat change keeps it. (Not read back from the
-- counter: a colour table read with getVar across scripts didn't index as {1,1,1,a} in live TTS, 2026-12-19.)
engineLifeBrightDone = {}
engineLifeBrightAt = {} -- counter guid -> os.clock() of the last colour write (a re-check at most every 2 s)
-- The number's own button (index 0) is checked on every update, not once: a latch that wrote it once didn't survive
-- live (the counter's onload, a seat change or a reload rebuilds the button in its original dim colour after the
-- write). Its colour is read back (getButtons: a Color with r,g,b,a or an array) and rewritten, three components like
-- every other white text on this table, whenever it is not full white.
function engineLifeBrightIsWhite(c)
  if type(c) ~= "table" then return false end
  local r, g, b, a = c.r or c[1], c.g or c[2], c.b or c[3], c.a or c[4] or 1
  return (tonumber(r) or 0) >= 0.99 and (tonumber(g) or 0) >= 0.99 and (tonumber(b) or 0) >= 0.99 and (tonumber(a) or 0) >= 0.99
end
function engineLifeBright(o)
  if o == nil then return end
  local guid = o.getGUID()
  if not engineLifeBrightDone[guid] then
    engineLifeBrightDone[guid] = true
    o.setVar("font1", { 1, 1, 1, 1 })
    o.setVar("font2", { 1, 1, 1, 0.5 })
    o.setVar("font3", { 1, 1, 1, 0.2 })
  end
  local main = (o.getButtons() or {})[1]
  if main == nil or main.click_function ~= "option" then return end
  -- (a dark backing behind the number: its font was already full white on the live table, 2026-12-28, and still drew
  -- grey on the table's dark heart; with a half-clear black backing it draws bright white. Seen live on White's counter.)
  local bc = main.color
  local backed = type(bc) == "table" and (tonumber(bc.a or bc[4]) or 0) >= 0.5
  if engineLifeBrightIsWhite(main.font_color) and backed then return end
  local now = os.clock()
  if engineLifeBrightAt[guid] ~= nil and now - engineLifeBrightAt[guid] < 2 then return end
  engineLifeBrightAt[guid] = now
  o.editButton({ index = 0, font_color = { 1, 1, 1 }, color = { 0, 0, 0, 0.55 } })
end
local function updateTrackers(m)
  for _, pl in ipairs(m.players or {}) do
    local color = pl.color
    if color ~= nil then
      setLife(color, pl.life)
      pcall(engineLifeBright, getObjectFromGUID(LIFE_TRACKERS[color] or ""))
      if enginePlayerCounters ~= nil then pcall(enginePlayerCounters, getObjectFromGUID(LIFE_TRACKERS[color] or ""), pl) end
      if engineExtraTurnBadge ~= nil then pcall(engineExtraTurnBadge, getObjectFromGUID(LIFE_TRACKERS[color] or ""), pl) end
      if engineLifeTip ~= nil then pcall(engineLifeTip, getObjectFromGUID(LIFE_TRACKERS[color] or ""), pl) end
      if enginePoolChips ~= nil then pcall(enginePoolChips, getObjectFromGUID(LIFE_TRACKERS[color] or ""), pl) end
      for from, guid in pairs(CMD_DAMAGE[color] or {}) do
        setCounterVal(guid, (pl.cmdDamage or {})[from] or 0)
        engineCmdDamageTip(guid, (pl.cmdTip or {})[from])
      end
      -- (Standard: the commander damage trackers are put away and the tax shows nothing, engineModePieces; their values
      -- are still set, to the 0 a game without commanders has, so a manual fix never reads an old game's number off them)
      for i, guid in ipairs(TAX_LABELS[color] or {}) do setTax(guid, (pl.tax or {})[i] or 0, engineModeNow ~= nil and engineModeNow() == "standard") end
    end
  end
  if engineStatusPieces ~= nil then pcall(engineStatusPieces, m) end -- (the pieces for the marks: under the last box)
  if engineTeamLooks ~= nil then pcall(engineTeamLooks, m) end -- (Two-Headed Giant: the team tint, life and commander damage)
  -- (TTS's turn colour: the active player's; in a shared team turn, 2HG Level 2, the team's: the active player if seated,
  -- else their seated partner, so an AI's team turn still lights the human partner, engineTurnColor)
  if m.active ~= nil and engineTurnKey(m) ~= lastTurnSet then
    lastTurnSet = engineTurnKey(m)
    local turnColor = engineTurnColor(m)
    if turnColor ~= nil and Turns.turn_color ~= turnColor then
      -- (pass_turns off: TTS 2.0 draws an End Turn button for the turn system, and pressing it would move TTS's turn
      -- colour without the engine's turn moving)
      pcall(function() Turns.enable = true Turns.pass_turns = false Turns.turn_color = turnColor end)
    end
  end
end

-- ───────── render ─────────
-- A third command card and on (an effect card, or one more beside two partners) lay on the first commander
-- (`labels[k] or labels[1]`, readability audit B6). Its own spot instead, in a row toward the table's centre across the
-- mat's axis, level with the two tax labels and the dungeon's spot (the second label plus the step between them), 4.3
-- out: clear of a card on a label and of the tax number beside it (about 2.4 from the label), and of the other side's
-- row. Three spots; the fourth such card on is fanned over the third spot. j = 1, 2, ... (the command cards past the
-- labels).
function engineExtraCommandSpot(g, labels, j)
  local first, second = getObjectFromGUID(labels[1] or ""), getObjectFromGUID(labels[2] or "")
  if first == nil then return g.lib end
  local a = first.getPosition()
  local step = second ~= nil and (second.getPosition() - a) or (g.right * -2.55)
  local f = g.fwd
  local inward = (a.x * f.x + a.z * f.z) > 0 and -1 or 1 -- (the side of the label nearer the table's centre)
  local fan = math.max(0, j - 3)
  return a + step * (math.min(j, 3) - 1 + 0.3 * fan) + f * (4.3 * inward)
end

local function keepStashed()
  for guid, st in pairs(stashed) do
    local o = getObjectFromGUID(guid)
    if o ~= nil and o.getPosition().y > -5 then o.setLock(true) o.setPosition(st.pos + Vector(0, -15, 0)) end
  end
end

engineStackGlow = {} -- engine card id -> "stack" / "atk" / "blk": the glow it has when no question is open
engineBaseGlow = {}  -- object -> colour of that glow
BASE_GLOW = { stack = {0.75, 0.35, 1}, atk = {1, 0.12, 0.08}, blk = {0.15, 0.45, 1}, playable = {0.35, 1, 0.45} }
-- A player's counters other than life (poison, energy) and their other marks as small green boxes in the corner of
-- their mat under their life counter, while there are any (Skrelv's toxic gave the AI poison and nothing showed it,
-- playtest 2026-10-27; energy was sent and shown nowhere, structural review the same day). Buttons of the counter
-- object, found again by their tooltip.
ENGINE_COUNTERS_TIP = "Poison (ten and that player loses), energy and the other player counters, the monarch (draws at their end step), the initiative, the city's blessing, an enduring story, the Ring's temptations, speed, a turn run by another player, an extra turn, damage prevention, hand size, and what protects or binds the player"
engineCountersShown = {} -- counter object guid -> the label it shows (redrawn only on a change)
-- A marks box, by its click function (a box may carry its own hover text, the bridge's markTips), or by the common
-- hover text (a box drawn by an older script)
function engineMarksNoop() end
function engineMarksIsBox(b)
  return type(b) == "table" and (b.click_function == "engineMarksNoop" or b.tooltip == ENGINE_COUNTERS_TIP)
end
-- The life counter's hover text: its own, then the life gained and lost this turn (the bridge's lifeTip, Forge's
-- lifeGainedThisTurn and lifeLostThisTurn, engine1112), on the counter's big button (index 0, the life number: Amuzet's
-- LifeTracker creates it first, tooltip ENGINE_LIFE_TIP, click function `option`), set
-- only on a change; its own text alone when there is none, and again when the game goes (engineCountersReset)
ENGINE_LIFE_TIP = "Click to increase\nRight click to decrease"
function engineLifeTip(o, pl)
  if o == nil then return end
  -- (the counter's own button: the tracker script's click function `option`, never a marks box drawn before it)
  local main = (o.getButtons() or {})[1]
  if main == nil or main.click_function ~= "option" then return end
  local want = ENGINE_LIFE_TIP
  if pl ~= nil and type(pl.lifeTip) == "string" and pl.lifeTip ~= "" then want = pl.lifeTip .. "\n\n" .. ENGINE_LIFE_TIP end
  -- a life of 10,000 or more as "12.3K" (the exact number in the hover), 4 letters or more in a smaller font: "1000"
  -- at the counter's 1000 ran past the heart into the commander-damage icons (stress catalog #10). The counter's sL
  -- writes the plain number first (setLife); this follows it on the same board. No game (pl nil): its own font back.
  local look = (pl ~= nil and tonumber(pl.life) ~= nil) and engineLifeLook(pl.life) or nil
  local edit = { index = 0 }
  if look ~= nil and look.compacted then
    local n = tonumber(pl.life)
    want = "Life: " .. (math.abs(n) < 1e15 and string.format("%d", math.floor(n)) or tostring(n)) .. "\n" .. want
    if tostring(main.label) ~= look.label then edit.label = look.label end
  end
  local font = look ~= nil and look.font or ENGINE_LIFE_FONT.font
  if (tonumber(main.font_size) or font) ~= font then edit.font_size = font end
  if main.tooltip ~= want then edit.tooltip = want end
  if edit.label ~= nil or edit.font_size ~= nil or edit.tooltip ~= nil then o.editButton(edit) end
end
-- (the label goes with the game: it stayed on the normal table after a reset, stage 3 review 2026-10-27)
-- (the extra-turn number beside the life counter goes too, engineExtraTurnBadge, and the floating-mana chips,
-- enginePoolChips; from the last button down, as a removal moves the ones after it). Then the status pieces and the
-- original's mana counters go back under the table (engineStatusParkAll, engineManaParkAll) and the 2HG partners off
-- the TTS teams the table put them on (engineTtsTeamsClear).
function engineCountersReset()
  for _, guid in pairs(LIFE_TRACKERS) do
    local o = getObjectFromGUID(guid)
    local buttons = (o and o.getButtons()) or {}
    for i = #buttons, 1, -1 do
      if engineMarksIsBox(buttons[i]) or engineExtraTurnTip(buttons[i].tooltip) or enginePoolIsChip(buttons[i]) then o.removeButton(i - 1) end
    end
    if o ~= nil then pcall(engineLifeTip, o, nil) end
  end
  engineCountersShown = {}
  if engineStatusParkAll ~= nil then pcall(engineStatusParkAll) end -- (the status pieces go back under the table)
  if engineManaParkAll ~= nil then pcall(engineManaParkAll) end -- (and the mana counters, engineManaCounters)
  if engineTtsTeamsClear ~= nil then pcall(engineTtsTeamsClear) end -- (and the 2HG partners off their TTS teams)
end
-- Where the marks go: one small box a mark, stacked down the inner corner of the player's mat under the heart
-- (2026-11-10, the user: "have it [in the] corner of your playmat under your heart"; "you can add multiple boxes if
-- need be instead of cramming everything in one box"; before, one label ran along the strip between the counters and
-- the mats, live check 9). The battlefield grid leaves the inner end of every row empty (column 0 is GRID.colStart
-- 10.75 from the mat's centre, a tapped card reaching 12.28; the mat's inner edge is 18.5 out), so the boxes keep to
-- that strip: each box's inner edge `inner` button units towards the middle from the counter's centre (world 1.04 from
-- the middle line, the mat's edge at 0.9), at most `max` wide (to 6.94, the tapped card at 7.12); the first box's top
-- edge at local `top` (world 5.26 from the middle line, the mat's edge at 5.03), the next `gap` under it. A box is
-- drawn at the largest of `fonts` its mark fits in; a mark too long even at the smallest is cut, ending "...". Past
-- `boxes` marks, the last box says "+n MORE". perLocal: button units in one local unit of the tracker, measured on the
-- live crop (a 4500-wide label was 11.75 world units on a tracker scaled 1.258).
ENGINE_MARKS_FIT = { inner = 940, max = 2250, boxes = 10, gap = 60, perLocal = 480, fonts = { 300, 260, 220, 190, 165, 150 }, top = 2.1 }
-- the box a mark needs at font f: as wide as its letters (no floor: the shortest real mark, "RAD 1", is 1175 at 300)
function engineMarksWidth(text, f)
  return math.floor((175 * #text + 300) * f / 300 + 0.5)
end
-- a mark cut to what one box holds at font f, ending "...", at a whole character
function engineMarksCut(m, f)
  local n = math.floor((ENGINE_MARKS_FIT.max * 300 / f - 300) / 175) - 3
  -- (not inside a character: the byte after the cut is no UTF-8 continuation byte)
  while n > 0 and (m:byte(n + 1) or 0) >= 128 and (m:byte(n + 1) or 0) < 192 do n = n - 1 end
  return m:sub(1, n) .. "..."
end
-- the marks' boxes, in order: { text, font, width, height } each; past `boxes` marks the last one is "+n MORE"
function engineMarksBoxes(parts)
  local fitIn = ENGINE_MARKS_FIT
  local fonts, list = fitIn.fonts, parts
  if #parts > fitIn.boxes then
    list = {}
    for i = 1, fitIn.boxes - 1 do list[i] = parts[i] end
    list[fitIn.boxes] = "+" .. tostring(#parts - fitIn.boxes + 1) .. " MORE"
  end
  local out = {}
  for i, m in ipairs(list) do
    local f = fonts[#fonts]
    for _, try in ipairs(fonts) do
      if engineMarksWidth(m, try) <= fitIn.max then f = try break end
    end
    local two = nil
    if engineMarksWidth(m, f) > fitIn.max then
      two = engineMarksTwoLines(m)
      if two == nil then m = engineMarksCut(m, f) end
    end
    if two ~= nil then
      out[i] = { text = two.text, font = two.font, width = engineMarksWidth(two.long, two.font), height = math.floor(ENGINE_MARKS_TWO * two.font / 300 + 0.5) }
    else
      out[i] = { text = m, font = f, width = engineMarksWidth(m, f), height = math.floor(380 * f / 300 + 0.5) }
    end
  end
  return out
end
-- A mark too long for one line at the smallest font, on two lines split at the space nearest its middle, at the largest
-- font its longer line fits in (the engine's rules effects, "TEFERI'S PROTECTION" / "UNTIL YOUR NEXT TURN", and "SPELLS
-- THIS TURN: 2" / "(STORM 2)", 2026-11-12): { text, long (the longer line), font }, or nil when it has no space or its
-- longer line still doesn't fit (then it is cut, as before). ENGINE_MARKS_TWO: a two-line box's height at font 300.
ENGINE_MARKS_TWO = 700
function engineMarksTwoLines(m)
  local mid, at = #m / 2, nil
  local i = m:find(" ", 1, true)
  while i ~= nil do
    if at == nil or math.abs(i - mid) < math.abs(at - mid) then at = i end
    i = m:find(" ", i + 1, true)
  end
  if at == nil then return nil end
  local a, b = m:sub(1, at - 1), m:sub(at + 1)
  local long = #a >= #b and a or b
  for _, try in ipairs(ENGINE_MARKS_FIT.fonts) do
    if engineMarksWidth(long, try) <= ENGINE_MARKS_FIT.max then return { text = a .. "\n" .. b, long = long, font = try } end
  end
  return nil
end
-- Which way along a tracker's label is away from the middle of the table, in button x: +1, -1, or 0 for a tracker on
-- the middle line. TTS draws a button's +x on its reader's right (the tracker's own "+20" is at +x and shows on its
-- owner's right), which is world (-cos ry, 0, sin ry) for a tracker turned ry about y.
function engineMarksOutward(o)
  local p, r = o.getPosition(), o.getRotation()
  local a = math.rad(r.y or 0)
  local s = -(p.x or 0) * math.cos(a) + (p.z or 0) * math.sin(a)
  if s > 0.01 then return 1 elseif s < -0.01 then return -1 end
  return 0
end
-- The strip a player's marks boxes may fill on their life tracker: every box ENGINE_MARKS_FIT allows (`boxes`, the last
-- one "+n MORE") at the tallest one-line box (380 at font 300), from `top` down, `inner` towards the middle to `max`
-- wide, in the tracker's button coordinates (x as a button's, the object's local x negated). A GIF frame keeps off it
-- (engineGif.freeSpot): live check 1, White's frame on the 4-player table lay at (4.2, -7.9), over SPELLS THIS TURN and
-- the effects boxes under it. { o, x1, x2, z1, z2, k = local units in one world unit }, or nil with no tracker.
function engineMarksStrip(color)
  local o = getObjectFromGUID((LIFE_TRACKERS or {})[color] or "")
  if o == nil then return nil end
  local F = ENGINE_MARKS_FIT
  local sign = engineMarksOutward(o)
  if sign == 0 then sign = 1 end
  local xa, xb = sign * -F.inner / F.perLocal, sign * (F.max - F.inner) / F.perLocal
  local sc = o.getScale()
  return { o = o, x1 = math.min(xa, xb), x2 = math.max(xa, xb), z1 = F.top, z2 = F.top + F.boxes * (380 + F.gap) / F.perLocal,
    k = 1 / math.max(0.01, (sc and sc.x) or 1) }
end
-- whether a square of half-size `half` (world units) at world point p reaches into strip s (engineMarksStrip)
function engineMarksStripHit(s, p, half)
  if s == nil then return false end
  local l = s.o.positionToLocal(p)
  local bx, h = -l.x, half * s.k
  return bx + h > s.x1 and bx - h < s.x2 and l.z + h > s.z1 and l.z - h < s.z2
end
function enginePlayerCounters(o, pl)
  if o == nil then return end
  local parts = {}
  -- (the whole label, worded and ordered by the bridge: bridge PLAYER_MARKS; it is left out when there is no mark. The
  -- old fields' fallback went in docs/core-moves-cleanup-plan.md "2. trackMarks" step 6; a row that isn't a list draws
  -- nothing)
  if type(pl.allMarks) == "table" then
    for _, m in ipairs(pl.allMarks) do parts[#parts + 1] = tostring(m) end
  end
  local boxes = engineMarksBoxes(parts)
  -- (each box's hover text: the bridge's markTips, by allMarks' order, for a mark that has its own (a rules effect's
  -- whole text, a pact's cost), else the boxes' common one; the "+n MORE" box keeps the common one)
  local texts = {}
  for i, b in ipairs(boxes) do
    local tip = type(pl.markTips) == "table" and (#parts <= ENGINE_MARKS_FIT.boxes or i < #boxes) and pl.markTips[i] or nil
    b.tip = (type(tip) == "string" and tip ~= "") and tip or ENGINE_COUNTERS_TIP
    texts[i] = b.text .. "\t" .. b.tip
  end
  local label = table.concat(texts, "\n")
  local at = {}
  for i, b in ipairs(o.getButtons() or {}) do if engineMarksIsBox(b) then at[#at + 1] = i - 1 end end
  -- (unchanged and still there: the tracker's own onload clears its buttons, stage 3 review 2026-10-27)
  if engineCountersShown[o.getGUID()] == label and #at == #boxes then return end
  engineCountersShown[o.getGUID()] = label
  -- (boxes no longer needed go, from the last down as a removal moves the ones after it; the rest are edited in place)
  for i = #at, #boxes + 1, -1 do o.removeButton(at[i]) end
  -- (down the mat's inner corner under the heart: each box's inner edge `inner` towards the middle, the first box's top
  -- edge at `top`, the next `gap` under it; ENGINE_MARKS_FIT)
  local fitIn = ENGINE_MARKS_FIT
  local sign = engineMarksOutward(o)
  if sign == 0 then sign = 1 end
  local top = fitIn.top
  for i, b in ipairs(boxes) do
    local look = { label = b.text, width = b.width, height = b.height, font_size = b.font, tooltip = b.tip,
      position = { sign * (b.width / 2 - fitIn.inner) / fitIn.perLocal, 0.05, top + b.height / 2 / fitIn.perLocal } }
    top = top + (b.height + fitIn.gap) / fitIn.perLocal
    if at[i] ~= nil then
      look.index = at[i]
      o.editButton(look)
    else
      look.click_function, look.function_owner, look.rotation = "engineMarksNoop", Global, { 0, 0, 0 }
      look.color, look.font_color = { 0.04, 0.2, 0.05, 0.92 }, { 0.45, 1, 0.45 }
      o.createButton(look)
    end
  end
end
-- The extra turns a player has coming (the bridge's extraTurns, Forge's extra turn count, the ones still to come: it
-- drops as each begins) as a label beside the life counter, counted from 1: one is "EXTRA TURN", two "EXTRA TURN 2x",
-- n "EXTRA TURN nx" up to 99, then "EXTRA TURNS 99+" (stress catalog #21: "EXTRA TURN 1000x" overran x -2 at font 120)
-- (2026-11-12, the user; it was a lone number, the count + 1, so one extra turn read "2", live check
-- batch 1 item 4; docs/extra-turn-counter-spec.md); none at 0 or with no count (an engine from before it). Across the
-- counter's top-left lobe, the side away from its [R]: centred at local z -1.45, its right edge at x 0.55 (the [R] from
-- 0.61) and growing to the left, at most to -2 (a commander-damage icon from -2.13 on two seats), at the largest of
-- `fonts` it fits in (engineMarksWidth, as the marks boxes); at its largest, 175 for one extra turn, 222 high, its box (z -1.68..-1.22) stays
-- clear of the life number's button (to -1.08) and the -20 under it (from -0.95), checked in
-- tests/test_table_claims.js "extra-turn badge fit". The hover text names the count, "AI 1 has 2 extra turns coming",
-- with the real count past 99 too, and finds the button again (engineExtraTurnTip)
function engineExtraTurnTip(t)
  return type(t) == "string" and t:sub(-7) == " coming" and t:find(" extra turn", 1, true) ~= nil
end
function engineExtraTurnBadge(o, pl)
  if o == nil then return end
  local n = type(pl.extraTurns) == "number" and math.floor(pl.extraTurns) or 0
  local at, now
  for i, b in ipairs(o.getButtons() or {}) do if engineExtraTurnTip(b.tooltip) then at, now = i - 1, b end end
  if n < 1 then
    if at ~= nil then o.removeButton(at) end
    return
  end
  local label = n == 1 and "EXTRA TURN" or (n > 99 and "EXTRA TURNS 99+" or ("EXTRA TURN " .. tostring(n) .. "x"))
  local tip = tostring(pl.name or pl.color) .. " has " .. tostring(n) .. (n == 1 and " extra turn" or " extra turns") .. " coming"
  if now ~= nil and now.label == label and now.tooltip == tip then return end
  local right, left, fonts = 0.55, -2, { 175, 150, 135, 120 }
  local f = fonts[#fonts]
  for _, try in ipairs(fonts) do
    if engineMarksWidth(label, try) <= (right - left) * 480 then f = try break end
  end
  local w = engineMarksWidth(label, f)
  local look = { label = label, tooltip = tip, width = w, height = math.floor(380 * f / 300 + 0.5), font_size = f,
    position = { right - w / 960, 0.06, -1.45 } }
  if at ~= nil then
    look.index = at
    o.editButton(look)
  else
    look.click_function, look.function_owner, look.rotation = "engineNoop", Global, { 0, 0, 0 }
    look.color, look.font_color = { 0.95, 0.72, 0.15, 0.95 }, { 0.12, 0.06, 0 }
    o.createButton(look)
  end
end
-- ───────── status pieces (docs/status-objects-spec.md, 2026-11-11) ─────────
-- The original table's piece for a player status (the monarch's crown, Undercity for the initiative, the city's
-- blessing, The Ring, the poison / energy / experience counters) lies on a player's mat while their marks say it, just
-- under the last marks box (2026-11-10, the user: "if the box says monarch the crown spawns in on their mat. Also have
-- relevant objects hidden under the table with opacity at 0"); Day // Night lies in the middle of the table while the
-- engine says day or night. make-engine-copy keeps the pieces parked under the table (y -30), locked, faded, without
-- their scripts, and writes ENGINE_STATUS_PIECES (each piece's mark, its object per seat or its one object, where it
-- parks) and ENGINE_DAY_NIGHT. Moved, never spawned (live-spawning many objects crashed TTS); a piece is moved only
-- when where it goes, or its count, changes. Parked when the game's counters go (engineCountersReset: a reset, a
-- rematch), when engine mode goes off, on load, and, while no game runs, any piece no board put out.
-- gap: world units between the last marks box and a piece, and between pieces; side: the margin each side of the
-- strip (and before the mat's near edge, `matHalf` from its centre: the mat zone is 20.75 deep); parkY / above: the
-- parked depth and the depth above which a piece counts as out; day: Day // Night's spot, x 0 and `edge + gap` towards
-- White and Red from the middle (the middle tile's edge at 0.75, the mats' gap |x| < 0.9, so at most `width` wide),
-- readable from that side
ENGINE_STATUS_FIT = { gap = 0.3, side = 0.3, matHalf = 10.375, parkY = -30, above = -20, day = { edge = 0.75, gap = 0.2, width = 1.5, rotY = 180 } }
engineStatusShown = {} -- object guid (or "day") -> how it is shown (spot, turn, size, count); nil while parked
engineStatusUnit = {}  -- object guid -> its footprint { x, z } at scale 1, read once (getBoundsNormalized)
-- the count a mark gives a piece: "" for the mark alone ("MONARCH"), "3" for "POISON 3"; nil when it isn't the piece's
function engineStatusMatch(mark, want)
  if mark == want then return "" end
  if mark:sub(1, #want + 1) == want .. " " then return mark:sub(#want + 2) end
  return nil
end
-- the object entry of piece p for seat `color` (its seat's own copy, or the one object)
function engineStatusObj(p, color)
  for _, e in ipairs(p.objs or {}) do if e.seat == nil or e.seat == color then return e end end
  return nil
end
-- every object the table moves, each piece's per seat and Day // Night, as one list (made once): { key (its name in
-- engineStatusShown), guids (Day // Night has one a state), fade, count, x / z (where it parks) }
function engineStatusList()
  if engineStatusItems == nil then
    engineStatusItems = {}
    for _, p in ipairs(type(ENGINE_STATUS_PIECES) == "table" and ENGINE_STATUS_PIECES or {}) do
      for _, e in ipairs(p.objs or {}) do
        engineStatusItems[#engineStatusItems + 1] = { key = e.g, guids = { e.g }, fade = p.fade, count = p.count, x = e.x, z = e.z }
      end
    end
    local d = ENGINE_DAY_NIGHT
    if type(d) == "table" then engineStatusItems[#engineStatusItems + 1] = { key = "day", guids = d.states, x = d.x, z = d.z } end
  end
  return engineStatusItems
end
function engineStatusObject(item)
  for _, g in ipairs(item.guids) do
    local o = getObjectFromGUID(g)
    if o ~= nil then return o end
  end
  return nil
end
-- an object's footprint { x, z } at scale 1, by GUID (nil when there is no such object)
function engineStatusFootprint(g, o)
  if engineStatusUnit[g] == nil then
    o = o or getObjectFromGUID(g)
    if o == nil then return nil end
    local b, s = o.getBoundsNormalized().size, o.getScale()
    engineStatusUnit[g] = { x = b.x / math.max(s.x, 0.01), z = b.z / math.max(s.z, 0.01) }
  end
  return engineStatusUnit[g]
end
-- parked: under the table at its own spot, locked, hidden as at opacity 0: invisible to every colour (what hides a
-- card) and, for a model or token, its tint's alpha 0; no count on it. Day // Night goes back to Day first, so the
-- saved table normally has Day on top (one swap, only when it is on Night)
function engineStatusPark(o, item)
  if item.key == "day" and o.getStateId() ~= 1 then o = o.setState(1) or o end
  o.setLock(true)
  o.setInvisibleTo(engineEveryone())
  if item.fade then local c = o.getColorTint() o.setColorTint({ c.r, c.g, c.b, 0 }) end
  o.clearButtons()
  o.setPosition({ item.x, ENGINE_STATUS_FIT.parkY, item.z })
  engineStatusShown[item.key] = nil
end
-- item's object put at w = { at, rotY, scale, count, state } (nil: parked), only when that differs from how it is
-- shown. From under the table it comes up at its spot while still hidden, then shows; from another mat it slides.
function engineStatusPut(o, item, w)
  local look = w and string.format("%.2f %.2f %.0f %.3f %s %s", w.at[1], w.at[3], w.rotY, w.scale[1], item.count and w.count or "", tostring(w.state))
  if engineStatusShown[item.key] == look then return end
  if w == nil then return engineStatusPark(o, item) end
  if w.state ~= nil and o.getStateId() ~= w.state then o = o.setState(w.state) or o end
  local wasOut = engineStatusShown[item.key] ~= nil
  o.setLock(true)
  o.setScale(w.scale)
  o.setRotation({ 0, w.rotY, 0 })
  if wasOut then o.setPositionSmooth(w.at, false, true) else o.setPosition(w.at) end
  if item.fade then local c = o.getColorTint() o.setColorTint({ c.r, c.g, c.b, 1 }) end
  o.setInvisibleTo({})
  if item.count then
    -- the count as the original token's script drew its 0: a shadow, then the number (labels only, no click area; its
    -- alphas 95 and 100 were percent, now 0..1 as TTS takes them, tests/test_table_colour_range.js)
    o.clearButtons()
    for _, b in ipairs({ { { -0.1, 0.1, 0.3 }, { 0.1, 0.1, 0.1, 0.95 } }, { { 0, 0.15, 0.2 }, { 0.9, 0.9, 0.9, 1 } } }) do
      o.createButton({ click_function = "engineNoop", function_owner = Global, label = w.count, position = b[1], rotation = { 0, 0, 0 },
        width = 0, height = 0, scale = { 1.5, 1.5, 1.5 }, font_size = 800, font_color = b[2], color = { 0, 0, 0, 0 }, tooltip = "" })
    end
  end
  engineStatusShown[item.key] = look
end
-- where seat pl's pieces go: down the corner strip of their mat, centred across it, under their last marks box, in
-- ENGINE_STATUS_PIECES' order; each scaled down to the strip's width if wider. Written into want[guid].
function engineStatusPlace(want, o, pl)
  local marks = {}
  for _, m in ipairs(pl.allMarks) do marks[#marks + 1] = tostring(m) end
  local boxes = engineMarksBoxes(marks)
  if #boxes == 0 then return end
  local fitIn, fit = ENGINE_MARKS_FIT, ENGINE_STATUS_FIT
  -- (the tracker's button frame, as the boxes are drawn: local z of the last box's bottom edge; the strip's middle in
  -- button x, from the boxes' inner edge to the widest box's outer edge)
  local bottom = fitIn.top - fitIn.gap / fitIn.perLocal
  for _, b in ipairs(boxes) do bottom = bottom + (b.height + fitIn.gap) / fitIn.perLocal end
  local sign = engineMarksOutward(o)
  if sign == 0 then sign = 1 end
  local cx = sign * (fitIn.max / 2 - fitIn.inner) / fitIn.perLocal
  local p0, s = o.getPosition(), o.getScale()
  local a = math.rad(o.getRotation().y or 0)
  local room = fitIn.max / fitIn.perLocal * s.x - 2 * fit.side
  local g = seatGeometry(pl.color)
  local rotY = (g and g.rotY or (o.getRotation().y or 0)) % 360
  local top = bottom + fit.gap / s.z -- (local z of the next piece's top edge)
  -- the seat's pieces at the strip's width, and the depth they take with their gaps (world units)
  local list, need = {}, 0
  for _, p in ipairs(ENGINE_STATUS_PIECES) do
    local count = nil -- (= nil: TTS reads a bare local in a for-in body as the looped table, tests/test_moonsharp_loop_locals.js)
    for _, m in ipairs(marks) do count = count or engineStatusMatch(m, p.mark) end
    local e = count and engineStatusObj(p, pl.color)
    local unit = e and want[e.g] == nil and engineStatusFootprint(e.g)
    if unit then
      local k = math.min(1, room / math.max(unit.x * p.scale[1], 0.01))
      list[#list + 1] = { e = e, p = p, k = k, depth = unit.z * p.scale[3] * k, count = count }
      need = need + unit.z * p.scale[3] * k + fit.gap
    end
  end
  -- (all of them down to what is left of the strip before the mat's near edge, `matHalf` past its centre along its
  -- forward axis, less `side`: every piece at once ran off the mat)
  if g ~= nil and #list > 0 then
    local edge = g.mat + g.fwd * fit.matHalf
    local left = ((edge.x - p0.x) * math.sin(a) + (edge.z - p0.z) * math.cos(a)) - top * s.z - fit.side
    local gaps = fit.gap * (#list - 1)
    if need - fit.gap > left and left > gaps then
      local f = (left - gaps) / (need - fit.gap - gaps)
      for _, x in ipairs(list) do x.k, x.depth = x.k * f, x.depth * f end
    end
  end
  for _, x in ipairs(list) do
    local p, k = x.p, x.k
    local bz = top + x.depth / 2 / s.z
    -- (button x is drawn on the reader's right, world (-cos ry, sin ry); local z at (sin ry, cos ry))
    want[x.e.g] = { at = { p0.x + s.x * cx * -math.cos(a) + s.z * bz * math.sin(a), p.y, p0.z + s.x * cx * math.sin(a) + s.z * bz * math.cos(a) },
      rotY = rotY, scale = { p.scale[1] * k, p.scale[2], p.scale[3] * k }, count = x.count }
    top = top + (x.depth + fit.gap) / s.z
  end
end
-- Day // Night's spot for the engine's day or night (state 1 day, state 2 night; TTS gives a card's other state its own
-- GUID, so either is the card): want.day, nothing when it is neither
function engineStatusDayPlace(want, day)
  local d = ENGINE_DAY_NIGHT
  local state = (day == "day" and 1) or (day == "night" and 2) or nil
  if type(d) ~= "table" or state == nil then return end
  local o = getObjectFromGUID(d.states[1]) or getObjectFromGUID(d.states[2])
  local unit = o and engineStatusFootprint(o.getGUID(), o)
  if unit == nil then return end
  local fit = ENGINE_STATUS_FIT.day
  local k = math.min(1, fit.width / math.max(unit.x * d.scale[1], 0.01))
  want.day = { at = { 0, d.y, -(fit.edge + fit.gap + unit.z * d.scale[3] * k / 2) }, rotY = fit.rotY, scale = { d.scale[1] * k, d.scale[2], d.scale[3] * k }, state = state }
end
-- From each board (updateTrackers, beside the marks boxes): every piece to its holder's mat, or parked. A piece only
-- one player can have (the monarch, the initiative) goes to the first row that has it. Each seat's placing and each
-- piece's move runs in its own pcall: one that fails leaves the others to move or park.
function engineStatusPieces(m)
  if not ENGINE_MODE or type(ENGINE_STATUS_PIECES) ~= "table" then return end
  local want = {}
  for _, pl in ipairs(m.players or {}) do
    local o = getObjectFromGUID(LIFE_TRACKERS[pl.color or ""] or "")
    if o ~= nil and type(pl.allMarks) == "table" then pcall(engineStatusPlace, want, o, pl) end
  end
  pcall(engineStatusDayPlace, want, m.day)
  for _, item in ipairs(engineStatusList()) do
    pcall(engineStatusPutItem, item, want[item.key])
  end
end
function engineStatusPutItem(item, w)
  local o = (w ~= nil or engineStatusShown[item.key] ~= nil) and engineStatusObject(item)
  if o then engineStatusPut(o, item, w) end
end
-- Every piece back under the table. mode nil: all of them; "unplaced": those no board put out (on load); "strays":
-- those, when above the table (every 2 s while no game runs). One pcall a piece, as for the board.
function engineStatusParkAll(mode)
  for _, item in ipairs(engineStatusList()) do pcall(engineStatusParkItem, item, mode) end
end
function engineStatusParkItem(item, mode)
  local o = not (mode ~= nil and engineStatusShown[item.key] ~= nil) and engineStatusObject(item)
  if o and (mode ~= "strays" or o.getPosition().y > ENGINE_STATUS_FIT.above) then engineStatusPark(o, item) end
end
Wait.frames(function() pcall(engineStatusParkAll, "unplaced") end, 20)
Wait.time(function()
  local t = engineTable ~= nil and engineTable() or nil
  if t == nil or t.gameOver then pcall(engineStatusParkAll, "strays") end
end, 2, -1)
-- true while a player's open question has its own glow on the object (it gives the base glow back afterwards)
function engineGlowOwned(o)
  for _, set in pairs(engineGlowing or {}) do if set[o] then return true end end
  return false
end
engineStatic = {} -- engine card id -> fixed details (name, pictures, type line, text) the bridge sent once

-- Updates list cards as { id, tapped, counters, ..., s = 1 }; their fixed details come from engineStatic.
-- the bridge shortens picture links (bridge.js shortUrl): "" is the default card back, "kf"/"kb" + uuid a klrmngr picture
function engineExpandUrl(u)
  if type(u) ~= "string" then return u end
  if u == "" then return ENGINE_BACK end
  local side, id = u:match("^k([fb])(%x%x%x%x%x%x%x%x%-[%x%-]+)$")
  if side == nil then return u end
  return "https://img.klrmngr.com/display/" .. (side == "f" and "front" or "back") .. "/" .. id:sub(1, 1) .. "/" .. id:sub(2, 2) .. "/" .. id .. ".webp"
end
function engineFaceKey(c) return tostring(c.f) .. "|" .. tostring(c.b) end
function engineStoreStatic(id, st)
  st.f, st.b, st.o2 = engineExpandUrl(st.f), engineExpandUrl(st.b), engineExpandUrl(st.o2)
  local old = engineStatic[id]
  if old ~= nil and old.tx ~= nil and st.tx == nil then st.tx = old.tx end
  engineStatic[id] = st
end

-- Token runs (the bridge's tokenRuns, docs/handoff/token-entries-report.md): tokens in a row of a battlefield that are
-- the same in everything the table reads come as the first one's entry with gi, the ids of the others ("engine-card-N"
-- ids in a row as { first N, how many }). They are laid out again as one entry each, copies of the first with their
-- own id, before anything reads the board, so every board draws as it did; the bridge sends no details for the others,
-- which take the first one's (the same table: a run is tokens alike in their details). The list itself when it holds
-- no run.
function engineExpandRuns(list)
  if not engineHasRuns(list) then return list end
  local out = {}
  for _, c in ipairs(list) do engineExpandRun(c, out) end
  return out
end
function engineHasRuns(list)
  for _, c in ipairs(list) do if c.gi ~= nil then return true end end
  return false
end
function engineExpandRun(c, out)
  out[#out + 1] = c
  local ids = c.gi
  c.gi = nil
  for _, v in ipairs(ids or {}) do engineExpandIds(c, v, out) end
end
function engineExpandIds(c, v, out)
  if type(v) ~= "table" then out[#out + 1] = engineCopyCard(c, v) return end
  for k = 0, (tonumber(v[2]) or 0) - 1 do out[#out + 1] = engineCopyCard(c, "engine-card-" .. tostring(math.floor(v[1] + k))) end
end
-- a copy of a run's first entry for another token of it: its own tables (nothing shares a list with the first)
function engineCopyCard(c, id)
  local d = engineDeepCopy(c)
  d.id = id
  engineStatic[id] = engineStatic[c.id]
  return d
end
function engineDeepCopy(v)
  if type(v) ~= "table" then return v end
  local d = {}
  for k, x in pairs(v) do d[k] = engineDeepCopy(x) end
  return d
end
-- a slim entry's fixed details, as sent before (s = 1), filled in
function engineFillStatic(c)
  if c == nil or c.s == nil then return end
  for k, v in pairs(engineStatic[c.id] or {}) do if c[k] == nil then c[k] = v end end
  c.s = nil
end

local function mergeStatic(m)
  if m == nil then return end
  -- the restore points the bridge left out because they didn't change (keepRewind): the last board's
  if m.keepRewind then m.rewind = lastTable and lastTable.rewind or nil m.keepRewind = nil end
  -- zones the bridge left out because they didn't change: reuse the last board's (already merged) lists
  for _, pl in ipairs(m.players or {}) do
    if pl.keep ~= nil then
      local prev = nil
      for _, q in ipairs((lastTable and lastTable.players) or {}) do if q.color == pl.color then prev = q end end
      for _, z in ipairs(pl.keep) do pl[z] = prev and prev[z] or {} end
      pl.keep = nil
    end
  end
  local fresh = {}
  for id, st in pairs(m.cards or {}) do engineStoreStatic(id, st) fresh[id] = true end
  m.cards = nil
  -- (a run of identical tokens came as one entry: one entry per token again, its others with the first one's details,
  -- engineExpandRuns)
  for _, pl in ipairs(m.players or {}) do
    if pl.battlefield ~= nil then pl.battlefield = engineExpandRuns(pl.battlefield) end
  end
  for _, pl in ipairs(m.players or {}) do
    -- ("playable" too: cards you may play from exile or a graveyard lay as card backs without it, playtest 2026-10-26;
    -- "revealed", the hand cards shown to everyone: engineRevealStrip; and "ctlHand", a controlled player's hand:
    -- engineCtlHands. The bridge's ZONE_KEYS, every list it slims)
    for _, z in ipairs({ "hand", "battlefield", "graveyard", "exile", "command", "playable", "revealed", "ctlHand" }) do
      for _, c in ipairs(pl[z] or {}) do
        if c.s ~= nil then
          local st = engineStatic[c.id] or {}
          for k, v in pairs(st) do if c[k] == nil then c[k] = v end end
          c.s = nil
        elseif fresh[c.id] and not c.fd then
          -- (details sent again for a card in a zone kept from the last board: a token's picture found after it was
          -- drawn as a card back never reached it, hp-12 re-test 2026-10-27. Never into a face-down card's nameless entry:
          -- a foretold card's face reaches its owner's playable row in the same board as its public stub in the exile)
          for k, v in pairs(engineStatic[c.id]) do c[k] = v end
        end
      end
    end
  end
  -- (the planes in play, Planechase: slimmed the same way, sent with every board)
  for _, c in ipairs(m.planes or {}) do
    if c.s ~= nil then
      for k, v in pairs(engineStatic[c.id] or {}) do if c[k] == nil then c[k] = v end end
      c.s = nil
    end
  end
  -- (and the schemes, Archenemy: engineSchemes)
  for _, c in ipairs(m.schemes or {}) do engineFillStatic(c) end
  if m.schemeNow ~= nil then engineFillStatic(m.schemeNow.card) end
end

-- Rules texts arrive after the cards (in small messages): store them, fill them into the current board and update
-- the hover text of cards already on the table.
function engineOnTexts(m)
  local t = m.texts or {}
  for id, tx in pairs(t) do
    if engineStatic[id] ~= nil then engineStatic[id].tx = tx end
  end
  for _, pl in ipairs((lastTable and lastTable.players) or {}) do
    for _, z in ipairs({ "hand", "battlefield", "graveyard", "exile", "command" }) do
      for _, c in ipairs(pl[z] or {}) do
        -- (never a face-down card's public stub: the text came for the one seat that may look, its playable row)
        if t[c.id] ~= nil and c.n ~= nil and not c.fd then
          c.tx = t[c.id]
          local o = engineObjs[c.id]
          if o ~= nil and not o.isDestroyed() then o.setDescription(description(c)) end
        end
      end
    end
  end
  -- (and the schemes', Archenemy: engineSchemes)
  for _, c in ipairs((lastTable and lastTable.schemes) or {}) do engineTextInto(c, t) end
  if lastTable ~= nil and lastTable.schemeNow ~= nil then engineTextInto(lastTable.schemeNow.card, t) end
end
-- a rules text that arrived into a card of the current board, and its object's hover
function engineTextInto(c, t)
  if c == nil or t[c.id] == nil or c.n == nil or c.fd then return end
  c.tx = t[c.id]
  local o = engineObjs[c.id]
  if o ~= nil and not o.isDestroyed() then o.setDescription(description(c)) end
end

-- An option's words on its own card (its buttons, its menu): the ability alone. The bridge sends it as "ab"; for an
-- older message the card's name in front of the label is cut off (structural review 2026-10-27: this was done twice).
function engineAbilityText(o)
  if o.ab ~= nil then return tostring(o.ab) end
  local label = tostring(o.label or "")
  local own = tostring((engineStatic[o.cardId] or {}).n or "")
  if own ~= "" and label:sub(1, #own + 2) == own .. ": " then label = label:sub(#own + 3) end
  return (label:gsub("^Activate [^:]*: ", ""))
end
-- A question that wants exactly one pick: the click answers it (engineConfirmIfComplete), so the corner counts instead
-- of offering Done and the instruction says so. One rule for the table, the row's pictures and its buttons (structural
-- review 2026-10-27). A pick of 2 or more keeps Done: the second click answering made a misclick final (suite review).
function engineExactPick(p)
  return p ~= nil and p.min == p.max and tonumber(p.max) == 1
end
-- Cuts text to at most n bytes without splitting a character: Lua counts bytes, and a cut in the middle of "—" or "…"
-- left a broken character (and crashed the headless test table's JSON, 2026-10-22). A character the cut would split
-- is left out whole.
function engineCut(text, n)
  text = tostring(text or "")
  if #text <= n then return text end
  local cut = text:sub(1, n)
  local i = #cut
  while i > 0 and cut:byte(i) >= 128 and cut:byte(i) < 192 do i = i - 1 end -- back to the last character's first byte
  if i > 0 then
    local b = cut:byte(i)
    local need = (b >= 240 and 4) or (b >= 224 and 3) or (b >= 192 and 2) or 1
    if #cut - i + 1 < need then cut = cut:sub(1, i - 1) end
  end
  return cut
end
-- A corner button's long words on two lines of at most `per` characters, broken between words (a word longer than a
-- line is cut there), the second line cut with "…" past `per` (engineUpdateCorner). The corner's big button is 280 px
-- wide: 26 px bold holds 22 characters a line, 17 px bold two lines of 26; the small one 18 px holds 30, 14 px two of 34.
ENGINE_CORNER_WRAP = { big = 26, bigFont = "17", small = 34, smallFont = "14" }
function engineCornerWrap(label, per)
  label = tostring(label or "")
  if #label <= per then return label end
  local first, rest = "", ""
  for w in label:gmatch("%S+") do
    if rest == "" and (first == "" or #first + 1 + #w <= per) then first = first == "" and w or (first .. " " .. w)
    else rest = rest == "" and w or (rest .. " " .. w) end
  end
  if #first > per then
    local head = engineCut(first, per)
    rest = first:sub(#head + 1) .. (rest ~= "" and (" " .. rest) or "")
    first = head
  end
  if #rest > per then
    -- (at the last whole word when one ends past half the line)
    local cut, at, sp = engineCut(rest, per - 1), 1, nil
    while true do
      local s = string.find(cut, " ", at, true)
      if s == nil then break end
      sp, at = s, s + 1
    end
    if sp ~= nil and sp > per / 2 then cut = string.sub(cut, 1, sp - 1) end
    rest = cut .. "…"
  end
  return rest == "" and first or (first .. "\n" .. rest)
end
-- A corner button's label as it is drawn: as it is up to `one` characters (the usual font), else wrapped to `per` a line
-- (engineCornerWrap), and whether it is the long kind, at the smaller font with the whole label in its tooltip. A label
-- of a few characters past `one` still fits on one line at the smaller font, so it is the long kind unwrapped (at the
-- usual font it ran past the button's edge)
function engineCornerText(label, one, per)
  if label == nil or #label <= one then return label, false end
  return engineCornerWrap(label, per), true
end
-- A card picture the screen UI can draw, for every player. TTS's screen UI can't draw .webp, and Scryfall's CDN refuses
-- TTS's downloader by its user-agent (HTTP 400): both left pictures white. The bridge's own route on this PC reached
-- only the host: the other players saw grey tiles with names (playtest 2026-10-23). wsrv.nl, a public image proxy,
-- fetches Scryfall's jpg for every player's TTS. Any other picture (the card back, a custom image) is used as it is.
-- A panel picture: the card back first, then the card. A picture that loads slowly, or not at all, left the previous
-- card's picture showing under the new card's name (playtest 2026-10-26: "Sacrifice Evolving Wilds?" showed Uro, Chord's
-- question showed Tenacious Underdog). The back shows until the new one arrives.
-- TTS draws whichever download ends last, not the newest set: a picture asked for moments earlier and still loading
-- (the AI's Relentless Rats) replaced the next one (Consuming Sepulcher's trigger) when it arrived. The wanted picture
-- is set again after such a load can have ended; the same link set again is drawn at once (hp-12 re-test 2026-10-27).
engineImgWant = {} -- UI element id -> the picture it should show
function engineSetImage(id, url)
  if engineImgWant[id] == url then return end
  engineImgWant[id] = url
  engineUI.setAttribute(id, "image", engineUiImage(ENGINE_BACK))
  local function again() if engineImgWant[id] == url then engineUI.setAttribute(id, "image", url) end end
  Wait.frames(again, 2)
  Wait.time(again, 3)
  Wait.time(again, 8)
end
function engineUiImage(u)
  u = engineExpandUrl(u) or ENGINE_BACK
  return (u:gsub("^https://img%.klrmngr%.com/display/(%a+)/(%x)/(%x)/([%x%-]+)%.webp$", "https://wsrv.nl/?url=cards.scryfall.io/normal/%1/%2/%3/%4.jpg"))
end

-- Shows the newest spell or ability put on the stack (once per stack item), for 8.5 seconds.
local popSeen = {}
local popToken = 0
popShown = nil -- { id, at, token } of the stack item the pop-up shows
-- Its X closes it for that player only (TTS shows a UI element to the colours in its "visibility"); the next card
-- that pops up shows to everyone again.
enginePopClosed = {}
do
  local POP_COLOURS = ENGINE_SEATS
  local function popVisibility()
    local v = {}
    for _, c in ipairs(POP_COLOURS) do if not enginePopClosed[c] and not engineEffectsOff[c] then v[#v + 1] = c end end
    -- (an empty list would show it to everyone)
    if #v == 0 then engineUI.setAttribute("eng_pop", "active", "false") else engineUI.setAttribute("eng_pop", "visibility", table.concat(v, "|")) end
  end
  local popXFlip = false
  function enginePopOpen()
    enginePopClosed = {}
    popVisibility()
    engineUI.setAttribute("eng_pop", "active", "true")
    -- (showing a button again draws its label dark unless its text colour changes: see nextWhite)
    popXFlip = not popXFlip
    engineUI.setAttribute("eng_pop_x", "textColor", popXFlip and "#FFFFFF" or "#FEFEFE")
  end
  function enginePopRefresh() popVisibility() end
  function onMtgPopClose(player)
    enginePopClosed[player.color] = true
    popVisibility()
  end
end

-- ───────── M5: target, attack and block lines (Arena draws these; on a 4-player table "at whom?" matters more) ─────────
-- One arc per target of a stack item (cyan, from the spell on the stack or an ability's source card to the card, the
-- player's life counter or the other spell), per attacker (red-pink, to the player's life counter or the planeswalker
-- / battle) and per block (gold, blocker to attacker). Global vector lines are shared with what players draw by
-- hand: ours are told apart by their exact thickness and only ours are replaced.
-- Planned attacks (the user 2026-11-16: "targeting lines ... to show who you're targeting before attacks"): while the
-- turn player answers the attack question, each attacker picked so far is drawn (solid, as a block line), in a light shade of their seat
-- colour, to whom it will attack (enginePlannedAttacks); the declared board's attack lines replace them.
-- (Live check 1: the planned line was too thin and faint to see, 0.12 wide, halfway to white, on a low arc under the
-- cards; now as wide as a target line, a quarter towards white, on a target line's arc, ten dashes. And from White to
-- Red on the 4-player table it ran over White's own life counter, the two counters 7 apart at the middle; it bent
-- around that counter until the user 2026-11-19: "i want [it] the same as the blocker lines": a solid line on a block
-- line's low arc, as thin, still in the seat's shade. The bend was deleted 2026-11-24, the user: delete it.)
do -- (its own scope, as the setup buttons below: the main chunk is at standard Lua's 200-locals limit)
local LINE_STYLE = { target = { color = {0.35, 0.85, 1}, thickness = 0.3001 }, attack = { color = {1, 0.32, 0.4}, thickness = 0.2201 },
  block = { color = {1, 0.8, 0.25}, thickness = 0.1601 }, planned = { color = {1, 0.75, 0.8}, thickness = 0.1651 } }
-- TTS's seat colours, for the planned lines (mixed halfway to white when drawn, so they read lighter than a declared line)
local SEAT_RGB = { White = {1, 1, 1}, Brown = {0.44, 0.23, 0.09}, Red = {0.86, 0.1, 0.09}, Orange = {0.96, 0.39, 0.11},
  Yellow = {0.9, 0.9, 0.17}, Green = {0.19, 0.7, 0.17}, Teal = {0.13, 0.69, 0.61}, Blue = {0.12, 0.53, 1},
  Purple = {0.63, 0.13, 0.94}, Pink = {0.96, 0.44, 0.81} }
local plannedStyles = {} -- seat colour -> its planned style (made once)
local function plannedStyle(color)
  if plannedStyles[color] == nil then
    local rgb = SEAT_RGB[tostring(color)]
    plannedStyles[color] = rgb == nil and LINE_STYLE.planned or
      { color = { (1 + 3 * rgb[1]) / 4, (1 + 3 * rgb[2]) / 4, (1 + 3 * rgb[3]) / 4 }, thickness = LINE_STYLE.planned.thickness }
  end
  return plannedStyles[color]
end
local linesSig = ""
local function isOurLine(l)
  for _, st in pairs(LINE_STYLE) do if math.abs((tonumber(l.thickness) or 0) - st.thickness) < 0.00005 then return true end end
  return false
end
function engineIsAttackLine(l) return math.abs((tonumber(l.thickness) or 0) - LINE_STYLE.attack.thickness) < 0.00005 end
local function lifeSpot(color)
  local o = LIFE_TRACKERS[color] and getObjectFromGUID(LIFE_TRACKERS[color])
  if o ~= nil then return o.getPosition() end
  local g = seatGeometry(color)
  return g and g.mat or nil
end
-- Where a player is aimed at: their life counter, the heart clicked to attack or target them. Attack lines, spell/ability
-- target lines, the attack lunge and a burst at a player. (It was the back centre of their board, behind the land row,
-- 2026-10-22; with the land row moved down the mat that spot was its bottom edge, and Craw Wurm's line at White read
-- as aimed at White's lands, live game 2026-11-11.)
local function playerSpot(color)
  return lifeSpot(color)
end
enginePlayerSpot = playerSpot -- (the table effects' burst for damage to a player lands here too)
local function cardSpot(id)
  if enginePlanned[id] ~= nil then return enginePlanned[id] end -- where it is going (it may still be moving)
  local o = engineObjs[id]
  if o ~= nil and not o.isDestroyed() then return o.getPosition() end
  -- (a token drawn in a stack: the stack's card)
  local rep = engineGroupOf[id]
  if rep ~= nil and rep ~= id then return cardSpot(rep) end
  return nil
end
-- a raised arc from a to b, 11 points
local function arc(a, b, lift)
  local d = math.sqrt((b.x - a.x) ^ 2 + (b.z - a.z) ^ 2)
  local h = lift or (0.5 + d * 0.12)
  local pts = {}
  for i = 0, 10 do
    local t = i / 10
    pts[#pts + 1] = { a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t + 0.3 + 4 * h * t * (1 - t), a.z + (b.z - a.z) * t }
  end
  return pts
end
-- Attack lunge (the player, 2026-10-22, as in Arena): when combat damage is dealt, each attacking card swings all of
-- the way into what it hits (its blocker, the planeswalker or battle, or the back centre of the defending player's
-- board, Arena's player portrait) and back.
-- Plain object movement, no AssetBundle. The attackers and their blockers are remembered from the combat steps
-- before damage (the damage board may already have them gone); one lunge per combat. A creature that died in the
-- damage is gone from the table before it could swing (its graveyard flash shows instead).
engineAnimUntil = {} -- engine card id -> os.clock() until which place() leaves it alone
local lunge = { atk = {}, turn = nil, done = nil }
local DAMAGE_STEPS = { combatFirstStrikeDamage = true, combatDamage = true, combatEnd = true }
-- Arena's swing (reference video hOY2wZcuMJk 12:11): a wind-up (the card lifts and pulls back a little), the hit (it
-- lands right on its target, overlapping it), then back to its spot
-- Several attackers swing one after another, each swing quick (2026-10-24: "make the multi hit attack one at a time
-- but make it faster per hit"; before that they all swung at once, first fast, then at half speed): LUNGE_STEP apart,
-- each one LUNGE_WIND into its wind-up and back home LUNGE_OUT after it starts.
local LUNGE_REACH, LUNGE_LIFT, LUNGE_BACK, LUNGE_WIND, LUNGE_OUT, LUNGE_STEP = 0.92, 0.9, 0.8, 0.15, 0.45, 0.6
function engineCombatLunge(m)
  if m == nil then lunge.atk, lunge.turn, lunge.done = {}, nil, nil return end
  local turn = tostring(m.turn)
  local atk = {}
  for _, pl in ipairs(m.players or {}) do
    for _, c in ipairs(pl.battlefield or {}) do if c.atk then atk[c.id] = { atkT = c.atkT } end end
  end
  for _, pl in ipairs(m.players or {}) do
    for _, c in ipairs(pl.battlefield or {}) do
      for _, a in ipairs(c.blkOf or {}) do if atk[a] ~= nil and atk[a].blocker == nil then atk[a].blocker = c.id end end
    end
  end
  -- (new attackers = a new combat: done is cleared, or an extra combat phase in the same turn never swung, 2026-11-27)
  if next(atk) ~= nil and not DAMAGE_STEPS[tostring(m.step)] then lunge.atk, lunge.turn, lunge.done = atk, turn, nil end
  if not DAMAGE_STEPS[tostring(m.step)] or lunge.turn ~= turn or lunge.done == turn then return 0 end
  lunge.done = turn
  -- (when each swing lands, os.clock(): its target's id or colour, and a blocked attacker's own id; the table effects
  -- time their impacts with it, for this board only)
  engineLungeHits = { board = m }
  local n = 0
  local order = {}
  for id in pairs(lunge.atk) do order[#order + 1] = id end
  table.sort(order)
  for _, id in ipairs(order) do
    local a = lunge.atk[id]
    local o = engineObjs[id]
    local to = (a.blocker and cardSpot(a.blocker)) or (a.atkT ~= nil and (LIFE_TRACKERS[a.atkT] ~= nil and playerSpot(a.atkT) or cardSpot(a.atkT))) or nil
    if o ~= nil and not o.isDestroyed() and to ~= nil then
      local from = enginePlanned[id] or o.getPosition()
      local dx, dz = to.x - from.x, to.z - from.z
      local len = math.max(0.001, math.sqrt(dx * dx + dz * dz))
      local wind = Vector(from.x - dx / len * LUNGE_BACK, from.y + LUNGE_LIFT, from.z - dz / len * LUNGE_BACK)
      local hit = Vector(from.x + dx * LUNGE_REACH, from.y + LUNGE_LIFT, from.z + dz * LUNGE_REACH)
      local at = n * LUNGE_STEP
      engineAnimUntil[id] = os.clock() + at + LUNGE_OUT + 0.6
      local hitAt, tgt = os.clock() + at + LUNGE_WIND, a.blocker or a.atkT
      if engineLungeHits[tgt] == nil or hitAt < engineLungeHits[tgt] then engineLungeHits[tgt] = hitAt end
      if a.blocker ~= nil and (engineLungeHits[id] == nil or hitAt < engineLungeHits[id]) then engineLungeHits[id] = hitAt end
      local go = function(to2) if o ~= nil and not o.isDestroyed() then o.setPositionSmooth(to2, false, true) end end
      if at > 0 then Wait.time(function() go(wind) end, at) else go(wind) end
      Wait.time(function() go(hit) end, at + LUNGE_WIND)
      Wait.time(function() go(enginePlanned[id] or from) end, at + LUNGE_OUT)
      n = n + 1
    end
  end
  return n
end
-- The attacks the turn player (or their partner, in a shared turn) has planned but not declared: the open attack
-- question's picks with a target ("attacker|target"; "attacker|?" waits for "whom?", "__allattack" has no "|"),
-- an answered one's picks held until the next board (engineCombatHeld), and the plan the bridge puts on the steps after
-- it ("whom?", the attack tax: p.plan, ids of the same form, with token stacks already split per player). A player's
-- engine id is turned into their colour. { { attacker id, target colour or card id, the planner's colour }, ... }
function enginePlannedAttacks(m)
  local out = {}
  if m == nil then return out end
  local colorOf = {}
  for _, pl in ipairs(m.players or {}) do if pl.slot ~= nil then colorOf[tostring(pl.slot)] = pl.color end end
  local function turnSide(color) return color == m.active or engineTurnPartners(m, m.active, color) end
  local function add(color, ids)
    for _, oid in ipairs(ids or {}) do
      local s = tostring(oid)
      local bar = s:find("|", 1, true)
      if bar ~= nil and s:sub(bar + 1) ~= "?" then
        out[#out + 1] = { s:sub(1, bar - 1), colorOf[s:sub(bar + 1)] or s:sub(bar + 1), color }
      end
    end
  end
  -- (a seat answering for another player, Mindslaver: the question is for p.forColor, whose turn it is)
  for color, p in pairs(enginePrompts or {}) do
    local who = p.forColor or color
    if not turnSide(who) then -- (another player's question: nothing planned to show)
    elseif p.plan ~= nil then add(who, p.plan)
    elseif enginePromptKind ~= nil and enginePromptKind(p) == "attack" then
      add(who, engineOpenPicks(color, p))
    end
  end
  for color, h in pairs(engineCombatHeld or {}) do if h.kind == "attack" and turnSide(color) then add(color, h.ids) end end
  return out
end
function engineDrawLines(m, stackSpot)
  if m ~= nil and m.gameOver then m = nil end -- (the game is over: no attack or target lines stay on the table)
  local ours = {}
  local drawn = {} -- (one line per pair of spots: twenty tokens in one stack attacking one player are one line)
  -- (every line is solid on arc())
  local function add(a, b, style, lift)
    if a == nil or b == nil then return end
    local key = string.format("%.2f,%.2f,%.2f,%.2f,%.4f", a.x, a.z, b.x, b.z, style.thickness)
    if drawn[key] then return end
    drawn[key] = true
    ours[#ours + 1] = { points = arc(a, b, lift), color = style.color, thickness = style.thickness }
  end
  if m ~= nil then
    engineLinesSpot = stackSpot -- (for the block lines a question's clicks draw: engineQuestionBlocks)
    -- the blocks picked in an open blockers question, and an answered one's until the next board (token stacks spec:
    -- "a block shows only a blue outline on the blocker: there is no line to the attacker it blocks")
    for _, pair in ipairs(engineQuestionBlocks ~= nil and engineQuestionBlocks() or {}) do add(cardSpot(pair[1]), cardSpot(pair[2]), LINE_STYLE.block, 0.3) end
    for _, s in ipairs(m.stack or {}) do
      for _, t in ipairs(s.tg or {}) do
        local to = nil
        if t.k == "p" then to = playerSpot(t.c) elseif t.k == "s" then to = stackSpot and stackSpot[t.id] else to = cardSpot(t.id) end
        add(stackSpot and stackSpot[s.id], to, LINE_STYLE.target)
      end
    end
    for _, pl in ipairs(m.players or {}) do
      for _, c in ipairs(pl.battlefield or {}) do
        if c.atk and c.atkT ~= nil then
          add(cardSpot(c.id), LIFE_TRACKERS[c.atkT] ~= nil and playerSpot(c.atkT) or cardSpot(c.atkT), LINE_STYLE.attack, 0.5)
        end
        for _, a in ipairs(c.blkOf or {}) do add(cardSpot(c.id), cardSpot(a), LINE_STYLE.block, 0.3) end
      end
    end
    -- the turn player's planned attacks (gone with their question and its held picks, so by the board that has them
    -- attacking; a token stack split among players is one stack, and one line, per player: engineCombatSubs reads the
    -- same plan)
    for _, pa in ipairs(enginePlannedAttacks(m)) do
      add(cardSpot(pa[1]), LIFE_TRACKERS[pa[2]] ~= nil and playerSpot(pa[2]) or cardSpot(pa[2]), plannedStyle(pa[3]), 0.3)
    end
  end
  -- only when they changed (setVectorLines redraws for everyone and goes into the save)
  local parts = {}
  for _, l in ipairs(ours) do
    local a, b = l.points[1], l.points[#l.points]
    parts[#parts + 1] = string.format("%.4f:%.1f,%.1f,%.1f,%.1f", l.thickness, a[1], a[3], b[1], b[3])
  end
  local sig = table.concat(parts, ";")
  if sig == linesSig then return end
  linesSig = sig
  local keep = {}
  for _, l in ipairs(Global.getVectorLines() or {}) do if not isOurLine(l) then keep[#keep + 1] = l end end
  for _, l in ipairs(ours) do keep[#keep + 1] = l end
  Global.setVectorLines(keep)
end
end
-- A stack item's name, a run of one trigger counted (the bridge's stackGroups: x): "Soul Warden ×18"
function engineStackLabel(st) return tostring(st.n) .. ((tonumber(st.x) or 1) > 1 and (" ×" .. st.x) or "") end
-- "A, B, C" up to n names (ENGINE_FEW_NAMES), else the first n then " ... and N more" (the bridge's fewNames; stress
-- catalog #3, #11)
ENGINE_FEW_NAMES = 8
function engineFewNames(list, n)
  n = n or ENGINE_FEW_NAMES
  if #list <= n then return table.concat(list, ", ") end
  local first = {}
  for k = 1, n do first[k] = list[k] end
  return table.concat(first, ", ") .. " ... and " .. (#list - n) .. " more"
end
-- The stack on the table, at most ENGINE_STACK_SHOW objects a caster (stress catalog #3): 300 storm copies were 300
-- objects strung out to x 435, far off the caster's mat. Past that, the caster's bottom items fold into one "+N more"
-- card at their first spot, and the top ENGINE_STACK_SHOW (the ones that resolve first) take the spots after it, so a
-- caster's stack never reaches past spot ENGINE_STACK_SHOW + 1. stack: the board's list, bottom first (its last item
-- is the top). Returns { spot = item index -> its spot (1, 2, ...: the caster's count as before up to the cap),
-- folded = item index -> true, more = caster -> { n = how many folded, names = their labels, top first } }.
ENGINE_STACK_SHOW = 8
function engineStackFold(stack)
  local total, seenN, out = {}, {}, { spot = {}, folded = {}, more = {} }
  for _, s in ipairs(stack) do local who = s.ctl or "?" total[who] = (total[who] or 0) + 1 end
  for i, s in ipairs(stack) do
    local who = s.ctl or "?"
    local under = math.max(0, total[who] - ENGINE_STACK_SHOW)
    seenN[who] = (seenN[who] or 0) + 1
    if seenN[who] <= under then
      out.folded[i], out.spot[i] = true, 1
      out.more[who] = out.more[who] or { n = 0, names = {} }
      out.more[who].n = out.more[who].n + 1
      table.insert(out.more[who].names, 1, engineStackLabel(s))
    else out.spot[i] = seenN[who] - under + (under > 0 and 1 or 0) end
  end
  return out
end
function enginePopups(m)
  local newest
  local now = {}
  for _, st in ipairs(m.stack or {}) do
    now[st.id] = true
    if not popSeen[st.id] then newest = st end
  end
  popSeen = now
  -- (a run of one trigger is one pop-up, "Soul Warden ×18 - White" (the bridge's stackGroups, x its count); the one
  -- showing says its new count when its run grows or resolves, with no new pop-up)
  local function named(st) return engineStackLabel(st) .. (st.ctl and (" - " .. tostring(st.ctl)) or "") end
  if newest == nil and popShown ~= nil then
    for _, st in ipairs(m.stack or {}) do
      if st.id == popShown.id and named(st) ~= popShown.who then popShown.who = named(st) engineUI.setValue("eng_pop_who", popShown.who) end
    end
  end
  if newest == nil or not panelReadyForPopup() then return end
  local stc = newest.src and not newest.fd and engineStatic[newest.src] or nil -- (face down: the stack's own words only)
  local img = engineUiImage(newest.f or (stc and stc.f) or ENGINE_BACK)
  -- the engine starts with "Ponder (18) - ": cut up to the first "(n) - " near the start ("^.-" on a long text made
  -- MoonSharp fail with "pattern too complex", which also stopped the rest of that table update)
  local text = tostring(newest.tx or "")
  local _, cut = text:sub(1, 120):find("%(%d+%) %- ")
  if cut ~= nil then text = text:sub(cut + 1) end
  engineSetImage("eng_pop_img", img)
  engineUI.setValue("eng_pop_who", named(newest))
  engineUI.setValue("eng_pop_text", engineCut(text, 260))
  enginePopOpen()
  popToken = popToken + 1
  popShown = { id = newest.id, at = os.clock(), token = popToken, who = named(newest) }
end
-- The pop-up stays while what it shows is on the stack (Arena keeps the stack in view), at least POP_MIN seconds so
-- a quick resolve can still be read. Called with every board update, after enginePopups.
POP_MIN = 2.5
function enginePopupsClose(m)
  local shown = popShown
  if shown == nil then return end
  for _, st in ipairs(m.stack or {}) do if st.id == shown.id then return end end
  popShown = nil
  local left = POP_MIN - (os.clock() - shown.at)
  local hide = function() if popToken == shown.token then engineUI.setAttribute("eng_pop", "active", "false") end end
  if left > 0 then Wait.time(hide, left) else hide() end
end

-- ───────── M5 (2026-10-22): knock-outs, VICTORY / DEFEAT, deaths, countered spells ─────────
-- With the table's own UI and highlights (no AssetBundle yet; docs/m5-plan.md). Called with every board update after
-- the pop-ups. Short, never in the way, Arena's colours: violet for death, red for knocked out / countered, gold for
-- victory. "mtg effects off" turns a player's big banners off (engineEffectsOff); world highlights are for everyone.
engineEffectsOff = {}
do
  -- (step 4, the table effects, docs/m5-effects-design.md: seven panels of Object UI on a life counter, moved to where
  -- something happened and switched on and off; nothing is spawned. UNIT, AX, AY, ROT0, LIFT and CARD are to be
  -- calibrated on the real table with engineFxTest; AX = 1 was measured on the real table 2026-11-06 (with -1 an
  -- effect at Red's seat drew on White's mat), the rest looked right there. SHOW = true plays the Grow / FadeOut tweens with UI.show, which
  -- ignores visibility: then "mtg effects off" can't hide them from one player.)
  local FX = { prev = nil, dimmed = {}, VIOLET = { 0.62, 0.25, 0.95 }, OUT = { 0.38, 0.38, 0.42 },
    slotUntil = {}, slotOn = {}, slotText = {}, gen = 0, built = false, jumpNext = false, sndAt = {}, sndLast = -100,
    UNIT = 100, AX = 1, AY = 1, ROT0 = 180, LIFT = 0.7, CARD = 2.2, SHOW = false, SLOTS = 6, PER_BOARD = 6, MAX_RINGS = 4, MAX_HITS = 4,
    COLOURS = ENGINE_SEATS,
    SOUND_OF = { knockout = "knockout", death = "death", wave = "death", player = "playerhit", damage = "damage", counter = "counter", countered = "countered" },
    WIPE = 3, BURST_MAX = 8, BIG_HIT = 5 }
  local TRACK = LIFE_TRACKERS
  -- the carrier of the effect panels: White's life counter, else the first other one there is (clockwise)
  function FX.carrier()
    for _, c in ipairs(TABLE_PROFILE.seats) do
      local o = getObjectFromGUID(TRACK[c] or "")
      if o ~= nil and not o.isDestroyed() then return o end
    end
    return nil
  end
  -- pictures only once all three links are set (engineFxArt); until then a coloured "●" stands in
  function FX.hasArt()
    local a = engineFxArt or {}
    for _, k in ipairs({ "burst", "smoke", "ring" }) do if type(a[k]) ~= "string" or a[k] == "" then return false end end
    return true
  end
  function FX.slotXml(id, art)
    local pic = art and ('<Image id="' .. id .. '_img" image="fx_burst" color="#FFFFFFE6" preserveAspect="true" raycastTarget="false"/>')
      or ('<Text id="' .. id .. '_img" fontSize="200" color="#FFFFFFE6" alignment="MiddleCenter" raycastTarget="false">●</Text>')
    return '<Panel id="' .. id .. '" active="false" raycastTarget="false" width="220" height="220" position="0 0 -70" showAnimation="Grow" hideAnimation="FadeOut" animationDuration="0.15">'
      .. pic .. '<Text id="' .. id .. '_txt" fontSize="90" fontStyle="Bold" color="#FFFFFF" outline="#000000C0" outlineSize="3 -3" alignment="MiddleCenter" raycastTarget="false"> </Text></Panel>'
  end
  -- once per game at most (the first board): the pool goes on the carrier unless it is already there (it stays in
  -- the save, inactive). A marker panel says which kind of pool it is, so setting the picture links rebuilds it once.
  -- FX.built is set only once the rigs were looked for and the pool is in place: anything raising before that leaves
  -- it unset, so the next board tries again instead of running with no pool (a bundle spawn that fails doesn't raise:
  -- FX.spawnBundle catches it and the effects use the pool's slots).
  function FX.build()
    FX.findRigs() -- (the effect bundle's rigs: once a game too)
    local o = FX.carrier()
    FX.car = o
    if o == nil then FX.built = true return end
    local art = FX.hasArt()
    FX.art = art
    local want = art and "eng_fx_pool_art" or "eng_fx_pool_dots"
    local xml = tostring(o.UI.getXml() or "")
    if xml:find('id="' .. want .. '"', 1, true) then FX.built = true return end
    -- (an older pool goes: everything from its marker on is ours; a pool without a marker means the XML is all ours)
    local cut = xml:find('<Panel id="eng_fx_pool_', 1, true)
    if cut ~= nil then xml = xml:sub(1, cut - 1) elseif xml:find("eng_fx_", 1, true) then xml = "" end
    local parts = { xml, '<Panel id="' .. want .. '" active="false" raycastTarget="false"></Panel>' }
    for i = 1, FX.SLOTS do parts[#parts + 1] = FX.slotXml("eng_fx_" .. i, art) end
    parts[#parts + 1] = FX.slotXml("eng_fx_ko", art)
    if art then
      local a = engineFxArt
      pcall(o.UI.setCustomAssets, { { name = "fx_burst", url = a.burst }, { name = "fx_smoke", url = a.smoke }, { name = "fx_ring", url = a.ring } })
    end
    o.UI.setXml(table.concat(parts))
    FX.slotOn, FX.slotText = {}, {}
    FX.built = true
  end
  -- who sees the panels: every colour but those who turned their effects off (an empty list would mean everyone)
  function FX.viewers()
    local v = {}
    for _, c in ipairs(FX.COLOURS) do if not engineEffectsOff[c] then v[#v + 1] = c end end
    return v
  end
  -- anything to show at all: the host's table animations on and a seated player with effects on
  function FX.visualsOn()
    if engineAnimOff then return false end
    for _, c in ipairs(getSeatedPlayers()) do if not engineEffectsOff[c] then return true end end
    return false
  end
  function FX.toggle(id, on)
    local o = FX.car
    FX.slotOn[id] = on or nil
    if o == nil or o.isDestroyed() then return end
    if FX.SHOW then if on then o.UI.show(id) else o.UI.hide(id) end
    else o.UI.setAttribute(id, "active", on and "true" or "false") end
  end
  -- one picture of an effect: which one, its colour and its size in card widths (one UI call). (The "●" stand-in's
  -- font stays inside its box: TTS draws no text taller than its box, and at 1.3x the dot never showed, 2026-11-06.)
  function FX.pic(id, ph, s)
    local w, h = math.floor(ph.size * FX.CARD * FX.UNIT / s.x), math.floor(ph.size * FX.CARD * FX.UNIT / s.z)
    if FX.art then FX.car.UI.setAttributes(id .. "_img", { image = "fx_" .. ph.img, color = ph.col, width = w, height = h })
    else FX.car.UI.setAttributes(id .. "_img", { color = ph.col, fontSize = math.floor(math.min(w, h) * 0.85), width = w, height = h }) end
  end
  -- one effect in one slot, `delay` seconds from now. e: { spot, seat, phases = { { t, img, col, size }, ... }, stop,
  -- text, textCol }. The panel is moved, sized and shown in one call; each later picture is one call; off is one.
  function FX.start(id, e, delay)
    local o, gen = FX.car, FX.gen
    local s = o.getScale()
    local big = 0
    for _, ph in ipairs(e.phases) do big = math.max(big, ph.size) end
    local function step(k)
      if FX.gen ~= gen or o.isDestroyed() then return end
      if k > 1 then FX.pic(id, e.phases[k], s) return end
      local l = o.positionToLocal(e.spot)
      local g = e.seat and seatGeometry(e.seat)
      local attrs = { position = string.format("%.0f %.0f %.0f", FX.AX * l.x * FX.UNIT, FX.AY * l.z * FX.UNIT, -FX.LIFT * FX.UNIT / s.y),
        width = math.floor(big * FX.CARD * FX.UNIT / s.x), height = math.floor(big * FX.CARD * FX.UNIT / s.z),
        rotation = string.format("0 0 %.0f", FX.ROT0 + (g and g.rotY or 0) - o.getRotation().y),
        visibility = table.concat(FX.viewers(), "|") } -- (read now: a player who turned effects off since is left out)
      if not FX.SHOW then attrs.active = "true" end
      o.UI.setAttributes(id, attrs)
      local txt, col = e.text or " ", e.textCol or "#FFFFFF"
      if FX.slotText[id] ~= txt .. col then FX.slotText[id] = txt .. col o.UI.setAttributes(id .. "_txt", { text = txt, color = col }) end
      FX.pic(id, e.phases[1], s)
      if FX.SHOW then o.UI.show(id) end
      FX.slotOn[id] = true
    end
    for k, ph in ipairs(e.phases) do
      if delay + ph.t <= 0 then step(k) else Wait.time(function() step(k) end, delay + ph.t) end
    end
    Wait.time(function() if FX.gen == gen then FX.toggle(id, false) end end, delay + e.stop)
  end
  -- a free slot: "ko" (knock-outs only) or 1..SLOTS; busy until the effect in it has ended (never reused early)
  function FX.slot(ko)
    local now = os.clock()
    if ko and now >= (FX.slotUntil.ko or 0) then return "ko" end
    for i = 1, FX.SLOTS do if now >= (FX.slotUntil[i] or 0) then return i end end
    return nil
  end
  -- what each kind looks like (design section 4)
  function FX.look(e)
    if e.kind == "death" then
      return { phases = { { t = 0, img = "burst", col = "#FFFFFFE6", size = e.wipe and 1.5 or 1.0 }, { t = 0.15, img = "smoke", col = "#3D1A5CDD", size = e.wipe and 2.2 or 1.5 } },
        stop = 0.9, text = e.wipe and ("×" .. e.n) or nil }
    elseif e.kind == "counter" then
      return { phases = { { t = 0, img = "ring", col = e.m1 and "#9A7ACCE6" or "#A8D8FFE6", size = 1.1 } }, stop = 0.5 }
    elseif e.kind == "damage" then
      return { phases = { { t = 0, img = "burst", col = "#FFB050E6", size = 1.2 } }, stop = 0.35, text = "−" .. e.n, textCol = "#FF4A3A" }
    elseif e.kind == "player" then
      return { phases = { { t = 0, img = "burst", col = "#FF9A40E6", size = 2.0 } }, stop = 0.45 }
    end
    return { phases = { { t = 0.6, img = "burst", col = "#FFF2D0F0", size = 3 }, { t = 0.8, img = "smoke", col = "#C8401AD0", size = 4 } }, stop = 1.5 }
  end
  -- a life counter's red flash (seen by everyone; not while a question has it lit as a target)
  function FX.glowLife(c, rgb, len, delay)
    local life = getObjectFromGUID(TRACK[c] or "")
    if life == nil or engineGlowOwned(life) then return end
    local gen = FX.gen
    local go = function() if FX.gen == gen and not life.isDestroyed() and not engineGlowOwned(life) then life.highlightOn(rgb, len) end end
    if delay > 0 then Wait.time(go, delay) else go() end
  end
  -- ── the effect bundle (step 4's particles, docs/m5-assetbundle-build.md) ──
  -- Rigs: copies of one AssetBundle whose GM notes are "engine:fx", parked under the table in the save (nothing is
  -- spawned: destruct costs ~360 ms here). For an effect, a free rig is moved to the spot and plays the trigger effect of
  -- that name (AssetBundle.playTriggerEffect, the index from getTriggerEffects), then goes back under the table. No rig,
  -- none free, or no effect of that name in the bundle: the Object UI slot as before. Particles are seen by everyone;
  -- a player with "mtg effects off" gets the rig made invisible to them (setInvisibleTo: whether that hides particles
  -- is the build doc's two-client test). RIG_NAME: our kind -> the trigger effect's name in the bundle; RIG_ELSE: the
  -- kind whose effect stands in when the bundle lacks one; RIG_LEN: how long each plays (s); RIG_AT: its start after
  -- the event (the knock-out's burst and sound are 0.6 s in); RIG_LEAD: the least time between the move and the
  -- trigger; RIG_TAIL: time for the last particles to fade before the rig goes back; RIG_LIFT: above the spot.
  -- (2026-11-12, docs/particle-fx-spec.md: burn, the death from damage, falling back to death; wave, the coloured
  -- board-wide sweep of a wipe, which has no stand-in: without it a wipe is the old cloud)
  FX.RIG_NAME = { death = "death", wipe = "death_wipe", exile = "exile", countered = "countered", damage = "damage",
    player = "player_hit", counter = "counter", counter_minus = "counter_minus", lifegain = "lifegain", knockout = "knockout",
    burn = "death_burn" }
  FX.RIG_ELSE = { wipe = "death", player = "damage", counter_minus = "counter", burn = "death" }
  FX.RIG_LEN = { death = 1.0, wipe = 1.5, exile = 1.0, countered = 1.5, damage = 0.4, player = 0.5, counter = 0.6,
    counter_minus = 0.6, lifegain = 1.0, knockout = 1.5, burn = 1.0, wave = 0.6 }
  FX.RIG_AT = { knockout = 0.6 }
  FX.RIG_LEAD, FX.RIG_TAIL, FX.RIG_LIFT, FX.RIG_PARK_Y = 0.1, 0.6, 0.3, -30
  -- The wipe (3 or more permanents to graveyards or exile on one board, FX.WIPE): one wave from the caster's side
  -- (WAVE_BACK behind the middle of their playmat, toward their edge, local +z toward the table's centre, scaled by
  -- WAVE_SCALE: at 1 the band is one seat wide and sweeps 17 units), in the cause's colour (WAVE_KEY when none is
  -- known); then each card's own small death or exile, WIPE_FIRST after the wave and WIPE_STEP apart in the order the
  -- wave reaches them, WIPE_DRAW at most (and only while a rig is free). TINT: the colour a neutral effect is tinted
  -- with (engineFxTint), per key. All to be tuned on the real table.
  FX.WIPE_DRAW, FX.WIPE_FIRST, FX.WIPE_STEP, FX.WAVE_SCALE, FX.WAVE_BACK, FX.WAVE_KEY = 8, 0.15, 0.12, 2, 6, "B"
  FX.TINT = { W = { 0.95, 0.82, 0.48 }, U = { 0.56, 0.84, 1 }, B = { 0.67, 0.44, 0.99 }, R = { 1, 0.48, 0.23 },
    G = { 0.56, 0.89, 0.42 }, C = { 0.82, 0.83, 0.86 }, M = { 0.91, 0.76, 0.35 } }
  -- The bolts (the mtg-bolt bundle's rigs): MAX_BOLTS a board, BOLT_STEP apart; each hits BOLT_HIT after it plays
  -- (the head's flight), plays BOLT_LEN; an exile's light leaves FLIGHT_AT after the exile starts. The fallback
  -- (engineFxBoltMove) moves the rig over BOLT_FRAMES frames instead.
  FX.MAX_BOLTS, FX.BOLT_STEP, FX.BOLT_HIT, FX.BOLT_LEN, FX.FLIGHT_AT, FX.BOLT_FRAMES = 4, 0.15, 0.25, 0.6, 0.7, 15
  FX.atan2 = math.atan2 or math.atan -- (Lua 5.2's two-argument arc tangent; 5.3's math.atan takes both)
  -- the rigs, looked for once a game (FX.build) and by engineFxTest: every "engine:fx" object with an AssetBundle, and
  -- every "engine:bolt" one (the bolt bundle's). One found above the table (a reload cut its effect short) goes back
  -- under it, at scale 1 and untinted. The same look finds the sound object. Fewer than FX.RIGS (FX.BOLTS) and a link
  -- in engineFxBundle.fx (.bolt): the missing ones are spawned, once per load ("mtg fx off": none); one sound object.
  FX.RIGS, FX.BOLTS = 6, 4
  function FX.addRig(o, bolt)
    local p = o.getPosition()
    local home = p
    if p.y > FX.RIG_PARK_Y / 2 then home = Vector(p.x, FX.RIG_PARK_Y, p.z) o.setPosition(home) end
    o.interactable = false -- (over a card for a second: it mustn't take the clicks meant for the card)
    local s, c = o.getScale(), o.getColorTint()
    if s ~= nil and math.abs(s.x - 1) > 0.001 then o.setScale(Vector(1, 1, 1)) end
    if c ~= nil and (c.r or 1) + (c.g or 1) + (c.b or 1) < 2.99 then o.setColorTint({ 1, 1, 1 }) end
    local list = bolt and FX.bolts or FX.rigs
    list[#list + 1] = { o = o, home = home, busy = 0, use = 0, scale = 1 }
  end
  function FX.findRigs()
    FX.rigs, FX.rigIdx, FX.bolts, FX.boltIdx = {}, nil, {}, nil
    local snd = nil
    local links = engineFxBundle or {}
    -- (a rig of another bundle than its link's, FX.stale: left out, retired, and a new one spawned in its place)
    local stale = {}
    -- (the sound object is renewed the same way, "mtg fx off" or not: it is no particle effect)
    for _, o in ipairs(getObjects()) do
      local gm = o.getGMNotes()
      local kind = (gm == "engine:fx" and "fx") or (gm == "engine:bolt" and "bolt") or nil
      if kind ~= nil and engineFxMode ~= "off" and FX.stale(o, kind, links[kind]) then stale[#stale + 1] = o
      elseif kind ~= nil then FX.addRig(o, kind == "bolt")
      elseif gm == "engine:sounds" and FX.stale(o, "sounds", links.sounds) then stale[#stale + 1] = o
      elseif gm == "engine:sounds" then snd = o end
    end
    FX.retire(stale)
    if snd ~= nil and FX.sndObj ~= snd then FX.sndObj, FX.sndIdx = snd, nil end
    -- (a sound object found before and retired now is played no more while it waits for its destruct)
    if snd == nil and FX.sndObj ~= nil and not FX.sndObj.isDestroyed() and FX.retiring[FX.sndObj.getGUID()] then FX.sndObj, FX.sndIdx = nil, nil end
    if engineFxMode ~= "off" then
      FX.topUp(links.fx, "engine:fx", FX.rigs, FX.RIGS, "spawnedFx", 0)
      FX.topUp(links.bolt, "engine:bolt", FX.bolts, FX.BOLTS, "spawnedBolt", 2)
    end
    if snd == nil and FX.bundleLink(links.sounds) and not FX.spawnedSnd then
      FX.spawnedSnd = FX.spawnBundle(links.sounds, "engine:sounds", 0, function(o) FX.sndObj, FX.sndIdx = o, nil end)
    end
  end
  -- A rig remembers the link it was spawned from in its memo (saved with it). One whose link isn't the pool's (a new
  -- bundle uploaded and its link set) is stale; one with no memo was spawned before the memo (2026-11-12), from the old
  -- shipped fx link, FX.LEGACY: stale only once another link is set. No link: nothing is stale.
  FX.LEGACY = { fx = "https://steamusercontent-a.akamaihd.net/ugc/17312155686528737831/7C7D27241612C44285FAC94314BB736DD2887FCA/" }
  FX.RETIRE_GAP = 30 -- frames between two stale rigs' destruct (each costs ~360 ms in real TTS: never a burst)
  function FX.stale(o, kind, url)
    if not FX.bundleLink(url) then return false end
    local memo = o.memo
    if memo == nil or memo == "" then memo = FX.LEGACY[kind] end
    return memo ~= url
  end
  -- the stale rigs destroyed, one every FX.RETIRE_GAP frames, each once per load (FX.retiring, by GUID: a new game's
  -- look finds one still waiting and leaves it to its turn)
  function FX.retire(list)
    FX.retiring = FX.retiring or {}
    local n = 0
    for _, o in ipairs(list) do
      local g = o.getGUID()
      if not FX.retiring[g] then
        FX.retiring[g] = true
        n = n + 1
        FX.retireOne(o, FX.RETIRE_GAP * n)
      end
    end
  end
  -- (its own function, so each wait holds its own object rather than a loop's variable)
  function FX.retireOne(o, frames)
    Wait.frames(function() if not o.isDestroyed() then o.destruct() end end, frames)
  end
  -- on load, before any game: a save holding rigs of another bundle than the links' has them replaced now (FX.findRigs
  -- retires them and tops the pools up), not at a game's first board. Nothing stale: nothing is looked for or spawned.
  -- (a sound object of another bundle than engineFxBundle.sounds too, whatever the fx mode)
  function engineFxRenewRigs()
    local links = engineFxBundle or {}
    for _, o in ipairs(getObjects()) do
      local gm = o.getGMNotes()
      local kind = (engineFxMode ~= "off" and ((gm == "engine:fx" and "fx") or (gm == "engine:bolt" and "bolt"))) or (gm == "engine:sounds" and "sounds") or nil
      if kind ~= nil and FX.stale(o, kind, links[kind]) then FX.findRigs() return true end
    end
    return false
  end
  -- the rigs missing from a pool of `want` (list), spawned from `url` with GM notes gm, once per load (FX[flag]; a spawn
  -- that raises leaves it unset, so the next game tries again); row: their park row
  function FX.topUp(url, gm, list, want, flag, row)
    if #list >= want or not FX.bundleLink(url) or FX[flag] then return end
    FX[flag] = true
    local bolt = gm == "engine:bolt"
    for i = #list + 1, want do
      if not FX.spawnBundle(url, gm, i, function(o) if FX.rigs ~= nil and FX.bolts ~= nil then FX.addRig(o, bolt) end end, row) then FX[flag] = false break end
    end
  end
  -- a usable bundle link (engineFxBundle): a non-empty string
  function FX.bundleLink(url) return type(url) == "string" and url ~= "" end
  -- one bundle object, locked and parked under the table (the n-th a little along x, so none overlaps). The data needs
  -- a Transform: without one real TTS's spawnObjectData raises "Object reference not set to an instance of an object"
  -- (seen live 2026-11-12, file:/// and https:// alike). True when the spawn was made; false (the error kept in
  -- FX.spawnErr) when it raised, so the caller can try again next game and the effects fall back to the UI slots.
  function FX.spawnBundle(url, gm, n, done, row)
    local x, z = -40 + 1.5 * n, 30 + (row or 0)
    local ok, obj = pcall(spawnObjectData, {
      data = { Name = "Custom_Assetbundle", Nickname = "", GMNotes = gm, Memo = url, Locked = true,
        Transform = { posX = x, posY = FX.RIG_PARK_Y, posZ = z, rotX = 0, rotY = 0, rotZ = 0, scaleX = 1, scaleY = 1, scaleZ = 1 },
        CustomAssetbundle = { AssetbundleURL = url, AssetbundleSecondaryURL = "", MaterialIndex = 0, TypeIndex = 0, LoopingEffectIndex = 0 } },
      position = Vector(x, FX.RIG_PARK_Y, z), rotation = Vector(0, 0, 0),
      callback_function = done })
    -- (the link on the rig, FX.stale: by Memo, and at once, in case TTS doesn't take a spawn's Memo)
    if not ok then FX.spawnErr = tostring(obj) elseif obj ~= nil then obj.memo = url end
    return ok
  end
  -- trigger effect name -> index, from the first rig whose bundle answers (they are copies of one bundle); asked again
  -- while the bundle is still loading (no AssetBundle yet, or an empty list), nil until then
  function FX.rigIndex(bolt)
    local key = bolt and "boltIdx" or "rigIdx"
    if FX[key] ~= nil then return FX[key] end
    for _, r in ipairs((bolt and FX.bolts or FX.rigs) or {}) do
      local ab = not r.o.isDestroyed() and r.o.AssetBundle or nil
      if ab ~= nil then
        local ok, list = pcall(ab.getTriggerEffects)
        if ok and type(list) == "table" and #list > 0 then
          FX[key] = {}
          for _, t in ipairs(list) do if t.name ~= nil then FX[key][t.name] = t.index end end
        end
        break
      end
    end
    return FX[key]
  end
  -- the kind of rig effect an event is: a wipe's cloud, a death from damage and a -1/-1 counter's ring have their own
  function FX.rigKind(e)
    if e.kind == "death" and e.wipe then return "wipe" end
    if e.kind == "death" and e.burn then return "burn" end
    if e.kind == "counter" and e.m1 then return "counter_minus" end
    return e.kind
  end
  -- the bundle's trigger effect for a kind (its own, else its stand-in's), or nil: "mtg fx off", no rig, a bundle still
  -- loading, or no such effect in it. An event with its own names (e.names: a wave, a tinted exile) takes the first of
  -- them the bundle has, and its tint when that is e.tintName (the neutral effect); -> name, tint or nil
  function FX.rigName(k, e)
    if engineFxMode == "off" or FX.rigs == nil or #FX.rigs == 0 then return nil end
    local idx = FX.rigIndex()
    if idx == nil then return nil end
    if e ~= nil and e.names ~= nil then
      for _, name in ipairs(e.names) do if idx[name] ~= nil then return name, (name == e.tintName) and e.tint or nil end end
      return nil
    end
    for _, kk in ipairs({ k, FX.RIG_ELSE[k] or "" }) do
      local name = FX.RIG_NAME[kk]
      if name ~= nil and idx[name] ~= nil then return name end
    end
    return nil
  end
  -- a free rig of a pool (now: os.clock()), or nil
  function FX.freeRig(list, now)
    for _, r in ipairs(list or {}) do if now >= r.busy and not r.o.isDestroyed() then return r end end
    return nil
  end
  -- one effect on a free rig, `delay` s from now: the rig moves there at once (so other players have its new spot
  -- before the trigger arrives), plays at least RIG_LEAD later, and goes back under the table once it is over (never
  -- reused before). e.rot / e.scale: a wave's turn and size (else the seat's turn, scale 1). The trigger effect's name,
  -- or nil (no rig free, or none for it): the caller falls back to a slot.
  function FX.rigPlay(e, spot, delay, gen)
    local k = FX.rigKind(e)
    local name, tint = FX.rigName(k, e)
    if name == nil then return nil end
    local rig = FX.freeRig(FX.rigs, os.clock())
    if rig == nil then return nil end
    local at = math.max(delay + (FX.RIG_AT[k] or 0), FX.RIG_LEAD)
    local g = e.rot == nil and e.seat and seatGeometry(e.seat) or nil
    FX.rigGo(rig, Vector(spot.x, spot.y + FX.RIG_LIFT, spot.z), e.rot or Vector(0, g and g.rotY or 0, 0), e.scale or 1, tint,
      FX.rigIdx[name], at, at + (FX.RIG_LEN[k] or 1) + FX.RIG_TAIL, gen)
    return name
  end
  -- a rig taken: moved, turned, sized and tinted at once (each call only when it changes), trigger effect idx played
  -- `at` s from now, and back under the table at `over` (scale 1, untinted)
  function FX.rigGo(rig, pos, rot, scale, tint, idx, at, over, gen)
    rig.busy, rig.use = os.clock() + over, rig.use + 1
    local use, o = rig.use, rig.o
    -- (who mustn't see it: the players with effects off, one setInvisibleTo when that changes)
    local off = {}
    for _, c in ipairs(FX.COLOURS) do if engineEffectsOff[c] then off[#off + 1] = c end end
    local offKey = table.concat(off, "|")
    if rig.off ~= offKey then rig.off = offKey o.setInvisibleTo(off) end
    local rotKey = string.format("%.1f,%.1f,%.1f", rot.x, rot.y, rot.z)
    if rig.rot ~= rotKey then rig.rot = rotKey o.setRotation(rot) end
    if rig.scale ~= scale then rig.scale = scale o.setScale(Vector(scale, scale, scale)) end
    local tintKey = tint and table.concat(tint, ",") or nil
    if rig.tint ~= tintKey then rig.tint = tintKey o.setColorTint(tint or { 1, 1, 1 }) end
    o.setPosition(pos)
    Wait.time(function()
      local ab = FX.gen == gen and rig.use == use and not o.isDestroyed() and o.AssetBundle or nil
      if ab ~= nil and idx ~= nil then pcall(ab.playTriggerEffect, idx) end
    end, at)
    Wait.time(function() if rig.use == use and not o.isDestroyed() then FX.park(rig) end end, over)
  end
  function FX.park(rig)
    local o = rig.o
    o.setPosition(rig.home)
    if rig.scale ~= 1 then rig.scale = 1 o.setScale(Vector(1, 1, 1)) end
    if rig.tint ~= nil then rig.tint = nil o.setColorTint({ 1, 1, 1 }) end
  end
  -- a new game: every rig still out goes back under the table, and the next game looks for them again
  function FX.rigsReset()
    for _, list in ipairs({ FX.rigs or {}, FX.bolts or {} }) do
      for _, r in ipairs(list) do
        r.use = r.use + 1
        if r.busy > os.clock() and not r.o.isDestroyed() then FX.park(r) end
        r.busy = 0
      end
    end
    FX.rigs, FX.rigIdx, FX.bolts, FX.boltIdx = nil, nil, nil, nil
  end
  -- ── the board's colours (docs/particle-fx-spec.md section 1: a wipe in its cause's colour, a bolt in its source's) ──
  -- a colour key from the bridge's cl letters: W U B R G, C colourless, M two or more; nil unknown
  function FX.keyOf(cl)
    if type(cl) ~= "string" or cl == "" then return nil end
    if #cl > 1 then return "M" end
    if ("WUBRGC"):find(cl, 1, true) then return cl end
    return nil
  end
  -- a card's cl (prev: engineEffects' snapshot): a last board's stack item of it says (the bridge sends none for a
  -- face-down spell); a face-down permanent has none; else its static details. (A morph's static details are its
  -- face's, from its owner's hand: never shown while it is face down)
  function FX.clOf(id, prev)
    if id == nil then return nil end
    for _, s in ipairs(prev and prev.stack or {}) do if s.src == id then return s.cl end end
    local b = prev and prev.bf[id]
    if b ~= nil and b.fd then return nil end
    local st = engineStatic[id]
    return st and st.cl or nil
  end
  -- the bridge's battlefield departures by card (m.lv) and the cards hit on this board -> their source (m.hits; true
  -- when it names none)
  function FX.lvOf(m)
    local out = {}
    for _, x in ipairs(m.lv or {}) do if x.id ~= nil then out[x.id] = x end end
    return out
  end
  function FX.hitOf(m)
    local out = {}
    for _, h in ipairs(m.hits or {}) do if h.to ~= nil then out[h.to] = h.src or out[h.to] or true end end
    return out
  end
  -- the bundle objects belong to the table, not to a game: the sweep of engine objects, "mtg start" and the table's
  -- own check leave them alone
  function engineIsBundleObject(gm) return gm == "engine:fx" or gm == "engine:bolt" or gm == "engine:sounds" end
  -- one frame after the board (engineCombatLunge has stamped its hit times by then): start what fits, drop the rest
  -- kind: the board's sound (engineFxBoard picked it), played when the first event of that kind starts (a wipe's with
  -- its wave, or with the first death when there is no wave; a hit's with its first hit, FX.ofSound; a sound-only kind, exile, lifegain, a spell resolved, at once); n: the
  -- board's count for it (its burst)
  -- bolts: FX.boltsOf's, flown first (their impacts time their targets' effects, as the swings do)
  function FX.dispatch(m, ev, visual, gen, kind, n, bolts)
    if FX.gen ~= gen then return end
    local t0 = os.clock()
    local hits = (engineLungeHits ~= nil and engineLungeHits.board == m) and engineLungeHits or {}
    local last = engineFxLast or {}
    last.fx, last.dropped = last.fx or {}, last.dropped or 0
    if visual and bolts ~= nil and #bolts > 0 then hits = FX.boltsFire(bolts, gen, hits, last) end
    if visual and (FX.car == nil or FX.car.isDestroyed()) then FX.car = FX.carrier() end
    local started, deaths, soundAt, soundEv = 0, 0, nil, nil
    for _, e in ipairs(ev) do
      local hit = hits[e.id or e.seat]
      local delay = hit ~= nil and math.max(0, hit - os.clock()) or 0
      -- (a wave's cards at their own times, e.at; a combat death is from damage too: a burn)
      if e.at ~= nil then delay = e.at
      elseif e.kind == "death" then delay = delay + 0.08 * deaths deaths = deaths + 1 end
      if e.kind == "death" and hit ~= nil and not e.sac then e.burn = true end
      if soundAt == nil and kind ~= nil and FX.ofSound(e, kind) then soundAt, soundEv = delay + (e.kind == "knockout" and 0.6 or 0), e end
      if visual then
        local spot = e.spot
        if e.kind == "knockout" then local life = getObjectFromGUID(TRACK[e.seat] or "") spot = life and life.getPosition() end
        -- (a rig of the effect bundle when there is one for it, else a slot; a bundle-only kind has no slot look; a
        -- wave's cards have their own cap, FX.WIPE_DRAW, not the board's)
        local room = e.under or started < FX.PER_BOARD
        local rig = (room and spot ~= nil) and FX.rigPlay(e, spot, delay, gen) or nil
        -- (a sound from the sound bundle goes out with its rig's trigger, RIG_LEAD at the soonest, not before it: both
        -- are trigger effects sent the same way. Route A's sound isn't held back: the music player's own load is later)
        if rig ~= nil and e == soundEv and FX.sndLeads(kind, n) then soundAt = math.max(soundAt, FX.RIG_LEAD) end
        local key = (rig == nil and not e.rigOnly and room and spot ~= nil and FX.car ~= nil) and FX.slot(e.kind == "knockout") or nil
        if key ~= nil then
          local look = FX.look(e)
          look.spot, look.seat = spot, e.seat
          FX.start("eng_fx_" .. key, look, delay)
          FX.slotUntil[key] = os.clock() + delay + look.stop
        end
        if key ~= nil or rig ~= nil then
          if not e.under then started = started + 1 end
          last.fx[#last.fx + 1] = { kind = e.kind, seat = e.seat, at = delay, x = spot.x, z = spot.z, n = e.n, slot = key, rig = rig, key = e.key }
          if e.kind == "player" then FX.glowLife(e.seat, { 1, 0.2, 0.15 }, 0.5, delay)
          elseif e.kind == "knockout" then FX.glowLife(e.seat, { 1, 0.15, 0.1 }, 0.7, delay) end
        else last.dropped = last.dropped + 1 end
      end
    end
    if kind ~= nil then
      soundAt = soundAt or 0
      if soundAt <= 0 then engineSoundPlay(kind, false, n) else Wait.time(function() if FX.gen == gen then engineSoundPlay(kind, false, n) end end, soundAt) end
    end
    local S = engineProfile and engineProfile.sect
    if S ~= nil then S.fx = (S.fx or 0) + (os.clock() - t0) * 1000 end
  end
  -- whether an event is one of the board's sound kind (FX.dispatch: the sound starts with the first of them): a wipe's
  -- are its wave and its deaths (the wave first); a hit of more than FX.BIG_HIT (a creature's or a player's) is a bighit, a player's of 5 or less a
  -- playerhit, and damage, the fallback of both (design section 6), takes every hit
  function FX.ofSound(e, kind)
    local of = FX.SOUND_OF[e.kind]
    if of == "damage" or of == "playerhit" then
      if kind == "damage" then return true end
      if (tonumber(e.n) or 0) > FX.BIG_HIT then return kind == "bighit" end
    end
    return of == (kind == "wipe" and "death" or kind)
  end
  -- The board's events, most important first: knock-outs, deaths, damage to players, damage to creatures, counters
  -- (then, with the effect bundle, exiles, countered spells and life gained). prev/now are engineEffects' snapshots,
  -- diedIds its deaths, exiledIds the permanents exiled, countered the last board's stack items countered. Picks the
  -- board's one sound by its counts per kind (FX.dispatch plays it). Returns how many (visual) events it found.
  function engineFxBoard(m, prev, now, diedIds, exiledIds, countered, lv)
    local ev, nOut = {}, 0
    local sortedKeys = function(t) local ks = {} for k in pairs(t) do ks[#ks + 1] = k end table.sort(ks) return ks end
    for _, c in ipairs(sortedKeys(now.status)) do
      if now.status[c] ~= "playing" and prev.status[c] == "playing" then ev[#ev + 1] = { kind = "knockout", seat = c } nOut = nOut + 1 end
    end
    -- a wipe with the bundle's wave (FX.waveOf): the wave and the cards' own effects, in place of the deaths below
    -- and of its cards' exiles (inWave); causes: what caused it, which flies no bolt
    lv = lv or {}
    local hitBy = FX.hitOf(m)
    local waveEv, inWave, causes = FX.waveOf(m, prev, now, diedIds, exiledIds, lv, hitBy)
    inWave, causes = inWave or {}, causes or {}
    for _, e in ipairs(waveEv or {}) do ev[#ev + 1] = e end
    -- deaths by the battlefield they left; more than 3 on one = one bigger cloud with "×N" in the middle of them. A
    -- death from damage (a hit on this board, not a sacrifice) is a burn on a rig (FX.rigKind); FX.dispatch adds the
    -- combat ones, by the lunge
    local bySeat = {}
    for _, ids in pairs(waveEv == nil and diedIds or {}) do
      for _, id in ipairs(ids) do
        local x = prev.bf[id]
        if x ~= nil then bySeat[x.owner] = bySeat[x.owner] or {} table.insert(bySeat[x.owner], id) end
      end
    end
    for _, c in ipairs(sortedKeys(bySeat)) do
      local list = bySeat[c]
      table.sort(list)
      if #list > 3 then
        local sx, sz, k, y = 0, 0, 0, 0
        for _, id in ipairs(list) do local p = prev.bf[id].pos if p ~= nil then sx, sz, k, y = sx + p.x, sz + p.z, k + 1, p.y end end
        if k > 0 then ev[#ev + 1] = { kind = "death", seat = c, id = list[1], spot = Vector(sx / k, y, sz / k), n = #list, wipe = true } end
      else
        local at = {}
        for _, id in ipairs(list) do
          local p = prev.bf[id].pos
          local key = p and string.format("%.1f,%.1f", p.x, p.z)
          local sac = lv[id] ~= nil and lv[id].how == "s"
          if p ~= nil and not at[key] then at[key] = true ev[#ev + 1] = { kind = "death", seat = c, id = id, spot = p, n = 1, sac = sac, burn = hitBy[id] ~= nil and not sac or nil } end
        end
      end
    end
    -- damage to players: life went down (life paid reads the same); a player's life going up is the lifegain sound
    -- (nGained, nHurt: how many players, for the bursts; nBig: the hits over FX.BIG_HIT, players' and creatures')
    local nGained, nHurt, nBig = 0, 0, 0
    for _, c in ipairs(sortedKeys(now.life)) do
      local was, life = tonumber(prev.life[c]), tonumber(now.life[c])
      if was ~= nil and life ~= nil and life < was then
        nHurt = nHurt + 1
        if was - life > FX.BIG_HIT then nBig = nBig + 1 end
        if enginePlayerSpot ~= nil then ev[#ev + 1] = { kind = "player", seat = c, n = was - life, spot = enginePlayerSpot(c) } end
      elseif was ~= nil and life ~= nil and life > was then nGained = nGained + 1 end
    end
    -- damage to creatures and counters put on permanents: only cards on the battlefield in both boards, one per spot
    -- (grouped tokens share one)
    local hitsAt, rings = {}, {}
    for id, x in pairs(now.bf) do
      local p = prev.bf[id]
      if p ~= nil and x.pos ~= nil then
        if x.dmg > p.dmg then hitsAt[#hitsAt + 1] = { kind = "damage", seat = x.owner, id = id, spot = x.pos, n = x.dmg - p.dmg } end
        local grew, other = false, false
        if x.ctr ~= nil then
          local was = p.ctr or {}
          for k, v in pairs(x.ctr) do
            if (tonumber(v) or 0) > (tonumber(was[k]) or 0) then grew = true if k ~= "M1M1" then other = true end end
          end
        end
        if grew then rings[#rings + 1] = { kind = "counter", seat = x.owner, id = id, spot = x.pos, m1 = not other } end
      end
    end
    local nBigP = nBig
    for _, e in ipairs(hitsAt) do if e.n > FX.BIG_HIT then nBig = nBig + 1 end end
    table.sort(hitsAt, function(a, b) if a.n ~= b.n then return a.n > b.n end return a.id < b.id end)
    table.sort(rings, function(a, b) return a.id < b.id end)
    for _, list in ipairs({ { hitsAt, FX.MAX_HITS }, { rings, FX.MAX_RINGS } }) do
      local at, n = {}, 0
      for _, e in ipairs(list[1]) do
        local key = string.format("%.1f,%.1f", e.spot.x, e.spot.z)
        if n < list[2] and not at[key] then at[key], n = true, n + 1 ev[#ev + 1] = e end
      end
    end
    -- with the effect bundle only (FX.rigName; no slot look of their own, rigOnly): permanents exiled (one per spot),
    -- a countered spell where it stood on the stack (engineFxStackSpot, the last board's), a player's life going up at
    -- their life counter
    -- (an exile: tinted in its exiler's colour with engineFxTint, the neutral exile; and its light flies to the card that
    -- exiled it when that is on the battlefield, lv's by or the exiled card's ew: a bolt, FX.boltsOf)
    local flights = {}
    if FX.rigName("exile") ~= nil then
      local list, at = {}, {}
      for _, id in ipairs(exiledIds or {}) do if prev.bf[id] ~= nil and prev.bf[id].pos ~= nil and not inWave[id] then list[#list + 1] = id end end
      table.sort(list)
      for _, id in ipairs(list) do
        local p = prev.bf[id].pos
        local key = string.format("%.1f,%.1f", p.x, p.z)
        if not at[key] then
          at[key] = true
          local by = (lv[id] and lv[id].by) or (now.ew and now.ew[id]) or nil
          local ck = FX.keyOf(FX.clOf(by, prev))
          local e = { kind = "exile", seat = prev.bf[id].owner, id = id, spot = p, n = 1, rigOnly = true }
          if engineFxTint == true and ck ~= nil then e.names, e.tint, e.tintName = { "exile_neutral", "exile" }, FX.TINT[ck], "exile_neutral" end
          ev[#ev + 1] = e
          local to = by ~= nil and by ~= id and now.bf[by] ~= nil and now.bf[by].pos or nil
          if to then flights[#flights + 1] = { from = p, to = to, tgt = by, key = ck or "W", q = tonumber(lv[id] and lv[id].q) or 0, flight = true } end
        end
      end
    end
    if FX.rigName("countered") ~= nil then
      for _, st in ipairs(countered or {}) do
        local p = engineFxStackSpot and engineFxStackSpot[st.id]
        if p ~= nil then ev[#ev + 1] = { kind = "countered", seat = st.ctl, id = st.id, spot = p, n = 1, rigOnly = true } end
      end
    end
    if FX.rigName("lifegain") ~= nil then
      for _, c in ipairs(sortedKeys(now.life)) do
        local was, life = tonumber(prev.life[c]), tonumber(now.life[c])
        local tr = getObjectFromGUID(TRACK[c] or "")
        if was ~= nil and life ~= nil and life > was and tr ~= nil then ev[#ev + 1] = { kind = "lifegain", seat = c, spot = tr.getPosition(), n = life - was, rigOnly = true } end
      end
    end
    -- the board's sound kinds (design section 6), each by its count on this board, the one record of both whether it
    -- is on the board (over 0) and its burst (FX.burst): players out; permanents to graveyards (a wipe: 3 or more, all
    -- seats together; one with no spot to smoke at still counts); permanents exiled from the battlefield; creatures hit
    -- (all, not only the 4 shown) plus players hit, every hit (the fallback of the two below); of those, the hits over
    -- 5 (bighit) and the players hit by 5 or less (playerhit); players whose life went up (a board has life totals
    -- only: two gains by one player count once); the spells countered (as the COUNTERED pop-up takes them); a sorcery
    -- and an instant resolved (FX.resolvedOf; 1 at most each); permanents given counters
    -- (and Treasure tokens, FX.isTreasure: those new on the battlefield are the treasure sound; those that left it the
    -- way a death does, sacrificed for mana or not, are treasurespend in place of death and wipe, never counted in them)
    local nDied, nSpent, nMade = 0, 0, 0
    for _, ids in pairs(diedIds) do
      for _, id in ipairs(ids) do if prev.bf[id] ~= nil and prev.bf[id].tr then nSpent = nSpent + 1 else nDied = nDied + 1 end end
    end
    for id, x in pairs(now.bf) do if x.tr and prev.bf[id] == nil then nMade = nMade + 1 end end
    local counts = { knockout = nOut, wipe = nDied >= FX.WIPE and nDied or 0, death = nDied, exile = exiledIds and #exiledIds or 0,
      bighit = nBig, playerhit = nHurt - nBigP, damage = #hitsAt + nHurt, lifegain = nGained, countered = countered and #countered or 0,
      treasure = nMade, treasurespend = nSpent,
      sorcery = FX.resolvedOf(m, "sor") and 1 or 0, instant = FX.resolvedOf(m, "ins") and 1 or 0, counter = #rings }
    -- one sound: the most important kind on this board that has a pick
    local kind = nil
    for _, k in ipairs(engineSoundKinds or {}) do if kind == nil and (counts[k] or 0) > 0 and FX.picked(k) then kind = k end end
    local n = kind and counts[kind] or 1
    -- (the bolts: their spots now, before the stack is laid out again; flown one frame later with the rest; none to
    -- look for without a bolt rig, the bolt link not set)
    local bolts = (FX.bolts ~= nil and #FX.bolts > 0) and FX.boltsOf(m, prev, now, flights, causes) or {}
    if #ev == 0 and #bolts == 0 and kind == nil then return 0 end
    local visual = (#ev > 0 or #bolts > 0) and FX.visualsOn()
    if not visual and kind == nil then return #ev end
    local gen = FX.gen
    Wait.frames(function() FX.dispatch(m, ev, visual, gen, kind, n, bolts) end, 1)
    return #ev
  end
  -- The wipe (FX.WIPE or more permanents to graveyards or exile on this board, every seat together): the wave, then
  -- the cards' own death, burn or exile ("mtg fx on" only, FX.WIPE_DRAW at most); or nil: "mtg fx off", too few, or no
  -- wave in the bundle (the old cloud then). Its colour is the commonest key among its cards' causes (lv's by, else the
  -- source of the damage dealt to the card), else a stack item gone since the last board's, else FX.WAVE_KEY; its side
  -- is that cause's controller's (the last board's stack item, else its battlefield), else the active player's.
  -- -> events, { id = true } of its cards, { cause id = true }
  function FX.waveOf(m, prev, now, diedIds, exiledIds, lv, hitBy)
    if engineFxMode == "off" then return nil end
    local gone, dead = {}, {}
    for _, ids in pairs(diedIds) do
      for _, id in ipairs(ids) do if prev.bf[id] ~= nil and prev.bf[id].pos ~= nil then gone[#gone + 1] = id dead[id] = true end end
    end
    for _, id in ipairs(exiledIds or {}) do if prev.bf[id] ~= nil and prev.bf[id].pos ~= nil then gone[#gone + 1] = id end end
    if #gone < FX.WIPE then return nil end
    table.sort(gone)
    local count, byOf, causes = {}, {}, {}
    for _, id in ipairs(gone) do
      local by = (lv[id] and lv[id].by) or (type(hitBy[id]) == "string" and hitBy[id]) or nil
      local key = FX.keyOf(FX.clOf(by, prev))
      if by ~= nil then causes[by] = true end
      if key ~= nil then count[key] = (count[key] or 0) + 1 byOf[key] = byOf[key] or by end
    end
    local key, best = nil, 0
    for _, k in ipairs({ "W", "U", "B", "R", "G", "C", "M" }) do if (count[k] or 0) > best then key, best = k, count[k] end end
    local by = key and byOf[key] or nil
    if key == nil then
      local still = {}
      -- (a run of one trigger, x of them in one item (the bridge's stackGroups), has gone from when it counts fewer)
      for _, st in ipairs(now.stack) do still[st.id] = tonumber(st.x) or 1 end
      for _, st in ipairs(prev.stack) do if key == nil and (still[st.id] or 0) < (tonumber(st.x) or 1) and FX.keyOf(st.cl) ~= nil then key, by = FX.keyOf(st.cl), st.src end end
    end
    local seat = nil
    for _, st in ipairs(prev.stack) do if seat == nil and by ~= nil and st.src == by then seat = st.ctl end end
    seat = seat or (by and ((prev.bf[by] and prev.bf[by].owner) or (now.bf[by] and now.bf[by].owner))) or m.active
    local wave = FX.waveEvent(seat, key, #gone)
    if wave == nil then return nil end
    local o, dx, dz = wave.spot, wave.dx, wave.dz
    local ev, inWave = { wave }, {}
    for _, id in ipairs(gone) do inWave[id] = true end
    if engineFxMode ~= "on" then return ev, inWave, causes end
    -- (the cards in the order the wave reaches them, one per spot: grouped tokens share one)
    local along, at = {}, {}
    for _, id in ipairs(gone) do local p = prev.bf[id].pos along[id] = (p.x - o.x) * dx + (p.z - o.z) * dz end
    table.sort(gone, function(a, b) if along[a] ~= along[b] then return along[a] < along[b] end return a < b end)
    for _, id in ipairs(gone) do
      local x = prev.bf[id]
      local spotKey = string.format("%.1f,%.1f", x.pos.x, x.pos.z)
      if #ev <= FX.WIPE_DRAW and not at[spotKey] then
        at[spotKey] = true
        local sac = lv[id] ~= nil and lv[id].how == "s"
        ev[#ev + 1] = { kind = dead[id] and "death" or "exile", burn = dead[id] and hitBy[id] ~= nil and not sac or nil, sac = sac, seat = x.owner,
          id = id, spot = x.pos, n = 1, rigOnly = true, under = true, at = FX.RIG_LEAD + FX.WIPE_FIRST + FX.WIPE_STEP * (#ev - 1) }
      end
    end
    return ev, inWave, causes
  end
  -- one wave of n cards from seat's side in colour key (nil: FX.WAVE_KEY), or nil: no wave in the bundle, or no seat.
  -- With engineFxTint the neutral wipe_wave tinted, else the baked death_wipe_<key> (each the other's stand-in). It
  -- starts WAVE_BACK behind the middle of the seat's playmat, its local +z toward the table's centre (dx, dz).
  function FX.waveEvent(seat, key, n)
    key = (key ~= nil and FX.TINT[key] ~= nil) and key or FX.WAVE_KEY
    local tint = engineFxTint == true
    local wave = { kind = "wave", n = n, key = key, rigOnly = true, at = 0, tintName = "wipe_wave", tint = tint and FX.TINT[key] or nil,
      names = tint and { "wipe_wave", "death_wipe_" .. key } or { "death_wipe_" .. key, "wipe_wave" } }
    if FX.rigName("wave", wave) == nil then return nil end
    local g = seat and seatGeometry(seat)
    if g == nil then return nil end
    local dx, dz = -g.mat.x, -g.mat.z
    if dx * dx + dz * dz < 0.0001 then dx, dz = g.fwd.x, g.fwd.z end
    local len = math.max(0.01, math.sqrt(dx * dx + dz * dz))
    dx, dz = dx / len, dz / len
    wave.seat, wave.dx, wave.dz = seat, dx, dz
    wave.spot = Vector(g.mat.x - dx * FX.WAVE_BACK, g.mat.y, g.mat.z - dz * FX.WAVE_BACK)
    wave.rot, wave.scale = Vector(0, math.deg(FX.atan2(dx, dz)), 0), FX.WAVE_SCALE
    return wave
  end
  -- The board's bolts ("mtg fx on" only, docs/particle-fx-spec.md section 1): each hit of a spell or an ability (not
  -- combat: the lunge shows that) at a card or a player, from where its source was (a spell: its spot on the last
  -- board's stack; an ability: its source card) to its target, in the source's colour, in Forge's order (q); and the
  -- exiles' lights (flights, engineFxBoard). A source with more than FX.MAX_BOLTS hits on this board (a sweep) or the
  -- cause of this board's wave flies none; FX.MAX_BOLTS at most, the rest get only their impact (the target's own
  -- effect, at once). -> { { from, to, tgt, key, q, flight } }
  function FX.boltsOf(m, prev, now, flights, causes)
    local out = {}
    if engineFxMode ~= "on" then return out end
    local per = {}
    for _, h in ipairs(m.hits or {}) do if not h.combat and h.src ~= nil then per[h.src] = (per[h.src] or 0) + 1 end end
    for _, h in ipairs(m.hits or {}) do
      if not h.combat and h.src ~= nil and per[h.src] <= FX.MAX_BOLTS and not causes[h.src] then
        local from = FX.boltFrom(h.src, prev, now)
        local to = (LIFE_TRACKERS[h.to] ~= nil and enginePlayerSpot ~= nil and enginePlayerSpot(h.to)) or (prev.bf[h.to] and prev.bf[h.to].pos)
          or (now.bf[h.to] and now.bf[h.to].pos) or nil
        if from ~= nil and to ~= nil then out[#out + 1] = { from = from, to = to, tgt = h.to, key = FX.keyOf(FX.clOf(h.src, prev)), q = tonumber(h.q) or 0 } end
      end
    end
    for _, x in ipairs(flights or {}) do out[#out + 1] = x end
    table.sort(out, function(a, b) if a.q ~= b.q then return a.q < b.q end return tostring(a.tgt) < tostring(b.tgt) end)
    while #out > FX.MAX_BOLTS do table.remove(out) end
    return out
  end
  -- where a bolt of src starts: a spell's spot on the last board's stack (engineFxStackSpot, not yet laid out again),
  -- an ability's source card (the last board's spot, else this one's); nil when neither (a spell no board showed)
  function FX.boltFrom(src, prev, now)
    for _, st in ipairs(prev.stack) do
      if st.src == src then
        if st.spell or st.sp then return engineFxStackSpot and engineFxStackSpot[st.id] or nil end
        break
      end
    end
    return (prev.bf[src] and prev.bf[src].pos) or (now.bf[src] and now.bf[src].pos) or nil
  end
  -- One bolt `at` s from now on a free bolt rig (b: FX.boltsOf's): at its start, turned so local +z points at the
  -- target (yaw and pitch), scaled to the distance, bolt_<key> (else the red-orange bolt) played at `at`; the head
  -- lands BOLT_HIT later. engineFxBoltMove (the fallback, should the bundle's animation not play): bolt_trail at
  -- scale 1, the rig moved to the target over BOLT_FRAMES frames, bolt_impact there. -> the impact's os.clock(), name,
  -- distance; nil when no bolt rig is free or the bundle has neither
  function FX.boltPlay(b, at, gen)
    if engineFxMode ~= "on" or FX.bolts == nil or #FX.bolts == 0 then return nil end
    local idx = FX.rigIndex(true)
    if idx == nil then return nil end
    local move = engineFxBoltMove == true
    local want = (b.key ~= nil and b.key ~= "C" and b.key ~= "M") and ("bolt_" .. b.key) or "bolt"
    local name = move and "bolt_trail" or (idx[want] ~= nil and want or "bolt")
    if idx[name] == nil then return nil end
    local rig = FX.freeRig(FX.bolts, os.clock())
    if rig == nil then return nil end
    local a = Vector(b.from.x, b.from.y + FX.RIG_LIFT, b.from.z)
    local z = Vector(b.to.x, b.to.y + FX.RIG_LIFT, b.to.z)
    local dx, dy, dz = z.x - a.x, z.y - a.y, z.z - a.z
    local d = math.sqrt(dx * dx + dy * dy + dz * dz)
    if d < 0.05 then return nil end
    local rot = Vector(-math.deg(math.asin(dy / d)), math.deg(FX.atan2(dx, dz)), 0)
    local fly = move and (FX.BOLT_FRAMES / 60) or FX.BOLT_HIT
    FX.rigGo(rig, a, rot, move and 1 or d, nil, idx[name], at, at + FX.BOLT_LEN + fly + FX.RIG_TAIL, gen)
    if move then FX.boltMove(rig, a, z, at, gen, idx.bolt_impact) end
    return os.clock() + at + fly, name, d
  end
  -- the fallback's flight: a straight move, one setPosition a frame, then the impact at the target
  function FX.boltMove(rig, a, z, at, gen, impact)
    local use, o = rig.use, rig.o
    local step = 0
    local function hop()
      if FX.gen ~= gen or rig.use ~= use or o.isDestroyed() then return end
      step = step + 1
      local t = step / FX.BOLT_FRAMES
      o.setPosition(Vector(a.x + (z.x - a.x) * t, a.y + (z.y - a.y) * t, a.z + (z.z - a.z) * t))
      if step < FX.BOLT_FRAMES then Wait.frames(hop, 1)
      elseif impact ~= nil and o.AssetBundle ~= nil then pcall(o.AssetBundle.playTriggerEffect, impact) end
    end
    Wait.time(function() Wait.frames(hop, 1) end, at)
  end
  -- the bolts flown (FX.dispatch, before the board's other events): each target's first impact becomes its hit time,
  -- as the lunge's, so its damage, hit or death lands then. hits: the lunge's (copied, never changed). -> hit times
  function FX.boltsFire(bolts, gen, hits, last)
    local out = {}
    for k, v in pairs(hits) do out[k] = v end
    last.bolts = last.bolts or {}
    for i, b in ipairs(bolts) do
      local at = FX.RIG_LEAD + (i - 1) * FX.BOLT_STEP + (b.flight and FX.FLIGHT_AT or 0)
      local imp, name, d = FX.boltPlay(b, at, gen)
      if imp ~= nil and not b.flight and out[b.tgt] == nil then out[b.tgt] = imp end
      last.bolts[#last.bolts + 1] = { name = name, at = at, d = d, tgt = b.tgt, flight = b.flight, key = b.key,
        fx = b.from.x, fz = b.from.z, tx = b.to.x, tz = b.to.z }
    end
    return out
  end
  -- a burst (docs/sounds.md "Bursts"): the engineSounds key for n of a kind at once, the largest <kind>_x<N> with a
  -- pick and N at or under n, never over FX.BURST_MAX; the plain kind for 1 or when none fits
  function FX.burst(kind, n)
    local top = math.min(math.floor(tonumber(n) or 1), FX.BURST_MAX)
    for b = top, 2, -1 do
      local key = kind .. "_x" .. b
      if FX.picked(key) then return key end
    end
    return kind
  end
  -- a sound kind with something to play (engineSounds: a link or a bundle name) and the table's sounds on
  function FX.picked(k)
    local pick = engineSounds ~= nil and engineSounds[k]
    return not engineSoundsMuted and type(pick) == "string" and pick ~= ""
  end
  -- an instant (k "ins") or a sorcery ("sor") that resolved on this board: the bridge's rsv names it (2026-11-12, the
  -- user: "only play if not countered"; before, it played on the cast). The bridge alone can tell: a spell countered,
  -- fizzled, exiled from the stack or a copy leaves the stack just as one that resolved does. Never one ctrd names.
  function FX.resolvedOf(m, k)
    local ctrd = {}
    for _, id in ipairs(m.ctrd or {}) do ctrd[id] = true end
    for _, x in ipairs(m.rsv or {}) do
      if x.k == k and x.id ~= nil and not ctrd[x.id] then return true end
    end
    return false
  end
  -- a Treasure token (the treasure and treasurespend sounds, 2026-11-13): a token whose type line has the Treasure
  -- subtype (the bridge's tl, "Artifact — Treasure": a copy or a renamed one counts, a creature token named Treasure
  -- doesn't); with no type line, by Forge's name for it. Never a face-down card (its details are hidden)
  function FX.isTreasure(card)
    if not card.tok or card.fd then return false end
    local tl = tostring(card.tl or "")
    local dash = tl:find("—", 1, true)
    if dash ~= nil then return (" " .. tl:sub(dash + #"—") .. " "):find(" Treasure ", 1, true) ~= nil end
    if tl ~= "" then return false end
    return card.n == "Treasure Token" or card.n == "Treasure"
  end
  -- a jump, not a play: the next board only gives the effects a new start (the table was sent again, "started")
  function engineEffectsJump() FX.jumpNext = true end
  -- for calibrating on the real table (real-table check 2): one slot on a card (engine id) or a player's spot (a
  -- colour) for 3 s; kind = "ring", "burst" or "smoke"; or a kind of the effect bundle (FX.RIG_NAME: "death", "wipe",
  -- "exile", ...) plays that on a rig (looked for again first, so a bundle put on the table mid-game shows)
  -- (2026-11-12, for the live checks of docs/particle-fx-spec.md: "bolt" flies one from id to `to`, a card or a colour,
  -- in colour key `key`; "wave" sweeps from colour id's side in key `to`, W U B R G C M)
  function engineFxTest(kind, id, to, key)
    if not FX.built then FX.build() end
    local spotOf = function(x) return enginePlanned[x] or (engineObjs[x] ~= nil and not engineObjs[x].isDestroyed() and engineObjs[x].getPosition())
      or (enginePlayerSpot ~= nil and LIFE_TRACKERS[x] ~= nil and enginePlayerSpot(x)) or nil end
    local spot = spotOf(id)
    if not spot then return "no such card or colour on the table" end
    local seat = (engineMeta[id] and engineMeta[id].color) or (LIFE_TRACKERS[id] ~= nil and id) or nil
    if kind == "bolt" or kind == "wave" then
      if FX.rigs == nil or (#FX.rigs == 0 and #FX.bolts == 0) or (kind == "bolt" and FX.boltIdx == nil) or (kind == "wave" and FX.rigIdx == nil) then FX.findRigs() end
      if kind == "bolt" then
        local dest = to and spotOf(to)
        if not dest then return "no such target" end
        return FX.boltPlay({ from = spot, to = dest, key = key }, FX.RIG_LEAD, FX.gen) and "shown" or "no free bolt rig with that bolt"
      end
      local e = FX.waveEvent(seat, to, 3)
      if e == nil then return "no wave in the effect bundle, or no seat " .. tostring(id) end
      return FX.rigPlay(e, e.spot, 0, FX.gen) and "shown" or "no free effect bundle rig"
    end
    if FX.RIG_NAME[kind] ~= nil then
      if FX.rigs == nil or #FX.rigs == 0 or FX.rigIdx == nil then FX.findRigs() end
      if FX.rigPlay({ kind = kind, seat = seat }, spot, 0, FX.gen) == nil then return "no free effect bundle rig with " .. kind end
      return "shown"
    end
    if FX.car == nil then return "no life counter to carry the effects" end
    FX.slotUntil[1] = os.clock() + 3
    FX.start("eng_fx_1", { spot = spot, seat = seat, phases = { { t = 0, img = kind or "ring", col = "#FFFFFFE6", size = 1.0 } }, stop = 3, text = "×3" }, 0)
    return "shown"
  end
  -- the kinds "mtg fx test <kind>" takes (the host's chat command for the two-player check, docs/two-player-check.md):
  -- every effect-bundle kind, and "wave"; sorted
  function engineFxTestKinds()
    local out = { "wave" }
    for k in pairs(FX.RIG_NAME) do out[#out + 1] = k end
    table.sort(out)
    return out
  end
  -- Route B: the trigger effect `name` of the sound object (GM notes "engine:sounds", the mtg-sounds bundle) played;
  -- false when there is none on the table, its bundle is still loading or has no effect of that name. With none on the
  -- table, one look over every object each 5 s at most (not one per board); one being retired is passed over.
  function FX.sndBundle(name, force, now)
    if FX.sndObj == nil or FX.sndObj.isDestroyed() then
      FX.sndObj, FX.sndIdx = nil, nil
      if force or now - (FX.sndScanAt or -100) >= 5 then
        FX.sndScanAt = now
        for _, o in ipairs(getObjects()) do
          if o.getGMNotes() == "engine:sounds" and not (FX.retiring and FX.retiring[o.getGUID()]) then FX.sndObj = o end
        end
      end
    end
    local o = FX.sndObj
    if o == nil or o.AssetBundle == nil then return false end
    -- (an empty list is a bundle still loading: asked again with the next sound, not kept as "no effects")
    if FX.sndIdx == nil then
      local okList, list = pcall(o.AssetBundle.getTriggerEffects)
      if okList and type(list) == "table" and #list > 0 then
        FX.sndIdx = {}
        for _, t in ipairs(list) do if t.name ~= nil then FX.sndIdx[t.name] = t.index end end
      end
    end
    local idx = FX.sndIdx and FX.sndIdx[name]
    return idx ~= nil and pcall(o.AssetBundle.playTriggerEffect, idx)
  end
  -- whether the board's sound (kind, n of it) would go out through the sound bundle (a name, or engineSoundRoute
  -- "bundle" with a sound object found): FX.dispatch then sends it with its rig's trigger, not before
  -- (and with an effect of that name, once the bundle has said its names: else it falls back to the music player, which
  -- isn't held back)
  function FX.sndLeads(kind, n)
    local key = FX.burst(kind, n)
    local pick = engineSounds ~= nil and engineSounds[key]
    if type(pick) ~= "string" then return false end
    local link = pick:find("^https?://") ~= nil
    if link and engineSoundRoute ~= "bundle" then return false end
    local o = FX.sndObj
    if o == nil or o.isDestroyed() then return false end
    return FX.sndIdx == nil or FX.sndIdx[link and key or pick] ~= nil
  end
  -- M5 sounds (design section 6), at most one per board: each kind at most every 0.3 s, any two 0.15 s apart.
  -- engineSounds[kind]: nil or "" = silent (FX.picked); a link (https://...) plays through the table's music player
  -- (route A, shared by everyone); a name plays that trigger effect of the sound object whose GM notes are
  -- "engine:sounds" (route B); with engineSoundRoute "bundle" a link plays its key's trigger effect there when the
  -- sound object has one (the mtg-sounds bundle names its effects after the keys), else the link. force (mtg sounds test) skips the spacing. n: how many at once, for the bursts (FX.burst: death_x4 for 5 deaths;
  -- the spacing stays the kind's). True if it played. engineSoundLog: "clip route" (death_x4 music), for the tests.
  function engineSoundPlay(kind, force, n)
    if not FX.picked(kind) then return false end
    local key = FX.burst(kind, n)
    local pick = engineSounds[key]
    local now = os.clock()
    if not force and (now - (FX.sndAt[kind] or -100) < 0.3 or now - FX.sndLast < 0.15) then return false end
    local route
    local link = pick:find("^https?://") ~= nil
    -- (route B: a name; with engineSoundRoute "bundle", a link's own key too, when the sound object has it; else, and
    -- whenever the bundle can't play it, the link through the music player)
    if (not link or engineSoundRoute == "bundle") and FX.sndBundle(link and key or pick, force, now) then
      route = "bundle"
    elseif not link then return false
    else
      if MusicPlayer == nil then return false end
      -- (the players' own music is never cut while it plays: a clip of theirs that is playing; a clip of ours is titled
      -- "MTG effect: ..."; a paused one is replaced and stays in their music library. Live check 2026-11-11: TTS loads a
      -- save's track paused, so keeping paused tracks silenced every table sound on the playgroup's own save)
      local okBusy, busy = pcall(function()
        local clip = MusicPlayer.getCurrentAudioclip() or {}
        local theirs = tostring(clip.url or "") ~= "" and tostring(clip.title or ""):sub(1, 10) ~= "MTG effect"
        return theirs and MusicPlayer.player_status == "Play"
      end)
      if not okBusy or busy then return false end
      -- (played once the player holds this very clip and has loaded it: right after setCurrentAudioclip, loaded can
      -- still be the last clip's; and only if no newer sound has replaced it since, the newest wins)
      -- (by its link, or by its title should TTS hand the link back spelled another way)
      FX.sndSeq = (FX.sndSeq or 0) + 1
      local seq, title = FX.sndSeq, "MTG effect: " .. key
      local function ours()
        local okClip, clip = pcall(MusicPlayer.getCurrentAudioclip)
        return FX.sndSeq == seq and okClip and clip ~= nil and (clip.url == pick or clip.title == title)
      end
      -- (live check 2026-11-11: when a clip ends, TTS goes on to the next track in the players' music library and plays
      -- it. So ours plays with repeat on, which keeps TTS on it, and is paused just before its length (engineSoundLen)
      -- runs out; TTS gives no sign when a clip loops. The players' repeat setting comes back afterwards. A clip
      -- loaded too late to go with its board (2 s) isn't played; TTS starts a loaded clip by itself, so it is paused
      -- once it does, in the same way)
      local setAt = os.clock()
      local function finish()
        if FX.sndSeq ~= seq then return end
        if ours() then MusicPlayer.pause() end
        if FX.sndRepeat ~= nil then MusicPlayer.repeat_track = FX.sndRepeat FX.sndRepeat = nil end
      end
      -- (not to be played: paused once TTS starts it, a minute at most; also for a clip still loading after 30 s)
      local function whenStarted()
        Wait.condition(finish, function() return FX.sndSeq ~= seq or MusicPlayer.player_status == "Play" end, 60, finish)
      end
      local ok = pcall(function()
        if FX.sndRepeat == nil then FX.sndRepeat = MusicPlayer.repeat_track == true end
        MusicPlayer.repeat_track = true
        MusicPlayer.setCurrentAudioclip({ url = pick, title = title })
        Wait.condition(function()
          if not ours() then return end
          if os.clock() - setAt > 2 then whenStarted() return end
          MusicPlayer.play()
          -- (0.25 s early: live, the pause came 0.18 s late, and past the end repeat starts the clip again)
          Wait.time(finish, (engineSoundLen[key] or 2) - 0.25)
        end, function() return FX.sndSeq ~= seq or (ours() and MusicPlayer.loaded == true) end, 30, whenStarted)
      end)
      -- (a set that failed still gives the players' repeat setting back, verifier 2026-11-11)
      if not ok then pcall(finish) return false end
      route = "music"
    end
    FX.sndAt[kind], FX.sndLast = now, now
    engineSoundLog = engineSoundLog or {}
    engineSoundLog[#engineSoundLog + 1] = key .. " " .. route
    if #engineSoundLog > 50 then table.remove(engineSoundLog, 1) end
    return true
  end
  local function result(c, text, color, outline, hold, size)
    if engineEffectsOff[c] or Player[c] == nil or not Player[c].seated then return end
    engineUI.setValue("eng_result_" .. c, text)
    -- (a long line smaller: "<NAME> WINS THE GAME" ran past the 1600-wide banner at 120)
    engineUI.setAttribute("eng_result_" .. c, "fontSize", tostring(size or 120))
    engineUI.setAttribute("eng_result_" .. c, "color", color)
    engineUI.setAttribute("eng_result_" .. c, "outline", outline)
    -- (not UI.show: it showed the text to every player, VICTORY over DEFEAT, playtest 2026-10-23)
    engineUI.setAttribute("eng_result_" .. c, "active", "true")
    -- (one mark per player: a banner shown to two players at once hid only the second one's)
    FX.resultMark = FX.resultMark or {}
    FX.resultMark[c] = (FX.resultMark[c] or 0) + 1
    local mark = FX.resultMark[c]
    Wait.time(function() if FX.resultMark[c] == mark then engineUI.setAttribute("eng_result_" .. c, "active", "false") end end, hold)
  end
  -- (another use of the banner takes it over: a result's pending hide leaves it alone, engineRejoin.banner)
  engineFxResultTaken = function(c) FX.resultMark = FX.resultMark or {} FX.resultMark[c] = (FX.resultMark[c] or 0) + 1 end
  local function seatedColors(m)
    local out = {}
    for _, pl in ipairs(m.players or {}) do if pl.color and Player[pl.color] ~= nil and Player[pl.color].seated then out[#out + 1] = pl.color end end
    return out
  end
  -- the owner's graveyard pile flashes violet; "xN" on it when several died at once (a board wipe shows once)
  -- (a graveyard of one card is that card, not a pile: then the card that died lights up)
  -- (the dead cards slide onto the pile and the pile is rebuilt over the next ~30 frames: it lights up once they have
  -- landed; it keeps looking for a second, then settles for the card itself)
  local function deathFlash(color, n, ids, tries)
    if engineAnimOff then return end -- (the host turned table animations off)
    Wait.frames(function()
      -- (the pile engineZonePile keeps under "graveyard:<colour>", not a scan of every object on the table)
      local target = engineObjs["graveyard:" .. color]
      if target ~= nil and (target.isDestroyed() or target.getGMNotes() ~= "engine:graveyard:" .. color) then target = nil end
      if target == nil and (tries or 0) < 4 then return deathFlash(color, n, ids, (tries or 0) + 1) end
      if target == nil then
        for _, id in ipairs(ids) do local o = engineObjs[id] if target == nil and o ~= nil and not o.isDestroyed() then target = o end end
      end
      engineFxFlashed = target and tostring(target.getGMNotes()) or "none" -- (what lit up, for the tests)
      if target == nil then return end
      target.highlightOn(FX.VIOLET, 1.2)
      if n > 1 then
        target.createButton({ click_function = "engineNoop", function_owner = Global, label = "x" .. n, position = { 0, 0.6, 0 },
          rotation = { 0, 0, 0 }, width = 520, height = 380, font_size = 300, color = { 0.25, 0.08, 0.4, 0.9 }, font_color = { 1, 1, 1 }, tooltip = "" })
        Wait.time(function() if target ~= nil and not target.isDestroyed() then target.clearButtons() end end, 1.4)
      end
    end, (tries or 0) == 0 and 40 or 15)
  end
  function engineEffects(m)
    if not engineBoardNew then return end -- (a redraw of the same board: nothing happened)
    local prev = FX.prev
    local now = { bf = {}, gy = {}, ex = {}, ew = {}, stack = {}, status = {}, life = {}, turn = tonumber(m.turn) }
    for _, pl in ipairs(m.players or {}) do
      local c = pl.color
      if c ~= nil then
        now.status[c] = pl.status
        now.life[c] = pl.life
        -- (its spot on this board, for the effects; a token drawn as part of a group has its group's spot)
        for _, card in ipairs(pl.battlefield or {}) do
          now.bf[card.id] = { owner = c, tok = card.tok, pos = enginePlanned[card.id] or (engineGroupOf[card.id] ~= nil and enginePlanned[engineGroupOf[card.id]]) or nil,
            dmg = tonumber(card.dmg) or 0, ctr = card.ctr, fd = card.fd, tr = FX.isTreasure(card) or nil }
        end
        for _, card in ipairs(pl.graveyard or {}) do now.gy[card.id] = c end
        for _, card in ipairs(pl.exile or {}) do now.ex[card.id] = c if card.ew ~= nil then now.ew[card.id] = card.ew end end
      end
    end
    for i, st in ipairs(m.stack or {}) do now.stack[i] = st end
    -- (a board that leaves a zone out because it didn't change: carry the last one over)
    for _, pl in ipairs(m.players or {}) do
      local c = pl.color
      if c ~= nil and prev ~= nil then
        if pl.battlefield == nil then for id, x in pairs(prev.bf) do if x.owner == c then now.bf[id] = x end end end
        if pl.graveyard == nil then for id, x in pairs(prev.gy) do if x == c then now.gy[id] = x end end end
        if pl.exile == nil then for id, x in pairs(prev.ex or {}) do if x == c then now.ex[id] = x end end end
      end
    end
    -- a rewind, a bridge resume or a table resend is a jump, not a play: the bridge says so (jump), and until it does
    -- the turn going down, the newest restore point going down or a newly approved rewind vote say it too
    local r = m.rewind
    now.newest = (r and r.points and r.points[1] and tonumber(r.points[1].id)) or (prev and prev.newest) or nil
    now.approved = (r and r.vote and r.vote.status == "approved") and r.vote.id or nil
    local jump = m.jump == true or FX.jumpNext
    if prev ~= nil and ((now.turn ~= nil and prev.turn ~= nil and now.turn < prev.turn) or (now.newest ~= nil and prev.newest ~= nil and now.newest < prev.newest)
      or (now.approved ~= nil and now.approved ~= prev.approved)) then jump = true end
    FX.jumpNext = false
    FX.prev = now
    if not FX.built then FX.build() end -- (the first board of a game: the effect panels, once)
    if prev == nil or m.gameOver and prev.over then now.over = m.gameOver return end
    now.over = m.gameOver
    if jump then
      -- (and a player the rewind brought back gets their life counter lit again)
      for c, tint in pairs(FX.dimmed) do
        local life = now.status[c] == "playing" and getObjectFromGUID(TRACK[c] or "")
        if life then life.setColorTint(tint) FX.dimmed[c] = nil end
      end
      engineFxLast = { died = {}, fx = {}, dropped = 0, jump = true }
      return
    end
    -- exiled: battlefield -> exile, by the exile zone or by the bridge's exd (the engine's word on the move: a token
    -- exiled ceases to exist, and no board shows it in exile). Sound only (design section 6).
    -- (and by the bridge's lv, every battlefield departure as the engine tells it, docs/particle-fx-spec.md section 3:
    -- exiled too when it says e; a token it says went to a hand, a library or the command zone is no death. Not with
    -- "mtg fx off": then the deaths, exiles and sounds are exactly the table's before lv)
    local exd, exiledIds = {}, {}
    for _, id in ipairs(m.exd or {}) do exd[id] = true end
    local lv = engineFxMode ~= "off" and FX.lvOf(m) or {}
    for id, x in pairs(lv) do if x.to == "e" then exd[id] = true end end
    for id in pairs(prev.bf) do
      if now.bf[id] == nil and (now.ex[id] ~= nil or exd[id]) then exiledIds[#exiledIds + 1] = id end
    end
    -- deaths: battlefield -> its owner's graveyard, and tokens that left the battlefield (they go nowhere) but not to exile
    local died, diedIds = {}, {}
    for id, x in pairs(prev.bf) do
      local away = lv[id] ~= nil and (lv[id].to == "h" or lv[id].to == "l" or lv[id].to == "c")
      if now.bf[id] == nil and (now.gy[id] ~= nil or (x.tok and not exd[id] and now.ex[id] == nil and not away)) then
        local c = now.gy[id] or x.owner
        died[c] = (died[c] or 0) + 1
        diedIds[c] = diedIds[c] or {}
        diedIds[c][#diedIds[c] + 1] = id
      end
    end
    for c, n in pairs(died) do deathFlash(c, n, diedIds[c]) end
    engineFxLast = { died = died, fx = {}, dropped = 0 }
    -- countered: a spell on the last board's stack whose card the bridge's ctrd names (the cards its log said "is
    -- countered" of since the last board). Not from the stack itself: Forge's stack words name the target ("Counter
    -- Fury.", no "counter target") and its stack lists no spell targets, so the pop-up never fired, live check
    -- 2026-11-12. A spell is the bridge's spell (a permanent spell) or sp (an instant or a sorcery: spell is false for
    -- any spell with spell text, so a countered instant had no pop-up before 2026-11-11)
    local ctrd, countered = {}, {}
    for _, id in ipairs(m.ctrd or {}) do ctrd[id] = true end
    for _, st in ipairs(prev.stack) do
      if st.src ~= nil and ctrd[st.src] then countered[st.id] = true end
    end
    for _, st in ipairs(prev.stack) do
      if countered[st.id] and (st.spell or st.sp) and panelReadyForPopup() then
        local stc = st.src and not st.fd and engineStatic[st.src] or nil
        engineSetImage("eng_pop_img", engineUiImage(st.f or (stc and stc.f) or ENGINE_BACK))
        engineUI.setValue("eng_pop_who", "COUNTERED: " .. tostring(st.n))
        engineUI.setAttribute("eng_pop_who", "color", "#FF6B5A")
        engineUI.setValue("eng_pop_text", " ")
        enginePopOpen()
        popToken = popToken + 1
        local token = popToken
        popShown = nil
        Wait.time(function()
          engineUI.setAttribute("eng_pop_who", "color", "#FFD27A")
          if popToken == token then engineUI.setAttribute("eng_pop", "active", "false") end
        end, 1.8)
        break
      end
    end
    -- knocked out (lost, or conceded: the engine's "conceded" got no banner before step 4): DEFEAT for them,
    -- "<NAME> IS OUT" for the others; their life counter goes dark
    for c, status in pairs(now.status) do
      if status ~= nil and status ~= "playing" and prev.status[c] == "playing" then
        for _, viewer in ipairs(seatedColors(m)) do
          if viewer == c then result(viewer, "DEFEAT", "#C9A3FF", "#1a0730E0", 3)
          elseif not m.gameOver then result(viewer, string.upper(c) .. " IS OUT", "#FF8A7A", "#2a0700E0", 2) end
        end
        local life = getObjectFromGUID(TRACK[c] or "")
        if life ~= nil and FX.dimmed[c] == nil then FX.dimmed[c] = life.getColorTint() life.setColorTint(FX.OUT) end
      end
    end
    -- game over: VICTORY for the winner, DEFEAT for everyone else (2.5 s after the knock-out, as Arena), for 2 s; then
    -- who won, for 4 s, to everyone (the user, 2026-11-09, item 14); no winner: DRAW, then "THE GAME IS A DRAW"
    if m.gameOver and not prev.over then
      local overGen = FX.gen -- (a New game within the 6.5 s bumps it: the old game's banners are not shown over the new one)
      Wait.time(function()
        if overGen ~= FX.gen then return end
        for _, viewer in ipairs(seatedColors(m)) do
          if m.winner == nil then result(viewer, "DRAW", "#E8E2D0", "#1a1a1aE0", 2)
          elseif engineWonBy(m, viewer) then result(viewer, "VICTORY", "#FFD27A", "#2a1600E0", 2)
          else result(viewer, "DEFEAT", "#C9A3FF", "#1a0730E0", 2) end
        end
        Wait.time(function()
          if overGen ~= FX.gen then return end
          local said = engineWinsWords(m) -- (a Two-Headed Giant team's: "WHITE + RED WIN THE GAME")
          for _, viewer in ipairs(seatedColors(m)) do result(viewer, said, "#FFD27A", "#2a1600E0", 4, #said > 20 and 72 or 96) end
        end, 2)
      end, 2.5)
    end
    -- step 4: the table effects and their sound (nothing found = no UI call at all)
    local counteredSt = {} -- (the spells countered, as the pop-up takes them: for the bundle's "countered" effect)
    for _, st in ipairs(prev.stack) do if countered[st.id] and (st.spell or st.sp) then counteredSt[#counteredSt + 1] = st end end
    local okFx, errFx = pcall(engineFxBoard, m, prev, now, diedIds, exiledIds, counteredSt, lv)
    if not okFx then print("[MTG] table effects: " .. tostring(errFx)) end
  end
  -- a new game: the life counters light up again, nothing carried over (an effect still showing goes off)
  function engineEffectsReset()
    for c, tint in pairs(FX.dimmed) do
      local life = getObjectFromGUID(TRACK[c] or "")
      if life ~= nil then life.setColorTint(tint) end
    end
    FX.dimmed, FX.prev = {}, nil
    FX.gen = FX.gen + 1
    for id in pairs(FX.slotOn) do FX.toggle(id, false) end
    FX.slotOn, FX.slotUntil, FX.slotText, FX.built, FX.jumpNext = {}, {}, {}, false, false
    FX.rigsReset()
  end
end

-- where a board update spends its time (engineProfile.sect: name -> total ms; read over the debug channel)
local sectAt = 0
local function sect(name)
  local now = os.clock()
  local S = engineProfile and engineProfile.sect
  if S ~= nil and name ~= nil then S[name] = (S[name] or 0) + (now - sectAt) * 1000 end
  sectAt = now
end

-- A seat's hand on the table (stress catalog D): the first ENGINE_HAND_SHOW cards, in the engine's order; the rest are
-- one "+N more in hand" card beside the library, which opens the Engine panel (engineHandMoreClick: the panel plays
-- them). A big draw spawns at most ENGINE_HAND_SPAWNS new hand cards a frame, the rest on the frames after (one redraw
-- a frame while some wait). The hand counter keeps the engine's count (engineHandCount). pend: the seat's held draws,
-- still on top of the library. Returns how many are folded.
ENGINE_HAND_SHOW = 40
ENGINE_HAND_SPAWNS = 12
engineHandRedrawDue = false
-- lib: the library's new count. Drawn cards (as many new hand cards, the last ones, as the library lost) are the real
-- cards leaving the library face down and sliding into the hand, where only their owner sees their faces (they used
-- to be a plain back flying there and vanishing while the real card appeared in the hand, the player 2026-12-03).
function engineHandPlace(color, g, hand, pend, seen, lib)
  local fresh = 0
  for i, c in ipairs(hand) do
    if i <= ENGINE_HAND_SHOW and engineObjs[c.id] == nil and not engineSpawning[c.id] and not (pend ~= nil and heldIn(pend.draw, c.id)) then fresh = fresh + 1 end
  end
  local drop = (lib ~= nil and not engineAnimOff and engineLibraryDrop ~= nil) and engineLibraryDrop(color, lib) or 0
  local flyFrom, flown = fresh - math.min(drop, fresh, ENGINE_HAND_SPAWNS), 0
  local shown, spawned, folded, waiting = 0, 0, 0, false
  for _, c in ipairs(hand) do
    if pend ~= nil and heldIn(pend.draw, c.id) then seen[c.id] = true -- still on top of the library
    elseif shown >= ENGINE_HAND_SHOW then folded = folded + 1
    else
      shown = shown + 1
      local new = engineObjs[c.id] == nil and not engineSpawning[c.id]
      if new then spawned = spawned + 1 end
      if spawned > ENGINE_HAND_SPAWNS then waiting = true
      else
        local meta = { zone = "hand", color = color }
        if new and spawned > flyFrom then
          meta.from, meta.k = g.lib + Vector(0, 1.6, 0), flown
          flown = flown + 1
        end
        place(c, g.handPos + Vector(0, 1, 0), Vector(0, g.rotY, 0), seen, color, meta)
      end
    end
  end
  if engineDrawFlown ~= nil then engineDrawFlown[color] = flown end
  if waiting and not engineHandRedrawDue then
    engineHandRedrawDue = true
    Wait.frames(function() engineHandRedrawDue = false if lastTable ~= nil then engineRender(lastTable) end end, 1)
  end
  if folded > 0 then
    local id = "hand:more:" .. color
    local label = "+" .. folded .. "\nmore"
    place({ id = id, n = "+" .. folded .. " more in hand", tl = color .. "'s hand (" .. (shown + folded) .. " cards)",
      tx = "The first " .. ENGINE_HAND_SHOW .. " cards of " .. color .. "'s hand are in their hand zone; these " .. folded .. " are not. Click to open the Engine panel: it plays every card in your hand.",
      f = ENGINE_BACK, b = ENGINE_BACK }, onTable(g.lib + g.right * 2.6, 0.2), Vector(0, g.rotY, 0), seen, nil, { zone = "handmore", color = color })
    local o = engineObjs[id]
    if o ~= nil and not o.isDestroyed() then
      local b = (o.getButtons() or {})[1]
      if b == nil then
        o.createButton({ click_function = "engineHandMoreClick", function_owner = Global, label = label, position = { 0, 0.3, 0 },
          width = 900, height = 1300, font_size = 260, color = { 0.1, 0.1, 0.12, 0.85 }, font_color = { 1, 0.85, 0.3 }, tooltip = "Open the Engine panel" })
      elseif b.label ~= label then o.editButton({ index = 0, label = label }) end
    end
  end
  return folded
end

-- pcall that says what failed (a bare pcall left a broken banner or timer check without a trace in the table log); a
-- global, not a local: the main chunk is near its local limit
function enginePcallLog(name, f, ...)
  local ok, err = pcall(f, ...)
  if not ok then print("[MTG] " .. name .. ": " .. tostring(err)) end
  return ok
end

function engineRender(m)
  if m == nil then return end
  if engineFixHolds ~= nil and engineFixHolds(m) then return end -- (a manual fix has the engine paused: the board waits)
  sect()
  mergeStatic(m)
  engineBoardDiff(m)
  detectPending(m)
  if engineMarkSpecial ~= nil then enginePcallLog("special cards", engineMarkSpecial, m) end
  if enginePeekIndex ~= nil then
    local okPk, errPk = pcall(enginePeekIndex, m)
    if not okPk then print("[MTG] face-down peek: " .. tostring(errPk)) end
  end
  if engineMillDetect ~= nil then enginePcallLog("mill detect", engineMillDetect, m) end
  -- (an answered combat question's picks are drawn until the engine's next board says what came of them)
  if m ~= lastTable then engineCombatHeld = {} end
  lastTable = m
  if engineCheckDue ~= nil then enginePcallLog("turn check", engineCheckDue, m) end
  -- losses and the winner are announced to everyone ("you win the game" cards and "can't lose" effects are the
  -- engine's rules: a player at 0 life who can't lose stays "playing")
  engineStatusSeen = engineStatusSeen or {}
  for _, pl in ipairs(m.players or {}) do
    local was = engineStatusSeen[pl.color or pl.slot]
    if was ~= nil and was ~= pl.status and (pl.status == "lost" or pl.status == "conceded") then
      broadcastToAll("[MTG] " .. tostring(pl.name or pl.color) .. (pl.status == "conceded" and " has conceded." or " has lost the game."), {1, 0.45, 0.35})
    end
    engineStatusSeen[pl.color or pl.slot] = pl.status
  end
  if m.gameOver and not engineOverAnnounced then
    engineOverAnnounced = true
    -- (the bridge's why already names the winner, or says "a draw": said once, "GAME OVER - Blue wins! (AI 1 is at 0
    -- life. Blue wins)" said it twice, review 2026-11-09)
    broadcastToAll("[MTG] GAME OVER - " .. (m.overWhy and (tostring(m.overWhy) .. ".") or (m.winner and (engineNameOf(m.winner) .. " wins!") or "draw.")), {1, 0.85, 0.3})
    if engineGameOverBanner ~= nil then engineGameOverBanner(m) end
    -- (and every question still open closes: "Your priority" stayed up under GAME OVER after a concession, Kykar re-test
    -- new bug 8)
    for c in pairs(enginePrompts) do
      local okClose, errClose = pcall(engineOnPrompt, { color = c, promptId = nil })
      if not okClose then print("[MTG] game over: " .. tostring(errClose)) end
    end
  elseif not m.gameOver then engineOverAnnounced = false end
  sect("status")
  if engineTakeFromPiles ~= nil then pcall(engineTakeFromPiles, m) end
  sect("takeFromPiles")
  keepStashed()
  sect("keepStashed")
  local seen = {}
  enginePlanned = {}
  engineGroupList, engineSubDrawn = {}, {} -- (groupTokens draws them again; a token gone from the board leaves them)
  -- every card something is attached to, on any battlefield (an aura can sit on another player's token)
  local allHosts = {}
  for _, pl in ipairs(m.players or {}) do for _, c in ipairs(pl.battlefield or {}) do if c.att ~= nil then allHosts[c.att] = true end end end
  -- a curse on another player (the bridge's attP, Forge's attachedToPlayer) lies on that player's mat, with their other
  -- permanents, not loose among its controller's (docs/readability-audit-2026-11-12.md E9)
  -- (only onto a player this board still draws: a curse on an eliminated player stays in its controller's rows, or it
  -- would be drawn nowhere and cleaned up)
  local cursed, onOther, present = {}, {}, {}
  for _, pl in ipairs(m.players or {}) do if pl.color ~= nil then present[pl.color] = true end end
  for _, pl in ipairs(m.players or {}) do
    for _, c in ipairs(pl.battlefield or {}) do
      if c.att == nil and c.attP ~= nil and c.attP ~= pl.color and present[c.attP] and seatGeometry(c.attP) ~= nil then
        cursed[c.attP] = cursed[c.attP] or {}
        table.insert(cursed[c.attP], c)
        onOther[c.id] = true
      end
    end
  end
  -- an aura or equipment lies with its host, on the host's seat: AI 3's Coercive Impetus on AI 1's Craw Wurm was drawn
  -- with AI 3's turn and step onto AI 1's next creature, and White's Mark of the Rani on AI 2's creature lay loose on
  -- White's side (hand test Mairsil bug 25); it stays its controller's card (attCtl: its clicks, its meta colour)
  local hostSeat, attachedOn, attCtl = {}, {}, {}
  for _, pl in ipairs(m.players or {}) do
    for _, c in ipairs(pl.battlefield or {}) do hostSeat[c.id] = (onOther[c.id] and c.attP) or pl.color end
  end
  for _, pl in ipairs(m.players or {}) do
    for _, c in ipairs(pl.battlefield or {}) do
      if c.att ~= nil and not onOther[c.id] and pl.color ~= nil then
        local at = hostSeat[c.att]
        if at == nil or not present[at] or seatGeometry(at) == nil then at = pl.color end
        attachedOn[at] = attachedOn[at] or {}
        table.insert(attachedOn[at], c)
        attCtl[c.id] = pl.color
      end
    end
  end
  for _, pl in ipairs(m.players or {}) do
    local color = pl.color
    local g = color and seatGeometry(color)
    if g ~= nil then
      engineColors[color] = true
      local creatures, others, lands, attached = {}, {}, {}, attachedOn[color] or {}
      for _, c in ipairs(pl.battlefield or {}) do
        if onOther[c.id] then -- (drawn on the cursed player's mat, below)
        elseif c.att ~= nil then -- (drawn with its host, attachedOn)
        elseif hasType(c, "Land") then lands[#lands + 1] = c
        elseif hasType(c, "Creature") then creatures[#creatures + 1] = c
        else others[#others + 1] = c end
      end
      for _, c in ipairs(cursed[color] or {}) do others[#others + 1] = c end
      creatures = groupTokens(creatures, seen, allHosts)
      others = groupTokens(others, seen, allHosts)
      -- cards carrying auras/equipment get room beside them; the attachments sit there at half size, stacked
      local hosts, perHost = {}, {}
      -- (hosts: each host's count of attachments, for its fan's step)
      for _, c in ipairs(attached) do hosts[c.att] = (hosts[c.att] or 0) + 1 end
      layoutRow(g, creatures, ROWS.creature, seen, color, hosts)
      layoutRow(g, others, ROWS.other, seen, color, hosts)
      layoutRow(g, lands, ROWS.land, seen, color, hosts)
      sect("battlefield")
      for _, c in ipairs(attached) do
        perHost[c.att] = (perHost[c.att] or 0) + 1
        local k = perHost[c.att]
        local host = enginePlanned[c.att] or gridPos(g, 0, ROWS.other)
        -- toward the next column (the space layoutRow left), first one level with the host's top, then downward
        -- (closer together past ENGINE_FAN.attach.show of them, so the fan stays its size: engineFanStep)
        local spot = host - g.right * (GRID.colStep * (0.5 + ATTACH.extraCols / 2)) + g.fwd * (0.8 - engineFanStep(hosts[c.att], ENGINE_FAN.attach) * (k - 1)) + Vector(0, 0.02 * k, 0)
        place(c, spot, Vector(0, g.rotY + (c.tap and 90 or 0), 0), seen, nil, { zone = "attached", color = attCtl[c.id] or color, host = c.att })
      end
      local pend = enginePending[color]
      local graveShown = pl.graveyard or {}
      if pend ~= nil and #pend.mill > 0 then
        -- held mills lie face up on top of the library, fanned toward the graveyard, so you see what is coming
        graveShown = {}
        local k = 0
        for _, c in ipairs(pl.graveyard or {}) do
          if heldIn(pend.mill, c.id) then
            k = k + 1
            local spot = g.lib + (g.grave - g.lib) * math.min(0.85, 0.25 + 0.12 * (k - 1)) + Vector(0, 0.6 + 0.05 * k, 0)
            place(c, spot, Vector(0, g.rotY, 0), seen, nil, { zone = "heldmill", color = color, from = g.lib + Vector(0, 1.6, 0), k = k })
          else graveShown[#graveShown + 1] = c end
        end
      end
      sect("attached")
      engineZonePile(color, "graveyard", engineWithoutSpecial(graveShown), g.grave, g.rotY, seen)
      engineZonePile(color, "exile", engineWithoutSpecial(pl.exile or {}), g.lib + g.libFwd * 4.16, g.rotY, seen)
      sect("piles")
      local labels = TAX_LABELS[color] or {}
      local k = 0
      for _, c in ipairs(pl.command or {}) do
        local base = nil
        -- (a dungeon has its own spot past the second tax label, the way from the first to the second once more: on a
        -- label it covered a partner commander, docs/planechase-dungeon-engine-spec.md D7)
        if hasType(c, "Dungeon") then
          local first, second = getObjectFromGUID(labels[1] or ""), getObjectFromGUID(labels[2] or "")
          if first ~= nil and second ~= nil then base = second.getPosition() + (second.getPosition() - first.getPosition())
          else base = g.lib - g.libFwd * 2.6 end
        else
          k = k + 1
          local label = getObjectFromGUID(labels[k] or "")
          if label ~= nil then base = label.getPosition()
          elseif k > #labels and #labels > 0 then base = engineExtraCommandSpot(g, labels, k - #labels)
          else base = g.lib end
        end
        -- (the dropped spot only while it is being cast; a commander that came back goes to its command zone,
        -- playtest 2026-10-26: Kenrith back in the command zone was still drawn where it had been on the battlefield)
        place(c, (engineManualPlay[c.id] and engineManual[c.id]) or onTable(base), Vector(0, g.rotY, 0), seen, nil, { zone = "command", color = color })
      end
      local heldDraw = enginePendingCount(color)
      if pl.hand ~= nil and g.handPos ~= nil and Player[color].seated then engineHandPlace(color, g, pl.hand, pend, seen, (pl.library or 0) + heldDraw) end
      sect("commandHand")
      engineLibraryDeck(color, g, (pl.library or 0) + heldDraw, seen)
      sect("library")
    end
  end
  -- the planes in play (Planechase, docs/planechase-dungeon-engine-spec.md P9): at the table's centre, raised over the
  -- life trackers, larger, turned to read from the planar controller's seat; that player's buttons on it are a
  -- permanent's (the planar die's roll, as the ability boxes draw them), and a roll's result is a banner
  -- (enginePlanarBanner)
  for i, pc in ipairs(m.planes or {}) do
    local pg = pc.ctl and seatGeometry(pc.ctl) or nil
    place(pc, Vector(4.6 * (i - (#m.planes + 1) / 2), 2.4, 0), Vector(0, ((pg and pg.rotY) or 180) + 90, 0), seen, nil, { zone = "plane", color = pc.ctl })
  end
  enginePcallLog("planar banner", enginePlanarBanner, m)
  -- (Archenemy: the scheme set in motion, the ongoing ones and the scheme deck by the archenemy's seat, engineSchemes)
  local okSch, errSch = pcall(engineSchemes, m, seen)
  if not okSch then print("[MTG] schemes: " .. tostring(errSch)) end
  enginePcallLog("scheme banner", engineSchemeBanner, m)
  enginePcallLog("match roll banner", engineMatchRollBanner, m) -- (best of three: game 1's roll, the bridge's matchRoll)
  local okCtl, errCtl = pcall(engineCtlHands, m, seen) -- (a controlled player's hand, see engineCtlHands)
  if not okCtl then print("[MTG] controlled hand: " .. tostring(errCtl)) end
  -- (a Two-Headed or Three-Headed Giant partner's hand: seen through the TTS team, engineTtsTeams; no copy is laid)
  okCtl, errCtl = pcall(engineTtsTeams, m)
  if not okCtl then print("[MTG] TTS teams: " .. tostring(errCtl)) end
  local okPop, errPop = pcall(function() enginePopups(m) enginePopupsClose(m) end) -- a pop-up problem must never stop the board update
  if not okPop then print("[MTG] pop-up: " .. tostring(errPop)) end
  -- (apart from the pop-ups, 2026-11-27: their error skipped the effects, FX.prev stayed a board behind and the next
  -- diff could lose a game-over banner)
  okPop, errPop = pcall(engineEffects, m)
  if not okPop then print("[MTG] effects: " .. tostring(errPop)) end
  sect("popups")
  -- The stack floats above its caster's own playmat (the table centre is where the life trackers are), newest on
  -- top and a little to the side, so you can read every spell waiting to resolve. At most ENGINE_STACK_SHOW objects a
  -- caster: the rest fold into one "+N more" card at the caster's first spot (engineStackFold)
  local stackFold = engineStackFold(m.stack or {})
  local stackGlow = {}
  local stackSpot = {} -- stack item id -> where its target lines start
  engineFxStackSpot = {} -- stack item id -> its spot on the stack (the next board's effects: where a countered spell stood)
  engineStackShown = {} -- stack item id -> the engine id of the object that shows it on the table (engineSpellObj)
  for i, s in ipairs(m.stack or {}) do
    local g = s.ctl and seatGeometry(s.ctl)
    local n = stackFold.spot[i]
    local pos, rot = nil, nil
    if g ~= nil then
      pos = g.mat + g.right * (1.4 * (n - 1) - 2) + Vector(0, 2.5 + 0.1 * i, 0)
      rot = Vector(0, g.rotY, 0)
    else
      pos, rot = Vector(-3 + 1.2 * (i - 1), 3 + 0.1 * i, 0), Vector(0, 180, 0)
    end
    engineFxStackSpot[s.id] = pos
    -- an ability's lines start at its source card, a spell's at its spot on the stack
    local srcObj = s.src and engineObjs[s.src]
    stackSpot[s.id] = (not s.spell and s.src and (enginePlanned[s.src] or (srcObj ~= nil and not srcObj.isDestroyed() and srcObj.getPosition()))) or pos
    -- (a face-down spell, fd: never its card as its owner's hand knew it, which showed a morph's face to everyone)
    local st = s.src and not s.fd and engineStatic[s.src]
    local onTableSrc = not s.spell and s.src and (engineObjs[s.src] ~= nil or engineObjs[engineGroupOf[s.src] or ""] ~= nil)
    -- (folded: no object of its own, the "+N more" card stands for it below; an ability whose source is on the table
    -- still lights it)
    local itemId = tostring(s.id)
    if stackFold.folded[i] and not onTableSrc then
      engineStackShown[itemId] = "stack:more:" .. tostring(s.ctl or "?")
    elseif s.spell and st then
      engineStackShown[itemId] = s.src
      -- the spell's own card moves onto the stack (spawning a new object costs a frame hitch while its picture loads)
      local c = { id = s.src }
      for k, v in pairs(st) do c[k] = v end
      -- a card you dropped on your battlefield to cast waits right there, raised a little
      if engineManual[s.src] ~= nil then pos = engineManual[s.src] + Vector(0, 0.6, 0) end
      place(c, pos, rot, seen, nil, { zone = "stack", color = s.ctl })
    elseif onTableSrc then
      -- an ability: its source glows purple; the panel lists the stack. A run of one trigger (x, the bridge's
      -- stackGroups) lights each of its sources; a token folded into a token stack lights that stack's card (a stack
      -- card each for 112 Second Harvest tokens' triggers before)
      engineStackShown[itemId] = (engineObjs[s.src] == nil and engineGroupOf[s.src]) or s.src
      for k = 0, #(s.srcs or {}) do
        local sid = k == 0 and s.src or s.srcs[k]
        stackGlow[(engineObjs[sid] == nil and engineGroupOf[sid]) or sid] = true
      end
    else
      -- (a run of one trigger is one stack card, its count in its name and its "xN" badge)
      local x = tonumber(s.x) or 1
      engineStackShown[itemId] = "stack:" .. itemId
      place({ id = "stack:" .. tostring(s.id), n = s.n, tl = x > 1 and ("On the stack (×" .. x .. ")") or "On the stack", tx = s.tx, f = s.f, b = ENGINE_BACK, groupN = x > 1 and x or nil },
        pos, rot, seen, nil, { zone = "stack", color = s.ctl })
    end
  end
  -- the folded part of each caster's stack: one card at their first spot, "+42 more on the stack", its hover naming
  -- them top first (the Engine panel's stack list has them all)
  for who, more in pairs(stackFold.more) do
    local g = seatGeometry(who)
    if g ~= nil then
      place({ id = "stack:more:" .. who, n = "+" .. more.n .. " more on the stack", tl = "On the stack (" .. more.n .. " more under these)",
        tx = "Under the cards beside it, top first: " .. engineFewNames(more.names, 20) .. ".\nThe Engine panel lists the whole stack.",
        f = ENGINE_BACK, b = ENGINE_BACK, groupN = more.n }, g.mat + g.right * -2 + Vector(0, 2.5, 0), Vector(0, g.rotY, 0), seen, nil, { zone = "stack", color = who })
    end
  end
  -- what each card glows when no question is open: ability on the stack (purple), attacking (red), blocking (blue).
  -- Everyone sees these, for the whole combat.
  sect("stack")
  if engineScryPlace ~= nil then pcall(engineScryPlace, seen) end
  if enginePlaceSpecial ~= nil then
    local okSp, errSp = pcall(enginePlaceSpecial, m, seen)
    if not okSp then print("[MTG] playable / linked cards: " .. tostring(errSp)) end
  end
  local okRv, errRv = pcall(engineRevealStrip, m, seen)
  if not okRv then print("[MTG] revealed hands: " .. tostring(errRv)) end
  local combat = {}
  for _, pl in ipairs(m.players or {}) do
    for _, c in ipairs(pl.battlefield or {}) do
      if c.atk then combat[c.id] = "atk" elseif c.blk then combat[c.id] = "blk" end
    end
  end
  for id in pairs(engineStackGlow) do if engineObjs[id] == nil then engineStackGlow[id] = nil end end -- gone from the table
  -- a face-down card that may be played only through its permanent (a hideaway card: Mosswort Bridge's needs creatures
  -- with total power 10) doesn't glow as playable; a foretold one does (playtest 2026-10-26)
  local onlyVia = {}
  for _, pl in ipairs(m.players or {}) do for _, c in ipairs(pl.playable or {}) do if (c.fd and not c.fo) or c.lk then onlyVia[c.id] = true end end end -- (lk: a library top you may only look at, no glow)
  for id, o in pairs(engineObjs) do
    local want = stackGlow[id] and "stack" or combat[id] or (engineSpecial[id] == "playable" and not onlyVia[id] and "playable" or nil)
    if engineStackGlow[id] ~= want and o ~= nil and not o.isDestroyed() then
      engineStackGlow[id] = want
      engineBaseGlow[o] = want and BASE_GLOW[want] or nil
      if not engineGlowOwned(o) then
        if want then o.highlightOn(BASE_GLOW[want]) else o.highlightOff() end
      end
    end
  end
  sect("glow")
  engineManualLanded = engineManualLanded or {}
  engineManualPlay = engineManualPlay or {}
  for id in pairs(engineManual) do
    -- a spell on the stack isn't drawn under its card id; keep the spot it was dropped on until it lands
    local z = seen[id] and engineMeta[id] and engineMeta[id].zone
    if seen[id] and z ~= "battlefield" and z ~= "command" and z ~= "stack" then engineManual[id] = nil engineManualPlay[id] = nil end
    -- a commander that was on the battlefield and went back to the command zone: forget where it was dropped
    if z == "battlefield" then engineManualLanded[id] = true
    elseif z == "command" and engineManualLanded[id] then engineManual[id] = nil engineManualLanded[id] = nil end
  end
  for id, o in pairs(engineObjs) do
    if not seen[id] then
      if o ~= nil and not o.isDestroyed() then op("destroy") engineDispose(o) end
      engineObjs[id] = nil
    end
  end
  local okLn, errLn = pcall(engineDrawLines, m, stackSpot)
  if not okLn then print("[MTG] lines: " .. tostring(errLn)) end
  if engineCombatLunge ~= nil and not engineAnimOff then
    local okLu, errLu = pcall(engineCombatLunge, m)
    if not okLu then print("[MTG] attack lunge: " .. tostring(errLu)) end
  end
  sect("dispose")
  local okRw, errRw = pcall(engineRewindUpdate, m.rewind, m.gameOver)
  if not okRw then print("[MTG] rewind panel: " .. tostring(errRw)) end
  local okTie, errTie = pcall(engineTieUpdate, m.tie, m.gameOver)
  if not okTie then print("[MTG] tie panel: " .. tostring(errTie)) end
  updateTrackers(m)
  sect("trackers")
  if engineRefreshBrowse ~= nil then engineRefreshBrowse() end
  sect("browse")
  engineRenderPanels("none")
  sect("panels")
  if engineSetupButtons ~= nil then enginePcallLog("setup buttons", engineSetupButtons) end -- (hidden while a game runs; "New game" after it)
  if enginePlayableGlowAll ~= nil then enginePlayableGlowAll() end
  -- the open questions' ability buttons once their permanents are known: a question that came before the board (after
  -- a reload) had no card on the battlefield yet and drew none (seen 2026-10-26); unchanged lists redraw nothing
  if engineAbilityBoxes ~= nil and enginePromptKind ~= nil then
    for color, q in pairs(enginePrompts) do
      local kind = enginePromptKind(q)
      if (kind == "action" or kind == "attack" or kind == "block" or kind == "target") and q.__abWait ~= false then pcall(engineAbilityBoxes, color, q, kind) end
    end
  end
  if engineFixUpdate ~= nil then
    local okFx, errFx = pcall(engineFixUpdate, m.fix)
    if not okFx then print("[MTG] manual fix: " .. tostring(errFx)) end
  end
end

-- ───────── imported decks step aside during an engine game ─────────
-- The original spot is also written on the object itself (memo), so putting things back works even after a reload
-- lost this script's memory; objects already under the table are never pushed further down. They are invisible to
-- everyone while there: a low camera can see under the table, and a card has no opacity to turn down.
local function stashObject(o)
  if o == nil or stashed[o.getGUID()] then return end
  local p, r = o.getPosition(), o.getRotation()
  if p.y < -5 then return end
  stashed[o.getGUID()] = { pos = p, rot = r, lock = o.getLock() }
  o.memo = string.format("enginestash:%.3f,%.3f,%.3f,%.1f,%.1f,%.1f,%s", p.x, p.y, p.z, r.x, r.y, r.z, tostring(o.getLock()))
  o.setLock(true)
  o.setPosition(p + Vector(0, -15, 0))
  o.setInvisibleTo(engineEveryone())
end

-- A seat's Standard sideboard: the deck (or card) the player put on their graveyard spot before the game, sent with
-- their deck ("mtg ready", engineSendDecks). Put away with the imported deck when a game starts (else it lies where the
-- engine's graveyard cards go) and back with it after; nil when there is none, or what lies there is the engine's.
function engineSideboardObject(color)
  local gy = data[color] and data[color].graveyard
  local o = gy and getDeckFromZone(gy)
  if o == nil or (o.type ~= "Deck" and o.type ~= "Card") or tostring(o.getGMNotes()):sub(1, 6) == "engine" or tostring(o.getName()):find("Identity", 1, true) ~= nil then return nil end
  return o
end

local function stashImported(colors)
  local allAnchors = {} -- every colour's tax-label spots: one pass over the table tests a card against all of them
  for _, color in ipairs(colors) do
    local zone = data[color] and data[color].libraryZone
    stashObject(zone and getDeckFromZone(zone))
    stashObject(engineSideboardObject(color))
    for _, o in ipairs(Player[color].getHandObjects() or {}) do
      if o.type == "Card" and not tostring(o.getName()):find("Identity") and not tostring(o.getGMNotes()):find("^engine:") then stashObject(o) end
    end
    for _, guid in ipairs(TAX_LABELS[color] or {}) do
      local a = getObjectFromGUID(guid)
      if a then allAnchors[#allAnchors + 1] = a.getPosition() end
    end
  end
  if #allAnchors == 0 then return end
  for _, o in ipairs(getObjects()) do
    if o.type == "Card" and not tostring(o.getName()):find("Identity") and not tostring(o.getGMNotes()):find("^engine:") then
      local p = o.getPosition()
      for _, a in ipairs(allAnchors) do
        -- only cards on the table: ones already put away under it must not be pushed down again
        if (p.x - a.x) ^ 2 + (p.z - a.z) ^ 2 < 6.25 and p.y > a.y - 3 then stashObject(o) break end
      end
    end
  end
end

-- "mtg clear deck": a seated player's own deck (on their library spot) and the cards on their two commander spots
-- removed by the script, which acts as the host, for players whose Delete key does nothing on them (the user,
-- 2026-11-13: "players still can't delete their decks before a game starts", with the engine off too). Never while an
-- engine game is running, never an engine card, never the Identity cards. -> the number of objects removed, or nil and
-- why not
function engineClearDeck(color)
  local d = data[color]
  if d == nil or d.libraryZone == nil then return nil, "Sit at a seat with a playmat first." end
  if engineTable ~= nil and engineTable() ~= nil then return nil, "Not during a game: type  mtg reset  first." end
  local gone, n = {}, 0
  local function take(o)
    if o == nil or o.isDestroyed() or gone[o] then return end
    if o.type ~= "Card" and o.type ~= "Deck" then return end
    if tostring(o.getGMNotes()):find("^engine") or tostring(o.getName()):find("Identity") then return end
    gone[o] = true
    n = n + 1
    o.setLock(false)
    o.destruct()
  end
  take(getDeckFromZone(d.libraryZone))
  take(engineSideboardObject(color)) -- (its sideboard on the graveyard spot too)
  local anchors = {}
  for _, guid in ipairs(TAX_LABELS[color] or {}) do
    local a = getObjectFromGUID(guid)
    if a then anchors[#anchors + 1] = a.getPosition() end
  end
  for _, o in ipairs(getObjects()) do
    if (o.type == "Card" or o.type == "Deck") and not gone[o] then
      local p = o.getPosition()
      for _, a in ipairs(anchors) do
        if (p.x - a.x) ^ 2 + (p.z - a.z) ^ 2 < 6.25 and p.y > a.y - 3 then take(o) break end
      end
    end
  end
  return n
end

local function restoreStash()
  for guid, s in pairs(stashed) do
    local o = getObjectFromGUID(guid)
    if o ~= nil then o.setInvisibleTo({}) o.setPosition(s.pos) o.setRotation(s.rot) o.setLock(s.lock) o.memo = nil end
    if o ~= nil and o.type == "Deck" then
      for _, e in ipairs(o.getObjects() or {}) do
        if e.gm_notes == "libcard" and o.getQuantity() > 1 then
          o.takeObject({ guid = e.guid, position = o.getPosition() + Vector(0, 3, 0), smooth = false, callback_function = function(x) x.destruct() end })
        end
      end
    end
  end
  stashed = {}
  -- anything still marked (its record was lost in a reload) goes back to the spot written on it
  for _, o in ipairs(getObjects()) do
    local m = tostring(o.memo or "")
    local x, y, z, rx, ry, rz, lock = m:match("^enginestash:([-%d.]+),([-%d.]+),([-%d.]+),([-%d.]+),([-%d.]+),([-%d.]+),(%a+)")
    if x ~= nil then
      o.setInvisibleTo({})
      o.setPosition(Vector(tonumber(x), tonumber(y), tonumber(z)))
      o.setRotation(Vector(tonumber(rx), tonumber(ry), tonumber(rz)))
      o.setLock(lock == "true")
      o.memo = nil
    end
  end
end

-- Every engine card on the table, including ones a reload or undo left behind that this script no longer tracks.
-- They are hidden at once and merged into the trash deck (free), and that deck is thrown away once when the merges
-- have landed: one ~360 ms pause instead of one per card (a 40-card board froze TTS for ~15 s, a late 4-player one
-- for most of a minute). Older trash decks a reload left behind go the same way.
local function sweepEngineCards()
  local current = engineTrash
  for _, o in ipairs(getObjects()) do
    local gm = tostring(o.getGMNotes())
    if gm == "engine:trash" then
      if o ~= current then o.setGMNotes("enginetrash-old") Wait.frames(function() if not o.isDestroyed() then o.destruct() end end, 2) end
    -- library placeholders too: one left lying on the library spot got merged into the player's deck put back there
    elseif engineIsBundleObject(gm) then -- (the effect and sound bundles are the table's: kept)
    elseif gm:find("^engine:") or gm == "enginetrash" or gm == "engineretired" or gm == "libcard" then engineDispose(o)
    elseif o.type == "Deck" then
      -- and a deck of nothing but library placeholders, which has no GM notes of its own: TTS made one of cards added
      -- to a library together (the libAdd path before 2026-11-06) and it lay on the library after a reset
      local n, plain = 0, true
      for _, e in ipairs(o.getObjects() or {}) do
        n = n + 1
        if e.gm_notes ~= "libcard" then plain = false break end
      end
      if plain and n > 0 then engineDispose(o) end
    end
  end
  local function retire()
    local t = engineTrash
    engineTrash = nil -- the next game starts a new trash deck
    if t ~= nil and not t.isDestroyed() then t.setGMNotes("enginetrash-old") Wait.frames(function() if not t.isDestroyed() then t.destruct() end end, 2) end
  end
  -- (a queue that never drains retires it after the 10 s anyway: the old deck must not keep growing into the next game)
  Wait.condition(retire, function() return #trashQueue == 0 and not trashSpawning end, 10, retire)
end

engineGen = 0 -- counts games: callbacks scheduled for an earlier game do nothing

function engineClear()
  engineGen = engineGen + 1
  -- (each open question ends the one way, engineExitPrompt: the ability panel stayed on the normal table after a reset,
  -- stage 3 review 2026-10-27)
  for c in pairs(enginePrompts or {}) do if engineExitPrompt ~= nil then pcall(engineExitPrompt, c) end end
  if engineAbilityReset ~= nil then engineAbilityReset() end
  if engineCountersReset ~= nil then pcall(engineCountersReset) end
  sweepEngineCards()
  engineFlipped, engineStatic, engineSearch, engineSearchIds, engineChoosable = {}, {}, {}, {}, {}
  engineBadge, cardClickAt, engineGroupShown = {}, {}, {}
  if engineResetUi ~= nil then engineResetUi() end -- the panel's per-player state (defined further down)
  if enginePlayableForget ~= nil then pcall(enginePlayableForget) end -- (and the framed cards that are gone)
  engineObjs, engineSpawning, enginePlanned, engineColors, engineInHand, engineFace = {}, {}, {}, {}, {}, {}
  engineMeta, engineManual, engineHeld, lastTurnSet = {}, {}, {}, nil
  engineLifeSeen = {} -- the next game's first board sets the counters without a "-N"
  if engineEffectsReset ~= nil then engineEffectsReset() end -- life counters lit again, no effects carried over
  if enginePileReset ~= nil then enginePileReset() end -- piles, groups and glows: ids repeat in the next game
  lastTable = nil
  enginePlanarRollSeen = nil -- (the next game's planar die rolls count from 1 again)
  engineSchemeSeen = nil -- (and its schemes set in motion)
  engineClock, enginePhaseParts = nil, {} -- (the turn timer's clocks: the next game's first board draws none until it sends one)
  if engineMoreTimeDraw ~= nil then engineMoreTimeOpen = {} engineMoreTimeDraw() end -- (and More time goes with them)
  enginePrompts = {}
  restoreStash()
  engineRunningMode = nil -- (no game: the host's pick for the next one, engineModeNow)
  engineRenderPanels()
  -- back to the normal table, except after the NEW GAME button (straight back to READY)
  -- (a start clears the last game's cards, and the bridge's own reset clears again: a one-time flag was used up by the
  -- first clear and the second turned engine mode off, playtest 2026-10-23; it now lasts while the start runs)
  if engineKeepEngineMode then engineKeepUntil = os.clock() + 30 engineKeepEngineMode = nil end
  if ENGINE_MODE and not (engineKeepUntil ~= nil and os.clock() < engineKeepUntil) then setEngineMode(false) end
end

function engineStarted(m)
  paceArmed = {}
  enginePending = {}
  local humans = {}
  for slot, color in pairs(m.colors or {}) do
    local isAI = false
    for _, c in ipairs(m.ai or {}) do if c == color then isAI = true end end
    if not isAI then humans[#humans + 1] = color end
  end
  if lastTable == nil then engineGen = engineGen + 1 sweepEngineCards() end -- a new game: nothing from an earlier one stays behind
  -- (a new game: the counter watcher's next check says how many counters it watches, ENGINE_WATCH.said)
  if lastTable == nil and ENGINE_WATCH ~= nil then ENGINE_WATCH.armed = true end
  if engineEffectsJump ~= nil then engineEffectsJump() end -- (the bridge sends "started" again before a resend: no effects for it)
  stashImported(humans)
  if not ENGINE_MODE then setEngineMode(true) end
  -- (the bridge says "standard" for a Standard game, docs/game-modes-spec.md §3.4; a saved game continued, "replay",
  -- has its saved game's mode from the bridge's sidecar, and is a jump, not a new game: engineSaves.onStarted)
  engineRunningMode = m.mode or "commander"
  if engineModePieces ~= nil then pcall(engineModePieces) end
  if engineSaves ~= nil then enginePcallLog("saved game", engineSaves.onStarted, m) end
end

-- ───────── prompt panel (added next to the table's own UI, never replacing it) ─────────
-- The panel is built once per seated colour; after that only its texts and buttons are updated. Rebuilding the
-- whole Global UI on every change caused frame hitches and reset the scroll position.
enginePrompts = {}        -- colour -> open prompt from the bridge
local engineSelected = {} -- colour -> { [option index] = true }
-- The panel is hidden unless something opened it (the player playtested it popping up on every card played):
-- "pin" = the player pressed the Choices tab (stays until pressed again), "ask" = a question the table can't answer
-- itself (closes again once that question is gone), "browse" = a side tab opened it (engineOpenTab).
local engineShown = {}    -- colour -> nil | "pin" | "ask" | "browse"
local engineFilter = {}   -- colour -> search text
local engineVisible = {}  -- colour -> { [button slot] = option index }
local baseXml = nil       -- the table's own Global UI, captured once
local builtFor = nil      -- colours the panels were built for, e.g. "White,Red"
local panelReady = false
local uiCache = {}        -- element id .. attribute -> last value set (skip redundant UI calls)
-- option buttons per panel: a longer list pages with its last button ("More..."), and the search box narrows it.
-- (60 until 2026-10-23: a quarter of every seat's screen UI, which four seats need small; past 60 a list was cut off)
local POOL = 30

local function count(t) local n = 0 for _ in pairs(t or {}) do n = n + 1 end return n end

-- Each UI change costs TTS about a millisecond, and a new prompt changes dozens, so every change is one call.
-- Any set on a Button redraws it from the attributes the element holds itself (docs/engine-ui-spec.md 2.1): its label
-- goes back to TTS's dark grey unless the same call carries a textColor, and TTS ignores a textColor equal to the
-- stored one; its background goes back to TTS's white when its colour lived only in a <Defaults> class (the ability
-- panel was grey with dark text, Auto-resolve's text dim, 2026-11-10). So every call carries both: the colour as it is
-- (once on the element, a redraw keeps it), the text colour alternating between two that look the same so it counts.
-- ENGINE_THEME: the colours of the engine's screen UI, taken from the table's own buttons (#1A1A1A, white text).
ENGINE_THEME = { window = "#161616F0", button = "#262626", dock = "#1A1A1A", tabOn = "#3A3022", muted = "#1C1C1C",
  mutedText = "#8C9199", gold = "#FFD27A", text = "#FFFFFF" }
-- The combat parts (docs/engine-ui-spec.md 9): attacking green, being attacked (blocking) red; "On" = picked, the button
-- that attacks or blocks, the word COMBAT in the phase bar. word = the phase bar's rich-text colours.
ENGINE_COMBAT = { attack = "#1F4D2B", attackOn = "#2E9E4F", block = "#5E1E1E", blockOn = "#C62828",
  attackWord = "#7CFC9A", blockWord = "#FF6B6B", agree = "#2E7D32" } -- (agree: the team's joint block's Agree button)
-- "Resolve N× <name>" (__group): the corner's third button and its line in the Choices panel
ENGINE_GROUP_COLOR = "#6A3D9A"
engineBtnLook = {} -- Button id -> { bg, tc }: the colours its XML gives it (engineRenderPanels)
engineColorFlip = {}
function engineFlipColor(key, hex)
  engineColorFlip[key] = not engineColorFlip[key]
  hex = tostring(hex)
  if not engineColorFlip[key] or not hex:find("^#%x+$") then return hex end
  local last = tonumber(hex:sub(-1), 16)
  return hex:sub(1, -2) .. string.format("%X", last - last % 2 + (1 - last % 2))
end
-- (every Button of the screen XML, recorded as it is built: a list of id patterns had taken in panels too, "^eng_undo"
-- the Undo list and "^eng_scoop" the Concede box, which would now get a button's colour)
local function isButton(id) return engineBtnLook[id] ~= nil end
-- The Buttons of a screen XML and their colours, by plain finds (no pattern with captures over 50 KB: MoonSharp's
-- "pattern too complex"): engineBtnLook[id] = { bg = its color, tc = its textColor }
function engineRecordButtons(xml)
  local pos = 1
  local function attr(tag, key)
    local i = tag:find(" " .. key .. '="', 1, true)
    if i == nil then return nil end
    local s = i + #key + 3
    return tag:sub(s, (tag:find('"', s, true) or #tag + 1) - 1)
  end
  while true do
    local i = xml:find("<Button ", pos, true)
    if i == nil then break end
    local e = xml:find(">", i, true) or #xml
    local tag = xml:sub(i, e)
    local id = attr(tag, "id")
    if id ~= nil then engineBtnLook[id] = { bg = attr(tag, "color"), tc = attr(tag, "textColor") } end
    pos = e + 1
  end
end

-- Applies only the attributes that changed, in one call. attrs: { text = ..., color = ..., active = ... }; the call
-- also carries the button's colour and text colour (see ENGINE_THEME above), except one that only hides it.
local function setButton(id, attrs)
  local changed, n = {}, 0
  for k, v in pairs(attrs) do
    v = tostring(v)
    if k == "text" then v = engineXmlRich(v) end
    local key = k == "text" and id or (id .. "|" .. k)
    if uiCache[key] ~= v then
      uiCache[key] = v
      changed[k] = v
      n = n + 1
    end
  end
  if n == 0 then return end
  if not (n == 1 and changed.active == "false") then
    local look = engineBtnLook[id] or {}
    changed.textColor = engineFlipColor(id .. "|tc", uiCache[id .. "|textColor"] or look.tc or "#FFFFFF")
    -- (the colour as it is: once set on the element itself, a redraw keeps it)
    changed.color = uiCache[id .. "|color"] or look.bg or ENGINE_THEME.button
  end
  if engineProfile then engineProfile.uiCalls = engineProfile.uiCalls + 1 end
  engineUI.setAttributes(id, changed)
end

-- Unity's <color=#hex> written the XML way, <textcolor color="#hex"> (TTS's own tag): a value is kept in the UI's XML,
-- and TTS parses that XML again when it rebuilds the UI (a player changing seat), where "<color=" is not a name and the
-- whole rebuild fails ("Error Building Xml UI on Global: The '=' character", live 2026-11-27)
function engineXmlRich(s)
  if not string.find(s, "<color=", 1, true) then return s end
  local out, i = {}, 1
  while true do
    local a = string.find(s, "<color=", i, true)
    if a == nil then break end
    local b = string.find(s, ">", a, true)
    if b == nil then break end
    out[#out + 1] = string.sub(s, i, a - 1) .. '<textcolor color="' .. string.sub(s, a + 7, b - 1) .. '">'
    i = b + 1
  end
  out[#out + 1] = string.sub(s, i)
  local r, j = {}, 1
  s = table.concat(out)
  while true do
    local a = string.find(s, "</color>", j, true)
    if a == nil then break end
    r[#r + 1] = string.sub(s, j, a - 1) .. "</textcolor>"
    j = a + 8
  end
  r[#r + 1] = string.sub(s, j)
  return table.concat(r)
end

local function setText(id, text)
  text = engineXmlRich(tostring(text or ""))
  if isButton(id) then return setButton(id, { text = text }) end
  if uiCache[id] == text then return end
  uiCache[id] = text
  if engineProfile then engineProfile.uiCalls = engineProfile.uiCalls + 1 end
  engineUI.setValue(id, text) -- Text and InputField elements draw their value
end

local function setAttr(id, attr, value)
  if isButton(id) then return setButton(id, { [attr] = value }) end
  value = tostring(value)
  local key = id .. "|" .. attr
  if uiCache[key] == value then return end
  uiCache[key] = value
  if engineProfile then engineProfile.uiCalls = engineProfile.uiCalls + 1 end
  engineUI.setAttribute(id, attr, value)
end

local function statusText()
  local m = lastTable
  if m == nil then return "" end
  local n = m.activeTurnNo or 1
  local suffix = (n % 10 == 1 and n % 100 ~= 11) and "st" or (n % 10 == 2 and n % 100 ~= 12) and "nd"
    or (n % 10 == 3 and n % 100 ~= 13) and "rd" or "th"
  -- (players by the names the top bar uses: "Red's 4th turn" while the top bar said "AI 1'S TURN", Mairsil hand test #23)
  local s = string.format("%s's %d%s turn (game turn %s) - %s - priority: %s",
    m.active and engineNameOf(m.active) or tostring(m.active), n, suffix, tostring(m.turn), tostring(m.step), m.priority and engineNameOf(m.priority) or tostring(m.priority))
  if m.stack and #m.stack > 0 then
    local names = {}
    -- (a run of one trigger once, counted: "Soul Warden ×18", the bridge's stackGroups)
    for i = #m.stack, 1, -1 do names[#names + 1] = engineStackLabel(m.stack[i]) end
    -- (the top ENGINE_FEW_NAMES, then "... and 42 more": a storm of 300 wrote every name, stress catalog #3)
    s = s .. "\nStack (top first): " .. engineFewNames(names)
  end
  if m.gameOver then s = "GAME OVER" .. (m.winner and (" - winner: " .. tostring(m.winner)) or "") .. "\n" .. s end
  return s
end

-- Arena-style card row in the middle of the screen: the cards an order / scry / small "choose a card" question is
-- about, as pictures to click, with that question's buttons under them (pictures: see engineUiImage).
ROW_MAX, ROW_BTNS = 7, 5
local function rowXml(c)
  local tiles, btns = {}, {}
  for k = 1, ROW_MAX do
    local s = c .. "_" .. k
    tiles[#tiles + 1] = '<Panel id="eng_rowslot_' .. s .. '" preferredWidth="180" preferredHeight="300" color="#FFFFFF14" active="false">'
      .. '<Image id="eng_rowimg_' .. s .. '" width="168" height="234" rectAlignment="UpperCenter" offsetXY="0 -6" preserveAspect="true" raycastTarget="false"></Image>'
      .. '<Text id="eng_rowname_' .. s .. '" width="172" height="54" rectAlignment="LowerCenter" offsetXY="0 2" fontSize="13" color="#FFFFFF" alignment="MiddleCenter" raycastTarget="false"> </Text>'
      .. '<Button id="eng_rowbtn_' .. s .. '" onClick="onMtgRow" width="180" height="300" color="#00000000"></Button>'
      .. '</Panel>'
  end
  for k = 1, ROW_BTNS do
    btns[#btns + 1] = '<Button id="eng_rowopt_' .. c .. '_' .. k .. '" onClick="onMtgRowOpt" preferredWidth="220" preferredHeight="44" color="#2e3a59" textColor="#ffffff" fontSize="17" fontStyle="Bold" active="false"> </Button>'
  end
  return '<Panel id="eng_row_' .. c .. '" visibility="' .. c .. '" width="720" height="470" rectAlignment="MiddleCenter" offsetXY="0 60" color="#161616E8" allowDragging="true" returnToOriginalPositionWhenReleased="false" active="false">'
    -- (title and line sized to the panel: at 1300 px wide a long line ran off both edges, 2026-10-22)
    .. '<Text id="eng_rowtitle_' .. c .. '" width="700" height="34" rectAlignment="UpperCenter" offsetXY="0 -8" fontSize="22" resizeTextForBestFit="true" resizeTextMinSize="14" resizeTextMaxSize="22" fontStyle="Bold" color="#FFD27A" alignment="MiddleCenter"> </Text>'
    .. '<Text id="eng_rowsub_' .. c .. '" width="690" height="42" rectAlignment="UpperCenter" offsetXY="0 -42" fontSize="14" resizeTextForBestFit="true" resizeTextMinSize="10" resizeTextMaxSize="14" horizontalOverflow="Wrap" color="#D8DEE8" alignment="MiddleCenter"> </Text>'
    .. '<HorizontalLayout width="1360" height="300" rectAlignment="UpperCenter" offsetXY="0 -88" spacing="12" childAlignment="MiddleCenter" childForceExpandWidth="false" childForceExpandHeight="false">'
    .. table.concat(tiles) .. '</HorizontalLayout>'
    .. '<HorizontalLayout width="1300" height="44" rectAlignment="LowerCenter" offsetXY="0 16" spacing="12" childAlignment="MiddleCenter" childForceExpandWidth="false" childForceExpandHeight="false">'
    .. table.concat(btns) .. '</HorizontalLayout></Panel>\n'
end

-- Rewind by vote (M4.5): the Undo tab lists the engine's restore points (engineSidePrompt); a vote pop-up asks the
-- other players. (Auto-resolve, Fix... and Taxes are in the dock, panelXml.)
local function rewindXml(c)
  return '<Panel id="eng_vote_' .. c .. '" visibility="' .. c .. '" width="600" height="146" rectAlignment="UpperCenter" offsetXY="0 -120" color="#161616F0" active="false">'
    .. '<Text id="eng_votetext_' .. c .. '" width="580" height="84" rectAlignment="UpperCenter" offsetXY="0 -6" fontSize="18" color="#FFFFFF" alignment="MiddleCenter"> </Text>'
    .. '<HorizontalLayout width="440" height="40" rectAlignment="LowerCenter" offsetXY="0 10" spacing="16" childForceExpandWidth="true">'
    .. '<Button id="eng_voteyes_' .. c .. '" onClick="onMtgVote" color="#2e7d32" textColor="#ffffff" fontSize="18" fontStyle="Bold" active="false">Rewind</Button>'
    .. '<Button id="eng_voteno_' .. c .. '" onClick="onMtgVote" color="#8e2a2a" textColor="#ffffff" fontSize="18" fontStyle="Bold" active="false">Keep playing</Button>'
    .. '<Button id="eng_votego_' .. c .. '" onClick="onMtgVote" color="#2e7d32" textColor="#ffffff" fontSize="18" fontStyle="Bold" active="false">Rewind</Button>'
    .. '</HorizontalLayout></Panel>\n'
end

-- Scoop (concede): a screen button beside the player's name at the top, only for that player and only in a game;
-- it opens a big "Concede this game?" box with Scoop / Keep playing (screen UI: readable from any camera angle)
local function scoopXml(c)
  return '<Button id="eng_scoop_' .. c .. '" onClick="onMtgScoopAsk" visibility="' .. c .. '" width="120" height="40" rectAlignment="UpperCenter" offsetXY="250 -118" color="#c62828" textColor="#ffffff" fontSize="18" fontStyle="Bold" active="false">Scoop</Button>\n'
    .. '<Panel id="eng_scoopask_' .. c .. '" visibility="' .. c .. '" width="620" height="230" rectAlignment="MiddleCenter" offsetXY="0 40" color="#161616F2" active="false">'
    .. '<Text width="600" height="110" rectAlignment="UpperCenter" offsetXY="0 -10" fontSize="30" fontStyle="Bold" color="#FFFFFF" alignment="MiddleCenter">Concede this game?</Text>'
    .. '<HorizontalLayout width="560" height="70" rectAlignment="LowerCenter" offsetXY="0 22" spacing="24" childForceExpandWidth="true">'
    .. '<Button id="eng_scoopyes_' .. c .. '" onClick="onMtgScoopYes" color="#c62828" textColor="#ffffff" fontSize="26" fontStyle="Bold">Scoop</Button>'
    .. '<Button id="eng_scoopno_' .. c .. '" onClick="onMtgScoopNo" color="#2e3a59" textColor="#ffffff" fontSize="26" fontStyle="Bold">Keep playing</Button>'
    .. '</HorizontalLayout></Panel>\n'
end

local function cornerXml(c)
  return rowXml(c) .. rewindXml(c) .. scoopXml(c) .. (engineFixXml ~= nil and engineFixXml(c) or "")
    -- M5: VICTORY / DEFEAT / "<NAME> IS OUT", big, in the middle of the screen
    .. '<Text id="eng_result_' .. c .. '" visibility="' .. c .. '" width="1600" height="200" rectAlignment="MiddleCenter" offsetXY="0 120" fontSize="120" fontStyle="Bold" color="#FFD27A" outline="#2a1600E0" outlineSize="4 -4" alignment="MiddleCenter" showAnimation="Grow" hideAnimation="FadeOut" animationDuration="0.35" active="false"> </Text>\n'
    .. '<Panel id="eng_phasebg_' .. c .. '" visibility="' .. c .. '" width="900" height="46" rectAlignment="UpperCenter" offsetXY="0 -64" color="#161616C8" active="false"></Panel>'
    .. '<Text id="eng_phase_' .. c .. '" visibility="' .. c .. '" width="900" height="46" rectAlignment="UpperCenter" offsetXY="0 -64" fontSize="22" color="#B8C0CC" alignment="MiddleCenter" active="false"> </Text>\n'
    -- Arena-style instruction line above the corner buttons (at the top it ran into TTS's name tags): what the open question wants, in table terms
    .. '<Text id="eng_hint_' .. c .. '" visibility="' .. c .. '" width="620" height="130" rectAlignment="LowerRight" offsetXY="-20 196" fontSize="18" fontStyle="Italic" color="#F2F2F2" outline="#000000C0" outlineSize="1 -1" alignment="LowerRight" active="false"> </Text>\n'
    -- big turn banner in the middle of the screen when the turn changes
    .. '<Text id="eng_banner_' .. c .. '" visibility="' .. c .. '" width="1200" height="120" rectAlignment="MiddleCenter" offsetXY="0 80" fontSize="64" fontStyle="Bold" color="#FFD27A" outline="#2a1600E0" outlineSize="3 -3" alignment="MiddleCenter" showAnimation="FadeIn" hideAnimation="FadeOut" animationDuration="0.25" active="false"> </Text>\n'
    -- the third, above the second, only while the bridge offers "Resolve N× <name>" (__group: the run of the same
    -- trigger on top of the stack, the user 2026-11-12); purple, apart from the orange Resolve and navy Resolve all
    .. '<Button id="eng_big3_' .. c .. '" onClick="onMtgBig3" visibility="' .. c .. '" width="280" height="44" rectAlignment="LowerRight" offsetXY="-20 190" color="' .. ENGINE_GROUP_COLOR .. '" textColor="#ffffff" fontSize="18" active="false"> </Button>\n'
    .. '<Button id="eng_big2_' .. c .. '" onClick="onMtgBig2" visibility="' .. c .. '" width="280" height="44" rectAlignment="LowerRight" offsetXY="-20 140" color="#2e3a59" textColor="#ffffff" fontSize="18" active="false"> </Button>\n'
    .. '<Button id="eng_big_' .. c .. '" onClick="onMtgBig" visibility="' .. c .. '" width="280" height="64" rectAlignment="LowerRight" offsetXY="-20 70" color="#e8711a" textColor="#ffffff" fontSize="26" fontStyle="Bold" active="false"> </Button>\n'
    .. engineAbPanelXml(c) .. enginePeekPanelXml(c)
end
-- The actions of the card you point at, as big buttons on the screen (engineAbPanelShow): the buttons on the card are
-- a few pixels tall at the usual camera, and its right-click menu opened under the top bars (hp-07, 2026-10-27). Since
-- batch B every ability, greyed with its reason when it can't be used, ENGINE_AB_MAX a page with More (eng_abpg_) and a
-- close X (eng_abpx_); the panel grows up from its foot to fit its lines.
ENGINE_AB_MAX = 6
function engineAbPanelXml(c)
  local rows = {}
  for k = 1, ENGINE_AB_MAX do
    rows[#rows + 1] = '<Button id="eng_abp_' .. c .. '_' .. k .. '" onClick="onMtgAbPanel" preferredHeight="40" fontSize="14" textAlignment="MiddleLeft" padding="14 14 4 4" color="#262626" textColor="#ffffff" active="false"> </Button>'
  end
  return '<Panel id="eng_abp_' .. c .. '" visibility="' .. c .. '" width="440" height="320" rectAlignment="LowerRight" offsetXY="-20 272" color="#161616F0" active="false">'
    .. '<VerticalLayout padding="8 8 6 6" spacing="4" childForceExpandHeight="false" childAlignment="LowerCenter">'
    .. '<Text id="eng_abpt_' .. c .. '" preferredHeight="24" fontSize="16" fontStyle="Bold" color="#FFD27A" alignment="MiddleLeft"> </Text>'
    .. table.concat(rows)
    .. '<Button id="eng_abpg_' .. c .. '" onClick="onMtgAbPanel" preferredHeight="30" fontSize="13" color="#333333" textColor="#ffffff" active="false"> </Button>'
    .. '</VerticalLayout>'
    .. '<Button id="eng_abpx_' .. c .. '" onClick="onMtgAbPanel" width="28" height="28" rectAlignment="UpperRight" offsetXY="-6 -6" color="#333333" textColor="#ffffff" fontSize="15" fontStyle="Bold" tooltip="Close">X</Button></Panel>\n'
end
-- Your own face-down card's face, on the screen while you point at it or at the card it lies under (enginePeekHover):
-- left of the ability panel, for your colour only. Screen UI, as the card's own overlay (enginePeekShow) didn't do it:
-- a card's UI draws under the card, so the picture inside its outline never showed, and a hideaway card lies half
-- size under its land, which covers the name tag too (Mosswort Bridge, real game 2026-11-14).
function enginePeekPanelXml(c)
  return '<Panel id="eng_peekp_' .. c .. '" visibility="' .. c .. '" width="250" height="400" rectAlignment="LowerRight" offsetXY="-480 340" color="#161616F0" raycastTarget="false" active="false">'
    .. '<VerticalLayout padding="8 8 8 8" spacing="6" childForceExpandHeight="false">'
    .. '<Text id="eng_peekpt_' .. c .. '" preferredHeight="48" fontSize="14" fontStyle="Bold" color="#FFD27A" alignment="MiddleCenter" raycastTarget="false"> </Text>'
    .. '<Image id="eng_peekpi_' .. c .. '" preferredHeight="320" preserveAspect="true" color="#FFFFFF" raycastTarget="false"></Image>'
    .. '</VerticalLayout></Panel>\n'
end

-- A spell or ability going on the stack pops up for everyone, with its picture and text (Arena-style).
local POPUP_XML = '<Panel id="eng_pop" width="300" height="500" rectAlignment="MiddleRight" offsetXY="-30 40" color="#161616E8" active="false">'
  .. '<VerticalLayout padding="8 8 8 8" spacing="6" childForceExpandHeight="false">'
  .. '<Text id="eng_pop_who" fontSize="14" color="#FFD27A" alignment="MiddleCenter" preferredHeight="22"> </Text>'
  .. '<Image id="eng_pop_img" preferredHeight="390" preserveAspect="true" color="#FFFFFF"></Image>'
  .. '<Text id="eng_pop_text" fontSize="12" color="#FFFFFF" alignment="UpperLeft" preferredHeight="70"> </Text>'
  .. '</VerticalLayout>'
  .. '<Button id="eng_pop_x" onClick="onMtgPopClose" width="34" height="34" rectAlignment="UpperRight" offsetXY="-4 -4" color="#333333" textColor="#ffffff" fontSize="20" fontStyle="Bold" tooltip="Close (only for you)">X</Button>'
  .. '</Panel>'

-- The dock's buttons left to right with the width each has in the XML (panelXml builds the row from this, and
-- engineDockX finds a button's real x from it), the row's x on the screen and the gap between buttons.
ENGINE_DOCK = { { "eng_toggle_", 76 }, { "eng_browse_", 92 }, { "eng_undo_", 56 }, { "eng_set_", 76 }, { "eng_logbtn_", 48 },
  { "eng_autores_", 150 }, { "eng_fixcall_", 64 }, { "eng_tax_", 132 } }
ENGINE_DOCK_X, ENGINE_DOCK_GAP = 96, 4
-- The x of a dock button (prefix, e.g. "eng_autores_") on seat c's screen as the row now stands: the row's start plus
-- every button before it that is showing, at the width it was last given (Fix and Taxes change theirs). Read from
-- uiCache, which holds the last "active" and "preferredWidth" set on each button (after a rebuild it is empty and every
-- button is hidden, as the XML has them).
function engineDockX(c, prefix)
  local x = ENGINE_DOCK_X
  for _, b in ipairs(ENGINE_DOCK) do
    if b[1] == prefix then return x end
    local id = b[1] .. c
    if uiCache[id .. "|active"] == "true" then x = x + (tonumber(uiCache[id .. "|preferredWidth"]) or b[2]) + ENGINE_DOCK_GAP end
  end
  return x
end

local function panelXml(color)
  local slots = {}
  for k = 1, POOL do
    slots[#slots + 1] = string.format('<Button id="eng_opt_%s_%d" onClick="onMtgSlot" active="false" minHeight="32" fontSize="14" padding="12 12 5 5" color="#262626" textColor="#ffffff"> </Button>', color, k)
  end
  local c = color
  -- The dock (batch B, docs/engine-ui-spec.md 3): the window's tabs and the log's switch in one row at the top left,
  -- under TTS's own menu and right of its left tool bar (82 px wide), then Auto-resolve, Fix... and Taxes right after
  -- Log (the owner, 2026-12-08: at fixed spots a hidden Undo or More time left gaps). (At the top right these covered
  -- the first items of the cards' right-click menus, playtest 2026-10-26; at the bottom left they sat on the hand and
  -- the chat, playtest 2026-10-31.) A hidden button drops out and the row closes up (Undo shows only with restore
  -- points); 782 px fits every button at its widest (Fix 96, Taxes 160). More time is one button for every seat
  -- (engineMoreTimeXml), so it sits past that, at x 884. The Auto-resolve list, also one panel for every seat, opens
  -- under its button wherever the row puts it (engineAutoListDraw, engineDockX: x 404 while Undo is hidden, 464 once it
  -- shows; until 2026-12-09 it stayed at 404, 60 px left of the button for most of a game). The whole row at y -166, the
  -- window under it at -202 (the owner, 2026-12-06: at -140 it ran into the turn bar and the name plate and Scoop
  -- button, which end at 158 px).
  local w = {}
  for _, b in ipairs(ENGINE_DOCK) do w[b[1]] = b[2] end
  local function tab(id, fn, label)
    return '<Button id="' .. id .. c .. '" onClick="' .. fn .. '" preferredWidth="' .. w[id] .. '" color="#1A1A1A" textColor="#ffffff" fontSize="14" active="false">' .. label .. '</Button>'
  end
  return '<HorizontalLayout id="eng_dock_' .. c .. '" visibility="' .. c .. '" width="782" height="30" rectAlignment="UpperLeft" offsetXY="' .. ENGINE_DOCK_X .. ' -166" spacing="' .. ENGINE_DOCK_GAP .. '" childAlignment="MiddleLeft" childForceExpandWidth="false" childForceExpandHeight="true">'
    .. tab("eng_toggle_", "onMtgToggle", "Choices") .. tab("eng_browse_", "onMtgBrowse", "Graveyards")
    .. tab("eng_undo_", "onMtgUndo", "Undo") .. tab("eng_set_", "onMtgSettings", "Settings")
    .. tab("eng_logbtn_", "onMtgLog", "Log")
    .. '<Button id="eng_autores_' .. c .. '" onClick="onMtgAutoResolve" preferredWidth="' .. w["eng_autores_"] .. '" color="#1A1A1A" textColor="#ffffff" fontSize="14" tooltip="Pass priority by itself: on other players\' turns, or until a phase you pick" active="false">Auto-resolve: off...</Button>'
    .. tab("eng_fixcall_", "onMtgFix", "Fix...") .. tab("eng_tax_", "onMtgTax", " ") .. '</HorizontalLayout>\n'
    .. '<Panel id="eng_log_' .. c .. '" visibility="' .. c .. '" width="430" height="290" rectAlignment="UpperRight" offsetXY="-10 -150" color="#161616D0" allowDragging="true" returnToOriginalPositionWhenReleased="false" active="false">'
    .. '<Text id="eng_logtext_' .. c .. '" width="414" height="280" fontSize="13" color="#FFFFFF" alignment="LowerLeft"> </Text></Panel>\n'
    .. '<Panel id="eng_panel_' .. c .. '" visibility="' .. c .. '" width="430" height="600" rectAlignment="UpperLeft" offsetXY="96 -202" color="#161616F0" allowDragging="true" returnToOriginalPositionWhenReleased="false" active="false">\n'
    .. '  <VerticalLayout padding="8 8 8 8" spacing="5" childForceExpandHeight="false">\n'
    .. '    <Text id="eng_status_' .. c .. '" fontSize="13" color="#FFFFFF" alignment="UpperLeft" preferredHeight="44"> </Text>\n'
    .. '    <Text id="eng_title_' .. c .. '" fontSize="17" fontStyle="Bold" color="#FFFFFF" alignment="MiddleLeft" preferredHeight="26">Waiting for other players...</Text>\n'
    .. '    <Text id="eng_text_' .. c .. '" fontSize="13" color="#FFFFFF" alignment="UpperLeft" preferredHeight="46"> </Text>\n'
    .. '    <InputField id="eng_search_' .. c .. '" onValueChanged="onMtgSearch" placeholder="Search..." preferredHeight="30" fontSize="14" active="false"></InputField>\n'
    .. engineCombatTabsXml(c)
    .. '    <VerticalScrollView id="eng_scroll_' .. c .. '" preferredHeight="318" flexibleHeight="0" color="#FFFFFF0A" scrollSensitivity="120">\n'
    .. '      <VerticalLayout contentSizeFitter="vertical" childForceExpandHeight="false" spacing="4" padding="4 14 4 4">\n'
    .. table.concat(slots, "\n") .. '\n'
    .. '      </VerticalLayout>\n'
    .. '    </VerticalScrollView>\n'
    .. '    <HorizontalLayout preferredHeight="36" spacing="6" childForceExpandWidth="true">\n'
    .. '      <Button id="eng_confirm_' .. c .. '" onClick="onMtgConfirm" active="false" color="#1e6f5c" textColor="#ffffff" fontSize="15">Done</Button>\n'
    .. '      <Button id="eng_cancel_' .. c .. '" onClick="onMtgCancel" active="false" color="#8b1e1e" textColor="#ffffff" fontSize="15">Cancel</Button>\n'
    .. '    </HorizontalLayout>\n'
    .. '    <HorizontalLayout id="eng_stops_' .. c .. '" preferredHeight="30" spacing="4" childForceExpandWidth="true">'
    .. '<Button id="eng_stop_start_' .. c .. '" onClick="onMtgStop" color="#262626" textColor="#ffffff" fontSize="12">Stop: start of turn</Button>'
    .. '<Button id="eng_stop_combat_' .. c .. '" onClick="onMtgStop" color="#262626" textColor="#ffffff" fontSize="12">Stop: combat</Button>'
    .. '<Button id="eng_stop_end_' .. c .. '" onClick="onMtgStop" color="#262626" textColor="#ffffff" fontSize="12">Stop: end of turn</Button>'
    .. '<Button id="eng_stop_hold_' .. c .. '" onClick="onMtgStop" color="#262626" textColor="#ffffff" fontSize="12" tooltip="Keep priority once after something goes on the stack">Hold</Button>'
    .. '</HorizontalLayout>\n'
    .. '  </VerticalLayout>\n'
    .. '</Panel>'
end

-- Options of the open prompt as { index, label }; numbers for number prompts.
-- (a number search looks at most ENGINE_NUMBER_SCAN numbers from the low end, so a range of 0 to 2^30 with a search
-- that matches little doesn't stop the table; the number typed itself, when it is in range, always comes first:
-- stress catalog F)
ENGINE_NUMBER_SCAN = 100000
local function optionList(p, filter)
  local list = {}
  if p.mode == "number" then
    -- every number in range that matches the search (the search box finds 99 in 0-100), the first 1000 (paged)
    local lo, hi = p.min or 0, p.max or 0
    local typed = tonumber(filter or "")
    if typed ~= nil and tostring(typed) ~= filter then typed = nil end
    if typed ~= nil and typed >= lo and typed <= hi then list[1] = { index = typed, label = tostring(typed) } else typed = nil end
    local steps = 0
    for n = lo, hi do
      steps = steps + 1
      if steps > ENGINE_NUMBER_SCAN then break end
      local label = tostring(n)
      if n ~= typed and (filter == nil or filter == "" or label:find(filter, 1, true)) then list[#list + 1] = { index = n, label = label } end
      if #list >= 1000 then break end
    end
    return list
  end
  for i, o in ipairs(p.options or {}) do list[#list + 1] = { index = i, label = tostring(o.label or o.id or "?") } end
  return list
end

-- Button colours: the default answer orange, End turn navy, attackers green, blockers red (brighter once picked).
local KIND_OLD_TITLES = { { "^Pay ", "mana" }, { "^Declare attackers", "attack" }, { "^Declare blockers", "block" },
  { "^Mulligan", "mulligan" }, { "^Put %d", "mulliganPutBack" }, { "^Dice", "dice" } }
-- { kind = the engine's question type ("priority", "mana", "attack", "cards", "order", ...), toLibrary = the chosen
-- cards go to the library }. Kept on the prompt (p.__view) until it changes.
-- How many options are only pictures: cards with no object on the table (in a graveyard or exile pile). A question
-- with more than the card row holds is picked in the Engine panel (hp-07 #41 2026-10-27); cards in a hand or on the
-- battlefield are clicked on the table however many there are.
-- (inside a pile deck, engineInPile: a token folded into its group or a card still spawning has no object either, and
-- opened the panel for a plain "sacrifice a creature", suite review 2026-10-27)
function enginePileOnly(p)
  local n = 0
  for _, o in ipairs((p and p.options) or {}) do
    if o.img ~= nil and engineInPile ~= nil and engineInPile[(tostring(o.id):gsub("^card|", ""))] then n = n + 1 end
  end
  return n
end
-- "panel" when a question's choices can only be made in the Engine panel: more pile pictures than the card row
-- holds, or a life payment whose buttons don't fit the row; else nil. Read by the panel's open check and the hints
-- (they had drifted: the panel opened while the hint said "Click a glowing card", suite review 2026-10-27).
function engineAnswerPlace(p)
  if p == nil then return nil end
  -- (or some of the cards are in a pile and their pictures don't all fit the row, which then shows none: Dimir
  -- Doppelganger's 9 graveyard targets, 6 in White's pile and 3 lone cards, said "Click a glowing card" with no panel,
  -- Mairsil hand test #10 2026-11-18)
  local pile, pictures = enginePileOnly(p), 0
  for _, o in ipairs(p.options or {}) do if o.img ~= nil then pictures = pictures + 1 end end
  if pile > ROW_MAX or (pile > 0 and pictures > ROW_MAX) then return "panel" end
  if engineLifePayOption(p) ~= nil then
    local n = 0
    for _, o in ipairs(p.options or {}) do local id = tostring(o.id) if not id:find("^tap:") and not id:find("^untap:") then n = n + 1 end end
    if n > ROW_BTNS then return "panel" end
  end
  return nil
end
-- The option of a payment that pays with life (the bridge's "Pay N life" for a Phyrexian cost), or nil
function engineLifePayOption(p)
  for i, o in ipairs((p and p.options) or {}) do
    if o.id == "pay-life" or tostring(o.label or ""):find("^Pay %d+ life$") then return i end
  end
end
function describePrompt(p)
  if p == nil then return nil end
  if p.__view ~= nil then return p.__view end
  local v = {}
  if p.kind ~= nil then
    v.kind = tostring(p.kind)
    v.toLibrary = p.dest == "library"
  else
    local t = tostring(p.title or "")
    if t == "Your priority" then v.kind = "priority" end
    for _, r in ipairs(KIND_OLD_TITLES) do if v.kind == nil and t:find(r[1]) then v.kind = r[2] end end
    -- and from the question's shape: Yes/No, a lone OK (something revealed), a number
    local ids = {}
    for _, o in ipairs(p.options or {}) do ids[#ids + 1] = tostring(o.id) end
    if v.kind == nil and #ids == 2 and ((ids[1] == "yes" and ids[2] == "no") or (ids[1] == "no" and ids[2] == "yes")) then v.kind = "yesno" end
    if v.kind == nil and #ids == 1 and ids[1] == "ok" then v.kind = "reveal" end
    if v.kind == nil and p.mode == "number" then v.kind = "number" end
    v.toLibrary = engineToLibrary(t)
  end
  p.__view = v
  return v
end

function optionColor(p, index, picked)
  local o = (p.options or {})[index] or {}
  if o.tint ~= nil then return o.tint end -- (a side tab's line that sets its own, engineSidePrompt)
  local kind = describePrompt(p).kind
  -- (combat clarity, the user 2026-11-09: the attack parts green, the block parts red, as you are the one attacked;
  -- docs/engine-ui-spec.md 9)
  if o.id == "__allattack" or o.id == "__allsplit" then return ENGINE_COMBAT.attackOn end
  if o.id == "__noattack" then return "#2e3a59" end
  if o.id == "__agree" then return ENGINE_COMBAT.agree end
  if kind == "attack" then return picked and ENGINE_COMBAT.attackOn or ENGINE_COMBAT.attack end
  if kind == "block" then return picked and ENGINE_COMBAT.blockOn or ENGINE_COMBAT.block end
  -- Arena-style, same colours as the corner buttons and the card row: orange main choice, blue alternative,
  -- red for what you picked
  if picked then return "#E53935" end
  if o.id == "__endturn" then return "#2e3a59" end
  if o.id == "__resolve" then return "#b8860b" end -- yellow: pass until the stack is empty
  if o.id == "__group" or o.id == "__loop" or o.id == "__quiet" then return ENGINE_GROUP_COLOR end -- purple, as its corner button
  if p.mode == "single" and index == 1 then return "#e8711a" end
  return "#262626"
end

-- "Graveyards / exile" view: every player's graveyard and exile as a searchable, look-only list in the panel.
engineBrowse = {}     -- colour -> true while that player browses graveyards and exile
local browseCards = {} -- colour -> list shown, { label, card }
local function browsePrompt(color)
  local list, options = {}, {}
  for _, pl in ipairs((lastTable and lastTable.players) or {}) do
    local who = (pl.color == color) and "Your" or ((pl.name or pl.color or "?") .. "'s")
    for _, z in ipairs({ { "graveyard", "graveyard" }, { "exile", "exile" } }) do
      for i = #(pl[z[1]] or {}), 1, -1 do -- newest first
        local c = pl[z[1]][i]
        if c.n ~= nil then list[#list + 1] = { label = c.n .. "   (" .. who .. " " .. z[2] .. ")", card = c } end
      end
    end
  end
  browseCards[color] = list
  for i, e in ipairs(list) do options[i] = { id = "browse:" .. i, label = e.label } end
  return { title = "Graveyards and exile (look only)", mode = "browse",
    text = #list == 0 and "Nothing in any graveyard or exile yet." or "Click a card to read it. Search by name or by whose it is.",
    options = options }
end
-- The open side tab's list (engineOpenTab), shown in the window's answer buttons like a question of mode "browse":
-- Undo's restore points, Settings' switches (each line says what it is now), else the graveyards. nosearch: no box.
function engineSidePrompt(color)
  local tab = engineBrowse[color]
  if tab == "undo" then
    local o = {}
    for k, pt in ipairs((engineRewind and engineRewind.points) or {}) do o[k] = { id = "undo:" .. k, label = tostring(pt.label) } end
    return { title = "Rewind to... (the others vote)", mode = "browse", nosearch = true, options = o,
      text = #o == 0 and ((engineRewind and engineRewind.off) or "No restore points yet.") or "Pick a moment to go back to: the other players vote on it." }
  elseif tab == "settings" then
    -- (the host's switch: what moves on the table is the same for everyone; others see it greyed and can't press it)
    local host = Player[color] ~= nil and Player[color].host
    return { title = "Settings", mode = "browse", nosearch = true,
      text = "My effects: banners, the stack pop-up and table effects, for you only. Sounds and animations are shared: the host's.",
      options = {
        { id = "fx", label = engineEffectsOff[color] and "My effects: off" or "My effects: on" },
        { id = "snd", label = "Table sounds: " .. (engineSoundsMuted and "off" or "on") .. (host and "" or " (the host's)"), tint = not host and ENGINE_THEME.muted or nil },
        { id = "anim", label = "Table animations: " .. (engineAnimOff and "off" or "on") .. (host and "" or " (the host's)"), tint = not host and ENGINE_THEME.muted or nil },
        { id = "pace", label = "Draw / mill / untap by itself: " .. (engineAutoOn(color) and ("on (" .. AUTO_PACE_DELAY .. " s)") or "off") } } }
  end
  return browsePrompt(color)
end

-- The corner's two buttons mirror the prompt: the first (default) choice big, a second useful one small.
local PHASES = { { "upkeep", "Upkeep" }, { "draw", "Draw" }, { "main1", "Main 1" }, { "combat", "Combat" }, { "main2", "Main 2" }, { "end", "End" } }
engineCorner = {} -- colour -> { big = option index or "confirm", small = option index, group = __group's index }
-- A question that puts cards on top or at the bottom of your library ("Put 1 on the bottom"): whole words only, so a
-- card named "Treetop Village" in the title doesn't count.
function engineToLibrary(title)
  local low = " " .. tostring(title or ""):lower() .. " "
  return low:find("%f[%a]bottom%f[%A]") ~= nil or low:find("%f[%a]top%f[%A]") ~= nil
end

-- What the screen calls a player: the Steam name of whoever sits at that colour (as the chat does), an AI player's name
-- ("AI 1"), else the colour (playtest 2026-10-26: "replace Red's turn with the player's name sitting in red").
function engineNameOf(c)
  if c == nil then return "" end
  local pl = Player[c]
  if pl ~= nil and pl.seated and pl.steam_name ~= nil and pl.steam_name ~= "" then return pl.steam_name end
  for _, x in ipairs((lastTable and lastTable.players) or {}) do
    if x.color == c and x.name ~= nil and x.name ~= c then return tostring(x.name) end
  end
  return tostring(c)
end
-- The step you were just asked in, as a banner like YOUR TURN: only for a real question (your priority) and never with
-- Auto-resolve on (playtest 2026-10-26: "what part of your turn ... shouldn't pop up if you have auto pass on or if
-- you don't have any priority"). Combat once per combat. Cleanup has no priority: its banner comes with the
-- discard-to-hand-size question instead (it showed END while asking to discard, playtest 2026-10-26).
engineStepNames = { upkeep = "UPKEEP", draw = "DRAW", main1 = "MAIN PHASE 1", main2 = "MAIN PHASE 2", ["end"] = "END STEP",
  endOfTurn = "END STEP", cleanup = "CLEANUP" }
engineStepSeen = {}
function engineStepBanner(color, t)
  if t == nil or engineEffectsOff[color] or engineAutoResolve[color] or engineSkipTo[color] then return end
  local step = tostring(t.step or "")
  local label = engineStepNames[step] or (step:find("^combat") and "COMBAT") or nil
  if label == nil then return end
  -- (an extra combat or main phase has a banner of its own, by its number: the second combat's key matched the first's)
  if t.phaseNo ~= nil and (label == "COMBAT" or step == "main2") then label = (label == "COMBAT" and "COMBAT (" or "MAIN PHASE (") .. tostring(t.phaseNo) .. ")" end
  local key = tostring(t.turn) .. "|" .. label
  if engineStepSeen[color] == key then return end
  engineStepSeen[color] = key
  local show = function()
    if engineStepSeen[color] ~= key then return end
    setText("eng_banner_" .. color, label)
    setAttr("eng_banner_" .. color, "color", "#FFFFFF")
    setAttr("eng_banner_" .. color, "outline", "#101010E0")
    setAttr("eng_banner_" .. color, "active", "true")
    Wait.time(function() if engineStepSeen[color] == key then setAttr("eng_banner_" .. color, "active", "false") end end, 1.1)
  end
  -- (after the turn banner, not over it)
  local since = engineBannerAt and engineBannerAt[color] and (os.clock() - engineBannerAt[color]) or 99
  if since < 1.7 then Wait.time(show, 1.7 - since) else show() end
end
-- A planar die roll's result on everyone's screen for 4 s: CHAOS, PLANESWALK or BLANK (Planechase, the board's
-- planar.last, said once by its sequence number; a jump board, a rewind or a reload, only records it)
enginePlanarRollSeen = nil
function enginePlanarBanner(m)
  local last = m.planar and m.planar.last
  if last == nil or last.seq == nil or last.seq == enginePlanarRollSeen then return end
  enginePlanarRollSeen = last.seq
  if m.jump then return end
  local word = string.upper(tostring(last.result or ""))
  if word == "" then return end
  for _, c in ipairs(getSeatedPlayers()) do
    if Player[c] ~= nil then
      setText("eng_banner_" .. c, word)
      setAttr("eng_banner_" .. c, "color", word == "CHAOS" and "#FF9A6B" or word == "PLANESWALK" and "#C9A7FF" or "#FFFFFF")
      setAttr("eng_banner_" .. c, "outline", "#101010E0")
      setAttr("eng_banner_" .. c, "active", "true")
      Wait.time(function() if enginePlanarRollSeen == last.seq then setAttr("eng_banner_" .. c, "active", "false") end end, 4)
    end
  end
end
-- ── Archenemy on the table (docs/team-turns-archenemy-plan.md step 9; the bridge's schemeView and the player row's
-- arch / schemeDeck) ──
-- By the archenemy's seat, between their mat and the table's centre: the scheme set in motion last, face up and large
-- (as a plane is), turned to read from their seat, its text in its hover; the other schemes in the command zone (the
-- ongoing ones) in a row to its right; and to its left the scheme deck, a stand-in card with ARCHENEMY and the count
-- on it. All look-only. The archenemy: the player row's arch, else the board's teams.archenemy.
-- Scheme cards are oversized (about 8.9 x 12.7 cm, as planes are) but upright, not landscape: the scheme set in motion,
-- the ongoing row and the deck stand-in are drawn at that size (scale: the oversized card's width over a normal card's,
-- 88.9 / 63.5 mm), never turned as a plane is. At that size the row's cards keep a gap (row is over a card's width)
-- and the deck and the row stay clear of the scheme set in motion.
ENGINE_SCHEME = { toward = 0.42, row = 3.4, rowStart = 4.4, deck = -4.6, y = 2.4, scale = 1.4 }
-- How large a card is drawn in its zone: a plane in play 1.5 (and turned, engineRender); a scheme, set in motion,
-- ongoing or the deck, the oversized card's size; a card attached, linked, revealed or suspended small; else 1.
function engineZoneScale(zone)
  if zone == "attached" or zone == "linked" or zone == "revealed" or zone == "suspended" then return ATTACH_SCALE end
  if zone == "plane" then return 1.5 end
  if zone == "schemenow" or zone == "scheme" or zone == "schemedeck" then return ENGINE_SCHEME.scale end
  return 1
end
function engineArchColor(m)
  for _, pl in ipairs(m.players or {}) do if pl.arch and pl.color ~= nil then return pl.color end end
  return m.teams and m.teams.archenemy or nil
end
-- where a scheme lies: k = 0 the scheme set in motion, 1, 2, ... the row, -1 the deck. On the 4-player table the way
-- from the seat's mat toward the table's centre. On the six-seat table every mat is on a long side (z about +-14.9), so
-- the schemes keep the mat's x (in front of the archenemy's own seat, not between two seats) and come toward the middle
-- strip in z; the row runs toward the table's centre line in x (the corner seats' life trackers are on the outer side,
-- x about +-41.8) and the deck lies on the other side.
function engineSchemeSpot(g, k)
  local six = engineSixSeats()
  local way = (six and g.mat.x * g.right.x > 0) and -1 or 1
  local side = k == 0 and 0 or (k < 0 and ENGINE_SCHEME.deck or (ENGINE_SCHEME.rowStart + (k - 1) * ENGINE_SCHEME.row)) * way
  return Vector((six and g.mat.x or g.mat.x * ENGINE_SCHEME.toward) + g.right.x * side, ENGINE_SCHEME.y, g.mat.z * ENGINE_SCHEME.toward + g.right.z * side)
end
function engineSchemes(m, seen)
  local color = engineArchColor(m)
  local g = color and seatGeometry(color)
  if g == nil then return end
  local rot = Vector(0, g.rotY, 0)
  local nowCard = m.schemeNow and m.schemeNow.card or nil
  if nowCard ~= nil then place(nowCard, engineSchemeSpot(g, 0), rot, seen, nil, { zone = "schemenow", color = color }) end
  local k = 0
  for _, c in ipairs(m.schemes or {}) do
    if nowCard == nil or c.id ~= nowCard.id then
      k = k + 1
      place(c, engineSchemeSpot(g, k), rot, seen, nil, { zone = "scheme", color = color })
    end
  end
  local deck = engineSchemeDeckCard(m, color)
  if deck ~= nil then place(deck, engineSchemeSpot(g, -1), rot, seen, nil, { zone = "schemedeck", color = color }) end
end
-- the scheme deck's stand-in: a card back with ARCHENEMY and the count on it (the room box's place and look)
function engineSchemeDeckCard(m, color)
  for _, pl in ipairs(m.players or {}) do
    if pl.color == color and pl.schemeDeck ~= nil then return engineSchemeDeckOf(color, tonumber(pl.schemeDeck) or 0) end
  end
  return nil
end
function engineSchemeDeckOf(color, n)
  local words = "ARCHENEMY\n" .. tostring(n) .. (n == 1 and " SCHEME" or " SCHEMES")
  return { id = "schemedeck:" .. color, n = "Scheme deck", f = ENGINE_BACK, b = ENGINE_BACK, tl = "Archenemy's scheme deck", cmc = 0,
    tx = engineNameOf(color) .. " is the archenemy: " .. tostring(n) .. " scheme" .. (n == 1 and "" or "s") .. " left, face down. At the start of each of their first main phases the top one is set in motion.",
    dg = words, dgt = "The archenemy's scheme deck: " .. tostring(n) .. " left" }
end
-- "SET IN MOTION: <NAME>" on everyone's screen for 4 s, once per scheme (the bridge's schemeNow.seq; a jump board, a
-- rewind or a reload only records it)
engineSchemeSeen = nil
function engineSchemeBanner(m)
  local now = m.schemeNow
  if now == nil or now.seq == nil or now.seq == engineSchemeSeen then return end
  engineSchemeSeen = now.seq
  if m.jump then return end
  local words = "SET IN MOTION: " .. string.upper(tostring((now.card and now.card.n) or "a scheme"))
  for _, c in ipairs(getSeatedPlayers()) do
    if Player[c] ~= nil then
      setText("eng_banner_" .. c, words)
      setAttr("eng_banner_" .. c, "color", "#FFD27A")
      setAttr("eng_banner_" .. c, "outline", "#101010E0")
      setAttr("eng_banner_" .. c, "active", "true")
      Wait.time(function() if engineSchemeSeen == now.seq then setAttr("eng_banner_" .. c, "active", "false") end end, 4)
    end
  end
end
-- Best of three's roll for game 1 on everyone's banner for 4 s: "BLUE WINS THE ROLL (14–7)" (the bridge's matchRoll,
-- said once by its sequence number; a jump board, a rewind or a reload, only records it)
engineMatchRollSeen = nil
function engineMatchRollBanner(m)
  local roll = m.matchRoll
  if roll == nil or roll.seq == nil or roll.seq == engineMatchRollSeen then return end
  engineMatchRollSeen = roll.seq
  if m.jump or roll.text == nil then return end
  for _, c in ipairs(getSeatedPlayers()) do
    if Player[c] ~= nil then
      setText("eng_banner_" .. c, tostring(roll.text))
      setAttr("eng_banner_" .. c, "color", "#FFD27A")
      setAttr("eng_banner_" .. c, "outline", "#101010E0")
      setAttr("eng_banner_" .. c, "active", "true")
      Wait.time(function() if engineMatchRollSeen == roll.seq then setAttr("eng_banner_" .. c, "active", "false") end end, 4)
    end
  end
end
-- Best of three's game number on the phase bar, after DAY or NIGHT: "GAME 2 OF 3" (the bridge's match); "" outside a match
function engineMatchTag(t)
  if t == nil or t.match == nil or t.match == "" then return "" end
  return "      <b><color=#FFD27A>" .. tostring(t.match) .. "</color></b>"
end
-- On screen when the game ends, like YOUR TURN (the board just stood still with its attack lines, playtest 2026-10-26)
-- (the big VICTORY / DEFEAT, then "<NAME> WINS THE GAME", is the table effects' result banner; this step banner says the
-- same for a player who turned the effects off, so nobody sees two at once (both showed together, item 14 2026-11-10))
function engineGameOverBanner(m)
  local gen = engineGen -- (a New game within the 6 s: the old game's banner is left out)
  for _, c in ipairs(getSeatedPlayers()) do
    if Player[c] ~= nil and engineEffectsOff[c] then
      -- (a step banner's own timer, shown just before the game ended, would hide this one: its key no longer matches)
      engineStepSeen[c] = "over"
      if engineBannerSeen ~= nil then engineBannerSeen[c] = "over" end
      setText("eng_banner_" .. c, m.winner == nil and "DRAW" or (engineWonBy(m, c) and "VICTORY" or "DEFEAT"))
      setAttr("eng_banner_" .. c, "color", engineWonBy(m, c) and "#FFD27A" or "#D6E4FF")
      setAttr("eng_banner_" .. c, "outline", "#101010E0")
      setAttr("eng_banner_" .. c, "active", "true")
      Wait.time(function()
        if gen ~= engineGen then return end
        setText("eng_banner_" .. c, engineWinsWords(m))
        Wait.time(function() if gen == engineGen then setAttr("eng_banner_" .. c, "active", "false") end end, 4)
      end, 2)
    end
  end
end
-- What a target question offers: { cards, players, spells, walkers }, walkers true when it offers cards and every one
-- is a planeswalker ("target player or planeswalker": the hint names both, item 24 2026-11-11). One reading for the
-- hint and for the click on a card the question leaves out.
function engineTargetSorts(q)
  local s = { cards = false, players = false, spells = false, walkers = true }
  for _, o in ipairs((q and q.options) or {}) do
    local id = tostring(o.id)
    if id:find("^player|") then s.players = true
    elseif id:find("^spell|") then s.spells = true
    elseif id:find("^card|") then
      s.cards = true
      if not hasType(engineStatic[id:sub(6)] or {}, "Planeswalker") then s.walkers = false end
    end
  end
  s.walkers = s.cards and s.walkers
  return s
end
-- Which side of the combat a player is on now: "attack" on their own turn, "block" while a creature attacks them or
-- one of their planeswalkers (or a blockers question is theirs), else nil. Read from the board (atk / atkT).
function engineCombatSide(color, t)
  if t == nil or not tostring(t.step or ""):find("^combat") then return nil end
  if engineMyTurn(t, color) then return "attack" end
  local q = enginePrompts[color]
  if q ~= nil and describePrompt(q).kind == "block" then return "block" end
  for _, pl in ipairs(t.players or {}) do
    for _, c in ipairs(pl.battlefield or {}) do
      -- (in a shared-turn game an attack on the partner is the whole defending team's, 805.10d)
      local at = c.atk and c.atkT ~= nil and ((engineMeta[c.atkT] or {}).color or c.atkT) or nil
      if at ~= nil and (c.atkT == color or at == color or engineTurnPartners(t, at, color)) then return "block" end
    end
  end
  return nil
end
-- Two-Headed Giant Level 2: while a partner is asked their part of the team's attack or block (each partner declares
-- their own creatures, one after the other: docs/2hg-level2-combat.md), the other partner's line says so: "White is
-- declaring attackers for your team...". The team's joint block (the bridge's joint, CR 805.10d: a Level 1 team blocks
-- so too) says "Waiting for Yellow..." while the partner decides. nil outside a shared-turn game or a joint block, or
-- when no partner's question is a combat one (an AI partner's questions never reach the table).
function engineTeamDeclaring(t, color)
  if t == nil or t.gameOver then return nil end
  for _, c in ipairs(engineTeamOf(t, color) or {}) do
    local q = c ~= color and enginePrompts[c] or nil
    local kind = q ~= nil and describePrompt(q).kind or nil
    if kind == "block" and q.joint ~= nil then return "Waiting for " .. engineNameOf(c) .. "..." end
    if t.activeTeam ~= nil and (kind == "attack" or kind == "block") then
      return engineNameOf(c) .. " is declaring " .. (kind == "attack" and "attackers" or "blockers") .. " for your team..."
    end
  end
  return nil
end
-- The joint block's own blocks as the prompt pre-filled them (the bridge's "on" options: the defender's current blocks)
-- still picked, and nothing else: Agree is then the big corner button; any change makes it Done.
function engineJointUnchanged(color, p)
  local sel = engineSelected[color] or {}
  for i, o in ipairs((p and p.options) or {}) do
    if tostring(o.id):sub(1, 2) ~= "__" and (sel[i] == true) ~= (o.on == true) then return false end
  end
  return true
end
-- Arena-style corner: a big button for the main choice, a smaller one for the second, and the turn's phases.
function engineUpdateCorner(color, p)
  local t = lastTable
  local step = tostring(t and t.step or "")
  local parts = {}
  for _, ph in ipairs(PHASES) do
    local here = step == ph[1] or (ph[1] == "combat" and step:find("^combat")) or (ph[1] == "end" and (step == "end" or step == "cleanup" or step == "endOfTurn"))
    local name = (here and step == "cleanup") and "Cleanup" or ph[2]
    -- (an extra combat or main phase by its number, the bridge's phaseNo: "COMBAT (2)", "MAIN (3)"; the first ones
    -- looked the same, readability audit D6)
    if here and t.phaseNo ~= nil and (ph[1] == "combat" or ph[1] == "main2") then name = (ph[1] == "combat" and "Combat" or "Main") .. " (" .. tostring(t.phaseNo) .. ")" end
    -- (COMBAT green on your own turn, red while you are the one attacked: combat clarity, docs/engine-ui-spec.md 9)
    local side = (here and ph[1] == "combat") and engineCombatSide(color, t) or nil
    local gold = side == "attack" and ENGINE_COMBAT.attackWord or side == "block" and ENGINE_COMBAT.blockWord or "#FFD27A"
    parts[#parts + 1] = here and ("<b><color=" .. gold .. ">" .. string.upper(name) .. "</color></b>") or name
  end
  local whose = t and t.active and ((t.active == color) and "<b><color=#7CFC9A>YOUR TURN</color></b>" or ("<b>" .. string.upper(engineNameOf(t.active)) .. "'S TURN</b>")) or ""
  whose = whose .. engineTeamTurnTag(t, color) -- (Two-Headed Giant: the team whose turn it is)
  -- (Level 2: the turn is the team's, said once: "YOUR TEAM'S TURN", "TEAM WHITE + RED'S TURN")
  if t ~= nil and t.active ~= nil and t.activeTeam ~= nil then
    whose = engineMyTurn(t, color) and ("<b><color=#7CFC9A>" .. engineTeamTurnWords(t, color) .. "</color></b>") or ("<b>" .. engineTeamTurnWords(t, color) .. "</b>")
  end
  -- (the round, before whose turn: "ROUND 3   WHITE'S TURN", one more each time every player has had a turn: the bridge's roundOf)
  if t ~= nil and t.active ~= nil and t.round ~= nil then whose = "<b>ROUND " .. tostring(t.round) .. "</b>      " .. whose end
  setAttr("eng_phase_" .. color, "active", t ~= nil and "true" or "false")
  setAttr("eng_phasebg_" .. color, "active", t ~= nil and "true" or "false")
  -- day or night, once a daybound card has made it one (nothing showed it, playtest 2026-10-26)
  local day = (t and t.day == "day") and "      <b><color=#FFE08A>DAY</color></b>" or ((t and t.day == "night") and "      <b><color=#9FB4FF>NIGHT</color></b>" or "")
  -- (and the plane in play, Planechase: after DAY or NIGHT, docs/planechase-dungeon-engine-spec.md P9)
  for _, pc in ipairs((t and t.planes) or {}) do
    local st = engineStatic[pc.id] or pc
    day = day .. "      <b><color=#C9A7FF>" .. (hasType(st, "Phenomenon") and "PHENOMENON: " or "PLANE: ") .. string.upper(tostring(st.n or "?")) .. "</color></b>"
  end
  day = day .. engineMatchTag(t) -- (best of three: GAME 2 OF 3)
  -- (a finished game shows no turn: the bar read "YOUR TURN ... MAIN 1" after the engine ended Kykar's game, #16)
  if t ~= nil and t.gameOver then
    enginePhaseParts[color] = nil
    setText("eng_phase_" .. color, "<b><color=#FFD27A>GAME OVER</color></b>" .. (t.overWhy and ("      " .. engineCut(tostring(t.overWhy), 150)) or ""))
  else
    -- (the turn timer's clocks after whose turn it is; kept, so the clock's ticks redraw only this line, engineOnClock;
    -- none with no game: the bar is hidden then)
    enginePhaseParts[color] = t ~= nil and { whose, table.concat(parts, "   ›   ") .. day } or nil
    setText("eng_phase_" .. color, whose .. engineClockTag() .. "      " .. table.concat(parts, "   ›   ") .. day)
  end
  -- instruction line (Arena-style): what the open question wants, in table terms; or who you're waiting for
  local hint = ""
  local q = enginePrompts[color]
  if q ~= nil then
    local kind = enginePromptKind and enginePromptKind(q)
    local title = tostring(q.title or "")
    local low = title:lower()
    -- (Arena's top line: the question, then one short line on how to answer it here)
    if kind == "cards" and describePrompt(q).toLibrary then
      hint = title .. (engineExactPick(q) and "\nClick the card to put there: the last click answers. Dragging works too."
        or "\nClick a card, then your library (or Done). Dragging it there works too.")
    -- (cards in a graveyard or exile pile, maybe another player's: nothing on the table glows, so say where they are;
    -- Dauthi Voidwalker's choice among the AI's exiled cards showed only Done, hp-07 2026-10-27)
    -- (copies of cards in a pile are cast, the cards stay: nothing to drag out, Kykar hand test #27; any kind, as the
    -- pile's cards are no objects of their own)
    elseif q.copies then
      hint = title .. "\nPick it in the card row or the Engine panel."
    -- (by the question's own kind too: cards only in piles have no objects, so enginePromptKind finds no "cards" and the
    -- hint was the bare title, Mairsil's cage choice from the graveyard, hand test #4)
    elseif q.pileChoices ~= nil and (kind == "cards" or describePrompt(q).kind == "cards") then
      -- (some in a pile, some on the table or in the hand: both ways, Mairsil's cage choice from hand or graveyard, hand
      -- test #4 2026-11-18)
      hint = title .. (#q.pileChoices < #(q.options or {}) and "\nClick a glowing card, or right-click a graveyard or exile pile -> Search and drag the card out. Or Choices (top left)."
        or "\nRight-click that graveyard or exile pile -> Search, and drag the card out. Or Choices (top left).")
    elseif kind == "cards" and engineExactPick(q) then
      hint = title .. "\nClick " .. q.max .. " glowing card: the last click answers." .. (q.cancel and " (Or Cancel.)" or "") -- (engineExactPick: one card)
    elseif kind == "cards" then hint = title .. (q.cancel and "\nClick the glowing cards, then Done (or Cancel)." or "\nClick the glowing cards, then Done.")
    elseif kind == "target" then
      local sorts = engineTargetSorts(q)
      local cards, players, spells = sorts.cards, sorts.players, sorts.spells
      -- (targets in a graveyard or exile come with a picture: more than the card row holds are picked in the Engine panel,
      -- which then opens; "Click a glowing card" showed with nothing glowing, hp-07 #41 2026-10-27)
      local pile = enginePileOnly(q)
      -- (a spell on the stack glows green and is clicked like a card: the object that shows it there, its own card, its
      -- "On the stack" card, its source or its caster's "+N more" card, engineSpellObj; the panel lists every one. Before
      -- 2026-11-24 nothing glowed: hp-01 #5)
      if spells and not cards and not players then hint = title .. "\nClick the glowing spell on the stack, or pick it in the Engine panel (Choices, top left)."
      elseif engineAnswerPlace(q) == "panel" then hint = title .. "\nThe cards are in a graveyard or exile: pick one in the Engine panel."
      -- (the cards pictures in the card row: nothing glows on the table, hp-07 re-test 2026-10-27; with players too, a
      -- life counter, suite review)
      elseif pile > 0 and pile == #(q.options or {}) then hint = title .. "\nClick its picture in the card row."
      elseif pile > 0 and players then hint = title .. "\nClick its picture in the card row or a player's life counter."
      elseif cards and players and sorts.walkers then hint = title .. "\nClick a player's life counter or a glowing planeswalker."
      else hint = title .. ((cards and players) and "\nClick a glowing card or a life counter." or players and "\nClick a player's life counter." or "\nClick a glowing card.") end
    elseif kind == "attack" then hint = title .. "\nClick a creature, then who it attacks. Or All attack / No attacks."
    elseif kind == "block" and q.joint ~= nil then hint = title .. "\nAgree, or change: your creature, then the attacker it blocks, then Done."
    elseif kind == "block" then hint = title .. "\nClick your creature, then the attacker it blocks."
    elseif kind == "mana" then
      local life = engineLifePayOption(q)
      hint = title .. (life and ("\nTap lands (Q/E), Auto-pay, or " .. tostring(q.options[life].label) .. (engineAnswerPlace(q) == "panel" and " (in the Engine panel)." or "."))
        or "\nTap lands (Q/E), or Auto-pay.")
    elseif describePrompt(q).kind ~= "priority" then hint = title end
    -- (the bridge's "note" for a question answered on the table: the panel's text isn't seen there; Connive's "a nonland
    -- card discarded puts a +1/+1 counter" was missing, hp-06 2026-10-28)
    if hint ~= "" and q.note ~= nil and q.note ~= "" then hint = hint .. "\n" .. engineCut(tostring(q.note), 140) end
    if describePrompt(q).kind == "priority" or step == "cleanup" then engineStepBanner(color, t) end
  elseif engineTeamDeclaring(t, color) ~= nil then
    hint = engineTeamDeclaring(t, color)
  elseif t ~= nil and t.priority ~= nil and t.priority ~= color and not t.gameOver then
    hint = engineTeamPriorityHint(t, color) or ("Waiting for " .. engineNameOf(t.priority) .. "...")
  elseif t ~= nil and t.priority == color and not t.gameOver then
    hint = "Thinking..." -- you answered; the engine hasn't asked the next thing yet (instant click feedback)
  end
  setAttr("eng_hint_" .. color, "active", hint ~= "" and "true" or "false")
  setText("eng_hint_" .. color, hint ~= "" and hint or " ")
  -- (the "Waiting for ..." line flashes in rainbow colours once it has waited 5 s: engineWaitFlash)
  local waitingFor = hint:match("^Waiting for (.-)%.%.%.$")
  local w = engineWaiting[color]
  if waitingFor == nil then
    if w ~= nil then engineWaiting[color] = nil setAttr("eng_hint_" .. color, "color", "#F2F2F2") end
  elseif w == nil or w.who ~= waitingFor then
    engineWaiting[color] = { who = waitingFor, since = os.clock() }
    setAttr("eng_hint_" .. color, "color", "#F2F2F2")
  end
  -- turn banner when the turn changes
  engineBannerSeen = engineBannerSeen or {}
  if t ~= nil and t.active ~= nil and engineBannerSeen[color] ~= tostring(t.active) .. "|" .. tostring(t.turn) then
    local first = engineBannerSeen[color] == nil
    engineBannerSeen[color] = tostring(t.active) .. "|" .. tostring(t.turn)
    if not first and not engineEffectsOff[color] then
      setText("eng_banner_" .. color, t.activeTeam ~= nil and engineTeamTurnWords(t, color) or t.active == color and "YOUR TURN" or (string.upper(engineNameOf(t.active)) .. "'S TURN"))
      engineBannerAt = engineBannerAt or {}
      engineBannerAt[color] = os.clock()
      -- gold for your turn, blue-white for someone else's (as Arena). (Not UI.show / UI.hide: they showed every
      -- player's banner to everyone, YOUR TURN over BLUE'S TURN, playtest 2026-10-23; "active" keeps it to its player.)
      setAttr("eng_banner_" .. color, "color", engineMyTurn(t, color) and "#FFD27A" or "#D6E4FF")
      setAttr("eng_banner_" .. color, "outline", engineMyTurn(t, color) and "#2a1600E0" or "#0b1a3aE0")
      setAttr("eng_banner_" .. color, "active", "true")
      local mark = engineBannerSeen[color]
      Wait.time(function() if engineBannerSeen[color] == mark then setAttr("eng_banner_" .. color, "active", "false") end end, 1.6)
    end
  end
  local big, small, bigLabel, smallLabel, labelOnly
  local group, groupLabel, groupTip = nil, nil, nil -- the third button: "Resolve N× <name>" (__group), when offered
  if p ~= nil and p.mode == "browse" then p = enginePrompts[color] end
  -- (a finished game asks nothing: Next and End turn stayed under GAME OVER after a concession, Kykar re-test new bug 8)
  local over = t ~= nil and t.gameOver
  if over then p = nil end
  -- (the attack question's buttons that attack green, the blockers question's Done red, No attacks navy where it is
  -- set below; any other question orange and navy: combat clarity, docs/engine-ui-spec.md 9)
  local ck = p ~= nil and describePrompt(p).kind or nil
  local bigColor = ck == "attack" and ENGINE_COMBAT.attackOn or ck == "block" and ENGINE_COMBAT.blockOn or "#e8711a"
  local smallColor = ck == "attack" and ENGINE_COMBAT.attackOn or "#2e3a59"
  if p ~= nil and p.mode == "single" and p.options and p.options[1] then
    big, bigLabel = 1, p.options[1].label
    -- (another seat's loop: "No responses for this loop (Blue repeating ×1000)" alone on the panel, the bridge's
    -- loopQuietShow; the whole label is the Choices panel's, the question names the loop)
    if p.options[1].id == "__quiet" then bigLabel = "No responses" end
    for i, o in ipairs(p.options) do
      if i > 1 and (o.id == "__endturn" or o.id == "__resolve" or o.id == "no" or o.id == "mull") then small, smallLabel = i, o.label break end
      -- (Cancel takes a spell back while paying for it: it was only in the Engine panel, playtest 2026-10-24)
      if i > 1 and o.id == "__cancel" and small == nil then small, smallLabel = i, "Cancel" end
    end
    for i, o in ipairs(p.options) do
      -- (or a repeated yes/no's "No ×3": the bridge's offerRepeat, answering this one and the next ones alike; or a
      -- loop's "Repeat ×N" at priority, the bridge's loopOfferFor, when no "Resolve N×" is offered)
      -- (or "No responses for this loop" in the priority question while another seat repeats, loopQuietFor)
      if i > 1 and (o.id == "__group" or o.id == "__repeat:no" or o.id == "__loop" or o.id == "__quiet") then group, groupTip = i, tostring(o.label) break end
    end
    -- (the whole label when it fits, "Resolve 12× Spirit Token"; else without "Resolve ", then cut; the tooltip keeps it all)
    if group ~= nil then
      groupLabel = groupTip
      if #groupLabel > 28 and groupLabel:sub(1, 8) == "Resolve " then groupLabel = groupLabel:sub(9) end
      if #groupLabel > 28 then groupLabel = engineCut(groupLabel, 27) .. "…" end
      if p.options[group].id == "__quiet" then groupLabel = "No responses" end
    end
  elseif p ~= nil and p.mode == "multi" then
    big, bigLabel = "confirm", "Done"
    -- attacks, as Arena: nothing chosen yet: No attacks / All attack; some chosen: Attack (n) / No attacks. (The
    -- second button used to be overwritten with "Attack", so No attacks never showed, playtest 2026-10-24.)
    -- (and "Attack all split evenly", the bridge's __allsplit for more than 10 attackers, the third button beside All
    -- attack while nothing is chosen, the user 2026-11-25)
    local all, none, agree, split
    for i, o in ipairs(p.options or {}) do
      if o.id == "__allattack" then all = i end
      if o.id == "__allsplit" then split = i end
      if o.id == "__noattack" then none = i end
      if o.id == "__agree" then agree = i end
    end
    -- (the team's joint block: one click agrees while the pre-filled blocks are unchanged; a change is sent with Done)
    if agree ~= nil and engineJointUnchanged(color, p) then big, bigLabel, bigColor = agree, "Agree", ENGINE_COMBAT.agree end
    if all ~= nil or none ~= nil then
      local n = 0
      for k in pairs(engineSelected[color] or {}) do
        local o = p.options[k]
        if o ~= nil and tostring(o.id):sub(1, 2) ~= "__" then n = n + 1 end
      end
      if n == 0 then
        if none ~= nil then big, bigLabel = none, "No attacks" else big, bigLabel = "confirm", "No attacks" end
        bigColor = "#2e3a59"
        if all ~= nil then small, smallLabel = all, "All attack" end
        if split ~= nil then group, groupLabel, groupTip = split, "Attack all split evenly", "Attack all split evenly" end
      else
        big, bigLabel = "confirm", "Attack (" .. n .. ")"
        if none ~= nil then small, smallLabel, smallColor = none, "No attacks", "#2e3a59" end
      end
    end
    -- an exact number to pick answers by itself at the last click (engineConfirmIfComplete): no Done, which would land
    -- on the next question (it passed main 1 after a player's life counter answered "choose a player to draw", playtest
    -- 2026-10-27); the button counts instead and does nothing
    if all == nil and none == nil and engineExactPick(p) then
      big, bigLabel, labelOnly = nil, count(engineSelected[color]) .. " of " .. p.max .. " chosen", true
      -- (once the pick is made and still unanswered, the button sends it: "1 of 1 chosen" did nothing when pressed and
      -- the question could only be answered by dragging, Volrath's Shapeshifter's discard, Mairsil hand test #14)
      if count(engineSelected[color]) == p.max then big, bigLabel, labelOnly = "confirm", "Done (" .. p.max .. " of " .. p.max .. " chosen)", nil end
    end
    -- (a pick-many question that may take every choice, the bridge's All (N): "Select all (N)" as the third button, one
    -- click answers with all of them; it was only a line in the Engine panel, the user 2026-11-30 "if a card says any
    -- number of target x make sure there's a select all button for it")
    if all == nil and none == nil and group == nil then
      for i, o in ipairs(p.options or {}) do
        if o.id == "__pickall" then group, groupLabel, groupTip = i, "Select a" .. tostring(o.label):sub(2), "Choose every one of them" break end
      end
    end
    if small == nil and p.cancel then small, smallLabel = "cancel", "Cancel" end
  end
  -- a long label ("Keep this order:Mist-Syndicate Naga, Crystal Ball, ...") keeps only the part before the colon
  if bigLabel and #bigLabel > 22 and bigLabel:find(":") then bigLabel = bigLabel:sub(1, bigLabel:find(":", 1, true) - 1) end
  if smallLabel and #smallLabel > 30 and smallLabel:find(":") then smallLabel = smallLabel:sub(1, smallLabel:find(":", 1, true) - 1) end
  -- (longer still: two lines at a smaller font, the whole label in its tooltip; cut at one line, "Sacrifice a nonland
  -- p..." and "Pay Reveal a Swamp or..." hid what they paid, hand test Mairsil bug 26)
  local bigFull, smallFull = bigLabel, smallLabel
  local bigTwo, smallTwo
  bigLabel, bigTwo = engineCornerText(bigLabel, 22, ENGINE_CORNER_WRAP.big)
  smallLabel, smallTwo = engineCornerText(smallLabel, 30, ENGINE_CORNER_WRAP.small)
  -- (passing priority with mana floating loses it: the pass button says how much is in your pool, "Next (3 floating)",
  -- PLAN 2026-11-13; after the cut above, so the count is never cut off: "Resolve (999 floating)" is 22)
  -- (the pool of the player the priority is for: a player this seat controls, Mindslaver's turn, is the bridge's
  -- forColor, their mana the pass loses, not the controller's own)
  if big == 1 and p.options[1].id == "__pass" then
    local n = enginePoolTotal(p.forColor or color)
    if n > 0 then bigLabel = bigLabel .. " (" .. n .. " floating)" end
  end
  if big == nil and small == nil and p == nil and not over and engineLinger(color, function() engineUpdateCorner(color, nil) end) then return end
  -- a button whose words just changed under the pointer ignores clicks for 0.6 s (Resolve became Next as the spell
  -- resolved by itself, and the click meant for Resolve passed the main phase, playtest 2026-10-26). Only a new
  -- question the player did nothing for counts: their own picks ("Attack (1)") change the words too, and so does the
  -- payment that follows their own cast (Auto-pay, clicked at once).
  local was = engineCorner[color] or {}
  local asked = p and (tostring(p.promptId) .. "|" .. tostring(p.step)) or was.asked
  local acted = engineActedAt[color] ~= nil and was.shownAt ~= nil and engineActedAt[color] >= was.shownAt
  local fresh = asked ~= was.asked and not acted
  engineCorner[color] = { big = big, small = small, bigLabel = bigLabel, smallLabel = smallLabel, asked = asked,
    shownAt = (asked ~= was.asked) and os.clock() or was.shownAt,
    bigAt = (fresh and was.bigLabel ~= nil and bigLabel ~= nil and was.bigLabel ~= bigLabel) and os.clock() or was.bigAt,
    smallAt = (fresh and was.smallLabel ~= nil and smallLabel ~= nil and was.smallLabel ~= smallLabel) and os.clock() or was.smallAt,
    group = group, groupLabel = groupLabel,
    groupAt = (fresh and was.groupLabel ~= nil and groupLabel ~= nil and was.groupLabel ~= groupLabel) and os.clock() or was.groupAt }
  setButton("eng_big_" .. color, { active = (big ~= nil or labelOnly) and "true" or "false", text = bigLabel or " ", color = bigColor,
    fontSize = bigTwo and ENGINE_CORNER_WRAP.bigFont or "26", tooltip = bigTwo and bigFull or "" })
  setButton("eng_big2_" .. color, { active = small ~= nil and "true" or "false", text = smallLabel or " ", color = smallColor,
    fontSize = smallTwo and ENGINE_CORNER_WRAP.smallFont or "18", tooltip = smallTwo and smallFull or "" })
  -- (no call while it was never shown: the XML has it hidden, and the hint at its usual place)
  if group ~= nil then
    -- (green for the attack split, as All attack; purple again for a group after it: the colour is only set once changed)
    local splitOn = p ~= nil and p.options[group] ~= nil and p.options[group].id == "__allsplit"
    setButton("eng_big3_" .. color, { active = "true", text = groupLabel, tooltip = groupTip,
      color = splitOn and ENGINE_COMBAT.attackOn or (uiCache["eng_big3_" .. color .. "|color"] ~= nil and ENGINE_GROUP_COLOR or nil) })
  elseif uiCache["eng_big3_" .. color .. "|active"] == "true" then
    setButton("eng_big3_" .. color, { active = "false" })
  end
  -- (the instruction line sits above the corner's top button: up one row while the third shows)
  if group ~= nil or uiCache["eng_hint_" .. color .. "|offsetXY"] ~= nil then
    setAttr("eng_hint_" .. color, "offsetXY", group ~= nil and "-20 246" or "-20 196")
  end
  for _, g in ipairs({ "start", "combat", "end" }) do
    setButton("eng_stop_" .. g .. "_" .. color, { color = engineStopsOf(color)[g] and "#b8860b" or "#262626" })
  end
  -- (the ability panel follows the board too: a tap, a counter, priority moving on greys or brightens its lines)
  if engineAbPanelFor ~= nil and engineAbPanelFor[color] ~= nil then
    local ok, err = pcall(engineAbPanelShow, color, engineAbPanelFor[color])
    if not ok then print("[MTG] ability panel: " .. tostring(err)) end
  end
end
engineStops = {} -- colour -> { start = true, combat = true, end = true }
-- Start of turn and End of turn are on until a player switches them off (2026-10-24: "we are skipping upkeep priority
-- and end step priority"); they only stop when you can do something there. Same default in the bridge (DEFAULT_STOPS).
function engineStopsOf(color)
  if engineStops[color] == nil then engineStops[color] = { start = true, ["end"] = true } end
  return engineStops[color]
end

-- whether n picks answer a multi-pick question p: from its min (0 when unsaid) to its max (99); the one rule for the
-- row's Done colour and confirm's refusal, which say the same of the same picks
function engineCountOk(p, n)
  return n >= (p.min or 0) and n <= (p.max or 99)
end
-- ───────── combat pickers under tabs (combat clarity, docs/engine-ui-spec.md 9) ─────────
-- "Attacker and defender pickers organised under tabs, so a big token board doesn't need endless scrolling; same-named
-- tokens (#1 to #20) under one tab" (the user, 2026-11-09). An attack or blockers question with more than
-- ENGINE_CTAB_MIN creature lines and two or more names gets a row of tabs under the search box, one per name of the
-- creature you choose with (the attacker, the blocker): the list shows that tab's lines, All attack / No attacks above
-- them. ENGINE_CTABS buttons; with more names the last one turns the tabs' page. A search looks through every tab.
ENGINE_CTABS, ENGINE_CTAB_MIN = 8, 8
engineCombatTab = {} -- colour -> { prompt = promptId, key = the open tab's name, page = the tabs' page }
function engineCombatTabsXml(c)
  local rows = {}
  for r = 0, 1 do
    local b = {}
    for k = r * 4 + 1, r * 4 + 4 do
      b[#b + 1] = '<Button id="eng_ctab_' .. c .. '_' .. k .. '" onClick="onMtgCTab" color="#1A1A1A" textColor="#ffffff" fontSize="12" active="false"> </Button>'
    end
    rows[#rows + 1] = '<HorizontalLayout spacing="3" childForceExpandWidth="true">' .. table.concat(b) .. '</HorizontalLayout>'
  end
  return '    <VerticalLayout id="eng_ctabs_' .. c .. '" preferredHeight="56" spacing="3" childForceExpandHeight="true" active="false">' .. table.concat(rows) .. '</VerticalLayout>\n'
end
-- The name a combat line is filed under: its label's start, the bridge's name for the creature ("Spirit Token 1/1 #3 →
-- Blue", "Wall of Omens 0/4 [1 +1/+1 counter] (2 dmg) blocks ..."), without the number, size, counters and damage.
-- The label, not engineStatic: it is what the player reads, and a face-down creature's says only "(face-down)".
function engineCombatName(label)
  local l = tostring(label or "")
  local cut = l:find(" blocks ", 1, true) or l:find(" →", 1, true)
  if cut ~= nil then l = l:sub(1, cut - 1) end
  -- (the bridge's cardLabel and numberedLabels add, in this order: the size, the counters, the damage, the number;
  -- taken off last first, so a Spirit with a counter or damage on it sits under Spirit Token with the rest)
  return (l:gsub(" #%d+$", ""):gsub(" %(%d+ dmg%)$", ""):gsub(" %[[^%]]*%]$", ""):gsub(" %-?%d+/%-?%d+$", ""))
end
-- the question's tabs, in the order of its lines: { { key, n = creatures, picked = creatures picked, opts = { index = true } } },
-- or nil when it gets none
function engineCombatGroups(color, p)
  local kind = p ~= nil and p.mode == "multi" and describePrompt(p).kind or nil
  if kind ~= "attack" and kind ~= "block" then return nil end
  local groups, byKey, lines = {}, {}, 0
  local sel = engineSelected[color] or {}
  for i, o in ipairs(p.options or {}) do
    local id = tostring(o.id)
    local bar = id:find("|", 1, true)
    if bar ~= nil and id:sub(1, 2) ~= "__" then
      lines = lines + 1
      local own = id:sub(1, bar - 1)
      local key = engineCombatName(o.label)
      local g = byKey[key]
      if g == nil then
        g = { key = key, n = 0, picked = 0, opts = {}, own = {}, chose = {} }
        byKey[key] = g
        groups[#groups + 1] = g
      end
      g.opts[i] = true
      if not g.own[own] then g.own[own] = true g.n = g.n + 1 end
      if sel[i] and not g.chose[own] then g.chose[own] = true g.picked = g.picked + 1 end
    end
  end
  if lines <= ENGINE_CTAB_MIN or #groups < 2 then return nil end
  return groups
end
-- Draws the tab row for colour's open question p (nil hides it) and returns the open tab's group, or nil: then the
-- list shows every line (no tabs, or a search under way)
function engineCombatTabsDraw(color, p, filter)
  local groups = p ~= nil and engineCombatGroups(color, p) or nil
  if not panelReady then return nil end
  -- (no UI call while there were and are no tabs: as the XML has it)
  if groups == nil and uiCache["eng_ctabs_" .. color .. "|active"] ~= "true" then engineCombatTab[color] = nil return nil end
  setAttr("eng_ctabs_" .. color, "active", groups and "true" or "false")
  -- (the answers' list gives the tabs their room: the window keeps its height)
  setAttr("eng_scroll_" .. color, "preferredHeight", groups and "258" or "318")
  if groups == nil then engineCombatTab[color] = nil return nil end
  local st = engineCombatTab[color]
  if st == nil or st.prompt ~= p.promptId then st = { prompt = p.promptId, page = 0 } engineCombatTab[color] = st end
  local paged = #groups > ENGINE_CTABS
  local per = paged and ENGINE_CTABS - 1 or ENGINE_CTABS
  local pages = math.ceil(#groups / per)
  st.page = st.page % pages
  -- the open tab: the one clicked; none yet (a new question, a new page of tabs) or gone: the page's first
  local open = nil
  for _, g in ipairs(groups) do if g.key == st.key then open = g end end
  if open == nil then open = groups[st.page * per + 1] st.key = open.key end
  local searching = filter ~= nil and filter ~= ""
  -- (what each button stands for as drawn, which onMtgCTab reads: a tab's name, or true for More tabs)
  st.slots = {}
  for k = 1, ENGINE_CTABS do
    local g = groups[st.page * per + k]
    local id = "eng_ctab_" .. color .. "_" .. k
    if paged and k == ENGINE_CTABS then
      st.slots[k] = true
      setButton(id, { text = "More tabs (" .. (st.page + 1) .. "/" .. pages .. ")", color = "#333333", textColor = ENGINE_THEME.text, active = "true" })
    elseif g ~= nil and k <= per then
      st.slots[k] = g.key
      local on = g == open and not searching
      setButton(id, { text = engineCut(g.key, 13) .. " (" .. (g.picked > 0 and (g.picked .. "/" .. g.n) or tostring(g.n)) .. ")",
        color = on and ENGINE_THEME.tabOn or ENGINE_THEME.dock, textColor = on and ENGINE_THEME.gold or ENGINE_THEME.text, active = "true" })
    else
      setAttr(id, "active", "false")
    end
  end
  if searching then return nil end
  return open
end
local function updateOptions(color)
  -- (a fix from hand: the engine is paused, and the panel lists the player's hand instead, M7 §12)
  if engineFixHandDraw ~= nil and engineFixHandDraw(color) then engineCombatTabsDraw(color, nil) return end
  local p = engineBrowse[color] and engineSidePrompt(color) or enginePrompts[color]
  -- (the combat tabs: only for an open attack or blockers question, never under a side tab)
  local tabGroup = engineCombatTabsDraw(color, not engineBrowse[color] and p or nil, string.lower(engineFilter[color] or ""))
  engineVisible[color] = {}
  if p == nil then
    setText("eng_title_" .. color, (lastTable and lastTable.gameOver) and "Game over" or "Waiting for other players...")
    setText("eng_text_" .. color, " ")
    setAttr("eng_search_" .. color, "active", "false")
    setAttr("eng_confirm_" .. color, "active", "false")
    setAttr("eng_cancel_" .. color, "active", "false")
    for k = 1, POOL do setAttr("eng_opt_" .. color .. "_" .. k, "active", "false") end
    engineUpdateCorner(color, nil)
    if engineRowUpdate ~= nil then pcall(engineRowUpdate, color) end
    return
  end
  setText("eng_title_" .. color, p.title)
  setText("eng_text_" .. color, (p.text ~= nil and p.text ~= "") and p.text or " ")
  local all = optionList(p, string.lower(engineFilter[color] or ""))
  setAttr("eng_search_" .. color, "active", (not p.nosearch and (#all > 8 or p.mode == "browse")) and "true" or "false")
  local filter = string.lower(engineFilter[color] or "")
  local sel = engineSelected[color] or {}
  local shown = {}
  for _, o in ipairs(all) do
    -- (under a combat tab: that tab's lines, and the quick buttons, All attack / No attacks)
    local inTab = tabGroup == nil or tabGroup.opts[o.index] or tostring((p.options[o.index] or {}).id):sub(1, 2) == "__"
    if inTab and (filter == "" or string.find(string.lower(o.label), filter, 1, true)) then shown[#shown + 1] = o end
  end
  -- a longer list than the buttons: pages of POOL - 1, the last button turns the page (kept for the same question,
  -- search and combat tab; anything else starts at page one)
  local per, first = POOL, 1
  if #shown > POOL then
    per = POOL - 1
    local key = table.concat({ tostring(p.promptId), tostring(p.title), #all, filter, tostring(p.mode), tabGroup and tabGroup.key or "" }, "|")
    local pg = enginePage[color]
    if pg == nil or pg.key ~= key then pg = { key = key, n = 0 } enginePage[color] = pg end
    pg.n = pg.n % math.ceil(#shown / per)
    first = pg.n * per + 1
  end
  local last = math.min(#shown, first + per - 1)
  local k = 0
  for i = first, last do
    local o = shown[i]
    k = k + 1
    engineVisible[color][k] = o.index
    local picked = p.mode == "multi" and sel[o.index]
    setButton("eng_opt_" .. color .. "_" .. k, { text = (p.mode == "multi" and (picked and "[x] " or "[  ] ") or "") .. o.label,
      color = optionColor(p, o.index, picked), active = "true" })
  end
  for j = k + 1, per do setAttr("eng_opt_" .. color .. "_" .. j, "active", "false") end
  if per < POOL then
    engineVisible[color][POOL] = "more"
    setButton("eng_opt_" .. color .. "_" .. POOL, { text = string.format("More... (%d-%d of %d)", first, last, #shown),
      color = "#333333", active = "true" })
  end
  engineUpdateCorner(color, p)
  if p.mode == "multi" then
    local n = count(sel)
    local need = (p.min == p.max) and tostring(p.min) or (tostring(p.min) .. "-" .. tostring(p.max))
    setText("eng_confirm_" .. color, p.min == p.max and string.format("Done (%d of %s)", n, need) or string.format("Done (%d chosen)", n))
    -- (pressable below its count too: confirm says how many, live check 11)
    setAttr("eng_confirm_" .. color, "interactable", "true")
    setAttr("eng_confirm_" .. color, "active", "true")
  else
    setAttr("eng_confirm_" .. color, "active", "false")
  end
  setAttr("eng_cancel_" .. color, "active", p.cancel and "true" or "false")
  if engineRowUpdate ~= nil then
    local ok, err = pcall(engineRowUpdate, color)
    if not ok then print("[MTG] card row: " .. tostring(err)) end
  end
end

-- a combat tab clicked: its lines in the list (from their first page); "More tabs" shows the next tabs and opens the
-- first of them. The button means what engineCombatTabsDraw drew on it (st.slots).
function onMtgCTab(player, value, id)
  local color, k = tostring(id):match("^eng_ctab_(%a+)_(%d+)$")
  if color == nil or player.color ~= color then return end
  local st = engineCombatTab[color]
  local slot = st ~= nil and st.slots ~= nil and st.slots[tonumber(k)] or nil
  if slot == nil then return end
  if slot == true then st.page, st.key = st.page + 1, nil
  else
    st.key = slot
    -- (a tab clicked during a search: the search ends, the tab's lines show)
    if engineFilter[color] ~= nil and engineFilter[color] ~= "" then engineFilter[color] = nil setText("eng_search_" .. color, "") end
  end
  if panelReady then updateOptions(color) end
end

-- the panel's per-player question state, cleared when a game ends (engineClear)
function engineResetUi()
  engineSkipTo, engineAutoListOpen = {}, {} -- (a skip ends with its game)
  -- the rewind button, its list and an open vote belong to the game that ended
  if engineRewindUpdate ~= nil then engineRewindUpdate(nil, true) end
  if engineDrawLines ~= nil then pcall(engineDrawLines, nil, nil) end -- and the target/attack/block lines
  if engineCombatLunge ~= nil then pcall(engineCombatLunge, nil) end -- and the remembered attackers
  if engineTeamLooks ~= nil then pcall(engineTeamLooks, nil) end -- and the Two-Headed Giant team pieces
  -- a new game checks decks again (the bridge forgets them on reset too): every Ready button goes back to yellow
  if engineReadyState ~= nil then for k in pairs(engineReadyState) do engineReadyState[k] = nil end end
  for k in pairs(engineSelected) do engineSelected[k] = nil end
  for k in pairs(engineFilter) do engineFilter[k] = nil end
  for k in pairs(engineBrowse) do engineBrowse[k] = nil end
  for k in pairs(enginePage) do enginePage[k] = nil end
  for k in pairs(engineCombatTab) do engineCombatTab[k] = nil end
  -- the Stops row too (2026-11-27): the bridge builds fresh seats per game and falls back to DEFAULT_STOPS, so the row
  -- goes back to its defaults (start + end, engineStopsOf) or it would show stops the bridge no longer holds
  if engineStops ~= nil then for k in pairs(engineStops) do engineStops[k] = nil end end
end

engineLogShown = {} -- colour -> true when the player opened the game log (Log button); closed by default
AUTO_PACE_DELAY = 2

-- "Your mana pool: GG B" for the player's own floating mana, and under it the other players' that isn't empty,
-- "Floating: AI 1 RR · Red G" (mana in a pool is public; only your own showed, readability audit D7).
local POOL_ORDER = { "W", "U", "B", "R", "G", "C" }
local function poolText(color)
  local own, others = "", {}
  for _, pl in ipairs((lastTable and lastTable.players) or {}) do
    if pl.pool ~= nil then
      local parts = {}
      for _, k in ipairs(POOL_ORDER) do
        local n = tonumber(pl.pool[k] or 0) or 0
        -- (the symbols up to ENGINE_POOL_REP, then "G×150": Gaea's Cradle wrote 150 Gs, stress catalog #6)
        if n > ENGINE_POOL_REP then parts[#parts + 1] = k .. "×" .. string.format("%d", math.floor(math.min(n, 1e15)))
        elseif n > 0 then parts[#parts + 1] = string.rep(k, n) end
      end
      if #parts > 0 and pl.color == color then own = "\nYour mana pool: " .. table.concat(parts, " ")
      elseif #parts > 0 then others[#others + 1] = engineNameOf(pl.color) .. " " .. table.concat(parts, " ") end
    end
  end
  return own .. (#others > 0 and ("\nFloating: " .. table.concat(others, " · ")) or "")
end

-- ───────── floating mana on the table (PLAN 2026-11-13) ─────────
-- Each player's pool as a row of small chips on their life counter, between the heart and their mat: one chip a
-- colour that has mana, in W U B R G C order, the mana's colour with its letter and amount ("G2"), hidden while the
-- pool is empty. Everyone sees every pool (mana in a pool is public). Buttons of the tracker, as the marks boxes,
-- found again by their click function, edited in place and redrawn only when the pool changes (or the tracker lost
-- them: its own onload clears its buttons). Placement, in tracker-local units (480 button units to one): the row is
-- centred on the heart at z `z`, `w` x `h` chips `gap` apart. The heart's own buttons end at z 0.48 and its life-change
-- line (shown 3 s after a change, 440 high at z 0.7) at 1.16; the chips run 1.19..1.81, short of the mat's edge
-- (1.92 from the counter's centre) and the first marks box (from 2.1); six chips span x -2.0..2.0 (world 1.0..6.0
-- on a 1.258 tracker at x 3.5), clear of the commander-damage icons (from world 6.2). Checked in
-- tests/test_table_floating_mana.js "fit".
ENGINE_POOL_FIT = { w = 300, h = 300, gap = 25, font = 160, z = 1.5, perLocal = 480 }
-- A chip's amount up to ENGINE_POOL_CHIP_MAX, then "999+" (the hover says the real number); a label of more than 3
-- letters ("G999+") in a smaller font, so it fits the chip (0.583 of the font a letter, as engineMarksWidth reckons
-- it). The panel's pool text: the symbols up to ENGINE_POOL_REP, then "G×150" (stress catalog #6).
ENGINE_POOL_CHIP_MAX, ENGINE_POOL_REP = 999, 6
function enginePoolChipLabel(k, n)
  local label = k .. (n > ENGINE_POOL_CHIP_MAX and (ENGINE_POOL_CHIP_MAX .. "+") or tostring(n))
  local fit = ENGINE_POOL_FIT
  return label, math.min(fit.font, math.floor(fit.w / (#label * 0.583)))
end
-- colour letter -> { chip colour, letter colour, the word in the hover text }
ENGINE_POOL_LOOK = {
  W = { { 0.97, 0.94, 0.78, 0.95 }, { 0.15, 0.12, 0.05 }, "white" },
  U = { { 0.2, 0.5, 0.9, 0.95 }, { 1, 1, 1 }, "blue" },
  B = { { 0.16, 0.13, 0.16, 0.95 }, { 0.9, 0.85, 0.9 }, "black" },
  R = { { 0.85, 0.25, 0.18, 0.95 }, { 1, 1, 1 }, "red" },
  G = { { 0.15, 0.55, 0.25, 0.95 }, { 1, 1, 1 }, "green" },
  C = { { 0.68, 0.66, 0.63, 0.95 }, { 0.1, 0.1, 0.1 }, "colourless" },
}
function enginePoolNoop() end
function enginePoolIsChip(b) return type(b) == "table" and b.click_function == "enginePoolNoop" end
-- a pool (the bridge's { W = 2, C = 1 }, or nil) as { { k = "W", n = 2 }, ... } in W U B R G C order, empty ones left out
function enginePoolList(pool)
  local list = {}
  if type(pool) ~= "table" then return list end
  for _, k in ipairs(POOL_ORDER) do
    local n = math.floor(tonumber(pool[k] or 0) or 0)
    if n > 0 then list[#list + 1] = { k = k, n = n } end
  end
  return list
end
-- the mana in `color`'s pool on the last board, all colours together (0 with none, or no board); the pass button asks it
-- for the player its priority is for (a prompt's forColor, else the seat's own)
function enginePoolTotal(color)
  for _, pl in ipairs((lastTable and lastTable.players) or {}) do
    if pl.color == color then
      local n = 0
      for _, c in ipairs(enginePoolList(pl.pool)) do n = n + c.n end
      return n
    end
  end
  return 0
end
-- the floating-mana chips on life counter o for player pl's pool; where the table has the original's mana counters
-- (engineManaOn) the pool goes on them instead (engineManaCounters) and the chips are cleared
function enginePoolChips(o, pl)
  if o == nil then return end
  -- (a table with the original's mana counters shows the pool on them instead, engineManaCounters: no chips there)
  local pool = pl.pool
  if engineManaOn() then pcall(engineManaCounters, o, pl) pool = nil end
  local list = enginePoolList(pool)
  local sig, words = {}, {}
  for i, c in ipairs(list) do
    sig[i] = c.k .. c.n
    words[i] = c.n .. " " .. ENGINE_POOL_LOOK[c.k][3]
  end
  local at = {}
  for i, b in ipairs(o.getButtons() or {}) do if enginePoolIsChip(b) then at[#at + 1] = i - 1 end end
  local key = "pool " .. o.getGUID()
  local label = table.concat(sig, " ") .. "|" .. tostring(pl.name or pl.color)
  if engineCountersShown[key] == label and #at == #list then return end
  engineCountersShown[key] = label
  -- (chips no longer needed go, from the last down as a removal moves the ones after it; the rest are edited in place)
  for i = #at, #list + 1, -1 do o.removeButton(at[i]) end
  local fit = ENGINE_POOL_FIT
  local tip = "Floating mana in " .. tostring(pl.name or pl.color) .. "'s pool: " .. table.concat(words, ", ")
    .. ".\nA pool empties at the end of each step and phase unless an effect keeps it. Everyone sees every pool."
  local row = #list * fit.w + (#list - 1) * fit.gap
  for i, c in ipairs(list) do
    local look = ENGINE_POOL_LOOK[c.k]
    local chipLabel, chipFont = enginePoolChipLabel(c.k, c.n)
    local b = { label = chipLabel, tooltip = tip, width = fit.w, height = fit.h, font_size = chipFont, color = look[1], font_color = look[2],
      position = { (-row / 2 + (i - 1) * (fit.w + fit.gap) + fit.w / 2) / fit.perLocal, 0.06, fit.z } }
    if at[i] ~= nil then
      b.index = at[i]
      o.editButton(b)
    else
      b.click_function, b.function_owner, b.rotation = "enginePoolNoop", Global, { 0, 0, 0 }
      o.createButton(b)
    end
  end
end

-- ───────── floating mana on the original table's mana counters (2026-11-24) ─────────
-- The user: "use these objects from the og table to rep floating mana, if the floating mana leave at the end of turn
-- make its opacity 0 the number caps out at 99 so if its above that clear the number spawn in a black text box of the
-- real number". make-engine-copy keeps each colour's counter from the original's mana-counter bags, one per seat,
-- parked under the table, locked, faded, without its script, and writes ENGINE_MANA_PIECES (per colour W U B R G C:
-- the counter's scale, its parked y, its object per seat and where it parks). Where the table has them they take the
-- chips' place (enginePoolChips draws none). 2026-12-11, the user: "we need to show tap floating as object as mana
-- tokens": on the life counter, chip-sized (0.79 world), nobody noticed them, so they are now mana tokens on the table.
-- 2026-12-12, the user drew the box for them: on the seat's own mat, along its near edge below the land row, from the
-- corner on its life counter's side inward. One fixed slot a colour in W U B R G C order (they don't shift as colours
-- come and go), each 1.5 wide (engineManaSpot, ENGINE_MANA_FIT.token), clear of the land row, every life counter, icon
-- and other seat's row on the four- and the six-seat table (tests/test_table_floating_mana.js "tokens"). A colour with mana: the counter shown (tint alpha 1, visible to all)
-- with its number drawn as the original's script drew it (a dark shadow, then the light number; font 800 at scale 0.75
-- in the counter's own frame, so it shrinks with the counter). Above ENGINE_MANA_FIT.max (the original's MAX_VALUE 99)
-- that number goes and a black box with the real amount sits on the counter's lower half. A colour at 0 (the pool
-- emptied at the end of a step or phase): opacity 0 (tint alpha 0, and invisible to every colour, as a parked status
-- piece) and no number, left in its slot. Moved, never spawned (live-spawning many objects crashed TTS), and never
-- interactable: the engine owns the amount, so nobody may drag or click-count one. Parked again when the game's counters
-- go (engineCountersReset), when engine mode goes off, and on load.
-- max: the most the counter's own number shows; box: the black box in the counter's footprint (its width, its height,
-- its centre below the counter's centre, fractions of the footprint at scale 1); perLocal: button units in one local
-- unit (as ENGINE_POOL_FIT's, measured on the tracker); token: the row's spots (engineManaSpot)
ENGINE_MANA_FIT = { max = 99, box = { w = 0.9, h = 0.42, z = 0.26 }, perLocal = 480, lift = 0.15,
  token = { size = 1.5, step = 1.7, side = 0.4, edge = 0.3, clear = 0.1 } }
engineManaShown = {} -- counter guid -> { spot = its placing, n = amount, tip = hover }; nil while parked
engineManaUnit = {}  -- counter guid -> its size { x, y, z } and its centre's height over its position { oy } at scale 1
engineManaSeat = {}  -- "mana <seat>" -> the pool, name and tracker its six counters were last all placed for
function engineManaOn() return ENGINE_MODE == true and type(ENGINE_MANA_PIECES) == "table" end
-- colour k's counter entry for seat `color`, or nil
function engineManaObj(k, color)
  local p = type(ENGINE_MANA_PIECES) == "table" and ENGINE_MANA_PIECES[k] or nil
  for _, e in ipairs((p and p.objs) or {}) do if e.seat == color then return e end end
  return nil
end
-- a counter's size at scale 1, read once; nil while its model has no size yet (a custom model still loading)
function engineManaFootprint(g, o)
  if engineManaUnit[g] == nil then
    local b, s = o.getBoundsNormalized(), o.getScale()
    local sx, sy, sz = math.max(s.x, 0.01), math.max(s.y, 0.01), math.max(s.z, 0.01)
    if b == nil or b.size == nil or b.size.x < 0.01 or b.size.z < 0.01 then return nil end
    engineManaUnit[g] = { x = b.size.x / sx, y = b.size.y / sy, z = b.size.z / sz, oy = ((b.offset and b.offset.y) or 0) / sy }
  end
  return engineManaUnit[g]
end
-- slot i (1..6) of seat `color` (life counter o) for counter c: { at, rotY, scale } (nil without a footprint or a mat).
-- The token row (ENGINE_MANA_FIT.token): on the seat's own mat along its near edge (the player's side), ~`size` wide
-- each; slot 1 (W) `side` in from the mat's side edge on the life counter's side, each next one `step` further in.
-- Across, `edge` in from the mat's near edge, but never nearer the land row (ROWS.land, an upright card 3.06 tall)
-- than `clear`, so a full land row never lies on them. Turned as the life counter, so its number reads as the life does.
function engineManaSpot(o, color, i, g, c)
  local unit = engineManaFootprint(g, c)
  if unit == nil then return nil end
  local sg = seatGeometry(color)
  local mat = data[color] and data[color].playmat
  if sg == nil or mat == nil then return nil end
  local fit = ENGINE_MANA_FIT.token
  local half = fit.size / 2
  local ms = mat.getScale()
  local land = ROWS.land * GRID.rowStep + GRID.rowStart + 3.06 / 2
  local across = math.max(land + fit.clear + half, ms.z / 2 - fit.edge - half)
  local t = o.getPosition()
  local side = ((t.x - sg.mat.x) * sg.right.x + (t.z - sg.mat.z) * sg.right.z) < 0 and -1 or 1
  local at = sg.mat + sg.right * (side * (ms.x / 2 - fit.side - half - (i - 1) * fit.step)) + sg.fwd * across
  local sc = fit.size / math.max(unit.x, unit.z, 0.01)
  return { at = { at.x, SURFACE_Y + (unit.y / 2 - unit.oy) * sc, at.z }, rotY = (o.getRotation().y or 0) % 360, scale = sc }
end
-- the amount on counter c: up to `max` as the original drew it, above that a black box with the real number
function engineManaNumber(c, n, tip, g)
  local fit = ENGINE_MANA_FIT
  local unit = engineManaUnit[g] or { x = 2, y = 0.2, z = 2, oy = 0 }
  -- (above the model's own top: at the original's 0.15 the number was inside this model and never showed, live
  -- 2026-11-24; the model is 0.21 high at scale 1)
  local top = (unit.oy or 0) + (unit.y or 0.2) / 2 + fit.lift
  if n <= fit.max then
    -- (the shadow and the number, at the original's spots across: labels with no background at all, as a button's
    -- label fades with its background's alpha in TTS: at color alpha 0 or 0.01 the number never showed, live
    -- 2026-11-24; then the hover's area, an empty see-through button with the tooltip)
    c.createButton({ click_function = "enginePoolNoop", function_owner = Global, label = tostring(n), position = { -0.05, top - 0.05, 0.115 }, rotation = { 0, 0, 0 },
      width = 0, height = 0, scale = { 0.75, 0.75, 0.75 }, font_size = 800, font_color = { 0.1, 0.1, 0.1 }, tooltip = "" })
    c.createButton({ click_function = "enginePoolNoop", function_owner = Global, label = tostring(n), position = { 0, top, 0.065 }, rotation = { 0, 0, 0 },
      width = 0, height = 0, scale = { 0.75, 0.75, 0.75 }, font_size = 800, font_color = { 0.9, 0.9, 0.9 }, tooltip = "" })
    c.createButton({ click_function = "enginePoolNoop", function_owner = Global, label = "", position = { 0, top, 0.065 }, rotation = { 0, 0, 0 },
      width = 500, height = 500, scale = { 0.75, 0.75, 0.75 }, font_size = 800, color = { 0, 0, 0, 0 }, tooltip = tip })
    return
  end
  local label = string.format("%d", math.floor(math.min(n, 1e15)))
  local w, h = math.floor(unit.x * fit.box.w * fit.perLocal), math.floor(unit.z * fit.box.h * fit.perLocal)
  -- (a letter is about 0.583 of the font wide, as engineMarksWidth reckons it)
  local font = math.floor(math.min(h * 0.75, w / (#label * 0.583)))
  c.createButton({ click_function = "enginePoolNoop", function_owner = Global, label = label, position = { 0, top + 0.05, unit.z * fit.box.z }, rotation = { 0, 0, 0 },
    width = w, height = h, font_size = font, font_color = { 1, 1, 1 }, color = { 0, 0, 0, 1 }, tooltip = tip })
end
-- seat pl's six counters for its pool, each changed only where its slot, amount or hover changed; one pcall a colour.
-- A board with the same pool and name as the last one this seat's six were all placed for does nothing at all
-- (engineManaSeat, cleared whenever counters are parked).
function engineManaCounters(o, pl)
  local pool = type(pl.pool) == "table" and pl.pool or {}
  local words, sig = {}, {}
  for i, c in ipairs(enginePoolList(pool)) do
    words[i] = c.n .. " " .. ENGINE_POOL_LOOK[c.k][3]
    sig[i] = c.k .. c.n
  end
  local key = "mana " .. tostring(pl.color)
  local label = table.concat(sig, " ") .. "|" .. tostring(pl.name or pl.color) .. "|" .. o.getGUID()
  if engineManaSeat[key] == label then return end
  local tip = "Floating mana in " .. tostring(pl.name or pl.color) .. "'s pool: " .. table.concat(words, ", ")
    .. ".\nA pool empties at the end of each step and phase unless an effect keeps it. Everyone sees every pool."
  local placed = 0
  for i, k in ipairs(POOL_ORDER) do
    local fine, done = pcall(engineManaSlot, o, pl.color, i, k, math.floor(tonumber(pool[k] or 0) or 0), tip)
    if fine and done then placed = placed + 1 end
  end
  engineManaSeat[key] = placed == #POOL_ORDER and label or nil
end
-- colour k's counter of seat `color` in slot i with amount n; true once it is shown so (nil: no counter or no size yet)
function engineManaSlot(o, color, i, k, n, tip)
  local e = engineManaObj(k, color)
  local c = e and getObjectFromGUID(e.g)
  if c == nil then return nil end
  local spot = engineManaSpot(o, color, i, e.g, c)
  if spot == nil then return nil end
  local was = engineManaShown[e.g]
  local key = string.format("%.3f %.3f %.3f %.1f %.4f", spot.at[1], spot.at[2], spot.at[3], spot.rotY, spot.scale)
  if n <= 0 then tip = "" end
  if was ~= nil and was.spot == key and was.n == n and was.tip == tip then return true end
  c.interactable = false
  if was == nil or was.spot ~= key then
    c.setLock(true)
    c.setScale({ spot.scale, spot.scale, spot.scale })
    c.setRotation({ 0, spot.rotY, 0 })
    c.setPosition(spot.at)
  end
  if was == nil or (was.n > 0) ~= (n > 0) then
    local t = c.getColorTint()
    c.setColorTint({ t.r, t.g, t.b, n > 0 and 1 or 0 })
    c.setInvisibleTo(n > 0 and {} or engineEveryone())
  end
  if was == nil or was.n ~= n or was.tip ~= tip then
    c.clearButtons()
    if n > 0 then engineManaNumber(c, n, tip, e.g) end
  end
  engineManaShown[e.g] = { spot = key, n = n, tip = tip }
  return true
end
-- every counter back under the table at its own spot, at its own scale, faded, hidden, without its number. mode nil:
-- all of them; "unplaced": those no board put out (on load). One pcall a counter. One no board put out and already
-- under the table (as make-engine-copy leaves them) is left as it is: a load or a reset calls nothing on the 24 (36 on
-- six seats) counters a table at rest has parked.
function engineManaParkAll(mode)
  if type(ENGINE_MANA_PIECES) ~= "table" then return end
  engineManaSeat = {} -- (a seat with one counter parked places all six again on its next board)
  for _, k in ipairs(POOL_ORDER) do
    local p = ENGINE_MANA_PIECES[k]
    for _, e in ipairs((p and p.objs) or {}) do
      if mode == nil or engineManaShown[e.g] == nil then pcall(engineManaPark, p, e) end
    end
  end
end
function engineManaPark(p, e)
  local c = getObjectFromGUID(e.g)
  local shown = engineManaShown[e.g] ~= nil
  engineManaShown[e.g] = nil
  if c == nil or (not shown and c.getPosition().y <= ENGINE_STATUS_FIT.above) then return end
  c.interactable = false
  c.setLock(true)
  c.setInvisibleTo(engineEveryone())
  local t = c.getColorTint()
  c.setColorTint({ t.r, t.g, t.b, 0 })
  c.clearButtons()
  c.setScale({ p.scale, p.scale, p.scale })
  c.setRotation({ 0, 0, 0 })
  c.setPosition({ e.x, p.y, e.z })
end
Wait.frames(function() pcall(engineManaParkAll, "unplaced") end, 20)

-- "Waiting for you: draw 1 ..." while moves are held for the player.
local function pendingText(color)
  local d, mi, u = enginePendingCount(color)
  local parts = {}
  if d > 0 then parts[#parts + 1] = "draw " .. d .. " (click your library or press Draw)" end
  if mi > 0 then parts[#parts + 1] = "mill " .. mi .. " (drag one of the face-up cards or press Mill)" end
  if u > 0 then parts[#parts + 1] = "untap (press Untap)" end
  if #parts == 0 then return "" end
  return "\nWaiting for you: " .. table.concat(parts, ", ")
end

-- the dock's tabs: button id prefix -> its tab (engineOpenTab); Undo's button shows only with restore points
ENGINE_TABS = { { "eng_toggle_", "choices" }, { "eng_browse_", "browse" }, { "eng_undo_", "undo" }, { "eng_set_", "settings" } }
local function updatePanel(color)
  local inGame = lastTable ~= nil
  -- (also while a fix from hand lists this player's hand in it)
  local open = inGame and (engineShown[color] ~= nil or (engineFixHandWants ~= nil and engineFixHandWants(color)))
  setAttr("eng_panel_" .. color, "active", open and "true" or "false")
  -- the open tab gold on warm brown, the others white on the table's near-black
  local on = open and (engineBrowse[color] or "choices") or nil
  for _, t in ipairs(ENGINE_TABS) do
    local look = { color = on == t[2] and ENGINE_THEME.tabOn or ENGINE_THEME.dock, textColor = on == t[2] and ENGINE_THEME.gold or ENGINE_THEME.text }
    if t[2] ~= "undo" then look.active = inGame and "true" or "false" end
    setButton(t[1] .. color, look)
  end
  -- (the stops belong to the answers: not under a side tab's list)
  setAttr("eng_stops_" .. color, "active", engineBrowse[color] and "false" or "true")
  setAttr("eng_logbtn_" .. color, "active", inGame and "true" or "false")
  -- (hidden while the log is empty: an empty black box at the top right, 2026-11-10)
  setAttr("eng_log_" .. color, "active", (inGame and engineLogShown[color] and #engineLog > 0) and "true" or "false")
  -- (the Settings tab's lines say what each switch is now: a switch changed from the chat shows too)
  if engineBrowse[color] == "settings" and panelReady then updateOptions(color) end
  setText("eng_status_" .. color, statusText() .. poolText(color) .. pendingText(color))
end

-- The screen UI as small as it can be (2026-10-23): TTS sends the whole XML to every player, and with two players
-- seated it had grown past 64 KB, when the second player's buttons stopped working (a size limit is the likely cause,
-- not proven). Each element's look (every attribute but its id, events, visibility and class) becomes a class in the
-- <Defaults> block whenever two elements share it, so every seat's copy of a panel shares one set of classes and a seat
-- costs little more than its ids (four seats came to ~90 KB with the hand-picked classes this replaced). Events stay on
-- the element: TTS honours "active" and the layout attributes from <Defaults> (checked in TTS, 2026-10-23), onClick
-- there was not checked. An element that already has a class is left as written.
-- Returns the compacted XML and the class entries it needs (they go into the document's one <Defaults> block).
-- With base (the table's own XML, M6 2026-11-16: six seats came to 77.8 KB) it also shortens what only the script reads:
-- each eng_ id becomes a counter code (engineUiMap: the code stays the long id's for the session, so a click from an
-- older XML still means its own element), each of their events calls E, which hands the handler the long id, a class
-- is a code too, and an element with nothing inside closes itself. No code is one of base's ids or classes.
function engineXmlCompact(xml, base)
  local tags, uses, pos = {}, {}, 1
  while true do
    local i, j, name = xml:find("<(%a%w*)", pos)
    if i == nil then break end
    local keep, rest, has, k, id, events = {}, {}, false, j + 1, nil, {}
    while true do
      local _, e, key, val = xml:find('^%s+([%w_]+)="([^"]*)"', k)
      if e == nil then break end
      local pair = " " .. key .. '="' .. val .. '"'
      if key == "id" then id = val
      elseif key:find("^on%u") then events[#events + 1] = { key, val }
      elseif key == "visibility" then keep[#keep + 1] = pair
      else
        if key == "class" then has = true end
        rest[#rest + 1] = pair
      end
      k = e + 1
    end
    local _, e, close = xml:find("^%s*(/?)>", k)
    if e == nil then pos = j + 1
    else
      local short = base ~= nil and id ~= nil and id:sub(1, 4) == "eng_"
      if short then id = engineUiCodeFor(id, base) end
      local front = id ~= nil and (' id="' .. id .. '"') or ""
      for n, ev in ipairs(events) do
        -- (one handler per element: a second event keeps its own, and gets the code)
        if short and n == 1 then engineUiMap.h[id] = ev[2] front = front .. " " .. ev[1] .. '="E"'
        else front = front .. " " .. ev[1] .. '="' .. ev[2] .. '"' end
      end
      local look = (not has and #rest > 0) and (name .. table.concat(rest)) or nil
      -- (<X ...></X> as <X .../>: the XML means the same, 4 KB at six seats)
      local shut = base ~= nil and close == "" and xml:sub(e + 1, e + 3 + #name) == "</" .. name .. ">"
      tags[#tags + 1] = { i = i, e = shut and (e + 3 + #name) or e, name = name, keep = front .. table.concat(keep), rest = table.concat(rest), close = shut and "/" or close, look = look }
      if look ~= nil then uses[look] = (uses[look] or 0) + 1 end
      pos = e + 1
    end
  end
  local out, defaults, class, last, cn = {}, {}, {}, 1, 0
  for _, t in ipairs(tags) do
    out[#out + 1] = xml:sub(last, t.i - 1)
    if t.look ~= nil and uses[t.look] > 1 then
      if class[t.look] == nil then
        local name = "m" .. (#defaults + 1)
        if base ~= nil then
          name, cn = engineUiCode(cn), cn + 1
          while base:find('class="' .. name .. '"', 1, true) do name, cn = engineUiCode(cn), cn + 1 end
        end
        class[t.look] = name
        defaults[#defaults + 1] = "<" .. t.name .. ' class="' .. class[t.look] .. '"' .. t.rest .. "/>"
      end
      out[#out + 1] = "<" .. t.name .. t.keep .. ' class="' .. class[t.look] .. '"' .. t.close .. ">"
    else
      out[#out + 1] = "<" .. t.name .. t.keep .. t.rest .. t.close .. ">"
    end
    last = t.e + 1
  end
  out[#out + 1] = xml:sub(last)
  return table.concat(out), table.concat(defaults)
end
-- The screen UI's short ids (engineXmlCompact): s = long -> code, l = code -> long, h = code -> its handler's name.
-- Everything else keeps using the long ids: engineUI below maps them at the call to TTS.
engineUiMap = { s = {}, l = {}, h = {}, n = 0 }
-- n -> "a".."z", then a letter and base 36 ("a1".."zz", "a10"...): unique, and a letter first
function engineUiCode(n)
  local q, tail = math.floor(n / 26), ""
  while q > 0 do
    local r = q % 36
    tail = ("0123456789abcdefghijklmnopqrstuvwxyz"):sub(r + 1, r + 1) .. tail
    q = math.floor(q / 36)
  end
  return string.char(97 + n % 26) .. tail
end
function engineUiCodeFor(long, base)
  local m = engineUiMap
  if m.s[long] ~= nil then return m.s[long] end
  local code = engineUiCode(m.n)
  m.n = m.n + 1
  while base:find('id="' .. code .. '"', 1, true) do code = engineUiCode(m.n) m.n = m.n + 1 end
  m.s[long], m.l[code] = code, long
  return code
end
function engineUiId(id) return engineUiMap.s[id] or id end
-- every eng_ event: the element's handler, with the long id it was written with
function E(player, value, id)
  local h = engineUiMap.h[id]
  local f = h ~= nil and _G[h] or nil
  if f == nil then return end
  return f(player, value, engineUiMap.l[id] or id)
end
-- UI.* for the screen UI's own elements, by their long ids (a table id passes through unchanged)
engineUI = {
  setAttribute = function(id, k, v) return UI.setAttribute(engineUiId(id), k, v) end,
  setAttributes = function(id, t) return UI.setAttributes(engineUiId(id), t) end,
  setValue = function(id, v) return UI.setValue(engineUiId(id), v) end,
  getAttribute = function(id, k) return UI.getAttribute(engineUiId(id), k) end,
  getValue = function(id) return UI.getValue(engineUiId(id)) end,
}
-- the classes into the table's own <Defaults> block (one per document), or a block of their own
function engineXmlJoin(base, ours, defaults)
  if defaults == "" then return base .. "\n" .. ours end
  local i, j = base:find("<Defaults>", 1, true)
  if i ~= nil then return base:sub(1, j) .. defaults .. base:sub(j + 1) .. "\n" .. ours end
  return "<Defaults>" .. defaults .. "</Defaults>\n" .. base .. "\n" .. ours
end
function engineXmlMinify(xml) return (xml:gsub("\r?\n%s*", " "):gsub(">%s+<", "><")) end
-- One <Panel id="..."> of an XML and everything in it, cut out by plain finds (nil when there's none).
function engineXmlCut(xml, id)
  local i = xml:find('<Panel id="' .. id .. '"', 1, true)
  if i == nil then return nil end
  local depth, pos = 0, i
  while true do
    local o, c = xml:find("<Panel", pos, true), xml:find("</Panel>", pos, true)
    if c == nil then return nil end
    if o ~= nil and o < c then
      local e = xml:find(">", o, true)
      if xml:sub(e - 1, e - 1) ~= "/" then depth = depth + 1 end
      pos = e + 1
    else
      depth, pos = depth - 1, c + 8
      if depth == 0 then return xml:sub(1, i - 1) .. xml:sub(pos) end
    end
  end
end
-- The table's own UI in engine mode, without its "Reveal until type" and Cascade panels: both tools are blocked while
-- the engine runs the game (make-engine-copy.js guard), and they are 6 KB of the screen UI (M6, 2026-11-16).
-- setEngineMode rebuilds the UI, so the normal table has them back.
ENGINE_DEAD_PANELS = { "SearchTypePanel", "GetValuePanel" }
function engineTablePanels(base)
  for _, id in ipairs(ENGINE_DEAD_PANELS) do base = engineXmlCut(base, id) or base end
  return base
end

-- Builds the panels once (and again only when the seated colours change); otherwise just updates them.
-- promptColor: refresh that colour's options too ("none" = status lines only, nil = everyone's options).
-- the "+N more in hand" card clicked (engineHandPlace): the Engine panel opens on its answers, which play the hand
function engineHandMoreClick(obj, color)
  if engineColors[color] == nil or not panelReady then return end
  engineBrowse[color] = nil
  engineShown[color] = "pin"
  updatePanel(color)
  updateOptions(color)
end
function engineRenderPanels(promptColor)
  local seated = {}
  for _, c in ipairs(getSeatedPlayers()) do if data[c] then seated[#seated + 1] = c end end
  -- (engine mode in the key: its UI leaves out two of the table's panels, engineTablePanels)
  local key = table.concat(seated, ",") .. (ENGINE_MODE and "|engine" or "") .. (ENGINE_TIE_UI and "|tie" or "")
  if key ~= builtFor then
    builtFor, panelReady, uiCache = key, false, {}
    if engineAbPanelFor ~= nil then engineAbPanelFor = {} end -- (rebuilt hidden: pointing at the card shows it again)
    if baseXml == nil then baseXml = engineXmlMinify(UI.getXml() or "") end
    -- (no covers over TTS's tool bars any more: measured on one screen, they floated as black boxes on others,
    -- docs/engine-ui-spec.md 2.2)
    local parts = {}
    for _, c in ipairs(seated) do parts[#parts + 1] = panelXml(c) parts[#parts + 1] = cornerXml(c) end
    parts[#parts + 1] = POPUP_XML
    parts[#parts + 1] = engineAutoListXml()
    if ENGINE_MODE then parts[#parts + 1] = engineMoreTimeXml() end -- (only in a game: between games it has no clock)
    if ENGINE_TIE_UI then parts[#parts + 1] = engineTieXml() end -- (built while an offer is open: 400 bytes)
    -- (the line breaks between our elements out: a lone space inside an element is its text and stays)
    local raw = table.concat(parts, "\n"):gsub(">%s*\n%s*<", "><")
    engineBtnLook = {}
    engineRecordButtons(raw)
    local ours, defaults = engineXmlCompact(raw, baseXml)
    -- (without the table's Scryfall search and deck panels, the last thing in its UI: only an "MTG Importer" object opens
    -- them, and the table has none, docs/table-functions-global-importer.md 1.8. 3.8 KB of the 60 KB limit, 2026-10-30)
    local base = baseXml:sub(1, (baseXml:find('<Panel id="SearchPanel"', 1, true) or #baseXml + 1) - 1)
    if ENGINE_MODE then base = engineTablePanels(base) end
    local xml = engineXmlJoin(base, ours, defaults)
    engineXmlSize = #xml
    if engineXmlSize > 60000 then
      print("[MTG] The screen UI is " .. math.floor(engineXmlSize / 1024) .. " KB with " .. #seated .. " players: other players' buttons may not work (it reached them below 60 KB).")
    end
    UI.setXml(xml)
    engineImgWant = {} -- (the new panel shows no pictures yet)
    Wait.frames(function()
      panelReady = true
      for _, c in ipairs(seated) do updatePanel(c) updateOptions(c) end
      if engineRewindRedraw ~= nil then engineRewindRedraw() end -- the new XML starts with the rewind UI hidden
      if engineFixRedraw ~= nil then engineFixRedraw() end -- and the manual-fix UI
      if engineScoopRedraw ~= nil then engineScoopRedraw() end -- and with Scoop hidden
    end, 3)
    return
  end
  if not panelReady then return end
  for _, c in ipairs(seated) do
    updatePanel(c)
    if promptColor == nil or promptColor == c then updateOptions(c)
    -- a board update without a new question: the phase bar, hint line and turn banner still follow the board
    -- (before, the bar showed DRAW while the game was in main 1, until the next question arrived)
    else engineUpdateCorner(c, enginePrompts[c]) end
  end
end

function panelReadyForPopup() return panelReady end

-- After an answer the question's buttons stay up for half a second before they go (engineLinger): the next question
-- often follows at once with the same buttons (Sylvan Library's "pay 4 life? (2 of 2)" 0.1 s after "(1 of 2)"), and
-- buttons switched off and on again under a mouse that didn't move ignored the next click (playtest 2026-10-23: the
-- second "Pay 4 life" did nothing, so the player pressed No). Clicks in that half second do nothing.
engineAnsweredAt = {}
engineActedAt = {} -- colour -> os.clock() of the player's last answer or drag sent to the engine (the big button's guard)
function engineLinger(color, redo)
  local at = engineAnsweredAt[color]
  if enginePrompts[color] ~= nil or at == nil or os.clock() - at > 0.5 then return false end
  Wait.time(function()
    engineAnsweredAt[color] = nil
    if enginePrompts[color] == nil then redo() end
  end, 0.55)
  return true
end
local function engineAnswer(color, choice)
  local p = enginePrompts[color]
  if p == nil then return end
  engineAnsweredAt[color] = os.clock()
  engineActedAt[color] = os.clock()
  engineSend("answer", { color = color, promptId = p.promptId, choice = choice })
  if engineHoldCombat ~= nil then engineHoldCombat(color, p, choice) end
  enginePrompts[color] = nil
  if engineFixAside ~= nil then pcall(engineFixAside) end
  if engineExitPrompt ~= nil then engineExitPrompt(color) end
  if panelReady then setText("eng_search_" .. color, "") updateOptions(color) end
end

-- Picking option number i of the open prompt (number prompts: the number itself).
-- Instant feedback: what a panel click will most likely do is shown at once (the engine answers 0.1-0.9 s later
-- and its board then puts everything exactly where it belongs, or back if the move was refused).
local function optimistic(color, o)
  if o == nil or o.cardId == nil then return end
  local obj = engineObjs and engineObjs[o.cardId]
  local g = seatGeometry(color)
  if obj == nil or obj.isDestroyed() or g == nil then return end
  local label = tostring(o.label or "")
  local spot
  if label:find("^Play ") then spot = gridPos(g, 0, ROWS.land) + Vector(0, 0.5, 0)
  elseif label:find("^Cast ") then spot = g.mat + Vector(0, 2.5, 0)
  elseif label:find("^Mana: tap ") then
    local r = obj.getRotation()
    obj.setRotationSmooth(Vector(r.x, r.y + 90, r.z), false, true)
    return
  else return end
  engineHeld[o.cardId] = os.clock()
  obj.setLock(false)
  obj.setPosition(spot)
end

local function pick(color, i)
  local tab = engineBrowse[color]
  if tab == "undo" then
    -- (asked: the tab shuts, as the Undo list did; the vote pop-up follows)
    if i ~= nil and engineAskRewind(color, i) then engineOpenTab(color, "undo") end
    return
  elseif tab == "settings" then
    local o = (engineSidePrompt(color).options or {})[i]
    local pl, id = Player[color], o and o.id
    if id == "fx" then onMtgFx(pl, nil, "eng_fx_" .. color)
    elseif id == "snd" then onMtgSnd(pl, nil, "eng_snd_" .. color)
    elseif id == "anim" then onMtgAnim(pl, nil, "eng_anim_" .. color)
    elseif id == "pace" then onMtgPace(pl, nil, "eng_pace_" .. color) end
    if panelReady then updateOptions(color) end
    return
  elseif tab then
    local e = (browseCards[color] or {})[i]
    if e ~= nil then
      local c = e.card
      local pt = (c.p ~= nil and c.t ~= nil) and ("  " .. tostring(c.p) .. "/" .. tostring(c.t)) or ""
      broadcastToColor(c.n .. "  -  " .. tostring(c.tl or "") .. pt .. "\n" .. tostring(c.tx or ""), color, {0.85, 0.9, 1})
    end
    return
  end
  local p = enginePrompts[color]
  if p == nil or i == nil then return end
  if p.mode == "number" then return engineAnswer(color, { i }) end
  if p.mode == "multi" and p.options[i] ~= nil and tostring(p.options[i].id):sub(1, 2) == "__" then
    return engineAnswer(color, { p.options[i].id }) -- a quick button: answers by itself
  end
  if p.mode == "single" then
    if p.options[i] == nil then return end
    pcall(optimistic, color, p.options[i])
    return engineAnswer(color, { p.options[i].id })
  end
  engineSelected[color] = engineSelected[color] or {}
  if not engineSelected[color][i] and describePrompt(p).kind == "block" then
    -- a creature blocks one attacker: picking it for this one drops its other pick
    local blocker = tostring((p.options[i] or {}).id):match("^(.-)|")
    for j, o in ipairs(p.options or {}) do
      if j ~= i and engineSelected[color][j] and tostring(o.id):match("^(.-)|") == blocker then engineSelected[color][j] = nil end
    end
  end
  if engineSelected[color][i] then engineSelected[color][i] = nil
  elseif count(engineSelected[color]) < (p.max or 99) then engineSelected[color][i] = true end
  if panelReady then updateOptions(color) end
  -- the table shows the same picks (red glows): a pick from the panel, corner or card row redraws them too
  if enginePhase2Prompt ~= nil then pcall(enginePhase2Prompt, color) end
end

function engineSelectedFor(color, i) return engineSelected[color] ~= nil and engineSelected[color][i] == true end
-- the option ids picked so far in a colour's open question p, in the question's order (the combat stacks, block lines
-- and planned attack lines all read them)
function engineOpenPicks(color, p)
  local ids = {}
  for i, o in ipairs((p and p.options) or {}) do if engineSelectedFor(color, i) then ids[#ids + 1] = o.id end end
  return ids
end

local function confirm(color)
  local p = enginePrompts[color]
  if p == nil then return end
  if p.scry ~= nil and engineScryFinish ~= nil then return engineScryFinish(color) end
  local ids = {}
  for i, o in ipairs(p.options or {}) do if engineSelected[color] and engineSelected[color][i] then ids[#ids + 1] = o.id end end
  -- too few or too many would make the engine abort the game (the bridge checks this too): said, as the bridge's own
  -- refusal says it (forage's Done of 1 of 3 did nothing and said nothing, live check 11)
  if not engineCountOk(p, #ids) then
    -- (the same bounds engineCountOk reads: a question without its min or max says "0-..." or "...-99", never "nil")
    local lo, hi = p.min or 0, p.max or 99
    local need = lo == hi and tostring(lo) or (tostring(lo) .. "-" .. tostring(hi))
    if engineTell ~= nil then engineTell(color, "Choose " .. need .. " (you chose " .. #ids .. ").") end
    return
  end
  engineAnswer(color, ids)
end

enginePick = pick
-- a card chosen by dragging it (a discard of 2, cards to the bottom): shown chosen like a click would
function enginePickById(color, id)
  local p = enginePrompts[color]
  for i, o in ipairs((p and p.options) or {}) do
    if tostring(o.id) == tostring(id) and not engineSelectedFor(color, i) then
      pick(color, i)
      if engineConfirmIfComplete ~= nil then engineConfirmIfComplete(color) end -- (a drag or a pile pick: the same rule)
      if enginePhase2Prompt ~= nil then enginePhase2Prompt(color) end
      return
    end
  end
end
engineConfirm = confirm

-- ───────── card row (Arena-style order / scry / pick) ─────────
engineRowMap = {} -- colour -> { tiles = { k -> option index }, btns = { k -> option index or "confirm" } }
local function shortLabel(l)
  l = tostring(l or "")
  if #l > 24 and l:find(":") then l = l:sub(1, l:find(":", 1, true) - 1) end
  return l
end
-- Questions answered with buttons in the row (no card to click on the table): a mode, a colour, which mana, a
-- yes/no about a card, a number, a reveal, how to split damage. The card asking (p.show) is pictured above them.
local ROW_BUTTON_KINDS = { modal = true, color = true, choice = true, damage = true, yesno = true, number = true, reveal = true, place = true }
local COLOR_BTN = { w = "#d8cfa8", u = "#2f6fb5", b = "#444444", r = "#c0392b", g = "#2e8b57", c = "#8e8e8e" }
engineNumber = {}    -- colour -> { prompt = the number question, value = what the row's picker shows, step = its - / + step }
-- A number question of a wide range (more than ENGINE_NUMBER_WIDE: the bridge offers up to 999, stress catalog #1):
-- the row's - and + go by a step of 1, 10 or 100 (its Step button cycles them), and Max turns to Min once the number is
-- at the most; the Engine panel's search box finds a typed number. A narrow range keeps - + Min Max.
ENGINE_NUMBER_WIDE, ENGINE_NUMBER_STEPS = 20, { 1, 10, 100 }
function engineNumberWide(p) return p ~= nil and p.mode == "number" and ((p.max or 0) - (p.min or 0)) > ENGINE_NUMBER_WIDE end
-- the step after `step` in ENGINE_NUMBER_STEPS (past the last: the first)
function engineNumberNextStep(step)
  for k, v in ipairs(ENGINE_NUMBER_STEPS) do if v == step then return ENGINE_NUMBER_STEPS[k + 1] or ENGINE_NUMBER_STEPS[1] end end
  return ENGINE_NUMBER_STEPS[1]
end
-- colour -> { prompt, n = the page shown, pages }: a question showing more pictures than the row holds (Animist's
-- Awakening's 8 cards, 2026-10-30; a revealed hand) pages through them with Back / More, ROW_MAX at a time
engineRowPage = {}
function engineRowUpdate(color)
  local p = enginePrompts[color]
  local tiles, others = {}, {}
  local usable = p ~= nil and not engineBrowse[color] and p.scry == nil and (enginePromptKind == nil or enginePromptKind(p) ~= "cards")
  local numberMode = usable and p.mode == "number"
  if usable and (p.mode == "single" or p.mode == "multi") then
    for i, o in ipairs(p.options or {}) do
      if o.img ~= nil then tiles[#tiles + 1] = { opt = i, n = o.label, img = o.img } else others[#others + 1] = i end
    end
  end
  -- a cost that can be paid with life (Phyrexian {W/P}): Auto-pay, Pay N life and Cancel as buttons in the row, the
  -- lands still tapped on the table ("Pay 2 life" was only in the Engine panel, hp-07 #30 re-test 2026-10-27)
  local lifePay = usable and describePrompt(p).kind == "mana" and engineLifePayOption(p) ~= nil
  if lifePay then
    local keep = {}
    for _, i in ipairs(others) do
      local id = tostring(p.options[i].id)
      if not id:find("^tap:") and not id:find("^untap:") then keep[#keep + 1] = i end
    end
    others = keep
  end
  local buttonMode = numberMode or (usable and #tiles == 0 and (ROW_BUTTON_KINDS[describePrompt(p).kind] or lifePay)
    and #others > 0 and #others <= (p.mode == "multi" and ROW_BTNS - 1 or ROW_BTNS))
  local page = nil
  if usable and #tiles == 0 then
    local show = p.show or {}
    page = engineRowPage[color]
    -- (keyed on the question, not its table: the same question sent again keeps its page)
    if page == nil or page.prompt ~= (p.promptId or p) then page = { prompt = p.promptId or p, n = 1 } engineRowPage[color] = page end
    -- (paged only when its Back and More buttons fit beside the question's own and its Done: else the first pictures, as
    -- before. Without Done counted, a pick of several with 3 buttons and 9 pictures lost Done to More, suite review
    -- 2026-11-10)
    local done = (p.mode == "multi" and not engineExactPick(p)) and 1 or 0
    page.pages = (not numberMode and #others + 2 + done <= ROW_BTNS) and math.max(1, math.ceil(#show / ROW_MAX)) or 1
    page.n = math.max(1, math.min(page.n, page.pages))
    for k = (page.n - 1) * ROW_MAX + 1, math.min(#show, page.n * ROW_MAX) do tiles[#tiles + 1] = { n = show[k].n, img = show[k].img } end
  end
  local on = (#tiles > 0 and #tiles <= ROW_MAX and #others <= ROW_BTNS - 1) or buttonMode
  engineRowMap[color] = { tiles = {}, btns = {} }
  if not on and p == nil and engineLinger(color, function() engineRowUpdate(color) end) then return end
  setAttr("eng_row_" .. color, "active", on and "true" or "false")
  if not on then return end
  local map = engineRowMap[color]
  setAttr("eng_row_" .. color, "height", #tiles > 0 and "470" or "170")
  -- the short one (buttons only: "how do you play it?") in the upper half: in the middle it covered your own mat and
  -- the card you had just dropped, whose pop-up text then hid its buttons (hp-07 2026-10-27). setAttr sends only a
  -- change, so a panel the player dragged stays where they put it until the size changes.
  setAttr("eng_row_" .. color, "offsetXY", #tiles > 0 and "0 60" or "0 230")
  setText("eng_rowtitle_" .. color, tostring(p.title or ""))
  local sub = tostring(p.text or ""):gsub("\n", "   ")
  if numberMode then
    local st = engineNumber[color]
    -- (from the question's own default when it has one in range: a repeated yes/no's "How many…" starts at all of them)
    if st == nil or st.prompt ~= p then
      local d = tonumber(p.default)
      st = { prompt = p, value = (d ~= nil and d >= (p.min or 0) and d <= (p.max or d)) and d or (p.min or 0) }
      engineNumber[color] = st
    end
    sub = "Number: " .. tostring(st.value) .. "   (" .. tostring(p.min or 0) .. " to " .. tostring(p.max) .. ")   "
      .. (engineNumberWide(p) and ("Step " .. (st.step or 1) .. "; or type the number in the Engine panel's search.   ") or "") .. sub
  -- (a question whose own words already say how, the bridge's optional cost "Pick it, then Done. Done alone: not paid.",
  -- keeps them alone: Rite of Replication's kicker read "Pick, then Done. Pick it, then Done.", Mairsil re-test 2026-11-18)
  elseif p.mode == "multi" and string.find(sub, "then Done", 1, true) ~= nil then
  -- (an exact number answers at the last click, onMtgRow: the line said "then Done" for Kenrith's one target, hp-07 re-test)
  elseif p.mode == "multi" and #tiles > 0 and tiles[1].opt ~= nil then
    sub = (engineExactPick(p) and ("Click " .. (p.max == 1 and "the card" or (p.max .. " cards")) .. " you want: the last click answers.   ")
      or "Click the cards you want, then Done.   ") .. sub
  elseif p.mode == "multi" and engineExactPick(p) then sub = "Pick one: the click answers.   " .. sub
  elseif p.mode == "multi" then sub = "Pick, then Done.   " .. sub
  elseif tiles[1] ~= nil and tiles[1].opt ~= nil then sub = "Click a card.   " .. sub end
  if page ~= nil and page.pages > 1 then
    sub = string.format("Cards %d-%d of %d.   ", (page.n - 1) * ROW_MAX + 1, (page.n - 1) * ROW_MAX + #tiles, #p.show) .. sub
  end
  setText("eng_rowsub_" .. color, engineCut(sub, 220))
  local sel = engineSelected[color] or {}
  for k = 1, ROW_MAX do
    local t, s = tiles[k], color .. "_" .. k
    setAttr("eng_rowslot_" .. s, "active", t ~= nil and "true" or "false")
    if t ~= nil then
      map.tiles[k] = t.opt
      engineSetImage("eng_rowimg_" .. s, engineUiImage(t.img))
      setText("eng_rowname_" .. s, engineCut(t.n, 70))
      setAttr("eng_rowslot_" .. s, "color", (t.opt ~= nil and sel[t.opt]) and "#E53935" or "#FFFFFF14")
    end
  end
  local b = {}
  if numberMode then
    local v = engineNumber[color].value
    local lo, hi = p.min or 0, p.max or v
    local ok = { id = "num:ok", text = "OK: " .. tostring(v), primary = true }
    if engineNumberWide(p) then
      local step = engineNumber[color].step or 1
      b = { { id = "num:-1", text = "-" .. step, ok = v > lo }, { id = "num:+1", text = "+" .. step, ok = v < hi },
        { id = "num:step", text = "Step " .. engineNumberNextStep(step) }, v >= hi and { id = "num:min", text = "Min" } or { id = "num:max", text = "Max" }, ok }
    else
      b = { { id = "num:-1", text = "-", ok = v > lo }, { id = "num:+1", text = "+", ok = v < hi }, { id = "num:min", text = "Min" }, { id = "num:max", text = "Max" }, ok }
    end
  end
  for _, i in ipairs(others) do
    local o = p.options[i]
    -- a colour choice: each button in its colour
    local tint = describePrompt(p).kind == "color" and COLOR_BTN[tostring(o.id):sub(1, 1):lower()] or nil
    b[#b + 1] = { id = i, text = shortLabel(o.label), tint = tint, picked = p.mode == "multi" and sel[i] }
  end
  if page ~= nil and page.pages > 1 then
    b[#b + 1] = { id = "page:-1", text = "< Back", ok = page.n > 1 }
    b[#b + 1] = { id = "page:+1", text = "More >", ok = page.n < page.pages }
  end
  if p.mode == "multi" and not engineExactPick(p) then
    local n = count(sel)
    -- (pressable below its count too, to say how many: only its colour says it isn't ready)
    b[#b + 1] = { id = "confirm", text = "Done (" .. n .. ")", primary = engineCountOk(p, n) }
  end
  -- wide enough for its pictures and its buttons (220 each, 12 apart)
  setAttr("eng_row_" .. color, "width", tostring(math.max(720, #tiles * 192 + 60, math.min(#b, ROW_BTNS) * 232 + 48)))
  for k = 1, ROW_BTNS do
    local e = b[k]
    map.btns[k] = e and e.id
    setButton("eng_rowopt_" .. color .. "_" .. k, { active = e ~= nil and "true" or "false", text = e and e.text or " ",
      color = (e ~= nil and e.picked) and "#E53935" or (e ~= nil and e.tint) or ((e ~= nil and (e.primary or (p.mode == "single" and k == 1))) and "#e8711a" or "#2e3a59"),
      interactable = (e == nil or e.ok ~= false) and "true" or "false" })
  end
end
function onMtgRow(player, value, id)
  local color, k = id:match("^eng_rowbtn_(%a+)_(%d+)$")
  if color == nil or player.color ~= color then return end
  local i = (engineRowMap[color] and engineRowMap[color].tiles or {})[tonumber(k)]
  if i == nil then return end
  pick(color, i)
  -- (an exact number: the last pick answers here too, as on the table: Dauthi's "choose a card" in the row waited for
  -- Done while the corner said "1 of 1 chosen", hp-07 #33 re-test 2026-10-27)
  engineConfirmIfComplete(color)
end
function onMtgRowOpt(player, value, id)
  local color, k = id:match("^eng_rowopt_(%a+)_(%d+)$")
  if color == nil or player.color ~= color then return end
  local v = (engineRowMap[color] and engineRowMap[color].btns or {})[tonumber(k)]
  local p, st = enginePrompts[color], engineNumber[color]
  local page = engineRowPage[color]
  if type(v) == "string" and v:sub(1, 5) == "page:" then
    -- (the next or the last pictures of a long reveal: engineRowUpdate)
    if page ~= nil and p ~= nil and page.prompt == (p.promptId or p) then page.n = page.n + tonumber(v:sub(6)) engineRowUpdate(color) end
    return
  end
  if type(v) == "string" and v:sub(1, 4) == "num:" and p ~= nil and st ~= nil and st.prompt == p then
    -- the number picker: change the value, or answer with it
    local lo, hi = p.min or 0, p.max or st.value
    if v == "num:ok" then pick(color, st.value) return end
    local step = engineNumberWide(p) and (st.step or 1) or 1
    if v == "num:-1" then st.value = math.max(lo, st.value - step) elseif v == "num:+1" then st.value = math.min(hi, st.value + step)
    elseif v == "num:min" then st.value = lo elseif v == "num:max" then st.value = hi
    elseif v == "num:step" then st.step = engineNumberNextStep(step) end
    engineRowUpdate(color)
    return
  end
  -- (a num: button whose picker is gone or stale answers nothing; only an option index or confirm reaches pick)
  if type(v) == "string" and v:sub(1, 4) == "num:" then return end
  -- (a button of an exact pick answers at the last click too, as the row's pictures and the table's cards: Power
  -- Depot's "which applies first?" waited for Done while the corner said "0 of 1 chosen", hp-12 #7 2026-10-27)
  if v == "confirm" then confirm(color) elseif v ~= nil then pick(color, v) engineConfirmIfComplete(color) end
end

-- Confirms a multi prompt once exactly the required number is chosen (table clicks feel instant).
function engineConfirmIfComplete(color)
  local p = enginePrompts[color]
  if not engineExactPick(p) or p.mode ~= "multi" then return end
  if count(engineSelected[color]) == p.max then confirm(color) end
end

local function idColor(id) return id:match("^eng_%a+_(%a+)") end

function onMtgSlot(player, value, id)
  local color, slot = id:match("^eng_opt_(%a+)_(%d+)$")
  if color == nil or player.color ~= color then return end
  if engineFixHandClick ~= nil and engineFixHandClick(color, tonumber(slot)) then return end
  local v = (engineVisible[color] or {})[tonumber(slot)]
  if v == "more" then
    enginePage[color].n = enginePage[color].n + 1
    updateOptions(color)
    return
  end
  -- a block picked in the window is confirmed in the chat too, as one picked on the table (combat clarity 2026-11-09),
  -- with the block it replaced (a creature blocks one attacker: pick drops its other one)
  local p = enginePrompts[color]
  local o = (p ~= nil and type(v) == "number" and not engineBrowse[color]) and (p.options or {})[v] or nil
  if o ~= nil and describePrompt(p).kind ~= "block" then o = nil end
  local was, dropped = false, nil
  if o ~= nil then
    was = engineSelectedFor(color, v)
    local b = tostring(o.id):match("^(.-)|")
    for j, x in ipairs(p.options) do
      if j ~= v and engineSelectedFor(color, j) and tostring(x.id):match("^(.-)|") == b then dropped = x end
    end
  end
  pick(color, v)
  -- (an exact pick answers at the last click here too, as the card row, its buttons and the table's cards do: a line
  -- picked in the list left the corner at an inert "1 of 1 chosen", Mairsil hand test #14 2026-11-18; and the panel's
  -- Done sits beside Cancel, which a quick second click hit three times for Reanimate, #16)
  if type(v) == "number" and not engineBrowse[color] then engineConfirmIfComplete(color) end
  if o == nil or engineTell == nil then return end
  local label = tostring(o.label)
  if engineSelectedFor(color, v) then
    local l = dropped and tostring(dropped.label) or ""
    local at = l:find(" blocks ", 1, true)
    engineTell(color, label .. "." .. (at and (" (It no longer blocks " .. l:sub(at + 8) .. ".)") or "") .. " Done when finished.", true)
  elseif was then engineTell(color, "Taken back: " .. label .. ".", true) end
end
enginePage = {} -- colour -> { key, n }: the page of a long answer list (see updateOptions)
function onMtgConfirm(player, value, id)
  if player.color ~= idColor(id) then return end
  if engineFixHandClick ~= nil and engineFixHandClick(player.color, "done") then return end -- (Done of a fix from hand)
  confirm(player.color)
end
function onMtgCancel(player, value, id) if player.color == idColor(id) then engineAnswer(player.color, { "__cancel" }) end end
function onMtgToggle(player, value, id)
  if player.color ~= idColor(id) then return end
  engineOpenTab(player.color, "choices")
end
-- ───────── game log (phase 3) ─────────
engineLog = {}
-- The panel's Text (414x280, fontSize 13, LowerLeft) holds about 19 rows of 60-62 characters, and TTS clips what
-- overflows at the BOTTOM: 16 entries with a wrapped one (the debug-setup line is ~9 rows, a mill of 10 cards 2-3) hid
-- the newest lines (live check 2026-11-11: the panel stopped at 14:49, the log ran to 14:52). So entries are taken from
-- the newest back while their estimated rows fit, erring on fewer (58 a row, 18 rows; bytes, so é and → count more).
ENGINE_LOG_ROWS, ENGINE_LOG_ROW_CHARS = 18, 58
-- an entry's lines (split with plain find: no pattern for MoonSharp to give up on)
function engineLogLines(entry)
  local s, out, at = tostring(entry), {}, 1
  while true do
    local nl = s:find("\n", at, true)
    if nl == nil then out[#out + 1] = s:sub(at) return out end
    out[#out + 1] = s:sub(at, nl - 1)
    at = nl + 1
  end
end
-- rows one entry takes: each of its lines wraps every perRow characters
function engineLogRows(entry, perRow)
  local rows = 0
  for _, line in ipairs(engineLogLines(entry)) do rows = rows + math.max(1, math.ceil(#line / perRow)) end
  return rows
end
-- an entry taller than `rows` rows, cut to fit with "…" (a row kept for the "…"; cut at a character's first byte, as
-- a UTF-8 character split in two shows as junk)
function engineLogCut(entry, rows, perRow)
  local kept, left = {}, rows - 1
  for _, line in ipairs(engineLogLines(entry)) do
    local n = math.max(1, math.ceil(#line / perRow))
    if n > left then
      local cut = math.max(0, left * perRow)
      while cut > 0 and (line:byte(cut + 1) or 0) >= 128 and (line:byte(cut + 1) or 0) < 192 do cut = cut - 1 end
      kept[#kept + 1] = line:sub(1, cut) .. "…"
      break
    end
    kept[#kept + 1] = line
    left = left - n
  end
  return table.concat(kept, "\n")
end
-- the newest entries of `log` that fit `rows` rows, oldest first; the newest always, cut if it alone is taller
function engineLogFit(log, rows, perRow)
  local out, used = {}, 0
  for i = #log, 1, -1 do
    local n = engineLogRows(log[i], perRow)
    if used + n > rows then
      if #out == 0 then out[1] = engineLogCut(log[i], rows, perRow) end
      break
    end
    table.insert(out, 1, log[i])
    used = used + n
  end
  return out
end
function engineRenderLog()
  if not panelReady then return end
  local lines = engineLogFit(engineLog, ENGINE_LOG_ROWS, ENGINE_LOG_ROW_CHARS)
  local text = #lines > 0 and table.concat(lines, "\n") or "Nothing has happened yet."
  for _, c in ipairs(getSeatedPlayers()) do if data[c] then setText("eng_logtext_" .. c, text) end end
end
function engineOnLog(m)
  local was = #engineLog
  if m.reset then engineLog = {} end
  for _, l in ipairs(m.lines or {}) do engineLog[#engineLog + 1] = l end
  while #engineLog > 200 do table.remove(engineLog, 1) end
  engineRenderLog()
  -- (the log panel shows from its first line, and hides again with an emptied log)
  if panelReady and (was == 0) ~= (#engineLog == 0) then
    for _, c in ipairs(getSeatedPlayers()) do if data[c] then updatePanel(c) end end
  end
end
function onMtgLog(player, value, id)
  if player.color ~= idColor(id) then return end
  engineLogShown[player.color] = not engineLogShown[player.color] or nil
  updatePanel(player.color)
end

local function cornerPress(color, which)
  local c = engineCorner[color]
  local v = c and c[which]
  if v == nil then return end
  local changed = c[which .. "At"]
  if changed ~= nil and os.clock() - changed < 0.6 then return end
  if v == "confirm" then confirm(color) elseif v == "cancel" then engineAnswer(color, { "__cancel" }) else pick(color, v) end
end
function engineCornerPress(color, which) cornerPress(color, which) end
function onMtgBig(player, value, id) if id == "eng_big_" .. player.color then cornerPress(player.color, "big") end end

-- ───────── rewind by vote (M4.5): the bridge sends `rewind` = { points = {{id,label}}, vote = {...} } with the board ─────────
engineRewind = nil
local rewindSig = nil
function engineRewindUpdate(r, gameOver)
  engineRewind = r
  -- (a plain string, not JSON.encode: cheap, and nothing here can trip TTS's encoder. With whether a board has come:
  -- the Auto-resolve button drawn here shows only in a game, and a redraw of the panels before the first board read
  -- gameOver false too, so a game without restore points never showed it, live check batch 2, 2026-11-12)
  local parts = { tostring(gameOver) .. "|" .. tostring(lastTable ~= nil) }
  for _, pt in ipairs((r and r.points) or {}) do parts[#parts + 1] = tostring(pt.id) .. "=" .. tostring(pt.label) end
  local v0 = r and r.vote
  if v0 ~= nil then parts[#parts + 1] = table.concat({ tostring(v0.id), tostring(v0.status), tostring(v0.by), tostring(v0.byColor), tostring(v0.to), table.concat(v0.waiting or {}, ","), tostring(v0.note), tostring(v0.go) }, "|") end
  local sig = table.concat(parts, ";")
  if sig == rewindSig then return end
  rewindSig = sig
  local v = r and r.vote
  for c in pairs(engineColors) do
    if Player[c] ~= nil and Player[c].seated then
      -- (gameOver too: a reset draws this while lastTable is still the ended game's)
      if engineAutoResolveDraw ~= nil then engineAutoResolveDraw(c, gameOver) end
      local has = r ~= nil and r.points ~= nil and #r.points > 0 and not gameOver
      setAttr("eng_undo_" .. c, "active", has and "true" or "false")
      -- (the Undo tab follows the points: listed again, or shut once there are none)
      if engineBrowse[c] == "undo" and panelReady then
        if has then updateOptions(c) else engineOpenTab(c, "undo") end
      end
      local pending = v ~= nil and v.status == "pending"
      local mine = false
      for _, w in ipairs((v and v.waiting) or {}) do if w == c then mine = true end end
      -- (the asker's Keep playing takes the vote back while someone is still to vote: a voter who never answered held
      -- the game until a concession, table log 2026-11-12 01:18; the bridge's byColor)
      local asker = pending and not mine and v.byColor == c and v.waiting ~= nil and #v.waiting > 0
      setAttr("eng_vote_" .. c, "active", pending and "true" or "false")
      if pending then
        -- (its own buttons' words: the turn timer's vote borrows them, engineClockVoteDraw)
        setText("eng_voteyes_" .. c, "Rewind")
        setText("eng_voteno_" .. c, "Keep playing")
        -- (everyone has voted and the engine waits for a priority question: v.note says who it waits for)
        -- (the people still to vote by name; a bot votes by itself, so it isn't waited for: waitingNames, the bridge's)
        local names = v.waitingNames or v.waiting or {}
        setText("eng_votetext_" .. c, tostring(v.by or "A player") .. " asks to rewind to " .. tostring(v.to) .. "."
          .. (v.note ~= nil and ("\n" .. tostring(v.note)) or (mine or #names == 0) and "" or ("\nWaiting for " .. table.concat(names, ", ") .. "..."))
          .. (asker and "\nKeep playing takes it back." or ""))
      end
      setAttr("eng_voteyes_" .. c, "active", (pending and mine) and "true" or "false")
      setAttr("eng_voteno_" .. c, "active", (pending and (mine or asker)) and "true" or "false")
      -- (everyone agreed but a question is open: the button says where to, and goes there without answering it)
      local go = pending and v.go == true
      setAttr("eng_votego_" .. c, "active", go and "true" or "false")
      if go then setText("eng_votego_" .. c, "Rewind to " .. tostring(v.to)) end
      if not pending and engineClockVoteDraw ~= nil then engineClockVoteDraw(c) end -- (an extra-minute vote has it now)
    end
  end
  -- (Undo coming or going moves the Auto-resolve button: an open list follows it. The draws above ran before this
  -- seat's Undo was set)
  if engineAutoListOpen ~= nil and next(engineAutoListOpen) ~= nil then engineAutoListDraw() end
end
-- ───────── turn timer (docs/turn-timer-spec.md): the bridge's "clock" message, drawn on the phase bar ─────────
-- The bridge counts every clock (bridge.js clockSend) and sends what to show when it changes: the turn player's time
-- after whose turn it is ("4:42"; in the last minute it flickers red and white, one swap per second, while it runs and
-- stays red while it waits; PAUSED, TIME UP, "+1 MIN?" while the others vote), then each player's own clock: 30 s
-- for an OK or a Resolve, 2:00 for a choice (the owner 2026-12-08: "in the last min make it flicker red and white"). The vote on the extra minute borrows the rewind
-- vote's pop-up (its buttons send a rewind vote, which the bridge gives to the open timer vote first).
engineClock = nil
enginePhaseParts = {} -- colour -> { whose turn, the rest of the phase bar } as engineUpdateCorner last drew it
function engineClockWords(s)
  s = math.max(0, math.floor(tonumber(s) or 0))
  return string.format("%d:%02d", math.floor(s / 60), s % 60)
end
function engineClockTag()
  local k = engineClock
  if k == nil then return "" end
  local out = ""
  local tu = k.turn
  if tu ~= nil then
    local word, col = engineClockWords(tu.left), "#B8C0CC"
    local left = tonumber(tu.left) or 0
    if k.paused then word = "PAUSED"
    elseif tu.out then word, col = "TIME UP", "#FF6B6B"
    elseif k.vote ~= nil and k.vote.color == tu.color then word, col = "+" .. tostring(k.vote.ask or 1) .. " MIN?", "#FFD27A"
    elseif left <= 60 and tu.running and left % 2 == 1 then col = "#FFFFFF"
    elseif left <= 60 then col = "#FF6B6B"
    elseif tu.running then col = "#FFFFFF" end
    out = "   <b><color=" .. col .. ">" .. word .. "</color></b>"
  end
  for _, r in ipairs(k.resp or {}) do
    local left = tonumber(r.left) or 0
    out = out .. "   " .. string.upper(engineNameOf(r.color)) .. " <b><color=" .. (left <= 10 and "#FF6B6B" or "#FFD27A") .. ">" .. engineClockWords(left) .. "</color></b>"
  end
  -- (more time a responder asked for: their clock waits for the vote, so it is said after the others)
  local v = k.vote
  if v ~= nil and (tu == nil or v.color ~= tu.color) then
    out = out .. "   " .. string.upper(engineNameOf(v.color)) .. " <b><color=#FFD27A>+" .. tostring(v.ask or 1) .. " MIN?</color></b>"
  end
  return out
end
function engineOnClock(m)
  engineClock = (m ~= nil and not m.none) and m or nil
  for c, parts in pairs(enginePhaseParts) do setText("eng_phase_" .. c, parts[1] .. engineClockTag() .. "      " .. parts[2]) end
  for c in pairs(engineColors) do engineClockVoteDraw(c) end
  engineMoreTimeDraw()
end
-- More time (the owner, 2026-12-06): one button for everyone, past the end of the dock's row (x 884), shown to
-- each player whose own clock runs and shows 0:20 or less (ENGINE_MORE_TIME_AT, the bridge's MORE_TIME_AT): their turn
-- clock, or their response clock on someone else's turn; hidden while time is paused, ran out or a vote on time is open.
-- It opens a list of 1 / 2 / 3 minutes; a pick asks the bridge ("moretime"), which opens the vote and says the result.
-- One button and one list shared by every seat, as the Auto-resolve list (their "visibility" is who has them), for the
-- 60 KB limit. The bridge decides: a request the table shows wrongly is refused there, in chat.
ENGINE_MORE_TIME_AT = 20
engineMoreTimeOpen = {} -- colour -> true while that player has the minutes list open
function engineMoreTimeXml()
  local o = {}
  for n = 1, 3 do
    o[n] = '<Button id="eng_time_' .. n .. '" onClick="onMtgTimePick" preferredHeight="26" color="#262626" textColor="#ffffff" fontSize="14">+' .. n .. (n == 1 and " minute" or " minutes") .. '</Button>'
  end
  return '<Button id="eng_moretime" onClick="onMtgMoreTime" width="88" height="30" rectAlignment="UpperLeft" offsetXY="884 -166" color="#9A6200" textColor="#ffffff" fontSize="14" active="false">More time</Button>'
    .. '<Panel id="eng_timelist" width="120" height="94" rectAlignment="UpperLeft" offsetXY="884 -200" color="#161616F0" active="false">'
    .. '<VerticalLayout padding="4 4 4 4" spacing="2" childForceExpandHeight="false">' .. table.concat(o) .. '</VerticalLayout></Panel>'
end
-- the colours that may ask now: colour -> true
function engineMoreTimeWho()
  local k, who = engineClock, {}
  if k == nil or k.paused or k.vote ~= nil then return who end
  local function low(left)
    left = tonumber(left) or 0
    return left > 0 and left <= ENGINE_MORE_TIME_AT
  end
  local tu = k.turn
  if tu ~= nil and tu.running and not tu.out and low(tu.left) then who[tu.color] = true end
  -- (a stack hold, the turn player's grace, is sent with hold = true: shown as a clock, but the bridge refuses More
  -- time on it, so no button)
  for _, r in ipairs(k.resp or {}) do
    if low(r.left) and not r.hold then who[r.color] = true end
  end
  return who
end
function engineMoreTimeDraw()
  local who, v, l = engineMoreTimeWho(), {}, {}
  for c in pairs(engineMoreTimeOpen) do if not who[c] then engineMoreTimeOpen[c] = nil end end
  if engineBtnLook["eng_moretime"] == nil then return end -- (not built: the screen UI between games has none)
  for c in pairs(who) do v[#v + 1] = c end
  for c in pairs(engineMoreTimeOpen) do l[#l + 1] = c end
  table.sort(v)
  table.sort(l)
  -- (an empty visibility would show them to everyone)
  if #v > 0 then setAttr("eng_moretime", "visibility", table.concat(v, "|")) end
  setAttr("eng_moretime", "active", #v > 0 and "true" or "false")
  if #l > 0 then setAttr("eng_timelist", "visibility", table.concat(l, "|")) end
  setAttr("eng_timelist", "active", #l > 0 and "true" or "false")
end
function onMtgMoreTime(player, value, id)
  local c = player.color
  if not engineMoreTimeWho()[c] then return end
  engineMoreTimeOpen[c] = not engineMoreTimeOpen[c] or nil
  engineMoreTimeDraw()
end
function onMtgTimePick(player, value, id)
  local c, n = player.color, tonumber(string.sub(tostring(id), 10))
  if not engineMoreTimeOpen[c] or n == nil then return end
  engineMoreTimeOpen[c] = nil
  engineSend("moretime", { color = c, minutes = n })
  engineMoreTimeDraw()
end
-- the extra-minute vote in the rewind vote's pop-up: Yes / No for each player asked, a line for the player timed out.
-- A rewind vote under way keeps the pop-up (engineRewindUpdate draws it, and this again once it has ended).
function engineClockVoteDraw(c)
  if Player[c] == nil or not Player[c].seated then return end
  local rv = engineRewind and engineRewind.vote
  if rv ~= nil and rv.status == "pending" then return end
  local v = engineClock and engineClock.vote
  local mine = false
  for _, w in ipairs((v and v.waiting) or {}) do if w == c then mine = true end end
  local show = v ~= nil and (mine or v.color == c)
  setAttr("eng_vote_" .. c, "active", show and "true" or "false")
  setAttr("eng_votego_" .. c, "active", "false")
  setAttr("eng_voteyes_" .. c, "active", (show and mine) and "true" or "false")
  setAttr("eng_voteno_" .. c, "active", (show and mine) and "true" or "false")
  if show and v.ask ~= nil then
    -- (more time the player asked for with More time: v.ask minutes)
    local who, mins = engineNameOf(v.color), tostring(v.ask) .. (tonumber(v.ask) == 1 and " more minute" or " more minutes")
    setText("eng_votetext_" .. c, v.color == c and ("You asked for " .. mins .. ".\nThe others are voting...")
      or (who .. " asks for " .. mins .. ".\nEveryone must say yes."))
    setText("eng_voteyes_" .. c, "Give " .. tostring(v.ask) .. " min")
    setText("eng_voteno_" .. c, "No")
  elseif show then
    local who = engineNameOf(v.color)
    setText("eng_votetext_" .. c, v.color == c and "Your time ran out.\nThe others are voting on one more minute for you..."
      or (who .. "'s time ran out.\nOne more minute for " .. who .. "? Everyone must say yes."))
    setText("eng_voteyes_" .. c, "One more minute")
    setText("eng_voteno_" .. c, "No")
  end
end
-- the panels were rebuilt (someone sat down): draw the rewind UI again from the last board's state
function engineRewindRedraw()
  rewindSig = nil
  engineRewindUpdate(engineRewind, lastTable ~= nil and lastTable.gameOver)
  ENGINE_TIE_SIG = nil
  engineTieUpdate(lastTable ~= nil and lastTable.tie or nil, lastTable ~= nil and lastTable.gameOver)
end
-- Auto-resolve (2026-10-23): your own setting, beside Undo; the bridge passes for you. A list since 2026-10-31 (the
-- player's request): off, other players' turns, or until a phase ("mtg skip", the bridge's SKIP_PHASES). One choice at a
-- time. One list shared by every seat, like the stack pop-up (its "visibility" is who has it open): a list per seat
-- would take 4 KB of the 60 KB limit, and only 3.5 KB was left.
engineAutoResolve = {}
engineSkipTo = {}       -- colour -> the phase word the bridge is passing until
engineAutoListOpen = {} -- colour -> true while that player has the list open
engineAutoChoices = { { "off", "Off" }, { "others", "Other players' turns" }, { "upkeep", "Until upkeep" }, { "draw", "Until draw" },
  { "main", "Until main phase" }, { "combat", "Until combat" }, { "blockers", "Until blockers" }, { "damage", "Until damage" },
  { "main2", "Until main 2" }, { "end", "Until end step" }, { "mine", "Until my turn" } }
-- (TTS's own tool bars were covered while a game ran, 2026-11-02, by panels measured on one 1920x1080 screen: on other
-- screens and UI scales they floated as black boxes, the user's "floating black boxes", 2026-11-09; removed 2026-11-10)
function engineAutoListXml()
  local o = {}
  for i, ch in ipairs(engineAutoChoices) do
    o[i] = '<Button id="eng_auto_' .. ch[1] .. '" onClick="onMtgAutoPick" preferredHeight="26" color="#262626" textColor="#ffffff" fontSize="14">' .. ch[2] .. '</Button>'
  end
  return '<Panel id="eng_autolist" width="176" height="' .. (#o * 28 + 10) .. '" rectAlignment="UpperLeft" offsetXY="404 -200" color="#161616F0" active="false">'
    .. '<VerticalLayout padding="4 4 4 4" spacing="2" childForceExpandHeight="false">' .. table.concat(o) .. '</VerticalLayout></Panel>'
end
-- (Undo coming or going moves the button: engineRewindUpdate calls this again while the list is open. The tabs before
-- it show for the whole game, so they never move an open list; after a rebuild they are drawn before the rewind UI.)
function engineAutoListDraw()
  local v = {}
  for c in pairs(engineAutoListOpen) do v[#v + 1] = c end
  table.sort(v)
  -- (an empty list would show it to everyone)
  if #v > 0 then
    -- under the Auto-resolve button as the first opener's row stands (moved before it shows, so it never flashes at the
    -- old spot). Every seat's row hides and shows the same buttons before it (Undo follows the shared restore points,
    -- the tabs the game), so one spot is right for all of them.
    setAttr("eng_autolist", "offsetXY", string.format("%d -200", engineDockX(v[1], "eng_autores_")))
    setAttr("eng_autolist", "visibility", table.concat(v, "|"))
  end
  setAttr("eng_autolist", "active", #v > 0 and "true" or "false")
end
-- (over: the caller knows the game is over, engineRewindUpdate at a reset)
function engineAutoResolveDraw(c, over)
  local inGame, skip = lastTable ~= nil and not lastTable.gameOver and not over, engineSkipTo[c]
  local label = engineAutoResolve[c] and "Auto-resolve: on" or "Auto-resolve: off"
  for _, ch in ipairs(engineAutoChoices) do if ch[1] == skip then label = ch[2] end end
  setAttr("eng_autores_" .. c, "active", inGame and "true" or "false")
  setText("eng_autores_" .. c, label .. "...")
  setAttr("eng_autores_" .. c, "color", (engineAutoResolve[c] or skip) and "#2e7d32" or ENGINE_THEME.dock)
  if not inGame then engineAutoListOpen[c] = nil end
  engineAutoListDraw()
  engineTaxDraw(c, inGame)
end
-- Taxes (2026-11-22, the user's request): your answer to another player's "unless you pay" question (Rhystic Study,
-- Smothering Tithe, Esper Sentinel), in the dock right after Fix (2026-12-08; before, a fixed spot once 38 px further
-- right, towards the name plate); a click goes ask -> always pay -> never pay -> ask. The
-- bridge answers for you (bridge.js taxAuto); this table keeps the setting and sends it with every hello.
engineTaxAuto = {}
ENGINE_TAX_NEXT = { ask = "pay", pay = "no", no = "ask" }
ENGINE_TAX_LABEL = { ask = "Taxes: ask", pay = "Taxes: always pay", no = "Taxes: never pay" }
function engineTaxDraw(c, inGame)
  local mode = engineTaxAuto[c] or "ask"
  setAttr("eng_tax_" .. c, "active", inGame and "true" or "false")
  setText("eng_tax_" .. c, ENGINE_TAX_LABEL[mode])
  setAttr("eng_tax_" .. c, "preferredWidth", mode == "ask" and "132" or "160")
  setAttr("eng_tax_" .. c, "color", mode == "ask" and ENGINE_THEME.dock or (mode == "pay" and "#2e7d32" or "#8e2a2a"))
end
function onMtgTax(player, value, id)
  local c = player.color
  if id ~= "eng_tax_" .. c then return end
  local mode = ENGINE_TAX_NEXT[engineTaxAuto[c] or "ask"]
  engineTaxAuto[c] = mode ~= "ask" and mode or nil
  engineSend("taxauto", { color = c, mode = mode })
  engineTaxDraw(c, true)
end
function engineSetAutoResolve(c, on)
  engineAutoResolve[c] = on or nil
  if on then engineSkipTo[c] = nil end
  engineSend("autoresolve", { color = c, on = on and true or false })
  engineAutoResolveDraw(c)
end
-- the bridge says what this player's list is set to: it ends a skip by itself, and "mtg skip" comes from the chat
function engineOnAutoState(m)
  engineSkipTo[m.color] = m.phase ~= "" and m.phase or nil
  engineAutoResolve[m.color] = m.on or nil
  engineAutoResolveDraw(m.color)
end
function onMtgAutoResolve(player, value, id)
  local c = player.color
  if id ~= "eng_autores_" .. c then return end
  engineAutoListOpen[c] = not engineAutoListOpen[c] or nil
  engineAutoListDraw()
end
function onMtgAutoPick(player, value, id)
  local c, pick = player.color, id:match("^eng_auto_(%w+)$")
  if not engineAutoListOpen[c] then return end
  engineAutoListOpen[c] = nil
  -- (engineTell, not tell: tell is a local defined further down, nil here; calling it raised an error)
  if pick == "others" then
    engineSetAutoResolve(c, true)
    engineTell(c, "Auto-resolve on: on other players' turns you pass by itself. Your own turn asks as usual.")
  elseif pick == "off" then
    if engineAutoResolve[c] then engineSetAutoResolve(c, false) engineTell(c, "Auto-resolve off.") end
    if engineSkipTo[c] then engineSend("skipto", { color = c, phase = "off" }) end
  else
    engineSend("skipto", { color = c, phase = pick }) -- (the bridge answers with engineOnAutoState)
  end
  engineAutoListDraw()
end
-- the Undo tab (its button shows while there are restore points)
function onMtgUndo(player, value, id)
  local c = player.color
  if id ~= "eng_undo_" .. c then return end
  engineOpenTab(c, "undo")
end
function engineAskRewind(color, k)
  local pt = engineRewind and engineRewind.points and engineRewind.points[k]
  if pt == nil then return false end
  engineSend("rewind", { color = color, checkpointId = pt.id })
  return true
end
-- (the old Undo list's buttons, "eng_undopt_<colour>_<k>": the tests still pick with them; the tab's lines are the
-- window's answer buttons, picked in pick)
function onMtgUndoPick(player, value, id)
  local c = player.color
  local k = tonumber(tostring(id):match("^eng_undopt_" .. c .. "_(%d+)$") or "")
  if k == nil then return end
  if engineBrowse[c] == "undo" then engineOpenTab(c, "undo") end
  engineAskRewind(c, k)
end
-- ── a tie offer (the bridge's tieNews; the engine's gameView.tieOffer) ──
-- A player who can't lose: the pop-up under the rewind vote's asks the players still to answer (Tie / Keep playing);
-- after a no it stays up with the rounds without progress, until the lock is broken or the game is a forced tie.
-- (ONE pop-up for the table, like the auto-resolve list, and only in the XML while an offer is open (engineTieDraw sets
-- ENGINE_TIE_UI, engineRenderPanels rebuilds): a copy per seat took 290 bytes a seat of the 60 KB limit, 2026-11-17. Its buttons' "visibility" is the colours still to answer, the way the auto list's is who has it open.)
function engineTieXml()
  return '<Panel id="eng_tie" width="600" height="146" rectAlignment="UpperCenter" offsetXY="0 -272" color="#161616F0" active="false">'
    .. '<Text id="eng_tietext" width="580" height="84" rectAlignment="UpperCenter" offsetXY="0 -6" fontSize="18" color="#FFFFFF" alignment="MiddleCenter"> </Text>'
    .. '<HorizontalLayout width="440" height="40" rectAlignment="LowerCenter" offsetXY="0 10" spacing="16" childForceExpandWidth="true">'
    .. '<Button id="eng_tieyes" onClick="onMtgTie" color="#2e7d32" textColor="#ffffff" fontSize="18" fontStyle="Bold" active="false">Tie</Button>'
    .. '<Button id="eng_tieno" onClick="onMtgTie" color="#8e2a2a" textColor="#ffffff" fontSize="18" fontStyle="Bold" active="false">Keep playing</Button>'
    .. '</HorizontalLayout>'
    .. '<Button id="eng_tiehide" onClick="onMtgTie" width="26" height="26" rectAlignment="UpperRight" offsetXY="-3 -3" color="#3a3a3a" textColor="#ffffff" fontSize="14" active="false">X</Button></Panel>\n'
end
function engineTieUpdate(t, gameOver)
  local sig = gameOver and "over" or t == nil and "" or (tostring(t.id) .. "|" .. tostring(t.status) .. "|" .. tostring(t.rounds) .. "|" .. table.concat(t.waiting or {}, ","))
  if sig == ENGINE_TIE_SIG then return end
  ENGINE_TIE_SIG = sig
  engineTieDraw(t, gameOver)
end
-- After a no (declined) the pop-up only counts the rounds to a forced tie, for the rest of the game: it is a one-line
-- strip under the turn bar then, clear of the centre questions' titles and the battlefield it lay over at full size
-- (hand test Mairsil bug 12), and each player may close it (X) for that offer; the words go to their chat, and
-- "mtg tie" says them again (ENGINE_TIE_LAST). ENGINE_TIE_HIDDEN: { key = the offer's id, by colour = true }.
function engineTieDraw(t, gameOver)
  local open = t ~= nil and not gameOver and (t.status == "pending" or t.status == "declined")
  local strip = open and t.status == "declined"
  ENGINE_TIE_UI = open
  ENGINE_TIE_LAST = open and t or nil
  local key = open and tostring(t.id) or nil
  if ENGINE_TIE_HIDDEN == nil or ENGINE_TIE_HIDDEN.key ~= key then ENGINE_TIE_HIDDEN = { key = key, by = {} } end
  local v = {}
  for c in pairs(engineColors) do
    if open and t.status == "pending" and Player[c] ~= nil and Player[c].seated and engineTieWaits(t, c) then v[#v + 1] = c end
  end
  table.sort(v)
  ENGINE_TIE_ASKED = "|" .. table.concat(v, "|") .. "|"
  -- (who sees it: everyone but those who closed the strip; a closed pending offer's question is never hidden)
  local see = {}
  for _, c in ipairs(ENGINE_SEATS) do if not (strip and ENGINE_TIE_HIDDEN.by[c]) then see[#see + 1] = c end end
  setAttr("eng_tie", "active", (open and #see > 0) and "true" or "false")
  if open then
    setAttr("eng_tie", "visibility", table.concat(see, "|"))
    setAttr("eng_tie", "height", strip and "52" or "146")
    setAttr("eng_tie", "offsetXY", strip and "0 -170" or "0 -272") -- (the strip: below the name plate and Scoop button, which end at 158 px, and above the centre question row at 245)
    setAttr("eng_tietext", "height", strip and "48" or "84")
    setAttr("eng_tietext", "fontSize", strip and "13" or "18")
    setAttr("eng_tietext", "offsetXY", strip and "-12 -2" or "0 -6")
    setAttr("eng_tiehide", "active", strip and "true" or "false")
  end
  -- (an empty visibility would show the buttons to everyone)
  if #v > 0 then setAttr("eng_tieyes", "visibility", table.concat(v, "|")) setAttr("eng_tieno", "visibility", table.concat(v, "|")) end
  setAttr("eng_tieyes", "active", #v > 0 and "true" or "false")
  setAttr("eng_tieno", "active", #v > 0 and "true" or "false")
  if open then setText("eng_tietext", engineTieWords(t, false)) end
end
-- whether the colour is still to answer the offer
function engineTieWaits(t, c)
  for _, w in ipairs(t.waiting or {}) do if w == c then return true end end
  return false
end
-- the pop-up's words: who can't lose and why, then the offer (and who it waits for), or after a no the count
function engineTieWords(t, mine)
  local who = {}
  for _, l in ipairs(t.locked or {}) do who[#who + 1] = tostring(l.who) .. " " .. table.concat(l.why or {}, " and ") end
  local head = table.concat(who, "; ") .. ": the game may never end."
  local n = tostring(t.toForce or 3)
  if t.status == "declined" then
    return head .. "\n" .. tostring(t.declinedBy or "A player") .. " declined the tie. Rounds without progress: " .. tostring(t.rounds or 0) .. " of " .. n .. "; at " .. n .. " the game is a forced tie."
  end
  local names = t.waitingNames or {}
  return head .. " A tie is offered." .. ((mine or #names == 0) and "" or ("\nWaiting for " .. table.concat(names, ", ") .. "..."))
end
-- the player's Steam ID ("" when TTS gives none), and the seated players' for the start message (the accomplishments)
function engineSteamOf(c)
  local ok, s = pcall(function() return Player[c].steam_id end)
  return ok and s ~= nil and tostring(s) or ""
end
function engineSteamIds(colors)
  local out = {}
  for _, c in ipairs(colors or {}) do out[c] = engineSteamOf(c) end
  return out
end
-- the seated players' Steam names, by colour (the leaderboard's labels; the bridge cleans them)
function engineSteamNames(colors)
  local out = {}
  for _, c in ipairs(colors or {}) do
    local ok, n = pcall(function() return Player[c].steam_name end)
    if ok and n ~= nil and tostring(n) ~= "" then out[c] = tostring(n) end
  end
  return out
end
function onMtgTie(player, value, id)
  local c = player.color
  if id == "eng_tiehide" then
    -- (closed for this player and this offer; the words stay in their chat, and "mtg tie" says them again)
    local t = ENGINE_TIE_LAST
    if t == nil or t.status ~= "declined" then return end
    ENGINE_TIE_HIDDEN.by[c] = true
    player.broadcast("[MTG] " .. engineTieWords(t, false) .. " (Type  mtg tie  to read this again.)", { 1, 0.85, 0.4 })
    engineTieDraw(t, false)
    return
  end
  if (ENGINE_TIE_ASKED or ""):find("|" .. c .. "|", 1, true) == nil then return end
  if id == "eng_tieyes" then engineSend("tieVote", { color = c, accept = true, steam = engineSteamOf(c) })
  elseif id == "eng_tieno" then engineSend("tieVote", { color = c, accept = false, steam = engineSteamOf(c) }) end
end
function onMtgVote(player, value, id)
  local c = player.color
  if id == "eng_voteyes_" .. c then engineSend("rewindVote", { color = c, accept = true })
  elseif id == "eng_voteno_" .. c then engineSend("rewindVote", { color = c, accept = false })
  elseif id == "eng_votego_" .. c then engineSend("rewindGo", { color = c }) end
end
function onMtgBig2(player, value, id) if id == "eng_big2_" .. player.color then cornerPress(player.color, "small") end end
function onMtgBig3(player, value, id) if id == "eng_big3_" .. player.color then cornerPress(player.color, "group") end end

function onMtgStop(player, value, id)
  local g, color = id:match("^eng_stop_(%a+)_(%a+)$")
  if color ~= player.color then return end
  if g == "hold" then engineSend("hold", { color = color, on = true }) return end
  local stops = engineStopsOf(color)
  stops[g] = not stops[g] or nil
  local list = {}
  for k in pairs(engineStops[color]) do list[#list + 1] = k end
  engineSend("stops", { color = color, stops = list })
  engineUpdateCorner(color, enginePrompts[color])
end

-- Settings (2026-10-22): a tab of the window (batch B) listing My effects / My sounds / Table animations / held moves.
engineSoundOff = {}    -- colour -> true: that player asked for no sounds (the table's sounds are shared: the host's switch)
-- M5 step 4 sound picks (docs/m5-effects-design.md section 6, "Plugging in a sound"): nil = silent. A link to an
-- .mp3 (https://...) plays through the table's music player, for everyone; a name plays that trigger effect of the
-- sound object (an AssetBundle whose GM notes are "engine:sounds"). The sounds are on the host's TTS Cloud
-- (docs/sounds.md). Every kind has one since 2026-11-12: that day's upload added counter, knockout, countered,
-- playerhit, bighit, sorcery and their bursts, and the louder death, instant, death_x2..x8 and wipe_x3..x8.
engineSounds = engineSounds or {
  death = "https://steamusercontent-a.akamaihd.net/ugc/9800569858149488327/8971500EFD07C4FD0BD18D68B8B252405017A5A0/",       -- a permanent to the graveyard
  wipe = "https://steamusercontent-a.akamaihd.net/ugc/15817545063740906107/206A0FA5435B601208C14BC12289526592275C05/",        -- 3 or more to graveyards on one board
  damage = "https://steamusercontent-a.akamaihd.net/ugc/18394554027578421591/38584ACB11DF0374F06EF58288CC103E1A7BCB17/",      -- damage to a creature (5 or less); every hit with no playerhit / bighit pick
  exile = "https://steamusercontent-a.akamaihd.net/ugc/15277917318962835347/67E988768501AE61D76EA0B61CE26CBF7B9047F3/",       -- a permanent exiled from the battlefield
  instant = "https://steamusercontent-a.akamaihd.net/ugc/12129289638876188200/E4A383D9F0FD11D33AD0C3231ADBDC76640FB6F4/",     -- an instant resolved (not countered, not abilities, not copies)
  lifegain = "https://steamusercontent-a.akamaihd.net/ugc/14589447832811798852/152589A1C8FC457DF750D1F1DA09974B7D4621DC/",    -- a player's life goes up
  counter = "https://steamusercontent-a.akamaihd.net/ugc/10198555696183163869/22D514A072E215258BFB7BDD0D94438B93234282/",     -- a counter put on a permanent
  knockout = "https://steamusercontent-a.akamaihd.net/ugc/17359985036682352321/876EDEC83B31E9D171B93725698195BD3A60998D/",    -- a player loses or concedes
  countered = "https://steamusercontent-a.akamaihd.net/ugc/16224198548986524439/ECC3E042EBA1BBB7F8ACA675DF0D15CDED64151C/",   -- a spell countered (as the COUNTERED pop-up)
  playerhit = "https://steamusercontent-a.akamaihd.net/ugc/13286146598818442690/A0BF8B16B8001A089539C205ABEA92AD37067A30/",   -- 1 to 5 damage to a player (bursts playerhit_x2..x8)
  bighit = "https://steamusercontent-a.akamaihd.net/ugc/10985637461852960373/895695DAAB6E6CFED9309BB61B579480F0019975/",      -- one hit of more than 5, to a player or a creature (bursts bighit_x2..x8)
  sorcery = "https://steamusercontent-a.akamaihd.net/ugc/17287502999685576865/30550DE1D11406AE8BB4478A926881AD27AC8101/",     -- a sorcery resolved (not countered, not abilities, not copies)
  -- the bursts (docs/sounds.md "Bursts", 2026-11-11): the kind's sound stacked N times, for N or more of it on one board
  -- (FX.burst: the largest at or under the count, up to x8); wipe's plain sound is already its 3+ one, so it has no x2
  bighit_x2 = "https://steamusercontent-a.akamaihd.net/ugc/14501727456834808804/628C139A9EC2F064F0AEBAAEB358CC3F5A40173D/",
  bighit_x3 = "https://steamusercontent-a.akamaihd.net/ugc/14675707134736660256/DE23EECC399113DB5A8A701388F4602430CE862A/",
  bighit_x4 = "https://steamusercontent-a.akamaihd.net/ugc/12947269894393077649/85CCD3DCB33516740ABC987287B3377D5A4056A7/",
  bighit_x6 = "https://steamusercontent-a.akamaihd.net/ugc/10328800220900197571/5E27AF2CFFF991B0299DAE84D956A878410BB649/",
  bighit_x8 = "https://steamusercontent-a.akamaihd.net/ugc/15836800511667477523/58269293AE3E3564573F65363CB2CD69342DEE7C/",
  damage_x2 = "https://steamusercontent-a.akamaihd.net/ugc/15391021997800247402/7C763CA26C8CD97E1034D2CFDA51E12EF92CF4D4/",
  damage_x3 = "https://steamusercontent-a.akamaihd.net/ugc/11994110290441954314/FEC87CC02628F37F7943AD3E2135796B3AEA9410/",
  damage_x4 = "https://steamusercontent-a.akamaihd.net/ugc/13578099046086566174/4E86F9603540AB189BF84E0AD81053317898F17B/",
  damage_x6 = "https://steamusercontent-a.akamaihd.net/ugc/13086995823088759042/AC30C0C5FB2451996CDA7668D3D0260B2A396E85/",
  damage_x8 = "https://steamusercontent-a.akamaihd.net/ugc/15550604889634791289/8440E3ED39B3788D00E0FA66E873F5D698E0D1B6/",
  death_x2 = "https://steamusercontent-a.akamaihd.net/ugc/9883242587509736557/6981B43D6337A0228E5B453184A9B6B4A375C466/",
  death_x3 = "https://steamusercontent-a.akamaihd.net/ugc/10436603059024612911/CCB29073C58A677B180E47CF78A95FEBAECDAF43/",
  death_x4 = "https://steamusercontent-a.akamaihd.net/ugc/9611064040962894146/B332E6D7EDBD65B4A51C597E8A7765AC9A973232/",
  death_x6 = "https://steamusercontent-a.akamaihd.net/ugc/13035548119423571592/E20CCA3DD638DDE3277520B4919AF32372247E4B/",
  death_x8 = "https://steamusercontent-a.akamaihd.net/ugc/11027633385360712386/AE3BDE68AC8603D4E63502B86013A24FE3DA3E66/",
  exile_x2 = "https://steamusercontent-a.akamaihd.net/ugc/10685423988775677223/93E9E99CDF836B7D5DA0B5617E9B87FB9A68EF63/",
  exile_x3 = "https://steamusercontent-a.akamaihd.net/ugc/9798376956180430026/5E3EAAE6998CEFF1B80E4FBC73A9180EEF487C51/",
  exile_x4 = "https://steamusercontent-a.akamaihd.net/ugc/15676129596723056222/2E876EFB1AD5BBC1BC6B73559C841AB957FE7682/",
  exile_x6 = "https://steamusercontent-a.akamaihd.net/ugc/12325136851710697223/AF2DC095D2C8A6286940804E26981F83C2B789BD/",
  exile_x8 = "https://steamusercontent-a.akamaihd.net/ugc/15810681250109920267/AB7833248EB102767DE58D9F8CE062C31BEB51FD/",
  lifegain_x2 = "https://steamusercontent-a.akamaihd.net/ugc/15339424935138826246/1444B69A779AA728EFDF604E0BDAB87C709BDE2D/",
  lifegain_x3 = "https://steamusercontent-a.akamaihd.net/ugc/17719154414524319005/5D58B34080D1067DA20E96974CFE6357539F29A5/",
  lifegain_x4 = "https://steamusercontent-a.akamaihd.net/ugc/18102140899015148787/6CD1962F9508D7E9364D090732B8996563A343B6/",
  lifegain_x6 = "https://steamusercontent-a.akamaihd.net/ugc/13527528297040637011/4C81282CAC5AA2CAD15ECC4B20BA029E9A8B3CB2/",
  lifegain_x8 = "https://steamusercontent-a.akamaihd.net/ugc/14653307058996790132/E8D8FD2B9D8CA49761FDD2729CA52FA035286611/",
  playerhit_x2 = "https://steamusercontent-a.akamaihd.net/ugc/15301479630649839933/C414A6E2C196E53148B30626BE78521D1E00843F/",
  playerhit_x3 = "https://steamusercontent-a.akamaihd.net/ugc/14011261080340369559/79EC7CD4B9480EE39C2AD12564CE9F76C6CF5067/",
  playerhit_x4 = "https://steamusercontent-a.akamaihd.net/ugc/11616489111656235985/EBCE64F9B3D5A01A129CF554713D23F13472BEAC/",
  playerhit_x6 = "https://steamusercontent-a.akamaihd.net/ugc/15803660923802238346/33D1A2940FA8EE1CC7B495703D55F8723ECE0399/",
  playerhit_x8 = "https://steamusercontent-a.akamaihd.net/ugc/9578969410471442226/6AF64F6E1EBAB1724840868E3C869709EB78AD23/",
  wipe_x3 = "https://steamusercontent-a.akamaihd.net/ugc/17918509475140877353/A5A47B70A0BA927059446A66327EDFDC6C2CA13B/",
  wipe_x4 = "https://steamusercontent-a.akamaihd.net/ugc/11527446792693991431/417A49F207E5F1F4E5C5FB1C71B8D476FC83FE4F/",
  wipe_x6 = "https://steamusercontent-a.akamaihd.net/ugc/9953796201784196604/979D6AC4A3B7413143E6C58F9703F0B52403DBDD/",
  wipe_x8 = "https://steamusercontent-a.akamaihd.net/ugc/12689661881266718549/61F509DB71B97DED9C31385ECD35D6A24AC92B15/",
  -- the Treasure sounds (docs/sounds.md "Treasure", 2026-11-13): treasure* are the Sack of Gold clips made by
  -- tools/make-treasure-sounds.js, each link matched to its file by the doc's sha256; treasurespend* are death's own
  -- links (the user's pick: "permanent removal sound for treasure spent")
  treasure = "https://steamusercontent-a.akamaihd.net/ugc/13794614518614591327/CB0C3DB1DE80ED6670AE453526BC661BD65E285B/",   -- Treasure tokens created
  treasurespend = "https://steamusercontent-a.akamaihd.net/ugc/9800569858149488327/8971500EFD07C4FD0BD18D68B8B252405017A5A0/",   -- Treasure tokens leaving the battlefield, sacrificed for mana or not: in place of death (death's clip)
  treasure_x2 = "https://steamusercontent-a.akamaihd.net/ugc/17949130541744455112/65D1E290589FD73EB288EC6907C2FB640ABD6C4C/",
  treasure_x3 = "https://steamusercontent-a.akamaihd.net/ugc/11666964080657862260/B487C1E5D6DE6F6A9975B6989531CE7F4A4825A7/",
  treasure_x4 = "https://steamusercontent-a.akamaihd.net/ugc/17660563052074390177/0A4C0DD264A4887F57D1B38252B9F487E82AC155/",
  treasure_x6 = "https://steamusercontent-a.akamaihd.net/ugc/16507546084760307611/BF94A7AF7BB947FBB9205880D3CC7A8C6B1BE7FD/",
  treasure_x8 = "https://steamusercontent-a.akamaihd.net/ugc/17585473593631833822/0F6C1788B92B63F4A55DF8342B807AA8276AA49C/",
  treasurespend_x2 = "https://steamusercontent-a.akamaihd.net/ugc/9883242587509736557/6981B43D6337A0228E5B453184A9B6B4A375C466/",
  treasurespend_x3 = "https://steamusercontent-a.akamaihd.net/ugc/10436603059024612911/CCB29073C58A677B180E47CF78A95FEBAECDAF43/",
  treasurespend_x4 = "https://steamusercontent-a.akamaihd.net/ugc/9611064040962894146/B332E6D7EDBD65B4A51C597E8A7765AC9A973232/",
  treasurespend_x6 = "https://steamusercontent-a.akamaihd.net/ugc/13035548119423571592/E20CCA3DD638DDE3277520B4919AF32372247E4B/",
  treasurespend_x8 = "https://steamusercontent-a.akamaihd.net/ugc/11027633385360712386/AE3BDE68AC8603D4E63502B86013A24FE3DA3E66/",
}
-- each clip's length in seconds, where it isn't 2 (docs/sounds.md: every clip is padded to at least 2 s; a clip is
-- paused just before its length runs out, engineSoundPlay)
engineSoundLen = engineSoundLen or { exile_x6 = 2.04, exile_x8 = 2.25, lifegain_x8 = 2.25, bighit_x8 = 2.2, sorcery = 2.4, treasure = 2.2, treasure_x2 = 2.2, treasure_x3 = 2.5, treasure_x4 = 2.5, treasure_x6 = 2.7, treasure_x8 = 3.0 }
-- the sound kinds, most important first: one sound per board, the first of these on it that has a pick
engineSoundKinds = { "knockout", "wipe", "bighit", "death", "exile", "countered", "playerhit", "damage", "lifegain", "treasure", "treasurespend", "sorcery", "instant", "counter" }
engineSoundsMuted = false -- the host's switch for the whole table
-- the three pictures of the table effects (links from TTS's Cloud Manager); nil = a coloured "●" stands in
engineFxArt = engineFxArt or { burst = nil, smoke = nil, ring = nil }
-- the effect and sound AssetBundles (M5 step 4, docs/m5-assetbundle-build.md): their links (TTS Cloud Manager). With
-- a link and no such object on the table, a game's first board spawns them once, parked under the table (fx: the
-- pool of rigs, GM notes "engine:fx"; sounds: one object, "engine:sounds"); they then stay in the save. nil or "" =
-- nothing spawned (rigs or a sound object already in the save are still used); with none, the effects are today's.
-- bolt: the bolt bundle (rigs "engine:bolt"). fx is mtg-fx3.unity3d and bolt mtg-bolt2.unity3d (2026-11-14); sounds is
-- mtg-sounds.unity3d rebuilt for the louder links, uploaded 2026-11-17 as mtg-sounds2.unity3d (docs/fx-research/SOUNDS.md);
-- each link matched to its file by sha256. The sounds play only with engineSoundRoute "bundle".
engineFxBundle = engineFxBundle or { fx = "https://steamusercontent-a.akamaihd.net/ugc/15666370258971028614/C9FF06D0A10B0C170C2B49122C0423FE29D35D3B/", sounds = "https://steamusercontent-a.akamaihd.net/ugc/15114084856576246659/1C0EF7B107C80CB8AC97411FC266B54E33CF8B1B/", bolt = "https://steamusercontent-a.akamaihd.net/ugc/16460449626220746289/901D08363F140757CCAB54BA2D10909F2546D622/" }
-- The particle effects (docs/particle-fx-spec.md), "mtg fx on|low|off" (the host's, saved with the game): on, all of
-- them; low, a wipe's wave without its cards' own deaths, and no bolts; off, no rig effect at all, the table as it was
-- without the bundle (sounds, slots and flashes stay). engineFxTint: the host's flag for the live tint check (a
-- neutral effect tinted by setColorTint instead of the baked colours); engineFxBoltMove: the bolt's fallback should
-- the bundle's animation not play (Lua moves the rig).
engineFxMode = engineFxMode or "on"
engineFxTint = engineFxTint or false
engineFxBoltMove = engineFxBoltMove or false
-- engineSoundRoute: how a link's sound is played. "music" (the default): the table's music player (route A, heard by
-- everyone, docs/m5-effects-design.md section 6). "bundle": the sound object's trigger effect named as its key (route
-- B, the mtg-sounds bundle, engineFxBundle.sounds; the same clips without the music player's padding), the link only
-- when there is no sound object or no effect of that name. The host's flag for the two-client check 3
-- (docs/m5-assetbundle-build.md section 8): the default changes once other players are known to hear route B.
engineSoundRoute = engineSoundRoute or "music"
function engineSetFxMode(mode, by)
  if mode ~= "on" and mode ~= "low" and mode ~= "off" then return false end
  engineFxMode = mode
  broadcastToAll("[MTG] Table particle effects: " .. mode .. (by and (" (" .. by .. ")") or "") .. ".", {1, 0.85, 0.4})
  return true
end
-- "mtg sounds on/off" and Settings → My sounds: the host mutes the table; anyone else is told it's shared
function engineSetSounds(player, on)
  if player.host then
    engineSoundOff[player.color] = (not on) or nil
    engineSoundsMuted = not on
    broadcastToAll("[MTG] Table sounds " .. (on and "on" or "off") .. " (" .. tostring(player.steam_name) .. ").", {1, 0.85, 0.4})
  else
    player.broadcast("[MTG] Table sounds are shared: ask the host, or turn down Music / Effects in TTS's settings.", {1, 0.85, 0.4})
  end
  if panelReady then updatePanel(player.color) end
end
function onMtgSettings(player, value, id)
  if player.color ~= idColor(id) then return end
  engineOpenTab(player.color, "settings")
end
function onMtgSnd(player, value, id)
  if player.color ~= idColor(id) then return end
  engineSetSounds(player, engineSoundsMuted) -- (the switch is the table's: muted now means turn them on)
end
-- Effects (each player, 2026-10-22): that player's own screen effects: the VICTORY / DEFEAT / "IS OUT" banners, the
-- turn banner, the stack pop-up and (step 4) the table effects' panels on their screen. Players who want the plain
-- TTS table turn them off; others keep the Arena look.
function onMtgFx(player, value, id)
  if player.color ~= idColor(id) then return end
  engineEffectsOff[player.color] = not engineEffectsOff[player.color] or nil
  if enginePopRefresh ~= nil then enginePopRefresh() end
  updatePanel(player.color)
end
-- Table animations (the host, 2026-10-22): the attack lunge, mills turning over on their way to the graveyard and the
-- graveyard flash when creatures die. These move or light real objects, which every player sees, so one switch
-- for the table. The target / attack / block lines stay (they say what is attacking and targeting what).
engineAnimOff = false
function engineSetAnimations(on, by)
  engineAnimOff = not on
  broadcastToAll("[MTG] Table animations " .. (on and "on" or "off") .. (by and (" (" .. by .. ")") or "") .. ".", {1, 0.85, 0.4})
  for _, c in ipairs(getSeatedPlayers()) do if panelReady then updatePanel(c) end end
end
function onMtgAnim(player, value, id)
  if player.color ~= idColor(id) or not player.host then return end
  engineSetAnimations(engineAnimOff, player.steam_name)
end
function onMtgPace(player, value, id)
  if player.color ~= idColor(id) then return end
  engineAutoPace[player.color] = not engineAutoOn(player.color)
  updatePanel(player.color)
  if engineAutoOn(player.color) then
    local color = player.color
    Wait.time(function() if engineAutoOn(color) then engineReleasePending(color, "all") end end, AUTO_PACE_DELAY)
  end
end

function onMtgBrowse(player, value, id)
  if player.color ~= idColor(id) then return end
  engineOpenTab(player.color, "browse")
end

-- The window's tabs (docs/engine-ui-spec.md 3): "choices" (the open question's answers), or a side tab over them,
-- engineBrowse[color] = "browse" (graveyards and exile), "undo" (restore points) or "settings". A side tab opens the
-- window if it was shut ("browse" in engineShown); clicking the open side tab goes back to what was there before (the
-- answers if they were open, else the window shuts). Choices opens the answers pinned, or shuts a pinned window.
function engineOpenTab(color, tab)
  local was = engineBrowse[color]
  engineFilter[color] = nil
  if tab == "choices" then
    if was == nil then engineShown[color] = not engineShown[color] and "pin" or nil else engineShown[color] = "pin" end
    engineBrowse[color] = nil
  elseif was == tab then
    engineBrowse[color] = nil
    if engineShown[color] == "browse" then engineShown[color] = nil end
  else
    engineBrowse[color] = tab
    engineShown[color] = engineShown[color] or "browse"
  end
  if panelReady then setText("eng_search_" .. color, "") end
  updatePanel(color)
  updateOptions(color)
end

-- Keeps an open graveyard/exile list current as cards come and go.
function engineRefreshBrowse()
  if not panelReady then return end
  for c in pairs(engineBrowse) do updateOptions(c) end
end

function onMtgSearch(player, value, id)
  if player.color ~= idColor(id) then return end
  if engineFixHandNote ~= nil and engineFixHandNote(player.color, value) then return end -- (the box is a fix note then)
  -- (what the box shows now: setText skips a value its cache already holds, so the next question's clearing "" was
  -- skipped and the box kept "Serra" over an unfiltered list, Mairsil hand test #13 2026-11-18)
  uiCache["eng_search_" .. player.color] = tostring(value or "")
  engineFilter[player.color] = value
  updateOptions(player.color)
end

-- Older button ids, still used by the automated tests: "o|Color|i", "confirm|Color", "cancel|Color", "n|Color|n".
function onMtgClick(player, value, id)
  local kind, color, arg = id:match("^(%a+)|(%a+)|?(.*)$")
  if kind == nil or player.color ~= color then return end
  if kind == "o" or kind == "n" then pick(color, tonumber(arg))
  elseif kind == "confirm" then confirm(color)
  elseif kind == "cancel" then engineAnswer(color, { "__cancel" })
  elseif kind == "toggle" then engineOpenTab(color, "choices") end
end

function engineOnPrompt(m)
  -- library searches carry each card's details once (like the board): merge them, then fill in the slim entries
  for id, st in pairs(m.cards or {}) do engineStoreStatic(id, st) end
  m.cards = nil
  for _, c in ipairs(m.librarySearch or {}) do
    if c.s ~= nil then
      for k, v in pairs(engineStatic[c.id] or {}) do if c[k] == nil then c[k] = v end end
      c.s = nil
    end
  end
  if m.promptId == nil then enginePrompts[m.color] = nil else enginePrompts[m.color] = m end
  if engineFixAside ~= nil then pcall(engineFixAside) end
  -- the cards anyone's open question names (targets, attackers to block, cards to choose, planeswalkers) are clickable
  -- now; the ones no longer named lock again if they are not their owner's to move (see engineClickable)
  local wasClickable = engineClickable
  engineClickable = {}
  for _, q in pairs(enginePrompts) do
    for _, o in ipairs(q.options or {}) do
      for id in (tostring(o.id or "") .. "|" .. tostring(o.cardId or "")):gmatch("engine%-card%-%d+") do engineClickable[id] = true end
    end
  end
  for id in pairs(engineClickable) do
    local o = engineObjs[id]
    if not wasClickable[id] and o ~= nil and not o.isDestroyed() and o.getLock() then o.setLock(false) end
  end
  for id in pairs(wasClickable) do
    local o, meta = engineObjs[id], engineMeta[id]
    -- (never a hand card: a locked card drops out of its hand zone and shows to everyone until the next redraw, the hands
    -- of those who had answered Nicol Bolas's "each opponent discards" lay open until the last one did, game 2026-11-01)
    local inHand = meta ~= nil and (meta.zone == "hand" or meta.hand2)
    if not engineClickable[id] and o ~= nil and not o.isDestroyed() and not isFree(meta) and not inHand then o.setLock(true) end
  end
  engineChoosable = engineChoosable or {}
  engineChoosable[m.color] = nil
  if m.promptId ~= nil and m.pileChoices ~= nil then
    engineChoosable[m.color] = {}
    for _, cid in ipairs(m.pileChoices) do engineChoosable[m.color][cid] = true end
  end
  local search = m.promptId ~= nil and m.librarySearch or nil
  if (engineSearch or {})[m.color] ~= search then
    engineSearch = engineSearch or {}
    engineSearch[m.color] = search
    if lastTable ~= nil then Wait.frames(function() if lastTable ~= nil then engineRender(lastTable) end end, 1) end
  end
  -- a question closes (answered elsewhere, withdrawn) or a new one opens: see engineEnterPrompt / engineExitPrompt
  if m.promptId == nil then engineExitPrompt(m.color)
  else
    engineSelected[m.color] = nil engineFilter[m.color] = nil
    -- (a question that comes with picks already made, the bridge's "on": the team's joint block pre-fills the
    -- defender's own current blocks)
    for i, o in ipairs(m.options or {}) do
      if o.on == true then engineSelected[m.color] = engineSelected[m.color] or {} engineSelected[m.color][i] = true end
    end
    engineEnterPrompt(m.color, m)
  end
  -- The panel opens by itself only for questions the table can't answer (not priority, paying, combat, targets,
  -- cards on the table, the card row, two-button questions in the corner) and closes again once the next question
  -- is one of those, or the question is gone. A panel the player opened (the Choices tab) stays open.
  if engineShown[m.color] ~= "pin" and engineShown[m.color] ~= "browse" then
    local handled = true
    if m.promptId ~= nil then
      local kind = enginePromptKind and enginePromptKind(m)
      -- (the corner's second button only shows End turn / Resolve / No / Mulligan: "Tap X for which mana?" with two
      -- colours needs the panel)
      local opts = m.options or {}
      local small = { __endturn = true, __resolve = true, no = true, mull = true }
      -- the card row (engineRowUpdate) fits ROW_MAX pictures and ROW_BTNS buttons: anything bigger needs the panel (a
      -- 352-way "choose a creature type" with its card's picture showed nowhere, 2026-10-22 review); a library search
      -- is picked from the panel's list (or right-click Search), as Arena opens a search window
      local pictures = 0
      for _, o in ipairs(opts) do if o.img ~= nil then pictures = pictures + 1 end end
      local fits = #opts <= (m.mode == "multi" and ROW_BTNS - 1 or ROW_BTNS)
      -- (a question whose cards are pictures, not on the table, that the row can't hold is answered in the panel: Kenrith's
      -- "target creature card from a graveyard" with 8 showed nowhere, hp-07 #41 2026-10-27)
      handled = (kind ~= nil and m.librarySearch == nil and engineAnswerPlace(m) ~= "panel")
        or (m.mode == "single" and (#opts <= 1 or (#opts == 2 and small[tostring(opts[2].id)])))
        or m.mode == "number"
        or (pictures > 0 and pictures <= ROW_MAX and #opts - pictures <= ROW_BTNS - 1)
        or (pictures == 0 and #opts > 0 and fits and (m.show ~= nil or ROW_BUTTON_KINDS[describePrompt(m).kind] ~= nil))
    end
    -- (the team's joint block opens the panel: its title, the team's block line by line, Agree)
    if m.promptId ~= nil and m.joint ~= nil then handled = false end
    engineShown[m.color] = (not handled) and "ask" or nil
  end
  if m.promptId ~= nil and describePrompt(m).kind ~= "priority" and engineBrowse[m.color] then
    engineBrowse[m.color] = nil
    if engineShown[m.color] == "browse" then engineShown[m.color] = nil end
    if panelReady then updatePanel(m.color) end
  end
  if panelReady then setText("eng_search_" .. m.color, "") end
  -- (once in ~60 games TTS raised "Value cannot be null, key" right after a question arrived: catch it and say where)
  local ok, err = pcall(engineRenderPanels, m.color)
  if not ok then print("[engine] panel error (" .. tostring(m.color) .. ", " .. tostring(m.title) .. "): " .. tostring(err)) end
  if enginePhase2Prompt ~= nil then
    ok, err = pcall(enginePhase2Prompt, m.color)
    if not ok then print("[engine] glow/menu error (" .. tostring(m.color) .. ", " .. tostring(m.title) .. "): " .. tostring(err)) end
  end
  if enginePlayableGlow ~= nil then
    ok, err = pcall(enginePlayableGlow, m.color)
    if not ok then print("[engine] playable glow error: " .. tostring(err)) end
  end
end

-- ───────── playing by hand (SPEC §10a) ─────────
-- Players drag their own cards like on a normal table; each move is a request to the engine, which accepts it
-- (the card stays) or refuses it (the card snaps back with a reason). Opponents' cards can be looked at only.
local function isEngineCard(o) return o ~= nil and tostring(o.getGMNotes()):find("^engine:") ~= nil end
local function engineIdOf(o) return (tostring(o.getGMNotes()):gsub("^engine:", "")) end

local toldAt = {}
-- always: said even when the same words were said in the last 3 s (a confirmation: "Now click the attacker to block."
-- for a second blocker within 3 s said nothing, so the block looked ignored, combat clarity 2026-11-09)
local function tell(color, text, always)
  local key = color .. text
  if not always and toldAt[key] and os.clock() - toldAt[key] < 3 then return end
  toldAt[key] = os.clock()
  engineTableLog(color, "told: " .. text)
  if Player[color] ~= nil and Player[color].seated then broadcastToColor("[MTG] " .. text, color, {1, 0.65, 0.2}) end
end
engineTell = tell -- (for code above this point)

local function insideZone(zoneObj, pos)
  if zoneObj == nil then return false end
  local l = zoneObj.positionToLocal(pos)
  return math.abs(l.x) <= 0.5 and math.abs(l.z) <= 0.5
end

-- Which of the player's own areas a position is in.
local function dropArea(color, pos)
  local d = data[color]
  if d == nil then return "elsewhere" end
  if insideZone(d.graveyard, pos) then return "graveyard" end
  if insideZone(d.libraryZone, pos) then return "library" end
  if insideZone(d.playmat, pos) then return "battlefield" end
  local exile = engineExileSpot(d)
  if (pos.x - exile.x) ^ 2 + (pos.z - exile.z) ^ 2 < 2.5 then return "exile" end
  for _, guid in ipairs(TAX_LABELS[color] or {}) do
    local a = getObjectFromGUID(guid)
    if a ~= nil then
      local p = a.getPosition()
      if (pos.x - p.x) ^ 2 + (pos.z - p.z) ^ 2 < 2.25 then return "command" end
    end
  end
  return "elsewhere"
end

-- Whose card an object is: an engine card's player, an engine pile's ("library:Blue"), or for any other card or deck the
-- player whose mat, piles or command zone it lies in. nil: nobody's (the middle of the table, a token bag).
function engineSeatOf(o)
  if o == nil then return nil end
  if isEngineCard(o) then
    local id = engineIdOf(o)
    return (engineMeta[id] or {}).color or id:match("^%a+:(%a+)$")
  end
  for c in pairs(data or {}) do
    if Player[c] ~= nil and dropArea(c, o.getPosition()) ~= "elsewhere" then return c end
  end
  return nil
end

-- Who may touch which card (docs/next-features-2026-11-09.md item 1). The rule follows the game, not engine mode:
-- - no engine game on the table (engine mode off, or on before the first Start, or after New game cleared the last
--   one): anyone moves any card, as on the table without the engine (setting up seats, a deck for an empty AI seat);
-- - a game being played: your own cards, as the engine allows (below);
-- - a game over, its board still lying there until New game: nobody touches another player's cards, engine cards or
--   not, not even a click; your own only to pick up and flip as in the game.
function onPlayerAction(player, action, targets)
  if not ENGINE_MODE or lastTable == nil then return true end
  if lastTable.gameOver then
    for _, o in ipairs(targets or {}) do
      local seat = engineSeatOf(o)
      if seat ~= nil and seat ~= player.color then
        tell(player.color, "The game is over: those are " .. engineNameOf(seat) .. "'s cards.")
        return false
      end
    end
  end
  if action == Player.Action.Select then return true end
  for _, o in ipairs(targets or {}) do
    if isEngineCard(o) then
      local meta = engineMeta[engineIdOf(o)] or {}
      local mine = meta.color == player.color
      local movable = mine and (meta.zone == "hand" or meta.zone == "battlefield" or meta.zone == "command" or meta.zone == "playable")
      -- (in your hand too: a double-faced card's back is its other face, so you can read both sides)
      if action == Player.Action.FlipOver and mine and (meta.zone == "battlefield" or meta.zone == "command" or meta.zone == "hand") then
        -- flipping is only for looking (e.g. the back of a double-faced card); the engine's card is unchanged
        local id = engineIdOf(o)
        engineFlipped[id] = not engineFlipped[id] or nil
        -- (a permanent turned over to read turns back by itself: Neo Exdeath, 9/3, lay on its 3/3 front face with its badge
        -- on the side down, and the player took it for the card's real size, 2026-12-05)
        if engineFlipped[id] and meta.zone == "battlefield" then
          local stamp = os.clock()
          engineFlipAt[id] = stamp
          Wait.time(function()
            if engineFlipped[id] and engineFlipAt[id] == stamp and (engineMeta[id] or {}).zone == "battlefield" then
              engineFlipped[id] = nil
              if lastTable ~= nil then engineRender(lastTable) end
            end
          end, ENGINE_LOOK_TIME)
        end
        return true
      end
      -- (another player's card the open question offers, clicked: the click answers it, and its pick-up half is refused
      -- without a word; it printed "You can only touch your own cards." beside the answer, Mairsil hand test #3. One click
      -- is a select then a pick-up: the select answered the question (cardClickAt, firstClick) and the pick-up arrives
      -- with the question gone, so "offered" is the card still glowing or the one that click just acted on.)
      local offered = not mine and action == Player.Action.PickUp and ((engineGlowing[player.color] ~= nil and engineGlowing[player.color][o] == true)
        or (cardClickAt ~= nil and (cardClickAt[o.getGUID()] or -1) > os.clock() - 0.4))
      if offered then return false end
      if action ~= Player.Action.PickUp or not movable then
        tell(player.color, mine and "The engine handles that (rotate, copy and delete are off; you can flip cards on your battlefield to look at them)."
          or "You can only touch your own cards.")
        return false
      end
    end
  end
  return true
end

local function snapBack()
  if lastTable ~= nil then engineRender(lastTable) end
end

local function request(color, kind, id, obj, side)
  engineHeld[id] = os.clock()
  engineActedAt[color] = os.clock()
  engineSend("intent", { color = color, kind = kind, id = id, side = side })
end
-- The side of a two-faced card its object shows (docs/card-other-side-spec.md): 1 the engine's face, 2 its other face,
-- in state 2 (a hand card) or turned over (a card on its own shows its other face on its back, but in a hand); nil for a
-- card with one face. The bridge plays that side's way.
function engineShownSide(obj, id)
  if obj == nil or obj.isDestroyed() then return nil end
  local side
  if obj.getStateId() == -1 then
    -- (one state: a two-faced card whose back is its other face, engineWantsStates; turned over it shows that face)
    local st = engineStatic[id]
    if st == nil or st.o2 == nil or (obj.getCustomObject() or {}).back ~= st.o2 then return nil end
    side = 1
  else side = obj.getStateId() == 2 and 2 or 1 end
  if engineFlipped[id] then side = 3 - side end
  return side
end

function onObjectDrop(color, obj)
  if not (ENGINE_MODE and lastTable ~= nil and isEngineCard(obj)) then return end
  local id = engineIdOf(obj)
  local meta = engineMeta[id]
  if meta == nil or meta.color ~= color then return Wait.frames(snapBack, 2) end
  Wait.frames(function()
    if obj == nil or obj.isDestroyed() then return end
    if meta.zone == "hand" and isInHand(obj, color, meta.hand2 and 2 or 1) then return end -- just rearranged inside the hand (or a controlled player's, its second one)
    if meta.zone == "playable" and isInHand(obj, color, 2) then return end -- (a private playable card, moved in its zone)
    local area = dropArea(color, obj.getPosition())
    -- (the playable row lies on the mat: a card picked up and put down near its spot goes back, it isn't played)
    local home = enginePlanned[id]
    if meta.zone == "playable" and home ~= nil then
      local p = obj.getPosition()
      if (p.x - home.x) ^ 2 + (p.z - home.z) ^ 2 < 1.8 ^ 2 then return snapBack() end
    end
    if (meta.zone == "hand" or meta.zone == "command" or meta.zone == "playable") and area == "battlefield" then
      local real = id:match("^cast:%a+:(.+)$") or id -- (a stand-in for another player's hand card: engineCastId)
      engineManual[real] = onTable(obj.getPosition())
      engineManualPlay[real] = true -- (held there while it is cast; a land then goes to the mana box, layoutRow)
      request(color, "play", real, obj, engineShownSide(obj, id))
    elseif meta.zone == "hand" and area == "graveyard" then
      request(color, "discard", id, obj)
    elseif meta.zone == "hand" and area == "library" then
      request(color, "bottom", id, obj)
    elseif meta.zone == "battlefield" and area == "graveyard" then
      request(color, "sacrifice", id, obj) -- accepted only when the engine is asking you to sacrifice it
    elseif meta.zone == "battlefield" and area == "battlefield" and engineEquipTarget(color, id, obj) ~= nil then
      -- equipment dropped onto one of your creatures: equip it there (Arena's gesture, playtest 2026-10-26)
      local to = engineEquipTarget(color, id, obj)
      engineTableLog(color, "attach " .. tostring((engineStatic[id] or {}).n) .. " to " .. tostring((engineStatic[to] or {}).n))
      engineSend("intent", { color = color, kind = "attach", id = id, to = to })
      snapBack()
    elseif meta.zone == "battlefield" and area == "battlefield" then
      engineManual[id] = onTable(obj.getPosition()) -- rearranging your own permanents
      obj.setLock(false)
    elseif meta.zone == "command" and area == "command" then
      return
    else
      if area ~= "elsewhere" and area ~= meta.zone then tell(color, "The engine moves cards there itself (it isn't a legal move right now).") end
      snapBack()
    end
  end, 2)
end

-- Your creature an equipment card was dropped onto (nil when it isn't equipment, or nothing of yours is under it)
function engineEquipTarget(color, id, obj)
  local st = engineStatic[id] or {}
  if not tostring(st.tl or ""):find("Equipment") then return nil end
  local p, best, bestD = obj.getPosition(), nil, 1.6
  for other, meta in pairs(engineMeta) do
    local o, ost = engineObjs[other], engineStatic[other] or {}
    if other ~= id and meta.color == color and meta.zone == "battlefield" and o ~= nil and not o.isDestroyed() then
      local isCreature = false
      for _, t in ipairs(ost.ty or {}) do if t == "Creature" then isCreature = true end end
      local q = o.getPosition()
      local d = math.sqrt((p.x - q.x) ^ 2 + (p.z - q.z) ^ 2)
      if isCreature and d < bestD then best, bestD = other, d end
    end
  end
  return best
end
function engineRefused(m)
  if m.id ~= nil then
    engineHeld[m.id] = nil
    local meta = engineMeta[m.id]
    if meta and meta.zone ~= "battlefield" then engineManual[m.id] = nil engineManualPlay[m.id] = nil end
  end
  snapBack()
end

-- ───────── table log (2026-10-24) ─────────
-- What the table does that the engine never hears about (held draws and their release, what a player is told, cards
-- slid back), sent to the bridge every 2 s; it writes tmp/table-log.log beside what the table sent the engine.
engineTLog = {}
function engineTableLog(color, text)
  engineTLog[#engineTLog + 1] = os.date("%H:%M:%S", os.time()) .. " " .. tostring(color or "-") .. " " .. tostring(text)
  if #engineTLog > 200 then table.remove(engineTLog, 1) end
end
Wait.time(function()
  if #engineTLog > 0 and engineSend ~= nil and ENGINE_MODE then
    local lines = table.concat(engineTLog, "\n")
    engineTLog = {}
    engineSend("tlog", { lines = lines })
  end
end, 2, -1)

-- ───────── counter watcher (2026-12-12) ─────────
-- The original table's counters (life counters, commander-damage trackers, command zones' tax labels) showed as giant
-- glowing numbers on one player's screen, 2026-10-31 (a guest) and 2026-12-12 (the host), and no code was found that
-- resizes them. Every ENGINE_WATCH.every s in engine mode each one's size, tilt and its buttons' sizes are compared with
-- how it first looked this load. A change goes to the table log (tmp/table-log.log, "counter watch": what changed,
-- from what, where the object is), at most once a `quiet` s per object, and is put back (its scale, each button's
-- scale; not its tilt). Where it moves (Standard puts the trackers under the table) isn't watched, nor its buttons'
-- font sizes (the life counter's own script changes those).
-- Silence is only evidence while the watcher runs, so (2026-12-13) the first check after a game starts logs one line,
-- "counter watch: watching N counters (...)", N the ones it has a first look of, each kind counted and what it could
-- not watch named; a check that fails logs "counter watch: failed: ..." (once a load). A game with neither line in the
-- table log had no watcher. "mtg counters" (the host) logs and says how each one looks now (engineCountersChat).
ENGINE_WATCH = { every = 5, quiet = 60, armed = false, failSaid = false,
  KINDS = { { "life", "life counters" }, { "tax", "commander tax labels" }, { "cmd", "commander damage trackers" } } }
engineWatchBase, engineWatchSaid = {}, {}
-- an angle as whole degrees in -180..180 (359.99999 and 0.00001 are both 0: TTS reports a level piece either way)
function ENGINE_WATCH.deg(a) return math.floor(((tonumber(a) or 0) + 180) % 360 - 180 + 0.5) end
-- every watched counter: { g = its GUID, what = its words, kind = "life" | "tax" | "cmd" }, in the order of `what`
function engineWatchList()
  local out = {}
  for c, g in pairs(TABLE_PROFILE.life or {}) do out[#out + 1] = { g = g, kind = "life", what = "life counter " .. tostring(c) } end
  for c, list in pairs(TABLE_PROFILE.tax or {}) do
    for i, g in ipairs(list) do out[#out + 1] = { g = g, kind = "tax", what = "commander tax " .. tostring(c) .. " " .. i } end
  end
  for c, row in pairs(TABLE_PROFILE.cmdDamage or {}) do
    for from, g in pairs(row) do out[#out + 1] = { g = g, kind = "cmd", what = "commander damage " .. tostring(c) .. " from " .. tostring(from) } end
  end
  table.sort(out, function(a, b) return a.what < b.what end)
  return out
end
-- how object o looks: { s = its scale, tilt = its x and z turn, b = its buttons' distinct scales, n = how many buttons,
-- each = each button's scale in order, font = its buttons' distinct font sizes (said, not compared), key = scale, tilt
-- and b as one text }
function engineWatchLook(o)
  local s, r = o.getScale(), o.getRotation()
  local look = { s = { s.x, s.y, s.z }, b = {}, n = 0, each = {}, font = {} }
  local seen, fonts = {}, {}
  for _, b in ipairs(o.getButtons() or {}) do
    look.n = look.n + 1
    local bs = b.scale or {}
    local v = { bs.x or bs[1] or 1, bs.y or bs[2] or 1, bs.z or bs[3] or 1 }
    look.each[look.n] = v
    local k = string.format("%.3f/%.3f/%.3f", v[1], v[2], v[3])
    if not seen[k] then seen[k] = true look.b[#look.b + 1] = k end
    local f = tostring(b.font_size or "?")
    if not fonts[f] then fonts[f] = true look.font[#look.font + 1] = f end
  end
  table.sort(look.b)
  table.sort(look.font)
  look.tilt = string.format("%d %d", ENGINE_WATCH.deg(r.x), ENGINE_WATCH.deg(r.z))
  look.key = string.format("scale %.3f,%.3f,%.3f tilt %s buttons %s", s.x, s.y, s.z, look.tilt, table.concat(look.b, " "))
  return look
end
function engineWatchCheck()
  if ENGINE_MODE ~= true then return end
  local list = engineWatchList()
  for _, w in ipairs(list) do
    local o = getObjectFromGUID(w.g)
    if o ~= nil then
      local look = engineWatchLook(o)
      local base = engineWatchBase[w.g]
      -- (its first look is taken once it has buttons: a counter seen before its script built them isn't a change)
      if base == nil or base.n == 0 then
        engineWatchBase[w.g] = look
      elseif look.n > 0 and base.key ~= look.key then -- (none at all: being rebuilt, not grown)
        if (engineWatchSaid[w.g] or -1e9) + ENGINE_WATCH.quiet <= os.clock() then
          engineWatchSaid[w.g] = os.clock()
          local p = o.getPosition()
          engineTableLog("-", string.format("counter watch: %s (%s) changed: %s, was %s; at %.1f,%.1f,%.1f",
            w.what, w.g, look.key, base.key, p.x, p.y, p.z))
        end
        local bs = base.s
        if math.abs(look.s[1] - bs[1]) > 0.001 or math.abs(look.s[2] - bs[2]) > 0.001 or math.abs(look.s[3] - bs[3]) > 0.001 then
          o.setScale({ bs[1], bs[2], bs[3] })
        end
        -- (each button back to its size, while it has as many buttons as it had: a script that rebuilt them differently
        -- is only logged)
        if look.n == base.n then
          for i, v in ipairs(base.each) do
            local now = look.each[i]
            if now and (math.abs(now[1] - v[1]) > 0.001 or math.abs(now[2] - v[2]) > 0.001 or math.abs(now[3] - v[3]) > 0.001) then
              pcall(function() o.editButton({ index = i - 1, scale = { v[1], v[2], v[3] } }) end)
            end
          end
        end
      end
    end
  end
  if ENGINE_WATCH.armed then
    ENGINE_WATCH.armed = false
    engineTableLog("-", ENGINE_WATCH.said(list))
  end
end
-- the line after a game starts: "counter watch: watching N counters (life counters 4 of 4, ...)", N those with a first
-- look; a kind the table has none of, a counter not on the table and one with no buttons yet are named
function ENGINE_WATCH.said(list)
  local n, parts, missing, bare = 0, {}, {}, {}
  for _, k in ipairs(ENGINE_WATCH.KINDS) do
    local have, of = 0, 0
    for _, w in ipairs(list) do
      if w.kind == k[1] then
        of = of + 1
        local base = engineWatchBase[w.g]
        if getObjectFromGUID(w.g) == nil then missing[#missing + 1] = w.what .. " (" .. w.g .. ")"
        elseif base ~= nil and base.n > 0 then have = have + 1
        else bare[#bare + 1] = w.what .. " (" .. w.g .. ")" end
      end
    end
    n = n + have
    parts[#parts + 1] = of == 0 and ("no " .. k[2] .. " on this table") or (k[2] .. " " .. have .. " of " .. of)
  end
  return "counter watch: watching " .. n .. " counters (" .. table.concat(parts, ", ") .. ")"
    .. (#missing > 0 and ("; not on the table: " .. table.concat(missing, ", ")) or "")
    .. (#bare > 0 and ("; no buttons yet: " .. table.concat(bare, ", ")) or "")
end
Wait.time(function()
  local ok, err = pcall(engineWatchCheck)
  if not ok and not ENGINE_WATCH.failSaid then
    ENGINE_WATCH.failSaid = true
    engineTableLog("-", "counter watch: failed: " .. tostring(err))
  end
end, ENGINE_WATCH.every, -1)
-- "mtg counters" (the host): each watched counter as it is now, to the table log and the host's chat, beside how it
-- first looked: for checking while the giant numbers are on someone's screen
function engineCountersChat(cmd, pl, isHost)
  if cmd ~= "counters" then return false end
  if not isHost then
    pl.broadcast("[MTG] Only the host can list the counters (mtg counters writes them to the table log).", { 1, 0.65, 0.2 })
    return true
  end
  local lines = {}
  for _, w in ipairs(engineWatchList()) do
    local o = getObjectFromGUID(w.g)
    local line = nil -- (a for-in body: TTS reads a bare local as the looped table, test_moonsharp_loop_locals)
    if o == nil then line = w.what .. " (" .. w.g .. "): not on the table"
    else
      local look, base = engineWatchLook(o), engineWatchBase[w.g]
      line = string.format("%s (%s): %s, %d buttons, font %s", w.what, w.g, look.key, look.n, look.n > 0 and table.concat(look.font, "/") or "-")
        .. ((base == nil or base.n == 0) and "; no first look yet" or (base.key == look.key and "; as first seen" or ("; first seen " .. base.key)))
    end
    lines[#lines + 1] = line
    engineTableLog(pl.color, "counter watch: now " .. line)
  end
  if #lines == 0 then lines[1] = "this table has no life counters, tax labels or commander damage trackers" end
  pl.print("[MTG] Counters (also in the table log):\n" .. table.concat(lines, "\n"), { 0.8, 0.8, 0.8 })
  return true
end

-- Flick containment (2026-10-23): a card you may move (your battlefield and command zone, or a card a question asks
-- someone to click) can be flicked or thrown, and TTS reports neither as a drop: Blue knocked cards across the table
-- and into the other player's hand. Five times a second, each such card that nobody holds, that isn't on its way
-- anywhere (a smooth move: control changing, an attack swing) and that is away from where the board update put it
-- (enginePlanned):
--   * your own permanent resting anywhere on your own playmat stays there, as if you had dropped it (engineManual);
--   * anything else (off the mat, on a pile, on another mat, a commander off its spot) is stopped and slides back.
-- Not while a manual fix is under way (cards go anywhere then), nor for a card waiting on the engine after a drag
-- (engineHeld: a commander dragged out to be cast lies on the battlefield until the engine answers).
engineContain = { back = 0 } -- back: cards slid back; err: the first error (printed once)
do
  local CONTAIN_ZONES = { battlefield = true, command = true, attached = true, linked = true }
  local function check(id, o, meta)
    if o.isDestroyed() or o.held_by_color ~= nil or o.isSmoothMoving() then return end
    local p, home = o.getPosition(), enginePlanned[id]
    if home == nil or (p.x - home.x) ^ 2 + (p.z - home.z) ^ 2 < 4 then return end
    local d = data[meta.color]
    if meta.zone == "battlefield" and isFree(meta) and d ~= nil and insideZone(d.playmat, p) then
      local v = o.getVelocity()
      if v.x ^ 2 + v.y ^ 2 + v.z ^ 2 < 0.25 then
        engineManual[id] = onTable(p)
        enginePlanned[id] = engineManual[id]
      end
      return
    end
    o.setVelocity(Vector(0, 0, 0))
    o.setAngularVelocity(Vector(0, 0, 0))
    o.setPositionSmooth(home, false, true)
    local r = o.getRotation()
    o.setRotationSmooth(Vector(0, r.y, (r.z > 90 and r.z < 270) and 180 or 0), false, true)
    engineContain.back = engineContain.back + 1
    engineTableLog(meta.color, "card slid back onto its mat: " .. tostring(o.getName():match("^[^\n]*")))
  end
  function engineContainHome(id) return enginePlanned[id] end -- (for the tests)
  function engineMetaColor(id) return (engineMeta[id] or {}).color end -- (for the tests)
  function engineContainTick()
    if not ENGINE_MODE or lastTable == nil or engineFix ~= nil then return end
    local now = os.clock()
    for id, o in pairs(engineObjs) do
      local meta = engineMeta[id]
      if meta ~= nil and CONTAIN_ZONES[meta.zone] and meta.color ~= nil and engineHeld[id] == nil
        and (isFree(meta) or engineClickable[id]) and (engineAnimUntil[id] or 0) <= now then
        local ok, e = pcall(check, id, o, meta)
        if not ok and not engineContain.err then engineContain.err = e print("[MTG] flick containment: " .. tostring(e)) end
      end
    end
  end
end
Wait.time(function() pcall(engineContainTick) end, 0.2, -1)

-- Two engine cards dropped onto each other form a TTS deck; break it up and redraw the real cards.
local tableEnterContainer = onObjectEnterContainer
function onObjectEnterContainer(container, obj)
  if obj ~= nil and engineEntering[obj.getGUID()] then
    engineEntering[obj.getGUID()] = nil -- the renderer added this card to a pile itself
    return
  end
  local cgm = container ~= nil and tostring(container.getGMNotes()) or ""
  if cgm:find("^engine:graveyard:") or cgm:find("^engine:exile:") then
    -- never break up a pile, but a card that doesn't belong in it (a permanent dropped onto the graveyard by
    -- accident) comes back out and is drawn where the engine has it; otherwise it vanished into the pile (P9).
    -- A card dropped there to discard goes in for real once the engine has moved it.
    if ENGINE_MODE and lastTable ~= nil and isEngineCard(obj) then
      local id = engineIdOf(obj)
      local zone, color = cgm:match("^engine:(%a+):(%a+)$")
      local belongs = false
      for _, pl in ipairs(lastTable.players or {}) do
        if pl.color == color then for _, c in ipairs(pl[zone] or {}) do if c.id == id then belongs = true end end end
      end
      if not belongs then
        if engineDebugDispose then print("[engine] " .. id .. " landed in " .. cgm .. " by mistake: taking it out") end
        local guid = obj.getGUID()
        Wait.frames(function()
          if container ~= nil and not container.isDestroyed() then
            for _, e in ipairs(container.getObjects() or {}) do
              if e.guid == guid then
                engineTakingOut[id] = true -- (the table's own take, not a player's: no "Look only", suite review 2026-10-27)
                container.takeObject({ guid = guid, smooth = false, callback_function = function(o) engineDispose(o) end })
              end
            end
          end
          local cur = engineObjs[id]
          if cur == nil or cur.isDestroyed() then engineObjs[id] = nil end -- merged away: draw it again
          Wait.frames(snapBack, 2)
        end, 1)
      end
    end
    return
  end
  if ENGINE_MODE and lastTable ~= nil and isEngineCard(obj) then
    Wait.frames(function()
      if container ~= nil and not container.isDestroyed() then
        local onlyEngine = container.type == "Deck"
        for _, e in ipairs(container.getObjects() or {}) do
          if not tostring(e.gm_notes or ""):find("^engine:") then onlyEngine = false end
        end
        if onlyEngine then engineDispose(container) -- a deck made of engine cards only: the engine redraws them
        else container.takeObject({ guid = obj.getGUID(), smooth = false, callback_function = function(o) engineDispose(o) end }) end
      end
      Wait.frames(snapBack, 2)
    end, 1)
    return
  end
  if tableEnterContainer ~= nil then return tableEnterContainer(container, obj) end
end

-- ───────── phase 2: tap to pay, tap to attack, click to block / target, right-click actions (SPEC §10a) ─────────
-- Gestures answer the open prompt the same way the panel buttons do (pick → engineAnswer), so the panel and the
-- table always agree. Glows show what you can use: mana sources, attackers, blockers, targets.
-- Since M5, after MTG Arena's colour code (GLOW below): green (CAN) = you can use it: an attacker or blocker you may
-- declare, a card, player or spell you may target, a card you may choose; orange-gold (CHOSEN) = a target or card you
-- picked; red = a declared attacker, blue = a declared blocker, as the base glows; gold = the lands that will pay.
local CAN, CHOSEN = {0.3, 1, 0.4}, {1, 0.7, 0.15}
local GLOW = { mana = {1, 0.85, 0.2}, attack = CAN, attackPick = {1, 0.12, 0.08}, block = CAN, blockPick = {0.15, 0.45, 1},
  target = CAN, targetPick = CHOSEN, picked = CHOSEN }
engineGlowing = {}
local glowing = engineGlowing -- colour -> { object = true }
local menued = {}          -- colour -> { object = true } (context menus we added)
local pendingBlocker = {}  -- colour -> blocker card id waiting for its attacker
local unblock              -- defined below; declared here so the "Don't block with this" menu (above it) can call it
local pendingAttacker = {} -- colour -> attacker id whose target the next click chooses

-- How the table answers a question: "mana" (tap lands), "attack", "block", "action" (your priority), "target"
-- (click a card or life counter), "cards" (click cards on the table), or nil (the panel / card row).
local SURFACE = { mana = "mana", attack = "attack", block = "block", priority = "action", target = "target" }
local function promptKind(p)
  if p == nil then return nil end
  local surface = SURFACE[describePrompt(p).kind]
  if surface ~= nil then return surface end
  local cards = 0
  for _, o in ipairs(p.options or {}) do
    local id = tostring(o.id)
    if id:sub(1, 5) == "card|" or id:sub(1, 7) == "player|" or id:sub(1, 6) == "spell|" then return "target" end
    if engineObjs[id] ~= nil then cards = cards + 1 end
  end
  -- choose cards (put on the bottom, discard, Brainstorm, Ponder's order...): click the cards themselves
  if cards > 0 then return "cards" end
  return nil
end

enginePromptKind = promptKind -- for the instruction line (engineUpdateCorner is defined earlier)
local function startsWith(s, prefix) return tostring(s):sub(1, #prefix) == prefix end

local function unglow(color)
  local was = glowing[color] or {}
  glowing[color] = {}
  for o in pairs(was) do
    if o ~= nil and not o.isDestroyed() and not engineGlowOwned(o) then
      local base = engineBaseGlow[o]
      if base then o.highlightOn(base) else o.highlightOff() end
    end
  end
end

local function glowObj(color, o, rgb)
  if o == nil or o.isDestroyed() then return end
  o.highlightOn(rgb)
  glowing[color] = glowing[color] or {}
  glowing[color][o] = true
end
local function glowCard(color, id, rgb) glowObj(color, engineObjs[id], rgb) end

local function clearMenus(color)
  for o in pairs(menued[color] or {}) do if o ~= nil and not o.isDestroyed() then o.clearContextMenu() end end
  menued[color] = {}
end

-- Option index for a predicate over the open prompt's options.
local function findOption(color, test)
  local p = enginePrompts[color]
  for i, o in ipairs((p and p.options) or {}) do if test(o) then return i, o end end
end

local function isSelected(color, i)
  local p = enginePrompts[color]
  return p ~= nil and p.mode == "multi" and engineSelectedFor(color, i)
end

-- Glows and right-click menus for the prompt that just opened.
-- A player's question, its whole life: opened (a new question from the engine), closed (answered, withdrawn, or
-- the game ended). Everything that belongs to one question is dropped here and nowhere else: the selection and
-- search text, the table's glows and right-click menus, a half-made two-click gesture (attacker waiting for its
-- target, blocker waiting for its attacker) and the pile cards it allowed. enginePhase2Prompt only redraws.
-- (Preferences such as the hidden panel, the stops, auto-pace and the green glow are not part of a question.)
function engineEnterPrompt(color, m)
  pendingBlocker[color] = nil
  -- the same attack question sent again (a refused answer) keeps the attacker that waits for its target
  if describePrompt(m).kind ~= "attack" then pendingAttacker[color] = nil end
  -- (a combat question asked again, a refused answer: its held picks are no longer the answer)
  local kind = describePrompt(m).kind
  if kind == "attack" or kind == "block" then engineCombatHeld[color] = nil end
end
function engineExitPrompt(color)
  local split = false
  for key, by in pairs(engineSplit) do if by == color then engineSplit[key] = nil split = true end end
  if split then Wait.frames(snapBack, 2) end -- the stacks split for this question go back together
  -- (stacks cut by picks of a question withdrawn unanswered go back together; an answer's picks are held)
  if not split and engineRestackSoon ~= nil then Wait.frames(function() if engineCombatStale() then engineRestackSoon() end end, 1) end
  -- (and the lines of its blocks and planned attacks: an answer's picks are held, a withdrawn question's go)
  if (engineQuestionLinesFor or {})[color] then
    engineQuestionLinesFor[color] = nil
    Wait.frames(function() if lastTable ~= nil and engineDrawLines ~= nil then pcall(engineDrawLines, lastTable, engineLinesSpot) end end, 1)
  end
  engineSelected[color] = nil
  engineFilter[color] = nil
  pendingBlocker[color] = nil
  pendingAttacker[color] = nil
  if engineChoosable ~= nil then engineChoosable[color] = nil end
  unglow(color)
  clearMenus(color)
  if engineAbilityBoxes ~= nil then pcall(engineAbilityBoxes, color, nil, nil) end
end

-- Redraws the table's side of the open question (glows, right-click menus) from its current state.
-- The glow of a card a question offers (a card to choose, a card to target), picked or not: one rule for the whole
-- question (enginePhase2Prompt) and for a card that arrives after it (engineGlowLate). (Structural review 2026-10-27:
-- the late path was a copy that had already drifted by a check.)
function engineGlowOption(color, kind, i, id)
  if kind == "cards" then glowCard(color, id, isSelected(color, i) and GLOW.targetPick or GLOW.attack)
  elseif kind == "target" and startsWith(id, "card|") then glowCard(color, id:sub(6), isSelected(color, i) and GLOW.targetPick or GLOW.target)
  elseif kind == "target" and startsWith(id, "spell|") then glowObj(color, engineSpellObj(id:sub(7)), isSelected(color, i) and GLOW.targetPick or GLOW.target) end
end
-- The object that shows stack item `sid` on the table (a counterspell's target, "spell|<id>"), as the board's render
-- drew it (engineStackShown, set while it places the stack, so the glow, the click and the stack never disagree): a
-- spell's own card on the stack; an ability's "On the stack" card, or its source on the battlefield (or the token
-- stack that source is folded into) when that is on the table; one folded under its caster's "+N more" card, that
-- card. nil when none is drawn (a "+N more" card for a seat with no mat).
engineStackShown = {}
function engineSpellObj(sid)
  local key = engineStackShown[tostring(sid)]
  local o = key ~= nil and engineObjs[key] or nil
  if o ~= nil and not o.isDestroyed() then return o end
  return nil
end
-- A card whose object arrives after the question that names it (a token made a moment before the legend rule asked
-- which one stays: only the other one glowed, playtest 2026-10-27): that question is drawn again on the next frame,
-- glows and menus of every kind, at most once a frame however many cards arrive in it (altitude review 2026-10-27).
engineRedrawSoon = {} -- colour -> true while a redraw is waiting for the next frame
function engineGlowLate(id)
  for color, p in pairs(enginePrompts or {}) do
    -- (a token folded into a stack is drawn as the stack's card: that card arriving counts too, batch 1 review 2026-11-12)
    local named = tostring(p.attacker) == id or (p.attacker ~= nil and engineGroupOf ~= nil and engineGroupOf[tostring(p.attacker)] == id)
    for _, o in ipairs(p.options or {}) do
      local oid = tostring(o.id)
      if oid == id or o.cardId == id or oid:sub(-#id - 1) == "|" .. id or oid:sub(1, #id + 1) == id .. "|" then named = true break end
    end
    if named and not engineRedrawSoon[color] then
      engineRedrawSoon[color] = true
      -- (the question open then, the same or one that replaced it: stage 3 review 2026-10-27)
      Wait.frames(function() engineRedrawSoon[color] = nil if enginePrompts[color] ~= nil then enginePhase2Prompt(color) end end, 1)
    end
  end
end
function enginePhase2Prompt(color)
  unglow(color)
  clearMenus(color)
  local p = enginePrompts[color]
  local kind = promptKind(p)
  -- (a step after the attack question with the bridge's plan, "whom?" or the attack tax: its stacks split per player
  -- and its planned lines drawn)
  if p ~= nil and p.plan ~= nil then
    if engineCombatStale() then engineRestackSoon() end
    engineQuestionLines(color)
  end
  -- the creature a defender is chosen for (Hero of Bladehold's token, put onto the battlefield attacking): red, as an
  -- attacker picked on the attack question, whether the question is answered on the table or in the panel
  -- (a token folded into a stack has no object of its own: the stack's card lights, batch 1 review 2026-11-12)
  if p ~= nil and p.attacker ~= nil then
    glowCard(color, (engineGroupOf ~= nil and engineGroupOf[tostring(p.attacker)]) or tostring(p.attacker), GLOW.attackPick)
  end
  -- (no kind the table draws: the last question's ability buttons go, a click on one answered this question with an
  -- option of the same id, stage 3 review 2026-10-27)
  if kind == nil then if engineAbilityBoxes ~= nil then pcall(engineAbilityBoxes, color, nil, nil) end return end
  -- (a card's right-click list: a two-faced card's ways for the side it shows first, engineSideFirst; i is only read by
  -- the other kinds, in the question's own order)
  for i, o in ipairs(kind == "action" and engineSideFirst(p.options or {}) or (p.options or {})) do
    local id = tostring(o.id)
    if kind == "mana" and o.cardId ~= nil and startsWith(id, "tap:") then glowCard(color, o.cardId, GLOW.mana)
    elseif kind == "mana" and o.cardId ~= nil and startsWith(id, "untap:") then glowCard(color, o.cardId, GLOW.picked)
    elseif kind == "attack" and id:find("|", 1, true) then -- ("All attack"/"No attacks" buttons have no creature)
      local att = id:match("^(.-)|")
      -- one creature has an option per target: red once any of them is picked
      local picked = false
      for k, x in ipairs(p.options) do if startsWith(x.id, att .. "|") and isSelected(color, k) then picked = true end end
      glowCard(color, att, picked and GLOW.attackPick or GLOW.attack)
    elseif kind == "block" and id:find("|", 1, true) then
      local blocker, attacker = id:match("^(.-)|(.+)$")
      local picked = false
      for k, x in ipairs(p.options) do if startsWith(x.id, blocker .. "|") and isSelected(color, k) then picked = true end end
      glowCard(color, blocker, picked and GLOW.blockPick or GLOW.block)
      local obj = engineObjs[blocker]
      if obj ~= nil and not obj.isDestroyed() and not (menued[color] or {})[obj] then
        -- (said always, by name: "Block removed." for a second blocker within 3 s said nothing, as the clicks did)
        obj.addContextMenuItem("Don't block with this", function(playerColor)
          if playerColor == color and unblock(color, blocker) then tell(color, engineBlockerName(color, blocker) .. " won't block. Done when finished.", true) end
        end)
        menued[color] = menued[color] or {}
        menued[color][obj] = true
      end
    elseif kind == "cards" or (kind == "target" and (startsWith(id, "card|") or startsWith(id, "spell|"))) then engineGlowOption(color, kind, i, id)
    elseif kind == "target" and startsWith(id, "player|") then
      -- a player you can target: their life counter glows (click it); red once picked
      for _, pl in ipairs((lastTable and lastTable.players) or {}) do
        if pl.slot == id:sub(8) and LIFE_TRACKERS[pl.color] then glowObj(color, getObjectFromGUID(LIFE_TRACKERS[pl.color]), isSelected(color, i) and GLOW.targetPick or GLOW.target) end
      end
    elseif kind == "action" and o.cardId ~= nil then
      -- right-click menu on the card: cast it / activate its ability
      local obj = engineObjs[o.cardId]
      if obj ~= nil and not obj.isDestroyed() then
        -- (the menu is the card's own: its name in front only cut the ability off, "Kenrith, the Returned King:
        -- {3}{U}: Ta…", playtest 2026-10-27)
        local label = engineAbilityText(o)
        if #label > 40 then label = engineCut(label, 38) .. "…" end
        local optionId = o.id
        obj.addContextMenuItem(label, function(playerColor)
          if playerColor ~= color then return end
          local idx = findOption(color, function(x) return x.id == optionId end)
          if idx ~= nil then enginePick(color, idx) end
        end)
        menued[color] = menued[color] or {}
        menued[color][obj] = true
      end
    end
  end
  if kind == "attack" or kind == "block" then
    -- token stacks: the menus of an attack question's stacks; the stacks drawn again when the picks cut them otherwise;
    -- a blocker waiting for its attacker glows in its stack; the blocks and attacks picked so far are drawn as lines
    if kind == "attack" then engineStackMenus(color, p) end
    if engineCombatStale() then engineRestackSoon() end
    local waiting = pendingBlocker[color]
    if kind == "block" and waiting ~= nil then glowCard(color, engineGroupOf[waiting] or waiting, GLOW.blockPick) end
    engineQuestionLines(color)
  end
  if engineAbilityBoxes ~= nil then pcall(engineAbilityBoxes, color, p, kind) end
end

-- The open question's lines drawn again (its blocks, its planned attacks), and remembered as drawn so the question's end
-- draws them again without it (engineExitPrompt). Only redrawn when they changed (engineDrawLines' signature).
function engineQuestionLines(color)
  if lastTable == nil or engineDrawLines == nil then return end
  engineQuestionLinesFor = engineQuestionLinesFor or {}
  engineQuestionLinesFor[color] = true
  pcall(engineDrawLines, lastTable, engineLinesSpot)
end

-- Removes every block chosen for this blocker. Returns true if there was one.
function unblock(color, blockerId) -- the local declared with pendingBlocker
  local p = enginePrompts[color]
  local any = false
  for i, o in ipairs((p and p.options) or {}) do
    if startsWith(o.id, blockerId .. "|") and engineSelectedFor(color, i) then
      enginePick(color, i) -- picking a selected option again deselects it
      any = true
    end
  end
  if any then enginePhase2Prompt(color) end
  return any
end
-- A blocker's name as the blockers question says it ("Spirit Token 1/1 #3", so two tokens read apart), else its card's
-- name, else "It": the words of every block confirmation (the click and the right-click menu)
function engineBlockerName(color, b)
  local _, o = findOption(color, function(x) return startsWith(x.id, b .. "|") end)
  local l = o and tostring(o.label or "")
  local at = l and l:find(" blocks ", 1, true)
  local x = engineObjs[b]
  return (at and l:sub(1, at - 1)) or (x ~= nil and not x.isDestroyed() and x.getName():match("^[^\n]*")) or "It"
end
-- What an attack's target reads as in the chat that confirms it: a player by name ("AI 1"), a planeswalker by its name
-- and its controller's ("Jace Beleren (AI 1)"), a battle with its protector ("Invasion of Ikoria (Red's battle,
-- protected by Yellow)": "(Red)" alone read as Red's own permanent, real game 2026-11-14), from the board last drawn
function engineAttackTargetName(target)
  local players = (lastTable and lastTable.players) or {}
  for _, pl in ipairs(players) do
    if pl.slot == target then return tostring(pl.name or pl.color) end
  end
  for _, pl in ipairs(players) do
    for _, c in ipairs(pl.battlefield or {}) do
      if c.id == target then
        local ctl = c.ctl or pl.color
        local owner, prot = ctl, c.prot
        for _, q in ipairs(players) do
          if q.color == ctl then owner = q.name or q.color end
          if c.prot ~= nil and q.color == c.prot then prot = q.name or q.color end
        end
        local name = tostring((engineStatic[target] or {}).n or c.n or "That planeswalker")
        if prot ~= nil then return name .. " (" .. tostring(owner) .. "'s battle, protected by " .. tostring(prot) .. ")" end
        return name .. " (" .. tostring(owner) .. ")"
      end
    end
  end
  return tostring((engineStatic[target] or {}).n or "it")
end

-- ───────── token stacks the Arena way (docs/token-stacks-spec.md) ─────────
-- The combat part of each token's stack (see groupTokens), by engine card id: "a>" what it attacks, "b>" the attacker it
-- blocks, "B<" itself when it is blocked (each blocked attacker is drawn on its own, so a block's line ends on it). From
-- the board's combat, the open combat questions' picks, and an answered one's picks until the next board.
function engineCombatSubs()
  local attack, blocker, blocked = {}, {}, {}
  local function fromPicks(kind, ids)
    for _, oid in ipairs(ids or {}) do
      local x, y = tostring(oid):match("^(.-)|(.+)$")
      if x ~= nil and kind == "attack" then attack[x] = attack[x] or y
      elseif x ~= nil and kind == "block" then blocker[x] = blocker[x] or y blocked[y] = true end
    end
  end
  for _, pl in ipairs((lastTable and lastTable.players) or {}) do
    for _, c in ipairs(pl.battlefield or {}) do
      if c.atk then attack[c.id] = tostring(c.atkT) end
      if c.blkOf ~= nil and #c.blkOf > 0 then
        local of = {}
        for _, a in ipairs(c.blkOf) do of[#of + 1] = tostring(a) blocked[tostring(a)] = true end
        table.sort(of)
        blocker[c.id] = table.concat(of, ",")
      end
    end
  end
  for color, p in pairs(enginePrompts or {}) do
    local kind = promptKind(p)
    if kind == "attack" or kind == "block" then
      fromPicks(kind, engineOpenPicks(color, p))
    end
    -- (a step after the attack question carries the bridge's plan: a token stack split among players is drawn as one
    -- stack per player, each with its own count and its own planned line)
    if p.plan ~= nil then fromPicks("attack", p.plan) end
  end
  for _, h in pairs(engineCombatHeld) do fromPicks(h.kind, h.ids) end
  local out = {}
  local function part(id)
    out[id] = (attack[id] and ("a>" .. attack[id]) or "") .. "/" .. (blocker[id] and ("b>" .. blocker[id]) or "") .. "/" .. (blocked[id] and ("B<" .. id) or "")
  end
  for id in pairs(attack) do part(id) end
  for id in pairs(blocker) do part(id) end
  for id in pairs(blocked) do part(id) end
  return out
end
-- the blocks picked in the open blockers questions and held from answered ones: { { blocker id, attacker id }, ... }
function engineQuestionBlocks()
  local out = {}
  local function add(ids)
    for _, oid in ipairs(ids or {}) do
      local b, a = tostring(oid):match("^(.-)|(.+)$")
      if b ~= nil then out[#out + 1] = { b, a } end
    end
  end
  for color, p in pairs(enginePrompts or {}) do
    if promptKind(p) == "block" then
      add(engineOpenPicks(color, p))
    end
  end
  for _, h in pairs(engineCombatHeld) do if h.kind == "block" then add(h.ids) end end
  return out
end
-- true when a stack on the table was drawn for picks that have changed since
function engineCombatStale()
  local subs = engineCombatSubs()
  for id, drawn in pairs(engineSubDrawn) do if (subs[id] or "") ~= drawn then return true end end
  return false
end
-- the stacks are drawn again on the next frame (at most once a frame), and the combat questions' menus and glows with them
function engineRestackSoon()
  if engineRestacking then return end
  engineRestacking = true
  Wait.frames(function()
    engineRestacking = nil
    if not engineCombatStale() then return end
    snapBack()
    for color, p in pairs(enginePrompts) do
      local kind = promptKind(p)
      if kind == "attack" or kind == "block" then enginePhase2Prompt(color) end
    end
  end, 1)
end
-- an answered attack or block question: its picks stay drawn until the engine's next board (no stack merging back for
-- the moment before the attackers are on it)
function engineHoldCombat(color, p, choice)
  local kind = promptKind(p)
  if kind == "attack" or kind == "block" then engineCombatHeld[color] = { kind = kind, ids = choice } end
end

-- A stack in an attack question: "all" (a click on it: all of it attacks, or a second click: none), "one" (its next
-- token attacks; the attacking ones are drawn as their own stack), "back" (an attacking stack's last token doesn't),
-- "none", "split" (laid out to pick one by one: the Split box's)
function engineStackAttack(color, id, how)
  local p = enginePrompts[color]
  if p == nil or promptKind(p) ~= "attack" then return end
  if how == "split" then return engineUseAbility(color, "__split:" .. id) end
  local members = {}
  for _, m in ipairs(engineGroupMembers(id)) do
    if findOption(color, function(o) return startsWith(o.id, m .. "|") end) ~= nil then members[#members + 1] = m end
  end
  local picks = function(m)
    local out = {}
    for k, o in ipairs(p.options or {}) do if startsWith(o.id, m .. "|") and engineSelectedFor(color, k) then out[#out + 1] = k end end
    return out
  end
  local unpick = function(m) for _, k in ipairs(picks(m)) do enginePick(color, k) end end
  local attacking = function()
    local n = 0
    for k, o in ipairs(p.options or {}) do if tostring(o.id):find("|", 1, true) and engineSelectedFor(color, k) then n = n + 1 end end
    return n
  end
  -- (a token's words as the question says them, "Soldier Token 1/1 #2", before its " → AI 1")
  local nameOf = function(m)
    local _, o = findOption(color, function(x) return startsWith(x.id, m .. "|") end)
    local l = tostring((o or {}).label or "")
    local cut = l:find(" → ", 1, true) or l:find(" attacks ", 1, true)
    return (cut and cut > 1) and l:sub(1, cut - 1) or tostring((engineStatic[m] or {}).n or "A creature")
  end
  if how == "one" then
    -- (the stack's own card goes last, so the stack keeps its object while it has tokens left)
    local order = {}
    for k = 2, #members do order[#order + 1] = members[k] end
    order[#order + 1] = members[1]
    for _, m in ipairs(order) do
      if #picks(m) == 0 then
        local i, o = findOption(color, function(x) return startsWith(x.id, m .. "|") end)
        enginePick(color, i)
        enginePhase2Prompt(color)
        pendingAttacker[color] = m
        tell(color, nameOf(m) .. " attacks " .. engineAttackTargetName(tostring(o.id):match("|(.+)$")) .. " (" .. attacking() .. " attacking in all). "
          .. "Right-click the stack for another; click a life counter or a planeswalker to change what it attacks.")
        return
      end
    end
    return tell(color, "Every token in that stack is attacking already.")
  end
  if how == "back" then
    local last = members[#members]
    if last == nil then return end
    unpick(last)
    if pendingAttacker[color] == last then pendingAttacker[color] = nil end
    enginePhase2Prompt(color)
    return tell(color, nameOf(last) .. " won't attack (" .. attacking() .. " attacking in all).")
  end
  if how == "none" or (pendingAttacker[color] == id and #picks(id) > 0) then
    for _, m in ipairs(members) do unpick(m) end
    pendingAttacker[color] = nil
    enginePhase2Prompt(color)
    return tell(color, "Not attacking.")
  end
  for _, m in ipairs(members) do
    if #picks(m) == 0 then enginePick(color, (findOption(color, function(o) return startsWith(o.id, m .. "|") end))) end
  end
  enginePhase2Prompt(color)
  pendingAttacker[color] = id
  tell(color, (#members > 1 and ("All " .. #members .. " attacking (right-click the stack to send fewer). ") or "Attacking. ")
    .. "Click a life counter or a planeswalker to choose what " .. (#members > 1 and "they attack" or "it attacks") .. "; click it again to cancel.")
end
-- the right-click menu of each stack in an attack question (cleared with the question's other menus)
function engineStackMenus(color, p)
  local done = {}
  for _, o in ipairs(p.options or {}) do
    local rep = tostring(o.id):match("^(.-)|")
    local obj = rep and engineObjs[rep]
    local list = rep and engineGroupList[rep]
    if list ~= nil and #list > 1 and not done[rep] and obj ~= nil and not obj.isDestroyed() and not (menued[color] or {})[obj] then
      done[rep] = true
      local picked = false
      for k, x in ipairs(p.options) do if startsWith(x.id, rep .. "|") and engineSelectedFor(color, k) then picked = true end end
      local item = function(label, how) obj.addContextMenuItem(label, function(playerColor) if playerColor == color then engineStackAttack(color, rep, how) end end) end
      if picked then
        item("Don't attack with these " .. #list, "none")
        item("Take one back", "back")
      else
        item("Attack with all " .. #list, "all")
        item("Attack with one", "one")
        item("Pick one by one", "split")
      end
      menued[color] = menued[color] or {}
      menued[color][obj] = true
    end
  end
end

-- Q/E on one of your cards: pay with it, or attack with it.
local function tapGesture(color, id)
  local p = enginePrompts[color]
  local kind = promptKind(p)
  local function turnNow()
    local o = engineObjs[id]
    if o ~= nil and not o.isDestroyed() then
      local r = o.getRotation()
      o.setRotationSmooth(Vector(r.x, r.y + 90, r.z), false, true)
    end
  end
  if kind == "mana" then
    -- a land that makes several colours: the one the cost still needs (the bridge ranks each button: 2 a needed
    -- colour, 1 generic only, 0 no use), not simply its first button
    local i, best = nil, -1
    for k, o in ipairs((p and p.options) or {}) do
      if o.cardId == id and startsWith(o.id, "tap:") and (o.rank or 1) > best then i, best = k, (o.rank or 1) end
    end
    if i ~= nil and best == 0 then
      tell(color, "That makes the wrong colour for this cost.")
      return true
    end
    if i ~= nil then turnNow() end
    -- turning a source you already tapped for this cost back gives its mana back
    if i == nil then i = findOption(color, function(o) return o.cardId == id and startsWith(o.id, "untap:") end) end
    if i ~= nil then enginePick(color, i) return true end
    tell(color, "That can't pay for this.")
    return true
  elseif kind == "attack" then
    local i = findOption(color, function(o) return startsWith(o.id, id .. "|") end)
    -- one target per attacker: a creature already sent at some target is un-declared by the gesture (its first
    -- option may not be the selected one, and picking it would add a second target)
    local picked = nil
    for k, o in ipairs((p and p.options) or {}) do
      if picked == nil and startsWith(o.id, id .. "|") and engineSelectedFor(color, k) then picked = k end
    end
    if picked ~= nil then i = picked end
    if i ~= nil then
      enginePick(color, i)
      enginePhase2Prompt(color)
      pendingAttacker[color] = engineSelectedFor(color, i) and id or nil
      if pendingAttacker[color] then tell(color, "Attacking. Click a life counter or a planeswalker to change what it attacks.") end
      return true
    end
    -- (the bridge's reason when it has one: "Hill Giant can't attack: summoning sick.", attack reminder spec part 2)
    tell(color, (p and p.cantAttack and p.cantAttack[id]) or "That creature can't attack right now.")
    return true
  elseif kind == "action" then
    -- turning back a source whose mana you haven't spent: the mana goes back and it untaps
    local u = findOption(color, function(o) return o.cardId == id and startsWith(tostring(o.id), "untap:") end)
    if u ~= nil then enginePick(color, u) return true end
    -- tapping a land while you have priority makes its mana (it floats until you spend it)
    turnNow()
    engineSend("intent", { color = color, kind = "tapmana", id = id })
    return true
  end
  return false
end

-- Clicking a card or a life tracker: choose a target, or set up a block.
cardClickAt = {} -- object guid -> os.clock() of its last acted-on click
-- false when this object was already clicked in the last 0.4 s (one click arrives as both "select" and "pick up";
-- counting it twice undid the pick, an attack or a target)
local function firstClick(obj)
  local guid = obj.getGUID()
  if (cardClickAt[guid] or -1) > os.clock() - 0.4 then return false end
  cardClickAt[guid] = os.clock()
  return true
end
local clickGesture
-- a life counter's own button was clicked (its script hands the click over): the same as clicking the counter object
function engineLifeTrackerClick(params)
  local o = params and getObjectFromGUID(params.guid or "")
  if o == nil or params.color == nil then return end
  if not clickGesture(params.color, o) then
    tell(params.color, "Life totals follow the game. To attack or target this player, choose your creature or spell first.")
  end
end
-- What a click on a card or a target said, for a pick that waits for Done: chosen, or taken back by a second click
-- (one place for cards and targets: the cards' line said "Chosen" for the click that took it back, and a target said
-- nothing, so "up to 1 target to fight" went to Done empty, hp-12 re-test 2026-10-27). Said before the pick can answer.
function engineTellPick(color, p, i)
  if not isSelected(color, i) then tell(color, "Taken back.") return end
  tell(color, "Chosen. Click it again to undo; click Done" .. (describePrompt(p).toLibrary and " or your library" or "") .. " when you're finished.")
end
clickGesture = function(color, obj)
  local p = enginePrompts[color]
  local kind = promptKind(p)
  if kind == nil then return false end
  local id = isEngineCard(obj) and engineIdOf(obj) or nil
  if kind == "cards" then
    if id == "library:" .. color and describePrompt(p).toLibrary then
      -- the chosen cards go to your library: clicking it confirms (like dragging a card onto it)
      if engineConfirm ~= nil then engineConfirm(color) end
      return true
    end
    local i = id and findOption(color, function(o) return tostring(o.id) == id end)
    if i == nil then return false end
    if not firstClick(obj) then return true end
    enginePick(color, i)
    if p.mode == "multi" then
      -- (an exact number: the last click answers, as for targets; the corner has no Done for it, so a legend rule's pick
      -- did nothing, stage 3 review 2026-10-27)
      if not engineExactPick(p) then engineTellPick(color, p, i) end
      engineConfirmIfComplete(color)
      enginePhase2Prompt(color)
    end
    return true
  end
  if kind == "target" then
    local i
    if id ~= nil then i = findOption(color, function(o) return o.id == "card|" .. id end) end
    -- a spell or ability on the stack (a counterspell's target): the card that shows it there. One card can stand for
    -- more than one offered item (a "+N more" card, a permanent with two triggers waiting): a click can't say which, so
    -- it answers nothing and says to use the Engine panel (it picked the first one, maybe not the spell meant)
    if i == nil then
      local many = 0
      for k, o in ipairs(p.options or {}) do
        if startsWith(tostring(o.id), "spell|") and engineSpellObj(tostring(o.id):sub(7)) == obj then
          many = many + 1
          if i == nil then i = k end
        end
      end
      if many > 1 then
        if firstClick(obj) then tell(color, "That card stands for " .. many .. " things on the stack you can choose: pick the one you mean in the Engine panel (Choices, top left).") end
        return true
      end
    end
    if i == nil then
      -- a life tracker stands for its player
      for _, pl in ipairs((lastTable and lastTable.players) or {}) do
        if LIFE_TRACKERS[pl.color] == obj.getGUID() and pl.slot ~= nil then
          i = findOption(color, function(o) return o.id == "player|" .. pl.slot end)
        end
      end
    end
    if i ~= nil then
      if not firstClick(obj) then return true end
      enginePick(color, i)
      -- (a single target answers at the click; an exact pick at its last one)
      if p.mode == "multi" and not engineExactPick(p) then engineTellPick(color, p, i) end
      engineConfirmIfComplete(color)
      enginePhase2Prompt(color)
      return true
    end
    -- a permanent that can't be chosen says so (a click that did nothing looked like the table ignoring you); a
    -- planeswalker by that name, and a question of players only says so (item 24, 2026-11-11: planeswalkers by click)
    if id ~= nil and (engineMeta[id] or {}).zone == "battlefield" and firstClick(obj) then
      local what = hasType(engineStatic[id] or {}, "Planeswalker") and "That planeswalker" or "That card"
      local sorts = engineTargetSorts(p)
      tell(color, what .. ((sorts.players and not sorts.cards and not sorts.spells) and " can't be chosen for this: it asks for a player. Click a glowing life counter."
        or " can't be chosen for this. Click a glowing card, or a player's life counter if a player can be."))
    end
    return false
  elseif kind == "attack" and id ~= nil and findOption(color, function(o) return startsWith(o.id, id .. "|") end) ~= nil then
    -- one of your creatures: click = attack (the first opponent, then click a life counter / planeswalker to change).
    -- A stack of tokens attacks as a whole ("full swing"); its right-click menu sends fewer (engineStackAttack).
    if not firstClick(obj) then return true end
    engineStackAttack(color, id, "all")
    return true
  elseif kind == "attack" and pendingAttacker[color] ~= nil then
    local target = id
    if target == nil then
      for _, pl in ipairs((lastTable and lastTable.players) or {}) do
        if LIFE_TRACKERS[pl.color] == obj.getGUID() then target = pl.slot end
      end
    end
    if target == nil then return false end
    local set = 0
    local who = {}
    for _, att in ipairs(engineGroupMembers(pendingAttacker[color])) do
      local j = findOption(color, function(o) return o.id == att .. "|" .. target end)
      if j ~= nil then
        -- (the attacker's words as the question says them, "Soldier Token 1/1 #2", before its " → target")
        local l = tostring(((p and p.options or {})[j] or {}).label or "")
        local cut = l:find(" → ", 1, true) or l:find(" attacks ", 1, true)
        who[#who + 1] = (cut and cut > 1) and l:sub(1, cut - 1) or tostring((engineStatic[att] or {}).n or "A creature")
        -- one target per attacker: drop its other pick, then pick this one
        for k, o in ipairs((p and p.options) or {}) do
          if k ~= j and startsWith(o.id, att .. "|") and engineSelectedFor(color, k) then enginePick(color, k) end
        end
        if not engineSelectedFor(color, j) then enginePick(color, j) end
        set = set + 1
      end
    end
    if set == 0 then return false end
    enginePhase2Prompt(color)
    -- what was set, not just that something was (live check 2026-11-11: "Target set." said nothing)
    -- (a stack of tokens is counted, not listed six times)
    local names = (#who > 3 and (#who .. " creatures")) or (#who > 1 and (table.concat(who, ", ", 1, #who - 1) .. " and " .. who[#who])) or who[1]
    tell(color, names .. (#who > 1 and " attack " or " attacks ") .. engineAttackTargetName(target) .. ".")
    return true
  elseif kind == "block" and id ~= nil then
    -- (one click arrives as select + pick up: the second one did the click again. After a block was set it fell
    -- through to "You can only touch your own cards", and the next click on the creature took the block back:
    -- blocking looked broken, playtest 2026-10-24)
    if not firstClick(obj) then return true end
    -- Every click says what it did, always (combat clarity 2026-11-09: "assigning a blocker sometimes gave no
    -- confirmation": the same words within 3 s were dropped, and an attacker clicked after a block was taken back
    -- did nothing). A blocker's name is the question's own (engineBlockerName), so two tokens read apart.
    -- A stack of tokens blocks one token at a time, without laying the army out (token stacks spec): a click on your
    -- stack takes its next token with no block, a click on an attacking stack blocks its next attacker nobody blocks yet,
    -- and a click on a stack whose tokens all block takes the last one's block back. A card alone is a stack of one.
    -- (the stack's own card is taken last, so the stack keeps its object while it has tokens left)
    local members = engineGroupMembers(id)
    local order = {}
    for k = 2, #members do order[#order + 1] = members[k] end
    order[#order + 1] = members[1]
    local waiting = pendingBlocker[color]
    local waitsHere = false
    for _, m in ipairs(members) do if m == waiting then waitsHere = true end end
    if waitsHere then
      -- the creature waiting for its attacker (its stack), clicked again: it doesn't block
      pendingBlocker[color] = nil
      enginePhase2Prompt(color)
      tell(color, engineBlockerName(color, waiting) .. " won't block. Done when finished.", true)
      return true
    end
    local canBlock = function(b) return findOption(color, function(o) return startsWith(o.id, b .. "|") end) ~= nil end
    local blocking = function(b)
      for k, o in ipairs((p and p.options) or {}) do if startsWith(o.id, b .. "|") and engineSelectedFor(color, k) then return true end end
      return false
    end
    local who = nil
    for _, m in ipairs(order) do if who == nil and canBlock(m) and not blocking(m) then who = m end end
    for k = #members, 1, -1 do if who == nil and canBlock(members[k]) then who = members[k] end end
    if who ~= nil then
      -- one of your blockers: its block, if it has one, is taken back, and the attacker clicked next is the one it blocks
      -- (unblock redraws the question when it takes one back)
      pendingBlocker[color] = who -- (before unblock's redraw, which glows the one waiting)
      local had = unblock(color, who)
      if not had then enginePhase2Prompt(color) end
      glowCard(color, id, GLOW.blockPick)
      local name = engineBlockerName(color, who)
      local free = 0
      for _, m in ipairs(members) do if canBlock(m) and not blocking(m) and m ~= who then free = free + 1 end end
      -- (said as it is: the block is gone now, and stays gone unless an attacker is clicked, verifier 2026-11-11)
      tell(color, had and (name .. "'s block is taken back: it won't block unless you click an attacker for it now.")
        or ("Now click the attacker for " .. name .. " to block (or click it again: no block)."
          .. (#members > 1 and (" " .. free .. " more in this stack have no block.") or "")), true)
      return true
    end
    if pendingBlocker[color] ~= nil then
      -- (an attacking stack: its next attacker nobody blocks yet, else the next this blocker can block)
      local b = pendingBlocker[color]
      local blocked = function(a)
        for k, x in ipairs((p and p.options) or {}) do if tostring(x.id):sub(-#a - 1) == "|" .. a and engineSelectedFor(color, k) then return true end end
        return false
      end
      local i, o = nil, nil
      for _, a in ipairs(order) do if i == nil and not blocked(a) then i, o = findOption(color, function(x) return x.id == b .. "|" .. a end) end end
      for _, a in ipairs(order) do if i == nil then i, o = findOption(color, function(x) return x.id == b .. "|" .. a end) end end
      if i ~= nil then
        -- (the question's words, else the cards' names: a label without "blocks" is no bridge's)
        local said = tostring(o.label or "")
        if not said:find(" blocks ", 1, true) then
          local name = function(x) return x ~= nil and not x.isDestroyed() and (x.getName():match("^[^\n]*")) or "It" end
          said = name(engineObjs[engineGroupOf[b] or b]) .. " blocks " .. name(obj)
        end
        if not engineSelectedFor(color, i) then enginePick(color, i) end
        pendingBlocker[color] = nil
        enginePhase2Prompt(color)
        tell(color, said .. ". Click the blocker again to change it; Done when finished.", true)
        return true
      end
      tell(color, engineBlockerName(color, pendingBlocker[color]) .. " can't block that. Click an attacking creature, or the blocker again: no block.", true)
      return true
    end
    -- an attacker clicked with no blocker waiting: said too (it did nothing silently)
    if findOption(color, function(o) local s = tostring(o.id) return s:sub(-#id - 1) == "|" .. id end) ~= nil then
      tell(color, "Click one of your creatures first, then this attacker.", true)
      return true
    end
  end
  return false
end

local phase1PlayerAction = onPlayerAction
function onPlayerAction(player, action, targets)
  if ENGINE_MODE and lastTable ~= nil and enginePrompts[player.color] ~= nil then
    local A = Player.Action
    for _, o in ipairs(targets or {}) do
      if (action == A.RotateIncrementalLeft or action == A.RotateIncrementalRight) and isEngineCard(o) then
        local meta = engineMeta[engineIdOf(o)] or {}
        if meta.color == player.color and tapGesture(player.color, engineIdOf(o)) then return false end
      elseif action == A.Select or action == A.PickUp then
        -- choosing cards: the click chooses, and picking it up still works (drag it onto your library)
        local cardsKind = promptKind(enginePrompts[player.color]) == "cards"
        if clickGesture(player.color, o) and not (cardsKind and action == A.PickUp) then return false end
      end
    end
  end
  return phase1PlayerAction(player, action, targets)
end

-- ───────── undo / copy / paste safety ─────────
-- Ctrl+Z, copy-paste and similar bring back engine cards the renderer didn't make. Remove those copies and redraw
-- from the engine's state, which never changes because of them.
local resyncQueued = false
local function resyncSoon()
  if resyncQueued then return end
  resyncQueued = true
  Wait.frames(function() resyncQueued = false snapBack() end, 5)
end

-- ───────── a card's other side (docs/card-other-side-spec.md) ─────────
-- A player turning a two-faced card to its other state (right-click, States) replaces its object: TTS destroys the old
-- one and makes the state's. The new one becomes the card's object (no copy to throw away, nothing to spawn again),
-- keeping the face recorded for it; its badges, lock, glow and right-click list are drawn again. Only for a card the
-- table knows whose object is gone (or is the one TTS names as the old state): a pasted copy beside it is not adopted.
-- True when obj is the card's object now.
function engineAdoptState(obj, oldGuid)
  if obj == nil or obj.isDestroyed() or not isEngineCard(obj) or obj.getStateId() == -1 then return false end
  local id = engineIdOf(obj)
  local old = engineObjs[id]
  if old == obj then return true end
  local meta = engineMeta[id]
  if meta == nil or (old ~= nil and not old.isDestroyed() and (oldGuid == nil or old.getGUID() ~= oldGuid)) then return false end
  local face = engineFace[id]
  engineCardEntry(id, obj, nil)
  engineFace[id] = face
  Wait.frames(function()
    if lastTable ~= nil then engineRender(lastTable) end
    if meta.color ~= nil and enginePlayableGlow ~= nil then enginePlayableGlow(meta.color) end
  end, 1)
  return true
end
do
  local before = onObjectStateChange
  function onObjectStateChange(obj, oldGuid)
    if ENGINE_MODE and lastTable ~= nil then engineAdoptState(obj, oldGuid) end
    if before ~= nil then return before(obj, oldGuid) end
  end
end
-- The options in the order a card's right-click list shows them: a two-faced card's ways for the side its object shows
-- first (option.side, from the bridge), the others after; the list itself when no option names a side.
function engineSideFirst(options)
  local any = false
  for _, o in ipairs(options) do if o.side ~= nil then any = true end end
  if not any then return options end
  local first, rest = {}, {}
  for _, o in ipairs(options) do
    local shown = o.side ~= nil and o.cardId ~= nil and engineShownSide(engineObjs[o.cardId], o.cardId) or nil
    if shown ~= nil and shown ~= o.side then rest[#rest + 1] = o else first[#first + 1] = o end
  end
  for _, o in ipairs(rest) do first[#first + 1] = o end
  return first
end

local tableObjectSpawn = onObjectSpawn
function onObjectSpawn(obj)
  -- (not the effect and sound bundles, which are the table's: their rigs were deleted a frame after they spawned, live
  -- check batch 2 2026-11-12)
  if ENGINE_MODE and lastTable ~= nil and isEngineCard(obj) and not engineIsBundleObject(obj.getGMNotes()) then
    local id = engineIdOf(obj)
    local deckId = id:find("^library:") or id:find("^graveyard:") or id:find("^exile:") or id == "trash"
    if not deckId and not engineSpawning[id] and engineObjs[id] ~= obj and not (engineSearchIds or {})[id] and not (engineInPile or {})[id] then
      Wait.frames(function()
        -- (a card a player turned to its other state is kept, should TTS not say so itself: engineAdoptState)
        if obj ~= nil and not obj.isDestroyed() and engineObjs[id] ~= obj and not engineAdoptState(obj) then engineDispose(obj) end
        resyncSoon()
      end, 1)
    end
  elseif ENGINE_MODE and lastTable ~= nil and obj.type == "Deck" and engineStrayDeckCheck ~= nil then
    engineStrayDeckCheck(obj) -- (engine cards merged into a deck of their own)
  end
  if tableObjectSpawn ~= nil then return tableObjectSpawn(obj) end
end

local tableObjectDestroy = onObjectDestroy
function onObjectDestroy(obj)
  if ENGINE_MODE and lastTable ~= nil and isEngineCard(obj) then resyncSoon() end
  if tableObjectDestroy ~= nil then return tableObjectDestroy(obj) end
end

-- The bridge's greeting (bridge.js onTTS "hello"), at load and whenever the table asks for the game again (again).
-- ENGINE_TABLE_SEATS: the table's seats, clockwise (turn order), sent as tableSeats with it and with each start (bridge.js
-- noteTableSeats: they set the player limit, the turn order and the AI players' colours). nil on the 4-player table,
-- whose four are the bridge's default; the 6-player table's profile sets its six (M6 step 10).
function engineHello(again)
  local m
  if again then
    m = { again = true, stamp = engineStamp(), keepRewind = true, tokenRuns = true, mode = engineModeSent ~= nil and engineModeSent() or nil }
  else
    -- (formats: the bridge sends the Banned list count and the formats with no list, in Casual Commander too)
    m = { stamp = engineStamp(), keepRewind = true, tokenRuns = true, formats = true, mode = engineModeSent ~= nil and engineModeSent() or nil }
  end
  if ENGINE_TABLE_SEATS ~= nil then m.tableSeats = ENGINE_TABLE_SEATS end
  if engineRulesInto ~= nil then engineRulesInto(m) end -- (the format and its switches: nothing for Casual Commander)
  if engineTaxAuto ~= nil and next(engineTaxAuto) ~= nil then m.tax = engineTaxAuto end -- (the Taxes settings, engineTaxDraw)
  -- (Auto-resolve "Other players' turns": a restarted bridge had forgotten it while the button still said on)
  if engineAutoResolve ~= nil and next(engineAutoResolve) ~= nil then m.auto = engineAutoResolve end
  -- (the colours with a seated player: a saved game's colour nobody sits in doesn't hold its vote, engineSaves)
  m.seated = getSeatedPlayers()
  engineSend("hello", m)
end

-- ───────── surviving a reload ─────────
-- Save & Play, Ctrl+S/loading a save, or a script reload keep the objects but forget this script's memory.
-- The positions of anything moved aside are saved with the game; after a reload they are put back, leftover
-- engine cards are swept away, and the bridge is asked to redraw a game that is still running.
function onSave()
  local s = {}
  for guid, st in pairs(stashed) do
    s[guid] = { pos = { st.pos.x, st.pos.y, st.pos.z }, rot = { st.rot.x, st.rot.y, st.rot.z }, lock = st.lock }
  end
  -- (and the host's "mtg fx" setting, a word)
  -- (and the players this table promoted for engine mode, as one text: steam ids joined by commas, never as keys)
  local promoted = {}
  for sid in pairs(ENGINE_PROMOTED or {}) do promoted[#promoted + 1] = sid end
  -- (and the TTS teams the table put 2HG partners on, as one text "White=Hearts,Red=Hearts": a reload forgets
  -- engineTtsTeamsSet, and the partners would stay on one team, seeing each other's hand, after the game)
  local tts = {}
  for c, team in pairs(engineTtsTeamsSet or {}) do tts[#tts + 1] = c .. "=" .. team end
  return JSON.encode({ engineStash = s, engineFx = engineFxMode, enginePromoted = table.concat(promoted, ","), engineTtsTeams = table.concat(tts, ",") })
end

Wait.frames(function()
  local ok, saved = pcall(JSON.decode, Global.script_state or "")
  if ok and type(saved) == "table" and type(saved.engineStash) == "table" then
    for guid, st in pairs(saved.engineStash) do
      stashed[guid] = { pos = Vector(st.pos[1], st.pos[2], st.pos[3]), rot = Vector(st.rot[1], st.rot[2], st.rot[3]), lock = st.lock }
    end
  end
  -- (players this table promoted before the reload, remembered; then every seated player promoted, engine mode on or
  -- off: enginePromoteSeated in make-engine-copy.js)
  if ok and type(saved) == "table" and type(saved.enginePromoted) == "string" and ENGINE_PROMOTED ~= nil then
    for sid in saved.enginePromoted:gmatch("[^,]+") do ENGINE_PROMOTED[sid] = true end
  end
  if enginePromoteSeated ~= nil then pcall(enginePromoteSeated) end
  -- (the TTS teams the table set before the reload, remembered, so the game's end or a reset still takes them off)
  if ok and type(saved) == "table" and engineTtsTeamsLoad ~= nil then engineTtsTeamsLoad(saved.engineTtsTeams) end
  if ok and type(saved) == "table" and (saved.engineFx == "on" or saved.engineFx == "low" or saved.engineFx == "off") then engineFxMode = saved.engineFx end
  sweepEngineCards()
  restoreStash()
  -- (rigs of an older effect bundle than the links': replaced now, one destroyed every half second)
  pcall(engineFxRenewRigs)
  engineHello(false)
  -- the running game sent back on that hello was not drawn once, after a TTS relaunch with a big table still loading
  -- (hp-22 re-test 2026-10-28: the bridge's record has it sent; the table showed READY): ask again while nothing came
  local function askAgain(tries)
    Wait.time(function()
      if lastTable ~= nil then return end
      engineHello(true)
      if tries > 1 then askAgain(tries - 1) end
    end, 10)
  end
  askAgain(3)
end, 30)

-- The library is a real face-down deck holding as many cards as the engine says. Draws take cards off it toward
-- the hand; during a library search it holds exactly the cards you may pick, so right-click → Search works.
local libraryState = {}  -- colour -> { qty, key }
engineSearch = {}        -- colour -> cards the open prompt lets you pick from your library
engineSearchIds = {}        -- engine card id -> true while that card sits in a search deck
libraryAnimTo = {}          -- colour -> where cards leaving the library fly next (graveyard for a mill)
local libraryAnimUntil = {} -- colour -> os.clock() until which cards leaving the deck are our own draw animation
engineDrawFlown = {}        -- colour -> drawn cards on this board that fly as themselves (engineHandPlace)
-- How many cards the library loses at its new count (0 unless it is a plain deck on the table that shrinks): the
-- hand, placed before the library, flies that many new cards from it.
function engineLibraryDrop(color, count)
  local st, o = libraryState[color], engineObjs["library:" .. color]
  if st == nil or st.key ~= "plain" or o == nil or o.isDestroyed() or count >= st.qty then return 0 end
  return st.qty - count
end

local function libraryDeckData(color, count, candidates)
  local backKey = engineDeckKey(ENGINE_BACK, ENGINE_BACK)
  local objs, ids, decks = {}, {}, { [backKey] = deckEntry(ENGINE_BACK, ENGINE_BACK) }
  for _, c in ipairs(candidates or {}) do
    local d = engineCardData(c, "search")
    for k, e in pairs(d.CustomDeck) do decks[k] = e end
    objs[#objs + 1] = d
    ids[#ids + 1] = d.CardID
  end
  for _ = #objs + 1, math.max(count, #objs) do
    objs[#objs + 1] = { Name = "Card", Nickname = "Library card", GMNotes = "libcard", CardID = backKey * 100,
      CustomDeck = { [backKey] = decks[backKey] }, Transform = FLAT }
    ids[#ids + 1] = backKey * 100
  end
  return { Name = "Deck", Nickname = "Library", GMNotes = "engine:library:" .. color, Locked = true,
    DeckIDs = ids, CustomDeck = decks, ContainedObjects = objs, Transform = FLAT }
end

-- Linked and playable exile (2026-10-23, needs our Forge build: reports/MTG linked exile and zone quirks.md).
-- A card a seated player may play from exile or a graveyard (Tibalt, flashback, adventure, plot, foretell, Gonti,
-- impulse draw...) leaves its pile for that player's playable row, as Arena puts them beside the hand: face-up ones in
-- a public row on the wood strip between the player's mat and hand, centred on the hand (PLAYABLE_DEPTH), glowing (in front of the
-- small second hand zone it was half hidden under the big buttons, playtest 2026-10-26); ones others may not see (foretold, Gonti's face-down
-- card) inside that second hand zone, where TTS shows a card's face to its owner only. An exiled card linked to a
-- permanent still on the battlefield (Banishing Light, Valki, Arcane Bombardment, imprint) lies half-size under that
-- permanent, as Forge shows it, instead of in the pile. Dragging a playable card onto the battlefield plays it.
engineSpecial = {} -- engine card id -> "playable" | "linked" on the current board
-- (beside the hand, item 10 2026-11-10: the wood strip between the mat and the hand, measured on the real table: the
-- mat's near edge is 10.38 past its centre, the hand counter screen starts at 14.07 (White's z -25.81 and -29.5), so a
-- card 3.06 deep centred at 12.2 clears both; the row is centred on the hand, 2.3 apart, squeezed past 20.7 wide)
PLAYABLE_DEPTH, PLAYABLE_STEP, PLAYABLE_SPAN = 12.2, 2.3, 20.7
function engineMarkSpecial(m)
  engineSpecial = {}
  local onField = {}
  for _, pl in ipairs(m.players or {}) do for _, c in ipairs(pl.battlefield or {}) do onField[c.id] = pl.color end end
  local _, castOf, inHand = enginePlayableRows(m)
  for _, pl in ipairs(m.players or {}) do
    if pl.color ~= nil and Player[pl.color] ~= nil and Player[pl.color].seated then
      for _, c in ipairs(pl.playable or {}) do
        local stand = engineCastId(pl.color, c.id)
        if castOf[stand] ~= nil then engineSpecial[stand] = "playable"
        elseif inHand[c.id] == nil then engineSpecial[c.id] = "playable" end
      end
    end
  end
  for _, pl in ipairs(m.players or {}) do
    for _, c in ipairs(pl.exile or {}) do
      if engineSpecial[c.id] == nil and c.ew ~= nil and onField[c.ew] ~= nil then engineSpecial[c.id] = "linked" end
      -- (a face-up card with time counters, suspended: out of the pile, its counters on its own badge, enginePlaceSpecial)
      -- (and a caged one no permanent lies over, its cage counter on that badge: in the pile it showed neither its cage
      -- nor that it still gives its abilities, hand test Mairsil bug 6)
      if engineSpecial[c.id] == nil and (engineTimeCounters(c) > 0 or engineCageCounters(c) > 0) then engineSpecial[c.id] = "suspended" end
    end
  end
  engineLinkHost = onField
end
-- A suspended card's time counters (Rift Bolt, Ancestral Vision; readability audit B5: they showed only in the exile
-- pile's hover): a face-up exiled card's TIME counters, 0 for a face-down one. Such a card lies out of the exile pile,
-- half size, on the strip past the pile away from the library (SUSPEND_FIT: fwd, how far from the library along its
-- forward, the exile pile being at 4.16: 6.85 puts a half card's near edge 0.4 past the pile's far edge and its own far
-- edge 2.8 short of the commander zones' centres; step, sideways away from the mat between cards, `per` of them before
-- the next ones lie over them), with the badge a battlefield card has: "2 Time" counting down. Measured on the save's
-- geometry (White: library z -18.75, exile pile -14.59 with its far edge at -13.06, commander zones at -8.35, the mat's
-- edge 2.9 to the side); to confirm on the real table with tools/tts-shot.ps1.
SUSPEND_FIT = { fwd = 6.85, step = 1.25, per = 3 }
function engineTimeCounters(c)
  if c == nil or c.fd or c.n == nil then return 0 end
  for k, n in pairs(c.ctr or {}) do if string.upper(tostring(k)) == "TIME" then return tonumber(n) or 0 end end
  return 0
end
-- A caged card's cage counters (Mairsil, the Pretender's), 0 for a face-down one
function engineCageCounters(c)
  if c == nil or c.fd or c.n == nil then return 0 end
  for k, n in pairs(c.ctr or {}) do if string.upper(tostring(k)) == "CAGE" then return tonumber(n) or 0 end end
  return 0
end
function engineSuspendSpot(g, k)
  return onTable(g.lib + g.libFwd * SUSPEND_FIT.fwd - g.right * (SUSPEND_FIT.step * (k % SUSPEND_FIT.per)), 0.02 * math.floor(k / SUSPEND_FIT.per))
end
function engineWithoutSpecial(list)
  if next(engineSpecial) == nil then return list end
  local out = {}
  for _, c in ipairs(list) do if engineSpecial[c.id] == nil then out[#out + 1] = c end end
  return out
end
-- the hand cards the table lays in seated players' hands: id -> that player's colour; then a controlled player's hand
-- cards not in a seated hand, laid in the controller's second hand zone (engineCtlHands): id -> the controller's colour
function engineSeatHands(m)
  local out = {}
  for _, pl in ipairs(m.players or {}) do
    if pl.color ~= nil and pl.hand ~= nil and Player[pl.color] ~= nil and Player[pl.color].seated then
      for _, c in ipairs(pl.hand) do out[c.id] = pl.color end
    end
  end
  for _, pl in ipairs(m.players or {}) do
    local by = pl.ctlBy
    if by ~= nil and Player[by] ~= nil and Player[by].seated then
      for _, c in ipairs(pl.ctlHand or {}) do if out[c.id] == nil then out[c.id] = by end end
    end
  end
  return out
end
-- Each playable card goes into one row only: its controller's when that seat has it, else the first seat listing it
-- (Thief of Sanity's card, controlled by its owner, in its caster's row). A card in a seated player's hand stays in
-- that hand (Sen Triplets: its caster may cast the target's hand cards); the caster's row gets a stand-in of its own,
-- cast:<caster>:<id> (castOf: stand-in id -> the hand's colour), which casts the real card when dragged. The real card
-- was placed in the hand and again in the caster's row, and jumped onto the caster's mat from the second board on. A card an open scry holds stays in that
-- player's hand zone (engineScryPlace). Placing one card in several rows threw it across the table on every board:
-- Courser of Kruphix's revealed top card was in both players' rows, and each scry put it in Blue's hand zone, then
-- White's row, then Blue's (2026-11-08 20:23 game). -> rowOf (id -> the row's colour), castOf, and engineSeatHands(m),
-- which the callers need too.
function enginePlayableRows(m)
  local held, inHand = engineScryHeld(), engineSeatHands(m)
  local rowOf, castOf = {}, {}
  for _, pl in ipairs(m.players or {}) do
    local color = pl.color
    if color ~= nil and Player[color] ~= nil and Player[color].seated then
      for _, c in ipairs(pl.playable or {}) do
        if inHand[c.id] ~= nil then
          if inHand[c.id] ~= color then castOf[engineCastId(color, c.id)] = inHand[c.id] end
        elseif not held[c.id] and (rowOf[c.id] == nil or c.ctl == color) then rowOf[c.id] = color end
      end
    end
  end
  return rowOf, castOf, inHand
end
function enginePlaceSpecial(m, seen)
  if next(engineSpecial) == nil then return end
  local faceDown = {}
  for _, pl in ipairs(m.players or {}) do
    for _, z in ipairs({ "exile", "graveyard" }) do for _, c in ipairs(pl[z] or {}) do if c.fd then faceDown[c.id] = true end end end
  end
  local rowOf, castOf = enginePlayableRows(m)
  local shown = {} -- (a stand-in for a hand card nobody else sees goes in the second hand zone, as a face-down card)
  for _, pl in ipairs(m.players or {}) do for _, c in ipairs(pl.revealed or {}) do shown[c.id] = true end end
  for _, pl in ipairs(m.players or {}) do
    local color = pl.color
    local g = color and seatGeometry(color)
    local row = {}
    for _, c in ipairs(pl.playable or {}) do
      local stand = engineCastId(color, c.id)
      if rowOf[c.id] == color then row[#row + 1] = c
      elseif castOf[stand] ~= nil then
        if not shown[c.id] then faceDown[stand] = true end
        row[#row + 1] = engineStandIn(c, stand, "In " .. engineNameOf(castOf[stand]) .. "'s hand: drag it onto the battlefield to cast it")
      end
    end
    if g ~= nil and Player[color] ~= nil and Player[color].seated and #row > 0 then
      local side = Player[color].getHandTransform(2)
      local base = side and side.position or (g.handPos or g.mat)
      local k, public = 0, 0
      -- (pv: a library top only its owner may look at, from the bridge: private as a face-down card)
      for _, c in ipairs(row) do if not (faceDown[c.id] or c.fo or c.pv) then public = public + 1 end end
      local lat = g.handPos and (g.handPos - g.mat):dot(g.right) or 0
      local span = math.min(PLAYABLE_STEP * (public - 1), PLAYABLE_SPAN)
      local step = public > 1 and span / (public - 1) or 0
      for _, c in ipairs(row) do
        if faceDown[c.id] or c.fo or c.pv then
          place(c, base + Vector(0, 1, 0), Vector(0, g.rotY, 0), seen, color, { zone = "playable", color = color, hand2 = true })
        else
          local spot = onTable(g.mat + g.fwd * PLAYABLE_DEPTH + g.right * (lat + span / 2 - k * step), 0)
          k = k + 1
          place(c, spot, Vector(0, g.rotY, 0), seen, nil, { zone = "playable", color = color })
        end
      end
    end
  end
  local perHost, linkedOf = {}, {}
  -- (each host's count of linked cards first, for its fan's step: engineFanStep)
  for _, pl in ipairs(m.players or {}) do
    for _, c in ipairs(pl.exile or {}) do if engineSpecial[c.id] == "linked" then linkedOf[c.ew] = (linkedOf[c.ew] or 0) + 1 end end
  end
  for _, pl in ipairs(m.players or {}) do
    for _, c in ipairs(pl.exile or {}) do
      if engineSpecial[c.id] == "linked" then
        local hostColor = engineLinkHost[c.ew]
        local g = hostColor and seatGeometry(hostColor)
        local host = enginePlanned[c.ew]
        if g ~= nil and host ~= nil then
          perHost[c.ew] = (perHost[c.ew] or 0) + 1
          local n = perHost[c.ew]
          local step = engineFanStep(linkedOf[c.ew], ENGINE_FAN.linked)
          -- (up to ENGINE_FAN.linked.few of them side by side across the host's width, each name in sight, past that a
          -- diagonal fan: two caged cards under Mairsil lay 0.35 apart, one over the other's name, hand test Mairsil bug 5)
          local few = linkedOf[c.ew] <= ENGINE_FAN.linked.few
          local side = few and linkedOf[c.ew] > 1 and ENGINE_FAN.linked.across / (linkedOf[c.ew] - 1) or 0
          local across = few and side * (n - 1 - (linkedOf[c.ew] - 1) / 2) or step * (n - 1)
          local spot = host + g.fwd * (1.1 + ((few and linkedOf[c.ew] < 3) and 0 or step * (n - 1))) + g.right * across + Vector(0, -0.02 * n, 0)
          place(c, spot, Vector(0, g.rotY, c.fd and 180 or 0), seen, nil, { zone = "linked", color = hostColor, host = c.ew })
        end
      end
    end
  end
  -- (suspended cards, beside their owner's exile pile: engineSuspendSpot)
  for _, pl in ipairs(m.players or {}) do
    local g = pl.color and seatGeometry(pl.color)
    local k = 0
    for _, c in ipairs(pl.exile or {}) do
      if g ~= nil and engineSpecial[c.id] == "suspended" then
        place(c, engineSuspendSpot(g, k), Vector(0, g.rotY, 0), seen, nil, { zone = "suspended", color = pl.color })
        k = k + 1
      end
    end
  end
end
-- Hand cards shown to everyone (the bridge's revealed list: Revelation's "Players play with their hands revealed", Sen
-- Triplets): face up, half size and locked, in the grid row between the creatures and the other permanents of the
-- owner's mat, which nothing else uses (attachments and linked cards reach into it by about a third). Each is an
-- object of its own, "reveal:<id>", so the real hand card stays in the hand; one no longer listed goes with the
-- board's sweep (engineRender). An AI's hand shows too: the strip doesn't need a seated player.
REVEAL_ROW, REVEAL_STEP = 1, 1.3
function engineRevealStrip(m, seen)
  for _, pl in ipairs(m.players or {}) do
    local g = pl.color and seatGeometry(pl.color)
    local n = #(pl.revealed or {})
    if g ~= nil and n > 0 then
      -- (as wide as the battlefield's rows at most: a long hand is squeezed)
      local step = math.min(REVEAL_STEP, (GRID.perRow - 1) * GRID.colStep / math.max(1, n - 1))
      for k, c in ipairs(pl.revealed) do
        local r = engineStandIn(c, "reveal:" .. tostring(c.id), "Revealed: in " .. engineNameOf(pl.color) .. "'s hand")
        local spot = onTable(g.mat + g.right * (GRID.colStart - (k - 1) * step) + g.fwd * (REVEAL_ROW * GRID.rowStep + GRID.rowStart), 0.02)
        place(r, spot, Vector(0, g.rotY, 0), seen, nil, { zone = "revealed", color = pl.color })
      end
    end
  end
end
-- Mills, as the table's own Mill button does them (its mill1: each card turns face up and slides to the graveyard, a
-- moment apart; the player, 2026-10-22). A mill is a new card in a graveyard that wasn't anywhere public before,
-- while that player's library shrank. Cards held for the player (enginePending, up to 5, Auto off) come off the library
-- turning face up onto the fan (place) and slide into the graveyard pile when released (engineZonePile takes them in);
-- the others (Auto on, bigger mills, AI players) fly face up from the library to the graveyard as stand-ins, the first
-- MILL_FLY of them, MILL_GAP apart, while the graveyard pile already holds them.
engineMillNow = {}   -- colour -> cards milled on this board (the library takes as many off without flying them)
MILL_FLY, MILL_GAP, MILL_TIME = 5, 0.25, 0.6
DRAW_TIME, DRAW_GAP = 0.6, 0.15 -- a drawn card's slide from the library to the hand, and the wait between two (place)
function engineMillDetect(m)
  for _, pl in ipairs(m.players or {}) do
    local color = pl.color
    local diff = color ~= nil and engineBoardDiffs[color] or nil
    local milled = {}
    for _, c in ipairs(diff and diff.fresh or {}) do
      if #milled < diff.drop then milled[#milled + 1] = c end
    end
    if #milled > 0 then
      engineMillNow[color] = #milled
      local held = {}
      for _, id in ipairs((enginePending[color] or {}).mill or {}) do held[id] = true end
      local g = seatGeometry(color)
      local k = 0
      for _, c in ipairs(milled) do
        if not held[c.id] and k < MILL_FLY and g ~= nil and not engineAnimOff then
          k = k + 1
          engineMillFly(c, g, (k - 1) * MILL_GAP)
        end
      end
    end
  end
end
-- one stand-in card: face down on the library, turning face up as it slides onto the graveyard, then gone
function engineMillFly(c, g, delay)
  Wait.time(function()
    local data = engineCardData(c)
    data.GMNotes = "enginefx"
    op("spawn")
    spawnObjectData({ data = data, position = g.lib + Vector(0, 1.6, 0), rotation = Vector(0, g.rotY, 180), callback_function = function(obj)
      engineSlideAway(obj, g.grave + Vector(0, 1.2, 0), MILL_TIME + 0.3, true, Vector(0, g.rotY, 0))
    end })
  end, math.max(delay, 0.01))
end
-- A card leaving the table by sliding somewhere and going: a milled card's stand-in, a stray card joining its pile.
-- (rot: it turns as it goes; fast: TTS's quick smooth move)
function engineSlideAway(obj, pos, after, fast, rot)
  obj.setLock(true)
  if rot ~= nil then obj.setRotationSmooth(rot, false, true) end
  obj.setPositionSmooth(pos, false, fast == true)
  Wait.time(function() if obj ~= nil and not obj.isDestroyed() then engineDispose(obj) end end, after)
end
function engineLibraryDeck(color, g, count, seen)
  local id = "library:" .. color
  seen[id] = true
  engineMeta[id] = { zone = "library", color = color }
  local flownNow = engineDrawFlown[color] or 0 -- (this board's only)
  engineDrawFlown[color] = nil
  local candidates = engineSearch[color]
  local key = candidates and ("search:" .. tostring(#candidates)) or "plain"
  local st = libraryState[color]
  local o = engineObjs[id]
  local alive = o ~= nil and not o.isDestroyed()
  if alive and st ~= nil and st.key == key and st.qty == count then return end
  if engineSpawning[id] then
    -- a deck is already on its way; when it arrives it checks it is still current (see below)
    libraryState[color] = { qty = count, key = key, pendingRebuild = true }
    return
  end
  -- Draws: take the difference off the top toward the hand (the real card appears there), no rebuild.
  if alive and st ~= nil and st.key == "plain" and key == "plain" and o.type == "Deck" and count < st.qty and count >= 2 then
    libraryAnimUntil[color] = os.clock() + 2
    local target = (libraryAnimTo[color] or g.handPos or g.lib) + Vector(0, 2, 0)
    libraryAnimTo[color] = nil
    -- (milled cards leave as their own face-up cards, engineMillDetect: their plain backs just go, without flying to
    -- the hand as they used to)
    local milled = math.min(engineMillNow[color] or 0, st.qty - count)
    engineMillNow[color] = nil
    -- (drawn cards flying as themselves, engineHandPlace: their plain backs just go too)
    local quietN = milled + flownNow
    for k = 1, math.min(st.qty - count, o.getQuantity() - 1) do
      local quiet = k <= quietN
      op("take") o.takeObject({ position = quiet and (o.getPosition() + Vector(0, -3, 0)) or target, smooth = not quiet, callback_function = function(card)
        Wait.time(function() if card ~= nil and not card.isDestroyed() then engineDispose(card) end end, quiet and 0 or 0.6)
      end })
    end
    st.qty = count
    return
  end
  -- Cards added (put on the bottom, a mulligan's cards back): ONE object goes in, a plain card or a deck of them, built
  -- as the library's own plain backs. (Several cards spawned on one spot merged into their own unnamed deck lying on
  -- the library instead, real table 2026-11-06: the debug setup's dealt hand of 7; "mtg reset" left it there.)
  if alive and st ~= nil and st.key == "plain" and key == "plain" and o.type == "Deck" and count > st.qty then
    local add = libraryDeckData(color, count - st.qty)
    if #add.ContainedObjects == 1 then add = add.ContainedObjects[1] end
    add.Nickname, add.GMNotes, add.Locked = "Library card", "libcard", nil
    op("libAdd")
    spawnObjectData({ data = add, position = o.getPosition() + Vector(0, 2, 0), rotation = Vector(0, g.rotY, 180), callback_function = function(obj)
      if o == nil or o.isDestroyed() then engineDispose(obj) return end -- (the library was replaced meanwhile)
      engineEntering[obj.getGUID()] = true
      enginePutInDeck(o, obj) -- (a deck put into a deck merges its cards in: TTS's putObject "works for ... decks")
    end })
    st.qty = count
    return
  end
  if alive then engineDispose(o) end
  engineObjs[id] = nil
  libraryState[color] = { qty = count, key = key }
  engineSearchIds = {}
  for _, c in ipairs(candidates or {}) do engineSearchIds[c.id] = true end
  if count <= 0 and not candidates then return end
  local data
  if count + #(candidates or {}) <= 1 and not candidates then
    data = engineCardData({ id = id, n = "Library", tl = "1 card", cmc = 0, f = ENGINE_BACK, b = ENGINE_BACK })
  else
    data = libraryDeckData(color, count, candidates)
  end
  engineSpawning[id] = true
  local built, gen = libraryState[color], engineGen
  op("deckSpawn") spawnObjectData({ data = data, position = onTable(g.lib, 0.3), rotation = Vector(0, g.rotY, 180), callback_function = function(obj)
    -- (a callback from an earlier game: registering it locked a trashed deck and its keepOnly could throw away the next
    -- game's library)
    if engineSpawnStale(gen, obj, id) then return end
    engineSpawning[id] = nil
    local now = libraryState[color]
    if now ~= built and now ~= nil and now.pendingRebuild then
      -- the library changed while this deck was spawning: replace it with an up-to-date one
      engineDispose(obj)
      libraryState[color] = nil
      if lastTable ~= nil then engineRender(lastTable) end
      return
    end
    engineObjs[id] = obj
    obj.setLock(true)
    keepOnly(id, obj)
    -- a library holding a search's candidates (face down, with names): only its owner sees it, so nobody else can
    -- right-click → Search it or pull a card out that would answer the owner's search
    if candidates then
      local others = {}
      for _, c in ipairs(Player.getAvailableColors()) do if c ~= color then others[#others + 1] = c end end
      others[#others + 1] = "Grey"
      obj.setInvisibleTo(others)
    end
  end })
end

-- Cards leaving a library deck: the chosen card of a search becomes the player's pick; anything else goes back.
local libraryLeaveBefore = onObjectLeaveContainer
function onObjectLeaveContainer(container, obj)
  local gm = container ~= nil and tostring(container.getGMNotes()) or ""
  local color = gm:match("^engine:library:(%a+)$")
  if ENGINE_MODE and color ~= nil and obj ~= nil then
    local ogm = tostring(obj.getGMNotes())
    local cid = ogm:match("^engine:(.+)$")
    if cid ~= nil and engineSearchIds[cid] and engineSearch[color] ~= nil then
      engineCardEntry(cid, obj, nil, { held = true }) -- the engine will say where it goes next
      engineSend("intent", { color = color, kind = "choose", id = cid })
      return
    end
    if ogm == "libcard" and libraryAnimUntil[color] ~= nil and os.clock() < libraryAnimUntil[color] then return end
    tell(color, "The engine draws and shuffles your library; cards go back in.")
    Wait.frames(function()
      if obj ~= nil and not obj.isDestroyed() then engineDispose(obj) end
      libraryState[color] = nil
      local lib = engineObjs["library:" .. color]
      if lib ~= nil and not lib.isDestroyed() then engineDispose(lib) end
      engineObjs["library:" .. color] = nil
      for _, x in ipairs(getObjects()) do if tostring(x.getGMNotes()) == "libcard" then engineDispose(x) end end
      if lastTable ~= nil then engineRender(lastTable) end
    end, 1)
    return
  end
  if libraryLeaveBefore ~= nil then return libraryLeaveBefore(container, obj) end
end

-- Graveyard and exile are real face-up decks (right-click → Search to look through them). One card is a plain card;
-- two or more become a deck. A card arriving from elsewhere slides onto the pile first, then joins the deck.
engineInPile = {}           -- engine card id -> true while the card sits inside a graveyard/exile deck
local pileState = {}        -- "graveyard:White" -> key of the cards it was built with
engineChoosable = {}        -- colour -> { [engine card id] = true } cards the open prompt lets you pick from a pile

local pileIds = {}   -- "graveyard:White" -> card ids the pile deck holds, in order
engineEntering = {}  -- object GUID -> true while the renderer itself puts that card into a pile deck

-- A card joining an existing pile goes into that deck (putObject): no new deck, no destroyed objects. Rebuilding the
-- whole pile for every card made Unity's clean-up passes (265-400 ms freezes) grow with each game.
pileRepairAt = {} -- pile id -> os.clock() of its last repair
local function addToPile(deck, c)
  engineInPile[c.id] = true
  local single = engineObjs[c.id]
  engineObjs[c.id] = nil
  local pileId = (deck ~= nil and not deck.isDestroyed()) and tostring(deck.getGMNotes()):gsub("^engine:", "") or nil
  -- (its zone now, for a drop of it before it is in: it read as a hand card, and Rancor dragged from beside the pile was
  -- asked to be cast and then discarded, 2026-11-08 23:39 and 23:52)
  local pz, pc = tostring(pileId):match("^(%a+):(%a+)$")
  if pz ~= nil then engineMeta[c.id] = { zone = pz, color = pc } end
  -- a few frames later the card must be inside the pile; if the pile was replaced meanwhile or the put didn't take,
  -- redraw the pile from the engine's list so the card can't get lost (it once vanished with an old pile deck)
  -- (a check that can't decide yet looks again, up to 6 times half a second apart: giving up at the first "not yet"
  -- left a card missing for good when its pile was being redrawn or another repair had just run)
  local gen = engineGen
  -- The object put in, still there once the card is in the pile: a stray copy nothing moves any more (Rancor lay beside
  -- Blue's graveyard for 48 minutes, discarded while Blue was dragging it, 2026-11-08 23:39). Only one provably left
  -- behind: alive, still its card's, not that card's object again, lying loose on the table (getObjectFromGUID finds no
  -- object inside a container, so a reference real TTS kept to the card it merged is never it), in nobody's grip, and
  -- seen so on two checks half a second apart. A held one is looked at again.
  local seenStray = false
  local function strayLeft(later)
    if single == nil or single.isDestroyed() or engineObjs[c.id] == single then return false end
    if tostring(single.getGMNotes()) ~= "engine:" .. c.id then return false end
    if getObjectFromGUID(single.getGUID()) == nil then return false end
    local held = single.held_by_color
    if held ~= nil and held ~= "" then
      seenStray = false
      later()
      return false
    end
    if not seenStray then
      seenStray = true
      later()
      return false
    end
    return true
  end
  local function verify(attempt)
    attempt = attempt or 1
    local function later() if attempt < 6 then Wait.frames(function() verify(attempt + 1) end, 30) end end
    Wait.frames(function()
      if pileId == nil or lastTable == nil or gen ~= engineGen then return end
      -- a pile being rebuilt is spawned from the engine's full list: check again once it is there (checking during
      -- it made the repair rebuild the pile again and again, and the whole graveyard went missing)
      if engineSpawning[pileId] then later() return end
      local d = engineObjs[pileId]
      if d == nil or d.isDestroyed() then later() return end
      if d.type ~= "Deck" then return end -- drawn another way (a one-card pile is the card itself)
      for _, e in ipairs(d.getObjects() or {}) do
        if e.gm_notes == "engine:" .. c.id then
          -- in the pile: the object put in is disposed only if it was provably left behind (strayLeft)
          if strayLeft(later) then
            op("pileStray")
            engineDispose(single)
          end
          return
        end
      end
      if engineObjs[c.id] ~= nil then return end -- it is drawn as its own object after all
      -- still in this pile in the engine's game? (it may have moved on since)
      local zone, color = pileId:match("^(%a+):(%a+)$")
      local still = false
      for _, pl in ipairs(lastTable.players or {}) do
        if pl.color == color then for _, x in ipairs(pl[zone] or {}) do if x.id == c.id then still = true end end end
      end
      if not still then return end
      if (pileRepairAt[pileId] or -100) > os.clock() - 3 then later() return end -- at most one repair per pile every 3 s
      pileRepairAt[pileId] = os.clock()
      op("pileRepair")
      print("[engine] pile repair: " .. tostring(c.n or c.id) .. " was missing from " .. pileId)
      if engineRebuildPile ~= nil then engineRebuildPile(pileId) end
    end, 6)
  end
  local function put(obj)
    if obj == nil or obj.isDestroyed() then verify() return end
    if deck == nil or deck.isDestroyed() then verify() return end
    engineEntering[obj.getGUID()] = true
    enginePutInDeck(deck, obj)
    verify()
  end
  if single ~= nil and not single.isDestroyed() then
    if engineInHand[c.id] then
      -- cards held in a hand are lifted out first; the hand would keep re-taking them
      engineInHand[c.id] = nil
      single.setPosition(deck.getPosition() + Vector(0, 2, 0))
      Wait.frames(function() put(single) end, 1)
    else
      put(single)
    end
  else
    op("pileSpawn")
    -- (built as the cards a pile deck is built from: it goes straight in, so it needs no lock and no engine tag)
    spawnObjectData({ data = engineCardData(c, "inside"), position = deck.getPosition() + Vector(0, 2, 0), callback_function = put })
  end
end

-- Cards that LEFT a pile (reanimated, cast from exile, ...) are taken out of the pile deck before the board is
-- drawn: the taken card becomes the object that moves to its new place, so nothing is respawned or rebuilt.
-- A pile deck taken down to one card turns into that card (TTS's deck.remainder): it becomes the remaining card's
-- object and the pile is no deck any more. After the table's own takes (engineTakeFromPiles) and a player's pick.
function enginePileRemainder(id, deck)
  local rem = deck ~= nil and deck.remainder or nil
  if rem == nil then return false end
  -- (only an engine card becomes a card's object: anything else left in a pile, a card a player dropped into it, stays
  -- as it is; the pile is no deck any more either way)
  local gm = tostring(rem.getGMNotes())
  if gm:sub(1, 7) == "engine:" then engineCardEntry(gm:sub(8), rem) end
  engineObjs[id] = nil
  pileState[id], pileIds[id] = nil, nil
  return true
end
function engineTakeFromPiles(m)
  for _, pl in ipairs(m.players or {}) do
    for _, zone in ipairs({ "graveyard", "exile" }) do
      local id = zone .. ":" .. tostring(pl.color)
      local old, deck = pileIds[id], engineObjs[id]
      if old ~= nil and deck ~= nil and not deck.isDestroyed() and deck.type == "Deck" and not engineSpawning[id] then
        local now, nowIds = {}, {}
        for _, c in ipairs(pl[zone] or {}) do now[c.id] = true nowIds[#nowIds + 1] = c.id end
        local removed, kept = {}, {}
        for _, cid in ipairs(old) do if now[cid] then kept[#kept + 1] = cid else removed[#removed + 1] = cid end end
        -- only when the rest of the pile is unchanged (same cards, same order) and something stays behind
        local same = #kept == #nowIds and #kept >= 1 and #removed > 0
        for i = 1, #kept do if kept[i] ~= nowIds[i] then same = false break end end
        if same then
          -- (by its place in the deck, read again for each card: cards inside a deck can share a guid, and a take by guid
          -- took the first of them, a Swamp, for Bayek of Siwa; that Swamp then read as a player's "Look only", hp-07
          -- #42 2026-10-27)
          -- (read once and taken from the highest index down, so a take never moves a later one, suite review)
          local takes, want = {}, {}
          for _, cid in ipairs(removed) do want["engine:" .. cid] = cid end
          for _, e in ipairs(deck.getObjects() or {}) do
            local cid = want[tostring(e.gm_notes)]
            if cid ~= nil then takes[#takes + 1] = { cid = cid, at = e.index } end
          end
          table.sort(takes, function(a, b) return a.at > b.at end)
          for _, t in ipairs(takes) do
            if deck ~= nil and not deck.isDestroyed() then
              engineTakingOut[t.cid] = true -- (the table's own take: not a player's, see onObjectLeaveContainer)
              local obj = deck.takeObject({ index = t.at, position = deck.getPosition() + Vector(0, 1.5, 0), smooth = false })
              if obj ~= nil then
                engineCardEntry(t.cid, obj)
                op("pileTake")
              else engineTakingOut[t.cid] = nil end
            end
          end
          -- a deck taken down to one card turns into that card (enginePileRemainder)
          if not enginePileRemainder(id, deck) then
            pileIds[id] = kept
            pileState[id] = table.concat(kept, ",")
          end
        end
      end
    end
  end
end

-- A card the pile already holds that is still a separate object on the table (taken from a search and dropped short
-- of the pile, then put there by the engine: it stayed where it lay, locked, 2026-10-21): it slides onto the pile and
-- goes away, as the cards a new pile is built from do.
function enginePileStrays(cards, base)
  for _, c in ipairs(cards) do
    local single = engineObjs[c.id]
    if single ~= nil and not single.isDestroyed() then
      engineObjs[c.id] = nil
      engineSlideAway(single, onTable(base, 0.3), 0.6)
    end
  end
end
-- A pile deck's hover text: what its cards can still do there and their counters (the bridge's notes; a card inside
-- a deck shows none of its own), newest first as the pile lies. Set on the deck as it changes, so a suspended card's
-- time counters count down without the pile being rebuilt.
function enginePileNotes(cards)
  local lines = {}
  for i = #cards, 1, -1 do
    local c = cards[i]
    if c.nt ~= nil and #c.nt > 0 then lines[#lines + 1] = "[b]" .. tostring(c.n or "A card") .. "[/b]: " .. table.concat(c.nt, "; ") end
  end
  return (table.concat(lines, "\n"):gsub('"', "'"))
end
function enginePileDescribe(id, notes)
  local o = engineObjs[id]
  if o ~= nil and not o.isDestroyed() and o.type == "Deck" and o.getDescription() ~= notes then o.setDescription(notes) end
end
function engineZonePile(color, zone, cards, base, rotY, seen)
  local id = zone .. ":" .. color
  seen[id] = true
  engineMeta[id] = { zone = zone .. "pile", color = color }
  if #cards <= 1 then
    -- a single card is an ordinary engine card
    local o = engineObjs[id]
    if o ~= nil and not o.isDestroyed() then engineDispose(o) end
    engineObjs[id], pileState[id], pileIds[id] = nil, nil, nil
    engineSpawning[id] = nil -- (a spawn still waiting for its 0.5 s finds the pile gone and builds no deck)
    for _, c in ipairs(cards) do
      engineInPile[c.id] = nil
      place(c, onTable(base), Vector(0, rotY, c.fd and 180 or 0), seen, nil, { zone = zone, color = color })
    end
    return
  end
  local notes = enginePileNotes(cards)
  local ids = {}
  for _, c in ipairs(cards) do ids[#ids + 1] = c.id end
  local key = table.concat(ids, ",")
  local o = engineObjs[id]
  if pileState[id] == key and (engineSpawning[id] or (o ~= nil and not o.isDestroyed())) then
    for _, c in ipairs(cards) do seen[c.id] = true end
    enginePileStrays(cards, base)
    enginePileDescribe(id, notes)
    return
  end
  local old = pileIds[id]
  if old ~= nil and #ids > #old and o ~= nil and not o.isDestroyed() and o.type == "Deck" and not engineSpawning[id] then
    local same = true
    for i = 1, #old do if ids[i] ~= old[i] then same = false break end end
    if same then
      for i = #old + 1, #cards do addToPile(o, cards[i]) end
      pileState[id], pileIds[id] = key, ids
      for _, c in ipairs(cards) do seen[c.id] = true end
      enginePileStrays(cards, base)
      enginePileDescribe(id, notes)
      return
    end
  end
  -- cards that are still separate objects slide onto the pile, then disappear into the new deck
  for _, c in ipairs(cards) do
    seen[c.id] = true
    local single = engineObjs[c.id]
    if single ~= nil and not single.isDestroyed() then
      engineObjs[c.id] = nil
      engineSlideAway(single, onTable(base, 0.3), 0.6)
    end
    engineInPile[c.id] = true
  end
  if o ~= nil and not o.isDestroyed() then engineDispose(o) end
  engineObjs[id] = nil
  pileState[id] = key
  pileIds[id] = ids
  local decks, objs, deckIds = {}, {}, {}
  for i = #cards, 1, -1 do -- newest first: the top of a face-up deck is the card you see
    local n = #objs + 1
    objs[n] = engineCardData(cards[i], "inside")
    for k, e in pairs(objs[n].CustomDeck) do decks[k] = e end
    deckIds[n] = objs[n].CardID
  end
  local data = { Name = "Deck", Nickname = (zone == "graveyard" and "Graveyard" or "Exile"), Description = notes, GMNotes = "engine:" .. id,
    Locked = true, DeckIDs = deckIds, CustomDeck = decks, ContainedObjects = objs, Transform = FLAT }
  engineSpawning[id] = key -- (the key it spawns for: a stale callback must not clear a newer spawn's flag)
  local gen = engineGen
  Wait.time(function()
    if gen ~= engineGen then return end -- the game ended meanwhile (its flags went with it)
    if pileState[id] ~= key then -- a newer version of this pile (or a one-card pile) took over: it owns the flag, no deck for this one
      if engineSpawning[id] == key then engineSpawning[id] = nil end
      return
    end
    op("deckSpawn") spawnObjectData({ data = data, position = onTable(base, 0.2), rotation = Vector(0, rotY, 0), callback_function = function(obj)
      if engineSpawning[id] == key then engineSpawning[id] = nil end
      if pileState[id] ~= key then engineDispose(obj) return end -- a newer version of this pile is on its way
      engineObjs[id] = obj
      obj.setLock(true)
      keepOnly(id, obj)
    end })
  end, 0.5)
end

-- Per-game bookkeeping reset: forgets the pile states and the group, split, mana and glow marks of the finished game
-- (ids repeat in the next game, so no mark may outlive this one).
function enginePileReset()
  engineTakingOut = {} -- (ids repeat in the next game: no mark may outlive this one)
  for k in pairs(pileState) do pileState[k] = nil end
  for k in pairs(pileIds) do pileIds[k] = nil end
  engineInPile = {}
  engineGroupOf = {}
  engineGroupKey = {}
  engineGroupList = {}
  engineSubDrawn = {}
  engineCombatHeld = {}
  engineSplit = {}
  engineAutoMana = nil
  engineStackGlow = {}
  engineBaseGlow = {}
  engineManualLanded = {}
  engineManualPlay = {}
end

-- Throws a pile deck away and redraws it from the engine state, clearing loose copies of its cards first
-- (pulling a card out of a 2-card deck leaves TTS with two loose cards).
function engineRebuildPile(id)
  pileState[id] = nil
  local o = engineObjs[id]
  if o ~= nil and not o.isDestroyed() then engineDispose(o) end
  engineObjs[id] = nil
  for _, x in ipairs(getObjects()) do
    local cid = tostring(x.getGMNotes()):match("^engine:(.+)$")
    if cid ~= nil and (engineInPile[cid] or x.getGMNotes() == "engine:" .. id) and engineObjs[cid] ~= x then engineDispose(x) end
  end
  if lastTable ~= nil then Wait.frames(function() if lastTable ~= nil then engineRender(lastTable) end end, 2) end
end

-- A deck nobody named, made only of engine cards: loose engine cards that landed on each other and merged (TTS merges
-- cards spawned or dropped on one spot). Its cards are hidden from every sweep, which looks for loose "engine:<id>"
-- objects (Malevolent Rumble and Bojuka Bog lay on White's graveyard as one after Bojuka Bog exiled the rest, real game
-- 2026-12-05). It goes, and the piles that should hold its cards are redrawn from the engine's list (the board is drawn
-- again when none does). A deck holding anything else (a player's own deck) is left alone; a held one is looked at again.
function engineStrayDeckCheck(obj, tries)
  tries = tries or 0
  Wait.frames(function()
    if obj == nil or obj.isDestroyed() or obj.type ~= "Deck" or lastTable == nil then return end
    if tostring(obj.getGMNotes()):find("^engine") then return end
    if obj.held_by_color ~= nil and obj.held_by_color ~= "" then
      if tries < 20 then engineStrayDeckCheck(obj, tries + 1) end
      return
    end
    local inside = obj.getObjects() or {}
    if #inside == 0 then return end
    local piles = {}
    for _, e in ipairs(inside) do
      local cid = tostring(e.gm_notes or ""):match("^engine:(.+)$")
      if cid == nil then return end
      for pid, list in pairs(pileIds) do
        for _, x in ipairs(list) do if x == cid then piles[pid] = true end end
      end
    end
    op("strayDeck")
    engineDispose(obj)
    local any = false
    for pid in pairs(piles) do any = true engineRebuildPile(pid) end
    if not any then engineRender(lastTable) end
  end, 2)
end

-- Cards pulled out of a graveyard/exile deck: the pick for an open prompt, otherwise the pile is redrawn.
-- engineTakingOut: engine card ids the table itself takes out (a card the engine moved out of the pile): those are not
-- the player's, who was told "Look only" when Kenrith returned Hero of Iroas from the graveyard (hp-07 #42 2026-10-27).
-- By card id, not guid: a card leaving a deck can get a new guid when its old one is taken.
engineTakingOut = {}
local pileLeaveBefore = onObjectLeaveContainer
function onObjectLeaveContainer(container, obj)
  local gm = container ~= nil and tostring(container.getGMNotes()) or ""
  local zone, color = gm:match("^engine:(%a+):(%a+)$")
  local takenId = obj ~= nil and tostring(obj.getGMNotes()):match("^engine:(.+)$") or nil
  if takenId ~= nil and engineTakingOut[takenId] then
    engineTakingOut[takenId] = nil
    if pileLeaveBefore ~= nil then return pileLeaveBefore(container, obj) end
    return
  end
  -- (not while a manual fix is being edited: taking a card out of a pile is how a fix moves it; the handler threw it
  -- back, found by the fake table once it fired this event as TTS does, hp-07 #42 2026-10-27)
  if ENGINE_MODE and not ENGINE_FIX_EDIT and (zone == "graveyard" or zone == "exile") and obj ~= nil then
    local cid = tostring(obj.getGMNotes()):match("^engine:(.+)$")
    local chooser = nil
    for c, set in pairs(engineChoosable) do if cid ~= nil and set[cid] then chooser = c end end
    if chooser ~= nil then
      engineCardEntry(cid, obj, nil, { held = true }) -- the engine says where it goes next
      -- (picked out of a 2-card pile: the card left is loose now, and stayed on the table as a stray copy)
      enginePileRemainder(zone .. ":" .. color, container)
      engineSend("intent", { color = chooser, kind = "choose", id = cid })
      return
    end
    tell(color, "Look only: the engine moves cards out of the " .. zone .. " when an effect lets you.")
    Wait.frames(function()
      if obj ~= nil and not obj.isDestroyed() then engineDispose(obj) end
      engineRebuildPile(zone .. ":" .. color)
    end, 1)
    return
  end
  if pileLeaveBefore ~= nil then return pileLeaveBefore(container, obj) end
end

-- Nothing merges into the engine's own library / graveyard / exile decks by physics (a card sliding onto a pile
-- while it is rebuilt would otherwise be swallowed); the engine decides what those decks contain.
local tryEnterBefore = tryObjectEnterContainer
function tryObjectEnterContainer(container, obj)
  if obj ~= nil and engineEntering[obj.getGUID()] then return true end
  if ENGINE_MODE and container ~= nil then
    local gm = tostring(container.getGMNotes())
    if gm:find("^engine:library:") or gm:find("^engine:graveyard:") or gm:find("^engine:exile:") then return false end
    -- one engine card dropped onto another (rearranging your lands) made TTS merge them into a deck: both cards
    -- vanished until the table broke the deck up and drew them again (the "stacking glitch", playtest 2026-10-24).
    -- They don't merge now; the card just lies on the other.
    if gm:find("^engine:engine%-card%-") and obj ~= nil and isEngineCard(obj) then
      if engineTableLog ~= nil then engineTableLog(nil, "kept " .. tostring(obj.getName():match("^[^\n]*")) .. " from stacking into " .. tostring(container.getName():match("^[^\n]*"))) end
      return false
    end
  end
  if tryEnterBefore ~= nil then return tryEnterBefore(container, obj) end
  return true
end

-- ───────── profiling (read engineProfile over the debug channel) ─────────
-- Times the table's main engine handlers; slow calls are what players feel as a frame hitch.
engineProfile = { calls = {}, total = {}, max = {}, slow = {}, recent = {}, hitches = {}, sect = {}, frames = 0, uiCalls = 0 }

-- Frame-hitch recorder: a frame over 50 ms is logged with the engine handlers that ran just before it (TTS does
-- UI layout and spawning after a script returns, so that cost lands in the following frame).
function onUpdate()
  local P = engineProfile
  P.frames = P.frames + 1
  local dt = Time.delta_time -- Unity caps this at 0.15 s, so 150 means "150 ms or more"
  if dt > 0.05 and #P.hitches < 60 then
    local ops = {}
    for k, v in pairs(engineOps) do ops[#ops + 1] = k .. "=" .. v end
    P.hitches[#P.hitches + 1] = string.format("%.0fms after [%s] ui=%d ops{%s}", dt * 1000, table.concat(P.recent, ","), P.uiCalls, table.concat(ops, " "))
  end
  P.recent = {}
  P.uiCalls = 0
  engineOps = {}
  if ENGINE_MODE then engineFlipGuardTick() elseif engineFlipGuard.snap ~= nil then engineFlipGuardDrop() end
end

-- ───────── flip guard: the top menu's Flip (table flip) while engine mode is on ─────────
-- TTS gives Lua no event for its Flip and no way to cancel or disable it, and its "Table Flip" permission never applies
-- to the host or promoted players (in engine mode every seated player is promoted, enginePromoteSeated). Measured live
-- 2026-11-14: a flip throws the table object over and down (it falls for ever), and with it ~113 of ~139 objects, 109
-- of them locked (locks don't hold); TTS never puts anything back. So while engine mode is on, every frame looks at the
-- table object (one getPosition and one getRotation, nothing per object); once it has moved or turned, the table goes
-- back, the furniture goes back from a snapshot, and the bridge is asked for the board again (the "hello" a table
-- sends again after a reload: the running game's full resend), which draws the engine cards exactly.
-- The snapshot is the locked objects that aren't engine cards (playmats, counters, zones, tiles, the setup tile, the
-- effect and sound bundles), taken when engine mode goes on and again every 3 s (one scan of the objects then, never
-- per frame); engine cards are left to the bridge's redraw. Unlocked objects are not put back (a player's own moves are
-- theirs). An object the flip destroyed (fell through the floor in the frame it moved, as the templates parked under
-- the table did live) is spawned again from the copy the snapshot keeps of each piece (getJSON once per GUID).
-- Engine mode off: no guard, the table works like the original.
-- (The user, 2026-11-14: "make the flip the table button not work when engine mode is on".)
engineFlipGuard = { snap = nil, obj = nil, pos = nil, rot = nil, frame = 0, toldAt = nil, flips = 0, lost = 0 }
do
  local G = engineFlipGuard
  local SNAP_FRAMES = 180    -- the snapshot is taken again every 3 s (60 frames a second)
  local MOVED, TURNED = 0.05, 0.5 -- how far the table may be off (units, degrees) before it counts as flipped
  local function angleOff(a, b)
    local d = math.abs(a - b) % 360
    if d > 180 then d = 360 - d end
    return d
  end
  local function furniture(o)
    if not o.getLock() then return false end
    local gm = tostring(o.getGMNotes())
    return gm:find("^engine:") == nil or engineIsBundleObject(gm)
  end
  -- the table object and how it stands, and the furniture where it is now (taken only while the table stands)
  function engineFlipGuardSnapshot()
    local t = Tables.getTableObject()
    if t ~= G.obj then G.obj, G.pos, G.rot = t, t ~= nil and t.getPosition() or nil, t ~= nil and t.getRotation() or nil end
    local snap = {}
    G.json = G.json or {}
    for _, o in ipairs(getObjects()) do
      if furniture(o) then
        -- (each piece's copy once, by GUID: what a flip destroys is spawned again from it. Measured live 2026-11-14: a
        -- flip destroyed the City's Blessing and Day templates parked under the table)
        local guid = o.getGUID()
        if G.json[guid] == nil then G.json[guid] = o.getJSON() end
        snap[#snap + 1] = { o = o, guid = guid, pos = o.getPosition(), rot = o.getRotation() }
      end
    end
    G.snap = snap
    G.frame = 0
  end
  function engineFlipGuardDrop()
    G.snap, G.obj, G.pos, G.rot, G.json = nil, nil, nil, nil, nil
  end
  -- the table and the furniture back where the snapshot has them, still and locked
  function engineFlipGuardPutBack()
    local zero = Vector(0, 0, 0)
    local t = G.obj
    if t ~= nil and not t.isDestroyed() then
      t.setVelocity(zero) t.setAngularVelocity(zero)
      t.setPosition(G.pos) t.setRotation(G.rot)
      pcall(t.setLock, true) -- (so it doesn't fall again; not measured live on the table object yet, hence the pcall)
    end
    local lost = 0
    for _, s in ipairs(G.snap or {}) do
      if s.o == nil or s.o.isDestroyed() then
        -- (destroyed by the flip: spawned again from its copy, same GUID while it is free, locked, where it stood)
        lost = lost + 1
        local json = G.json and G.json[s.guid]
        if json ~= nil then
          local ok, o = pcall(spawnObjectJSON, { json = json, position = s.pos, rotation = s.rot })
          if ok and o ~= nil then s.o = o o.setLock(true) G.respawned = (G.respawned or 0) + 1 end
        end
      else
        s.o.setLock(true)
        s.o.setVelocity(zero) s.o.setAngularVelocity(zero)
        s.o.setPosition(s.pos) s.o.setRotation(s.rot)
      end
    end
    G.lost = lost
  end
  function engineFlipGuardRestore()
    G.flips = G.flips + 1
    engineFlipGuardPutBack()
    -- (a second pass a moment later: what the flip had already set going lands on its spot, the table too)
    Wait.frames(function() if ENGINE_MODE and G.snap ~= nil then engineFlipGuardPutBack() end end, 30)
    -- (one message and one redraw for a flip, however many frames it keeps pushing)
    local now = os.clock()
    if G.toldAt == nil or now - G.toldAt > 3 then
      G.toldAt = now
      broadcastToAll("[MTG] The table can't be flipped while the engine is on.", {1, 0.6, 0.3})
      if lastTable ~= nil then engineRender(lastTable) end -- (at once, from the board the table has)
      engineHello(true)
    end
  end
  function engineFlipGuardTick()
    if G.snap == nil then engineFlipGuardSnapshot() return end
    local t = G.obj
    if t ~= nil and not t.isDestroyed() then
      local p, r = t.getPosition(), t.getRotation()
      if math.abs(p.x - G.pos.x) + math.abs(p.y - G.pos.y) + math.abs(p.z - G.pos.z) > MOVED
        or angleOff(r.x, G.rot.x) + angleOff(r.y, G.rot.y) + angleOff(r.z, G.rot.z) > TURNED then
        engineFlipGuardRestore()
        return
      end
    end
    G.frame = G.frame + 1
    if G.frame >= SNAP_FRAMES then engineFlipGuardSnapshot() end
  end
end
local function profiled(name)
  local fn = _G[name]
  if type(fn) ~= "function" then return end
  _G[name] = function(...)
    local t0 = os.clock()
    engineProfile.recent[#engineProfile.recent + 1] = name
    local a, b, c = fn(...)
    local ms = (os.clock() - t0) * 1000
    local P = engineProfile
    P.calls[name] = (P.calls[name] or 0) + 1
    P.total[name] = (P.total[name] or 0) + ms
    if ms > (P.max[name] or 0) then P.max[name] = ms end
    if ms > 30 and #P.slow < 40 then P.slow[#P.slow + 1] = string.format("%s %.0fms", name, ms) end
    return a, b, c
  end
end
for _, n in ipairs({ "engineRender", "engineOnPrompt", "engineRenderPanels", "onExternalMessage", "engineZonePile", "engineLibraryDeck" }) do profiled(n) end

-- ───────── table buttons (phase 3) ─────────
-- The manual Untap / Reveal / Draw / Mill / Scry buttons and the Mulligan tiles stay in engine mode (they ask the
-- engine, engineTableButton). A player who presses READY gets their own set out of the way: it goes under the table
-- until they un-ready, the game ends or engine mode goes off (2026-10-21, the user's call).
-- (every seat's Untap, Reveal, Draw, Mill and Scry buttons and Mulligan tile: the table's profile, TABLE_PROFILE)
local TABLE_BUTTONS = TABLE_PROFILE.buttons
local BUTTON_DROP = 20
local buttonSeat = {} -- table button guid -> the seat whose playmat it is nearest (worked out once)
local function seatOfButton(o)
  local guid = o.getGUID()
  if buttonSeat[guid] == nil then
    local p, bestD = o.getPosition(), nil
    for _, c in ipairs(TABLE_PROFILE.seats) do
      local mat = data[c] and data[c].playmat
      if mat ~= nil then
        local m = mat.getPosition()
        local d = (p.x - m.x) ^ 2 + (p.z - m.z) ^ 2
        if bestD == nil or d < bestD then buttonSeat[guid], bestD = c, d end
      end
    end
  end
  return buttonSeat[guid]
end
-- hide: true / false for every seat, or a function seat -> true / false
function engineTableButtons(hide)
  for _, guid in ipairs(TABLE_BUTTONS) do
    local o = getObjectFromGUID(guid)
    if o ~= nil then
      local p = o.getPosition()
      local h = hide
      if type(hide) == "function" then h = hide(seatOfButton(o)) end
      if h and p.y > -5 then
        o.setLock(true)
        o.setPosition(p + Vector(0, -BUTTON_DROP, 0))
      elseif not h and p.y < -5 then
        o.setPosition(p + Vector(0, BUTTON_DROP, 0))
      end
    end
  end
end
-- where `color`'s Draw button stands on the table (also while it is under it): the READY button goes there
local DRAW_BUTTONS = TABLE_PROFILE.draw
function engineDrawButtonSpot(color)
  local mat = data[color] and data[color].playmat
  if mat == nil then return nil end
  local m, best, bestD = mat.getPosition(), nil, nil
  for _, guid in ipairs(DRAW_BUTTONS) do
    local o = getObjectFromGUID(guid)
    if o ~= nil then
      local p = o.getPosition()
      local d = (p.x - m.x) ^ 2 + (p.z - m.z) ^ 2
      if bestD == nil or d < bestD then best, bestD = p, d end
    end
  end
  return best and Vector(best.x, m.y + 0.2, best.z) or nil
end
-- Pirate Cannon and the first-player die (the engine picks who goes first)
local HIDE_IN_ENGINE_MODE = { "540e21", "ee33ec" }
-- where each one was is kept in its memo (saved with the table, as text: see the JSON.encode freeze), so it goes back
-- to the same spot and lock state even after a save and reload in engine mode
function engineHideForEngine(on)
  -- the two "Screen bar keys" boxes are gone for good: Tabletop Simulator 2.0 (2026-12-14) dropped the Ctrl + F1..F3
  -- keys they listed, in either mode
  for _, guid in ipairs({ "9065aa", "e8e28d" }) do
    local o = getObjectFromGUID(guid)
    if o ~= nil then o.destruct() end
  end
  for _, guid in ipairs(HIDE_IN_ENGINE_MODE) do
    local o = getObjectFromGUID(guid)
    local home = o ~= nil and tostring(o.memo or ""):match("^mtghome (.+)$")
    if o ~= nil and on and home == nil then
      local p = o.getPosition()
      o.memo = string.format("mtghome %.3f %.3f %.3f %s", p.x, p.y, p.z, tostring(o.getLock()))
      o.setLock(true)
      o.setPosition({ p.x, -30, p.z })
    elseif o ~= nil and not on and home ~= nil then
      local x, y, z, locked = home:match("^(%S+) (%S+) (%S+) (%S+)$")
      o.memo = ""
      o.setPosition({ tonumber(x), tonumber(y), tonumber(z) })
      o.setLock(locked == "true")
    end
  end
end
local setEngineModeWithoutButtons = setEngineMode
function setEngineMode(on)
  setEngineModeWithoutButtons(on)
  engineLifeBrightDone = {}
  engineTableButtons(false) -- (back for everyone; READY hides a player's own set again)
  engineHideForEngine(on)
  if not on and engineStatusParkAll ~= nil then pcall(engineStatusParkAll) end -- (the normal table never shows them)
  if not on and engineManaParkAll ~= nil then pcall(engineManaParkAll) end -- (nor the mana counters)
  engineRenderPanels("none") -- (a new screen UI: engine mode leaves out two of the table's panels, engineTablePanels)
end
Wait.frames(function() engineTableButtons(false) engineHideForEngine(ENGINE_MODE) end, 20)

-- For the debug channel: the last board the bridge sent (lastTable is private to this file).
function engineTable() return lastTable end
-- A seat named as the game log names it ("AI 1", not "Red"; bug h's leftover, real table 2026-11-05)
function engineSeatName(color)
  for _, pl in ipairs((lastTable and lastTable.players) or {}) do
    if pl.color == color then return pl.name or color end
  end
  return color
end
-- For the table's hand counters (make-engine-copy "Hand counter"): the engine's count while a game runs, nil otherwise
-- (they counted the hand's objects and caught cards being re-laid out, hp-07 2026-10-27)
function engineHandCount(p)
  if not ENGINE_MODE or lastTable == nil or lastTable.gameOver or p == nil then return nil end
  for _, pl in ipairs(lastTable.players or {}) do if pl.color == p.color then return tonumber(pl.handCount) end end
  return nil
end

-- ───────── doing it yourself: releasing held moves ─────────
function heldInList(list, id)
  for _, x in ipairs(list) do if x == id then return true end end
  return false
end
-- kind: "draw" (one card), "mill" (all held mills), "untap" (all), "all".
function engineReleasePending(color, kind)
  local p = enginePending[color]
  if p == nil then return false end
  local did = false
  if (kind == "draw" or kind == "all") and #p.draw > 0 then
    p.draw = {} -- one click takes every held card
    did = true
  end
  if (kind == "mill" or kind == "all") and #p.mill > 0 then
    p.mill = {}
    did = true
  end
  if (kind == "untap" or kind == "all") and next(p.untap) ~= nil then
    p.untap = {}
    did = true
  end
  if did then engineTableLog(color, "takes the held " .. kind) end
  if did and engineTable() ~= nil then engineRender(engineTable()) end
  return did
end

-- The table's own Draw / Mill / Untap / Scry / Mulligan / Reveal buttons, while the engine runs.
function engineTableButton(kind, color)
  if color == nil or engineTable() == nil then return end
  local function say(t) broadcastToColor("[MTG] " .. t, color, {1, 0.85, 0.4}) end
  if kind == "draw" then
    if not engineReleasePending(color, "draw") then say("Not now: the engine draws for you when a rule or card says so.") end
  elseif kind == "mill" then
    if not engineReleasePending(color, "mill") then say("Not now: nothing is milling you.") end
  elseif kind == "untap" then
    if not engineReleasePending(color, "untap") then say("Not now: your permanents untap in your untap step.") end
  elseif kind == "mulligan" then
    local p = enginePrompts[color]
    local i
    for k, o in ipairs((p and p.options) or {}) do if o.id == "mull" then i = k end end
    if i ~= nil then enginePick(color, i) else say("Not now: you can only mulligan before the game starts.") end
  elseif kind == "scry" or kind == "reveal" then
    local p = enginePrompts[color]
    local k = p ~= nil and describePrompt(p).kind or nil
    local asks = (kind == "reveal" and k == "reveal") or (kind == "scry" and (k == "cards" or k == "place" or k == "order") and tostring(p.title):lower():find("scry"))
    if asks then say("Choose in your panel on the left.")
    else say("Not now: the engine asks you when a card makes you " .. kind .. ".") end
  end
end

-- Clicking or picking up your own library takes the held card (a draw first, then any mill).
local paceBeforeAction = onPlayerAction
function onPlayerAction(player, action, targets)
  if ENGINE_MODE and engineTable() ~= nil and (action == Player.Action.Select or action == Player.Action.PickUp) then
    for _, o in ipairs(targets or {}) do
      local gm = tostring(o.getGMNotes())
      local p = enginePending[player.color]
      if p ~= nil and #p.mill > 0 and heldInList(p.mill, (gm:gsub("^engine:", ""))) then
        engineReleasePending(player.color, "mill")
        return false
      end
      if gm == "engine:library:" .. player.color then
        local d, mi = enginePendingCount(player.color)
        if d > 0 then engineReleasePending(player.color, "draw") return false end
        if mi > 0 then engineReleasePending(player.color, "mill") return false end
      end
    end
  end
  return paceBeforeAction(player, action, targets)
end

-- A decision about a held card shows that card first.
local paceBeforePrompt = engineOnPrompt
function engineOnPrompt(m)
  local title = tostring(m.title or "")
  local k = describePrompt(m).kind
  if m.promptId ~= nil and k ~= "mulligan" and k ~= "mulliganPutBack" and k ~= "dice" then
    paceArmed[m.color] = true
  end
  local p = enginePending[m.color]
  if p ~= nil and m.promptId ~= nil then
    local wanted = {}
    for _, o in ipairs(m.options or {}) do
      if o.cardId then wanted[o.cardId] = true end
      local id = tostring(o.id or "")
      wanted[id] = true
      wanted[id:gsub("^card|", "")] = true
    end
    for _, list in ipairs({ p.draw, p.mill }) do
      for _, id in ipairs(list) do if wanted[id] then engineReleasePending(m.color, "all") break end end
    end
  end
  return paceBeforePrompt(m)
end

-- ───────── hotkey: pass priority (bind it to P) ─────────
-- Scripts can't claim a letter key themselves; this registers "MTG: pass priority / main button", which each
-- player binds once (Options → Controls). It passes priority, or presses the big corner button when there is no
-- pass (e.g. Confirm).
pcall(function()
  addHotkey("MTG: pass priority / main button", function(playerColor)
    local p = enginePrompts[playerColor]
    if p == nil then return end
    for i, o in ipairs(p.options or {}) do
      if o.id == "__pass" then enginePick(playerColor, i) return end
    end
    if engineCornerPress ~= nil then engineCornerPress(playerColor, "big") end
  end)
end)

-- ───────── rewind snapshots: once a minute instead of every ~10 s ─────────
-- TTS serializes the whole table for its rewind history about every 10 seconds. Measured with PresentMon
-- (2026-10-19): each snapshot froze this table for 2.6-2.8 s, all CPU, even with no game running. storeRewindState(fn,
-- true) stores one state now and blocks automatic ones for 60 s; renewing it every 55 s keeps rewind working (one state
-- a minute) while removing four of every five freezes. (allowRewindStore() LIFTS the block; it doesn't set it.)
local function holdRewind()
  if type(storeRewindState) == "function" then pcall(storeRewindState, function() end, true) end
  Wait.time(holdRewind, 55)
end
Wait.time(holdRewind, 5)

-- Debug readout for one engine card (tools/tts-check.lua uses it to explain a "missing object"): its object and the
-- table's bookkeeping about it.
function engineDebugCard(id)
  local o = engineObjs[id]
  local copies = 0
  for _, x in ipairs(getObjects()) do if tostring(x.getGMNotes()) == "engine:" .. id then copies = copies + 1 end end
  local m = engineMeta[id] or {}
  return string.format("obj=%s spawning=%s inPile=%s held=%s inHand=%s zone=%s manual=%s copies=%d",
    o == nil and "nil" or (o.isDestroyed() and "destroyed" or o.getGUID() .. "@" .. string.format("%.0f,%.0f", o.getPosition().x, o.getPosition().z)),
    tostring(engineSpawning[id]), tostring(engineInPile[id]), tostring(engineHeld[id]), tostring(engineInHand[id]),
    tostring(m.zone), tostring(engineManual[id] ~= nil), copies)
end

-- ───────── playable cards glow green in your hand (only you see it) ─────────
-- TTS highlights are seen by every player, so the glow is a frame drawn by the card's own UI with visibility set to
-- the hand's owner. Only cards you can cast or play right now ("Your priority" options) glow, and since 2026-11-11 your
-- permanents with an ability you can use now (enginePermanentGlowIds). "mtg glow" toggles both.
engineGlowOff = engineGlowOff or {}  -- colour -> true when that player switched the green glow off
local playableShown = {}            -- colour -> { card id = object } currently framed
-- A green frame sticking out past the card's edges: the UI draws under the card, so a frame inside the card's
-- outline (or a transparent panel's "outline", which Unity draws at the panel's own zero alpha) never showed.
local PLAYABLE_BAR = '<Panel color="#3dff6e" raycastTarget="false" width="%d" height="%d" rectAlignment="%s"/>'
local PLAYABLE_XML = '<Panel id="eng_play" visibility="%s" position="0 0 -12" rotation="0 0 180" width="266" height="366" color="#00000000" raycastTarget="false" active="%s">'
  .. string.format(PLAYABLE_BAR, 266, 13, "UpperCenter") .. string.format(PLAYABLE_BAR, 266, 13, "LowerCenter")
  .. string.format(PLAYABLE_BAR, 13, 366, "MiddleLeft") .. string.format(PLAYABLE_BAR, 13, 366, "MiddleRight") .. '</Panel>'
local playableBuilt = {} -- object -> owner colour its frame was built for (built once per owner colour, then only shown/hidden)
-- First builds wait in a queue and go ENGINE_FRAME_BUILDS a frame (a full UI build costs a frame: a 40-permanent priority
-- built at once would stutter, SPEC.md "Green glow on permanents"). The frame is added beside whatever else the card's
-- UI holds, never by replacing it; a rebuild (another colour: a stolen permanent) takes only its own panel out.
ENGINE_FRAME_BUILDS = 4
engineFrameQueue = { list = {}, want = {}, pumping = false } -- want: object -> { color, on } waiting for its build
-- An object's UI XML x without our Panel of that id (the frame's eng_play, the face-down peek's eng_peek): the rest kept
function engineXmlWithout(x, id)
  local a = x:find('<Panel id="' .. id .. '"', 1, true)
  if a ~= nil then
    -- (ours ends at the "</Panel>" that closes it, the Panels opened inside it counted: its bars close themselves as
    -- written, and are counted too should getXml give them back written out in full)
    local depth, pos, b = 0, a, nil
    while b == nil do
      local open, close = x:find("<Panel", pos, true), x:find("</Panel>", pos, true)
      if close == nil then break end
      if open ~= nil and open < close then
        local e = x:find(">", open, true) or #x
        if x:sub(e - 1, e - 1) ~= "/" then depth = depth + 1 end
        pos = e + 1
      else
        depth = depth - 1
        if depth <= 0 then b = close + 7 end
        pos = close + 8
      end
    end
    if b ~= nil then x = x:sub(1, a - 1) .. x:sub(b + 1) end
  end
  return x
end
function engineFrameBuild(obj, color, on)
  local x = engineXmlWithout(tostring(obj.UI.getXml() or ""), "eng_play")
  obj.UI.setXml(x .. string.format(PLAYABLE_XML, color, on and "true" or "false"))
  playableBuilt[obj] = color
end
-- Forget the destroyed objects (engineClear, 2026-11-27): the table held every framed card of every game as a key
function enginePlayableForget()
  for o in pairs(playableBuilt) do
    local ok, gone = pcall(function() return o.isDestroyed() end)
    if not ok or gone then playableBuilt[o] = nil end
  end
end

-- ───────── your own face-down cards: their face, for you only ─────────
-- The rules let a face-down permanent's controller look at it (and foretell's or hideaway's owner at theirs), but TTS
-- shows one object to everyone, and the board's card is the nameless stub (the bridge's tableCard). So the face rides in
-- the card's own UI, with visibility set to the seats that may look (the bridge's pk: { n, f, v }, from each seat's own
-- view: facePeek), as the green frame does: the picture over the card, and a name tag sticking out past its top edge,
-- where the UI shows even should the card hide what lies within its outline (the frame's finding, PLAN.md). Nothing
-- else carries the name: the card's name and hover text stay "Face-down card". Laid on the side facing up: a card lying
-- face down has the frame's place turned over with it (about its length: z and the turn mirrored, as updateBadge's
-- "=under" buttons are), one its owner flipped face up (engineFlipped) the frame's own. Picture and tag positions are
-- estimates, to check on the real table with tools/tts-shot.ps1. (On the real table this showed nothing for a hideaway
-- card under its land, 2026-11-14: the face is on the screen as well while you point at it, enginePeekHover.)
enginePeekSig = {} -- engine card id -> { o = the object, sig = what its overlay shows, "" none }
function enginePeekXml(pk, lyingDown)
  local function esc(s)
    s = tostring(s or "")
    s = s:gsub("&", "&amp;") s = s:gsub("<", "&lt;") s = s:gsub(">", "&gt;") s = s:gsub('"', "&quot;")
    return s
  end
  local vis = {}
  for _, col in ipairs(pk.v or {}) do if type(col) == "string" and Player[col] ~= nil then vis[#vis + 1] = col end end
  if #vis == 0 then return nil end -- (an empty visibility shows a UI element to everyone)
  local where = lyingDown and 'position="0 0 12" rotation="180 0 0"' or 'position="0 0 -12" rotation="0 0 180"'
  local pic = type(pk.f) == "string" and pk.f ~= "" and ('<Image image="' .. esc(engineUiImage(pk.f)) .. '" width="200" height="280" preserveAspect="true" color="#FFFFFFF2" raycastTarget="false"/>') or ""
  return '<Panel id="eng_peek" visibility="' .. table.concat(vis, "|") .. '" ' .. where .. ' width="220" height="310" color="#00000000" raycastTarget="false">'
    .. pic .. '<Panel width="300" height="44" rectAlignment="UpperCenter" offsetXY="0 52" color="#101010E6" raycastTarget="false">'
    .. '<Text fontSize="20" fontStyle="Bold" color="#FFD27A" alignment="MiddleCenter" resizeTextForBestFit="true" resizeTextMinSize="10" resizeTextMaxSize="20" raycastTarget="false">Face down, only you see: '
    .. esc(pk.n) .. '</Text></Panel></Panel>'
end
-- Shows (or takes off) card c's overlay on its object o, drawn as it lies in zone: only for a face-down card on the
-- battlefield or under the card it was exiled with; one XML change when what it shows changes, none otherwise
function enginePeekShow(o, c, zone)
  if o == nil or o.isDestroyed() then return end
  local pk = c.pk
  local want, xml = "", nil
  if (zone == "battlefield" or zone == "linked") and c.n == nil and type(pk) == "table" and pk.n ~= nil then
    local lyingDown = (c.fd == true) ~= (engineFlipped[c.id] == true)
    xml = enginePeekXml(pk, lyingDown)
    if xml ~= nil then want = xml end
  end
  local had = enginePeekSig[c.id]
  local was = (had ~= nil and had.o == o) and had.sig or ""
  if was == want then return end
  enginePeekSig[c.id] = { o = o, sig = want }
  local x = engineXmlWithout(tostring(o.UI.getXml() or ""), "eng_peek")
  o.UI.setXml(x .. (xml or ""))
end
-- The same faces on the screen (enginePeekPanelXml), shown while you point at the card or at the card it lies under:
-- enginePeekBy, card id -> its pk, and enginePeekUnder, host id -> the ids of the face-down cards exiled with it, from
-- each board (enginePeekIndex); enginePeekFor, colour -> the card id that colour's panel was shown for.
enginePeekBy, enginePeekUnder, enginePeekFor = {}, {}, {}
function enginePeekIndex(m)
  local by, under = {}, {}
  for _, pl in ipairs(m.players or {}) do
    for _, z in ipairs({ "battlefield", "exile" }) do
      for _, c in ipairs(pl[z] or {}) do
        if c.n == nil and type(c.pk) == "table" and c.pk.n ~= nil then
          by[c.id] = c.pk
          if z == "exile" and c.ew ~= nil then
            under[c.ew] = under[c.ew] or {}
            table.insert(under[c.ew], c.id)
          end
        end
      end
    end
  end
  -- (the permanent's name, for the panel's line: under.host)
  for _, pl in ipairs(m.players or {}) do
    for _, c in ipairs(pl.battlefield or {}) do if under[c.id] ~= nil then under[c.id].host = c.n end end
  end
  enginePeekBy, enginePeekUnder = by, under
  -- (a panel shown for a card that has gone, or that this colour may no longer look at: drawn again from the new board)
  for color, id in pairs(enginePeekFor) do enginePeekHover(color, id) end
end
-- Whether colour may look at pk (its v lists that colour)
function enginePeekMay(pk, color)
  for _, col in ipairs(type(pk) == "table" and pk.v or {}) do if col == color then return true end end
  return false
end
-- Shows colour's panel for card id (a face-down card it may look at, or a permanent with such cards under it), or
-- hides it when id has none (nil: the pointer left the cards)
function enginePeekHover(color, id)
  if Player[color] == nil then return end
  local faces = {}
  if id ~= nil and enginePeekMay(enginePeekBy[id], color) then faces[1] = enginePeekBy[id] end
  local host = nil
  if id ~= nil and #faces == 0 then
    local under = enginePeekUnder[id] or {}
    for _, u in ipairs(under) do
      if enginePeekMay(enginePeekBy[u], color) then faces[#faces + 1] = enginePeekBy[u] end
    end
    if #faces > 0 then host = tostring(under.host or (engineStatic[id] or {}).n or "this card") end
  end
  if #faces == 0 then
    if enginePeekFor[color] ~= nil then setAttr("eng_peekp_" .. color, "active", "false") end
    enginePeekFor[color] = nil
    return
  end
  local names = {}
  for _, pk in ipairs(faces) do names[#names + 1] = tostring(pk.n) end
  local head = host ~= nil and ("Face down under " .. host .. ", only you see it:") or "Face down, only you see it:"
  setText("eng_peekpt_" .. color, head .. "\n" .. table.concat(names, ", "))
  local f = faces[1].f
  if type(f) == "string" and f ~= "" then
    setAttr("eng_peekpi_" .. color, "active", "true")
    engineSetImage("eng_peekpi_" .. color, engineUiImage(f))
  else setAttr("eng_peekpi_" .. color, "active", "false") end
  enginePeekFor[color] = id
  setAttr("eng_peekp_" .. color, "active", "true")
end
function engineFramePump()
  local q = engineFrameQueue
  local n = 0
  while #q.list > 0 and n < ENGINE_FRAME_BUILDS do
    local obj = table.remove(q.list, 1)
    local w = q.want[obj]
    q.want[obj] = nil
    if w ~= nil and obj ~= nil and not obj.isDestroyed() then
      n = n + 1
      -- (a card whose UI can't be built is said and skipped: an error here left the pump marked running, and no frame
      -- was built again, verifier 2026-11-11)
      local ok, err = pcall(engineFrameBuild, obj, w.color, w.on)
      if not ok then print("[MTG] green frame: " .. tostring(err)) end
    end
  end
  q.pumping = #q.list > 0
  if q.pumping then Wait.frames(engineFramePump, 1) end
end
-- Shows or hides colour's frame on obj. Built for this colour: only its "active" switch (and a build queued for another
-- colour is dropped when this one is shown: the last asked wins). Not yet: shown queues the build; hidden drops this
-- colour's queued build (a frame hidden before it was built is never built), and leaves another colour's frame alone.
local function frameOn(obj, color, on)
  local q = engineFrameQueue
  local w = q.want[obj]
  if playableBuilt[obj] == color then
    if on then q.want[obj] = nil end
    obj.UI.setAttribute("eng_play", "active", on and "true" or "false")
  elseif on then
    if w == nil then q.list[#q.list + 1] = obj end
    q.want[obj] = { color = color, on = true }
    if not q.pumping then q.pumping = true Wait.frames(engineFramePump, 1) end
  elseif w ~= nil and w.color == color then
    q.want[obj] = nil
  end
end
function enginePlayableGlow(color)
  if color == nil then return end
  local want = {}
  local p = enginePrompts[color]
  if p ~= nil and not engineGlowOff[color] and describePrompt(p).kind == "priority" then
    for _, o in ipairs(p.options or {}) do
      local l = tostring(o.label)
      -- (your hand, your commander in the command zone, and your playable row of exile and graveyard cards)
      local m = o.cardId ~= nil and engineMeta[o.cardId]
      local mine = m and m.color == color and (m.zone == "command" or m.zone == "playable")
      local stand = o.cardId ~= nil and engineCastId(color, o.cardId)
      if o.cardId ~= nil and (l:find("^Cast ") or l:find("^Play ")) then
        if (engineInHand[o.cardId] and m and m.color == color) or mine then want[o.cardId] = true
        elseif engineObjs[stand] ~= nil then want[stand] = true end
      end
    end
    -- the engine offers one "Play Island" for three Islands: frame every copy in this player's hand
    local names = {}
    for id in pairs(want) do local st = engineStatic[id] if st and st.n then names[st.n] = true end end
    for id in pairs(engineInHand) do
      local st, meta = engineStatic[id], engineMeta[id]
      if st and names[st.n] and meta and meta.color == color and meta.zone == "hand" then want[id] = true end
    end
    -- and your permanents with an ability you can use now (the ability boxes' list, mana abilities left out there)
    for id in pairs(enginePermanentGlowIds(color)) do want[id] = true end
  end
  local shown = playableShown[color] or {}
  for id, obj in pairs(shown) do
    if not want[id] or engineObjs[id] ~= obj then
      if obj ~= nil and not obj.isDestroyed() then frameOn(obj, color, false) end
      shown[id] = nil
    end
  end
  local missing = false
  for id in pairs(want) do
    local obj = engineObjs[id]
    if shown[id] == nil and obj ~= nil and not obj.isDestroyed() then
      frameOn(obj, color, true)
      shown[id] = obj
    elseif obj == nil or obj.isDestroyed() then missing = true end
  end
  playableShown[color] = shown
  -- (a card drawn just now is still being made when the question arrives: it was never framed, playtest 2026-10-23)
  if missing and not playableRetry[color] then
    playableRetry[color] = true
    Wait.frames(function() playableRetry[color] = nil enginePlayableGlow(color) end, 30)
  end
end
playableRetry = {}
-- The permanents of yours that glow at your priority (SPEC.md "Green glow on permanents with a usable ability", the user
-- 2026-11-11): exactly the cards behind the question's ability options, engineAbilityWant (filled by engineAbilityBoxes
-- for this question, mana abilities and "Untap ... (mana back)" left out there). A token folded into a stack glows on
-- the stack's card; a phased-out card never glows. Only the controller's: engineAbilityBoxes lists only the cards on
-- this colour's own battlefield (engineMeta: whose battlefield, not whose card) when the question came, and a card
-- that changed sides under the open question stops glowing at the next board (engineMeta read again here).
function enginePermanentGlowIds(color)
  local out, board = {}, nil
  for id, w in pairs(engineAbilityWant or {}) do
    local rep = (engineGroupOf or {})[id] or id
    if w.color == color and (engineMeta[rep] or {}).color == color then
      -- (the board's cards by id, made once: engineAbilityCard looked through every battlefield for each card)
      if board == nil then
        board = {}
        for _, pl in ipairs((lastTable and lastTable.players) or {}) do
          for _, c in ipairs(pl.battlefield or {}) do board[c.id] = c end
        end
      end
      local c = board[rep]
      if c ~= nil and not c.po then out[rep] = true end
    end
  end
  return out
end
-- after every board: the hand may have changed under an open question
function enginePlayableGlowAll()
  for c in pairs(enginePrompts) do pcall(enginePlayableGlow, c) end
end
function engineToggleGlow(color)
  engineGlowOff[color] = not engineGlowOff[color] or nil
  enginePlayableGlow(color)
  return engineGlowOff[color] and "off" or "on"
end

-- ───────── setup buttons: Ready on each seat, Start in the middle (docs/game-modes-spec.md §6) ─────────
-- The same as typing "mtg ready" / "mtg start", for players who'd rather not type. Ready sits on each seated player's
-- playmat, near their life counter: yellow until their deck is checked, green when it's ready, red when the check
-- found a problem (the chat says what). Start sits on a small tile between the life counters: yellow until every
-- seated player is ready, then green, and anyone may press it. While a game runs both are hidden; after it ends the
-- middle button offers "New game" (anyone, as "mtg reset"). Only in engine mode.
do -- (its own scope: the main chunk is near the 200-locals limit of standard Lua, which the tests run on)
engineReadyState = {} -- colour -> "ready" | "problem" (from the bridge's deck report)
-- (seats: the table's, clockwise; start: the tile's spot, between the life counters, from the profile too)
local SETUP = { tag = "mtgsetup", sig = nil, spawning = false, seats = TABLE_PROFILE.seats, start = TABLE_PROFILE.start, size = 2.5, tileW = 2.2, tileD = 1.5, -- (the tile fits the gap between the four life counters)
  color = { wait = {0.85, 0.68, 0.12}, go = {0.2, 0.68, 0.3}, bad = {0.78, 0.2, 0.18}, idle = {0.28, 0.33, 0.46} } }

local function setupTile()
  for _, o in ipairs(getObjects()) do if o.getGMNotes() == SETUP.tag then return o end end
  return nil
end

-- What the last drawing put where: the tile's label and, per seat, whether its mat has a READY button.
SETUP.drawn = { tile = nil, mats = {} }
function engineSetupIntact()
  local tile = setupTile()
  local want = SETUP.drawn.tile
  local have = tile ~= nil and (tile.getButtons() or {})[1] or nil
  if (want == nil) ~= (have == nil) or (have ~= nil and have.label ~= want) then return false end
  if SETUP.drawn.friendly and #((tile and tile.getButtons()) or {}) < (SETUP.drawn.teams and 4 or 3) +(SETUP.drawn.arch and 1 or 0) + (SETUP.drawn.turns and 1 or 0) + (SETUP.drawn.fmt or 0) then return false end
  -- (the Custom bans box: docs/custom-bans-spec.md; its button is one of the format buttons, SETUP.drawn.fmt)
  if SETUP.drawn.search then
    local any = false
    for _, i in ipairs((tile and tile.getInputs()) or {}) do if i.input_function == "onMtgBanSearch" then any = true end end
    if not any then return false end
  end
  for c in pairs(SETUP.drawn.mats) do
    local mat = data[c] and data[c].playmat
    local any = false
    for _, b in ipairs((mat and mat.getButtons()) or {}) do if b.click_function == "onMtgSetupReady" then any = true end end
    if not any then return false end
  end
  for c in pairs(SETUP.drawn.dc or {}) do
    local mat = data[c] and data[c].playmat
    local any = false
    for _, b in ipairs((mat and mat.getButtons()) or {}) do if b.click_function == "engineDeckCheckNoop" then any = true end end
    if not any then return false end
  end
  return true
end

-- ───────── DeckCheck bracket and threat label (docs/deckcheck-spec.md) ─────────
-- In engine mode with no game running, each seated player whose deck on their library spot came from a DeckCheck link
-- (the tag the Card Importer writes in the deck's GM notes, tools/deckcheck-import.lua) gets one label beside their
-- commander zones: "Bracket 3 | Threat 54 (32-51)" (deckcheckLabel, tools/deckcheck.lua). Nothing is estimated on the
-- table: a READY deck also gets the host PC's bracket from the bridge's deck report ("... | PC 3", or "PC 3" alone for
-- a deck with no tag; docs/bracket-engine-spec.md §5), else no tag, no label. The label goes with the setup buttons:
-- hidden while a game runs; after it, back once the decks are back on their spots (NEW GAME / mtg reset: while the game-over board shows they are still put away).
-- It lies on the strip between the two commander zones and the exile pile (empty before a game), readable from the
-- seat; each seat reads its own deck, so in 2HG and the team modes every player has their own.
-- A deck from a Moxfield or Archidekt link carries a bracket tag instead (tools/bracket-links-import.lua,
-- docs/bracket-links-spec.md) and gets the same label spot: "Bracket 3 (Moxfield)", "Bracket 3, Moxfield estimates 4",
-- "No bracket set (Archidekt)" (deckLinkLabel, tools/bracket-links.lua; a DeckCheck tag wins over it).
SETUP.dc = { w = 5.4, h = 0.75, half = 1.55, gap = 0.2, perWorld = 480, lift = 1.05, color = { 0.1, 0.12, 0.17, 0.92 } }
-- colour -> { short = "PC 3" | "PC 4 !", tip, flag }: the host PC's bracket for that READY deck (engineDeckReport)
SETUP.pc = {}
function engineDeckCheckNoop() end
-- seated colours -> { [colour] = label }, a key of them all (for the redraw signature) and { [colour] = hover text }
function engineDeckCheckLabels(seated)
  local out, key, tips = {}, {}, {}
  -- (deckLinkLabel reads both kinds of tag, DeckCheck's first: tools/bracket-links.lua, appended to Global after
  -- tools/deckcheck.lua by make-engine-copy.js; a script built without them draws no labels)
  if deckLinkLabel == nil or bracketLinkTooltip == nil or bracketPcLabel == nil then return out, "", tips end
  for _, c in ipairs(seated) do
    local zone = data[c] and data[c].libraryZone
    local deck = zone and getDeckFromZone(zone) or nil
    local label, source = nil, nil
    if deck then label, source = deckLinkLabel(tostring(deck.getGMNotes())) end
    local tip = nil
    if label ~= nil then tip = bracketLinkTooltip(source) end
    -- (the host PC's bracket from the bridge's deck report, while this seat's deck is READY: "| PC 3" after the site's,
    -- or "PC 3" alone; engineDeckReport keeps it in SETUP.pc)
    local pc = SETUP.pc[c]
    if pc ~= nil and engineReadyState[c] == "ready" then
      label = bracketPcLabel(label, pc.short)
      tip = bracketPcTip(tip, pc.tip)
    end
    out[c] = label
    if label ~= nil then tips[c] = tip end
    key[#key + 1] = c .. "=" .. tostring(label)
  end
  return out, table.concat(key, ";"), tips
end
-- the label's world spot for colour c: the commander zones' middle, moved toward the library spot past the zones' near
-- edge (half a card) and a gap, or nil
function engineDeckCheckSpot(c)
  local d = data[c]
  local a = TAX_LABELS[c] and getObjectFromGUID(TAX_LABELS[c][1]) or nil
  local b = TAX_LABELS[c] and getObjectFromGUID(TAX_LABELS[c][2]) or nil
  if d == nil or d.libraryZone == nil or a == nil or b == nil then return nil end
  local mid = (a.getPosition() + b.getPosition()) * 0.5
  local lib = d.libraryZone.getPosition()
  local v = Vector(lib.x - mid.x, 0, lib.z - mid.z)
  local len = math.sqrt(v.x * v.x + v.z * v.z)
  if len < 0.001 then return nil end
  local k = (SETUP.dc.half + SETUP.dc.gap + SETUP.dc.h / 2) / len
  return Vector(mid.x + v.x * k, SETUP.dc.lift, mid.z + v.z * k)
end
-- one label button on colour c's playmat (tip: its hover text, bracketLinkTooltip's for the tag's site)
function engineDeckCheckDraw(c, label, tip)
  local mat = data[c] and data[c].playmat
  local at = engineDeckCheckSpot(c)
  if mat == nil or at == nil then return end
  local s = mat.getScale()
  local hand = Player[c].getHandTransform()
  local rot = (((hand and hand.rotation.y or 0) + 180) - mat.getRotation().y) % 360
  local sx, sz = s.x, s.z
  if math.floor(rot + 0.5) % 180 == 90 then sx, sz = s.z, s.x end -- (TTS stretches a button after turning it: setupButton)
  -- (real TTS draws a mat zone's button with its local x mirrored: TL.put, live 2026-11-14)
  local pos = mat.positionToLocal(at)
  pos.x = -pos.x
  local u = SETUP.dc.perWorld
  -- (the largest font that fits, a letter about 0.58 of the font wide, as TL.font)
  local font = math.max(60, math.floor(math.min(200, (SETUP.dc.w * u - 60) / (0.58 * math.max(1, #label)), SETUP.dc.h * u * 0.78)))
  mat.createButton({ click_function = "engineDeckCheckNoop", function_owner = Global, label = label,
    tooltip = tip or "",
    position = pos, rotation = { 0, rot, 0 }, scale = { 1 / sx, 1 / s.y, 1 / sz },
    width = math.floor(SETUP.dc.w * u), height = math.floor(SETUP.dc.h * u), font_size = font,
    color = SETUP.dc.color, font_color = { 0.95, 0.9, 0.75 } })
  SETUP.drawn.dc[c] = true
end
local function seatedSetupColors()
  local out = {}
  for _, c in ipairs(SETUP.seats) do if Player[c] ~= nil and Player[c].seated and data[c] and data[c].playmat then out[#out + 1] = c end end
  return out
end

-- one button on `obj` at world position `at`, readable from the seat `facing` (nil: as the object lies). Real TTS
-- draws a button on the middle tile or on a playmat (a scripting zone) with its local x mirrored, so x is always
-- negated: 2026-11-10 a tile button meant at x -48 showed at x +48, upside down from White; 2026-11-25 the READY
-- buttons, unmirrored, sat 12.4 units toward the table's middle on Red's and Blue's mats and 3.6 off on White's and
-- Yellow's. tileTurn: the button's rotation on the tile (180 reads from the White/Red side, 90 is that turned a
-- quarter left, seen from White); font: its size (220)
-- (the placement alone: local position, turn and scale; setupButton and SETUP.input)
function SETUP.place(obj, at, facing, tileTurn)
  local s = obj.getScale()
  local rotY = tileTurn or 0
  if facing ~= nil then
    local hand = Player[facing].getHandTransform()
    rotY = ((hand and hand.rotation.y or 0) + 180) - obj.getRotation().y
  end
  local pos = obj.positionToLocal(at)
  pos.x = -pos.x
  -- (the playmats and the tile are stretched objects: the scale undoes that, then makes the button readable from a
  -- seat. TTS stretches a button along its object's axes after turning it, so a quarter-turned one takes the other
  -- axis's stretch: live 2026-11-10, the 90-turned mulligan button's text ran off its box on the 2.2 x 1.5 tile)
  local sx, sz = s.x, s.z
  if tileTurn ~= nil and tileTurn % 180 == 90 then sx, sz = s.z, s.x end
  return pos, { 0, rotY, 0 }, { SETUP.size / sx, 1 / s.y, SETUP.size / sz }
end
local function setupButton(obj, click, label, color, at, facing, width, height, tileTurn, font)
  local pos, rot, scale = SETUP.place(obj, at, facing, tileTurn)
  obj.createButton({ click_function = click, function_owner = Global, label = label, position = pos,
    rotation = rot, scale = scale, width = width or 1300, height = height or 420, font_size = font or 220,
    color = color, font_color = { 1, 1, 1 }, tooltip = "" })
end
-- a text box on `obj` at world position `at`, placed as setupButton places a button (fields of SETUP, not locals:
-- the main chunk is near the 200-locals limit); label: shown while it is empty
function SETUP.input(obj, fn, label, at, tileTurn, tooltip)
  local pos, rot, scale = SETUP.place(obj, at, nil, tileTurn)
  obj.createInput({ input_function = fn, function_owner = Global, label = label, position = pos, rotation = rot, scale = scale,
    width = 1700, height = 420, font_size = 180, alignment = 3, value = "", color = { 0.92, 0.92, 0.88 }, font_color = { 0.08, 0.1, 0.14 }, tooltip = tooltip or "" })
end

function engineDeckReport(m)
  local ok = {}
  for _, c in ipairs(m.ready or {}) do ok[c] = true end
  for _, c in ipairs(m.checked or m.ready or {}) do
    engineReadyState[c] = ok[c] and "ready" or "problem"
    -- (the host PC's bracket for each checked deck, none without the bridge's bracket data: docs/bracket-engine-spec.md §5)
    local b = type(m.brackets) == "table" and ok[c] and m.brackets[c] or nil
    if bracketAscii ~= nil and type(b) == "table" and type(b.short) == "string" and b.short ~= "" then
      SETUP.pc[c] = { short = bracketAscii(b.short), tip = bracketAscii(type(b.tip) == "string" and b.tip or ""), flag = b.flag == true }
    else
      SETUP.pc[c] = nil
    end
  end
  engineSetupButtons()
end

-- "mtg bracket": every READY deck's host-PC bracket and its reasons, to the one who asked (the label's hover text)
function engineBracketChat(cmd, pl)
  if cmd ~= "bracket" and cmd ~= "brackets" then return false end
  local said = 0
  for _, c in ipairs(SETUP.seats) do
    local pc = SETUP.pc[c]
    if pc ~= nil and engineReadyState[c] == "ready" then
      pl.broadcast("[MTG] " .. c .. ": " .. pc.short .. "\n" .. pc.tip, { 0.85, 0.85, 0.95 })
      said = said + 1
    end
  end
  if said == 0 then
    pl.broadcast("[MTG] No PC bracket yet: press READY. The host's bridge works it out from the card list once it has the bracket data (downloaded when the bridge starts).", { 1, 0.85, 0.4 })
  end
  return true
end

function engineSetupButtons()
  pcall(engineModePieces) -- (the commander pieces put away or back for the mode: engine mode on/off, the 2 s heal)
  local game = engineTable ~= nil and engineTable() or nil
  local running = game ~= nil and not game.gameOver
  local seated = seatedSetupColors()
  local ready = 0
  for _, c in ipairs(seated) do if engineReadyState[c] == "ready" then ready = ready + 1 end end
  local over = game ~= nil and game.gameOver
  -- (the DeckCheck and Moxfield/Archidekt bracket labels: read only between games in engine mode)
  local dcLabels, dcKey, dcTips = {}, "", {}
  if ENGINE_MODE and not running then dcLabels, dcKey, dcTips = engineDeckCheckLabels(seated) end
  -- only when something changed (buttons on objects are synced to every player)
  local alive = {}
  for _, pl in ipairs((game and game.players) or {}) do if pl.status == "playing" then alive[#alive + 1] = tostring(pl.color) end end
  table.sort(alive)
  local sig = table.concat({ tostring(ENGINE_MODE), tostring(running), tostring(over), table.concat(seated, ","), tostring(ready), table.concat(alive, ","),
    (function() local p = {} for _, c in ipairs(seated) do p[#p + 1] = tostring(engineReadyState[c]) end return table.concat(p, ",") end)(), tostring(engineFriendly), tostring(ENGINE_GAME_MODE), engineFormatSig(), engineTeamsLabel ~= nil and engineTeamsLabel() or "", engineArchLabel ~= nil and engineArchLabel() or "", engineTeamTurnsLabel ~= nil and engineTeamTurnsMode() and engineTeamTurnsLabel() or "", dcKey }, "|")
  -- (unchanged, and the buttons are still there: TTS's own scripts or a reload can wipe an object's buttons, and after a
  -- game ended the READY buttons and the middle tile stayed gone or stale, "Engine: off" with engine mode on, playtest
  -- 2026-10-24; the 2 s timer at the end of the setup-button section looks again, but only between games)
  if sig == SETUP.sig and engineSetupIntact() then return end
  SETUP.sig = sig
  SETUP.drawn = { tile = nil, mats = {}, dc = {} }
  for _, c in ipairs(SETUP.seats) do
    local mat = data[c] and data[c].playmat
    if mat ~= nil then mat.clearButtons() end
  end
  local tile = setupTile()
  if tile ~= nil then tile.clearButtons() tile.clearInputs() end
  if engineTeamLooks ~= nil then pcall(engineTeamLooks, game) end -- (the team pieces on the mats just cleared: put back)
  if engineTableButtons ~= nil then
    engineTableButtons(function(c) return ENGINE_MODE and c ~= nil and engineReadyState[c] == "ready" end)
  end
  if tile == nil then
    if not SETUP.spawning then
      SETUP.spawning = true
      spawnObject({ type = "BlockSquare", position = { SETUP.start[1], SETUP.start[2], SETUP.start[3] }, scale = { SETUP.tileW, 0.08, SETUP.tileD }, callback_function = function(o)
        SETUP.spawning = false
        o.setLock(true)
        o.setGMNotes(SETUP.tag)
        o.setName("MTG game setup")
        o.setColorTint({ 0.08, 0.1, 0.14 })
        SETUP.sig = nil
        engineSetupButtons()
      end })
    end
  end
  if tile ~= nil and math.abs(tile.getScale().x - SETUP.tileW) > 0.01 then tile.setScale({ SETUP.tileW, 0.08, SETUP.tileD }) end -- (an older, bigger tile)
  if tile ~= nil and tile.getPosition().y < -10 then tile.setPosition({ SETUP.start[1], SETUP.start[2], SETUP.start[3] }) end -- (an older tile kept under the table)
  if not ENGINE_MODE then
    if tile ~= nil then
      SETUP.drawn.tile = "Engine: off"
      tile.createButton({ click_function = "onMtgSetupEngine", function_owner = Global, label = "Engine: off", position = { 0, 0.6, 0 },
        rotation = { 0, 0, 0 }, scale = { 1 / SETUP.tileW, 1, 1 / SETUP.tileD }, width = 1100, height = 720, font_size = 260,
        color = SETUP.color.idle, font_color = { 1, 1, 1 }, tooltip = "Turn the rules engine on (anyone)" })
    end
    return
  end
  if not running and not over then
    for _, c in ipairs(seated) do
      local mat = data[c].playmat
      local st = engineReadyState[c]
      local life = LIFE_TRACKERS[c] and getObjectFromGUID(LIFE_TRACKERS[c])
      local m = mat.getPosition()
      local toward = life and life.getPosition() or Vector(0, m.y, 0)
      -- below the Draw button (further from the playmat, toward the player); without one, toward the life counter
      local spot = engineDrawButtonSpot ~= nil and engineDrawButtonSpot(c) or nil
      local at = m + (toward - m) * 0.62 + Vector(0, 0.2, 0)
      local away = spot ~= nil and Vector(spot.x - m.x, 0, spot.z - m.z) or Vector(at.x - m.x, 0, at.z - m.z)
      local len = math.sqrt(away.x ^ 2 + away.z ^ 2)
      local step = len > 0 and away * (1.4 / len) or Vector(0, 0, 0)
      if spot ~= nil then at = spot + step end
      SETUP.drawn.mats[c] = true
      setupButton(mat, "onMtgSetupReady", st == "ready" and "READY" or (st == "problem" and "FIX DECK" or "READY?"),
        st == "ready" and SETUP.color.go or (st == "problem" and SETUP.color.bad or SETUP.color.wait), at, c)
    end
  end
  for _, c in ipairs(seated) do
    if dcLabels[c] ~= nil then engineDeckCheckDraw(c, dcLabels[c], dcTips[c]) end
  end
  if tile ~= nil then
    local label, color, click = nil, nil, "onMtgSetupStart"
    if over then label, color = "New game", SETUP.color.idle
    elseif running then label = nil
    elseif #seated > 0 and ready == #seated then label, color = "Start", SETUP.color.go
    else label, color, click = "Engine: on", SETUP.color.idle, "onMtgSetupEngine" end -- (Start appears once all are ready)
    if label ~= nil then
      SETUP.drawn.tile = label
      tile.createButton({ click_function = click, function_owner = Global, label = label, position = { 0, 0.6, 0 },
        rotation = { 0, 0, 0 }, scale = { 1 / SETUP.tileW, 1, 1 / SETUP.tileD }, width = 1100, height = 720,
        font_size = #label > 6 and 260 or 400, color = color, font_color = { 1, 1, 1 }, tooltip = "" })
    end
    -- (after the middle button: engineSetupIntact reads the tile's first button)
    if not running and not over then
      SETUP.drawn.friendly = true
      setupButton(tile, "onMtgSetupFriendly", engineFriendlyLabel(), SETUP.color.wait, FRIENDLY_SPOT, nil, 1700, 620, 90)
      -- (the format beside it, where Game mode was, host only: docs/format-banlist-spec.md §6.1; it names the game mode,
      -- docs/game-modes-spec.md §3.4)
      SETUP.drawn.mode = true
      setupButton(tile, "onMtgSetupMode", engineFormatLabel(), SETUP.color.idle, MODE_SPOT, nil, 1700, 620, 90, engineFitFont(engineFormatLabel()))
      -- (and on the east strip the format's two switches, yellow when the host has turned one off, and its Banned list)
      SETUP.drawn.fmt = 0
      for _, b in ipairs(engineFormatButtons()) do
        SETUP.drawn.fmt = SETUP.drawn.fmt + 1
        setupButton(tile, b.click, b.label, b.house and SETUP.color.wait or SETUP.color.idle, b.at, nil, 1700, 620, 90, engineFitFont(b.label))
      end
      -- (and the Custom bans search box beside them, host only: onMtgBanSearch)
      SETUP.drawn.search = true
      SETUP.input(tile, "onMtgBanSearch", "Ban search", ENGINE_CUSTOM_BANS.searchAt, 90,
        "Custom bans (host): a card name, a Scryfall link, colour: blue, keyword: flying or any text, then Enter. The list is in the Notebook, tab 'Custom bans'.")
      -- (and the team mode on its other side, host only: docs/game-modes-spec.md §4.1, §5.5, §6)
      if engineTeamsLabel ~= nil then
        SETUP.drawn.teams = true
        setupButton(tile, "onMtgSetupTeams", engineTeamsLabel(), SETUP.color.idle, TEAMS_SPOT, nil, 1700, 620, 90)
      end
      -- (and Team turns beside it, Two-Headed and Three-Headed Giant only: onMtgSetupTeamTurns; yellow when shared)
      SETUP.drawn.turns = engineTeamTurnsLabel ~= nil and engineTeamTurnsMode() or nil
      if SETUP.drawn.turns then
        setupButton(tile, "onMtgSetupTeamTurns", engineTeamTurnsLabel(), ENGINE_TEAM_TURNS == "shared" and SETUP.color.wait or SETUP.color.idle, engineTeamTurnsSpot(), nil, 1700, 620, 90)
      end
      -- (and Archenemy past it, on either table: onMtgSetupArch)
      if engineArchLabel ~= nil then
        SETUP.drawn.arch = true
        setupButton(tile, "onMtgSetupArch", engineArchLabel(), SETUP.color.idle, ENGINE_ARCH_SPOT, nil, 1700, 620, 90)
      end
    end
  end
  engineScoopRedraw()
end

-- Scoop: each seated player still in the game sees it beside their name at the top (screen UI). Also called after
-- the screen UI is rebuilt (a game start seats players): the rebuilt XML starts with it hidden, and attributes set
-- while TTS is still loading new XML are lost. So nothing until the rebuilt XML is ready: the setup buttons redraw in the
-- frame the first board rebuilds it, and a "true" set then was lost in TTS and cached, so the redraw 3 frames later sent
-- nothing and Scoop never showed (the user's 1v1, 2026-11-13).
function engineScoopRedraw()
  if not panelReady then return end
  local game = engineTable ~= nil and engineTable() or nil
  local running = ENGINE_MODE and game ~= nil and not game.gameOver
  for _, c in ipairs(SETUP.seats) do
    local show = false
    if running and Player[c] ~= nil and Player[c].seated then
      for _, pl in ipairs(game.players or {}) do if pl.color == c and pl.status == "playing" then show = true end end
    end
    -- (through setAttr: shown with a plain UI.setAttribute, its label was drawn dark red on red, 2026-11-10 screenshots)
    setAttr("eng_scoop_" .. c, "active", show and "true" or "false")
    if not show then engineUI.setAttribute("eng_scoopask_" .. c, "active", "false") end
  end
end

-- Engine mode on/off from the middle button (anyone, seated or not, as "mtg engine on/off")
function onMtgSetupEngine(obj, playerColor)
  local pl = Player[playerColor]
  if pl ~= nil then engineChat(ENGINE_MODE and "mtg engine off" or "mtg engine on", pl) end
end

-- Scoop: the button opens the "Concede this game?" box; Scoop there concedes (each player sees only their own)
function onMtgScoopAsk(player, value, id)
  if id == "eng_scoop_" .. player.color then engineUI.setAttribute("eng_scoopask_" .. player.color, "active", "true") end
end
function onMtgScoopYes(player, value, id)
  if id ~= "eng_scoopyes_" .. player.color then return end
  engineUI.setAttribute("eng_scoopask_" .. player.color, "active", "false")
  engineSend("concede", { color = player.color })
end
function onMtgScoopNo(player, value, id)
  if id == "eng_scoopno_" .. player.color then engineUI.setAttribute("eng_scoopask_" .. player.color, "active", "false") end
end

function onMtgSetupReady(obj, playerColor)
  local c = nil
  for _, col in ipairs(SETUP.seats) do if data[col] and data[col].playmat == obj then c = col end end
  if c == nil then return end
  if playerColor ~= c then
    broadcastToColor("[MTG] That's " .. c .. "'s Ready button. Use the one on your own playmat.", playerColor, { 1, 0.65, 0.2 })
    return
  end
  if engineReadyState[c] == "ready" then -- pressed again: not ready any more (the table buttons come back)
    engineReadyState[c] = nil
    return engineSetupButtons()
  end
  engineChat("mtg ready", Player[c])
end

-- Friendly mulligans: ONE count for the whole table (none, 1, 2, none...), the free mulligans each player has in
-- all, the rules' multiplayer free one included (2026-11-10: "one button be the answer for everyone and anyone can
-- click it"; "have it be one button"). One button, on the rim where the Pirate Cannon (540e21) sits outside engine
-- mode (it's hidden in engine mode, the only time this button shows), turned a quarter left from White ("turn it 90
-- left away from the camera, have it sit where the cannon would be"). Start sends the count. A rematch keeps it; a
-- table reload clears it.
engineFriendly = 0
FRIENDLY_SPOT = Vector(TABLE_PROFILE.spots.friendly[1], TABLE_PROFILE.spots.friendly[2], TABLE_PROFILE.spots.friendly[3]) -- (the table's profile; on the 4-player table -47, 1.1, 7.5: on the wood strip in front of the rim, right of Game mode with a gap; the user, 2026-11-14: "move these buttons down here and make sure they don't overlap". It was on the cannon's home, -60 0.732 0, on the rim)
function engineFriendlyLabel()
  return "Free mulligans\n" .. (engineFriendly == 0 and "None" or tostring(engineFriendly))
end
-- n: 0, 1 or 2; pl: who set it (everyone is told)
function engineSetFriendly(n, pl)
  engineFriendly = n
  local who = pl ~= nil and (pl.steam_name or pl.color) or "Someone"
  broadcastToAll("[MTG] " .. tostring(who) .. " set free mulligans for everyone: "
    .. (n == 0 and "none" or string.format("%d each", n) .. " (the rules' free one in a 3+ player game included)") .. ".", { 1, 0.85, 0.4 })
  engineSetupButtons()
end
function onMtgSetupFriendly(obj, playerColor)
  engineSetFriendly((engineFriendly + 1) % 3, Player[playerColor])
end

-- Game modes (docs/game-modes-spec.md §3): Commander (the default) or Standard (60-card decks, 20 life, no commander;
-- 1v1, free-for-all or 2v2). Since the formats (docs/format-banlist-spec.md §3.2) the host picks a format, and the
-- format names its game mode (engineFormatChanged calls engineSetGameMode); "mtg mode standard|commander" picks the
-- Standard or Casual Commander format. The mode goes to the bridge with every deck check and start (and with "hello"),
-- only when it is Standard (the bridge reads no mode as Commander). A table reload is back on Commander, as Free
-- mulligans is back on none. While a game runs, the game's own mode (the bridge's "started") decides what the table
-- shows (engineModeNow).
ENGINE_GAME_MODE = "commander"
engineRunningMode = nil -- the running game's mode, from "started"; nil between games
MODE_SPOT = Vector(TABLE_PROFILE.spots.mode[1], TABLE_PROFILE.spots.mode[2], TABLE_PROFILE.spots.mode[3]) -- (the table's profile; on the 4-player table -47, 1.1, -2.5: left of Free mulligans on the same strip, 10 apart so the two never overlap, clear of the deck importer: live check 2026-11-14)
function engineModeNow()
  if engineRunningMode ~= nil and engineTable ~= nil and engineTable() ~= nil then return engineRunningMode end
  return ENGINE_GAME_MODE
end
-- the mode for a message to the bridge: "standard", or nil for Commander (left out of the message)
function engineModeSent() return ENGINE_GAME_MODE == "standard" and "standard" or nil end
-- mode: "standard" | "commander", the new format's game mode (engineFormatChanged says the change, sends it and
-- clears READY): a team mode the game mode doesn't play back to none, the life counters at its starting life
function engineSetGameMode(mode)
  if mode ~= "standard" and mode ~= "commander" then return end
  if ENGINE_GAME_MODE == mode then return end
  local running = engineTable ~= nil and engineTable() ~= nil and not engineTable().gameOver
  ENGINE_GAME_MODE = mode
  -- (a team mode the new game mode doesn't play goes back to none, said: 2v2 is Standard's, the others Commander's)
  -- (Three-Headed Giant plays in either game mode: kept through the switch)
  if ENGINE_TEAMS ~= nil and ENGINE_TEAM_MODE ~= "3hg" and ENGINE_TEAM_GAME_MODE[ENGINE_TEAM_MODE] ~= mode then
    local was = ENGINE_TEAM_NAMES[ENGINE_TEAM_MODE] or tostring(ENGINE_TEAM_MODE)
    ENGINE_TEAMS = nil
    ENGINE_TEAM_MODE = nil
    broadcastToAll("[MTG] Teams set back to None: " .. was .. " is played in " .. (mode == "standard" and "Commander" or "Standard")
      .. " only, not " .. (mode == "standard" and "Standard" or "Commander") .. ".", { 1, 0.85, 0.4 })
  end
  if not running then engineModeLife(mode == "standard" and 20 or 40) end
  engineSetupButtons()
end

-- ───────── formats, ban lists and the two switches (docs/format-banlist-spec.md §6.1, §6.2) ─────────
-- The Format button sits where Game mode was (MODE_SPOT, its click still onMtgSetupMode): left-click the next format,
-- right-click (TTS's alt_click) the one before; typed "mtg format <name>" (host). Each format names its game mode
-- (commander or standard: life, the commander pieces, the team modes) and, unless it is a Casual one, has a ban list
-- the bridge keeps (Scryfall's, else Forge's). On the east strip: "Banned cards" (allowed or not, house rules) and
-- "Restricted cards" (only for a format with a restricted list), host only, per format, both on (enforced) after a
-- table reload; and "Banned list" (anyone): its count on the label, the names in the Notebook tab "Banned list",
-- rewritten when the bridge sends a changed list (banlistNames). The bridge checks the decks (pieces A and B); the
-- table only says the rules: "format" when they change, and format / banned / restricted with hello, decks and start
-- (nothing for Casual Commander, the bridge's default, so an older bridge sees today's messages).
-- key: the bridge's format key (Scryfall's legality key; the two Casual ones are ours); list: has a ban list;
-- restricted: "copy" (1 copy each) or "commander" (Duel Commander: not as a commander); also: more typed names
ENGINE_FORMATS = {
  { key = "casualcommander", name = "Casual Commander", mode = "commander", also = { "casual", "edhcasual" } },
  { key = "commander", name = "Commander", mode = "commander", list = true, also = { "edh" } },
  { key = "duel", name = "Duel Commander", mode = "commander", list = true, restricted = "commander", note = "its own starting life isn't played yet: 40, as Commander" },
  { key = "paupercommander", name = "Pauper Commander", mode = "commander", list = true, also = { "pdh" }, note = "its own starting life isn't played yet: 40, as Commander" },
  { key = "predh", name = "PreDH", mode = "commander", list = true },
  { key = "casual60", name = "Casual 60-card", mode = "standard", also = { "60card", "casual60card" } },
  { key = "standard", name = "Standard", mode = "standard", list = true },
  { key = "pioneer", name = "Pioneer", mode = "standard", list = true },
  { key = "modern", name = "Modern", mode = "standard", list = true },
  { key = "legacy", name = "Legacy", mode = "standard", list = true },
  { key = "vintage", name = "Vintage", mode = "standard", list = true, restricted = "copy" },
  { key = "pauper", name = "Pauper", mode = "standard", list = true },
  { key = "premodern", name = "Premodern", mode = "standard", list = true },
  { key = "oldschool", name = "Old School", mode = "standard", list = true, restricted = "copy" },
  { key = "historic", name = "Historic", mode = "standard", list = true },
  { key = "timeless", name = "Timeless", mode = "standard", list = true, restricted = "copy" },
  { key = "alchemy", name = "Alchemy", mode = "standard", list = true },
}
ENGINE_FORMAT = "casualcommander"
-- (ENGINE_GAME_MODE follows the format: engineFormatChanged is the one place that sets it, through engineSetGameMode)
ENGINE_BAN_RULES = {} -- format key -> { banned = true, restricted = true }: true is enforced (engineBanRules)
-- what the bridge said: lists = format key -> { source, date, banned, restricted } (counts); missing = format key ->
-- true for a format the bridge has no list for (the Format button skips it); tab: what the Notebook tab holds
-- (engineBanlistTabKey)
ENGINE_BANLIST = { lists = {}, missing = {}, tab = nil }
-- the east strip's spots: the table's profile (tools/table-profile.js spots.banned / restricted / banlist)
ENGINE_FORMAT_SPOTS = {}
for _, k in ipairs({ "banned", "restricted", "banlist" }) do
  local p = TABLE_PROFILE.spots[k]
  ENGINE_FORMAT_SPOTS[k] = Vector(p[1], p[2], p[3])
end
function engineFormatOf(key)
  for _, f in ipairs(ENGINE_FORMATS) do if f.key == key then return f end end
  return nil
end
function engineFormatNow() return engineFormatOf(ENGINE_FORMAT) or ENGINE_FORMATS[1] end
function engineBanRules(key)
  key = key or ENGINE_FORMAT
  if ENGINE_BAN_RULES[key] == nil then ENGINE_BAN_RULES[key] = { banned = true, restricted = true } end
  return ENGINE_BAN_RULES[key]
end
-- a typed name -> its letters and digits, lower case (plain finds: no patterns, docs/format-banlist-spec.md §6.4)
function engineFormatWord(s)
  local out, keep = {}, "abcdefghijklmnopqrstuvwxyz0123456789"
  s = string.lower(tostring(s or ""))
  for i = 1, #s do
    local ch = s:sub(i, i)
    if keep:find(ch, 1, true) then out[#out + 1] = ch end
  end
  return table.concat(out)
end
-- the format a typed name means (its key, its name or one of its other names, whole), or nil
function engineFormatFind(text)
  local w = engineFormatWord(text)
  if w == "" then return nil end
  for _, f in ipairs(ENGINE_FORMATS) do
    if w == f.key or w == engineFormatWord(f.name) then return f end
    for _, a in ipairs(f.also or {}) do if w == a then return f end end
  end
  return nil
end
-- the format `step` (1 or -1) from the current one, past the ones the bridge has no list for
function engineFormatStep(step)
  local n, at = #ENGINE_FORMATS, 1
  for i, f in ipairs(ENGINE_FORMATS) do if f.key == ENGINE_FORMAT then at = i end end
  for _ = 1, n do
    at = (at - 1 + step) % n + 1
    local f = ENGINE_FORMATS[at]
    if not (f.list and ENGINE_BANLIST.missing[f.key]) then return f end
  end
  return engineFormatNow()
end
-- what the Notebook tab holds when it shows list L of format key (ENGINE_BANLIST.tab)
function engineBanlistTabKey(key, L) return key .. "|" .. tostring(L.date) .. "|" .. tostring(L.banned) end
-- "Scryfall, 2026-11-18" for a list the bridge described, or nil
function engineBanSource(L)
  if L == nil then return nil end
  local src = tostring(L.source or "")
  src = src:sub(1, 1):upper() .. src:sub(2)
  return src .. (L.date ~= nil and (", " .. tostring(L.date)) or "")
end
-- the format's rules in words, for the change line and "mtg format"
function engineFormatWords(f)
  local r = engineBanRules(f.key)
  local parts = { f.mode == "standard" and "60+ cards, at most 4 of a card, no commander; 20 life" or "100-card decks with a commander, 40 life" }
  if not f.list then
    parts[#parts + 1] = "no ban list: every card the engine knows"
  else
    parts[#parts + 1] = "banned cards " .. (r.banned and "not allowed" or "allowed (house rule)")
    if f.restricted == "copy" then parts[#parts + 1] = "restricted cards " .. (r.restricted and "1 copy each" or "at the normal limit (house rule)")
    elseif f.restricted == "commander" then parts[#parts + 1] = "restricted cards " .. (r.restricted and "not as a commander" or "allowed as a commander (house rule)") end
    local src = engineBanSource(ENGINE_BANLIST.lists[f.key])
    if src ~= nil then parts[#parts + 1] = "ban list " .. src end
  end
  if f.note ~= nil then parts[#parts + 1] = f.note end
  return f.name .. " (" .. table.concat(parts, "; ") .. ")"
end
-- the rules into a message to the bridge (hello, decks, start): nothing for Casual Commander, the bridge's default
function engineRulesInto(m)
  if ENGINE_FORMAT ~= "casualcommander" then
    local r = engineBanRules()
    m.format, m.banned, m.restricted = ENGINE_FORMAT, r.banned, r.restricted
  end
  return m
end
-- a change of the format or a switch: READY again (every deck was checked under the other rules; in a game the
-- game's own READYs stay, and its end clears them, engineClear), said to everyone, sent, the format's game mode
function engineFormatChanged(pl)
  local running = engineTable ~= nil and engineTable() ~= nil and not engineTable().gameOver
  if not running then for k in pairs(engineReadyState) do engineReadyState[k] = nil end end
  local f = engineFormatNow()
  local r = engineBanRules()
  local who = pl ~= nil and (pl.steam_name or pl.color) or "The host"
  broadcastToAll("[MTG] " .. tostring(who) .. " set the format" .. (running and " for the next game" or "") .. ": " .. engineFormatWords(f)
    .. ". Everyone presses READY again" .. (running and " after this game." or "."), { 1, 0.85, 0.4 })
  engineSend("format", { color = pl and pl.color or nil, format = f.key, mode = f.mode, banned = r.banned, restricted = r.restricted })
  engineSetGameMode(f.mode)
  engineSetupButtons()
end
-- key: a format's key; pl: the host (checked in engineFormatChat)
function engineSetFormat(key, pl)
  local f = engineFormatOf(key)
  if f == nil then return end
  if ENGINE_FORMAT == key then
    if pl ~= nil then pl.broadcast("[MTG] The format is already " .. f.name .. ".", { 1, 0.85, 0.4 }) end
    return
  end
  if f.list and ENGINE_BANLIST.missing[key] then
    if pl ~= nil then pl.broadcast("[MTG] " .. f.name .. " needs its ban list: the bridge hasn't downloaded it yet (mtg banlist refresh).", { 1, 0.65, 0.2 }) end
    return
  end
  ENGINE_FORMAT = key
  engineFormatChanged(pl)
end
-- "mtg mode standard|commander": the Standard or the Casual Commander format (already in that game mode: said)
function engineSetModeFormat(mode, pl)
  local f = engineFormatNow()
  if f.mode == mode then
    pl.broadcast("[MTG] The format is already " .. f.name .. " (" .. (mode == "standard" and "60-card" or "Commander") .. " games). Other formats:  mtg format", { 1, 0.85, 0.4 })
    return
  end
  engineSetFormat(mode == "standard" and "standard" or "casualcommander", pl)
end
-- which: "banned" | "restricted"; on: enforced
function engineSetBanRule(which, on, pl)
  local f = engineFormatNow()
  local r = engineBanRules()
  if not f.list then pl.broadcast("[MTG] " .. f.name .. " has no ban list: every card the engine knows is allowed.", { 1, 0.85, 0.4 }) return end
  if which == "restricted" and f.restricted == nil then pl.broadcast("[MTG] " .. f.name .. " has no restricted list.", { 1, 0.85, 0.4 }) return end
  if r[which] == on then pl.broadcast("[MTG] Already so: " .. engineFormatWords(f) .. ".", { 1, 0.85, 0.4 }) return end
  r[which] = on
  engineFormatChanged(pl)
end
-- the buttons' labels
function engineFormatLabel() return "Format\n" .. engineFormatNow().name end
function engineBannedLabel() return "Banned cards\n" .. (engineBanRules().banned and "Not allowed" or "Allowed") end
function engineRestrictedLabel()
  local on = engineBanRules().restricted
  if engineFormatNow().restricted == "commander" then return "Restricted\n" .. (on and "Not as commander" or "Allowed") end
  return "Restricted\n" .. (on and "1 copy" or "Normal limit")
end
function engineBanlistLabel()
  local f = engineFormatNow()
  if not f.list then return "Banned list\nNone" end
  local L = ENGINE_BANLIST.lists[f.key]
  return "Banned list\n" .. f.name .. ": " .. (L ~= nil and tostring(L.banned or 0) or "?")
end
-- a smaller font for a line longer than 14 letters (the longest the 1700-wide buttons show at 220 today, "Free
-- mulligans"; that the smaller ones fit is not yet seen on the real table)
function engineFitFont(label)
  local longest, rest = 0, tostring(label)
  while true do
    local at = rest:find("\n", 1, true)
    local line = at and rest:sub(1, at - 1) or rest
    if #line > longest then longest = #line end
    if at == nil then break end
    rest = rest:sub(at + 1)
  end
  return longest > 14 and math.max(140, math.floor(220 * 14 / longest)) or 220
end
-- the east strip's buttons for the current format: { click, label, at, color } (engineSetupButtons draws them)
function engineFormatButtons()
  local f = engineFormatNow()
  local r = engineBanRules()
  local out = {}
  if f.list then
    out[#out + 1] = { click = "onMtgSetupBanned", label = engineBannedLabel(), at = ENGINE_FORMAT_SPOTS.banned, house = not r.banned }
    if f.restricted ~= nil then out[#out + 1] = { click = "onMtgSetupRestricted", label = engineRestrictedLabel(), at = ENGINE_FORMAT_SPOTS.restricted, house = not r.restricted } end
  end
  out[#out + 1] = { click = "onMtgSetupBanlist", label = engineBanlistLabel(), at = ENGINE_FORMAT_SPOTS.banlist }
  -- (and Custom bans, every format: docs/custom-bans-spec.md)
  out[#out + 1] = { click = "onMtgSetupCustomBans", label = engineCustomBansLabel(), at = ENGINE_CUSTOM_BANS.at }
  return out
end
-- for engineSetupButtons' redraw signature: what the format buttons show (Custom bans too)
function engineFormatSig()
  local r = engineBanRules()
  return ENGINE_FORMAT .. ":" .. tostring(r.banned) .. ":" .. tostring(r.restricted) .. ":" .. engineBanlistLabel() .. ":" .. engineCustomBansLabel()
end
-- the Banned list button and "mtg banlist": a line to the presser; the names are in the Notebook (asked of the bridge
-- when the tab doesn't hold this format's list)
function engineBanlistShow(color)
  local f = engineFormatNow()
  local L = ENGINE_BANLIST.lists[f.key]
  local text
  if not f.list then text = f.name .. " has no ban list: every card the engine knows is allowed. The host picks a format with the Format button."
  elseif L == nil then text = f.name .. ": the bridge hasn't sent its ban list yet (is it running?)."
  else
    text = f.name .. ": " .. tostring(L.banned or 0) .. " banned" .. ((f.restricted ~= nil and (L.restricted or 0) > 0) and (", " .. tostring(L.restricted) .. " restricted") or "")
      .. ". The full list is in the Notebook, tab 'Banned list' (" .. tostring(engineBanSource(L)) .. ")."
  end
  broadcastToColor("[MTG] " .. text, color, { 1, 0.85, 0.4 })
  if f.list and (L == nil or ENGINE_BANLIST.tab ~= engineBanlistTabKey(f.key, L)) then engineSend("banlist", { color = color, format = f.key }) end
end
-- the bridge's "banlist": { format, source, date, counts = { banned, restricted }, missing = { keys } }
function engineOnBanlist(m)
  if type(m.missing) == "table" then
    ENGINE_BANLIST.missing = {}
    for _, k in ipairs(m.missing) do ENGINE_BANLIST.missing[tostring(k)] = true end
  end
  if m.format ~= nil then
    local c = type(m.counts) == "table" and m.counts or {}
    ENGINE_BANLIST.lists[tostring(m.format)] = { source = m.source, date = m.date, banned = tonumber(c.banned) or 0, restricted = tonumber(c.restricted) or 0 }
  end
  engineSetupButtons()
end
-- the bridge's "banlistNames": { format, source, date, banned = { names }, restricted = { names } }: the Notebook tab
-- "Banned list" rewritten (found by its title; added the first time), for the current format only
function engineOnBanlistNames(m)
  local f = engineFormatOf(m.format)
  if f == nil or f.key ~= ENGINE_FORMAT then return end
  local banned, restricted = {}, {}
  for _, n in ipairs(type(m.banned) == "table" and m.banned or {}) do banned[#banned + 1] = tostring(n) end
  for _, n in ipairs(type(m.restricted) == "table" and m.restricted or {}) do restricted[#restricted + 1] = tostring(n) end
  table.sort(banned)
  table.sort(restricted)
  local L = { source = m.source, date = m.date, banned = #banned, restricted = #restricted }
  ENGINE_BANLIST.lists[f.key] = L
  local lines = { f.name .. ": " .. #banned .. " banned" .. (#restricted > 0 and (", " .. #restricted .. " restricted") or "") .. " (" .. tostring(engineBanSource(L)) .. ").",
    "Rewritten when the format or the list changes. The host picks the format with the Format button.", "", "Banned (" .. #banned .. "):" }
  for _, n in ipairs(banned) do lines[#lines + 1] = n end
  if #restricted > 0 then
    lines[#lines + 1] = ""
    lines[#lines + 1] = "Restricted (" .. #restricted .. (f.restricted == "commander" and ", not as a commander" or ", 1 copy each") .. "):"
    for _, n in ipairs(restricted) do lines[#lines + 1] = n end
  end
  local tab = { title = "Banned list", body = table.concat(lines, "\n"), color = "Grey" }
  local ok, err = pcall(function()
    local found = nil
    for _, t in ipairs(Notes.getNotebookTabs() or {}) do if t.title == tab.title and found == nil then found = t end end
    if found ~= nil then
      tab.index = found.index
      Notes.editNotebookTab(tab)
    else
      Notes.addNotebookTab(tab)
    end
  end)
  if not ok then print("[MTG] Banned list tab: " .. tostring(err)) return end
  ENGINE_BANLIST.tab = engineBanlistTabKey(f.key, L)
  engineSetupButtons()
end
-- "mtg format [name]", "mtg banned on|off", "mtg restricted on|off", "mtg banlist [refresh]" (engineChat,
-- make-engine-copy.js): true when handled
function engineFormatChat(cmd, rest, pl, isHost)
  local f = engineFormatNow()
  if cmd == "format" then
    if rest == "" then
      local names = {}
      for _, g in ipairs(ENGINE_FORMATS) do names[#names + 1] = g.name .. ((g.list and ENGINE_BANLIST.missing[g.key]) and " (no list yet)" or "") end
      pl.broadcast("[MTG] Format: " .. engineFormatWords(f) .. ". Formats: " .. table.concat(names, ", ") .. ". The host changes it:  mtg format <name>  (or the Format button; right-click goes back).", { 1, 0.85, 0.4 })
      return true
    end
    if not isHost then pl.broadcast("[MTG] Only the host can change the format.", { 1, 0.65, 0.2 }) return true end
    local g = engineFormatFind(rest)
    if g == nil then pl.broadcast("[MTG] No format called '" .. rest .. "'. Type  mtg format  for the list.", { 1, 0.65, 0.2 }) return true end
    engineSetFormat(g.key, pl)
    return true
  elseif cmd == "banned" or cmd == "restricted" then
    if rest ~= "on" and rest ~= "off" then
      pl.broadcast("[MTG] " .. engineFormatWords(f) .. ". The host changes it:  mtg banned off  (banned cards allowed) / on,  mtg restricted off  (the normal copy limit) / on  (or the buttons).", { 1, 0.85, 0.4 })
      return true
    end
    if not isHost then pl.broadcast("[MTG] Only the host can change the format.", { 1, 0.65, 0.2 }) return true end
    engineSetBanRule(cmd, rest == "on", pl)
    return true
  elseif cmd == "banlist" then
    if rest == "refresh" then
      if not isHost then pl.broadcast("[MTG] Only the host can refresh the ban lists.", { 1, 0.65, 0.2 }) return true end
      engineSend("banlist", { color = pl.color, refresh = true })
      pl.broadcast("[MTG] Asking the bridge to check the ban lists now...", { 0.8, 0.8, 0.8 })
    else engineBanlistShow(pl.color) end
    return true
  end
  return false
end
-- the bridge's two ban list messages and its custom bans, before the others (the GIF frames' way, below)
engineBanlistPrevMsg = engineOnMessage
function engineOnMessage(m)
  if type(m) == "table" and (m.t == "banlist" or m.t == "banlistNames" or m.t == "customBans") then
    local d = m
    if type(m.json) == "string" then
      local ok, x = pcall(engineJsonDecode, m.json)
      if not ok or type(x) ~= "table" then ok, x = pcall(JSON.decode, m.json) end
      -- (said in the log: a dropped list leaves the Banned list button on "?" with no other sign why)
      if not ok or type(x) ~= "table" then print("[MTG] " .. m.t .. ": the bridge's message could not be read") return end
      d = x
    end
    if m.t == "banlist" then return engineOnBanlist(d) end
    if m.t == "customBans" then return engineOnCustomBans(d) end
    return engineOnBanlistNames(d)
  end
  return engineBanlistPrevMsg(m)
end
-- every life counter to n (the next game's starting life), with no change line: only between games
function engineModeLife(n)
  for _, guid in pairs(LIFE_TRACKERS) do
    local o = getObjectFromGUID(guid)
    if o ~= nil and o.getVar("count") ~= n then pcall(function() o.setVar("count", n) o.call("sL", n) o.call("updateSave") end) end
  end
end
-- The commander pieces in Standard (engine mode on): the commander damage trackers go under the table, hidden and
-- locked, their spot written on them (memo "enginemode:x,y,z,lock", so a reloaded table puts them back), and the
-- command zones' tax labels show no number. Back as they were otherwise. Only on a change (engineModeKey; nil after a
-- load: trackers a saved Standard table put away come back, and the labels, never blanked in this session, stay).
engineModeKey = nil
function engineModePieces()
  local std = ENGINE_MODE == true and engineModeNow() == "standard"
  if engineModeKey == std then return end
  local was = engineModeKey
  engineModeKey = std
  for _, row in pairs(CMD_DAMAGE) do
    for _, guid in pairs(row) do
      local o = getObjectFromGUID(guid)
      if o ~= nil then
        local memo = tostring(o.memo or "")
        local hidden = memo:sub(1, 11) == "enginemode:"
        if std and not hidden then
          local p = o.getPosition()
          o.memo = string.format("enginemode:%.3f,%.3f,%.3f,%s", p.x, p.y, p.z, tostring(o.getLock()))
          o.setLock(true)
          o.setPosition(p + Vector(0, -15, 0))
          o.setInvisibleTo(engineEveryone())
        elseif not std and hidden then
          -- (the spot by plain finds: x, y, z and the lock between commas)
          local parts, rest = {}, memo:sub(12)
          while true do
            local at = rest:find(",", 1, true)
            if at == nil then parts[#parts + 1] = rest break end
            parts[#parts + 1] = rest:sub(1, at - 1)
            rest = rest:sub(at + 1)
          end
          o.setInvisibleTo({})
          local x, y, z = tonumber(parts[1]), tonumber(parts[2]), tonumber(parts[3])
          if x ~= nil and y ~= nil and z ~= nil then o.setPosition(Vector(x, y, z)) o.setLock(parts[4] == "true") end
          o.memo = nil
        end
      end
    end
  end
  if not std and was ~= true then return end
  for _, list in pairs(TAX_LABELS) do
    for _, guid in ipairs(list) do
      local o = getObjectFromGUID(guid)
      if o ~= nil then
        local label = std and "" or tostring(o.getVar("val") or 0)
        for i = 0, 9 do pcall(function() o.editButton({ index = i, label = label }) end) end
      end
    end
  end
end
-- the Format button (onMtgSetupMode: the Game mode button's spot and name): the next format, the one before on a
-- right-click (alt_click), as "mtg format ..." typed (the host only, said there)
function onMtgSetupMode(obj, playerColor, alt)
  local pl = Player[playerColor]
  if pl ~= nil then engineChat("mtg format " .. engineFormatStep(alt and -1 or 1).key, pl) end
end
-- the two switches (the host only, as typed) and the Banned list button (anyone)
function onMtgSetupBanned(obj, playerColor)
  local pl = Player[playerColor]
  if pl ~= nil then engineChat("mtg banned " .. (engineBanRules().banned and "off" or "on"), pl) end
end
function onMtgSetupRestricted(obj, playerColor)
  local pl = Player[playerColor]
  if pl ~= nil then engineChat("mtg restricted " .. (engineBanRules().restricted and "off" or "on"), pl) end
end
function onMtgSetupBanlist(obj, playerColor)
  if Player[playerColor] ~= nil then engineBanlistShow(playerColor) end
end

-- ───────── custom bans: a house ban list, every format (docs/custom-bans-spec.md) ─────────
-- The bridge keeps the list and resolves every search; the table only carries text. On the east strip: the "Ban search"
-- box and the Custom bans button (spots.custombans; the box 10 toward the strip's middle from it), hidden in a game
-- as the other setup buttons. The host types a card name, a link, "colour: blue", "keyword: flying" or any text in the
-- box; Enter or a click away sends it ("custombans" with search), as  mtg ban <text>  does. The Custom bans button
-- sends the Notebook tab "Custom bans" as written (the host's ticks, unticks and Add: lines; anyone may press it, the
-- bridge changes nothing for a non-host). The bridge answers "customBans": the tab rewritten, the count on the label,
-- a line to the presser, and on a change READY again (between games). Only the host (engineIsHost) changes them.
-- rules / cards: the bridge's counts (nil before its first customBans); at / searchAt: the button's and the box's
-- spots; sent / sentAt: the last search sent (a box that loses focus after Enter sent it isn't sent twice); list: the
-- hash of the list the tab was last written from ("" none, nil not yet), sent back so the bridge knows a tab written
-- before a later change and lifts nothing from it
ENGINE_CUSTOM_BANS = { rules = nil, cards = nil, tab = "Custom bans", sent = nil, sentAt = nil, list = nil }
do
  local p = TABLE_PROFILE.spots.custombans
  local b = ENGINE_FORMAT_SPOTS.banlist
  -- (a profile from before custom bans: 4 further out than Banned list)
  ENGINE_CUSTOM_BANS.at = p ~= nil and Vector(p[1], p[2], p[3]) or Vector(b.x + 4, b.y, b.z)
  ENGINE_CUSTOM_BANS.searchAt = Vector(ENGINE_CUSTOM_BANS.at.x, ENGINE_CUSTOM_BANS.at.y, ENGINE_CUSTOM_BANS.at.z + 10)
end
function engineCustomBansLabel()
  local n = ENGINE_CUSTOM_BANS.rules
  if n == nil then return "Custom bans\n?" end
  if n == 0 then return "Custom bans\nNone" end
  return "Custom bans\n" .. n .. (n == 1 and " rule" or " rules")
end
-- s without spaces, tabs or line breaks at either end, its line breaks as spaces (plain finds: no patterns)
function engineBanTrim(s)
  s = tostring(s or "")
  local ws = " \t\r\n"
  local a, z = 1, #s
  while a <= z and ws:find(s:sub(a, a), 1, true) do a = a + 1 end
  while z >= a and ws:find(s:sub(z, z), 1, true) do z = z - 1 end
  s = s:sub(a, z)
  local out = {}
  for i = 1, #s do
    local ch = s:sub(i, i)
    out[#out + 1] = (ch == "\n" or ch == "\r") and " " or ch
  end
  return table.concat(out)
end
-- the Notebook tab "Custom bans" as the players left it, "" when there is none
function engineCustomBansBody()
  local body = ""
  local ok, err = pcall(function()
    for _, t in ipairs(Notes.getNotebookTabs() or {}) do if t.title == ENGINE_CUSTOM_BANS.tab and body == "" then body = tostring(t.body or "") end end
  end)
  if not ok then print("[MTG] Custom bans tab: " .. tostring(err)) end
  return body
end
-- "custombans" to the bridge: the tab as written, and the search (nil for the button); host: may change them
function engineCustomBansSend(pl, search)
  engineSend("custombans", { color = pl.color, host = engineIsHost(pl) and true or false, body = engineCustomBansBody(), search = search, list = ENGINE_CUSTOM_BANS.list })
end
-- a search from the box or "mtg ban <text>" (the host only)
function engineCustomBansSearch(pl, text)
  if not engineIsHost(pl) then pl.broadcast("[MTG] Only the host can change custom bans.", { 1, 0.65, 0.2 }) return end
  ENGINE_CUSTOM_BANS.sent, ENGINE_CUSTOM_BANS.sentAt = text, os.clock()
  pl.broadcast("[MTG] Custom bans: looking up '" .. text .. "'...", { 0.8, 0.8, 0.8 })
  engineCustomBansSend(pl, text)
end
-- the "Ban search" box: TTS calls it on each key (selected true) and when it loses focus (selected false). Enter adds a
-- line break to an object input's text, so a line break sends at once; else the text goes when the box loses focus.
-- Either way the box is cleared. A non-host is told and their text cleared, nothing sent.
function onMtgBanSearch(obj, playerColor, value, selected)
  value = tostring(value or "")
  local enter = value:find("\n", 1, true) ~= nil
  if selected and not enter then return end
  local text = engineBanTrim(value)
  local pl = Player[playerColor]
  if text == "" or pl == nil then return end
  for _, i in ipairs(obj.getInputs() or {}) do
    if i.input_function == "onMtgBanSearch" then obj.editInput({ index = i.index, value = "" }) end
  end
  -- (the same text again within 2 s: the focus loss after Enter, if TTS kept the old text in the box)
  if ENGINE_CUSTOM_BANS.sent == text and ENGINE_CUSTOM_BANS.sentAt ~= nil and os.clock() - ENGINE_CUSTOM_BANS.sentAt < 2 then return end
  engineCustomBansSearch(pl, text)
end
-- the Custom bans button (anyone: a non-host gets the count and the Notebook pointer from the bridge)
function onMtgSetupCustomBans(obj, playerColor)
  local pl = Player[playerColor]
  if pl ~= nil then engineCustomBansSend(pl, nil) end
end
-- "mtg ban <text>" (host: engineCustomBansSearch checks) and "mtg bans" (anyone); raw: the text after the command, as
-- typed: true when handled
function engineCustomBansChat(cmd, raw, pl, isHost)
  if cmd == "bans" then
    local n = ENGINE_CUSTOM_BANS.rules
    if n == nil then pl.broadcast("[MTG] Custom bans: the bridge hasn't sent them yet (is it running?).", { 1, 0.85, 0.4 })
    else
      pl.broadcast("[MTG] Custom bans (house rules, every format): " .. (n == 0 and "none" or (n .. (n == 1 and " rule, " or " rules, ") .. tostring(ENGINE_CUSTOM_BANS.cards or 0) .. " cards"))
        .. ". The list is in the Notebook, tab 'Custom bans'. The host adds with the Ban search box on the setup tile or  mtg ban <text>.", { 1, 0.85, 0.4 })
    end
    return true
  elseif cmd == "ban" then
    local text = engineBanTrim(raw)
    if text == "" then pl.broadcast("[MTG] Use:  mtg ban <card name, Scryfall link, colour: blue, keyword: flying, or any text>   (the list:  mtg bans)", { 1, 0.85, 0.4 }) return true end
    engineCustomBansSearch(pl, text)
    return true
  end
  return false
end
-- the bridge's "customBans": { rules, cards, body, list, write, said, color, changed }. write false (a non-host's
-- press): a tab that is there with text is left as it is (the host may be part way through ticking it)
function engineOnCustomBans(m)
  local n = tonumber(m.rules) or 0
  ENGINE_CUSTOM_BANS.rules, ENGINE_CUSTOM_BANS.cards = n, tonumber(m.cards) or 0
  if type(m.body) == "string" and m.body ~= "" then
    local tab = { title = ENGINE_CUSTOM_BANS.tab, body = m.body, color = "Grey" }
    local ok, err = pcall(function()
      local found = nil
      for _, t in ipairs(Notes.getNotebookTabs() or {}) do if t.title == ENGINE_CUSTOM_BANS.tab and found == nil then found = t end end
      if found ~= nil and m.write == false and engineBanTrim(found.body) ~= "" then return end
      if found ~= nil then
        tab.index = found.index
        Notes.editNotebookTab(tab)
      else
        Notes.addNotebookTab(tab)
      end
      ENGINE_CUSTOM_BANS.list = type(m.list) == "string" and m.list or ""
    end)
    if not ok then print("[MTG] Custom bans tab: " .. tostring(err)) end
  end
  if type(m.said) == "string" and m.said ~= "" and m.color ~= nil and Player[m.color] ~= nil then
    broadcastToColor((m.said:sub(1, 5) == "[MTG]" and "" or "[MTG] ") .. m.said, m.color, { 1, 0.85, 0.4 })
  end
  if m.changed then
    -- (as a format change, engineFormatChanged: in a game its own READYs stay and its end clears them)
    local running = engineTable ~= nil and engineTable() ~= nil and not engineTable().gameOver
    if not running then for k in pairs(engineReadyState) do engineReadyState[k] = nil end end
    broadcastToAll("[MTG] Host changed the custom bans" .. (running and " for the next game" or "") .. ": " .. n .. (n == 1 and " rule" or " rules")
      .. " (see the Notebook, tab 'Custom bans'). Everyone presses READY again" .. (running and " after this game." or "."), { 1, 0.85, 0.4 })
  end
  engineSetupButtons()
end

function onMtgSetupStart(obj, playerColor)
  local game = engineTable ~= nil and engineTable() or nil
  local pl = Player[playerColor]
  if pl == nil then return end
  if game ~= nil and game.gameOver then
    engineKeepEngineMode = true -- (back to READY, engine mode stays on)
    engineChat("mtg reset", pl) -- (as typed: anyone once the game is over)
    return
  end
  if game ~= nil then return end
  local seated = seatedSetupColors()
  for _, c in ipairs(seated) do
    if engineReadyState[c] ~= "ready" then
      broadcastToColor("[MTG] Waiting for " .. c .. " to press READY.", playerColor, { 1, 0.85, 0.4 })
      return
    end
  end
  if #seated == 0 then return end
  engineStartGame(pl, #seated == 1 and "ai 1" or "")
end

function onPlayerChangeColor(color)
  if engineSetupButtons ~= nil then engineSetupButtons() end
  -- (a player who sits down while engine mode is on is promoted; one who leaves their seat is demoted: make-engine-copy.js)
  -- (two frames on: TTS may not have updated the player's seat yet when this runs)
  Wait.frames(function()
    if enginePromoteSeated == nil then return end
    local ok, err = pcall(enginePromoteSeated)
    if not ok then print("[MTG] promote seated players: " .. tostring(err)) end
  end, 2)
  -- (a player back in their seat mid-game is drawn again at once, not at the next once-a-second look: engineSeatCheck)
  Wait.frames(function() pcall(engineSeatCheck) end, 2)
end

-- ───────── a player away from their seat and back (lag-outs, 2026-11-15) ─────────
-- "When someone lags out or lag spikes the game bugs out" (the user, from real games). A player whose TTS drops out is
-- out of their seat until they are back in it, and the table draws only seated players: a board that comes meanwhile
-- leaves their hand cards out (engineRender destroys what it didn't place), and their question's panel goes when the screen UI is built for the seats left (engineRenderPanels). Nothing drew them
-- again once they were back, because the game was waiting for that very player: no board, no question came. In the
-- 2026-11-13 and 11-14 group games Yellow was asked and the game stood still for 1-6 minutes three times (#647 at
-- 01:40:34, #379 at 23:02:59, #1512 at 23:34:03) until the host reloaded the table, whose "hello" got the game sent
-- again, and Yellow answered within seconds each time. And the table's own onPlayerDisconnect turns a leaving player's
-- hand face down, which nothing turned back.
-- So, while an engine game runs, the seats are looked at once a second (and when a player changes colour): a human
-- game seat left empty is said once (and written to the table log), and one taken again is drawn again from the board
-- the table has: its hand face up and back in the hand, the screen UI built again and sent to every screen, its open
-- question shown again. The bridge keeps the seat all along (it never hears of TTS seats). "mtg refresh" does the same
-- for your own seat and also asks the bridge for the whole game again, the reload's cure, without a reload.
engineSeatWatch = { seated = nil, refreshAt = {} }
-- the human seats of the running game (colour -> true), nil with no game running
function engineGameSeats()
  local t = engineTable ~= nil and engineTable() or nil
  if not ENGINE_MODE or t == nil or t.gameOver then return nil end
  local out = {}
  for _, pl in ipairs(t.players or {}) do if pl.color ~= nil and not pl.ai and data[pl.color] ~= nil then out[pl.color] = true end end
  return out
end
-- colour's view drawn again from the table's last board (see above)
function engineSeatBack(color)
  local t = engineTable ~= nil and engineTable() or nil
  if not ENGINE_MODE or t == nil or Player[color] == nil or not Player[color].seated then return end
  for i = 1, Player[color].getHandCount() do
    for _, o in ipairs(Player[color].getHandObjects(i) or {}) do
      if tostring(o.getGMNotes()):find("^engine:") ~= nil then
        local r = o.getRotation()
        if math.abs(((r.z + 180) % 360) - 180) > 90 then o.setRotation(Vector(r.x, r.y, 0)) end
      end
    end
  end
  builtFor = nil -- (the screen UI set again, not only updated: what a screen that dropped out shows is unknown)
  engineRender(t)
  -- (once the rebuilt panels are up, three frames on: engineRenderPanels)
  Wait.frames(function()
    local p = enginePrompts[color]
    if p == nil then return end
    local ok, err = pcall(engineOnPrompt, p)
    if not ok then print("[MTG] question shown again for " .. tostring(color) .. ": " .. tostring(err)) end
  end, 5)
end
function engineSeatCheck()
  local seats = engineGameSeats()
  if seats == nil then engineSeatWatch.seated = nil return end
  local now = {}
  for _, c in ipairs(getSeatedPlayers()) do now[c] = true end
  local was = engineSeatWatch.seated
  engineSeatWatch.seated = now
  if was == nil then return end
  for c in pairs(seats) do
    if was[c] and not now[c] then
      engineTableLog(c, "left the seat mid-game (lag-out or disconnect); the game keeps it")
      broadcastToAll("[MTG] " .. c .. " is out of their seat: the game keeps it, cards and all. Once they sit down again their view is drawn again (or they type  mtg refresh).", { 1, 0.85, 0.4 })
    elseif now[c] and not was[c] then
      engineTableLog(c, "back in the seat: their view drawn again")
      engineSeatBack(c)
    end
  end
end
Wait.time(function() pcall(engineSeatCheck) end, 1, -1)
-- "mtg refresh" (make-engine-copy.js): your own seat drawn again, and the whole game asked for again (at most every 5 s)
function engineRefreshSeat(color)
  local seats = engineGameSeats()
  if seats == nil or not seats[color] then broadcastToColor("[MTG] Refresh: you have no seat in a running engine game.", color, { 1, 0.85, 0.4 }) return end
  local at = engineSeatWatch.refreshAt[color]
  if at ~= nil and os.clock() - at < 5 then broadcastToColor("[MTG] Refresh: done a moment ago.", color, { 1, 0.85, 0.4 }) return end
  engineSeatWatch.refreshAt[color] = os.clock()
  engineTableLog(color, "mtg refresh")
  broadcastToColor("[MTG] Drawing your view again...", color, { 1, 0.85, 0.4 })
  engineSeatBack(color)
  engineHello(true)
end
-- on load (engine mode is off then): the middle tile with its engine switch
Wait.frames(function() if engineSetupButtons ~= nil then pcall(engineSetupButtons) end end, 60)
-- and every 2 s while no game is running: buttons wiped or left from another state are drawn again
Wait.time(function()
  local t = engineTable ~= nil and engineTable() or nil
  if t == nil or t.gameOver then pcall(engineSetupButtons) end
end, 2, -1)

-- ───────── manual fix by vote (PLAN M7, docs/m7-manual-fix-spec.md) ─────────
-- The bridge sends `fix` = { id, state, by, waiting, lines, message } with the board while a fix is under way
-- (voting -> pausing -> editing -> review -> applying). While the engine is paused (editing, review, applying) the
-- table holds its board: nothing snaps back, and in editing every seated player may pick up, turn and flip any
-- engine card. A card dropped on a pile or the library pops back out and lies there, so every moved card is a loose
-- card whose area (dropArea) says where it went. Done reads the cards that were touched and sends the change list;
-- numbers (life, poison, counters) are set by chat:  mtg fix life blue 31 / mtg fix poison red 2 /
-- mtg fix counters +1/+1 3  (the card under your pointer). When the fix ends the next board is drawn as usual: the
-- engine's new one after an apply, the old one after Cancel (everything goes back where it was).
-- Once paused, the panel first asks which kind of fix (§12): "Edit the board" is the above; "Fix from hand" keeps the
-- cards locked and lists each player's hand in their Engine panel instead (see "fix from hand" below).
engineFix = nil
engineFixTouched = {}  -- engine card id -> true: picked up, turned, flipped or taken from a pile while editing
engineFixExtra = {}    -- key -> op, from the chat commands
engineFixBottom = {}   -- engine card id -> true: "Put on the bottom of the library" (right-click) while editing
ENGINE_FIX_EDIT = false -- (read by the life and commander-damage counters' scripts: they work again while editing)
FIX_HOLD = { editing = true, review = true, applying = true }
do
  local F = { sig = nil }
  function engineFixXml(c)
    -- (the Fix... button itself, eng_fixcall_, is in the dock: panelXml)
    return '<Panel id="eng_fixp_' .. c .. '" visibility="' .. c .. '" width="660" height="270" rectAlignment="UpperCenter" offsetXY="0 -250" color="#161616F0" active="false">'
      .. '<Text id="eng_fixtext_' .. c .. '" width="640" height="200" rectAlignment="UpperCenter" offsetXY="0 -8" fontSize="17" resizeTextForBestFit="true" resizeTextMinSize="11" resizeTextMaxSize="17" color="#FFFFFF" alignment="UpperCenter"> </Text>'
      .. '<HorizontalLayout width="560" height="40" rectAlignment="LowerCenter" offsetXY="0 10" spacing="16" childForceExpandWidth="true">'
      .. '<Button id="eng_fixbyes_' .. c .. '" onClick="onMtgFix" color="#2e7d32" textColor="#ffffff" fontSize="18" fontStyle="Bold" active="false">Yes</Button>'
      -- (the kind question's second answer, "Edit the board": §12)
      .. '<Button id="eng_fixbk_' .. c .. '" onClick="onMtgFix" color="#2e3a59" textColor="#ffffff" fontSize="18" fontStyle="Bold" active="false">Edit the board</Button>'
      .. '<Button id="eng_fixbno_' .. c .. '" onClick="onMtgFix" color="#8e2a2a" textColor="#ffffff" fontSize="18" fontStyle="Bold" active="false">No</Button>'
      .. '</HorizontalLayout></Panel>\n'
  end
  function F.waitingFor(fix, c) return heldIn((fix and fix.waiting) or {}, c) end
  -- the engine card id of a card object (not a pile or the library deck), or nil
  function F.cardId(o) return o ~= nil and tostring(o.getGMNotes()):match("^engine:(engine%-card%-%d+)$") or nil end
  -- Which kind of fix (§12): "hand" (fix from hand: the cards stay locked, each player picks free plays from their own
  -- hand and permanents in their Engine panel) or "board" (edit the board, as above); nil until someone picks one.
  -- The bridge's `fix.kind` wins; else the pick made on this table (F.kind, for that fix id).
  function F.kindOf(fix)
    if fix == nil then return nil end
    if fix.kind == "hand" or fix.kind == "board" then return fix.kind end
    if F.kind ~= nil and F.kind.id == fix.id then return F.kind.kind end
    return nil
  end
  function F.paused() return engineFix ~= nil and engineFix.state == "editing" end
  -- Waiting for an empty stack with a question of this seat's open (a trigger's "pay {2}?"): the fix panel steps
  -- aside for it, a small "Cancel fix" button instead. F.asked: those seats, for the redraw's signature.
  F.asideOn = {}
  function F.aside(fix, c) return fix ~= nil and fix.state == "pausing" and enginePrompts[c] ~= nil end
  function F.asked(fix)
    local out = {}
    for c in pairs(engineColors) do if F.aside(fix, c) then out[#out + 1] = c end end
    table.sort(out)
    return table.concat(out, ",")
  end
  -- editing the board: engine cards unlocked, moves read back at Done
  function F.editing() return F.paused() and F.kindOf(engineFix) == "board" end
  -- the panel's text and its buttons for one seat: text, yes, no, and the kind question's "Edit the board"
  function engineFixPanel(fix, c)
    local mine = F.waitingFor(fix, c)
    local who = tostring(fix.by or "A player")
    local waits = (#(fix.waiting or {}) > 0 and not mine) and ("\nWaiting for " .. table.concat(fix.waiting, ", ") .. "...") or ""
    local lines = (fix.lines and #fix.lines > 0) and ("\n- " .. table.concat(fix.lines, "\n- ")) or ""
    local s = fix.state
    if s == "voting" then return who .. " asks to pause the game for a manual fix." .. waits, mine and "Pause" or nil, mine and "Keep playing" or "Cancel"
    elseif s == "pausing" then return "Manual fix: waiting for a moment with nothing on the stack...", nil, "Cancel"
    elseif s == "editing" then
      local refused = fix.message and ("\nThe engine refused the last list: " .. tostring(fix.message)) or ""
      local kind = F.kindOf(fix)
      if kind == nil then
        return "MANUAL FIX - the engine is paused. Which kind of fix?\n- Fix from hand: cast, activate or play cards from your hand for free (or activate your own permanents), or put a hand card into your graveyard. The cards on the table stay locked.\n- Edit the board: move, turn and flip the engine's cards by hand."
          .. refused, "Fix from hand", "Cancel", "Edit the board"
      elseif kind == "hand" then
        return "FIX FROM HAND - the engine is paused.\nPick what should have happened in your Engine panel, then press Done. Nothing happens until everyone agrees. A note for the log: the panel's box, or  mtg fix note <text>."
          .. F.listText() .. refused, "Done", "Cancel"
      end
      return "MANUAL FIX - the engine is paused.\nMove cards to where they belong (battlefield, graveyard, exile, library, hand, command zone), turn them to tap or untap, flip them face down, drop an aura or equipment onto its permanent, right-click for the library's top or bottom. Life and commander damage: their counters. Also: mtg fix poison red 2 / mtg fix counters +1/+1 3 (the card under your pointer) / mtg fix token treasure."
        .. refused, "Done", "Cancel"
    elseif s == "review" then return who .. " wants to apply these changes:" .. lines .. waits, mine and "Apply" or nil, mine and "Not yet" or "Cancel"
    elseif s == "applying" then return "Applying the changes..." .. lines, nil, nil end
    return "", nil, nil
  end
  function engineFixUpdate(fix)
    local entering = fix ~= nil and fix.state == "editing" and (engineFix == nil or engineFix.state ~= "editing")
    -- (a new fix starts with an empty pick list and no notes)
    if (fix and fix.id) ~= F.picksFor then F.handReset(fix and fix.id) end
    engineFix = fix
    if fix == nil then engineFixTouched, engineFixExtra = {}, {} end
    local leaving = fix == nil and F.menued ~= nil
    -- editing the board (not the kind question, not a fix from hand: the cards stay locked then)
    local board = fix ~= nil and fix.state == "editing" and F.kindOf(fix) == "board"
    local unlock = board and not F.unlocked
    F.unlocked = board
    ENGINE_FIX_EDIT = board
    -- "mtg mana <n>" called this fix: add the mana and press Done for its caller. The fix is its own when it shows up
    -- (voting or pausing) within 30 s of the call, then for as long as it takes to pause: on another player's turn the
    -- wait for an empty stack ran past 30 s and the full menu opened instead (live 2026-11-16, White in AI 1's draw step)
    local mine = fix ~= nil and fix.by ~= nil and engineAutoMana ~= nil and engineAutoMana[fix.by] or nil
    if mine ~= nil and mine.id == nil and (fix.state == "voting" or fix.state == "pausing") and os.clock() - mine.at < 30 then mine.id = fix.id end
    -- (its fix ended unpaused, Cancel or a vote's No: the call is spent)
    if fix == nil and engineAutoMana ~= nil then for c, a in pairs(engineAutoMana) do if a.id ~= nil then engineAutoMana[c] = nil end end end
    local auto = entering and mine or nil
    if auto ~= nil then
      engineAutoMana[fix.by] = nil
      if auto.id == fix.id or (auto.id == nil and os.clock() - auto.at < 30) then
        local by = fix.by
        Wait.frames(function() if F.paused() then engineFixSet(by, "mana " .. auto.rest) engineFixDone(by) end end, 2)
      end
    end
    if unlock then
      -- (engine cards lie locked; piles and the library stay locked: search them to take a card out). A right-click
      -- puts a card on top of or under its library.
      -- (back to editing after a declined vote: the items of the first round go first, so a card never lists them twice)
      for _, o in ipairs(F.menued or {}) do if o ~= nil and not o.isDestroyed() then o.clearContextMenu() end end
      F.menued = {}
      for id, o in pairs(engineObjs) do
        if o ~= nil and not o.isDestroyed() and o.type == "Card" and tostring(id):find("^engine%-card%-") then
          o.setLock(false)
          for _, where in ipairs({ "top", "bottom" }) do
            o.addContextMenuItem(where == "top" and "Fix: top of its library" or "Fix: bottom of its library", function(playerColor)
              if not F.editing() or not engineColors[playerColor] then return end
              local meta = engineMeta[id] or {}
              local d = data[meta.color or playerColor]
              if d == nil or d.libraryZone == nil or o.isDestroyed() then return end
              engineFixTouched[id] = true
              engineFixBottom[id] = where == "bottom" or nil
              o.setPosition(d.libraryZone.getPosition() + Vector(0, 2, 0))
            end)
          end
          F.menued[#F.menued + 1] = o
        end
      end
    end
    if leaving then
      for _, o in ipairs(F.menued) do if o ~= nil and not o.isDestroyed() then o.clearContextMenu() end end
      F.menued = nil
      engineFixBottom = {}
      -- (a life or commander-damage counter turned during the fix shows the engine's number again by itself: the
      -- board after the fix is drawn as usual, and updateTrackers sets every counter that differs)
    end
    local over = lastTable == nil or lastTable.gameOver
    local sig = table.concat({ tostring(over), fix and table.concat({ tostring(fix.id), tostring(fix.state), tostring(fix.by),
      table.concat(fix.waiting or {}, ","), table.concat(fix.lines or {}, ","), tostring(fix.message), tostring(F.kindOf(fix)), F.ver, F.asked(fix) }, "|") or "-" }, ";")
    if sig == F.sig then return end
    F.sig = sig
    for c in pairs(engineColors) do
      if Player[c] ~= nil and Player[c].seated then
        -- (while it waits for an empty stack, a seat with a question open sees only a small "Cancel fix" where Fix... sits:
        -- the big panel lay over the question's own, live 2026-11-16, Smothering Tithe's "pay {2}?")
        local aside = F.aside(fix, c)
        setAttr("eng_fixcall_" .. c, "active", ((fix == nil and not over) or aside) and "true" or "false")
        if aside ~= (F.asideOn[c] == true) then
          F.asideOn[c] = aside
          setAttr("eng_fixcall_" .. c, "preferredWidth", aside and "96" or "64")
          setText("eng_fixcall_" .. c, aside and "Cancel fix" or "Fix...")
        end
        setAttr("eng_fixp_" .. c, "active", (fix ~= nil and not aside) and "true" or "false")
        if fix ~= nil then
          local text, yes, no, alt = engineFixPanel(fix, c)
          setText("eng_fixtext_" .. c, text)
          setAttr("eng_fixbyes_" .. c, "active", yes and "true" or "false")
          if yes then setText("eng_fixbyes_" .. c, yes) end
          setAttr("eng_fixbk_" .. c, "active", alt and "true" or "false")
          setAttr("eng_fixbno_" .. c, "active", no and "true" or "false")
          if no then setText("eng_fixbno_" .. c, no) end
        end
      end
    end
    -- a fix from hand lists each player's hand in their Engine panel (engineFixHandDraw); it goes back to its
    -- questions when the fix moves on
    if panelReady then
      local on = F.handMode()
      for c in pairs(engineColors) do
        if (on or F.handOn[c]) and Player[c] ~= nil and Player[c].seated and data[c] ~= nil then updatePanel(c) updateOptions(c) end
      end
    end
  end
  function engineFixRedraw()
    F.sig = nil
    engineFixUpdate(engineFix)
  end
  -- a question opened or closed: while the fix waits to pause, its panel steps aside or comes back (F.aside)
  function engineFixAside()
    if engineFix ~= nil and engineFix.state == "pausing" then engineFixUpdate(engineFix) end
  end
  function onMtgFix(player, value, id)
    local c = player.color
    local fix = engineFix
    local choosing = fix ~= nil and fix.state == "editing" and F.kindOf(fix) == nil
    -- (the same button reads "Cancel fix" while the panel steps aside for a question, F.aside)
    if id == "eng_fixcall_" .. c then engineSend("fix", { color = c, action = fix ~= nil and "cancel" or "call" })
    elseif id == "eng_fixbk_" .. c and choosing then F.choose(c, "board")
    elseif id == "eng_fixbyes_" .. c and fix ~= nil then
      if choosing then F.choose(c, "hand")
      elseif fix.state == "editing" then engineFixDone(c)
      elseif F.waitingFor(fix, c) then engineSend("fix", { color = c, action = "vote", accept = true }) end
    elseif id == "eng_fixbno_" .. c and fix ~= nil then
      if F.waitingFor(fix, c) then engineSend("fix", { color = c, action = "vote", accept = false })
      else engineSend("fix", { color = c, action = "cancel" }) end
    end
  end
  -- Where a loose engine card is now: a hand (either hand zone), else the first seat whose area holds it.
  function engineFixWhere(o)
    for c in pairs(engineColors) do
      if Player[c] ~= nil and (isInHand(o, c, 1) or isInHand(o, c, 2)) then return "hand", c end
    end
    local pos = o.getPosition()
    for c in pairs(engineColors) do
      local area = dropArea(c, pos)
      if area ~= "elsewhere" then return area, c end
    end
    return nil, nil
  end
  -- The change list from the touched cards: { ops } or { unplaced = names }.
  function engineFixRead()
    local before = {}
    for _, pl in ipairs((lastTable and lastTable.players) or {}) do
      for _, z in ipairs({ "hand", "battlefield", "graveyard", "exile", "command" }) do
        for _, c in ipairs(pl[z] or {}) do before[c.id] = { zone = z, color = pl.color, tap = c.tap and true or false, fd = c.fd and true or false, att = c.att } end
      end
    end
    local now, posOf = {}, {}
    for _, o in ipairs(getObjects()) do
      local gm = tostring(o.getGMNotes())
      local id = F.cardId(o)
      local pz, pc = gm:match("^engine:(%a+):(%a+)$")
      if id ~= nil and o.type == "Card" then posOf[id] = o.getPosition() end
      if id ~= nil and engineFixTouched[id] and before[id] ~= nil and o.type == "Card" then
        local zone, color = engineFixWhere(o)
        local planned, p = enginePlanned[id], o.getPosition()
        local kept = planned ~= nil and (p.x - planned.x) ^ 2 + (p.z - planned.z) ^ 2 < 1.0
        if kept then zone, color = before[id].zone, before[id].color end
        local tapped = false
        if zone == "battlefield" then
          local g = seatGeometry(color)
          local rel = ((o.getRotation().y - (g and g.rotY or 0)) % 360 + 360) % 360
          tapped = (rel > 45 and rel < 135) or (rel > 225 and rel < 315)
        end
        now[id] = { zone = zone, color = color, tap = tapped, fd = o.is_face_down and true or false, name = tostring(o.getName()):match("^[^\n]*"), kept = kept }
      elseif (pz == "graveyard" or pz == "exile") and o.type == "Deck" then
        for _, e in ipairs(o.getObjects() or {}) do
          local eid = tostring(e.gm_notes):match("^engine:(engine%-card%-%d+)$")
          if eid ~= nil and engineFixTouched[eid] and before[eid] ~= nil then now[eid] = { zone = pz, color = pc, tap = false, fd = before[eid].fd } end
        end
      end
    end
    -- a card dropped onto another permanent (overlapping it) goes on that permanent
    for id, n in pairs(now) do
      if n.zone == "battlefield" and not n.kept then
        local best, bestD = nil, 1.3 ^ 2
        for hid, hp in pairs(posOf) do
          local hb = before[hid]
          if hid ~= id and hb ~= nil and hb.zone == "battlefield" and (now[hid] == nil or now[hid].zone == "battlefield") then
            local d = (hp.x - posOf[id].x) ^ 2 + (hp.z - posOf[id].z) ^ 2
            if d < bestD then best, bestD = hid, d end
          end
        end
        n.host = best
      end
    end
    local ops, unplaced = {}, {}
    local ids = {}
    for id in pairs(now) do ids[#ids + 1] = id end
    table.sort(ids, function(a, b) return (tonumber(a:match("%d+$")) or 0) < (tonumber(b:match("%d+$")) or 0) end)
    for _, id in ipairs(ids) do
      local b, n = before[id], now[id]
      if n.zone == nil then unplaced[#unplaced + 1] = n.name or id
      else
        if n.zone ~= b.zone or (n.zone == "library" and engineFixBottom[id]) then
          local op = { op = "move", card = id, zone = n.zone }
          if n.zone == "library" and engineFixBottom[id] then op.position = "bottom" end
          ops[#ops + 1] = op
        end
        if n.zone == "battlefield" and n.host ~= nil and n.host ~= b.att then ops[#ops + 1] = { op = "attach", card = id, to = n.host }
        elseif n.zone == "battlefield" and n.host == nil and b.att ~= nil and not n.kept then ops[#ops + 1] = { op = "attach", card = id } end
        if n.zone == "battlefield" and n.color ~= b.color then ops[#ops + 1] = { op = "control", card = id, player = n.color } end
        if n.zone == "battlefield" and n.tap ~= (b.zone == "battlefield" and b.tap) then ops[#ops + 1] = { op = "tap", card = id, tapped = n.tap } end
        if n.zone ~= "hand" and n.zone ~= "library" and n.zone ~= "graveyard" and n.fd ~= b.fd then ops[#ops + 1] = { op = "faceDown", card = id, value = n.fd } end
      end
    end
    -- the table's own counters, turned while editing (a number typed by chat wins over its counter)
    for _, pl in ipairs((lastTable and lastTable.players) or {}) do
      local c = pl.color
      local lt = c and getObjectFromGUID(LIFE_TRACKERS[c] or "")
      local life = lt and tonumber(lt.getVar("count"))
      if life ~= nil and pl.life ~= nil and life ~= pl.life and life >= 0 and engineFixExtra["life:" .. c] == nil then
        ops[#ops + 1] = { op = "life", player = c, n = math.floor(life) }
      end
      for from, guid in pairs((c and CMD_DAMAGE[c]) or {}) do
        local o = getObjectFromGUID(guid)
        local v = o and tonumber(o.getVar("val"))
        if v ~= nil and v >= 0 and v ~= ((pl.cmdDamage or {})[from] or 0) and engineColors[from] then
          ops[#ops + 1] = { op = "commanderDamage", player = c, from = from, n = math.floor(v) }
        end
      end
    end
    return F.extraOps(ops), unplaced
  end
  -- the chat numbers (life, poison, counters, tokens, mana) after the other ops, sorted by key
  function F.extraOps(ops)
    local keys = {}
    for k in pairs(engineFixExtra) do keys[#keys + 1] = k end
    table.sort(keys)
    for _, k in ipairs(keys) do ops[#ops + 1] = engineFixExtra[k] end
    return ops
  end
  -- Done: the change list to the bridge, { color, action = "done", ops, kind?, notes? } (kind: "hand" or "board" once
  -- picked; notes: { { color, text } } from mtg fix note / the panel's box, never ops). A fix from hand sends its picks
  -- in list order, then the chat numbers; editing the board sends what the touched cards read back.
  function engineFixDone(color)
    local kind = F.kindOf(engineFix)
    local ops, unplaced
    if kind == "hand" then ops, unplaced = F.handOps(), {}
    else ops, unplaced = engineFixRead() end
    if #unplaced > 0 then
      tell(color, "Not in any zone: " .. table.concat(unplaced, ", ") .. ". Put each on a battlefield, graveyard, exile, library, hand or command zone first.")
      return
    end
    if #ops == 0 then
      tell(color, kind == "hand" and "Nothing picked yet: pick what should have happened in your Engine panel first (or press Cancel)."
        or "Nothing was changed yet. Move some cards first (or press Cancel).")
      return
    end
    local msg = { color = color, action = "done", ops = ops }
    if kind ~= nil then msg.kind = kind end
    local notes = F.noteList()
    if #notes > 0 then msg.notes = notes end
    engineSend("fix", msg)
  end
  F.KINDS = (function() local t = {} for key, label in pairs(COUNTER_NAMES) do t[label:lower()] = key end return t end)()
  -- mtg fix life <colour> <n> / poison <colour> <n> / counters <kind> <n> (hovered card)
  function engineFixSet(color, rest)
    if not F.paused() then tell(color, "The game isn't paused for a fix.") return end
    -- mtg fix note <text>: what should have happened, for the log (any kind of fix; an empty one removes it)
    if rest == "note" or rest:find("^note%s") then F.setNote(color, rest:sub(5), true) return end
    -- mtg fix token <what> [for <colour>] [tapped]
    local what0, body = rest:match("^(%a+)%s+(.+)$")
    if what0 == "token" then
      local tapped = body:find("%f[%a]tapped%f[%A]") ~= nil
      body = body:gsub("%f[%a]tapped%f[%A]", "")
      -- (the leftmost "for <who>" that ends the text, by an unanchored find: "^(.-)%s+for..." raised "pattern too
      -- complex" in TTS on 99+ characters, tmp/pattern-trap/audit.md)
      local forAt, _, forWho = body:find("%s+for%s+(%a+)%s*$")
      local name = forAt ~= nil and body:sub(1, forAt - 1) or nil
      local who = color
      if forWho ~= nil then
        who = nil
        for c in pairs(engineColors) do if c:lower() == forWho:lower() then who = c end end
        if who == nil then tell(color, "No player " .. forWho .. ".") return end
      end
      name = (name or body):gsub("^%s+", ""):gsub("%s+$", "")
      if name == "" then tell(color, "Use:  mtg fix token treasure  (or  mtg fix token 1/1 green saproling for red tapped)") return end
      F.tokens = (F.tokens or 0) + 1
      engineFixExtra[string.format("token:%03d", F.tokens)] = { op = "createToken", script = name, player = who, tapped = tapped }
      tell(color, "New token for " .. engineSeatName(who) .. ": " .. name .. (tapped and ", tapped" or "") .. " (press Done to list the changes).")
      return
    end
    -- mtg fix mana <n> [for <colour>]: n of each colour (W U B R G and colourless) that stays in the pool through the
    -- steps until the end of the turn (Forge's persistent mana; 2026-10-26, for testing against a harmless AI: "99 mana")
    if what0 == "mana" then
      local k, forWho = body:match("^(%d+)%s*for%s+(%a+)%s*$")
      k = tonumber(k or body:match("^(%d+)%s*$") or "")
      local who = color
      if forWho ~= nil then
        who = nil
        for c in pairs(engineColors) do if c:lower() == forWho:lower() then who = c end end
      end
      if k == nil or k < 1 or k > 99 or who == nil then tell(color, "Use:  mtg fix mana <1-99> [for <colour>]  (that many of each colour)") return end
      local syms = {}
      for _, m in ipairs({ "W", "U", "B", "R", "G", "C" }) do for _ = 1, k do syms[#syms + 1] = m end end
      engineFixExtra["mana:" .. who] = { op = "mana", player = who, mana = table.concat(syms, " ") }
      tell(color, engineSeatName(who) .. " gets " .. k .. " of each colour until the end of the turn (press Done to list the changes).")
      return
    end
    local what, a, n = rest:match("^(%a+)%s+(%S+)%s+(%d+)$")
    n = tonumber(n or "")
    if what == "life" or what == "poison" then
      local who = nil
      for c in pairs(engineColors) do if c:lower() == tostring(a):lower() then who = c end end
      if who == nil or n == nil then tell(color, "Use:  mtg fix " .. what .. " <colour> <number>") return end
      engineFixExtra[what .. ":" .. who] = { op = what, player = who, n = n }
      tell(color, engineSeatName(who) .. "'s " .. what .. " will be " .. n .. " (press Done to list the changes).")
    elseif what == "counters" then
      local o = Player[color] ~= nil and Player[color].getHoverObject() or nil
      local id = F.cardId(o)
      if id == nil or n == nil then tell(color, "Point at a card and type  mtg fix counters +1/+1 3") return end
      local kind = F.KINDS[tostring(a):lower()] or tostring(a):upper():gsub("[^%w]", "_")
      engineFixExtra["counters:" .. id .. ":" .. kind] = { op = "counters", card = id, kind = kind, n = n }
      tell(color, o.getName() .. ": " .. n .. " " .. tostring(a) .. " counter(s) (press Done to list the changes).")
    else
      tell(color, "Use:  mtg fix life <colour> <n>,  mtg fix poison <colour> <n>,  mtg fix counters <kind> <n>,  mtg fix token <what> [for <colour>],  mtg fix mana <n> [for <colour>],  mtg fix note <text>")
    end
  end
  -- ───── fix from hand (§12): each player's Engine panel (eng_panel_, free while the engine is paused: the screen UI
  -- has no room for a panel of its own, 4 seats are at ~58 of 60 KB) lists their own hand, and their permanents with an
  -- activated ability, with Cast free / Activate free / Play land / To graveyard. A pick only joins the list: one per
  -- card, shared by everyone, in the order things happen; its owner moves it up or down or takes it out. Done sends the
  -- list as ops (freeCast / freeActivate / freeLand with the player's colour, move to the graveyard); the notes go
  -- beside the ops. The bridge words the lines for the vote and maps colours to slots (tmp/fix-from-hand-table.md).
  F.picks, F.notes, F.sel, F.page, F.rows, F.handOn, F.ver = {}, {}, {}, {}, {}, {}, 0
  F.OP = { cast = "freeCast", activate = "freeActivate", land = "freeLand" }
  F.ACT = { cast = "Cast free", activate = "Activate free", land = "Play land", grave = "To graveyard" }
  F.WORDS = {
    cast = function(who, name) return who .. " casts " .. name .. " for free" end,
    activate = function(who, name) return who .. " activates " .. name .. "'s ability for free" end,
    land = function(who, name) return who .. " plays " .. name .. " for free (the land drop stays unused)" end,
    grave = function(who, name) return who .. " puts " .. name .. " into their graveyard (no effect)" end,
  }
  -- the keywords of activated abilities that work from a hand / on the battlefield (a line of the text starts with one)
  F.HAND_WORDS = { "cycling", "ninjutsu", "commander ninjutsu", "channel", "forecast", "transmute", "bloodrush", "reinforce" }
  F.BF_WORDS = { "equip", "fortify", "level up", "outlast", "crew", "reconfigure", "station" }
  function F.handMode() return F.paused() and F.kindOf(engineFix) == "hand" end
  -- (updatePanel asks) this seat's Engine panel shows the hand list
  function engineFixHandWants(c) return F.handMode() and engineColors[c] ~= nil end
  function F.handReset(id)
    F.picks, F.notes, F.sel, F.page, F.picksFor = {}, {}, {}, {}, id
    -- (the kind picked here, for another fix: fix ids start at 1 again in the next game, and its first fix would
    -- skip the kind question)
    if F.kind ~= nil and F.kind.id ~= id then F.kind = nil end
    F.ver = F.ver + 1
  end
  function F.choose(c, kind)
    if not engineColors[c] or engineFix == nil then return end
    F.kind = { id = engineFix.id, kind = kind }
    engineSend("fix", { color = c, action = "kind", kind = kind })
    engineFixRedraw()
  end
  -- a card's text as lines, reminder text left out ("Cycling {2} ({2}, Discard this card: Draw a card.)")
  function F.lines(card)
    local out = {}
    for line in (tostring(card.ct or card.tx or "") .. "\n"):gmatch("([^\n]*)\n") do out[#out + 1] = (line:gsub("%b()", "")) end
    return out
  end
  -- "cost: effect" split at the first colon, nil without one (a plain find: TTS's Lua raises "pattern too complex"
  -- when a pattern such as "^([^:]*):" fails on a line of 99+ characters, tmp/pattern-trap/rule.md)
  function F.split(line)
    local at = line:find(":", 1, true)
    if at == nil then return nil, nil end
    return line:sub(1, at - 1), line:sub(at + 1)
  end
  function F.starts(line, words)
    local head = line:lower():match("^%s*(%a+ ?%a*)") or ""
    for _, w in ipairs(words) do
      if head == w or head:sub(1, #w + 1) == w .. " " or (w == "cycling" and head:find("cycling", 1, true)) then return true end
    end
    return false
  end
  -- (a guess from the text, as Forge words it: a wrong one is refused by the engine with a reason, and the list
  -- goes back to editing)
  function F.handAbility(card)
    local name = tostring(card.n or "")
    for _, line in ipairs(F.lines(card)) do
      if F.starts(line, F.HAND_WORDS) then return true end
      local cost = F.split(line)
      if cost ~= nil and (cost:find("from your hand", 1, true)
        or (cost:find("Discard", 1, true) and (cost:find("this card", 1, true) or (name ~= "" and cost:find(name, 1, true))))) then return true end
    end
    return false
  end
  -- a non-mana activated ability on the battlefield: a keyword, or "cost: effect" whose cost is mana, a tap, a
  -- sacrifice ... or loyalty, and whose effect isn't "Add ..."
  function F.bfAbility(card)
    for _, line in ipairs(F.lines(card)) do
      if F.starts(line, F.BF_WORDS) then return true end
      local cost, effect = F.split(line)
      if cost ~= nil and not F.starts(line, F.HAND_WORDS) and not effect:find("^%s*Add ") and not cost:find("from your ", 1, true) then
        local loyalty = #cost <= 6 and cost:find("[%dX]") ~= nil and cost:find("%a%a") == nil
        if loyalty or cost:find("{", 1, true) or cost:find("^%s*Sacrifice") or cost:find("^%s*Discard") or cost:find("^%s*Pay ")
          or cost:find("^%s*Exile") or cost:find("^%s*Remove") or cost:find("^%s*Tap ") or cost:find("^%s*Untap ") or cost:find("^%s*Return") then return true end
      end
    end
    return false
  end
  -- what one seat may pick: { id, name, where = "hand" | "battlefield", acts } from the last board (its own hand; the
  -- permanents it controls with an ability)
  function F.cards(c)
    local out = {}
    for _, pl in ipairs((lastTable and lastTable.players) or {}) do
      if pl.color == c then
        for _, card in ipairs(pl.hand or {}) do
          if card.id ~= nil and card.n ~= nil and not card.fd then
            -- (a land is never cast, a land creature such as Dryad Arbor included: the engine would refuse the
            -- whole list, "has no spell to cast")
            local land, spell = false, #(card.ty or {}) == 0
            for _, t in ipairs(card.ty or {}) do if t == "Land" then land = true else spell = true end end
            if land then spell = false end
            local acts = {}
            if spell then acts[#acts + 1] = "cast" end
            if F.handAbility(card) then acts[#acts + 1] = "activate" end
            if land then acts[#acts + 1] = "land" end
            acts[#acts + 1] = "grave"
            out[#out + 1] = { id = card.id, name = tostring(card.n), where = "hand", acts = acts }
          end
        end
      end
    end
    for _, pl in ipairs((lastTable and lastTable.players) or {}) do
      for _, card in ipairs(pl.battlefield or {}) do
        if card.id ~= nil and card.n ~= nil and not card.fd and not card.po and (card.ctl == c or (card.ctl == nil and pl.color == c)) and F.bfAbility(card) then
          out[#out + 1] = { id = card.id, name = tostring(card.n), where = "battlefield", acts = { "activate" } }
        end
      end
    end
    return out
  end
  function F.can(c, id, act)
    for _, e in ipairs(F.cards(c)) do
      if e.id == id then for _, a in ipairs(e.acts) do if a == act then return true end end end
    end
    return false
  end
  function F.pickLine(p) return F.WORDS[p.act](engineSeatName(p.color), p.name) end
  function F.noteList()
    local out = {}
    for c, t in pairs(F.notes) do
      local s = tostring(t):gsub("^%s+", ""):gsub("%s+$", "")
      if s ~= "" then out[#out + 1] = { color = c, text = s:sub(1, 200) } end
    end
    table.sort(out, function(a, b) return a.color < b.color end)
    return out
  end
  -- the list as the main fix panel shows it
  function F.listText()
    local out = {}
    for i, p in ipairs(F.picks) do out[#out + 1] = "\n" .. i .. ". " .. F.pickLine(p) end
    for _, n in ipairs(F.noteList()) do out[#out + 1] = "\nNote (" .. engineSeatName(n.color) .. "): " .. n.text end
    return #out > 0 and ("\nThe list:" .. table.concat(out)) or "\nThe list is empty."
  end
  -- the panel's rows for one seat: the whole list (yours with Move up / Move down / Remove under the one you clicked),
  -- then what you can still pick
  function F.rowsFor(c)
    local rows, picked = {}, {}
    for i, p in ipairs(F.picks) do
      picked[p.id] = true
      local mine, open = p.color == c, p.color == c and F.sel[c] == p.id
      rows[#rows + 1] = { kind = "pick", id = p.id, label = (open and "> " or "") .. i .. ". " .. F.pickLine(p), color = open and "#8a7428" or (mine and "#6b5a1e" or "#333333") }
      if open then
        rows[#rows + 1] = { kind = "up", id = p.id, label = "      Move up", color = "#2e3a59" }
        rows[#rows + 1] = { kind = "down", id = p.id, label = "      Move down", color = "#2e3a59" }
        rows[#rows + 1] = { kind = "remove", id = p.id, label = "      Take it out of the list", color = "#8e2a2a" }
      end
    end
    for _, e in ipairs(F.cards(c)) do
      if not picked[e.id] then
        for _, act in ipairs(e.acts) do
          rows[#rows + 1] = { kind = "add", id = e.id, act = act, name = e.name, where = e.where, color = "#262626",
            label = F.ACT[act] .. ": " .. e.name .. (e.where == "battlefield" and " (on the battlefield)" or "") }
        end
      end
    end
    return rows
  end
  -- (updateOptions asks first) draws the hand list into this seat's Engine panel; false when it isn't showing (and
  -- the panel's note box becomes the search box again)
  function engineFixHandDraw(c)
    if not engineFixHandWants(c) then
      if F.handOn[c] then
        F.handOn[c] = nil
        setAttr("eng_search_" .. c, "placeholder", "Search...")
        setAttr("eng_search_" .. c, "characterLimit", "0")
        setText("eng_search_" .. c, "")
      end
      return false
    end
    F.handOn[c] = true
    local rows = F.rowsFor(c)
    local per, first = POOL, 1
    if #rows > POOL then
      per = POOL - 1
      F.page[c] = (F.page[c] or 0) % math.ceil(#rows / per)
      first = F.page[c] * per + 1
    end
    local last = math.min(#rows, first + per - 1)
    local slots, k = {}, 0
    engineVisible[c] = {}
    for i = first, last do
      k = k + 1
      slots[k] = rows[i]
      setButton("eng_opt_" .. c .. "_" .. k, { text = rows[i].label, color = rows[i].color, active = "true" })
    end
    for j = k + 1, per do setAttr("eng_opt_" .. c .. "_" .. j, "active", "false") end
    if per < POOL then
      slots[POOL] = { kind = "more" }
      setButton("eng_opt_" .. c .. "_" .. POOL, { text = string.format("More... (%d-%d of %d)", first, last, #rows), color = "#333333", active = "true" })
    end
    F.rows[c] = slots
    setText("eng_title_" .. c, "Fix from hand")
    setText("eng_text_" .. c, (#rows == 0 and "Your hand is empty. " or "") .. "A pick only joins the list: nothing happens until everyone agrees. The list runs top to bottom (spells: the last one resolves first). Click a line of yours to move it or take it out.")
    setAttr("eng_search_" .. c, "active", "true")
    setAttr("eng_search_" .. c, "placeholder", "Note: what should have happened (optional)")
    setAttr("eng_search_" .. c, "characterLimit", "200")
    setText("eng_search_" .. c, F.notes[c] or "")
    setText("eng_confirm_" .. c, "Done: show the list to everyone")
    setAttr("eng_confirm_" .. c, "interactable", "true")
    setAttr("eng_confirm_" .. c, "active", "true")
    setAttr("eng_cancel_" .. c, "active", "false")
    return true
  end
  -- (onMtgSlot / onMtgConfirm ask first) a click in the hand list: slot number, or "done"; false when the list isn't
  -- showing for this seat
  function engineFixHandClick(c, slot)
    if not F.handOn[c] then return false end
    if not engineFixHandWants(c) then return true end -- (a click on a list that is going away)
    if slot == "done" then engineFixDone(c) return true end
    local r = (F.rows[c] or {})[slot]
    if r == nil then return true end
    local at = nil
    for i, p in ipairs(F.picks) do if p.id == r.id then at = i end end
    if r.kind == "more" then F.page[c] = (F.page[c] or 0) + 1
    elseif r.kind == "pick" then
      local p = at and F.picks[at]
      if p == nil then return true end
      if p.color ~= c then tell(c, "Only " .. engineSeatName(p.color) .. " can move or take out that line.") return true end
      F.sel[c] = F.sel[c] ~= p.id and p.id or nil
    elseif r.kind == "up" or r.kind == "down" then
      local to = at and (r.kind == "up" and at - 1 or at + 1)
      if to == nil or F.picks[to] == nil then return true end
      F.picks[at], F.picks[to] = F.picks[to], F.picks[at]
    elseif r.kind == "remove" then
      if at ~= nil then table.remove(F.picks, at) end
      F.sel[c] = nil
    elseif r.kind == "add" then
      if at ~= nil then tell(c, r.name .. " is in the list already.") return true end
      if not F.can(c, r.id, r.act) then tell(c, r.name .. " can't be picked for that now.")
      else F.picks[#F.picks + 1] = { color = c, id = r.id, act = r.act, name = r.name, where = r.where } end
    end
    F.ver = F.ver + 1
    engineFixRedraw()
    return true
  end
  -- (onMtgSearch asks first) the note box: what was typed, as it is (trimmed when sent)
  function engineFixHandNote(c, value)
    if not F.handOn[c] or not engineFixHandWants(c) then return false end
    value = tostring(value or ""):sub(1, 200)
    uiCache["eng_search_" .. c] = value
    F.setNote(c, value, false)
    return true
  end
  -- said: typed in chat (mtg fix note <text>): trimmed and confirmed to the player
  function F.setNote(c, text, said)
    text = tostring(text or ""):sub(1, 200)
    local bare = text:gsub("^%s+", ""):gsub("%s+$", "")
    if said then
      F.notes[c] = bare ~= "" and bare or nil
      tell(c, bare ~= "" and ("Note: " .. bare .. " (it goes to the log with the fix)") or "Note taken out.")
    else
      F.notes[c] = text ~= "" and text or nil
    end
    F.ver = F.ver + 1
    engineFixRedraw()
  end
  -- the picks as ops, in list order (a pick whose card has moved is taken out and its owner told), then the chat
  -- numbers (life, poison, counters, tokens, mana)
  function F.handOps()
    local keep, ops = {}, {}
    for _, p in ipairs(F.picks) do
      if F.can(p.color, p.id, p.act) then keep[#keep + 1] = p
      else tell(p.color, p.name .. " isn't where it was: taken out of the list.") end
    end
    if #keep ~= #F.picks then F.picks = keep F.ver = F.ver + 1 engineFixRedraw() end
    for _, p in ipairs(F.picks) do
      if p.act == "grave" then ops[#ops + 1] = { op = "move", card = p.id, zone = "graveyard" }
      else ops[#ops + 1] = { op = F.OP[p.act], card = p.id, player = p.color } end
    end
    return F.extraOps(ops)
  end
  -- (engineRender asks first) the board waits while the engine is paused: only the zones the bridge left out are
  -- filled in from the last board, and the panel is updated
  -- (a fix from hand moved nothing on the table: while the engine plays its picks, asking for targets and the like, the
  -- board is drawn as the engine has it)
  function engineFixHolds(m)
    if m.fix == nil or not FIX_HOLD[m.fix.state] or lastTable == nil then return false end
    if m.fix.state == "applying" and F.kindOf(m.fix) == "hand" then return false end
    mergeStatic(m)
    lastTable = m
    local ok, err = pcall(engineFixUpdate, m.fix)
    if not ok then print("[MTG] manual fix: " .. tostring(err)) end
    return true
  end
  F.act = onPlayerAction
  function onPlayerAction(player, action, targets)
    if ENGINE_MODE and lastTable ~= nil and F.editing() then
      local A = Player.Action
      if not engineColors[player.color] then
        for _, o in ipairs(targets or {}) do if isEngineCard(o) then return false end end
        return true
      end
      local free = action == A.Select or action == A.PickUp or action == A.FlipOver
        or action == A.RotateIncrementalLeft or action == A.RotateIncrementalRight
      for _, o in ipairs(targets or {}) do
        if isEngineCard(o) then
          if not free then tell(player.color, "During a manual fix cards can be moved, turned and flipped only.") return false end
          if action ~= A.Select then engineFixTouched[engineIdOf(o)] = true end
        end
      end
      return true
    end
    return F.act(player, action, targets)
  end
  F.drop = onObjectDrop
  function onObjectDrop(color, obj)
    if engineFix ~= nil and FIX_HOLD[engineFix.state] then return end
    return F.drop(color, obj)
  end
  F.enter = onObjectEnterContainer
  function onObjectEnterContainer(container, obj)
    if F.editing() and F.cardId(obj) ~= nil then
      -- (it stays a loose card on that spot: the spot says where it went)
      local guid, id = obj.getGUID(), engineIdOf(obj)
      engineFixTouched[id] = true
      Wait.frames(function()
        if container == nil or container.isDestroyed() or container.type ~= "Deck" then return end
        pcall(function()
          container.takeObject({ guid = guid, position = container.getPosition() + Vector(0, 1.2, 0), smooth = false,
            callback_function = function(card) if card ~= nil then card.setLock(false) end end })
        end)
      end, 1)
      return
    end
    if F.enter ~= nil then return F.enter(container, obj) end
  end
  F.leave = onObjectLeaveContainer
  function onObjectLeaveContainer(container, obj)
    if F.editing() and F.cardId(obj) ~= nil then
      engineFixTouched[F.cardId(obj)] = true
    end
    if F.leave ~= nil then return F.leave(container, obj) end
  end
end

-- Cards thrown or flicked into a hand they don't belong in (no drop event reaches the table then: playtest 2026-10-23,
-- Blue's card landed in White's hand, and its face showed to White): an engine card entering a hand zone other than
-- its owner's, or any hand when it isn't a hand card, goes back where the engine has it at once. (A manual fix's
-- editing is left alone: moving cards into hands is how a fix says "to the hand".)
do
  local before = onObjectEnterZone
  function onObjectEnterZone(zone, obj)
    if before ~= nil then before(zone, obj) end
    if not ENGINE_MODE or lastTable == nil or zone == nil or obj == nil or zone.type ~= "Hand" then return end
    local id = tostring(obj.getGMNotes()):match("^engine:(engine%-card%-%d+)$")
    local meta = id and engineMeta[id]
    if meta == nil or (engineFix ~= nil and engineFix.state == "editing") then return end
    local zp, owner = zone.getPosition(), nil
    for c in pairs(engineColors) do
      for i = 1, 2 do
        local t = Player[c] ~= nil and Player[c].getHandTransform(i) or nil
        if t ~= nil and (t.position.x - zp.x) ^ 2 + (t.position.z - zp.z) ^ 2 < 1 then owner = c end
      end
    end
    -- (the table's own cards in its owner's second hand zone too: a scry's looked-at card is laid there, and set this
    -- off, "can't go into another player's hand", hp-08 #4 2026-10-28)
    if (meta.zone == "hand" or meta.zone == "playable" or meta.hand2) and owner == meta.color then return end
    -- (a card of that player's open scry or surveil, by the question itself: Grave Researcher's surveil card still set it
    -- off, its record being the library's when it reached the hand, hp-06 #15 2026-10-28)
    if owner ~= nil then
      local _, sp = engineScryOpen(owner)
      if sp ~= nil and engineScryIndex(sp, id) ~= nil then return end
    end
    engineInHand[id] = true -- (out of a hand by a jump: TTS lays hand cards out again after a smooth move)
    Wait.frames(function() if lastTable ~= nil then engineRender(lastTable) end end, 2)
    if meta.color ~= nil then tell(meta.color, "Cards can't go into another player's hand: it went back.") end
  end
end

-- Hand-test deck kits (tools/make-handtest-kits.js): a bag holding a 39-card test deck and its commander, with a
-- "Load into my seat" button. Its deck goes on the player's library spot and the commander on their command zone,
-- ready for READY and Start. Not during a game; a test deck already there is replaced; the player's own cards there
-- stop it (they would merge).
function engineLoadTestKit(params)
  local kit, c = getObjectFromGUID((params and params.guid) or ""), params and params.color
  local d = c and data[c]
  -- (broadcastToColor throws for a colour nobody sits at)
  local say = function(t) if c ~= nil and Player[c] ~= nil and Player[c].seated then broadcastToColor("[MTG] " .. t, c, { 1, 0.85, 0.4 }) else print("[MTG] " .. t) end end
  if kit == nil or d == nil or d.libraryZone == nil then if c ~= nil and Player[c] ~= nil then say("Sit at a seat with a playmat first.") end return end
  local t = engineTable ~= nil and engineTable() or nil
  if t ~= nil and not t.gameOver then return say("Not during a game: press New game (or type  mtg reset ) first.") end
  -- (an empty kit was already loaded: a second click on its button deleted the deck it had just put down, as an "old
  -- test deck", and loaded nothing, 2026-10-22)
  if #(kit.getObjects() or {}) == 0 then return say(kit.getName() .. " is empty: it is already loaded (or put its deck back in to load it again).") end
  local lib = d.libraryZone.getPosition()
  local label = getObjectFromGUID((TAX_LABELS[c] or {})[1] or "")
  local cmd = label and label.getPosition() or lib
  local near = function(p, q) return math.abs(p.x - q.x) < 2.5 and math.abs(p.z - q.z) < 2.5 end
  local old = {}
  for _, o in ipairs(getObjects()) do
    if (o.type == "Card" or o.type == "Deck") and o ~= kit then
      local p, gm = o.getPosition(), tostring(o.getGMNotes())
      if near(p, lib) or near(p, cmd) then
        if gm == "testcard" then old[#old + 1] = o
        elseif not gm:find("^engine") then return say("Your own " .. string.lower(o.type) .. " is on your library or command spot: move it off first (it would merge with the test deck).") end
      end
    end
  end
  for _, o in ipairs(old) do o.destruct() end -- (an earlier test deck: replaced)
  local name = kit.getName()
  -- (commanders side by side, each its own card: a partner or Background pair put on one spot merged into a pile the
  -- table doesn't read as commanders, "not ready", hp-09 gap 2026-10-29; within the command spot's 2.5 reach)
  local k = 0
  for _, e in ipairs(kit.getObjects()) do
    local isDeck = tostring(e.name):find("^Test deck") ~= nil
    if not isDeck then k = k + 1 end
    kit.takeObject({ guid = e.guid, smooth = false, position = isDeck and Vector(lib.x, 2, lib.z) or Vector(cmd.x + 1.4 * (k - 1), 2, cmd.z),
      rotation = isDeck and Vector(0, 180, 180) or Vector(0, 180, 0) })
  end
  say(name .. " loaded. Press READY, then Start. (For a harmless AI: type  mtg aideck ai_passive_lands  first.)")
end
end

-- ───────── scry, the table's way (2026-10-24) ─────────
-- "Make sure scry cards use the TTS mechanic": as the table's own Scry button (scry1 deals the cards into the second hand
-- zone), an engine scry puts its cards there, face up, seen by that player only. Dragged onto the library a card stays
-- on top (the last one dragged ends up on top); clicked (or right-click > Bottom) it goes to the bottom, dragged onto
-- the graveyard it goes there (surveil). Done answers; so does dragging the last card out. Cards still in the zone stay
-- on top. The bridge marks such a question with "scry" and reads the answer "__tts", "top:<id>"..., "move:<id>"...
engineScry = {} -- colour -> { promptId, top = { ids in the order dragged }, gone = { id -> true }, menu = { id -> true } }
function engineScryOpen(color)
  local p = enginePrompts[color]
  if p == nil or p.scry == nil then engineScry[color] = nil return nil end
  local st = engineScry[color]
  if st == nil or st.promptId ~= p.promptId then
    st = { promptId = p.promptId, top = {}, gone = {}, menu = {} }
    engineScry[color] = st
  end
  return st, p
end
-- a scry option that is a card (not a quick button, "All on top": the bridge's scryAllOptions)
function engineScryCard(o)
  return tostring(o.id):sub(1, 2) ~= "__"
end
function engineScryIndex(p, id)
  for i, o in ipairs(p.options or {}) do if tostring(o.id) == tostring(id) then return i end end
  return nil
end
-- the cards open scries hold in their players' hand zones (id -> true): no other spot takes them (enginePlayableRows)
function engineScryHeld()
  local held = {}
  for color in pairs(enginePrompts) do
    local st, p = engineScryOpen(color)
    if st ~= nil and Player[color] ~= nil and Player[color].seated then
      for _, o in ipairs(p.options or {}) do if engineScryCard(o) and not st.gone[o.id] then held[o.id] = true end end
    end
  end
  return held
end
function engineScryPlace(seen)
  for color in pairs(enginePrompts) do
    local st, p = engineScryOpen(color)
    local g = st and seatGeometry(color)
    if g ~= nil and Player[color] ~= nil and Player[color].seated then
      local side = Player[color].getHandTransform(2)
      local base = side and side.position or (g.handPos or g.mat)
      for i, o in ipairs(p.options or {}) do
        if engineScryCard(o) and not st.gone[o.id] then
          place({ id = o.id, n = o.label, f = o.img }, base + Vector(0, 1, 0), Vector(0, g.rotY, 0), seen, color, { zone = "scry", color = color, hand2 = true })
          local obj = engineObjs[o.id]
          if obj ~= nil and not obj.isDestroyed() and not st.menu[o.id] then
            st.menu[o.id] = true
            obj.addContextMenuItem(p.scry.move == "graveyard" and "Into the graveyard" or "Bottom of library", function(pc)
              if pc == color and enginePrompts[color] == p then enginePick(color, i) end
            end)
          end
        end
      end
    end
  end
end
-- the whole answer: dragged cards top first (last dragged on top), chosen ones moved
function engineScryFinish(color)
  local st, p = engineScryOpen(color)
  if st == nil then return end
  local choice = { "__tts" }
  for k = #st.top, 1, -1 do choice[#choice + 1] = "top:" .. st.top[k] end
  for i, o in ipairs(p.options or {}) do
    if engineSelectedFor(color, i) and not st.gone[o.id] then choice[#choice + 1] = "move:" .. o.id end
    if engineSelectedFor(color, i) and st.gone[o.id] == "move" then choice[#choice + 1] = "move:" .. o.id end
  end
  engineTableLog(color, "scry: " .. table.concat(choice, " ", 2))
  engineAnswer(color, choice)
end
function engineScryDrop(color, obj, id)
  local st, p = engineScryOpen(color)
  if st == nil or obj == nil or obj.isDestroyed() then return end
  if isInHand(obj, color, 2) or isInHand(obj, color, 1) then return end -- rearranged in a hand
  local area = dropArea(color, obj.getPosition())
  local i = engineScryIndex(p, id)
  if area == "library" then
    for k = #st.top, 1, -1 do if st.top[k] == id then table.remove(st.top, k) end end
    st.top[#st.top + 1] = id
    st.gone[id] = "top"
    if i ~= nil and engineSelectedFor(color, i) then enginePick(color, i) end
    engineDispose(obj)
    tell(color, "On top of your library.")
  elseif area == "graveyard" and p.scry.move == "graveyard" then
    st.gone[id] = "move"
    if i ~= nil and not engineSelectedFor(color, i) then enginePick(color, i) end
    engineDispose(obj)
    tell(color, "Into your graveyard.")
  else
    local side = Player[color].getHandTransform(2)
    if side ~= nil then obj.setPosition(side.position + Vector(0, 1, 0)) end
    return
  end
  for _, o in ipairs(p.options or {}) do if engineScryCard(o) and not st.gone[o.id] then return end end
  engineScryFinish(color) -- the last card is out of the zone
end
do
  local scryDrop = onObjectDrop
  function onObjectDrop(color, obj)
    if ENGINE_MODE and lastTable ~= nil and obj ~= nil and isEngineCard(obj) then
      local st, p = engineScryOpen(color)
      local id = engineIdOf(obj)
      if st ~= nil and engineScryIndex(p, id) ~= nil then
        Wait.frames(function() engineScryDrop(color, obj, id) end, 2)
        return
      end
    end
    return scryDrop(color, obj)
  end
  -- a scry question arriving draws its cards into the hand zone at once (not at the next board)
  local scryEnter = engineEnterPrompt
  function engineEnterPrompt(color, m)
    local r = scryEnter(color, m)
    if m ~= nil and m.scry ~= nil and lastTable ~= nil then engineRender(lastTable) end
    return r
  end
end

-- ───────── "Waiting for ..." flashes (2026-10-24) ─────────
-- "Have the 'waiting for X' start flashing after 5 seconds, random colors of the rainbow": once a player has waited 5 s
-- for the same player, their line changes to a random rainbow colour (never the same twice running) 3 times a second,
-- until the wait ends or moves on to someone else (engineUpdateCorner keeps engineWaiting).
engineWaiting = {} -- colour -> { who, since, last }
ENGINE_RAINBOW = { "#FF3B30", "#FF9500", "#FFCC00", "#34C759", "#00C7BE", "#007AFF", "#AF52DE" }
function engineWaitFlash()
  local now = os.clock()
  for color, w in pairs(engineWaiting) do
    if now - w.since >= 5 then
      local k = math.random(#ENGINE_RAINBOW - 1)
      if w.last ~= nil and k >= w.last then k = k + 1 end
      w.last = k
      setAttr("eng_hint_" .. color, "color", ENGINE_RAINBOW[k])
    end
  end
end
Wait.time(function() pcall(engineWaitFlash) end, 0.33, -1)

-- ───────── ability boxes (2026-10-24) ─────────
-- "Instead of right-clicking a card for an ability or to attach it, a floating clear grey box beside it, like the
-- counter box, saying the ability as the engine writes it." While you have priority, each of your permanents with an
-- ability you can use now (equip and attach included; mana abilities and "Untap" left out: lands would all get one)
-- shows one button per ability on the card. Everyone sees the buttons; only you can use them (a click checks the
-- colour). Clicking a button does what the right-click entry does (that stays too).
engineAbilityOn = {}   -- colour -> { card id -> signature of what it shows }
-- The boxes are buttons on the card, drawn like its counter badges (the player asked for a box "like the colored
-- counter box on cards"; the first version was a screen panel on the card, too small to read at the usual camera
-- distance, turned sideways with a tapped card, and only drawn at the next question, playtest 2026-10-26).
-- engineAbilityWant: card id -> { color, promptId, list = { { id, text } }, sig }; updateBadge draws them when they change.
engineAbilityWant = {}
-- (a reset: nothing of the last game's buttons or panel stays, stage 3 review 2026-10-27)
function engineAbilityReset()
  for c in pairs(engineAbPanelFor or {}) do setAttr("eng_abp_" .. c, "active", "false") end
  engineAbilityWant, engineAbilityOn, engineAbPanelFor, engineRedrawSoon = {}, {}, {}, {}
  engineAbShown, engineAbPage = {}, {}
  -- (and the face-down peek's panel: enginePeekHover)
  for c in pairs(enginePeekFor or {}) do setAttr("eng_peekp_" .. c, "active", "false") end
  enginePeekBy, enginePeekUnder, enginePeekFor = {}, {}, {}
end
-- one short line per ability: its cost and the start of what it does ("{1}{G}: Put a +1/+1…"); the button's tooltip
-- has the whole text
function engineAbilityShort(text, n)
  -- (split by a plain find: the pattern "^([^:]+):%s*(.+)$" raised "pattern too complex" in TTS on a text of 100+
  -- characters with no colon, tmp/pattern-trap/rule.md)
  text = tostring(text)
  local at = text:find(":", 1, true)
  local cost, eff = nil, nil
  if at ~= nil and at > 1 and at < #text then
    local rest = text:sub(at + 1)
    cost, eff = text:sub(1, at - 1), rest:gsub("^%s+", "")
    if eff == "" then eff = rest:sub(-1) end
  end
  if cost == nil or #cost > 14 then cost, eff = nil, text end
  local out = ""
  for word in eff:gmatch("%S+") do
    if out ~= "" and #out + #word + 1 > n then out = out .. "…" break end
    out = out == "" and word or (out .. " " .. word)
  end
  return cost and (cost .. ": " .. out) or out
end
function engineAbilitySig(c)
  local w = engineAbilityWant[c.id]
  if w == nil then return "" end
  return tostring(c.tap or false) .. "|" .. w.sig
end
-- The ability on button number k of the card object obj, for player colour c (nil unless it is theirs)
function engineAbilityAt(obj, k, c)
  local w = obj ~= nil and engineAbilityWant[tostring(obj.getGMNotes()):gsub("^engine:", "")] or nil
  local a = w and w.color == c and w.list[tonumber(k)]
  return a and a.id or nil, w and w.promptId
end
-- one click function per button number, shared by every card (one per card and button stayed in _G for good). A
-- right-click arrives too, as alt_click: it used the ability when the card's menu was wanted, playtest 2026-10-27.
ENGINE_AB_BUTTONS = ENGINE_AB_MAX -- (the panel's rows: a 7th ability was on the card only, stage 3 review 2026-10-27)
for k = 1, ENGINE_AB_BUTTONS do
  _G["engineAbBtn" .. k] = function(obj, playerColor, altClick)
    if altClick then return end
    local id, promptId = engineAbilityAt(obj, k, playerColor)
    if id then engineUseAbility(playerColor, id, promptId) end
  end
end
function engineAbilityButtons(o, c)
  local w = engineAbilityWant[c.id]
  if w == nil or o == nil or o.isDestroyed() then return end
  local z, h = -0.95, 190
  for k, a in ipairs(w.list) do
    if k > ENGINE_AB_BUTTONS then break end
    -- on the card itself, top down (beside it they covered the next card, seen 2026-10-26); a tapped card turns its
    -- buttons back so they read the right way up
    local zz = z + h / 2000
    -- (a little above the badges: where they meet, the ability is what a click means, suite review 2026-10-27)
    local pos, rot = { 0, 0.31, zz }, { 0, 0, 0 }
    if c.tap then pos, rot = { -zz, 0.31, 0 }, { 0, -90, 0 } end
    o.createButton({ click_function = "engineAbBtn" .. k, function_owner = Global, label = engineAbilityShort(a.text, 16),
      position = pos, rotation = rot, width = 1000, height = h, font_size = 115,
      color = { 0.12, 0.13, 0.16, 0.92 }, font_color = { 1, 1, 1 }, hover_color = { 0.32, 0.36, 0.44, 0.95 }, tooltip = a.text })
    z = z + h / 1000 + 0.05
  end
end
-- (the card's current entry on the board, for a redraw of its buttons)
function engineAbilityCard(id)
  for _, pl in ipairs((lastTable and lastTable.players) or {}) do
    for _, c in ipairs(pl.battlefield or {}) do if c.id == id then return c end end
  end
  -- (a plane in play: the planar die's roll, Planechase)
  for _, c in ipairs((lastTable and lastTable.planes) or {}) do if c.id == id then return c end end
end
function engineAbilityBoxes(color, p, kind)
  local want = {}
  -- (an ability whose card is not one of your permanents on the table yet, or a token stack this question names: the
  -- renders after it ask again, which only redraws what changed. A cycling card in the hand keeps it asking; a card
  -- the table still had in a hand when the question came is the case it is for, stage 3 review 2026-10-27.)
  local waiting = false
  if kind == "attack" or kind == "block" or kind == "target" then
    local named = {}
    for _, o in ipairs((p and p.options) or {}) do
      for piece in tostring(o.id):gmatch("[^|]+") do named[piece] = true end
    end
    for rep, key in pairs(engineGroupKey) do
      local obj = engineObjs[rep]
      local n = engineGroupShown[rep] or 1
      if named[rep] then waiting = true end
      if named[rep] and n > 1 and engineSplit[key] == nil and obj ~= nil and not obj.isDestroyed() then
        want[rep] = { { id = "__split:" .. rep, text = "Split the " .. n .. " to pick one by one" } }
      end
    end
  end
  local options = (kind == "action" and p and p.options) or {}
  local sent = false -- (a bridge that sends "ab" sends it on every ability: then nothing else is one)
  for _, o in ipairs(options) do if o.ab ~= nil then sent = true break end end
  for _, o in ipairs(options) do
    local id, label = tostring(o.id), tostring(o.label or "")
    -- (a token folded into a stack has no object or place of its own: the stack's card says whose it is)
    local meta = o.cardId and engineMeta[engineGroupOf[o.cardId] or o.cardId]
    -- (an ability: the bridge sends its text as "ab"; older messages are told apart by their label. "Untap X (mana
    -- back)" is not one: every land tapped for mana got a button, stage 3 review 2026-10-27)
    local ability = o.ab ~= nil or (not sent and not id:find("^tap:") and not id:find("^untap:") and not label:find("^Mana:")
      and not label:find("^Cast ") and not label:find("^Play ") and not label:find("^Untap "))
    if meta ~= nil and meta.color == color and (meta.zone == "battlefield" or meta.zone == "attached" or meta.zone == "plane") and ability then
      -- (by card id: a permanent still being spawned gets its buttons when it is drawn)
      want[o.cardId] = want[o.cardId] or {}
      local w = want[o.cardId]
      w[#w + 1] = { id = o.id, text = engineAbilityText(o) }
    elseif o.cardId ~= nil and ability then waiting = true end
  end
  if p ~= nil then p.__abWait = waiting end
  -- cards that no longer have a box lose it, and each changed card is drawn again with its badges
  local on = engineAbilityOn[color] or {}
  local changed = {}
  for id in pairs(on) do
    if want[id] == nil then on[id] = nil engineAbilityWant[id] = nil changed[id] = true end
  end
  for id, list in pairs(want) do
    -- (drawn again only when the words change: the ids are positions and shift with every new option, which redrew
    -- every card's buttons; a click reads the list as it is now, stage 3 review 2026-10-27)
    local sig = {}
    for _, a in ipairs(list) do sig[#sig + 1] = a.text end
    sig = table.concat(sig, "|")
    local had = engineAbilityWant[id]
    if on[id] ~= sig or had == nil or had.color ~= color then changed[id] = true end
    on[id] = sig
    engineAbilityWant[id] = { color = color, promptId = p and p.promptId, list = list, sig = sig }
  end
  engineAbilityOn[color] = on
  for id in pairs(changed) do
    local obj, c = engineObjs[id], engineAbilityCard(id)
    if obj ~= nil and not obj.isDestroyed() and c ~= nil then updateBadge(obj, c, "battlefield")
    -- (a card that left the battlefield, bounced to a hand: its buttons go with the question, stage 3 review)
    elseif obj ~= nil and not obj.isDestroyed() and engineAbilityWant[id] == nil then obj.clearButtons() engineBadge[id] = nil end
  end
  -- (the screen panel follows the question: its lines answer this one now, offered or greyed)
  local shown = engineAbPanelFor and engineAbPanelFor[color]
  if shown ~= nil then engineAbPanelShow(color, shown) end
  -- (and the green frames of your permanents follow the same list: on at priority, gone with the question)
  if enginePlayableGlow ~= nil then pcall(enginePlayableGlow, color) end
end

-- (by name, for tests and tools: "ab|<object guid>|<button number>")
function onMtgAbility(player, value, id)
  local guid, k = tostring(id):match("^ab|(%w+)|(%d+)$")
  if guid == nil then return end
  local optionId, promptId = engineAbilityAt(getObjectFromGUID(guid), k, player.color)
  if optionId then engineUseAbility(player.color, optionId, promptId) end
end
-- An ability (or a stack's Split) chosen on a card's button or on the screen panel: one way to use it
function engineUseAbility(color, optionId, promptId)
  -- (only for the question the buttons were drawn for: ids are positions, "prompt-action-0" is in the next one too)
  if promptId ~= nil and (enginePrompts[color] or {}).promptId ~= promptId then return end
  local splitRep = tostring(optionId):match("^__split:(.+)$")
  if splitRep ~= nil then
    local key = engineGroupKey[splitRep]
    if key == nil then return end
    engineSplit[key] = color
    engineTableLog(color, "split a stack of " .. tostring(engineGroupShown[splitRep]))
    snapBack()
    -- the new cards glow (and the stack's box goes) once they are on the table
    return Wait.time(function() if enginePrompts[color] ~= nil then enginePhase2Prompt(color) end end, 0.6)
  end
  local p = enginePrompts[color]
  for i, o in ipairs((p and p.options) or {}) do
    if o.id == optionId then
      engineTableLog(color, "ability box: " .. tostring(o.label))
      return enginePick(color, i)
    end
  end
end

-- The screen panel (engineAbPanelXml): every action the engine offers for the card you point at, and every activated
-- ability in its text that it doesn't offer now, greyed with the reason when the table can tell (docs/engine-ui-spec.md
-- 5: "mimic the engine", the user 2026-11-10). ENGINE_AB_MAX lines a page, More turns it. It stays while you move to
-- it, follows the board (engineUpdateCorner, engineAbilityBoxes) and goes when the card has nothing left to list.
engineAbPanelFor = {} -- colour -> engine card id shown
engineAbShown = {}    -- colour -> { id, rows, first, promptId }: what the panel's lines are now (a click reads it)
engineAbPage = {}     -- colour -> { id, n }: the page shown for that card
-- keyword abilities with a cost and no colon, used on the battlefield (as the fix's F.BF_WORDS)
ENGINE_AB_KEYWORDS = { "Equip", "Crew", "Fortify", "Reconfigure", "Level up", "Outlast", "Station" }
-- a cost's first word that makes "X: Y" an activated ability without a mana symbol in it
ENGINE_AB_COSTWORDS = { Sacrifice = true, Discard = true, Pay = true, Exile = true, Remove = true, Tap = true, Untap = true,
  Return = true, Put = true, Reveal = true, Mill = true, Collect = true, Forage = true }
-- "+1", "−2" (U+2212), "-X", "0" -> the number (a minus is negative, X counts 0), else nil
function engineLoyaltyCost(cost)
  local s = tostring(cost):gsub("−", "-") -- (a literal U+2212: real TTS reads a byte escape as one letter a byte)
  s = s:gsub("^%s+", ""):gsub("%s+$", "")
  if #s == 0 or #s > 4 then return nil end
  local sign, n = s:sub(1, 1), s
  if sign == "+" or sign == "-" then n = s:sub(2) else sign = "" end
  if n ~= "X" and not n:find("^%d+$") then return nil end
  local v = tonumber(n) or 0
  return sign == "-" and -v or v
end
-- One line of rules text as an activated ability { text, cost, eff, loyalty, mana, keyword }, or nil. Reminder text
-- (in brackets) goes first, so a basic land's "({T}: Add {G}.)" is none; a cost with a quote is a granted ability
-- ("Enchanted land has "{T}: ..."), not the card's own. Plain finds only (MoonSharp's "pattern too complex").
function engineTextAbility(line)
  line = tostring(line or ""):gsub("%b()", ""):gsub("^%s+", ""):gsub("%s+$", "")
  if line == "" then return nil end
  local at = line:find(":", 1, true)
  for _, k in ipairs(ENGINE_AB_KEYWORDS) do
    if at == nil and line:sub(1, #k + 1) == k .. " " then return { text = line, cost = line:sub(#k + 2), eff = k, keyword = k } end
  end
  if at == nil or at < 2 or at > 70 then return nil end
  local cost, eff = line:sub(1, at - 1), (line:sub(at + 1):gsub("^%s+", ""))
  if cost:find(".", 1, true) or cost:find('"', 1, true) then return nil end
  -- (the engine's text writes a loyalty cost in brackets, "[+2]: ...", the offered ability bare, "+2: ...")
  if cost:sub(1, 1) == "[" and cost:sub(-1) == "]" and engineLoyaltyCost(cost:sub(2, -2)) ~= nil then
    cost = cost:sub(2, -2)
    line = cost .. ": " .. eff
  end
  local loyalty = engineLoyaltyCost(cost)
  local first = cost:match("^(%a+)") or ""
  if loyalty == nil and not cost:find("{", 1, true) and not ENGINE_AB_COSTWORDS[first] then return nil end
  return { text = line, cost = cost, eff = eff, loyalty = loyalty, mana = eff:find("^Add ") ~= nil }
end
-- the activated abilities in a card's text, in its order
function engineTextAbilities(tx)
  local out = {}
  for line in (tostring(tx or "") .. "\n"):gmatch("([^\n]*)\n") do
    local a = engineTextAbility(line)
    if a ~= nil then out[#out + 1] = a end
  end
  return out
end
function engineHasType(card, want)
  for _, ty in ipairs((card and card.ty) or {}) do if ty == want then return true end end
  return false
end
-- Why an ability in the card's text isn't offered now, as far as the table can tell. card: { ty, tx, tap, sick, ctr }
-- (its battlefield entry with its static details); p: the player's open question; prio: it is a priority question.
function engineAbWhy(color, card, a, p, prio)
  local t = lastTable or {}
  -- (Forge offers mana abilities while a cost is paid, not at priority)
  if a.mana then return "Used while paying a cost (tap it with Q/E)" end
  if p == nil then
    if t.priority ~= nil and t.priority ~= color and not t.gameOver and engineTurnPartners(t, t.priority, color) then return "Not your priority yet (your partner " .. engineNameOf(t.priority) .. " is deciding)" end
    if t.priority ~= nil and t.priority ~= color and not t.gameOver then return "Not your priority (waiting for " .. engineNameOf(t.priority) .. ")" end
    return "Not your priority"
  end
  if not prio then return "Answer the open question first" end
  local cost = tostring(a.cost or "")
  if card ~= nil then
    if cost:find("{T}", 1, true) and card.tap then return "Tapped" end
    if cost:find("{Q}", 1, true) and not card.tap then return "Untapped ({Q} untaps it)" end
    if cost:find("{T}", 1, true) and engineHasType(card, "Creature") and card.sick and not tostring(card.tx or ""):find("Haste", 1, true) then return "Summoning sickness" end
  end
  local main = engineMyTurn(t, color) and (t.step == "main1" or t.step == "main2") and #(t.stack or {}) == 0
  if a.loyalty ~= nil then
    if not main then return "Loyalty: your main phase, empty stack" end
    local have
    for k, v in pairs((card and card.ctr) or {}) do if tostring(k):upper() == "LOYALTY" then have = tonumber(v) end end
    if a.loyalty < 0 and have ~= nil and have < -a.loyalty then return "Needs " .. (-a.loyalty) .. " loyalty (has " .. have .. ")" end
    return "Loyalty: once each turn"
  end
  local low = tostring(a.eff):lower()
  local sorcery = low:find("activate only as a sorcery", 1, true) or a.keyword == "Equip" or a.keyword == "Fortify"
    or a.keyword == "Reconfigure" or a.keyword == "Level up" or a.keyword == "Outlast"
  if sorcery and not main then return "Only as a sorcery" end
  if low:find("activate only once each turn", 1, true) then return "Once each turn" end
  return "Can't be used now (its cost or a rule)"
end
-- The panel's lines for card id and player colour: { opt = the option id to answer with (nil: greyed), text, cost,
-- why, mana }. First the ways to cast or play it, then its text's abilities in order (offered or greyed), then what
-- the engine offers that the text doesn't name (a granted ability, its mana button, "Untap ... (mana back)").
function engineAbList(color, id)
  local p = enginePrompts[color]
  local prio = p ~= nil and enginePromptKind ~= nil and enginePromptKind(p) == "action"
  local sent = false -- (a bridge that sends "ab" sends it on every ability, engineAbilityBoxes)
  for _, o in ipairs((prio and p.options) or {}) do if o.ab ~= nil then sent = true break end end
  local casts, abils, others = {}, {}, {}
  for _, o in ipairs((prio and p.options) or {}) do
    if o.cardId == id then
      local label = tostring(o.label or "")
      if label:find("^Mana:") or label:find("^Untap ") then others[#others + 1] = o
      elseif o.ab ~= nil or (not sent and not label:find("^Cast ") and not label:find("^Play ")) then abils[#abils + 1] = o
      else casts[#casts + 1] = o end
    end
  end
  local rows = {}
  for _, o in ipairs(casts) do rows[#rows + 1] = { opt = o.id, text = tostring(o.label) } end
  -- (the board's entry with its static details: a slim entry carries only what changes)
  local entry, st = engineAbilityCard(id), engineStatic[id] or {}
  local card = entry ~= nil and { ty = entry.ty or st.ty, tx = entry.ct or entry.tx or st.tx, tap = entry.tap, sick = entry.sick, ctr = entry.ctr } or nil
  local function norm(s) return (tostring(s):lower():gsub("−", "-"):gsub("[%s%.]", "")) end
  local taken, manaUsed, manaOpt, greyMana = {}, false, nil, {}
  for _, o in ipairs(others) do if tostring(o.label):find("^Mana:") then manaOpt = o end end
  for _, a in ipairs(card ~= nil and engineTextAbilities(card.tx) or {}) do
    local hit = nil
    if a.mana then hit = manaOpt
    else
      -- (an option's ability text starts with the line's cost; of several, the one whose effect starts the same)
      local head = a.keyword and norm(a.keyword) or (norm(a.cost) .. ":")
      local want = a.keyword and "" or norm(a.eff):sub(1, 10)
      for _, o in ipairs(abils) do
        local ab = norm(engineAbilityText(o))
        if not taken[o] and ab:sub(1, #head) == head then
          if hit == nil then hit = o end
          if want ~= "" and ab:sub(#head + 1, #head + #want) == want then hit = o break end
        end
      end
      if hit ~= nil then taken[hit] = true end
    end
    if hit ~= nil and hit == manaOpt then manaUsed = true end
    local r = { opt = hit and hit.id, text = a.text, cost = a.cost, mana = a.mana,
      why = hit == nil and engineAbWhy(color, card, a, p, prio) or nil }
    -- (a mana ability not offered goes last: it is used while paying, never from here)
    if hit == nil and a.mana then greyMana[#greyMana + 1] = r else rows[#rows + 1] = r end
  end
  for _, o in ipairs(abils) do if not taken[o] then rows[#rows + 1] = { opt = o.id, text = engineAbilityText(o) } end end
  for _, o in ipairs(others) do
    if not (o == manaOpt and manaUsed) then rows[#rows + 1] = { opt = o.id, text = tostring(o.label), mana = true } end
  end
  for _, r in ipairs(greyMana) do rows[#rows + 1] = r end
  return rows, card
end
-- The lines to show for that card, or nil when the panel shouldn't open for it: not yours, nothing to list, a hand
-- card with one way to play it (the drag does that), a land with only its mana abilities
function engineAbPanelRows(color, id)
  local meta = id and engineMeta[id]
  if meta == nil or meta.color ~= color then return nil end
  local rows, card = engineAbList(color, id)
  local land = engineHasType(card or engineStatic[id], "Land")
  local offered, other = 0, false
  for _, r in ipairs(rows) do
    if r.opt ~= nil then offered = offered + 1 end
    if not (r.mana and land) then other = true end
  end
  if not other or (meta.zone == "hand" and offered < 2) then return nil end
  return rows
end
-- one line's words: the cost in gold, then the effect; a greyed line's reason after it in italics. Cut to fit two lines.
function engineAbRowLabel(r)
  local text = tostring(r.text)
  local head, rest = r.cost, nil
  if head ~= nil and text:sub(1, #head) == head then rest = (text:sub(#head + 1):gsub("^:%s*", ""))
  else
    local at = text:find(":", 1, true)
    if at ~= nil and at > 1 and at <= 28 then head, rest = text:sub(1, at - 1), (text:sub(at + 1):gsub("^%s+", "")) else head, rest = nil, text end
  end
  local room = 92 - (head and #head + 2 or 0) - (r.why and #r.why + 4 or 0)
  local cut = engineCut(rest, math.max(20, room))
  if #cut < #rest then cut = cut:gsub("%s+%S*$", "") .. "…" end
  if r.opt == nil then
    return (head and (head .. ": ") or "") .. cut .. "  <i>" .. tostring(r.why or "") .. "</i>"
  end
  return (head and ("<b>" .. head .. ":</b> ") or "") .. cut
end
function engineAbPanelHide(color)
  if engineAbPanelFor[color] ~= nil then setAttr("eng_abp_" .. color, "active", "false") end
  engineAbPanelFor[color], engineAbShown[color] = nil, nil
end
-- Shows card id's lines (on hover), or redraws them (a new question, a board update); hides the panel when the card
-- it shows has nothing left to list
function engineAbPanelShow(color, id)
  local rows = engineAbPanelRows(color, id)
  if rows == nil then
    if id ~= nil and engineAbPanelFor[color] == id then engineAbPanelHide(color) end
    return
  end
  engineAbPanelFor[color] = id
  local pg = engineAbPage[color]
  if pg == nil or pg.id ~= id then pg = { id = id, n = 0 } engineAbPage[color] = pg end
  pg.n = pg.n % math.ceil(#rows / ENGINE_AB_MAX)
  local first = pg.n * ENGINE_AB_MAX + 1
  local p = enginePrompts[color]
  engineAbShown[color] = { id = id, rows = rows, first = first, promptId = p and p.promptId }
  setText("eng_abpt_" .. color, tostring((engineStatic[id] or {}).n or "Abilities"))
  local shown = 0
  for k = 1, ENGINE_AB_MAX do
    local r = rows[first + k - 1]
    if r == nil then setButton("eng_abp_" .. color .. "_" .. k, { active = "false" })
    else
      shown = shown + 1
      -- (one call: the tooltip in a second call redrew the button grey with dark text, docs/engine-ui-spec.md 2.1)
      setButton("eng_abp_" .. color .. "_" .. k, { active = "true", text = engineAbRowLabel(r),
        tooltip = tostring(r.text) .. (r.why and ("\n" .. r.why) or ""),
        color = r.opt and ENGINE_THEME.button or ENGINE_THEME.muted, textColor = r.opt and ENGINE_THEME.text or ENGINE_THEME.mutedText })
    end
  end
  local more = #rows > ENGINE_AB_MAX
  setButton("eng_abpg_" .. color, { active = more and "true" or "false",
    text = more and string.format("More... (%d-%d of %d)", first, first + shown - 1, #rows) or " " })
  -- (as tall as its lines: one ability was a tall black box with a button at its foot)
  setAttr("eng_abp_" .. color, "height", tostring(44 + shown * 44 + (more and 34 or 0)))
  setAttr("eng_abp_" .. color, "active", "true")
end
function onMtgAbPanel(player, value, idAttr)
  local c, id = player.color, tostring(idAttr)
  if id == "eng_abpx_" .. c then return engineAbPanelHide(c) end
  if id == "eng_abpg_" .. c then
    if engineAbPage[c] ~= nil then engineAbPage[c].n = engineAbPage[c].n + 1 end
    return engineAbPanelShow(c, engineAbPanelFor[c])
  end
  local cc, k = id:match("^eng_abp_(%a+)_(%d+)$")
  if cc == nil or cc ~= c then return end
  -- (from the list the panel shows: the card's buttons may not be drawn yet; structural review 2026-10-27)
  local s = engineAbShown[c]
  local r = s and s.rows[s.first + tonumber(k) - 1]
  if r == nil then return end
  if r.opt ~= nil then return engineUseAbility(c, r.opt, s.promptId) end
  engineTell(c, tostring((engineStatic[s.id] or {}).n or "That card") .. ": " .. tostring(r.text) .. " - " .. tostring(r.why) .. ".")
end
-- (chained to the table's own onObjectHover, which keeps hoveredObjs for "mtg commander" and the hover hotkeys:
-- replacing it broke both, structural review 2026-10-27)
do
local before = onObjectHover
function onObjectHover(color, obj)
  if before ~= nil then before(color, obj) end
  if not ENGINE_MODE or Player[color] == nil then return end
  local id = obj ~= nil and tostring(obj.getGMNotes()):match("^engine:(engine%-card%-%d+)$") or nil
  -- (your own face-down card's face, or the ones under the permanent you point at; pointing elsewhere hides it)
  local okPk, errPk = pcall(enginePeekHover, color, id)
  if not okPk then print("[MTG] face-down peek: " .. tostring(errPk)) end
  if obj == nil then return end
  -- (a card pointed at afresh starts at its first page)
  if id ~= nil and engineAbPanelFor[color] ~= id then engineAbPage[color] = nil engineAbPanelShow(color, id) end
end
end

-- Does the table show exactly what the engine says? Run by the table itself as each turn starts and once attackers are
-- declared (engineCheckDue), and by tools/tts-check.lua. It reads and reports; it moves nothing.
function engineSelfCheck()
  local m = lastTable
  if m == nil then return { error = "no table yet" } end
  local problems = {}
  local function add(s) if #problems < 40 then problems[#problems + 1] = s end end

  -- every engine object by id, and the cards sitting inside graveyard/exile decks
  local byId, inPile = {}, {}
  for _, o in ipairs(getObjects()) do
    local gm = tostring(o.getGMNotes())
    if gm:find("^engine:") and not engineIsBundleObject(gm) then -- (the effect and sound bundles aren't a game's)
      local id = gm:sub(8)
      if byId[id] then add("duplicate object for " .. id) end
      byId[id] = o
      if o.type == "Deck" and (gm:find("^engine:graveyard:") or gm:find("^engine:exile:")) then
        for _, e in ipairs(o.getObjects()) do inPile[tostring(e.gm_notes):sub(8)] = gm:match("^engine:(%a+):") end
      end
    end
  end

  local function inZone(zoneObj, p)
    if zoneObj == nil then return false end
    local l = zoneObj.positionToLocal(p)
    return math.abs(l.x) <= 0.55 and math.abs(l.z) <= 0.55
  end
  local function near(a, b, r) return (a.x - b.x) ^ 2 + (a.z - b.z) ^ 2 < r * r end
  -- (the first point of the line drawn from an attacker: the table reads back the lines it drew)
  local lines = Global.getVectorLines() or {}
  local function attackLineFrom(p)
    for _, l in ipairs(lines) do
      local q = l.points and l.points[1]
      if q ~= nil and engineIsAttackLine(l) and near({ x = q.x or q[1], z = q.z or q[3] }, p, 2.5) then return true end
    end
    return false
  end
  -- What the engine says about a card on the battlefield against what a player sees on it. Each "map:" line is a fact
  -- bridge/table-map.js says is checked here, and tests/test_table_map.js looks for it.
  local function checkFacts(card, o, label)
    -- map:badges (attached cards have none; a face-down one's are on its back: updateBadge)
    -- map:counters (they are in badgeParts: a pair of +1/+1 and -1/-1 counters shows nothing, so this is what can say)
    if card.att == nil then
      local want, have = {}, {}
      for _, b in ipairs(badgeParts(card)) do want[#want + 1] = b[2] end
      for _, b in ipairs(o.getButtons() or {}) do if b.click_function == "engineNoop" then have[#have + 1] = tostring(b.label) end end
      table.sort(want) table.sort(have)
      local w, h = table.concat(want, " | "), table.concat(have, " | ")
      if w ~= h then add(label .. " shows badges [" .. h .. "], the engine says [" .. w .. "]") end
      -- map:phased
      local marked = h:find("PHASED OUT", 1, true) ~= nil and o.getColorTint().r < 0.6
      if (card.po == true) ~= marked then add(label .. (card.po and " is phased out, and the table doesn't show it" or " shows as phased out, and isn't")) end
    end
    -- map:attack
    local glow = engineStackGlow[card.id]
    if glow ~= "stack" and (card.atk == true) ~= (glow == "atk") then add(label .. (card.atk and " is attacking, and doesn't glow" or " glows as an attacker, and isn't")) end
    -- map:attackLine
    if card.atk and card.atkT ~= nil and not attackLineFrom(o.getPosition()) then add(label .. " is attacking, with no attack line from it") end
    -- map:faceDown (a player may turn their own card over to look: engineFlipped)
    if not engineFlipped[card.id] and (card.fd == true) ~= (o.is_face_down == true) then add(label .. (card.fd and " should be face down" or " should be face up")) end
    -- map:attached
    if card.att ~= nil then
      local host = byId[card.att]
      if host == nil then add(label .. " is attached to a card the table doesn't have")
      elseif not near(o.getPosition(), host.getPosition(), 2.5) then add(label .. " is attached, and lies away from its card") end
    end
  end

  -- draws and mills waiting for the player sit on top of the library, not in the hand/graveyard yet; they are the engine's cards too
  local expected, heldNow = {}, {}
  for _, p in pairs(enginePending or {}) do
    for _, id in ipairs(p.draw or {}) do heldNow[id] = true expected[id] = true end
    for _, id in ipairs(p.mill or {}) do heldNow[id] = true expected[id] = true end
  end
  local counts = {}
  -- (a playable card lies in the row of the seat that may play it, which needn't be its owner's: Thief of Sanity's and
  -- Mnemonic Betrayal's cards are the caster's to play, on the caster's mat or in the caster's second hand zone)
  local rowOf = enginePlayableRows(m)
  local handSets = {}
  local function inHandOf(color, o, which)
    local key = tostring(color) .. ":" .. which
    if handSets[key] == nil then
      handSets[key] = {}
      for _, h in ipairs(Player[color].getHandObjects(which) or {}) do handSets[key][h.getGUID()] = true end
    end
    return handSets[key][o.getGUID()] == true
  end
  for _, pl in ipairs(m.players or {}) do
    local c, d = pl.color, data[pl.color]
    counts[c] = { bf = #(pl.battlefield or {}), hand = pl.hand and #pl.hand or pl.handCount, gy = #(pl.graveyard or {}), ex = #(pl.exile or {}), cmd = #(pl.command or {}), lib = pl.library, life = pl.life }
    -- (cards playable from a library's top aren't in any zone of the board: The Reality Chip)
    for _, card in ipairs(pl.playable or {}) do expected[card.id] = true end
    -- (a hand card shown to everyone has an object of its own in the owner's strip: engineRevealStrip)
    for _, card in ipairs(pl.revealed or {}) do expected["reveal:" .. tostring(card.id)] = true end
    -- (another player's hand card this seat may cast has a stand-in in this seat's row: enginePlaceSpecial)
    for _, card in ipairs(pl.playable or {}) do expected[engineCastId(c, card.id)] = true end
    -- (a controlled player's hand, in the controller's second hand zone, or as stand-ins there: engineCtlHands)
    for _, card in ipairs(pl.ctlHand or {}) do expected[card.id] = true expected[engineCastId(pl.ctlBy, card.id)] = true end
    local handY = nil
    local function inHand(o, which) return inHandOf(c, o, which) end
    local function homeRotation()
      if handY == nil then
        local hand = Player[c].getHandTransform()
        handY = (hand and hand.rotation.y or 0) + 180
      end
      return handY
    end
    local function check(list, zone)
      for _, card in ipairs(list or {}) do
        expected[card.id] = true
        local o = byId[card.id]
        local label = (card.n or "?") .. " (" .. c .. " " .. zone .. ")"
        if o == nil and heldNow[card.id] then -- held draw/mill: drawn on the library until the player takes it
        elseif o == nil and (engineGroupOf or {})[card.id] ~= nil then -- an identical token drawn as part of a group (xN): fine
        elseif o == nil and inPile[card.id] == zone then -- inside its pile deck: fine
        -- map:present
        elseif o == nil then add("missing object: " .. label .. ((engineDebugCard and #problems < 40) and (" [" .. engineDebugCard(card.id) .. "]") or ""))
        else
          local p = o.getPosition()
          local ok = true
          -- (a playable exiled card lies in its player's playable row on the mat or in the second hand zone; a linked one
          -- under its permanent: engineMarkSpecial. Face-Breaker's impulse-drawn cards read "wrong place", hp-03 sweep)
          local special = (engineSpecial or {})[card.id]
          if special == "playable" then -- map:playable
            -- (or its row beside the hand, off the mat: enginePlaceSpecial; all of them the row's seat's, rowOf)
            local rc = rowOf[card.id] or c
            ok = inZone((data[rc] or d).playmat, p) or inHandOf(rc, o, 2) or (enginePlanned[card.id] ~= nil and near(p, enginePlanned[card.id], 1.6))
          elseif special == "linked" then -- map:linked
            local host = byId[card.ew]
            ok = host ~= nil and near(p, host.getPosition(), 2.5)
          elseif special == "suspended" then -- map:suspended (beside the exile pile, its time counters on its badge)
            local g = seatGeometry(c)
            ok = g ~= nil and near(p, g.lib + g.libFwd * SUSPEND_FIT.fwd, SUSPEND_FIT.step * SUSPEND_FIT.per + 1)
            if not (o.isSmoothMoving() or o.held_by_color ~= nil) then
              local want, have = {}, {}
              for _, b in ipairs(badgeParts(card)) do want[#want + 1] = b[2] end
              for _, b in ipairs(o.getButtons() or {}) do if b.click_function == "engineNoop" then have[#have + 1] = tostring(b.label) end end
              table.sort(want) table.sort(have)
              local w, h = table.concat(want, " | "), table.concat(have, " | ")
              if w ~= h then add(label .. " (suspended) shows badges [" .. h .. "], the engine says [" .. w .. "]") end
            end
          elseif zone == "hand" then ok = inHand(o, 1)
          elseif zone == "battlefield" then ok = inZone(d.playmat, p) or card.att ~= nil
          elseif zone == "graveyard" then ok = heldNow[card.id] or near(p, d.graveyard.getPosition(), 1.6) -- (a held mill lies on its fan)
          elseif zone == "exile" then ok = near(p, engineExileSpot(d), 1.6)
          elseif zone == "command" then
            ok = false
            for _, g in ipairs(TAX_LABELS[c] or {}) do local a = getObjectFromGUID(g) if a and near(p, a.getPosition(), 1.6) then ok = true end end
          end
          local moving = o.isSmoothMoving() or o.held_by_color ~= nil -- on its way (a move, a tap turn, a player's hand): judge it next time
          -- (a face-down card a second seat may play is named from that seat's view, and this board is another seat's)
          if not (card.fd and special == "playable") then
            -- map:hoverName
            if o.getName() ~= nickname(card) then add(label .. " is named [" .. tostring(o.getName()):gsub("\n", " / ") .. "] on the table") end
            -- map:hoverText
            if o.getDescription() ~= description(card) then add(label .. " has the wrong hover text") end
          end
          -- map:place
          if not ok and not moving then add(string.format("wrong place: %s at (%.1f,%.1f,%.1f)", label, p.x, p.y, p.z)) end
          if zone == "battlefield" and not moving then checkFacts(card, o, label) end
          -- map:tapped
          if zone == "battlefield" and card.tap ~= nil and not moving then
            local tapped = math.abs(((o.getRotation().y - homeRotation() + 540) % 360) - 180) > 45
            -- (an untap waiting for its player is the player's to do: enginePending)
            if tapped ~= card.tap and not (tapped and engineHeldTapped(card.id)) then add(label .. (card.tap and " should be tapped" or " should be untapped")) end
          end
          -- map:cost (a hand or command card's cost badge, engineCostParts; none on a card its owner turned over)
          if (zone == "hand" or zone == "command") and not moving and not engineFlipped[card.id] then
            local want, have = {}, {}
            for _, b in ipairs(engineCostParts(card)) do want[#want + 1] = b[2] end
            for _, b in ipairs(o.getButtons() or {}) do if b.click_function == "engineNoop" then have[#have + 1] = tostring(b.label) end end
            table.sort(want) table.sort(have)
            local w, h = table.concat(want, " | "), table.concat(have, " | ")
            if w ~= h then add(label .. " shows cost badge [" .. h .. "], the engine's cost says [" .. w .. "]") end
          end
        end
      end
    end
    check(pl.battlefield, "battlefield")
    check(pl.graveyard, "graveyard")
    check(pl.exile, "exile")
    check(pl.command, "command")
    if pl.hand ~= nil and Player[c].seated then check(pl.hand, "hand") end
    -- life tracker follows the engine
    local t = LIFE_TRACKERS[c] and getObjectFromGUID(LIFE_TRACKERS[c])
    if t ~= nil and t.getVar("count") ~= pl.life then add(c .. " life tracker shows " .. tostring(t.getVar("count")) .. ", engine says " .. tostring(pl.life)) end
  end
  -- a spell on the stack is drawn by its own card (the stack entry's source)
  for _, s in ipairs(m.stack or {}) do if s.src then expected[s.src] = true end for _, o in ipairs(s.srcs or {}) do expected[o] = true end end
  for id, o in pairs(byId) do
    -- (a scry's cards are in the player's hand zone while they choose: engineScryPlace)
    if not expected[id] and (engineMeta[id] or {}).zone ~= "scry" and id ~= "trash" and not id:find("^library:") and not id:find("^stack:") and not id:find("^graveyard:") and not id:find("^exile:") then
      add("leftover object not in the engine's game: " .. tostring(o.getName():match("^[^\n]*")) .. " [" .. id .. "]")
    end
  end
  return { turn = m.turn, step = m.step, active = m.active, counts = counts, problems = problems }
end
-- Runs the check 3 s after a board asked for it, on whatever the newest board is by then. A problem has to still be there
-- 2 s later: a board can change while it is being checked. The bridge logs the result; nothing shows on the table.
function engineCheckRun()
  if lastTable == nil or lastTable.gameOver then return end -- (a finished game's board is being cleared)
  local function failed(why) engineSend("check", { stamp = engineStamp(), turn = lastTable and lastTable.turn, step = lastTable and lastTable.step, problems = "the check itself failed: " .. tostring(why) }) end
  local t0 = os.clock()
  local ok, first = pcall(engineSelfCheck)
  if not ok then failed(first) return end
  if first.error ~= nil then return end
  local ms = math.floor((os.clock() - t0) * 1000)
  local function send(list) engineSend("check", { stamp = engineStamp(), turn = first.turn, step = first.step, ms = ms, problems = table.concat(list, "\n") }) end
  if #first.problems == 0 then send({}) return end
  Wait.time(function()
    if lastTable == nil or lastTable.gameOver then return end
    local ok2, second = pcall(engineSelfCheck)
    if not ok2 then failed(second) return end
    if second.error ~= nil then return end
    local was, still = {}, {}
    for _, p in ipairs(first.problems) do was[p] = true end
    for _, p in ipairs(second.problems) do if was[p] then still[#still + 1] = p end end
    send(still)
  end, 2)
end
-- Called with each board: once as each turn starts, and once more when attackers are declared
function engineCheckDue(m)
  if m.gameOver then return end
  local thisTurn = engineCheckedAt ~= nil and engineCheckedAt.turn == m.turn
  if thisTurn and engineCheckedAt.attacked then return end
  local attacking = false
  for _, pl in ipairs(m.players or {}) do
    for _, c in ipairs(pl.battlefield or {}) do attacking = attacking or c.atk == true end
  end
  if thisTurn and not attacking then return end
  engineCheckedAt = { turn = m.turn, attacked = attacking }
  Wait.time(engineCheckRun, 3)
end
-- ═════════════════════ GIF FRAMES (docs/gif-frames-spec.md) ═════════════════════
-- Every seated player gets a square frame as tall as a card on their own mat, always (in a game or not), once the
-- host's bridge has a GIPHY key (it says so with gif_config). The frame is a Custom Tile whose picture is GIPHY's MP4
-- (TTS plays and loops an .mp4 image link, Phase 0 "route M"); it loops for everyone, all the time (the user,
-- 2026-11-16: no 12 s hold, no Replay). The owner's search panel is Object UI on the frame (visible to the
-- owner only); the search runs in the bridge (bridge/gifs.js), which holds the key: the key is never in this script
-- or the save. Frames carry GM notes "mtggif:<colour>" (not "engine:", so the engine's sweeps, stray watcher and
-- self-check never see them) and their GIF in the memo (JSON), so a saved game keeps them.
-- All state is in the one global table engineGif (the main chunk is at MoonSharp's 200-local limit: no locals here).
engineGif = {
  on = false,            -- the bridge has a key (gif_config)
  why = "",              -- why not, as the bridge said
  credit = "Powered By GIPHY",
  hostOff = false,       -- the host's switch, saved with the game (mtg gifs off)
  rating = "pg-13",      -- the host's rating filter, saved with the game
  frames = {},           -- colour -> its frame object
  state = {},            -- colour -> the GIF it shows { id, mp4, still, title, w, h }, nil: empty
  hidden = {},           -- colour -> true: that player hides every frame on their own screen
  -- colour -> true: that player sees every frame's still picture all the time, never the video (mtg gifs still: a
  -- client whose TTS can't play .mp4 draws the tile blank white, live 2026-11-15; the host's Lua can't see that)
  stills = {},
  hinted = false,        -- the one-time "white square? mtg gifs still" hint was said this session
  open = {},             -- colour -> true: the owner's search panel is open
  results = {},          -- colour -> { q, page, items, total } of the panel's last search
  -- (thumbnail asset names are per link and per frame object: engineGif.thumbName. Real TTS never reloads an Object UI
  -- asset whose name it has already loaded with another link: page 2 under page 1's names stayed blank white cards,
  -- seen live 2026-11-14)
  assetSig = {}, -- (colour -> the frame object and its pictures last set: a change sets the XML again once loaded)
  thumbIds = {}, -- (colour -> { guid, n, by = link -> asset name }: engineGif.thumbName)
  -- favourites (kept by the bridge on the host's PC, per Steam ID: bridge/gifs.js createFavs; never a GIPHY search)
  tab = {},              -- colour -> "fav" while their panel shows their favourites (nil: the search results)
  favs = {},             -- colour -> { page, items, total } of the favourites page shown
  favIds = {},           -- colour -> { [id] = true } for every GIF they starred (the stars on any page)
  favReq = {},           -- colour -> number of the newest favourites ask (older answers are dropped)
  status = {},           -- colour -> the panel's status line
  query = {},            -- colour -> the words in the panel's box
  req = {},              -- colour -> number of the newest search (older answers are dropped)
  spawning = {},         -- colour -> true while its frame is being spawned
  spawnId = {},          -- colour -> number of its newest spawn (the watchdog's and a late callback's check)
  loaded = {},           -- colour -> the spawnId whose callback came (the frame's picture arrived)
  SPAWN_GIVE_UP_S = 10,  -- a spawn whose callback never comes (a refused picture link) frees the colour after this
  retried = {},          -- colour -> 1: its picture is being tried again; 2: its still shows instead of the video
  dirty = {},            -- colour -> true: changed while spawning, spawn again when it lands
  SIZE = 1.53,           -- a Custom Tile at scale 1 is 2 x 2; a card is 3.06 tall
  -- a collapsed frame (its owner's Hide; state.collapsed, so the memo and a reload keep it): a small plain tile, this
  -- many times smaller, for everyone. The GIF stays chosen; Show brings it back playing
  CS = 2.5,
  -- free-spot candidates on the mat (along its right and forward axes, as gridPos): beside the battlefield grid
  -- (its columns span +10.75 .. -10.85), nearest the table's centre first
  SPOTS_R = { 15.2, 13.1, -15.2, -13.1 },
  SPOTS_F = { -7.5, -4.2, -0.9, 2.4, 5.7, 8.4 },
  COLORS = ENGINE_SEATS,
}

function engineGif.say(color, text)
  if Player[color] ~= nil and Player[color].seated then broadcastToColor("[MTG] " .. text, color, { 1, 0.85, 0.4 }) end
end
-- text going into the XML: nothing that ends an attribute or starts a tag
function engineGif.xmlText(s) return (tostring(s or ""):gsub("[<>&\"]", "")) end
function engineGif.trim(s)
  s = tostring(s or "")
  local a = s:find("%S")
  if a == nil then return "" end
  local b = #s
  while b > a and s:sub(b, b):find("%s") ~= nil do b = b - 1 end
  return s:sub(a, b)
end
function engineGif.aspect(st)
  if st ~= nil and tonumber(st.w) ~= nil and tonumber(st.h) ~= nil and st.w > 0 and st.h > 0 then return st.w / st.h end
  return 1
end
-- a seated player with a mat (not Grey or Black, not an AI seat: those have nobody seated)
function engineGif.canHave(c)
  return c ~= "Grey" and c ~= "Black" and data ~= nil and data[c] ~= nil and data[c].playmat ~= nil and Player[c] ~= nil and Player[c].seated == true
end
function engineGif.alive(o) return o ~= nil and not o.isDestroyed() end
-- a thumbnail's asset name on c's frame: one name per link (real TTS loads a link listed under two names under the
-- first only, the other a blank card: live 2026-11-14 a starred result stayed white on the Favourites tab), and a
-- fresh one for a new link (a name never gets a second link: TTS wouldn't load it); kept per frame object
function engineGif.thumbName(c, url)
  local G = engineGif
  local o = G.frames[c]
  local guid = G.alive(o) and o.getGUID() or ""
  local t = G.thumbIds[c]
  if t == nil or t.guid ~= guid then t = { guid = guid, n = 0, by = {} } G.thumbIds[c] = t end
  if t.by[url] == nil then t.n = t.n + 1 t.by[url] = "t" .. t.n end
  return t.by[url]
end
-- the same object, by GUID: == on an object TTS is destroying raised "Object reference not set" live (2026-11-13: a pick
-- destroyed the old frame, and onObjectDestroy compared it with the new one)
function engineGif.same(a, b)
  if a == nil or b == nil then return false end
  local okA, ga = pcall(function() return a.getGUID() end)
  local okB, gb = pcall(function() return b.getGUID() end)
  return okA and okB and ga ~= nil and ga == gb
end
function engineGif.ownerOf(o)
  if o == nil then return nil end
  local gm = tostring(o.getGMNotes())
  if gm:sub(1, 7) ~= "mtggif:" then return nil end
  return gm:sub(8)
end

-- ───── the frame's Object UI ─────
-- The root panel is turned like a card's UI (0 0 180, readable from the owner's seat) and scaled so a UI unit is the
-- same size on every frame (a wide GIF's tile is smaller, scale SIZE / aspect). In the root's own frame +x is the
-- owner's right and +y away from the owner.
function engineGif.viewers()
  local G, any, list = engineGif, false, {}
  for _, c in ipairs(G.COLORS) do
    if G.hidden[c] then any = true else list[#list + 1] = c end
  end
  if not any then return "" end
  return ' visibility="' .. (#list > 0 and table.concat(list, "|") or "None") .. '"'
end
-- the still picture over the whole frame for the stills-only players (not the hiders: hide wins; never Grey or Black,
-- a colour every spectator shares), always on, so the video tile under it never shows for them; "" when there are
-- none (an empty visibility shows it to everyone) or the GIF has no still link (it would be a blank white card)
function engineGif.stillXml(c, fw, fh)
  local G, list = engineGif, {}
  if G.state[c] == nil or type(G.state[c].still) ~= "string" then return "" end
  for _, h in ipairs(G.COLORS) do if G.stills[h] and not G.hidden[h] and h ~= "Grey" and h ~= "Black" then list[#list + 1] = h end end
  if #list == 0 then return "" end
  return '<Image id="gifstill_' .. c .. '" image="still" visibility="' .. table.concat(list, "|") .. '" width="' .. fw .. '" height="' .. fh .. '" preserveAspect="true" raycastTarget="false"/>'
end
function engineGif.panelXml(c, fw)
  local G = engineGif
  local fav = G.tab[c] == "fav"
  local r = (fav and G.favs[c] or G.results[c]) or {}
  local ids = G.favIds[c] or {}
  local nFav = G.favs[c] ~= nil and tonumber(G.favs[c].total) or nil
  local x = {}
  x[#x + 1] = '<Panel id="gifpanel_' .. c .. '" visibility="' .. c .. '" position="' .. math.floor(fw / 2 + 222) .. ' 0 0" width="420" height="352" color="#161616F0">'
  x[#x + 1] = '<Text rectAlignment="UpperLeft" offsetXY="12 -6" width="240" height="26" fontSize="15" color="#DDDDDD" alignment="MiddleLeft">GIF search (only you see this)</Text>'
  x[#x + 1] = '<Button id="gifclose_' .. c .. '" rectAlignment="UpperRight" offsetXY="-6 -6" width="30" height="26" fontSize="15" onClick="Global/engineGifUiClick">X</Button>'
  -- (the tabs: the one shown is blue)
  x[#x + 1] = '<Button id="giftabs_' .. c .. '" rectAlignment="UpperLeft" offsetXY="10 -36" width="100" height="28" fontSize="15" color="' .. (fav and "#4A4A4A" or "#3A6EA5") .. '" textColor="#FFFFFF" onClick="Global/engineGifUiClick">Search</Button>'
  x[#x + 1] = '<Button id="giftabf_' .. c .. '" rectAlignment="UpperLeft" offsetXY="116 -36" width="140" height="28" fontSize="15" color="' .. (fav and "#3A6EA5" or "#4A4A4A") .. '" textColor="#FFFFFF" onClick="Global/engineGifUiClick">Favourites' .. (nFav ~= nil and (" (" .. nFav .. ")") or "") .. '</Button>'
  if fav then
    x[#x + 1] = '<Text rectAlignment="UpperLeft" offsetXY="12 -70" width="400" height="34" fontSize="14" color="#BBBBBB" alignment="MiddleLeft">Your favourites, kept on the host\'s PC. The * on a GIF stars or unstars it.</Text>'
  else
    x[#x + 1] = '<InputField id="gifq_' .. c .. '" rectAlignment="UpperLeft" offsetXY="10 -70" width="400" height="34" fontSize="18" placeholder="Type words, press Enter" text="' .. G.xmlText(G.query[c]) .. '" onEndEdit="Global/engineGifUiSearch"/>'
  end
  for i, it in ipairs(r.items or {}) do
    if i > 8 then break end
    local col, row = (i - 1) % 4, math.floor((i - 1) / 4)
    local ox, oy = 10 + col * 101, -(112 + row * 101)
    local on = ids[tostring(it.id)] == true
    x[#x + 1] = '<Button id="gifr' .. i .. '_' .. c .. '" rectAlignment="UpperLeft" offsetXY="' .. ox .. ' ' .. oy .. '" width="95" height="95" color="#FFFFFF" tooltip="' .. G.xmlText(it.title) .. '" onClick="Global/engineGifUiClick"><Image image="' .. G.thumbName(c, it.thumb) .. '" preserveAspect="true" raycastTarget="false"/></Button>'
    -- (its star, over the thumbnail's top right corner: gold when it is a favourite)
    x[#x + 1] = '<Button id="gifst' .. i .. '_' .. c .. '" rectAlignment="UpperLeft" offsetXY="' .. (ox + 67) .. ' ' .. (oy - 2) .. '" width="26" height="26" fontSize="22" fontStyle="Bold" color="#000000B0" textColor="' .. (on and "#FFD24A" or "#9A9A9A") .. '" tooltip="' .. (on and "Unstar it (off your favourites)" or "Star it (keep it in your favourites)") .. '" onClick="Global/engineGifUiClick">*</Button>'
  end
  if r.items ~= nil and #r.items > 0 and (not fav or (tonumber(r.total) or 0) > 8) then
    x[#x + 1] = '<Button id="gifmore_' .. c .. '" rectAlignment="LowerLeft" offsetXY="10 8" width="70" height="28" fontSize="15" onClick="Global/engineGifUiClick">More</Button>'
  end
  x[#x + 1] = '<Button id="gifclear_' .. c .. '" rectAlignment="LowerLeft" offsetXY="86 8" width="70" height="28" fontSize="15" onClick="Global/engineGifUiClick">Clear</Button>'
  x[#x + 1] = '<Text rectAlignment="LowerLeft" offsetXY="162 8" width="250" height="28" fontSize="13" color="#BBBBBB" alignment="MiddleLeft">' .. G.xmlText(G.status[c]) .. '</Text>'
  -- (GIPHY asks for its mark where its search is used: top right, clear of the status line)
  x[#x + 1] = '<Text rectAlignment="UpperRight" offsetXY="-42 -6" width="130" height="26" fontSize="12" color="#999999" alignment="MiddleRight">' .. G.xmlText(G.credit) .. '</Text>'
  x[#x + 1] = '</Panel>'
  return table.concat(x)
end
function engineGif.xml(c)
  local G = engineGif
  local st = G.state[c]
  if st ~= nil and st.collapsed == true then
    local w = math.floor(200 / G.CS + 0.5)
    return '<Panel position="0 0 -11" rotation="0 0 180" scale="' .. string.format("%.3f %.3f 1", G.CS, G.CS) .. '" width="' .. w .. '" height="' .. w .. '"' .. G.viewers() .. '>'
      .. '<Panel width="' .. w .. '" height="' .. w .. '" color="#141414" raycastTarget="false"><Text fontSize="26" fontStyle="Bold" color="#E0E0E0" width="' .. w .. '" height="' .. w .. '">GIF</Text></Panel>'
      .. '<Button id="gifcol_' .. c .. '" visibility="' .. c .. '" position="0 ' .. -math.floor(w / 2 + 20) .. ' 0" width="80" height="32" fontSize="16" tooltip="Show your GIF again (everyone sees it)" onClick="Global/engineGifUiClick">Show</Button></Panel>'
  end
  local asp = G.aspect(st)
  local k = math.max(asp, 1)
  local fw, fh = math.floor(200 * asp / k + 0.5), math.floor(200 / k + 0.5)
  local by = -math.floor(fh / 2 + 20)
  local x = {}
  x[#x + 1] = '<Panel position="0 0 -11" rotation="0 0 180" scale="' .. string.format("%.3f %.3f 1", k, k) .. '" width="' .. fw .. '" height="' .. fh .. '"' .. G.viewers() .. '>'
  if st == nil then
    x[#x + 1] = '<Panel width="' .. fw .. '" height="' .. fh .. '" color="#141414" raycastTarget="false"><Text fontSize="40" fontStyle="Bold" color="#E0E0E0" position="0 24 0" width="190" height="60">GIF</Text>'
      .. '<Text fontSize="14" color="#9A9A9A" position="0 -30 0" width="186" height="70">' .. c .. "'s frame: GIF... below picks one" .. '</Text></Panel>'
  else
    -- (the GIF loops for everyone, the user 2026-11-16: no timed still and no Replay; only a player with stills on sees
    -- the still picture, gifstill_)
    x[#x + 1] = G.stillXml(c, fw, fh)
    x[#x + 1] = '<Button id="gifcol_' .. c .. '" visibility="' .. c .. '" position="44 ' .. by .. ' 0" width="80" height="32" fontSize="16" tooltip="Collapse your GIF to a small tile (everyone sees it so; Show brings it back)" onClick="Global/engineGifUiClick">Hide</Button>'
  end
  x[#x + 1] = '<Button id="gifpick_' .. c .. '" visibility="' .. c .. '" position="' .. (st == nil and 0 or -44) .. ' ' .. by .. ' 0" width="80" height="32" fontSize="16" onClick="Global/engineGifUiClick">GIF...</Button>'
  if G.open[c] then x[#x + 1] = G.panelXml(c, fw) end
  x[#x + 1] = '</Panel>'
  return table.concat(x)
end
function engineGif.redraw(c)
  local G = engineGif
  local o = G.frames[c]
  if not G.alive(o) then return end
  local assets = {}
  local st = G.state[c]
  if st ~= nil and st.still ~= nil then assets[#assets + 1] = { name = "still", url = st.still } end
  if G.open[c] then
    -- (both tabs' thumbnails, so a switch between them gives no name a new link; a link once, by its name)
    local seen = {}
    for _, r in ipairs({ G.results[c] or {}, G.favs[c] or {} }) do
      for i, it in ipairs(r.items or {}) do
        if i <= 8 and it.thumb ~= nil and not seen[it.thumb] then
          seen[it.thumb] = true
          assets[#assets + 1] = { name = G.thumbName(c, it.thumb), url = it.thumb }
        end
      end
    end
  end
  -- (real TTS draws a picture whose asset is still loading as a blank white card, and keeps it so until the XML is set
  -- again: live 2026-11-14 the panel's page 2 stayed white under fresh names and loaded at a second setXml. So when the
  -- pictures change, the XML is set again 2 s and 6 s later: UI.loading reads false at once on real TTS, live 2026-11-14,
  -- so it can't say when they have loaded)
  local sig = { o.getGUID() }
  for _, a in ipairs(assets) do sig[#sig + 1] = a.name .. "=" .. a.url end
  sig = table.concat(sig, "|")
  local changed = G.assetSig[c] ~= sig
  G.assetSig[c] = sig
  o.UI.setCustomAssets(assets)
  o.UI.setXml(G.xml(c))
  if changed then
    local again = function() if G.alive(o) then o.UI.setXml(G.xml(c)) end end
    Wait.time(again, 2)
    Wait.time(again, 6)
  end
  local hiders = {}
  for _, h in ipairs(G.COLORS) do if G.hidden[h] then hiders[#hiders + 1] = h end end
  o.setInvisibleTo(hiders)
end
-- ───── spawning ─────
-- the first candidate spot no object lies on, nor the strip the owner's marks boxes may fill (engineMarksStrip: buttons
-- on the life tracker, which getBounds doesn't see), else the first one off that strip, else the first one. Runs once
-- per new frame; the cheap distance test comes first so the busy table's far objects cost one getPosition each (no GM
-- notes, no bounds)
function engineGif.freeSpot(c, g)
  local G = engineGif
  local near = {}
  for _, o in ipairs(getObjects()) do
    local p = o.getPosition()
    if (p.x - g.mat.x) ^ 2 + (p.z - g.mat.z) ^ 2 < 625 and p.y > 0.5 and o.type ~= "Scripting" and o.type ~= "Hand" and G.ownerOf(o) == nil then
      local ok, b = pcall(o.getBounds)
      if ok and type(b) == "table" and b.size ~= nil and b.size.x < 10 and b.size.z < 10 then near[#near + 1] = b end
    end
  end
  local half = G.SIZE + 0.2
  local strip = engineMarksStrip(c)
  local first, offStrip = nil, nil
  for _, r in ipairs(G.SPOTS_R) do
    for _, f in ipairs(G.SPOTS_F) do
      local p = onTable(g.mat + g.right * r + g.fwd * f, 0.2)
      if first == nil then first = p end
      local free = not engineMarksStripHit(strip, p, half)
      if free and offStrip == nil then offStrip = p end
      for _, b in ipairs(near) do
        if free and math.abs(b.center.x - p.x) < half + b.size.x / 2 and math.abs(b.center.z - p.z) < half + b.size.z / 2 then free = false end
      end
      if free then return p end
    end
  end
  return offStrip or first
end
-- (re)spawns c's frame showing G.state[c], where the old one lay (or in a free spot); one at a time per colour
function engineGif.spawn(c)
  local G = engineGif
  if G.spawning[c] then G.dirty[c] = true return end
  local g = seatGeometry(c)
  if g == nil then return end
  local old = G.frames[c]
  local pos, rotY = nil, g.rotY
  if G.alive(old) then
    pos, rotY = old.getPosition() + Vector(0, 0.1, 0), old.getRotation().y
    G.frames[c] = nil
    old.destruct()
  else
    pos = G.freeSpot(c, g)
  end
  local st = G.state[c]
  local folded = st ~= nil and st.collapsed == true
  local s = folded and G.SIZE / G.CS or G.SIZE / math.max(G.aspect(st), 1)
  G.spawning[c] = true
  G.spawnId[c] = (G.spawnId[c] or 0) + 1
  local id = G.spawnId[c]
  -- (TTS calls back only once the picture loads: a link it refuses opens its import dialog and may never call back,
  -- which would leave the colour "spawning" for good)
  Wait.time(function()
    if G.spawnId[c] ~= id or not G.spawning[c] then return end
    G.spawning[c] = nil
    if G.dirty[c] then G.dirty[c] = nil return G.spawn(c) end
    -- (a picture that never arrived while its frame still lies there: live 2026-11-15 TTS refused a good GIPHY video
    -- once, with "Format: MP4" in chat, and left a white tile; the same link played later. So one more try, then the
    -- still picture, said to the owner)
    local s = G.state[c]
    if s == nil or s.collapsed == true or not G.alive(G.frames[c]) then return end
    if G.retried[c] == nil then
      G.retried[c] = 1
      G.spawn(c)
    elseif G.retried[c] == 1 and type(s.still) == "string" then
      G.retried[c] = 2
      G.spawn(c)
      G.say(c, "Your GIF's video wouldn't load, so your frame shows its picture. Pick it again to retry the video.")
    end
  end, G.SPAWN_GIVE_UP_S)
  G.frames[c] = spawnObjectData({
    data = { Name = "Custom_Tile", Nickname = "GIF frame (" .. c .. ")", Description = st and G.xmlText(st.title) or "",
      GMNotes = "mtggif:" .. c, Memo = st and JSON.encode(st) or "", Locked = false,
      Transform = { posX = pos.x, posY = pos.y, posZ = pos.z, rotX = 0, rotY = rotY, rotZ = 0, scaleX = s, scaleY = 1, scaleZ = s },
      CustomImage = { ImageURL = (st ~= nil and not folded) and (G.retried[c] == 2 and st.still or st.mp4) or ENGINE_BACK, ImageSecondaryURL = "", ImageScalar = 1, WidthScale = 0,
        CustomTile = { Type = 0, Thickness = 0.1, Stackable = false, Stretch = st ~= nil and not folded } } },
    position = pos, rotation = { 0, rotY, 0 }, scale = { s, 1, s },
    callback_function = function(obj)
      if G.spawnId[c] ~= id then -- (late: the watchdog gave up on it and a newer frame was spawned)
        if not G.same(G.frames[c], obj) and G.alive(obj) then obj.destruct() end
        return
      end
      G.spawning[c] = nil
      G.loaded[c] = id
      -- (the first video shown this session: one hint to everyone, for a client that draws it blank white)
      if not G.hinted and G.retried[c] ~= 2 and G.state[c] ~= nil and G.state[c].collapsed ~= true then
        G.hinted = true
        broadcastToAll("[MTG] GIF shows as a white square (Steam Deck, Mac or Linux)? Type  mtg gifs still", { 1, 0.85, 0.4 })
      end
      G.retried[c] = nil
      if G.dirty[c] then G.dirty[c] = nil return G.spawn(c) end
      if not G.same(G.frames[c], obj) then return end
      -- (fresh: the XML just set already shows it playing; an attribute set in the same frame as a new object's first
      -- XML raises "Object reference not set to an instance of an object" on real TTS, live 2026-11-14 at every pick)
      Wait.frames(function() G.redraw(c) end, 2)
    end,
  })
end
-- frames left in the save are adopted (with the GIF in their memo); a second one for the same colour is removed
function engineGif.adopt()
  local G = engineGif
  if G.adopted then return 0 end
  G.adopted = true
  local n = 0
  for _, o in ipairs(getObjects()) do
    local c = G.ownerOf(o)
    if c ~= nil then
      if G.alive(G.frames[c]) and not G.same(G.frames[c], o) then o.destruct()
      else
        G.frames[c] = o
        n = n + 1
        local ok, st = pcall(JSON.decode, tostring(o.memo or ""))
        if G.state[c] == nil and ok and type(st) == "table" and type(st.mp4) == "string" then G.state[c] = st end
      end
    end
  end
  return n
end
-- the frames the table should have now: one per seated player while the bridge has a key and the host's switch is on
function engineGif.sync()
  local G = engineGif
  G.adopt()
  local want, seated = {}, {}
  for _, c in ipairs(getSeatedPlayers()) do
    seated[c] = true
    if G.on and not G.hostOff and G.canHave(c) then want[c] = true end
  end
  -- (hide-for-me belongs to the player: whoever sits in a colour next doesn't inherit it; spectators keep theirs)
  local unhid = false
  for h in pairs(G.hidden) do if not seated[h] and h ~= "Grey" and h ~= "Black" then G.hidden[h] = nil unhid = true end end
  for h in pairs(G.stills) do if not seated[h] then G.stills[h] = nil unhid = true end end
  if unhid then for f in pairs(G.frames) do if want[f] then G.redraw(f) end end end
  local gone = 0
  for c, o in pairs(G.frames) do
    if not want[c] then
      G.frames[c] = nil
      G.open[c] = nil
      if G.alive(o) then
        -- (one destroy at a time: each costs the host a frame of up to ~0.4 s on a full table)
        Wait.time(function() if G.alive(o) then o.destruct() end end, 0.1 + 0.5 * gone)
        gone = gone + 1
      end
    end
  end
  for c in pairs(want) do
    if not G.alive(G.frames[c]) and not G.spawning[c] then G.frames[c] = nil G.spawn(c) end
  end
end
function engineGif.syncSoon()
  local G = engineGif
  if G.syncWait ~= nil then Wait.stop(G.syncWait) end
  G.syncWait = Wait.time(function() G.syncWait = nil G.sync() end, 2)
end

-- ───── showing, searching ─────
function engineGif.show(c, item)
  local G = engineGif
  if type(item) ~= "table" or type(item.mp4) ~= "string" then return end
  G.retried[c] = nil
  G.state[c] = { id = tostring(item.id or ""), mp4 = item.mp4, still = type(item.still) == "string" and item.still or nil, title = G.xmlText(item.title), w = tonumber(item.w) or 1, h = tonumber(item.h) or 1 }
  G.open[c] = nil
  G.spawn(c)
  engineSend("gif_pick", { color = c, id = G.state[c].id, title = G.state[c].title })
end
-- the owner's Hide / Show: the frame becomes a small plain tile for everyone, or comes back playing the same GIF
function engineGif.collapse(c)
  local G = engineGif
  local st = G.state[c]
  if st == nil then return false end
  st.collapsed = (st.collapsed ~= true) or nil
  G.open[c] = nil
  G.spawn(c)
  return true
end
function engineGif.clear(c)
  local G = engineGif
  if G.state[c] == nil then return false end
  G.state[c] = nil
  G.spawn(c)
  return true
end
function engineGif.search(c, q, page, first)
  local G = engineGif
  G.req[c] = (G.req[c] or 0) + 1
  engineSend("gif_search", { color = c, q = q, page = page or 0, rating = G.rating, req = G.req[c], first = first == true })
end
-- favourites: asked of the bridge (it keeps them per Steam ID; the colour when the table has none)
function engineGif.steam(c)
  local ok, s = pcall(function() return Player[c].steam_id end)
  return (ok and s ~= nil) and tostring(s) or ""
end
function engineGif.askFavs(c, page)
  local G = engineGif
  G.favReq[c] = (G.favReq[c] or 0) + 1
  engineSend("gif_favs", { color = c, steam = G.steam(c), page = page or 0, req = G.favReq[c] })
end
-- star it, or unstar it when it is already a favourite
function engineGif.star(c, it)
  local G = engineGif
  local on = (G.favIds[c] or {})[tostring(it.id)] ~= true
  G.favReq[c] = (G.favReq[c] or 0) + 1
  engineSend("gif_star", { color = c, steam = G.steam(c), on = on, page = (G.favs[c] or {}).page or 0, req = G.favReq[c],
    item = { id = it.id, title = it.title, mp4 = it.mp4, still = it.still, thumb = it.thumb, w = it.w, h = it.h } })
end
function engineGif.tabStatus(c)
  local G = engineGif
  if G.tab[c] == "fav" then
    local f = G.favs[c]
    if f == nil then return "Loading your favourites..." end
    if (tonumber(f.total) or 0) == 0 then return "No favourites yet: star (*) a GIF." end
    return "Favourites " .. ((tonumber(f.page) or 0) + 1) .. " of " .. math.ceil(f.total / 8) .. ": click one to show it"
  end
  local r = G.results[c]
  if r == nil then return "Type some words, press Enter." end
  if r.items == nil or r.items[1] == nil then return "Nothing found." end
  return "Page " .. ((tonumber(r.page) or 0) + 1) .. ": click one to show it"
end
function engineGif.onMessage(m)
  local G = engineGif
  if m.t == "gif_config" then
    G.on = m.on == true
    G.why = tostring(m.why or "")
    if type(m.credit) == "string" and m.credit ~= "" then G.credit = m.credit end
    G.sync()
  elseif m.t == "gif_results" then
    local c = m.color
    if type(c) ~= "string" or m.req ~= G.req[c] then return end -- (an older search's answer)
    local items = type(m.items) == "table" and m.items or {}
    if m.first then
      if m.error ~= nil and m.error ~= "" then G.say(c, tostring(m.error))
      elseif items[1] == nil then G.say(c, 'No GIFs found for "' .. G.xmlText(m.q) .. '".')
      elseif G.alive(G.frames[c]) or G.spawning[c] then G.show(c, items[1]) end
      return
    end
    local failed = m.error ~= nil and m.error ~= ""
    local old = G.results[c]
    if failed and old ~= nil and old.items ~= nil and old.items[1] ~= nil and old.q == m.q then
      -- (a failed More, e.g. "one GIF search at a time" after a double click: the page shown stays, with its More)
      old.err = true
    else
      G.results[c] = { q = m.q, page = tonumber(m.page) or 0, items = items, total = m.total, err = failed }
    end
    if failed then G.status[c] = tostring(m.error)
    elseif #items == 0 then G.status[c] = "Nothing found."
    else G.status[c] = "Page " .. ((tonumber(m.page) or 0) + 1) .. ": click one to show it" end
    if G.tab[c] == "fav" then G.status[c] = G.tabStatus(c) end
    G.redraw(c)
  elseif m.t == "gif_favs" then
    local c = m.color
    if type(c) ~= "string" or m.req ~= G.favReq[c] then return end -- (an older ask's answer)
    local ids = {}
    for _, id in ipairs(type(m.ids) == "table" and m.ids or {}) do ids[tostring(id)] = true end
    G.favIds[c] = ids
    G.favs[c] = { page = tonumber(m.page) or 0, items = type(m.items) == "table" and m.items or {}, total = tonumber(m.total) or 0 }
    if m.error ~= nil and m.error ~= "" then G.status[c] = tostring(m.error)
    elseif G.tab[c] == "fav" then G.status[c] = G.tabStatus(c) end
    if G.open[c] then G.redraw(c) end
  end
end

-- ───── the frame's buttons (Object UI, so the colour is in each element's id: "gifpick_White") ─────
function engineGif.onClick(player, id)
  local G = engineGif
  local u = id:find("_", 1, true)
  if u == nil then return end
  local kind, c = id:sub(1, u - 1), id:sub(u + 1)
  if G.frames[c] == nil then return end
  if player == nil or player.color ~= c then return end -- (the rest are the owner's, shown only to them)
  if kind == "gifpick" then
    G.open[c] = not G.open[c] or nil
    if G.open[c] and (G.results[c] == nil) and G.tab[c] ~= "fav" then G.status[c] = "Type some words, press Enter." end
    if G.open[c] and G.favIds[c] == nil then G.askFavs(c, 0) end -- (the stars need the list once)
    G.redraw(c)
  elseif kind == "gifclose" then G.open[c] = nil G.redraw(c)
  elseif kind == "gifcol" then G.collapse(c)
  elseif kind == "gifclear" then
    if not G.clear(c) then G.status[c] = "Your frame is already empty." G.redraw(c) end
  elseif kind == "giftabs" or kind == "giftabf" then
    G.tab[c] = kind == "giftabf" and "fav" or nil
    if G.tab[c] == "fav" then G.askFavs(c, (G.favs[c] or {}).page or 0) end
    G.status[c] = G.tabStatus(c)
    G.redraw(c)
  elseif kind == "gifmore" and G.tab[c] == "fav" then
    local f = G.favs[c]
    if f ~= nil and (tonumber(f.total) or 0) > 8 then G.askFavs(c, ((tonumber(f.page) or 0) + 1) % math.ceil(f.total / 8)) end
  elseif kind:sub(1, 5) == "gifst" then
    local i = tonumber(kind:sub(6))
    local r = (G.tab[c] == "fav" and G.favs[c] or G.results[c]) or {}
    if i ~= nil and r.items ~= nil and type(r.items[i]) == "table" then G.star(c, r.items[i]) end
  elseif kind == "gifmore" then
    local r = G.results[c]
    if r ~= nil and r.q ~= nil then
      G.status[c] = "Searching..."
      G.redraw(c)
      G.search(c, r.q, (r.page or 0) + 1, false)
    end
  elseif kind:sub(1, 4) == "gifr" then
    local i = tonumber(kind:sub(5))
    local r = G.tab[c] == "fav" and G.favs[c] or G.results[c]
    if i ~= nil and r ~= nil and r.items ~= nil and r.items[i] ~= nil then G.show(c, r.items[i]) end
  end
end
function engineGif.onSearch(player, value, id)
  local G = engineGif
  local u = id:find("_", 1, true)
  if u == nil then return end
  local c = id:sub(u + 1)
  if player == nil or player.color ~= c or G.frames[c] == nil then return end
  local q = G.trim(value)
  -- (onEndEdit also fires when the box loses focus, e.g. a click on a result: the same words as last time cost no
  -- search unless the last one failed. Compared as the box shows them: xmlText drops & < > " from its text.)
  local same = G.xmlText(q) == G.xmlText(G.query[c])
  if q == "" or (same and (G.status[c] == "Searching..." or (G.results[c] ~= nil and not G.results[c].err))) then return end
  G.query[c] = q
  G.status[c] = "Searching..."
  G.redraw(c)
  G.search(c, q, 0, false)
end
function engineGifUiClick(player, value, id)
  local ok, err = pcall(engineGif.onClick, player, tostring(id or ""))
  if not ok then print("[MTG] GIF frame: " .. tostring(err)) end
end
function engineGifUiSearch(player, value, id)
  local ok, err = pcall(engineGif.onSearch, player, tostring(value or ""), tostring(id or ""))
  if not ok then print("[MTG] GIF frame: " .. tostring(err)) end
end

-- ───── chat: mtg gif ... / mtg gifs ... ─────
engineGif.HELP = "GIF frames: click GIF... under your frame, or type  mtg gif <words>  (the first match),  mtg gif off  (empty it),  mtg gifs hide  /  mtg gifs show  (every frame, on your screen only),  mtg gifs still  /  mtg gifs video  (a GIF is a white square for you: show every frame's still picture instead, on your screen only). Host:  mtg gifs on  /  mtg gifs off ,  mtg gifs rating g | pg | pg-13 ,  mtg gif clear <colour> ."
function engineGif.chat(message, pl)
  local G = engineGif
  local lower = string.lower(message)
  local cmd, at = lower:match("^%s*mtg%s+(%a+)()")
  if cmd ~= "gif" and cmd ~= "gifs" then return nil end
  local rest = G.trim(message:sub(at))
  local low = string.lower(rest)
  local c = pl.color
  -- (as engineChat's: a player the table promoted, enginePromoteSeated, is not a host here; make-engine-copy.js)
  local isHost = engineIsHost(pl)
  local function tellMe(t) pl.broadcast("[MTG] " .. t, { 1, 0.85, 0.4 }) end
  if cmd == "gifs" then
    if low == "hide" or low == "show" then
      G.hidden[c] = (low == "hide") or nil
      for f in pairs(G.frames) do G.redraw(f) end
      tellMe(low == "hide" and "GIF frames hidden on your screen (the others still see them). Type  mtg gifs show  to see them again." or "GIF frames shown on your screen.")
    elseif low == "still" and (c == "Grey" or c == "Black") then
      tellMe("Stills only is for seated players: take a seat first.")
    elseif low == "still" or low == "video" then
      G.stills[c] = (low == "still") or nil
      -- (a new picture element on their screen: drawn white until its asset loads, so the XML is set again at 2 s and 6 s)
      for f in pairs(G.frames) do G.assetSig[f] = nil G.redraw(f) end
      tellMe(low == "still" and "On your screen every GIF frame now shows its still picture instead of the moving GIF (the others still see them move). Type  mtg gifs video  to see them move again." or "GIF frames move again on your screen.")
    elseif low == "on" or low == "off" then
      if not isHost then tellMe("Only the host can turn the GIF frames on or off (everyone sees them).") return false end
      G.hostOff = (low == "off")
      G.sync()
      if G.hostOff then broadcastToAll("[MTG] The host turned the GIF frames off.", { 1, 0.85, 0.4 })
      elseif G.on then broadcastToAll("[MTG] The host turned the GIF frames on.", { 1, 0.85, 0.4 })
      else tellMe("GIF frames are allowed again, but the bridge has no GIPHY key yet. " .. G.why) engineSend("gif_hello", {}) end
    elseif low:sub(1, 6) == "rating" then
      local r = G.trim(low:sub(7))
      if not isHost then tellMe("Only the host can change the GIF rating.")
      elseif r == "g" or r == "pg" or r == "pg-13" then G.rating = r broadcastToAll("[MTG] GIF searches are now rated " .. string.upper(r) .. " at most.", { 1, 0.85, 0.4 })
      else tellMe("GIF rating is " .. string.upper(G.rating) .. ". Use:  mtg gifs rating g | pg | pg-13") end
    else
      tellMe("GIF frames: " .. ((G.hostOff and "off (the host's switch)") or (G.on and "on") or ("off: " .. (G.why ~= "" and G.why or "no answer from the bridge yet"))) .. ", rated " .. string.upper(G.rating) .. ". " .. G.HELP)
    end
    return false
  end
  if rest == "" or low == "help" then tellMe(G.HELP) return false end
  -- (the host's clear command only when a seat colour follows: "mtg gif clear skies" is a search)
  local clearWho = nil
  if low:sub(1, 6) == "clear " then
    local word = G.trim(rest:sub(7)):lower()
    for _, h in ipairs(G.COLORS) do if clearWho == nil and h:lower() == word then clearWho = h end end
  end
  if clearWho ~= nil then
    local who = clearWho
    if not isHost then tellMe("Only the host can empty another player's frame. Yours:  mtg gif off")
    elseif G.clear(who) then broadcastToAll("[MTG] The host emptied " .. who .. "'s GIF frame.", { 1, 0.85, 0.4 })
    else tellMe(who .. " has no GIF on a frame.") end
    return false
  end
  if G.hostOff then tellMe("The host has turned the GIF frames off.") return false end
  if not G.on then
    tellMe("GIF frames are off: " .. (G.why ~= "" and G.why or "the bridge hasn't said it has a GIPHY key (is it running?)."))
    engineSend("gif_hello", {}) -- (asks again: its answer turns them on)
    return false
  end
  if not G.canHave(c) or G.frames[c] == nil then tellMe("Only seated players have a GIF frame.") return false end
  if low == "off" or low == "clear" then
    if not G.clear(c) then tellMe("Your frame is already empty.") end
    return false
  end
  G.search(c, rest, 0, true)
  return false
end

-- the table's hooks, each passing on to the one it wraps (kept in engineGif: no new main-chunk locals)
engineGif.prevChat = engineChat
function engineChat(message, pl)
  local ok, r = pcall(engineGif.chat, message, pl)
  if not ok then print("[MTG] GIF chat: " .. tostring(r)) return false end
  if r ~= nil then return r end
  return engineGif.prevChat(message, pl)
end
engineGif.prevMsg = engineOnMessage
function engineOnMessage(m)
  if type(m) == "table" and type(m.t) == "string" and m.t:sub(1, 4) == "gif_" then
    local d = m
    if type(m.json) == "string" then
      local ok, x = pcall(engineJsonDecode, m.json)
      if not ok or type(x) ~= "table" then ok, x = pcall(JSON.decode, m.json) end
      if not ok or type(x) ~= "table" then return end
      d = x
    end
    return engineGif.onMessage(d)
  end
  return engineGif.prevMsg(m)
end
-- ───── LEADERBOARD TILE (docs/leaderboard-tile-and-stats-spec.md) ─────
-- One flat tile floating behind the Blue and Yellow seats (the old "Table Instructions" tile is removed at the first hello), and
-- a second one behind the White and Red seats, both showing the same thing (a click on either flips both). The bridge says what it shows (lb_tile: this table's pod, and everyone, each with
-- its boards and a stat card); two buttons on it flip pod / everyone and board / stats for everybody. A global table, not a
-- main-chunk local (the 200-local limit). Said again at every hello and every logged game; the tile is made on the first.
engineBoard = { obj = nil, data = nil, view = "pod", card = "board", made = false, ready = false, MAXLINES = 15, WIDE = 56, notes = "mtglb", z = 111.5, ry = 180 }
engineBoard.twin = { obj = nil, made = false, ready = false, notes = "mtglb2", z = -111.5, ry = 0 }
function engineBoard.alive(o) return o ~= nil and not o.isDestroyed() end
function engineBoard.text(s, n)
  s = tostring(s or ""):gsub("[<>&\"%c]", "")
  if #s > n then s = s:sub(1, n - 1) .. "." end
  return s
end
-- the tile already in the save (found by its notes), or nil; a second one is removed
function engineBoard.find(T)
  local B = engineBoard
  T = T or B
  if B.alive(T.obj) then return T.obj end
  T.obj = nil
  for _, o in ipairs(getObjects()) do
    if tostring(o.getGMNotes()) == T.notes then
      if T.obj ~= nil then o.destruct() else T.obj = o; T.made = true; T.ready = true end
    end
  end
  return T.obj
end
function engineBoard.lines()
  local B = engineBoard
  local d = B.data
  if d == nil then return { { t = "No games yet.", h = false } } end
  local side = d[B.view]
  if side == nil then side = d.all; B.view = "all" end
  local out = {}
  local function add(t, h) out[#out + 1] = { t = B.text(t, B.WIDE), h = h } end
  add(side.title or "", true)
  if B.card == "stat" then
    local st = side.stat
    if st == nil then add("No finished game with stats yet.", false)
    else
      add(st.title or "", true)
      for _, l in ipairs(st.lines or {}) do add(l, false) end
    end
  elseif side.rows == nil or side.rows[1] == nil then
    add("No games yet. Finish a game to start the board.", false)
  else
    for _, r in ipairs(side.rows) do
      add(r.h or "", true)
      for _, l in ipairs(r.l or {}) do add(l, false) end
    end
  end
  if #out > B.MAXLINES then
    while #out >= B.MAXLINES do out[#out] = nil end
    add("(more boards: the companion app)", false)
  end
  return out
end
function engineBoard.xml()
  local B = engineBoard
  local x = {}
  x[#x + 1] = '<Panel position="0 0 -11" rotation="0 0 180" scale="0.5 0.5 1" width="400" height="400" color="#10141CFF" raycastTarget="false">'
  x[#x + 1] = '<VerticalLayout padding="14 14 12 56" spacing="1" childForceExpandHeight="false" childAlignment="UpperLeft" raycastTarget="false">'
  for _, l in ipairs(B.lines()) do
    x[#x + 1] = '<Text fontSize="' .. (l.h and 17 or 15) .. '"' .. (l.h and ' fontStyle="Bold"' or '') .. ' color="' .. (l.h and "#F2C94C" or "#E8E8E8") .. '" alignment="MiddleLeft" preferredHeight="' .. (l.h and 22 or 19) .. '" raycastTarget="false">' .. l.t .. '</Text>'
  end
  x[#x + 1] = '</VerticalLayout>'
  local hasPod = B.data ~= nil and B.data.pod ~= nil
  x[#x + 1] = '<Button id="lbview" rectAlignment="LowerLeft" offsetXY="14 10" width="180" height="36" fontSize="16" onClick="Global/engineBoardUiClick" tooltip="Switch between this table\'s pod and everyone">'
    .. (B.view == "pod" and "Showing: this pod" or "Showing: everyone") .. (hasPod and "" or " (no pod yet)") .. '</Button>'
  x[#x + 1] = '<Button id="lbcard" rectAlignment="LowerRight" offsetXY="-14 10" width="180" height="36" fontSize="16" onClick="Global/engineBoardUiClick" tooltip="Switch between the boards and a stat card">'
    .. (B.card == "board" and "Show stats" or "Show boards") .. '</Button>'
  x[#x + 1] = '</Panel>'
  return table.concat(x)
end
function engineBoard.redrawOne(T)
  local B = engineBoard
  if T.made and not T.ready then return end -- (a new tile gets its first XML 2 frames after it exists, not in the frame it is made)
  local o = B.find(T)
  if o == nil then return end
  pcall(o.UI.setXml, B.xml())
end
function engineBoard.redraw()
  engineBoard.redrawOne(engineBoard)
  engineBoard.redrawOne(engineBoard.twin)
end
-- the old Table Instructions tile (GUID e40450) goes; each leaderboard tile is made at the middle of its table edge, 25 wide, tilted, 22 high
function engineBoard.spawn()
  local B = engineBoard
  for _, o in ipairs(getObjects()) do
    if o.getGUID() == "e40450" or o.getName() == "Table Instructions" then pcall(o.destruct) end
  end
  B.spawnOne(B)
  B.spawnOne(B.twin)
end
function engineBoard.spawnOne(T)
  local B = engineBoard
  if T.made and T.ready and not B.alive(T.obj) then T.made = false; T.ready = false; T.obj = nil end -- (it was deleted: make it again)
  if T.made or B.find(T) ~= nil then return end
  T.made = true
  T.ready = false
  local pos, rot, scale = { x = 0, y = 22, z = T.z }, { x = 82.9, y = T.ry, z = 0 }, 25
  local made, res = pcall(spawnObjectData, {
    data = { Name = "Custom_Tile", Nickname = "Leaderboard", Description = "Wins and losses by Steam player (companion app: Leaderboard).", GMNotes = T.notes, Locked = true,
      Transform = { posX = pos.x, posY = pos.y, posZ = pos.z, rotX = rot.x, rotY = rot.y, rotZ = rot.z, scaleX = scale, scaleY = 1, scaleZ = scale },
      CustomImage = { ImageURL = ENGINE_BACK, ImageSecondaryURL = "", ImageScalar = 1, WidthScale = 0, CustomTile = { Type = 0, Thickness = 0.1, Stackable = false, Stretch = true } } },
    position = { pos.x, pos.y, pos.z }, rotation = { rot.x, rot.y, rot.z }, scale = { scale, 1, scale },
    callback_function = function(o)
      T.obj = o
      Wait.frames(function() T.ready = true; B.redraw() end, 2)
    end,
  })
  if not made then T.made = false end
end
function engineBoard.onMessage(m)
  local B = engineBoard
  if m.t ~= "lb_tile" then return end
  local function side(v)
    if type(v) ~= "table" then return nil end
    local rows = {}
    for i, r in ipairs(type(v.rows) == "table" and v.rows or {}) do
      if i > 8 or type(r) ~= "table" then break end
      local l = {}
      for j, t in ipairs(type(r.l) == "table" and r.l or {}) do if j <= 5 then l[#l + 1] = tostring(t) end end
      rows[#rows + 1] = { h = tostring(r.h or ""), l = l }
    end
    local st = nil
    if type(v.stat) == "table" then
      st = { title = tostring(v.stat.title or ""), lines = {} }
      for j, t in ipairs(type(v.stat.lines) == "table" and v.stat.lines or {}) do if j <= 6 then st.lines[#st.lines + 1] = tostring(t) end end
    end
    return { title = tostring(v.title or ""), rows = rows, stat = st }
  end
  B.data = { pod = side(m.pod), all = side(m.all) }
  if B.data.pod == nil and B.view == "pod" then B.view = "all" end
  B.spawn()
  B.redraw()
end
function engineBoardUiClick(player, value, id)
  local B = engineBoard
  local who = player ~= nil and player.color or "Grey"
  if who == "Grey" or who == "Black" then return end -- (a spectator can't flip it for the table)
  if id == "lbview" then
    if B.data ~= nil and B.data.pod ~= nil then B.view = (B.view == "pod") and "all" or "pod" else B.view = "all" end
  elseif id == "lbcard" then
    B.card = (B.card == "board") and "stat" or "board"
  else
    return
  end
  pcall(B.redraw)
end
engineBoard.prevMsg = engineOnMessage
function engineOnMessage(m)
  if type(m) == "table" and m.t == "lb_tile" then
    local d = m
    if type(m.json) == "string" then
      local ok, x = pcall(engineJsonDecode, m.json)
      if not ok or type(x) ~= "table" then ok, x = pcall(JSON.decode, m.json) end
      if not ok or type(x) ~= "table" then return end
      d = x
    end
    return engineBoard.onMessage(d)
  end
  return engineBoard.prevMsg(m)
end
-- nobody but the owner moves a frame; nobody copies, deletes, flips or groups one; a click plays it again
engineGif.prevAction = onPlayerAction
function onPlayerAction(player, action, targets)
  local A = Player.Action
  for _, o in ipairs(targets or {}) do
    local c = engineGif.ownerOf(o)
    if c ~= nil then
      -- (selecting a frame is never refused, so a box over the table still selects the rest; moving the selection is a
      -- PickUp, refused. The GIF loops on its own: a click no longer replays it)
      local mine = player ~= nil and player.color == c
      if action ~= A.Select and not (mine and (action == A.PickUp or action == A.RotateIncrementalLeft or action == A.RotateIncrementalRight)) then
        if player ~= nil then
          engineGif.say(player.color, mine and "Your GIF frame can only be moved (Clear in its panel empties it)." or (c .. "'s GIF frame: only " .. c .. " can move it."))
        end
        return false
      end
    end
  end
  if engineGif.prevAction ~= nil then return engineGif.prevAction(player, action, targets) end
  return true
end
-- the owner moves it anywhere on their own mat; dropped elsewhere it goes back
engineGif.prevDrop = onObjectDrop
engineGif.homes = {}
function onObjectDrop(color, obj)
  local c = engineGif.ownerOf(obj)
  if c ~= nil then
    local d = data ~= nil and data[c] or nil
    if d ~= nil and d.playmat ~= nil and insideZone(d.playmat, obj.getPosition()) then engineGif.homes[c] = obj.getPosition()
    else
      local home = engineGif.homes[c]
      if home == nil then
        local g = seatGeometry(c)
        home = g and engineGif.freeSpot(c, g) or nil
      end
      if home ~= nil then obj.setPositionSmooth(home, false, true) end
      engineGif.say(color, "A GIF frame stays on its owner's mat.")
    end
    return
  end
  if engineGif.prevDrop ~= nil then return engineGif.prevDrop(color, obj) end
end
engineGif.prevDestroy = onObjectDestroy
function onObjectDestroy(obj)
  local c = engineGif.ownerOf(obj)
  if c ~= nil and engineGif.same(engineGif.frames[c], obj) then
    engineGif.frames[c] = nil
    engineGif.spawning[c] = nil -- (its spawn is over either way)
    -- (a frame gone before its picture arrived: TTS refused the link and its import dialog's X deleted it; the frame
    -- comes back empty rather than with the same link, which would open the dialog again)
    if engineGif.loaded[c] ~= engineGif.spawnId[c] and engineGif.state[c] ~= nil then
      engineGif.state[c] = nil
      engineGif.say(c, "Your GIF couldn't be loaded, so your frame is empty again. Pick another one.")
    end
    engineGif.syncSoon()
  end
  if engineGif.prevDestroy ~= nil then return engineGif.prevDestroy(obj) end
end
engineGif.prevColor = onPlayerChangeColor
function onPlayerChangeColor(color)
  if engineGif.prevColor ~= nil then engineGif.prevColor(color) end
  if engineGif.on then engineGif.syncSoon() end
end
-- the host's switch and rating go in the save beside the table's own (only when not the defaults)
engineGif.prevSave = onSave
function onSave()
  local s = engineGif.prevSave ~= nil and engineGif.prevSave() or "{}"
  if not engineGif.hostOff and engineGif.rating == "pg-13" then return s end
  if type(s) ~= "string" or s:sub(-1) ~= "}" then return s end
  local add = JSON.encode({ off = engineGif.hostOff, rating = engineGif.rating })
  return s:sub(1, -2) .. (s == "{}" and "" or ",") .. '"engineGif":' .. add .. "}"
end
-- on load: the saved switch and rating, and the frames the save kept (then the bridge is asked whether it has a key;
-- with no frames on the table it says so by itself, with its answer to the table's hello)
function engineGif.load()
  local G = engineGif
  local ok, saved = pcall(JSON.decode, Global.script_state or "")
  if ok and type(saved) == "table" and type(saved.engineGif) == "table" then
    G.hostOff = saved.engineGif.off == true
    local r = saved.engineGif.rating
    if r == "g" or r == "pg" or r == "pg-13" then G.rating = r end
  end
  if G.adopt() > 0 then
    for c in pairs(G.frames) do G.redraw(c) end
    engineSend("gif_hello", {})
  end
end
Wait.frames(function()
  local ok, err = pcall(engineGif.load)
  if not ok then print("[MTG] GIF frames: " .. tostring(err)) end
end, 31)
-- ═════════════════════ end of GIF FRAMES ═════════════════════

-- ═════════════════════ REJOIN PROMPT (2026-11-16) ═════════════════════
-- "Last night there were disconnects and people didn't know if they would be able to get back into the table once
-- they rejoined; then the table updated and they were back in" (the user, after the 2026-11-15 group games: Yellow out
-- of the seat 19 s at 22:34 and 15 s at 00:34, White out at 00:27). A player coming back sees, on their own screen
-- (the middle banner, eng_result_<colour>), "Rejoining: the table is updating for you..." with the step it is at, then
-- "You're back in"; if the way back fails, "Couldn't rejoin" and the chat says what to do. Everyone else is told
-- "<colour> is rejoining..." and "<colour> is back." Four ways back, one prompt:
--   tts     their TTS dropped and they are back in their seat (engineSeatCheck): their hand and board are drawn again.
--           A player who connects while a game seat is empty is told the game kept it (onPlayerConnect).
--   relay   the bridge's link to the engine for their seat dropped: the bridge's own chat lines say each step
--           ("<C> lost the engine connection. Reconnecting...", "<C> reconnected to the engine.", "<C> couldn't ..."),
--           then { t = "rejoin", state = "back" } once the engine's board for the seat is in again (bridge.js
--           Seat.backIn). The lines are read as they are sent: tests/test_rejoin_prompt.js runs the bridge's real
--           ones through this table, so a reworded line fails there by name.
--   bridge  the bridge restarted and rejoins the saved game ("The bridge restarted: rejoining the game..."): every
--           human seat of the game, then each seat as above.
--   rewind  a rewind to before their concession or loss brings them back (their status on the board, conceded or lost
--           -> playing): their cards are drawn again; the bridge says "<name> is back in the game." to everyone.
-- The banner is only set (setAttribute on the existing element: no new screen UI), and set again after a rebuild of
-- the screen UI, which would wipe it. HOLD: the least time "Rejoining" stays up before "You're back in": a TTS that
-- rejoined is still loading the table when its seat is back, and the host can't tell when it is done.
engineRejoin = { on = {}, gen = {}, status = {}, away = {},
  HOLD = { tts = 3, relay = 1, bridge = 1, rewind = 1.5 },
  STEPS = { "reconnecting to the engine", "resyncing the game", "redrawing your hand and board" } }
-- colour's banner (only while an engine game has its seat: the element exists for seated colours in engine mode)
function engineRejoin.banner(c, text, color, size)
  local seats = engineGameSeats()
  if seats == nil or not seats[c] or Player[c] == nil or not Player[c].seated then return end
  local id = "eng_result_" .. c
  if engineFxResultTaken ~= nil then engineFxResultTaken(c) end
  engineUI.setValue(id, text)
  engineUI.setAttribute(id, "fontSize", tostring(size))
  engineUI.setAttribute(id, "color", color)
  engineUI.setAttribute(id, "outline", "#101010E0")
  engineUI.setAttribute(id, "active", "true")
end
function engineRejoin.words(r)
  if r.why == "tts" or r.why == "rewind" then return "Rejoining: the table is updating for you...\n" .. engineRejoin.STEPS[3] end
  return "Rejoining: the table is updating for you...\n" .. r.step .. " of 3: " .. engineRejoin.STEPS[r.step]
end
function engineRejoin.others(c, text)
  for _, o in ipairs(getSeatedPlayers()) do if o ~= c then broadcastToColor(text, o, { 1, 0.85, 0.4 }) end end
end
-- colour is on its way back (why: tts, relay, bridge, rewind), at step 1-3; a step never goes back
function engineRejoin.start(c, step, why)
  local seats = engineGameSeats()
  if seats == nil or not seats[c] then return end
  local R = engineRejoin
  local r = R.on[c]
  if r == nil then
    r = { step = step, why = why, at = os.clock() }
    R.on[c] = r
    R.gen[c] = (R.gen[c] or 0) + 1
    engineTableLog(c, "rejoining (" .. why .. ")")
    if Player[c] ~= nil and Player[c].seated then broadcastToColor("[MTG] Rejoining: the table is updating for you...", c, { 1, 0.85, 0.4 }) end
    -- (a rewind is told by the bridge: "<name> is back in the game.")
    if why ~= "rewind" then R.others(c, "[MTG] " .. c .. " is rejoining...") end
  elseif step > r.step then r.step = step end
  R.banner(c, R.words(r), "#FFD27A", 44)
end
-- set again what a rebuilt screen UI wiped (engineRenderPanels builds it hidden, three frames on)
function engineRejoin.reassert()
  local R = engineRejoin
  for c, r in pairs(R.on) do R.banner(c, R.words(r), "#FFD27A", 44) end
end
-- "You're back in": once colour's cards are drawn (no spawn left in flight) and the banner has been up HOLD seconds
function engineRejoin.finishSoon(c)
  local R = engineRejoin
  local r = R.on[c]
  if r == nil or r.finishing then return end
  r.finishing = true
  local gen = R.gen[c]
  local tries = 0
  local function check()
    if R.gen[c] ~= gen or R.on[c] ~= r then return end
    tries = tries + 1
    if next(engineSpawning) ~= nil and tries < 60 then Wait.time(check, 0.25) return end
    R.done(c)
  end
  Wait.time(check, math.max(0.25, (R.HOLD[r.why] or 1) - (os.clock() - r.at)))
end
function engineRejoin.done(c)
  local R = engineRejoin
  local r = R.on[c]
  if r == nil then return end
  R.on[c] = nil
  R.gen[c] = (R.gen[c] or 0) + 1
  local gen = R.gen[c]
  if engineGameSeats() == nil then return end -- (the game ended meanwhile: nothing to be back in)
  engineTableLog(c, string.format("back in (%s), the prompt up %.1f s", r.why, os.clock() - r.at))
  R.banner(c, "You're back in", "#9CFF9C", 64)
  if Player[c] ~= nil and Player[c].seated then broadcastToColor("[MTG] You're back in.", c, { 0.6, 1, 0.6 }) end
  if r.why ~= "rewind" then R.others(c, "[MTG] " .. c .. " is back.") end
  Wait.time(function() if R.gen[c] == gen then engineUI.setAttribute("eng_result_" .. c, "active", "false") end end, 2.5)
end
-- the way back failed: the bridge's chat line says what to do (it goes to everyone)
function engineRejoin.fail(c)
  local R = engineRejoin
  if R.on[c] == nil then return end
  R.on[c] = nil
  R.gen[c] = (R.gen[c] or 0) + 1
  local gen = R.gen[c]
  engineTableLog(c, "rejoin failed")
  R.banner(c, "Couldn't rejoin\nsee the chat for what to do", "#FF8A7A", 44)
  Wait.time(function() if R.gen[c] == gen then engineUI.setAttribute("eng_result_" .. c, "active", "false") end end, 10)
end
-- the bridge's lines and its "rejoin" message (see above)
function engineRejoin.onMessage(m)
  if type(m) ~= "table" or (m.t ~= "chat" and m.t ~= "rejoin") then return end
  local d = m
  if type(m.json) == "string" then
    -- a chat line is decoded again only when it can be one of the lines below (every chat passes here)
    local j = m.json
    if m.t == "chat" and not (j:find("rejoining the game", 1, true) or j:find("the engine connection", 1, true) or j:find("reconnected to the engine", 1, true) or j:find(" couldn't ", 1, true)) then return end
    local ok, x = pcall(engineJsonDecode, j)
    if not ok or type(x) ~= "table" then return end
    d = x
  end
  local R = engineRejoin
  local seats = engineGameSeats()
  if seats == nil then return end
  if m.t == "rejoin" then
    if type(d.color) ~= "string" or not seats[d.color] then return end
    if d.state == "back" then
      R.start(d.color, 3, "relay")
      if R.on[d.color] ~= nil then R.on[d.color].waitTable = true end
      -- (no board may follow: one the same as the last isn't sent again)
      Wait.time(function() R.finishSoon(d.color) end, 2)
    end
    return
  end
  local text = tostring(d.text or "")
  if text == "[MTG] The bridge restarted: rejoining the game..." then
    for c in pairs(seats) do R.start(c, 1, "bridge") end
    return
  end
  for c in pairs(seats) do
    if text == "[MTG] " .. c .. " lost the engine connection. Reconnecting..." then R.start(c, 1, "relay")
    elseif text == "[MTG] " .. c .. " reconnected to the engine." then
      if R.on[c] ~= nil then R.start(c, 2, R.on[c].why) else R.start(c, 2, "relay") end
    elseif text:find("[MTG] " .. c .. " couldn't ", 1, true) == 1 then R.fail(c) end
  end
end
engineRejoin.prevMsg = engineOnMessage
function engineOnMessage(m)
  local ok, err = pcall(engineRejoin.onMessage, m)
  if not ok then print("[MTG] rejoin prompt: " .. tostring(err)) end
  if type(m) == "table" and m.t == "rejoin" then return end
  return engineRejoin.prevMsg(m)
end
-- the rewind way back: a human seat out (conceded or lost) on the last board and playing on this one
engineRejoin.prevRender = engineRender
function engineRender(m)
  local R = engineRejoin
  local back = {}
  if type(m) == "table" and not m.gameOver then
    for _, pl in ipairs(m.players or {}) do
      if pl.color ~= nil and not pl.ai then
        local was = R.status[pl.color]
        if (was == "conceded" or was == "lost") and (pl.status == nil or pl.status == "playing") then back[#back + 1] = pl.color end
        R.status[pl.color] = pl.status or "playing"
      end
    end
  end
  R.prevRender(m)
  for _, c in ipairs(back) do R.start(c, 3, "rewind") end
  for c, r in pairs(R.on) do if r.why == "rewind" or r.waitTable then R.finishSoon(c) end end
  if next(R.on) ~= nil then Wait.frames(function() pcall(R.reassert) end, 5) end
end
-- a new game starts from nobody out
engineRejoin.prevClear = engineClear
function engineClear(...)
  engineRejoin.status, engineRejoin.on = {}, {}
  engineCheckedAt = nil -- (turn numbers repeat in the next game: its turn-start check must run)
  return engineRejoin.prevClear(...)
end
-- the TTS way back (engineSeatCheck draws the seat again; this tells the player and the table)
engineRejoin.prevSeatCheck = engineSeatCheck
function engineSeatCheck()
  local R = engineRejoin
  local was = engineSeatWatch.seated
  R.prevSeatCheck()
  local now, seats = engineSeatWatch.seated, engineGameSeats()
  if was == nil or now == nil or seats == nil then return end
  for c in pairs(seats) do
    if was[c] and not now[c] then R.away[c] = os.clock()
    elseif now[c] and not was[c] then
      if R.away[c] ~= nil then engineTableLog(c, string.format("was out of the seat %.1f s", os.clock() - R.away[c])) end
      R.away[c] = nil
      R.start(c, 3, "tts")
      R.finishSoon(c)
      -- (engineSeatBack built the screen UI again: the banner goes back on once it is up)
      Wait.frames(function() pcall(R.reassert) end, 6)
    end
  end
end
-- someone connects while a game seat is empty: the game kept it (they may come back as a spectator, or seated)
engineRejoin.prevConnect = onPlayerConnect
function onPlayerConnect(player)
  local ok, err = pcall(function()
    local seats = engineGameSeats()
    if seats == nil or player == nil then return end
    local empty = {}
    for c in pairs(seats) do if Player[c] == nil or not Player[c].seated then empty[#empty + 1] = c end end
    table.sort(empty)
    if seats[player.color] then
      player.broadcast("[MTG] Rejoining: the table is updating for you... Your seat and cards were kept.", { 1, 0.85, 0.4 })
    elseif #empty > 0 then
      player.broadcast("[MTG] A game is running. If you were playing, sit at your colour (" .. table.concat(empty, ", ") .. ") to rejoin: the game kept your seat and cards, and the table is drawn again for you.", { 1, 0.85, 0.4 })
    end
  end)
  if not ok then print("[MTG] rejoin prompt: " .. tostring(err)) end
  if engineRejoin.prevConnect ~= nil then return engineRejoin.prevConnect(player) end
end
-- ═════════════════════ end of REJOIN PROMPT ═════════════════════

-- ═════════════════════ COMPANION UPDATE NOTE ═════════════════════
-- The bridge's "companionNote" { text, lines }: the MTG Companion has a release waiting (bridge.js companionNote, sent
-- only between games). Only the host is told, seated or not (a Grey host too: a Player's own broadcast reaches them
-- wherever they are); the release's lines follow in their chat only. No host found: nobody is told.
engineCompanion = { prevMsg = engineOnMessage }
function engineCompanion.onMessage(m)
  local d = m
  if type(m.json) == "string" then
    local ok, x = pcall(engineJsonDecode, m.json)
    if not ok or type(x) ~= "table" then ok, x = pcall(JSON.decode, m.json) end
    if not ok or type(x) ~= "table" then return end
    d = x
  end
  if type(d.text) ~= "string" or d.text == "" then return end
  for _, p in ipairs(Player.getPlayers() or {}) do
    if p.host then
      p.broadcast(d.text, { 1, 0.85, 0.4 })
      for _, l in ipairs(type(d.lines) == "table" and d.lines or {}) do
        if type(l) == "string" then p.print("  - " .. l, { 0.85, 0.85, 0.85 }) end
      end
      return
    end
  end
end
function engineOnMessage(m)
  if type(m) == "table" and m.t == "companionNote" then
    local ok, err = pcall(engineCompanion.onMessage, m)
    if not ok then print("[MTG] companion note: " .. tostring(err)) end
    return
  end
  return engineCompanion.prevMsg(m)
end
-- ═════════════════════ end of COMPANION UPDATE NOTE ═════════════════════

-- ═════════════════════ SAVED GAMES: EXACT REPLAY (docs/exact-replay-spec.md 4.2-4.5, package C) ═════════════════════
-- A game a crash ended can be continued exactly: the bridge offers it ("saveOffer") and every seated player of the saved
-- game votes in the rewind vote's pop-up (eng_vote_<colour>, borrowed: between games no rewind or clock vote holds it):
--   a save colour still to vote: "Continue the saved game from turn N?", the seats and when it was saved, who it waits
--   for, and Continue / New game (each a "saveVote" { color, id, accept, seated }); one that voted: the same words, no buttons;
--   any other seated colour: one line, "A saved game can be continued: the players vote."; saveOffer { none = true }
--   shuts it everywhere. Drawn only when what it shows changed (engineSaves.sig).
-- The replay itself ("replay" { state = starting | progress | done | refused }) is a banner on every seated player's
-- screen, the middle one the rejoin prompt uses (eng_result_<colour>): "Restoring the saved game... turn 7 (812/2210)",
-- "Restored: turn 15" (3 s), or the bridge's refusal text (15 s; the bridge has said it in the chat too).
-- "started" with replay: a jump, not a new game (engineStarted: no effects for the next board; and the offer is over).
-- The host's chat: "mtg saves", "mtg saves continue", "mtg saves discard", "mtg saves retry <id>" go to the bridge as
-- "saves" { color, text } (text "", "continue", "discard", "retry <id>"). The hello and each saveVote carry the seated
-- colours (seated): a save colour nobody sits in doesn't hold the vote.
engineSaves = { offer = nil, sig = nil, shown = false, draws = 0, voted = {}, banner = nil, gen = 0, replay = nil,
  ASK = "A saved game can be continued: the players vote.", HOLD = { progress = 60, done = 3, refused = 15 } }
-- the seated colours with screen UI (engineRenderPanels builds the pop-up and the banner for them)
function engineSaves.seated()
  local out = {}
  for _, c in ipairs(getSeatedPlayers()) do if data[c] then out[#out + 1] = c end end
  return out
end
function engineSaves.seatOf(o, c)
  for _, s in ipairs(o.seats or {}) do if s.color == c then return s end end
  return nil
end
function engineSaves.waits(o, c)
  for _, w in ipairs(o.waiting or {}) do if w == c then return true end end
  return false
end
-- seconds since 1970 of an ISO time in UTC ("2026-12-13T21:40:10Z"), nil if it isn't one
function engineSaves.epoch(iso)
  local y, mo, d, h, mi, s = tostring(iso or ""):match("^(%d%d%d%d)%-(%d%d)%-(%d%d)T(%d%d):(%d%d):?(%d*)")
  if y == nil then return nil end
  y, mo, d = tonumber(y), tonumber(mo), tonumber(d)
  if mo <= 2 then y = y - 1 end
  local era = math.floor(y / 400)
  local yoe = y - era * 400
  local doy = math.floor((153 * ((mo + 9) % 12) + 2) / 5) + d - 1
  local days = era * 146097 + yoe * 365 + math.floor(yoe / 4) - math.floor(yoe / 100) + doy - 719468
  return days * 86400 + tonumber(h) * 3600 + tonumber(mi) * 60 + (tonumber(s) or 0)
end
-- "saved 12 min ago" (now: os.time(), seconds since 1970); two days old or more, or ahead of the clock: the date in UTC;
-- not an ISO time: ""
function engineSaves.when(iso, now)
  local t = engineSaves.epoch(iso)
  if t == nil then return "" end
  local ago = (now or os.time()) - t
  if ago >= -120 and ago < 90 then return "saved just now" end
  if ago >= 0 and ago < 3600 then return "saved " .. math.floor(ago / 60 + 0.5) .. " min ago" end
  if ago >= 0 and ago < 48 * 3600 then
    local hrs = math.floor(ago / 3600 + 0.5)
    return "saved " .. hrs .. (hrs == 1 and " hour ago" or " hours ago")
  end
  return "saved " .. iso:sub(1, 10) .. " " .. iso:sub(12, 16) .. " UTC"
end
-- the pop-up's words for colour c
function engineSaves.words(o, c)
  local S = engineSaves
  if S.seatOf(o, c) == nil then return S.ASK end
  local names, wait = {}, {}
  for _, s in ipairs(o.seats or {}) do names[#names + 1] = tostring(s.name or s.color) end
  -- (never yourself: your own buttons are your part)
  for _, w in ipairs(o.waiting or {}) do
    if w ~= c then
      local s = S.seatOf(o, w)
      wait[#wait + 1] = tostring(s ~= nil and s.name or w)
    end
  end
  local when = S.when(o.savedAt)
  return "Continue the saved game from turn " .. tostring(o.turn or "?") .. "?\n" .. table.concat(names, ", ")
    .. (when ~= "" and (" - " .. when) or "")
    .. (o.note ~= nil and ("\n" .. tostring(o.note)) or "")
    .. (#wait > 0 and ("\nWaiting for " .. table.concat(wait, ", ") .. "...") or "")
end
-- the pop-up as the offer is now, on every seated player's screen (only when that changed)
function engineSaves.draw()
  local S = engineSaves
  local o = S.offer
  -- (not built yet: between games on a table just loaded nothing has built the screen UI. Once it is up,
  -- engineRewindRedraw draws this)
  if not panelReadyForPopup() then
    if o ~= nil then engineRenderPanels("none") end
    return
  end
  local seated = S.seated()
  if o == nil then
    S.sig = nil
    if not S.shown then return end
    S.shown = false
    S.draws = S.draws + 1
    for _, c in ipairs(seated) do
      setAttr("eng_voteyes_" .. c, "active", "false")
      setAttr("eng_voteno_" .. c, "active", "false")
      setAttr("eng_vote_" .. c, "active", "false")
    end
    -- (a game under way: its rewind or clock vote has the pop-up back)
    if lastTable ~= nil and not lastTable.gameOver and engineRewindRedraw ~= nil then engineRewindRedraw() end
    return
  end
  local parts = { table.concat(seated, ","), tostring(o.id), tostring(o.turn), tostring(o.savedAt), tostring(o.note),
    table.concat(o.waiting or {}, ",") }
  for _, s in ipairs(o.seats or {}) do parts[#parts + 1] = tostring(s.color) .. "=" .. tostring(s.name) end
  for _, c in ipairs(seated) do if S.voted[c] then parts[#parts + 1] = "voted " .. c end end
  local sig = table.concat(parts, ";")
  if sig == S.sig then return end
  S.sig, S.shown = sig, true
  S.draws = S.draws + 1
  for _, c in ipairs(seated) do
    local mine = S.seatOf(o, c) ~= nil and S.waits(o, c) and not S.voted[c]
    setAttr("eng_vote_" .. c, "active", "true")
    setAttr("eng_votego_" .. c, "active", "false")
    setText("eng_votetext_" .. c, S.words(o, c))
    if mine then
      setText("eng_voteyes_" .. c, "Continue")
      setText("eng_voteno_" .. c, "New game")
    end
    setAttr("eng_voteyes_" .. c, "active", mine and "true" or "false")
    setAttr("eng_voteno_" .. c, "active", mine and "true" or "false")
  end
end
-- the banner (eng_result_<colour>) on every seated player's screen; hold: seconds before it goes
function engineSaves.show(text, color, size, hold)
  local S = engineSaves
  S.gen = S.gen + 1
  local gen = S.gen
  S.banner = { text = text, color = color, size = size }
  S.paint()
  Wait.time(function() if S.gen == gen then S.hide() end end, hold)
end
function engineSaves.paint()
  local b = engineSaves.banner
  if b == nil then return end
  if not panelReadyForPopup() then engineRenderPanels("none") return end -- (set once it is built, engineRewindRedraw)
  for _, c in ipairs(engineSaves.seated()) do
    local id = "eng_result_" .. c
    if engineFxResultTaken ~= nil then engineFxResultTaken(c) end -- (a result's pending hide leaves it alone)
    engineUI.setValue(id, b.text)
    engineUI.setAttribute(id, "fontSize", tostring(b.size))
    engineUI.setAttribute(id, "color", b.color)
    engineUI.setAttribute(id, "outline", "#101010E0")
    engineUI.setAttribute(id, "active", "true")
  end
end
function engineSaves.hide()
  engineSaves.banner = nil
  for _, c in ipairs(engineSaves.seated()) do engineUI.setAttribute("eng_result_" .. c, "active", "false") end
end
-- the bridge's "replay": the replay's progress, its end, or the refusal (docs/exact-replay-spec.md 4.3.6, 4.5)
function engineSaves.onReplay(d)
  local S = engineSaves
  local st = d.state
  if st == "starting" or st == "progress" then
    S.offer, S.voted = nil, {} -- (the vote is over)
    S.draw()
  end
  S.replay = st
  if st == "starting" then S.show("Restoring the saved game..." .. (d.turn ~= nil and (" turn " .. tostring(d.turn)) or ""), "#FFD27A", 44, S.HOLD.progress)
  elseif st == "progress" then
    S.show("Restoring the saved game... turn " .. tostring(d.turn or "?") .. " (" .. tostring(d.step or 0) .. "/" .. tostring(d.total or "?") .. ")", "#FFD27A", 44, S.HOLD.progress)
  elseif st == "done" then S.show("Restored: turn " .. tostring(d.turn or "?"), "#9CFF9C", 64, S.HOLD.done)
  elseif st == "refused" then S.show(tostring(d.text or "The saved game could not be continued."), "#FF8A7A", 28, S.HOLD.refused) end
end
-- "started": the offer is over; with replay, the banner says so until the bridge's progress comes
-- (only a replay's "started" ends the offer: the bridge sends "started" again for a game that is over when a reloaded
-- table says hello, just after the offer it sends again, and the offer stays open; a new game's Start ends it with
-- saveOffer none first)
function engineSaves.onStarted(m)
  local S = engineSaves
  if m.replay ~= true then return end
  S.offer, S.voted = nil, {}
  S.draw()
  if m.replay == true and S.replay ~= "starting" and S.replay ~= "progress" then S.onReplay({ state = "starting" }) end
end
function engineSaves.onMessage(m)
  local S = engineSaves
  local d = m
  if type(m.json) == "string" then
    local ok, x = pcall(engineJsonDecode, m.json)
    if not ok or type(x) ~= "table" then ok, x = pcall(JSON.decode, m.json) end
    if not ok or type(x) ~= "table" then print("[MTG] " .. tostring(m.t) .. ": the bridge's message could not be read") return end
    d = x
  end
  if m.t == "replay" then return S.onReplay(d) end
  -- (each offer the bridge sends is the vote as it is: a colour's own press only hides its buttons until then)
  S.voted = {}
  if d.none == true or d.id == nil then S.offer = nil else S.offer = d end
  S.draw()
end
engineSaves.prevMsg = engineOnMessage
function engineOnMessage(m)
  if type(m) == "table" and (m.t == "saveOffer" or m.t == "replay") then
    local ok, err = pcall(engineSaves.onMessage, m)
    if not ok then print("[MTG] saved game: " .. tostring(err)) end
    return
  end
  return engineSaves.prevMsg(m)
end
-- Continue / New game: the offer's, for a save colour still to vote; any other press is the rewind vote's
engineSaves.prevVote = onMtgVote
function onMtgVote(player, value, id)
  local S = engineSaves
  local o, c = S.offer, player.color
  local between = lastTable == nil or lastTable.gameOver -- (an offer is only ever open between games: in one, the pop-up is the rewind's)
  if between and o ~= nil and S.seatOf(o, c) ~= nil and S.waits(o, c) and not S.voted[c] and (id == "eng_voteyes_" .. c or id == "eng_voteno_" .. c) then
    S.voted[c] = true
    engineSend("saveVote", { color = c, id = o.id, accept = id == "eng_voteyes_" .. c, seated = getSeatedPlayers() })
    S.draw()
    return
  end
  -- (between games the pop-up is the offer's: no rewind vote to send to)
  if o ~= nil and between then return end
  return S.prevVote(player, value, id)
end
-- a player sitting down between games builds no screen UI: while the offer or the banner is up, it is built for them
engineSaves.prevColor = onPlayerChangeColor
function onPlayerChangeColor(color)
  if engineSaves.offer ~= nil or engineSaves.banner ~= nil then
    Wait.frames(function() enginePcallLog("saved game", engineRenderPanels, "none") end, 3)
  end
  return engineSaves.prevColor(color)
end
-- the rewind UI drawn hides the pop-up the offer borrows: drawn again after it (only while an offer is open)
engineSaves.prevRewind = engineRewindUpdate
function engineRewindUpdate(r, gameOver)
  engineSaves.prevRewind(r, gameOver)
  if engineSaves.offer ~= nil then
    engineSaves.sig = nil
    enginePcallLog("saved game", engineSaves.draw)
  end
end
-- a rebuilt screen UI starts with the banner hidden: set again
engineSaves.prevRedraw = engineRewindRedraw
function engineRewindRedraw()
  engineSaves.prevRedraw()
  enginePcallLog("saved game", engineSaves.paint)
end
-- the host's chat: the bridge reads and answers it (engineChat, tools/make-engine-copy.js)
-- (and "mtg continue", the vote typed, anyone's: the bridge's chat line about an offer names it, and counts it as the
-- typer's colour's Continue; "mtg discard", the host's, as "mtg saves discard"; docs/exact-replay-spec.md 4.2)
function engineSavesChat(cmd, text, pl, isHost)
  if cmd == "continue" then
    engineSend("saves", { color = pl.color, text = "continue" })
    return true
  end
  if cmd == "discard" then cmd, text = "saves", "discard" end
  if cmd ~= "saves" then return false end
  if not isHost then
    pl.broadcast("[MTG] Only the host can list or discard saved games (each player of a saved game votes on its pop-up, or types  mtg continue ).", { 1, 0.65, 0.2 })
    return true
  end
  local rest = tostring(text or ""):gsub("^%s+", ""):gsub("%s+$", "")
  -- (text: "", "continue", "discard" or "retry <id>", the id as typed; the bridge reads it)
  engineSend("saves", { color = pl.color, text = rest })
  return true
end
-- ═════════════════════ end of SAVED GAMES ═════════════════════

-- This script's version, set in the save by tools/patch-save.js; the bridge compares it with the last deploy
function engineStamp() return "dev" end
