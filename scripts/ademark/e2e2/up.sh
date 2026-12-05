#!/bin/zsh
# usage: up.sh <outdir> <stackport> <appport> <chromeport> <flags for stack.ts...>
# Starts a fresh stack (own throwaway DB), sets up an app profile, starts the app (hidden) and a headless Chrome signed in.
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
cd $ROOT
out=$1; sport=$2; aport=$3; cport=$4; shift 4
export ADEMARK_APP=$ROOT/packages/desktop/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron ADEMARK_APP_DIR=$ROOT/packages/desktop
rm -rf $out; mkdir -p $out
(node --import tsx scripts/ademark/stack.ts --out $out --port $sport "$@" > $out/stack.log 2>&1 &)
for i in $(seq 1 80); do grep -q READY $out/stack.log && break; sleep 3; done
tail -1 $out/stack.log
node --import tsx scripts/ademark/e2e2/setup-app.ts --out $out --work $out/app --port $aport 2>&1 | tail -1
M=$(node -e "console.log(JSON.parse(require('fs').readFileSync('$out/stack.json')).modelUrl)")
$ROOT/scripts/ademark/e2e2/run-app.sh $out/app $aport http://127.0.0.1:$sport $M > $out/app.pid
mkdir -p $out/chrome
nohup "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --user-data-dir=$out/chrome --remote-debugging-port=$cport --no-first-run --window-size=1280,900 about:blank > $out/chrome.log 2>&1 &
echo $! > $out/chrome.pid
sleep 6
node --import tsx scripts/ademark/e2e/signin.ts $cport $out/stack.json
echo UP
