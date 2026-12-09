#!/bin/sh
# Builds "ytimesy-browser-tools": the helper the desktop app starts for a local
# chat's turn to drive the built-in browser (docs/browser-tools-review.md).
# Output: build/ytimesy-browser-tools, build/LICENSE, build/NOTICE.md. macOS only
# (the code is portable, but only a macOS build is shipped).
#
#   ./build.sh                       ad-hoc signed, for local tests
#   CODE_SIGN_IDENTITY="Developer ID Application: ..." ./build.sh
#                                     signed with hardened runtime (the release build)
#   UNIVERSAL=0 ./build.sh           this Mac's architecture only (faster)
set -eu

cd "$(dirname "$0")"
out="$PWD/build"
exe="ytimesy-browser-tools"
rm -rf "$out"
mkdir -p "$out"
# The upstream MIT notice travels with the helper (it must be included in copies).
cp LICENSE NOTICE.md "$out/"

build_one() {
	CGO_ENABLED=0 GOOS=darwin GOARCH="$1" go build -trimpath -ldflags="-s -w" -o "$2" ./cmd/ytimesy-browser-tools
}

if [ "${UNIVERSAL:-1}" = 1 ]; then
	build_one arm64 "$out/$exe-arm64"
	build_one amd64 "$out/$exe-amd64"
	/usr/bin/lipo -create "$out/$exe-arm64" "$out/$exe-amd64" -output "$out/$exe"
	rm -f "$out/$exe-arm64" "$out/$exe-amd64"
else
	CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o "$out/$exe" ./cmd/ytimesy-browser-tools
fi

if [ -n "${CODE_SIGN_IDENTITY:-}" ]; then
	/usr/bin/codesign --force --options runtime --timestamp --sign "$CODE_SIGN_IDENTITY" "$out/$exe"
else
	/usr/bin/codesign --force --sign - "$out/$exe"
fi
/usr/bin/codesign --verify --strict "$out/$exe"
echo "$out/$exe"
