#!/bin/bash
# Bootstrap of a one-off spike host that runs the soak (image/soak.mjs) and shuts itself down: cloud-init user data for
# an Ubuntu 24.04 BARE-METAL instance (x86_64 m7i.metal-24xl or c7i.metal-24xl, or arm64 m7g.metal; the architecture is
# the machine's own, YTIMESY_FC_ARCH overrides for a dry run; nested virtualization lost VMs under load) with a SECOND,
# empty disk (300 GiB gp3 is plenty). The instance needs no role: everything arrives through four
# presigned URLs, so no IAM is created and no inbound port opens. Prepend the values to the script (user data is run as
# root by cloud-init, no environment), for example:
#
#   export SRC_URL='https://...'          GET: tar.gz of infra/workspace-host, infra/claude-runner-box and infra/turn-box
#   export KERNEL_URL='https://...'       GET: the guest kernel (vmlinux)
#   export IMAGE_URL='https://...'        GET: the guest root disk (base.ext4.zst)
#   export RESULT_PUT_URL='https://...'   PUT: the results archive (one object)
#   export SOAK_ARGS='--vms 48 --minutes 30'          optional: the soak's flags (this is the default)
#   export SOAK_MAX_SECONDS=7200 SOAK_LINGER_SECONDS=300     optional: watchdog, and how long to stay up after the upload
#
# What it does, each step idempotent in spirit and logged to the instance console with the prefix FCSOAK: packages,
# Node 22, Firecracker and jailer at the version and checksum image/spec.mjs pins (through print-env.mjs, the same
# source host-setup.sh uses), the second disk as XFS with reflink at /var/lib/ytimesy-fc, transparent huge pages
# "always" (defrag defer+madvise) as host-setup.sh sets them, the VMs' slice sized exactly as host-setup.sh sizes it,
# the kernel and image, then soak.mjs --inproc as a transient service (KillMode=process, OOMPolicy=continue,
# OOMScoreAdjust=-900: the way the real agent's unit is set up, so a VM going wrong cannot take the driver down).
# At the end it uploads /var/log/soak-results.tgz (the CSV, the soak's output, the kernel's OOM lines, the slice's
# memory counters) with curl -T, prints the verdict, waits SOAK_LINGER_SECONDS so the console log flushes, and shuts
# down (launch the instance with --instance-initiated-shutdown-behavior terminate). A watchdog shuts it down after
# SOAK_MAX_SECONDS whatever happens. SOAK_DRY_RUN=1 prints the changing commands instead of running them.
# A step that fails stops the run; the EXIT trap still uploads what exists and shuts the host down.
set -euo pipefail

DRY=${SOAK_DRY_RUN:-}
HERE=$(cd "$(dirname "$0")" 2>/dev/null && pwd || true)
SOAK_ARGS=${SOAK_ARGS:---vms 48 --minutes 30}
MAX_SECONDS=${SOAK_MAX_SECONDS:-7200}
LINGER_SECONDS=${SOAK_LINGER_SECONDS:-300}
SRC_DIR=/opt/src
LOG=/var/log/fcsoak.log
# The CPU architecture: the machine's own, or YTIMESY_FC_ARCH (a dry run on another machine). It picks the Node download here
# and, through print-env.mjs, the Firecracker release and its checksum.
case "${YTIMESY_FC_ARCH:-$(uname -m)}" in
	x86_64 | amd64) FC_ARCH_NAME=x86_64; NODE_ARCH=x64 ;;
	aarch64 | arm64) FC_ARCH_NAME=aarch64; NODE_ARCH=arm64 ;;
	*) echo "unsupported architecture ${YTIMESY_FC_ARCH:-$(uname -m)}: x86_64 or aarch64" >&2; exit 1 ;;
esac
export YTIMESY_FC_ARCH=$FC_ARCH_NAME

say() { echo "soak-userdata: $*"; }
run() { if [ -n "$DRY" ]; then echo "+ $*"; else "$@"; fi; }
quiet() { if [ -n "$DRY" ]; then echo "+ $*"; else "$@" >/dev/null 2>&1 || true; fi; }

