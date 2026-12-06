#!/bin/bash
# PID 1 of a ytimesy Firecracker workspace guest (no systemd: it keeps boot near
# one second). It mounts the pseudo filesystems, brings up the network from the
# kernel command line, mounts the workspace disk, starts guestd behind a vsock
# bridge, supervises both, and reaps orphans (bash collects any child that is
# reparented to it).
#
# Kernel command line, set by the host agent (all optional):
#   ytimesy.hostname=NAME      default "workspace"
#   ytimesy.ip=A.B.C.D/LEN     address for eth0 (with ytimesy.gw=A.B.C.D)
#   ytimesy.dns=A.B.C.D        written to /etc/resolv.conf
#   ytimesy.workdisk=/dev/vdb  a separate disk to mount at /workspace
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export HOME=/root LANG=C.UTF-8

GUESTD_DIR=${GUESTD_DIR:-/usr/local/lib/guestd}
GUESTD_SOCKET=/run/guestd.sock

log() { echo "init: $*" > /dev/console 2>/dev/null || echo "init: $*"; }

mountpoint -q /proc 2>/dev/null || mount -t proc proc /proc
mountpoint -q /sys 2>/dev/null || mount -t sysfs sysfs /sys
mountpoint -q /dev 2>/dev/null || mount -t devtmpfs devtmpfs /dev
mkdir -p /dev/pts /dev/shm /run /tmp
mountpoint -q /dev/pts || mount -t devpts -o gid=5,mode=620,ptmxmode=666 devpts /dev/pts
mountpoint -q /dev/shm || mount -t tmpfs -o mode=1777 tmpfs /dev/shm
mountpoint -q /run || mount -t tmpfs -o mode=755 tmpfs /run
# /tmp stays on the root disk: a fork copies the disk and so carries /tmp with it.
chmod 1777 /tmp
mount -t cgroup2 none /sys/fs/cgroup 2>/dev/null || true

cmdline_value() {
	local key=$1 word
	for word in $(cat /proc/cmdline); do
		case $word in "$key="*) echo "${word#*=}"; return 0 ;; esac
	done
	return 1
}

hostname "$(cmdline_value ytimesy.hostname || echo workspace)"
ip link set lo up
if address=$(cmdline_value ytimesy.ip); then
	ip link set eth0 up
	ip addr add "$address" dev eth0
	if gateway=$(cmdline_value ytimesy.gw); then ip route add default via "$gateway" dev eth0; fi
fi
if dns=$(cmdline_value ytimesy.dns); then echo "nameserver $dns" > /etc/resolv.conf; fi

if disk=$(cmdline_value ytimesy.workdisk) && [ -b "$disk" ]; then
	mkdir -p /workspace
	mount -t ext4 -o noatime "$disk" /workspace || log "cannot mount $disk at /workspace"
fi
# The host agent runs every command as `agent` and expects /workspace to be its own.
if id agent >/dev/null 2>&1; then
	install -d -o agent -g agent /workspace
	install -d -o agent -g agent /home/agent
fi

supervise() {
	local name=$1
	shift
	while :; do
		"$@"
		log "$name exited ($?), restarting"
		sleep 1
	done
}

start_bridge() {
	if command -v socat >/dev/null 2>&1; then
		exec socat "VSOCK-LISTEN:5000,fork,reuseaddr" "UNIX-CONNECT:$GUESTD_SOCKET"
	fi
	exec python3 "$GUESTD_DIR/vsock-bridge.py" --vsock-port 5000 --target "$GUESTD_SOCKET"
}

supervise guestd node "$GUESTD_DIR/guestd.mjs" --listen "$GUESTD_SOCKET" --default-user agent &
supervise vsock-bridge start_bridge &

log "guest ready"
# guestd's shutdown request ends the VM (reboot -f); until then PID 1 only waits.
while :; do
	wait
	sleep 1
done
