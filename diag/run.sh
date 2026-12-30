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
front(){ echo "FRONT $1: $(osascript -e 'tell application "System Events" to name of first process whose frontmost is true')"; }
last(){ grep "DIAG.*$1 {" out/app.log | tail -1 | sed "s/.*$1 //"; }
T="/Library/Application Support/com.apple.TCC/TCC.db"
tcc(){ sudo sqlite3 "$T" "select service,client,auth_value from access where client like '%ytimesy%'"; }
sleep 14
for n in 1 2; do
  sleep 6; shot $n-open; front open; P=$(last place); S=$(last settings)
  X=$(python3 -c 'import json,sys;p=json.loads(sys.argv[1]);s=json.loads(sys.argv[2]);print(p["x"]+100,p["y"]+75,s["x"]+s["width"]*0.65,s["y"]+190)' "$P" "$S") || break
  /tmp/mouse $X & sleep 1.0; shot $n-dragging; wait $!; sleep 3; shot $n-dropped; front dropped; tcc
  # Nobody knows this Mac's password: cancel its sheet, and allow the helper as the password would.
  osascript -e 'tell application "System Events" to key code 53'; sleep 1
  s=$([ $n = 1 ] && echo kTCCServiceAccessibility || echo kTCCServiceScreenCapture)
  sudo sqlite3 "$T" "update access set auth_value=2 where client='com.ytimesy.computer-tools' and service='$s'"; tcc; sudo killall tccd
  for i in 1 2 3 4 5 6 7 8; do sleep 0.7; grep -c "step .* allowed" out/app.log | grep -q "^$n$" && break; done; shot $n-allowed
done
sleep 6; shot end; front end; cat out/app.log
