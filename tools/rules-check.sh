#!/bin/bash
# Runs the Commander rules checklist (bridge/rules-check.js) on a freshly restarted Forge room.
#   bash tools/rules-check.sh [game]      tax (the default), cmddmg, keywords, rewind, concede, exile, library, fix, sac,
#                                         costcancel, eminence, filter, dungeon ...: the --game names in bridge/rules-check.js
GAME="${1:-tax}"
cd "$(dirname "$0")/.."
docker compose -f stack/compose.yml restart forge-room >/dev/null 2>&1
sleep 20
cd bridge && timeout 1500 node rules-check.js --game "$GAME" > "../tmp/rules-$GAME.out" 2>&1
rc=$?
tail -12 "../tmp/rules-$GAME.out"
exit $rc
