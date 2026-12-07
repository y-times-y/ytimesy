#!/bin/bash
# Runs as root before every start of the workspace host agent (ExecStartPre of workspace-host.service, from the
# agent bundle enroll.mjs downloads). A Docker host does nothing here. A Firecracker host
# (WORKSPACE_HOST_RUNTIME=firecracker) gets, each step idempotent so a restart costs a second:
#   KVM present (a bare-metal instance: nested virtualization lost VMs under load), the tun module, IPv4 forwarding,
#   firecracker and jailer at the pinned version (sha256 checked),
#   the data volume as XFS with reflink at /var/lib/ytimesy-fc (a fork copies a disk without copying data),
#   the guest kernel and base image from the release bucket (fetch-artifacts.mjs),
#   with WORKSPACE_HOST_FC_HUGEPAGES=2M: a pool of 2 MiB huge pages for guest memory (all the RAM but
#     WORKSPACE_HOST_FC_HUGEPAGES_RESERVE_MIB, default 8192, for the host and its page cache),
#   transparent huge pages on (always, defer+madvise), now and at every boot: Firecracker backs guest memory with
#     ordinary anonymous memory, and 2 MiB pages cut the page-walk cost of a fresh VM without reserving anything
#     (measured under nested virtualization on an r8i.2xlarge: a heavy first build 1.37x native without, 1.11x with).
#     Kept on bare metal because it is the configuration every passing metal soak ran with (0 VM exits, 0/1571 exec
#     failures on c7i.metal-24xl) and it costs ~4.5% idle RSS (253 vs 242 MiB); there is no metal run without it to prefer,
#   /etc/workspace-host/firecracker.env: the agent's WORKSPACE_HOST_FC_* settings, with the guest DNS the VPC's resolver
#     (the VPC range's base address + 2; 1.1.1.1 if IMDS does not answer),
#   the host firewall for guests: NAT out, no guest to guest, no guest to the metadata service or the host.
# The CPU architecture (x86_64 or aarch64 Graviton bare metal) is the machine's own (YTIMESY_FC_ARCH overrides, for tests):
# the Firecracker release, its checksum, and the guest kernel and image all come in that architecture.
# HOST_SETUP_DRY_RUN=1 prints the changing commands instead of running them and assumes nothing is installed.
set -euo pipefail

[ "${WORKSPACE_HOST_RUNTIME:-docker}" = firecracker ] || exit 0

HERE=$(cd "$(dirname "$0")" && pwd)
eval "$(node "$HERE/print-env.mjs")"
DRY=${HOST_SETUP_DRY_RUN:-}

say() { echo "host-setup: $*" | tee /dev/console 2>/dev/null || echo "host-setup: $*"; }
run() { if [ -n "$DRY" ]; then echo "+ $*"; else "$@"; fi; }
have() { [ -z "$DRY" ] && command -v "$1" >/dev/null 2>&1; }

# 1. Hardware virtualization. Only a bare-metal instance (*.metal) has a reliable /dev/kvm: with nested virtualization
# (CpuOptions NestedVirtualization=enabled on r8i/m8i/c8i) Firecracker VMs vanished under load (kvm_intel invalid VMCS).
if [ -z "$DRY" ] && [ ! -c /dev/kvm ]; then
	if [ "$FC_ARCH" = aarch64 ]; then
		say "no /dev/kvm: Firecracker on arm64 needs a bare-metal Graviton instance (m7g.metal, c7g.metal, r7g.metal)"
	else
		say "no /dev/kvm: a Firecracker host must be a bare-metal instance (for example m7i.metal-24xl)"
	fi
	exit 1
fi
# Firecracker's vsock is a unix socket on the host (no vhost_vsock module); a tap per guest needs tun.
run modprobe tun
run sysctl -qw net.ipv4.ip_forward=1

# 2. Packages: xfsprogs (the data volume), zstd (the image), iptables (guest firewall), iproute2 (taps).
for tool in mkfs.xfs zstd iptables ip; do
	have "$tool" || { run apt-get update -qq; run apt-get install -y -qq --no-install-recommends xfsprogs zstd iptables iproute2; break; }
done

