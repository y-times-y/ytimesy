#!/bin/bash
# The small updates the app_update journey sends, exported from copies of this
# app's code: one that works, one that fails before its first screen, and one
# that fails just after it. e2e/make-updates.sh <folder>
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=$1
LAYOUT=src/app/_layout.tsx
HOME_SCREEN=$(grep -rl "What should we build?" src)
KEPT=$(mktemp -d)
cp "$LAYOUT" "$KEPT/layout"
cp "$HOME_SCREEN" "$KEPT/home"
restore() { cp "$KEPT/layout" "$LAYOUT"; cp "$KEPT/home" "$HOME_SCREEN"; }
trap restore EXIT

make() {
	pnpm exec expo export --platform android --output-dir "$OUT/$1"
	restore
}
sed -i.bak "s/What should we build?/What should we ship?/" "$HOME_SCREEN"; rm -f "$HOME_SCREEN.bak"
make good
echo 'throw new Error("A broken update: before the first screen");' >> "$LAYOUT"
make early
echo 'setTimeout(() => { throw new Error("A broken update: after the first screen"); }, 2_500);' >> "$LAYOUT"
make late
