// What a Firecracker workspace host needs, in one place: the Firecracker release, the guest kernel, the guest
// root filesystem and where they are stored. The build scripts, the host setup script and the tests all read
// this file, so a version bump is one edit.

export const FIRECRACKER = {
	version: "v1.10.1",
	// sha256 of firecracker-v1.10.1-x86_64.tgz (checked 2026-12-06 against the release's own .sha256.txt).
	tarballSha256: "36112969952b0e34fadcfca769d48a55dc22cbba99af17e02bd0e24fc35adc77",
	release: "https://github.com/firecracker-microvm/firecracker/releases/download",
	// The kernels Firecracker's CI publishes for this release line (guest kernels 5.10 and 6.1 are supported).
	kernelBase: "https://s3.amazonaws.com/spec.ccfc.min/firecracker-ci/v1.10/x86_64",
	kernel: "vmlinux-6.1.102",
};

/** The private bucket the origin servers already read their releases from; hosts get a read grant on one prefix. */
export const ARTIFACTS = {
	bucket: "ytimesy-origin-releases",
	prefix: "workspace-host-fc/",
	region: "us-east-1",
	manifestKey: "workspace-host-fc/latest.json",
};

/** Where a Firecracker host keeps its state: one XFS volume (reflink) so a disk copy for a fork costs no data. */
export const HOST_PATHS = {
	root: "/var/lib/ytimesy-fc",
	images: "/var/lib/ytimesy-fc/images",
	machines: "/var/lib/ytimesy-fc/machines",
	kernel: "/var/lib/ytimesy-fc/images/vmlinux",
	baseImage: "/var/lib/ytimesy-fc/images/base.ext4",
	firecracker: "/usr/local/bin/firecracker",
	jailer: "/usr/local/bin/jailer",
};

/** The address block the host hands to guests (one /30 each, routed through the host); the host firewall is written against it. */
export const GUEST_NETWORK = { cidr: "172.30.0.0/16", metadata: "169.254.169.254" };

/** Kernel options the guest needs, each with why. Checked against the .config published beside the kernel. */
export const KERNEL_REQUIRED = {
	CONFIG_VSOCKETS: "host to guest channel (guestd)",
	CONFIG_VIRTIO_VSOCKETS: "host to guest channel (guestd)",
	CONFIG_VIRTIO_BLK: "root and workspace disks",
	CONFIG_VIRTIO_NET: "network for installs and git",
	CONFIG_VIRTIO_BALLOON: "hand idle guest memory back to the host",
	CONFIG_MEMORY_BALLOON: "the balloon driver core (guest memory returned to the host when a machine idles)",
	CONFIG_COMPACTION: "/proc/sys/vm/compact_memory, used when an idle guest is trimmed",
	CONFIG_EXT4_FS: "root filesystem",
	CONFIG_OVERLAY_FS: "container tooling inside a workspace",
	CONFIG_TMPFS: "/run, /dev/shm",
	CONFIG_DEVTMPFS: "/dev",
	CONFIG_UNIX98_PTYS: "terminals",
	CONFIG_INOTIFY_USER: "file watchers (vite, tsc --watch)",
	CONFIG_CGROUPS: "cgroup v2 for tools that read it",
	CONFIG_MEMCG: "memory accounting",
	CONFIG_CGROUP_PIDS: "process limits",
	CONFIG_CGROUP_SCHED: "cpu accounting",
	CONFIG_CFS_BANDWIDTH: "cpu limits",
	CONFIG_NAMESPACES: "browser and container sandboxes",
	CONFIG_USER_NS: "browser sandboxes",
	CONFIG_PID_NS: "browser sandboxes",
	CONFIG_NET_NS: "browser sandboxes",
	CONFIG_NETFILTER: "firewall tools inside a workspace",
	CONFIG_NF_NAT: "firewall tools inside a workspace",
	CONFIG_SERIAL_8250_CONSOLE: "boot log on the serial console",
	CONFIG_BINFMT_ELF: "programs",
	CONFIG_FUTEX: "threads",
	CONFIG_EPOLL: "node, nginx",
	CONFIG_EVENTFD: "node",
};

/**
 * What the built guest filesystem must hold (paths relative to its root). infra/workspace-host/guestd/init.sh and
 * guestd.mjs expect each; build-rootfs.sh checks the finished image against this list with `debugfs`.
 */
export const ROOTFS_REQUIRED = {
	files: [
		"/sbin/ytimesy-init",
		"/usr/local/lib/guestd/guestd.mjs",
		"/usr/local/lib/guestd/vsock-bridge.py",
		"/usr/bin/node",
		"/usr/bin/python3",
		"/usr/bin/git",
		"/usr/bin/sudo",
		"/usr/bin/tmux",
		"/usr/bin/rg",
		"/usr/bin/jq",
		"/usr/bin/socat",
		"/usr/bin/script",
		"/usr/bin/setsid",
		"/usr/bin/tar",
		"/usr/bin/pgrep",
		"/bin/bash",
		"/bin/ip",
		"/etc/sudoers.d/agent",
		"/etc/passwd",
	],
	directories: ["/workspace", "/home/agent", "/run", "/proc", "/sys", "/dev", "/tmp"],
	/** Lines that must appear in /etc/passwd. */
	passwd: [/^agent:x:1000:1000:/],
};

/** Disk image sizes: the root disk is sparse; its apparent size is the most a workspace can use unless it is grown. */
export const IMAGE = {
	/** The base root disk a workspace starts from: big enough to build it, small enough to copy-on-write fast. */
	baseGiB: 8,
	label: "ytimesy-fc",
};
