#!/bin/sh
# Runs the iOS journeys on the booted simulator, which needs Expo Go. Starts
# its own mock server (8797) and Metro (8091), with nobody signed in.
#   e2e/ios.sh [test2SendAndReadTheReply ...]
set -eu
cd "$(dirname "$0")/.."
OUT="${OUT:-${TMPDIR:-/tmp}/ytimesy-mobile-ios}"
mkdir -p "$OUT"
node mock-server/server.mjs --port 8797 >"$OUT/mock.log" 2>&1 &
MOCK=$!
EXPO_PUBLIC_YTIMESY_URL=http://127.0.0.1:8797 EXPO_PUBLIC_YTIMESY_SESSION= CI=1 \
	EXPO_PUBLIC_YTIMESY_PUSH_TOKEN="ExponentPushToken[journeys-phone]" \
	node node_modules/expo/bin/cli start --port 8091 --offline >"$OUT/metro.log" 2>&1 &
METRO=$!
trap 'kill $MOCK $METRO 2>/dev/null' EXIT
(cd e2e/ios && xcodegen generate --quiet)
until curl -sf http://127.0.0.1:8091/status >/dev/null; do sleep 1; done
# Built once before the first journey, so none waits on the bundler.
curl -sf -o /dev/null "http://127.0.0.1:8091/node_modules/expo-router/entry.bundle?platform=ios&dev=true&hot=false&transform.engine=hermes&transform.routerRoot=src%2Fapp"
# Expo Go has no Lock Screen box: mobile-ios.yml looks at that one.
ONLY="-skip-testing:Journeys/LockScreen"
for name in "$@"; do ONLY="$ONLY -only-testing:Journeys/Journeys/$name"; done
rm -rf "$OUT/result.xcresult"
UDID=$(xcrun simctl list devices booted | grep -oE '[0-9A-F-]{36}' | head -1)
# shellcheck disable=SC2086
xcodebuild test -quiet -project e2e/ios/Journeys.xcodeproj -scheme Journeys \
	-destination "id=$UDID" -derivedDataPath "$OUT/build" \
	-resultBundlePath "$OUT/result.xcresult" $ONLY
