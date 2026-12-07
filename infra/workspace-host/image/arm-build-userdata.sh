#!/bin/bash
# Bootstrap of a one-off arm64 build box that builds the aarch64 Firecracker guest image (build-rootfs.sh, FC_ARCH=aarch64)
# and shuts itself down: cloud-init user data for an Ubuntu 24.04 arm64 instance (a Graviton one, e.g. c7g.4xlarge: the
# image's programs must be built natively, nothing is emulated) with a 120 GiB root disk. The instance needs no role:
# everything arrives and leaves through presigned URLs, so no IAM is created and no inbound port opens. Prepend the values
# to the script (user data is run as root by cloud-init, no environment), for example:
#
#   export SRC_URL='https://...'            GET: tar.gz of infra/workspace-host (paths kept: infra/workspace-host/...)
#   export KERNEL_PUT_URL='https://...'     PUT: the guest kernel (vmlinux)
#   export IMAGE_PUT_URL='https://...'      PUT: the guest root disk (base.ext4.zst)
#   export MANIFEST_PUT_URL='https://...'   PUT: latest.json (uploaded last)
#   export ARM_BUILD_MAX_SECONDS=6000 ARM_BUILD_LINGER_SECONDS=300     optional: watchdog, and how long to stay up at the end
#
# The same recipe as the x86 build box: packages and Docker, Node 22 (the arm64 build from nodejs.org), the sources, then
# `FC_ARCH=aarch64 build-rootfs.sh` (the script refuses to build for an architecture other than the machine's own, so a box
# launched on x86 by mistake fails at once), then the three uploads, manifest last, so a reader never sees a half-published
# version. Everything is logged to the instance console with the prefix ARMBUILD (launch with
# --instance-initiated-shutdown-behavior terminate). The files go up by link to a staging place; publish-image.sh, run by a
# person with the bucket's write access on the downloaded files, is what puts them in workspace-host-fc/aarch64/.
# ARM_BUILD_DRY_RUN=1 prints the changing commands instead of running them.
set -euo pipefail

DRY=${ARM_BUILD_DRY_RUN:-}
MAX_SECONDS=${ARM_BUILD_MAX_SECONDS:-6000}
LINGER_SECONDS=${ARM_BUILD_LINGER_SECONDS:-300}
NODE_VERSION=${ARM_BUILD_NODE_VERSION:-v22.11.0}
SRC_DIR=/build
OUT_DIR=/build/out
LOG=/var/log/armbuild.log

say() { echo "arm-build: $*"; }
run() { if [ -n "$DRY" ]; then echo "+ $*"; else "$@"; fi; }

for name in SRC_URL KERNEL_PUT_URL IMAGE_PUT_URL MANIFEST_PUT_URL; do
	[ -n "${!name:-}" ] || { say "$name is not set"; exit 1; }
done

FINISHED=
# The end of every run, whatever happened: a pause for the console log to flush, then the shutdown.
finish() {
	set +e
	[ -z "$FINISHED" ] || return 0
	FINISHED=1
	say "staying up ${LINGER_SECONDS}s for the console log, then shutting down"
	run sleep "$LINGER_SECONDS"
	run shutdown -h now
}
trap finish EXIT

if [ -z "$DRY" ]; then
	exec > >(tee -a "$LOG" | sed 's/^/ARMBUILD /' > /dev/console 2>/dev/null) 2>&1
	( sleep "$MAX_SECONDS"; shutdown -h now ) &
fi
say "starting ($(date -u +%FT%TZ)), machine $(uname -m)"

# 1. Packages and Docker.
say "packages"
export DEBIAN_FRONTEND=noninteractive
run apt-get update -qq
run apt-get install -y -qq docker.io e2fsprogs zstd curl ca-certificates xz-utils tar
run systemctl start docker

# 2. Node 22 for arm64 (the build scripts and the image checks are Node).
say "node $NODE_VERSION (arm64)"
run sh -c "curl -fsSL https://nodejs.org/dist/$NODE_VERSION/node-$NODE_VERSION-linux-arm64.tar.xz | tar xJ -C /usr/local --strip-components=1"

# 3. The sources.
say "sources"
run mkdir -p "$SRC_DIR"
run curl -fsSL -o /opt/src.tgz "$SRC_URL"
run tar -xzf /opt/src.tgz -C "$SRC_DIR"

# 4. The build: native arm64, the architecture said out loud so a wrong box stops at once.
say "building the aarch64 image"
run env FC_ARCH=aarch64 bash "$SRC_DIR/infra/workspace-host/image/build-rootfs.sh" "$OUT_DIR"

# 5. The uploads, the manifest last.
say "uploading"
run curl -fsS -T "$OUT_DIR/vmlinux" "$KERNEL_PUT_URL"
run curl -fsS -T "$OUT_DIR/base.ext4.zst" "$IMAGE_PUT_URL"
run curl -fsS -T "$OUT_DIR/latest.json" "$MANIFEST_PUT_URL"
say "done ($(date -u +%FT%TZ))"
