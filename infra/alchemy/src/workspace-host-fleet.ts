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
 * scaler (WORKSPACE_HOST_ASG, set by its user data) asks for one. Firecracker's nested virtualization exists only on
 * 8th-generation Intel instances (m8i, c8i, r8i); r8i.2xlarge has the same 8 vCPU and 64 GiB as the Docker hosts.
 */
export const WORKSPACE_HOSTS_FIRECRACKER = {
	group: "ytimesy-workspace-host-fc",
	template: "ytimesy-workspace-host-fc",
	instanceType: "r8i.2xlarge",
	/** The system disk: the OS and the agent. */
	rootGiB: 40,
	/** The data volume (XFS with reflink): every guest disk, the base image, the templates. */
	dataGiB: 500,
	dataDevice: "/dev/sdf",
	/** On-demand r8i.2xlarge ($0.556/h) and its 540 GiB of gp3 ($0.08 a GiB-month). */
	hourlyUsd: 0.615,
	minSize: 0,
	// The whole fleet: the same maximum as the Docker group. Both draw on the same 8 tunnel slots (a host takes a free
	// one when it enrolls), so the two groups together never serve more than 8 hosts.
	maxSize: 8,
	/** The release bucket prefix the hosts may read (infra/workspace-host/image/spec.mjs ARTIFACTS). */
	artifactBucket: "ytimesy-origin-releases",
	artifactPrefix: "workspace-host-fc/",
} as const;
