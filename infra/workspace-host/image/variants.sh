#!/bin/bash
# Compares the speed of the same real-work benchmark (acceptance.mjs phase 8) on every way a workspace can run on one
# spike host, one JSON line per variant, so a runtime choice rests on a measurement:
#
#   native                       the workload straight on the host (the reference)
#   docker-runsc                 a gVisor container, how workspaces run on EC2 today
#   firecracker-default          a Firecracker microVM, no tuning
#   firecracker-async            ... with disk I/O through io_uring       (WORKSPACE_HOST_FC_IO_ENGINE=Async)
#   firecracker-hugepages        ... with 2 MiB huge pages for guest RAM  (WORKSPACE_HOST_FC_HUGEPAGES=2M)
#   firecracker-hugepages-async  ... both
#
# Run as root on a host the Firecracker backend already works on (the guest kernel and base image in place, XFS data
# volume, firecracker installed: the same preparation as image/host-setup.sh), with its workspace-host agent stopped,
# from the repository root:
#   sudo infra/workspace-host/image/variants.sh > variants.jsonl
# Each variant runs the VM and the native workload VARIANTS_REPEAT times (default 2) alternately: "first" is the cold run,
# "best" the steady one, and the ratio is judged on the best of each. The docker variant installs docker.io and gVisor
# if they are missing. Huge page variants reserve a pool (all RAM but 8 GiB) and give it back afterwards.
# Environment: VARIANTS_REPEAT, VARIANTS_SIZE (default ultra), VARIANTS_ONLY (comma list), VARIANTS_DRY_RUN=1 (print the plan).
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
REPEAT=${VARIANTS_REPEAT:-2}
SIZE=${VARIANTS_SIZE:-ultra}
DRY=${VARIANTS_DRY_RUN:-}
ALL="native docker-runsc firecracker-default firecracker-async firecracker-hugepages firecracker-hugepages-async"
WANT=${VARIANTS_ONLY:-}
[ -n "$WANT" ] && WANT=${WANT//,/ } || WANT=$ALL
for name in $WANT; do
	case " $ALL " in *" $name "*) ;; *) echo "unknown variant: $name (one of: $ALL)" >&2; exit 1 ;; esac
done

COMMON="--phases 8 --bench-size $SIZE --bench-repeat $REPEAT"
say() { echo "variants: $*" >&2; }
run() { if [ -n "$DRY" ]; then echo "+ $*"; else "$@"; fi; }

pool_pages() {
	local mem=${HOST_SETUP_MEM_MIB:-$(awk '/^MemTotal:/ { print int($2 / 1024) }' /proc/meminfo 2>/dev/null || true)}
	echo $(( (${mem:-65536} - 8192) / 2 ))
}
HUGE_ON=
hugepages_on() { HUGE_ON=1; run sh -c "mkdir -p /dev/hugepages; grep -q hugetlbfs /proc/mounts || mount -t hugetlbfs nodev /dev/hugepages"; run sysctl -qw "vm.nr_hugepages=$(pool_pages)"; }
hugepages_off() { run sysctl -qw vm.nr_hugepages=0; HUGE_ON=; }
# Whatever happens, the pool goes back to the host.
trap '[ -z "$HUGE_ON" ] || hugepages_off' EXIT

ensure_docker() {
	[ -n "$DRY" ] && return 0
	command -v docker >/dev/null && command -v runsc >/dev/null && return 0
	say "installing docker.io and gVisor"
	export DEBIAN_FRONTEND=noninteractive
	apt-get update -qq && apt-get install -y -qq --no-install-recommends docker.io ca-certificates curl gnupg >/dev/null
	curl -fsSL https://gvisor.dev/archive.key | gpg --dearmor -o /usr/share/keyrings/gvisor-archive-keyring.gpg
	echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/gvisor-archive-keyring.gpg] https://storage.googleapis.com/gvisor/releases release main" > /etc/apt/sources.list.d/gvisor.list
	apt-get update -qq && apt-get install -y -qq runsc >/dev/null
	mkdir -p /etc/docker
	printf '%s\n' '{ "runtimes": { "runsc": { "path": "/usr/bin/runsc", "runtimeArgs": ["--overlay2=none"] } }, "log-driver": "local" }' > /etc/docker/daemon.json
	systemctl restart docker
}

