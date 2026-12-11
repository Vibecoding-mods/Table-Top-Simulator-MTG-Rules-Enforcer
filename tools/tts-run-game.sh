#!/usr/bin/env bash
# One automated test game on the engine table: reset, deal a test deck to White, mtg ready, mtg start ai N,
# bug-hunting autoplay, then reset and clean up.   tools/tts-run-game.sh <presetDeckId> [stopTurn] [aiCount]
cd "$(dirname "$0")/.."
DECK=${1:-neheb_minotaur_commander}; STOP=${2:-14}; AI=${3:-1}
X=tools/tts-exec.sh
[ -f tmp/spawn-$DECK.lua ] || node tools/make-test-deck-lua.js $DECK tmp/spawn-$DECK.lua >/dev/null
# (the safety net: stop before a reset and a spawn if the player has a deck or cards of their own on the table)
clear=$($X tools/tts-white-clear.lua)
echo "$clear" | grep -q '"clear"' || { echo "STOP: the table is not clear: $clear"; exit 1; }
# (the expected library/hand count comes from the deck being spawned: its card ids less the 7 dealt)
cards=$(node -e 'const m=require("fs").readFileSync(process.argv[1],"utf8").match(/"DeckIDs":\[([^\]]*)\]/);console.log(m&&m[1]?m[1].split(",").length:0)' tmp/spawn-$DECK.lua)
[ "$cards" -gt 7 ] 2>/dev/null || { echo "STOP: cannot read the card count from tmp/spawn-$DECK.lua"; exit 1; }
WANT="$((cards - 7))/7"
echo 'return tostring(engineChat("mtg reset", Player.White))' | $X >/dev/null; sleep 6
$X tools/tts-cleanup-test.lua >/dev/null; sleep 2
$X tmp/spawn-$DECK.lua >/dev/null
ready=0
for i in $(seq 1 15); do
  sleep 2
  v=$(echo 'local d = getDeckFromZone(data.White.libraryZone) return (d and d.getQuantity() or 0) .. "/" .. #(Player.White.getHandObjects() or {})' | $X)
  echo "$v" | grep -q "\"$WANT\"" && { ready=1; break; }
done
echo "deck/hand: $v (wanted $WANT)"
[ $ready = 1 ] || { echo "STOP: the deck never reached $WANT: no game started"; $X tools/tts-cleanup-test.lua >/dev/null; exit 1; }
echo 'engineSendDecks({ "White" }, "White") return "ok"' | $X | grep -o 'White[^"]*ready[^"\]*' | head -1
sleep 2
echo "return tostring(engineChat(\"mtg start ai $AI\", Player.White))" | $X >/dev/null; sleep 9
node tools/tts-autoplay2.js $STOP 700
echo 'return tostring(engineChat("mtg reset", Player.White))' | $X >/dev/null; sleep 6
$X tools/tts-cleanup-test.lua >/dev/null
