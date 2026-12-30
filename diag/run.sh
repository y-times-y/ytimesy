set -x
W=$GITHUB_WORKSPACE; mkdir -p $W/out; cd $W
swiftc -O diag/mouse.swift -o /tmp/mouse
# A throwaway GitHub Mac whose password nobody knows: let its own settings change without the sheet.
for r in system.preferences system.preferences.security system.preferences.accessibility; do sudo security authorizationdb write $r allow; done
node_modules/.bin/esbuild diag/main.ts --bundle --platform=node --format=cjs --external:electron --outfile=packages/desktop/dist/diag.cjs --tsconfig=tsconfig.json --banner:js="$(printf '')" || exit 1
printf '{"name":"diag","version":"1.0.0","main":"diag.cjs"}' > packages/desktop/dist/package.json
mkdir -p packages/desktop/dist/dist; cp packages/desktop/dist/tray.png packages/desktop/dist/dist/
packages/desktop/node_modules/.bin/electron packages/desktop/dist > out/app.log 2>&1 &
shot(){ screencapture -x out/$1.png; }
rows(){ osascript -e 'tell application "System Events" to tell process "System Settings" to get {role, description, value, position} of (entire contents of window 1 whose role is "AXCheckBox")' 2>&1 | cut -c1-600; }
place(){ grep "DIAG.*place" out/app.log | tail -1 | sed 's/.*place //'; }
for n in 1 2; do
  sleep 9; shot $n-open; P=$(place); echo "guide $P"
  X=$(echo $P | python3 -c 'import json,sys;d=json.load(sys.stdin);print(d["x"]+100,d["y"]+75,d["x"]+80,d["y"]-150)') || break
  /tmp/mouse $X & sleep 1.3; shot $n-dragging; wait $!; sleep 3; shot $n-dropped; rows
  # The password sheet, when macOS asks.
  osascript -e 'tell application "System Events" to keystroke "diagpass"' -e 'tell application "System Events" to key code 36'; sleep 3; shot $n-auth; rows
  osascript -e 'tell application "System Events" to tell process "System Settings" to entire contents of window 1' > out/$n-ax.txt 2>&1
  sleep 6; shot $n-after; cat out/app.log | tail -12
done
sleep 8; shot end; cat out/app.log
sudo sqlite3 "/Library/Application Support/com.apple.TCC/TCC.db" "select service,client,auth_value from access where client like '%ytimesy%'"
