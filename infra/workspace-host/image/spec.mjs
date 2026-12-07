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

/**
 * The CPU architectures a host can have. x86_64 is every pin above, unchanged. aarch64 (Graviton bare metal, e.g.
 * m7g.metal) has its own Firecracker release (same version) and the arm64 kernels Firecracker's CI publishes beside the
 * x86_64 ones, and its own folder and manifest in the release bucket so a host never takes the other architecture's files.
 */
export const ARCHES = ["x86_64", "aarch64"];

const ARCH_NAMES = { x86_64: "x86_64", amd64: "x86_64", x64: "x86_64", aarch64: "aarch64", arm64: "aarch64" };

/** "x86_64" or "aarch64" from any of the names platforms use (uname, dpkg, Node). */
export function normalizeArch(value) {
	const name = String(value ?? "").trim().toLowerCase();
	if (!name) throw new Error("No CPU architecture given (x86_64 or aarch64).");
	const arch = ARCH_NAMES[name];
	if (!arch) throw new Error(`Unsupported CPU architecture ${name}: use x86_64 or aarch64.`);
	return arch;
}

/** This host's architecture: YTIMESY_FC_ARCH when set (tests, a build for another machine), else the one Node runs on. */
export function detectArch(env = process.env, nodeArch = process.arch) {
	return normalizeArch(env.YTIMESY_FC_ARCH?.trim() || nodeArch);
}

const FIRECRACKER_ARM = {
	// sha256 of firecracker-v1.10.1-aarch64.tgz (the release's own .sha256.txt, fetched 2026-12-06).
	tarballSha256: "9e3641071de140979afaac0c52fdc107baeba398bdb5709c12f77ee469207fcd",
	kernelBase: "https://s3.amazonaws.com/spec.ccfc.min/firecracker-ci/v1.10/aarch64",
};

/** The Firecracker release, its tarball layout and the guest kernel for one architecture. */
export function firecrackerFor(arch = "x86_64") {
	const name = normalizeArch(arch);
	const base = name === "x86_64" ? FIRECRACKER : { ...FIRECRACKER, ...FIRECRACKER_ARM };
	return {
		...base,
		arch: name,
		tarball: `firecracker-${base.version}-${name}.tgz`,
		releaseDir: `release-${base.version}-${name}`,
		firecrackerFile: `firecracker-${base.version}-${name}`,
		jailerFile: `jailer-${base.version}-${name}`,
	};
}

/** Where one architecture's guest artifacts live in the release bucket (x86_64: exactly ARTIFACTS). */
export function artifactsFor(arch = "x86_64") {
	if (normalizeArch(arch) === "x86_64") return ARTIFACTS;
	return { ...ARTIFACTS, prefix: `${ARTIFACTS.prefix}aarch64/`, manifestKey: `${ARTIFACTS.prefix}latest-aarch64.json` };
}

/**
 * The guest's kernel command line. Firecracker's own arm guide adds keep_bootcon to the x86 line (the early console stays
 * until the 8250 serial takes over); the rest, ttyS0 included, is the same on both. reboot=k and panic=1 make a guest
 * reset end the VM (the VMM treats the reset as a stop on both architectures).
 */
export function bootArgsFor(arch = "x86_64") {
	const common = "console=ttyS0 quiet loglevel=3 reboot=k panic=1 pci=off";
	return normalizeArch(arch) === "aarch64" ? `keep_bootcon ${common}` : common;
}

/** ELF e_machine of a program built for each architecture (the guest image's programs must match the host's). */
export const ELF_MACHINE = { x86_64: 0x3e, aarch64: 0xb7 };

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

/** What the arm64 guest kernel needs beyond KERNEL_REQUIRED: Firecracker on arm64 builds its machine from these. */
const KERNEL_REQUIRED_ARM = {
	CONFIG_ARM64: "the architecture itself (a build for another one would not boot)",
	CONFIG_VIRTIO_MMIO: "Firecracker's disks, network and vsock are virtio devices on the memory-mapped bus (there is no PCI)",
	CONFIG_SERIAL_OF_PLATFORM: "the 8250 serial port Firecracker describes in the device tree (the boot log and ttyS0)",
	CONFIG_RTC_DRV_PL031: "the real-time clock Firecracker provides on arm64 (the guest's wall clock after a pause)",
	CONFIG_ARM_GIC_V3: "the interrupt controller Firecracker gives the guest on Graviton hosts",
	CONFIG_ARM_ARCH_TIMER: "the generic timer every arm64 guest keeps time with",
};

/** The kernel options a guest needs on one architecture, each with why (x86_64: exactly KERNEL_REQUIRED). */
export function kernelRequiredFor(arch = "x86_64") {
	return normalizeArch(arch) === "aarch64" ? { ...KERNEL_REQUIRED, ...KERNEL_REQUIRED_ARM } : KERNEL_REQUIRED;
}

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
