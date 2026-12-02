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
