#!/bin/bash
# Runs as root before every start of the workspace host agent (ExecStartPre of workspace-host.service, from the
# agent bundle enroll.mjs downloads). A Docker host does nothing here. A Firecracker host
# (WORKSPACE_HOST_RUNTIME=firecracker) gets, each step idempotent so a restart costs a second:
#   KVM present (nested virtualization on), the tun module, IPv4 forwarding,
#   firecracker and jailer at the pinned version (sha256 checked),
#   the data volume as XFS with reflink at /var/lib/ytimesy-fc (a fork copies a disk without copying data),
#   the guest kernel and base image from the release bucket (fetch-artifacts.mjs),
#   with WORKSPACE_HOST_FC_HUGEPAGES=2M: a pool of 2 MiB huge pages for guest memory (all the RAM but
#     WORKSPACE_HOST_FC_HUGEPAGES_RESERVE_MIB, default 8192, for the host and its page cache),
#   the host firewall for guests: NAT out, no guest to guest, no guest to the metadata service or the host.
# HOST_SETUP_DRY_RUN=1 prints the changing commands instead of running them and assumes nothing is installed.
set -euo pipefail

[ "${WORKSPACE_HOST_RUNTIME:-docker}" = firecracker ] || exit 0

HERE=$(cd "$(dirname "$0")" && pwd)
eval "$(node "$HERE/print-env.mjs")"
DRY=${HOST_SETUP_DRY_RUN:-}

say() { echo "host-setup: $*" | tee /dev/console 2>/dev/null || echo "host-setup: $*"; }
run() { if [ -n "$DRY" ]; then echo "+ $*"; else "$@"; fi; }
have() { [ -z "$DRY" ] && command -v "$1" >/dev/null 2>&1; }

# 1. Hardware virtualization. Without CpuOptions NestedVirtualization=enabled on the launch template there is no /dev/kvm.
if [ -z "$DRY" ] && [ ! -c /dev/kvm ]; then
	say "no /dev/kvm: the launch template must set CpuOptions NestedVirtualization=enabled on an 8th-generation Intel instance (m8i, r8i, c8i)"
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
		install -m 0755 "$WORK/release-$FC_VERSION-x86_64/firecracker-$FC_VERSION-x86_64" "$FC_BIN"
		install -m 0755 "$WORK/release-$FC_VERSION-x86_64/jailer-$FC_VERSION-x86_64" "$JAILER_BIN"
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

# 4b. Huge pages (opt in): guest memory backed by 2 MiB pages cuts nested page-walk cost. The pool is taken from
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

# 5. The guest kernel and base image (skipped when this host already has the manifest's version).
run node "$HERE/fetch-artifacts.mjs"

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
