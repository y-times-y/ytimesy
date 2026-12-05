#!/bin/zsh
# usage: run-app.sh <work> <port> <origin> <modelUrl> [extra env KEY=VAL ...]
work=$1; port=$2; origin=$3; model=$4; shift 4
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
env HOME=$work/home YTIMESY_DEV_HIDE_WINDOW=1 YTIMESY_LOCAL_MODEL_BASE_URL=$model YTIMESY_LOCAL_FIRST='*' YTIMESY_DEV_AUTO_RECOVERY_FILE=$work/recovery.txt YTIMESY_DEV_AUTO_CONFIRM=1 "$@" \
 $ROOT/packages/desktop/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron $ROOT/packages/desktop --app-url=$origin --user-data-dir=$work/profile --remote-debugging-port=$port --use-mock-keychain > $work/app.log 2>&1 &
echo $!
