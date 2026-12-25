#!/bin/bash
# Runs the journeys on the connected Android emulator against an installed
# build of the app: e2e/android.sh <app.apk>. OUT is where screenshots go.
set -euo pipefail
cd "$(dirname "$0")/.."
APK=$1
OUT=${OUT:-/tmp/ytimesy-mobile-shots}
mkdir -p "$OUT"

node mock-server/server.mjs > "$OUT/mock.log" 2>&1 &
trap 'kill %1 2>/dev/null; adb logcat -d > "$OUT/logcat.txt" 2>/dev/null; adb logcat -b crash -d > "$OUT/crash.txt" 2>/dev/null || true' EXIT

# The whole run fits, so a crash early in it is still there at the end.
adb logcat -G 64M
adb install -r "$APK"
# The browser's own welcome pages are not ours to test.
adb shell "echo 'chrome --disable-fre --no-first-run --no-default-browser-check' > /data/local/tmp/chrome-command-line"
adb shell am set-debug-app --persistent com.android.chrome
adb shell settings put global hide_error_dialogs 1

PACKAGE=com.ytimesy.app SHOTS="$OUT" PHONE_HARNESS_PLATFORM=android \
	phone-harness < e2e/journeys.py | tee "$OUT/journeys.log"
grep -q "^all passed" "$OUT/journeys.log"