FINISHED=
# The end of every run, whatever happened: results up (when they can be), then the shutdown.
finish() {
	set +e
	[ -z "$FINISHED" ] || return 0
	FINISHED=1
	say "collecting results"
	run sh -c "journalctl -k --no-pager 2>/dev/null | grep -iE 'out of memory|oom-kill|killed process' > /var/log/kernel-oom.txt || true"
	run sh -c "{ for f in memory.peak memory.current memory.events; do echo \"== \$f\"; cat /sys/fs/cgroup/ytimesy-vms.slice/\$f 2>&1; done; free -m; } > /var/log/slice.txt"
	# What the host's kernel and systemd say about the VMs that went (a signal, a cgroup limit, a KVM error), for the exit lines' causes.
	run sh -c "journalctl -k --no-pager 2>/dev/null | tail -400 > /var/log/kernel-tail.txt || true"
	run sh -c "journalctl --no-pager -o short-precise 2>/dev/null | grep -E 'ytimesy-vm-.*\\.scope' | grep -E 'Deactivated|Failed|killed|exit|signal|oom' | tail -200 > /var/log/scopes.txt || true"
	run tar -czf /var/log/soak-results.tgz --ignore-failed-read -C /var/log soak.csv soak.jsonl soak.err kernel-oom.txt kernel-tail.txt scopes.txt slice.txt clonebench.txt fcsoak.log
	if [ -n "${RESULT_PUT_URL:-}" ]; then
		run curl -fsS -T /var/log/soak-results.tgz "$RESULT_PUT_URL" || say "the results upload failed (the verdict is in the console log)"
	fi
	say "verdict"
	run sh -c "grep -E 'VERDICT|^  (PASS|FAIL|SKIP)' /var/log/soak.err | tail -30"
	run sh -c "grep '\"summary\":true' /var/log/soak.jsonl | tail -1 | cut -c1-1500"
	say "staying up ${LINGER_SECONDS}s for the console log, then shutting down"
	run sleep "$LINGER_SECONDS"
	run shutdown -h now
}
trap finish EXIT

if [ -z "$DRY" ]; then
	exec > >(tee -a "$LOG" | sed 's/^/FCSOAK /' > /dev/console 2>/dev/null) 2>&1
	( sleep "$MAX_SECONDS"; shutdown -h now ) &
fi
say "starting ($(date -u +%FT%TZ))"

for name in SRC_URL KERNEL_URL IMAGE_URL RESULT_PUT_URL; do
	if [ -z "${!name:-}" ]; then
		echo "soak-userdata: $name is required" >&2
		exit 1
	fi
done

if [ -z "$DRY" ]; then
	say "hardware: kvm $(ls /dev/kvm 2>&1), $(nproc) vCPU, $(awk '/^MemTotal:/ { print int($2 / 1024) }' /proc/meminfo) MiB"
	[ -c /dev/kvm ] || { say "no /dev/kvm: launch on a bare-metal instance (for example m7i.metal-24xl)"; exit 1; }
fi

# 1. Packages and Node 22.
say "packages and node"
export DEBIAN_FRONTEND=noninteractive
quiet apt-get update -qq
run apt-get install -y -qq curl ca-certificates xz-utils zstd xfsprogs iptables iproute2 e2fsprogs tar git
run sh -c "curl -fsSL https://nodejs.org/dist/v22.11.0/node-v22.11.0-linux-$NODE_ARCH.tar.xz | tar xJ -C /usr/local --strip-components=1"

# 2. The sources, and the pins every host shares (image/spec.mjs through print-env.mjs).
say "sources"
run mkdir -p "$SRC_DIR"
run curl -fsSL -o /opt/src.tgz "$SRC_URL"
run tar -xzf /opt/src.tgz -C "$SRC_DIR"
run sh -c "cd $SRC_DIR/infra/workspace-host && npm init -y >/dev/null && npm i ws@8 >/dev/null 2>&1"
PRINT_ENV="$SRC_DIR/infra/workspace-host/image/print-env.mjs"
[ -f "$PRINT_ENV" ] || PRINT_ENV="$HERE/print-env.mjs"
eval "$(node "$PRINT_ENV")"

