/** The workspace host fleet (aws-hosts.run.ts): new names, nothing shared with the turn boxes. */
export const WORKSPACE_HOSTS = {
	// Its own role: a workspace host must never carry the turn box identity
	// (ytimesy-box) the edge's box enrollment accepts.
	role: "ytimesy-workspace-host",
	group: "ytimesy-workspace-host",
	template: "ytimesy-workspace-host",
	logGroup: "/ytimesy/workspace-host",
	// On-demand m6i.2xlarge (8 vCPU, 32 GiB, $0.384/h) with a 100 GiB disk:
	// about $9.48 a day, under the $10 daily EC2 budget. Spot m6i.4xlarge was
	// reclaimed every 17-81 minutes and then had no capacity for 2 hours
	// (2026-11-30/12-01), so the owner trial runs on-demand.
	instanceType: "m6i.2xlarge",
	market: "on-demand" as "on-demand" | "spot",
	rootGiB: 100,
	/** What the host costs an hour: the instance and its disk (100 GiB gp3 at $0.08 a GiB-month). */
	hourlyUsd: 0.395,
	minSize: 0,
	// One host for the owner trial (docs/workspace-capacity-design.md); also the number of tunnel slots.
	maxSize: 1,
} as const;