# 3. Firecracker and jailer at the pinned release.
if [ -n "$DRY" ] || [ "$("$FC_BIN" --version 2>/dev/null | head -1)" != "Firecracker $FC_VERSION" ]; then
	WORK=$(mktemp -d)
	run curl -fsSL -o "$WORK/fc.tgz" "$FC_URL"
	if [ -z "$DRY" ]; then
		echo "$FC_SHA256  $WORK/fc.tgz" | sha256sum -c - >/dev/null || { say "firecracker download does not match its pinned sha256"; exit 1; }
		tar -xzf "$WORK/fc.tgz" -C "$WORK"
		install -m 0755 "$WORK/$FC_RELEASE_DIR/$FC_BIN_FILE" "$FC_BIN"
		install -m 0755 "$WORK/$FC_RELEASE_DIR/$JAILER_BIN_FILE" "$JAILER_BIN"
	else
		echo "+ verify sha256 $FC_SHA256, install $FC_BIN and $JAILER_BIN"
	fi
	rm -rf "$WORK"
fi

# 4. The data volume: the one extra, empty disk the Firecracker launch template attaches. XFS with reflink.
if [ -n "$DRY" ] || ! mountpoint -q "$FC_ROOT"; then
	if [ -n "$DRY" ]; then
		DISK=/dev/DATA_DISK
	else
		ROOT_DISK=$(lsblk -no PKNAME "$(findmnt -no SOURCE /)" | head -1)
		DISK=
		for name in $(lsblk -dno NAME,TYPE | awk '$2 == "disk" { print $1 }'); do
			[ "$name" = "$ROOT_DISK" ] && continue
			[ -z "$(lsblk -no MOUNTPOINT,FSTYPE "/dev/$name" | tr -d ' \n')" ] && DISK=/dev/$name && break
			[ "$(blkid -o value -s LABEL "/dev/$name" 2>/dev/null)" = ytimesy-fc ] && DISK=/dev/$name && break
		done
		[ -n "$DISK" ] || { say "no data volume: the Firecracker launch template attaches a second, empty disk"; exit 1; }
	fi
	run mkdir -p "$FC_ROOT"
	if [ -n "$DRY" ] || [ "$(blkid -o value -s LABEL "$DISK" 2>/dev/null)" != ytimesy-fc ]; then run mkfs.xfs -f -m reflink=1 -L ytimesy-fc "$DISK"; fi
	grep -q 'LABEL=ytimesy-fc' /etc/fstab 2>/dev/null || run sh -c "echo 'LABEL=ytimesy-fc $FC_ROOT xfs noatime,nodiratime,inode64,nofail 0 2' >> /etc/fstab"
	run mount "$FC_ROOT"
fi
run mkdir -p "$FC_IMAGES" "$FC_MACHINES"

# 4b. Huge pages (opt in): guest memory backed by 2 MiB hugetlbfs pages (the reserved variant). The pool is taken from
# RAM up front and cannot be reclaimed, so the machines get everything but the reserve (see firecracker.mjs).
case "${WORKSPACE_HOST_FC_HUGEPAGES:-None}" in
	None) ;;
	2M)
		MEM_MIB=${HOST_SETUP_MEM_MIB:-$(awk '/^MemTotal:/ { print int($2 / 1024) }' /proc/meminfo 2>/dev/null || true)}
		MEM_MIB=${MEM_MIB:-65536}
		POOL_PAGES=$(( (MEM_MIB - ${WORKSPACE_HOST_FC_HUGEPAGES_RESERVE_MIB:-8192}) / 2 ))
		if [ "$POOL_PAGES" -gt 0 ]; then
			grep -q hugetlbfs /proc/mounts 2>/dev/null && [ -z "$DRY" ] || run sh -c "mkdir -p /dev/hugepages && mount -t hugetlbfs nodev /dev/hugepages"
			run sysctl -qw "vm.nr_hugepages=$POOL_PAGES"
		fi
		;;
	*) say "WORKSPACE_HOST_FC_HUGEPAGES must be None or 2M"; exit 1 ;;
esac

# 4c. Transparent huge pages: always, with defrag deferred so a fault never stalls on compaction. Written to tmpfiles.d
# too, so a reboot before the next service start has them. The service runs this script on every start.
THP=/sys/kernel/mm/transparent_hugepage
if [ -n "$DRY" ] || [ -w "$THP/enabled" ]; then
	run sh -c "echo always > $THP/enabled"
	run sh -c "echo defer+madvise > $THP/defrag"
fi
write_file() { # write_file PATH CONTENT: the file only changes when its content does
	if [ -n "$DRY" ]; then echo "+ write $1:"; echo "$2" | sed 's/^/+   /'; return; fi
	[ "$(cat "$1" 2>/dev/null)" = "$2" ] || { mkdir -p "$(dirname "$1")" && printf '%s\n' "$2" > "$1"; }
}
write_file /etc/tmpfiles.d/ytimesy-thp.conf "w $THP/enabled - - - - always
w $THP/defrag - - - - defer+madvise"