# 3. Firecracker and jailer at the pinned version, the checksum verified.
say "firecracker $FC_VERSION"
WORK=/tmp/fc-install
run mkdir -p "$WORK"
run curl -fsSL -o "$WORK/fc.tgz" "$FC_URL"
if [ -n "$DRY" ]; then
	echo "+ verify sha256 $FC_SHA256 of $WORK/fc.tgz"
else
	echo "$FC_SHA256  $WORK/fc.tgz" | sha256sum -c - > /dev/null || { say "the firecracker download does not match its pinned sha256"; exit 1; }
fi
run tar -xzf "$WORK/fc.tgz" -C "$WORK"
run install -m 0755 "$WORK/$FC_RELEASE_DIR/$FC_BIN_FILE" "$FC_BIN"
run install -m 0755 "$WORK/$FC_RELEASE_DIR/$JAILER_BIN_FILE" "$JAILER_BIN"

# 4. The data volume: the one extra, empty disk, as XFS with reflink (a fork copies a disk without copying data).
say "data volume at $FC_ROOT"
if [ -n "$DRY" ]; then
	DISK=/dev/DATA_DISK
else
	ROOT_DISK=$(lsblk -no PKNAME "$(findmnt -no SOURCE /)" | head -1)
	DISK=
	for name in $(lsblk -dno NAME,TYPE | awk '$2 == "disk" { print $1 }'); do
		[ "$name" = "$ROOT_DISK" ] && continue
		DISK=/dev/$name
		break
	done
	[ -n "$DISK" ] || { say "no data volume: attach a second, empty disk"; exit 1; }
fi
run mkfs.xfs -f -m reflink=1 -L ytimesy-fc "$DISK"
run mkdir -p "$FC_ROOT"
run mount "$DISK" "$FC_ROOT"
run mkdir -p "$FC_IMAGES" "$FC_MACHINES"

# 5. Transparent huge pages: always, with defrag deferred (image/host-setup.sh step 4c).
say "transparent huge pages"
THP=/sys/kernel/mm/transparent_hugepage
run sh -c "echo always > $THP/enabled"
run sh -c "echo defer+madvise > $THP/defrag"

# 6. The VMs' slice, sized as image/host-setup.sh step 4e sizes it: RAM minus the larger of 4 GiB and 8 percent, high
# mark at 95 percent of that, no swap.
say "the VM slice"
SLICE_MEM_MIB=${HOST_SETUP_MEM_MIB:-$(awk '/^MemTotal:/ { print int($2 / 1024) }' /proc/meminfo 2>/dev/null || true)}
SLICE_MEM_MIB=${SLICE_MEM_MIB:-65536}
SLICE_RESERVE_MIB=$(( SLICE_MEM_MIB * 8 / 100 ))
[ "$SLICE_RESERVE_MIB" -ge 4096 ] || SLICE_RESERVE_MIB=4096
SLICE_MAX_MIB=$(( SLICE_MEM_MIB - SLICE_RESERVE_MIB ))
SLICE_UNIT="[Unit]
Description=ytimesy Firecracker VMs (one scope each)

[Slice]
MemoryAccounting=yes
CPUAccounting=yes
MemorySwapMax=0"
if [ "$SLICE_MAX_MIB" -ge 1024 ]; then
	SLICE_UNIT="$SLICE_UNIT
MemoryHigh=$(( SLICE_MAX_MIB * 95 / 100 ))M
MemoryMax=${SLICE_MAX_MIB}M"
fi
if [ -n "$DRY" ]; then
	echo "+ write /etc/systemd/system/ytimesy-vms.slice:"
	echo "$SLICE_UNIT" | sed 's/^/+   /'
else
	printf '%s\n' "$SLICE_UNIT" > /etc/systemd/system/ytimesy-vms.slice
fi
run systemctl daemon-reload
run systemctl start ytimesy-vms.slice

# 7. Networking the guests need, the kernel and the base image.
say "kernel and image"
quiet modprobe tun
run sysctl -qw net.ipv4.ip_forward=1
run curl -fsSL -o "$FC_KERNEL" "$KERNEL_URL"
run curl -fsSL -o "$FC_IMAGES/base.ext4.zst" "$IMAGE_URL"
run sh -c "zstd -d --sparse -f -o $FC_IMAGES/base.ext4 $FC_IMAGES/base.ext4.zst && rm -f $FC_IMAGES/base.ext4.zst"

