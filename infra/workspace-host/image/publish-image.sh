#!/bin/bash
# Uploads a build (build-rootfs.sh's OUT_DIR) to the release bucket the hosts read, manifest last, so a host never
# sees a half-published version:  infra/workspace-host/image/publish-image.sh ./fc-build
# Needs the AWS CLI with a profile that may write workspace-host-fc/ in the bucket. Prints what it would do with DRY_RUN=1.
# An x86_64 build goes where it always went (workspace-host-fc/<version>/, manifest workspace-host-fc/latest.json); an
# aarch64 build (its latest.json says "arch": "aarch64") goes to workspace-host-fc/aarch64/<version>/ with the manifest
# workspace-host-fc/latest-aarch64.json, so the two architectures never see each other's files.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
OUT=${1:?usage: publish-image.sh OUT_DIR}
VERSION=$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).version)' "$OUT/latest.json")
ARCH=$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).arch ?? "x86_64")' "$OUT/latest.json")
eval "$(node -e 'import("'"$HERE"'/spec.mjs").then((m) => { const a = m.artifactsFor(process.argv[1]); console.log(`BUCKET=${a.bucket}\nPREFIX=${a.prefix}\nMANIFEST_KEY=${a.manifestKey}`); })' "$ARCH")"
run() { if [ -n "${DRY_RUN:-}" ]; then echo "+ $*"; else "$@"; fi; }
# --no-progress and the classic transfer client avoid the AWS_IO_SOCKET_CLOSED failures seen on large uploads.
run aws s3 cp --no-progress "$OUT/vmlinux" "s3://$BUCKET/${PREFIX}${VERSION}/vmlinux"
run aws s3 cp --no-progress "$OUT/base.ext4.zst" "s3://$BUCKET/${PREFIX}${VERSION}/base.ext4.zst"
run aws s3 cp --no-progress "$OUT/latest.json" "s3://$BUCKET/$MANIFEST_KEY"
echo "published $VERSION"
