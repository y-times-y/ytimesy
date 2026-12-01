/** The workspace host fleet (aws-hosts.run.ts): new names, nothing shared with the turn boxes. */
export const WORKSPACE_HOSTS = {
	// Its own role: a workspace host must never carry the turn box identity
	// (ytimesy-box) the edge's box enrollment accepts.
	role: "ytimesy-workspace-host",
	group: "ytimesy-workspace-host",
	template: "ytimesy-workspace-host",
	logGroup: "/ytimesy/workspace-host",
	// x86, the cheapest 16 vCPU / 64 GiB spot type in us-east-1 when chosen.
	instanceType: "m6i.4xlarge",
	rootGiB: 200,
	minSize: 0,
	// One host for the owner trial (docs/workspace-capacity-design.md); also the number of tunnel slots.
	maxSize: 1,
} as const;