# 7b. Clone benchmark (CLONE_BENCH=1): N parallel reflink clones of the base image, the burst a create stampede makes, timed
# one by one; then the same from a base that was fully copied once (fresh extents). CLONE_BENCH_ONLY=1 stops after it.
if [ -n "${CLONE_BENCH:-}" ] && [ -z "$DRY" ]; then
	say "clone benchmark"
	CB=/var/log/clonebench.txt
	N=${CLONE_BENCH_N:-128}
	{
		echo "== host $(nproc) vCPU, data volume $(lsblk -no SIZE "$DISK" | head -1), N=$N"
		echo "== base extents: $(filefrag "$FC_IMAGES/base.ext4" 2>&1 | tail -1)"
		echo "== xfs: $(xfs_info "$FC_ROOT" 2>&1 | grep -E 'reflink|logbsize|log ' | tr '\n' ' ')"
	} > "$CB"
	bench() { # label base
		mkdir -p "$FC_MACHINES/bench"
		rm -f "$FC_MACHINES"/bench/*.ext4
		for i in $(seq 1 "$N"); do echo "$i"; done | BASE="$2" DIR="$FC_MACHINES/bench" xargs -P "$N" -I{} sh -c 's=$(date +%s%N); cp --reflink=always --sparse=always -- "$BASE" "$DIR/c{}.ext4"; e=$(date +%s%N); echo $(( (e - s) / 1000000 ))' | sort -n > /tmp/bench.ms
		echo "== $1: n=$(wc -l < /tmp/bench.ms) p50=$(awk -v n="$(wc -l < /tmp/bench.ms)" 'NR==int(n*0.5)||(n<2&&NR==1)' /tmp/bench.ms | head -1)ms p90=$(awk -v n="$(wc -l < /tmp/bench.ms)" 'NR==int(n*0.9)' /tmp/bench.ms | head -1)ms max=$(tail -1 /tmp/bench.ms)ms" >> "$CB"
		echo "   io pressure: $(cat /proc/pressure/io | head -1)" >> "$CB"
		rm -f "$FC_MACHINES"/bench/*.ext4
	}
	bench "reflink clones of the base as shipped (all at once)" "$FC_IMAGES/base.ext4"
	bench "same again (warm)" "$FC_IMAGES/base.ext4"
	cp --reflink=never --sparse=always -- "$FC_IMAGES/base.ext4" "$FC_IMAGES/base-fresh.ext4"
	echo "== fresh base extents: $(filefrag "$FC_IMAGES/base-fresh.ext4" 2>&1 | tail -1)" >> "$CB"
	bench "reflink clones of a freshly copied base" "$FC_IMAGES/base-fresh.ext4"
	# Staggered: 16 at a time, the shape a concurrency limit would give.
	mkdir -p "$FC_MACHINES/bench"
	for i in $(seq 1 "$N"); do echo "$i"; done | BASE="$FC_IMAGES/base.ext4" DIR="$FC_MACHINES/bench" xargs -P 16 -I{} sh -c 's=$(date +%s%N); cp --reflink=always --sparse=always -- "$BASE" "$DIR/c{}.ext4"; e=$(date +%s%N); echo $(( (e - s) / 1000000 ))' | sort -n > /tmp/bench.ms
	echo "== 16 at a time: n=$(wc -l < /tmp/bench.ms) p50=$(awk -v n="$(wc -l < /tmp/bench.ms)" 'NR==int(n*0.5)' /tmp/bench.ms)ms p90=$(awk -v n="$(wc -l < /tmp/bench.ms)" 'NR==int(n*0.9)' /tmp/bench.ms)ms max=$(tail -1 /tmp/bench.ms)ms" >> "$CB"
	rm -rf "$FC_MACHINES/bench"
	# What a create does with the clone: grow it to the workspace size (truncate, e2fsck, resize2fs), all at once.
	mkdir -p "$FC_MACHINES/bench"
	for i in $(seq 1 "$N"); do echo "$i"; done | BASE="$FC_IMAGES/base.ext4" DIR="$FC_MACHINES/bench" xargs -P "$N" -I{} sh -c 's=$(date +%s%N); cp --reflink=always --sparse=always -- "$BASE" "$DIR/g{}.ext4"; truncate -s 16384M "$DIR/g{}.ext4"; e2fsck -fp "$DIR/g{}.ext4" >/dev/null 2>&1; resize2fs "$DIR/g{}.ext4" >/dev/null 2>&1; e=$(date +%s%N); echo $(( (e - s) / 1000000 ))' | sort -n > /tmp/bench.ms
	echo "== clone + grow to 16 GiB (as a create does), all at once: n=$(wc -l < /tmp/bench.ms) p50=$(awk -v n="$(wc -l < /tmp/bench.ms)" 'NR==int(n*0.5)' /tmp/bench.ms)ms p90=$(awk -v n="$(wc -l < /tmp/bench.ms)" 'NR==int(n*0.9)' /tmp/bench.ms)ms max=$(tail -1 /tmp/bench.ms)ms" >> "$CB"
	rm -rf "$FC_MACHINES/bench"
	# The fix: grow once into a template at that size, then reflink it.
	cp --reflink=always --sparse=always -- "$FC_IMAGES/base.ext4" "$FC_IMAGES/base-16g.ext4"; truncate -s 16384M "$FC_IMAGES/base-16g.ext4"; e2fsck -fp "$FC_IMAGES/base-16g.ext4" >/dev/null 2>&1; resize2fs "$FC_IMAGES/base-16g.ext4" >/dev/null 2>&1
	mkdir -p "$FC_MACHINES/bench"
	for i in $(seq 1 "$N"); do echo "$i"; done | BASE="$FC_IMAGES/base-16g.ext4" DIR="$FC_MACHINES/bench" xargs -P "$N" -I{} sh -c 's=$(date +%s%N); cp --reflink=always --sparse=always -- "$BASE" "$DIR/t{}.ext4"; e=$(date +%s%N); echo $(( (e - s) / 1000000 ))' | sort -n > /tmp/bench.ms
	echo "== clone of the pre-grown 16 GiB template, all at once: n=$(wc -l < /tmp/bench.ms) p50=$(awk -v n="$(wc -l < /tmp/bench.ms)" 'NR==int(n*0.5)' /tmp/bench.ms)ms p90=$(awk -v n="$(wc -l < /tmp/bench.ms)" 'NR==int(n*0.9)' /tmp/bench.ms)ms max=$(tail -1 /tmp/bench.ms)ms" >> "$CB"
	rm -rf "$FC_MACHINES/bench"
	cat "$CB"
	if [ -n "${CLONE_BENCH_ONLY:-}" ]; then
		say "clone benchmark only: skipping the soak"
		cp "$CB" /var/log/soak.err
		exit 0
	fi
fi

# 8. The soak, as a transient service shaped like the agent's unit; the verdict is in its output and its exit code.
say "running the soak: $SOAK_ARGS"
read -r -a SOAK_WORDS <<< "$SOAK_ARGS"
SOAK_EXIT=0
run systemd-run --unit=ytimesy-soak --wait --collect --quiet \
	-p KillMode=process -p OOMPolicy=continue -p OOMScoreAdjust=-900 \
	-p "WorkingDirectory=$SRC_DIR" -p StandardOutput=append:/var/log/soak.jsonl -p StandardError=append:/var/log/soak.err \
	-E "WORKSPACE_HOST_FC_DIR=$FC_ROOT" -E "WORKSPACE_HOST_FC_BIN=$FC_BIN" -E "WORKSPACE_HOST_FC_KERNEL=$FC_KERNEL" -E WORKSPACE_HOST_FC_DNS=1.1.1.1 -E WORKSPACE_HOST_FC_SCOPE=on \
	-- /usr/local/bin/node "$SRC_DIR/infra/workspace-host/image/soak.mjs" --inproc --csv /var/log/soak.csv "${SOAK_WORDS[@]}" || SOAK_EXIT=$?
say "the soak exited with $SOAK_EXIT"
exit 0
