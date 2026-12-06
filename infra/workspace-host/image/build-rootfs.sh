#!/bin/bash
# Builds the Firecracker guest artifacts on a Linux x86_64 machine with Docker, root, e2fsprogs and zstd:
#
#   sudo infra/workspace-host/image/build-rootfs.sh [OUT_DIR]     (default ./fc-build)
#
# 1. the base workspace image (../Dockerfile) and the guest layer (Dockerfile.guest: guestd, its init, socat),
# 2. docker export -> a directory tree -> an 8 GiB sparse ext4 image (mkfs.ext4 -d; ownership kept, so root),
# 3. the image checked against spec.mjs (debugfs, no mount), then zstd compressed,
# 4. the kernel Firecracker's CI publishes, its .config checked, and latest.json written.
# Nothing is uploaded here; publish-image.sh does that.
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
HOST_DIR=$(dirname "$HERE")
OUT=${1:-./fc-build}
BASE_IMAGE=${BASE_IMAGE:-ubuntu:24.04}
[ "$(id -u)" = 0 ] || { echo "run as root (the tree keeps file ownership)" >&2; exit 1; }
[ "$(uname -m)" = x86_64 ] || { echo "build on x86_64: the hosts are x86_64" >&2; exit 1; }
for tool in docker mkfs.ext4 debugfs zstd node curl tar; do command -v "$tool" >/dev/null || { echo "missing $tool" >&2; exit 1; }; done

SIZE_GIB=$(node -e 'import("'"$HERE"'/spec.mjs").then((m) => console.log(m.IMAGE.baseGiB))')
KERNEL=$(node -e 'import("'"$HERE"'/spec.mjs").then((m) => console.log(m.FIRECRACKER.kernel))')
KERNEL_BASE=$(node -e 'import("'"$HERE"'/spec.mjs").then((m) => console.log(m.FIRECRACKER.kernelBase))')
LABEL=$(node -e 'import("'"$HERE"'/spec.mjs").then((m) => console.log(m.IMAGE.label))')

mkdir -p "$OUT"
TREE=$(mktemp -d)
CONTAINER=
cleanup() { [ -z "$CONTAINER" ] || docker rm -f "$CONTAINER" >/dev/null 2>&1 || true; rm -rf "$TREE"; }
trap cleanup EXIT

echo "== base and guest images"
docker build --build-arg "BASE_IMAGE=$BASE_IMAGE" -t ytimesy-workspace:base -f "$HOST_DIR/Dockerfile" "$HOST_DIR"
docker build -t ytimesy-workspace:guest -f "$HERE/Dockerfile.guest" "$HOST_DIR"

echo "== tree"
CONTAINER=$(docker create ytimesy-workspace:guest /bin/true)
docker export "$CONTAINER" | tar --numeric-owner -x -C "$TREE"
# Docker fills these in at run time; the guest's init writes its own.
: > "$TREE/etc/resolv.conf"; : > "$TREE/etc/hostname"; : > "$TREE/etc/hosts"
mkdir -p "$TREE/proc" "$TREE/sys" "$TREE/dev" "$TREE/run" "$TREE/tmp" "$TREE/workspace"
chmod 1777 "$TREE/tmp"

echo "== ext4 (${SIZE_GIB} GiB sparse)"
rm -f "$OUT/base.ext4"
truncate -s "${SIZE_GIB}G" "$OUT/base.ext4"
mkfs.ext4 -F -q -L "$LABEL" -E lazy_itable_init=1,lazy_journal_init=1 -O ^has_journal -d "$TREE" "$OUT/base.ext4"
node "$HERE/verify-image.mjs" "$OUT/base.ext4"
e2fsck -fn "$OUT/base.ext4" >/dev/null

echo "== compress"
zstd -T0 -10 -f --sparse -o "$OUT/base.ext4.zst" "$OUT/base.ext4"

echo "== kernel ($KERNEL)"
curl -fsSL -o "$OUT/vmlinux" "$KERNEL_BASE/$KERNEL"
node "$HERE/check-kernel.mjs" "$KERNEL"

echo "== manifest"
VERSION=$(node "$HERE/make-manifest.mjs" "$OUT/vmlinux" "$OUT/base.ext4.zst" "$OUT/latest.json")
echo "built version $VERSION in $OUT: vmlinux, base.ext4.zst, latest.json"
