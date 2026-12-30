#!/bin/sh
# Builds "ytimesy Computer Tools.app": the macOS helper the desktop app starts
# for opt-in computer use (docs/computer-use-review.md). macOS only.
#
#   ./build.sh                       ad-hoc signed, for local tests
#   CODE_SIGN_IDENTITY="Developer ID Application: ..." ./build.sh
#                                     signed with hardened runtime (the release build)
#   UNIVERSAL=0 ./build.sh           this Mac's architecture only (faster)
set -eu

cd "$(dirname "$0")"
out="$PWD/build"
app="$out/ytimesy Computer Tools.app"
exe="ytimesy-computer-tools"
rm -rf "$app"
mkdir -p "$app/Contents/MacOS"
cp Info.plist "$app/Contents/Info.plist"
# The upstream MIT notice travels with the helper (it must be included in copies).
mkdir -p "$app/Contents/Resources"
cp LICENSE NOTICE.md "$app/Contents/Resources/"
# Its row in System Settings has ytimesy's icon, as the tile people drag there does.
iconset="$out/icon.iconset"
rm -rf "$iconset"
mkdir -p "$iconset"
for size in 16 32 128 256; do
	/usr/bin/sips -z $size $size ../../../public/brand/github-avatar.png --out "$iconset/icon_${size}x${size}.png" >/dev/null
	/usr/bin/sips -z $((size * 2)) $((size * 2)) ../../../public/brand/github-avatar.png --out "$iconset/icon_${size}x${size}@2x.png" >/dev/null
done
/usr/bin/iconutil -c icns "$iconset" -o "$app/Contents/Resources/icon.icns"
rm -rf "$iconset"

build_one() {
	goarch="$1"
	target="$2"
	if [ "$goarch" = arm64 ]; then clang_arch=arm64; else clang_arch=x86_64; fi
	GOOS=darwin GOARCH="$goarch" CGO_ENABLED=1 \
		CGO_CFLAGS="-arch $clang_arch" CGO_LDFLAGS="-arch $clang_arch" \
		go build -trimpath -o "$target" .
}

if [ "${UNIVERSAL:-1}" = 1 ]; then
	build_one arm64 "$out/$exe-arm64"
	build_one amd64 "$out/$exe-amd64"
	/usr/bin/lipo -create "$out/$exe-arm64" "$out/$exe-amd64" -output "$app/Contents/MacOS/$exe"
	rm -f "$out/$exe-arm64" "$out/$exe-amd64"
else
	go build -trimpath -o "$app/Contents/MacOS/$exe" .
fi

if [ -n "${CODE_SIGN_IDENTITY:-}" ]; then
	/usr/bin/codesign --force --options runtime --timestamp --sign "$CODE_SIGN_IDENTITY" "$app"
else
	/usr/bin/codesign --force --sign - "$app"
fi
/usr/bin/codesign --verify --strict "$app"
echo "$app"