# 4d. The agent's settings for the Firecracker backend, read by the service (EnvironmentFile=-, read again at each
# start). The guest resolves names through the VPC resolver (base + 2 of the VPC range): the guest firewall drops
# the host, not the resolver, and 169.254.169.253 would be dropped as link-local.
VPC_CIDR=${HOST_SETUP_VPC_CIDR-}
if [ -z "$DRY" ] && [ -z "${HOST_SETUP_VPC_CIDR+x}" ]; then
	TOKEN=$(curl -fsS -m 3 -X PUT http://169.254.169.254/latest/api/token -H 'X-aws-ec2-metadata-token-ttl-seconds: 60' 2>/dev/null || true)
	MAC=$(curl -fsS -m 3 -H "X-aws-ec2-metadata-token: $TOKEN" http://169.254.169.254/latest/meta-data/mac 2>/dev/null || true)
	[ -z "$MAC" ] || VPC_CIDR=$(curl -fsS -m 3 -H "X-aws-ec2-metadata-token: $TOKEN" "http://169.254.169.254/latest/meta-data/network/interfaces/macs/$MAC/vpc-ipv4-cidr-block" 2>/dev/null || true)
fi
GUEST_DNS=1.1.1.1
if [[ "$VPC_CIDR" =~ ^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})/[0-9]{1,2}$ ]]; then
	GUEST_DNS="${BASH_REMATCH[1]}.${BASH_REMATCH[2]}.${BASH_REMATCH[3]}.$((BASH_REMATCH[4] + 2))"
fi
FC_ENV="WORKSPACE_HOST_FC_DIR=$FC_ROOT
WORKSPACE_HOST_FC_BIN=$FC_BIN
WORKSPACE_HOST_FC_KERNEL=$FC_KERNEL
WORKSPACE_HOST_FC_DNS=$GUEST_DNS
WORKSPACE_HOST_FC_SCOPE=on"
for name in WORKSPACE_HOST_FC_HUGEPAGES WORKSPACE_HOST_FC_IO_ENGINE WORKSPACE_HOST_FC_JAILER WORKSPACE_HOST_FC_BALLOON; do
	[ -z "${!name:-}" ] || FC_ENV="$FC_ENV
$name=${!name}"
done
write_file /etc/workspace-host/firecracker.env "$FC_ENV"

# 4e. The VMs' own slice: every VMM runs in a transient scope under it (firecracker-scope.mjs), outside the agent's
# service. Its cap is the host's RAM minus a reserve (the larger of 4 GiB and 8 percent) for the agent, the kernel and
# the page cache; MemoryHigh throttles at 95 percent of it first. A memory spike then OOM-kills a VM (never the agent),
# and OOMPolicy=continue on each scope leaves the other VMs running. Without this, one spike on 2026-12-06 stopped
# the agent service and, through its cgroup, every VMM on the host. Written on every start; swap is off for VMs.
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
write_file /etc/systemd/system/ytimesy-vms.slice "$SLICE_UNIT"
run systemctl daemon-reload
run systemctl start ytimesy-vms.slice

# 5. The guest kernel and base image (skipped when this host already has the manifest's version).
run env YTIMESY_FC_ARCH="$FC_ARCH" node "$HERE/fetch-artifacts.mjs"

# 6. Firewall for guests (each rule added once).
rule() { # table-less chains: rule CHAIN POSITION args...; nat rules use `rule_nat`.
	local chain=$1 position=$2
	shift 2
	if [ -n "$DRY" ]; then echo "+ iptables -I $chain $position $*"; elif ! iptables -C "$chain" "$@" 2>/dev/null; then iptables -I "$chain" "$position" "$@"; fi
}
if [ -n "$DRY" ]; then
	echo "+ iptables -t nat -A POSTROUTING -s $GUEST_CIDR ! -d $GUEST_CIDR -j MASQUERADE"
elif ! iptables -t nat -C POSTROUTING -s "$GUEST_CIDR" ! -d "$GUEST_CIDR" -j MASQUERADE 2>/dev/null; then
	iptables -t nat -A POSTROUTING -s "$GUEST_CIDR" ! -d "$GUEST_CIDR" -j MASQUERADE
fi
rule FORWARD 1 -s "$GUEST_CIDR" -d "$METADATA_IP" -j DROP
rule FORWARD 2 -s "$GUEST_CIDR" -d "$GUEST_CIDR" -j DROP
rule INPUT 1 -s "$GUEST_CIDR" -j DROP
say "firecracker host ready ($($FC_BIN --version 2>/dev/null | head -1))"