# One summary line from acceptance.mjs's phase 8 line (stdin): name, first and best totals, the ratios, per-step warm ratios.
summarize() {
	node -e '
		const name = process.argv[1];
		let line = null;
		for (const text of require("fs").readFileSync(0, "utf8").split("\n")) { try { const row = JSON.parse(text); if (row.phase === 8) line = row; } catch {} }
		if (!line) { console.log(JSON.stringify({ variant: name, ok: false, error: "no phase 8 result" })); process.exit(0); }
		const d = line.data ?? {};
		console.log(JSON.stringify({ variant: name, ok: line.ok, size: d.size, first_vm_s: d.runs?.vm?.[0] ?? d.vm?.total, first_native_s: d.runs?.native?.[0] ?? d.native?.total, best_vm_s: d.bestVm ?? d.vm?.total, best_native_s: d.bestNative ?? d.native?.total, steady_ratio: d.totalRatio, first_ratio: d.firstRatio ?? d.totalRatio, warm_step_ratios: d.warmStepRatios ?? d.stepRatios, vm_steps_s: d.vm?.steps }));
	' "$1"
}

native_variant() {
	local cpus=${VARIANTS_NATIVE_CPUS:-}
	[ -n "$DRY" ] && { echo "variant native node acceptance-workload.mjs --cpus ${cpus:-nproc} x$REPEAT (no virtualization)"; return 0; }
	cpus=${cpus:-$(nproc)}
	local results="" i
	for i in $(seq 1 "$REPEAT"); do
		results="$results$(taskset -c "0-$((cpus - 1))" node "$HERE/acceptance-workload.mjs" --dir /var/tmp/variants-native --cpus "$cpus" --json | tail -1)"$'\n'
	done
	printf '%s' "$results" | node -e '
		const runs = require("fs").readFileSync(0, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
		const best = Object.fromEntries(Object.keys(runs[0].steps).map((s) => [s, Math.min(...runs.map((r) => r.steps[s]))]));
		console.log(JSON.stringify({ variant: "native", first_native_s: runs[0].total, best_native_s: Math.min(...runs.map((r) => r.total)), steps_s: best }));
	'
}

acceptance() { # NAME [ENV=VALUE ...] -- extra flags
	local name=$1 envs=() flags=()
	shift
	while [ $# -gt 0 ] && [ "$1" != -- ]; do envs+=("$1"); shift; done
	[ "${1:-}" = -- ] && shift
	flags=("$@")
	if [ -n "$DRY" ]; then echo "variant $name ${envs[*]:-} node image/acceptance.mjs --inproc $COMMON ${flags[*]:-}"; return 0; fi
	say "running $name"
	(cd "$HERE/.." && env ${envs[@]+"${envs[@]}"} node image/acceptance.mjs --inproc $COMMON ${flags[@]+"${flags[@]}"} 2>/dev/null) | summarize "$name" || true
}

for variant in $WANT; do
	case "$variant" in
		native) native_variant ;;
		docker-runsc) ensure_docker; acceptance docker-runsc -- --runtime docker --expect-runtime runsc ;;
		firecracker-default) acceptance firecracker-default ;;
		firecracker-async) acceptance firecracker-async WORKSPACE_HOST_FC_IO_ENGINE=Async ;;
		firecracker-hugepages) hugepages_on; acceptance firecracker-hugepages WORKSPACE_HOST_FC_HUGEPAGES=2M; hugepages_off ;;
		firecracker-hugepages-async) hugepages_on; acceptance firecracker-hugepages-async WORKSPACE_HOST_FC_HUGEPAGES=2M WORKSPACE_HOST_FC_IO_ENGINE=Async; hugepages_off ;;
	esac
done
