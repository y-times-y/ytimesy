/** The workspace host fleet (aws-hosts.run.ts): new names, nothing shared with the turn boxes. */
export const WORKSPACE_HOSTS = {
	// Its own role: a workspace host must never carry the turn box identity
	// (ytimesy-box) the edge's box enrollment accepts.
	role: "ytimesy-workspace-host",
	group: "ytimesy-workspace-host",
	template: "ytimesy-workspace-host",
	logGroup: "/ytimesy/workspace-host",
	// On-demand r6i.2xlarge (8 vCPU, 64 GiB, $0.504/h) with a 500 GiB disk. Memory is what workspaces
	// use (admission follows it, infra/workspace-host/density.mjs), so the memory-heavy family; one
	// host carries about 60 resident workspaces and a few hundred stopped ones (their disk stays).
	// Spot m6i.4xlarge was reclaimed every 17-81 minutes and then had no capacity for 2 hours
	// (2026-11-30/12-01), so the fleet runs on-demand until workspaces survive a reclaim.
	instanceType: "r6i.2xlarge",
	market: "on-demand" as "on-demand" | "spot",
	rootGiB: 500,
	/** What the host costs an hour: the instance and its disk (500 GiB gp3 at $0.08 a GiB-month). */
	hourlyUsd: 0.559,
	minSize: 0,
	// Up to 8 hosts (the hosts scale the fleet themselves, infra/workspace-host/scaler.mjs); also the number of tunnel slots.
	maxSize: 8,
} as const;

/**
 * The opt-in Firecracker group (aws-hosts.run.ts with YTIMESY_WORKSPACE_HOSTS_FIRECRACKER=1): its own template and
 * group beside the Docker ones, created at 0 hosts and not named by any scaling rule until an operator or a host's own
 * scaler (WORKSPACE_HOST_ASG, set by its user data) asks for one.
 *
 * Bare metal, not nested virtualization (2026-12-06): on r8i.2xlarge with NestedVirtualization Firecracker VMs
 * vanished 15 to 70 times in 4 minutes under load (the host kernel logged kvm_intel "dump_invalid_vmcs", Firecracker
 * exited without a message) whatever the huge-page, balloon or KVM settings; on c7i.metal-24xl the same soak had 0
 * exits, 0 of 1571 exec failures and every check passed. m7i.metal-24xl (96 vCPU, 384 GiB, $4.8384/h) is the
 * cheapest x86 metal per GiB: about 390 workspaces at 900 MiB each, so one host serves the 100-user peak.
 */
export const WORKSPACE_HOSTS_FIRECRACKER = {
	group: "ytimesy-workspace-host-fc",
	template: "ytimesy-workspace-host-fc",
	instanceType: "m7i.metal-24xl",
	/**
	 * The group is a SPOT mixed-instances group over these x86 bare-metal types (aws-hosts.run.ts, firecrackerFleetPolicy):
	 * the first is the launch template's own. Spot medians over 2026-12-04..07: m7i.metal-24xl $1.22/h, c7i.metal-24xl
	 * $1.22/h, versus $4.84 and $4.28 on demand. Spot placement scores for two hosts were only 1 to 3 of 10 per type and
	 * zone, so capacity is thin and every type that has the CPU and RAM is offered; m5.metal and c5.metal are the older
	 * Intel generations (384 and 192 GiB) and a host's capacity follows its own memory (density.mjs), so a mixed fleet is
	 * safe. x86 only: the guest image is x86_64 (the arm64 path is a separate group, see image/spec.mjs).
	 */
	instanceTypes: ["m7i.metal-24xl", "c7i.metal-24xl", "m5.metal", "c5.metal"],
	/** The system disk: the OS and the agent. */
	rootGiB: 40,
	/**
	 * The data volume (XFS with reflink): every guest disk, the base image, the templates. Admission assumes 3 GiB of
	 * unique disk per workspace (infra/workspace-host/density.mjs): 1.25 TiB leaves room for ~400 of them plus the images.
	 */
	dataGiB: 1280,
	dataDevice: "/dev/sdf",
	/** gp3 provisioned above its baseline (3000 IOPS, 125 MiB/s): clones, checkouts and builds of a few hundred VMs share it. */
	dataIops: 6000,
	dataThroughputMiBps: 500,
	/**
	 * On-demand m7i.metal-24xl ($4.8384/h), its 1320 GiB of gp3 ($0.08 a GiB-month) and the provisioned IOPS
	 * ($0.005 each above 3000) and throughput ($0.04 per MiB/s above 125) a month: about $5.02 an hour.
	 */
	hourlyUsd: 5.02,
	/**
	 * The same host on spot at the m7i.metal-24xl median ($1.22/h) plus its disks (about $0.18/h): what a host costs while
	 * spot holds. At ~390 workspaces that is $0.0036 per workspace-hour, against $0.0093 for the container hosts. A fallback
	 * to on-demand (YTIMESY_WORKSPACE_HOSTS_FIRECRACKER_MARKET=on-demand) costs `hourlyUsd`.
	 */
	spotHourlyUsd: 1.4,
	minSize: 0,
	// At most two hosts: one carries ~390 workspaces, the second is headroom. Both groups draw on the same 8 tunnel slots
	// (a host takes a free one when it enrolls) and the origin wakes one group at a time (YTIMESY_EC2_HOST_GROUP).
	maxSize: 2,
	/** The release bucket prefix the hosts may read (infra/workspace-host/image/spec.mjs ARTIFACTS). */
	artifactBucket: "ytimesy-origin-releases",
	artifactPrefix: "workspace-host-fc/",
} as const;
