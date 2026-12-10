/**
 * The AWS origin (origin.run.ts): the Node processes that serve the edge's
 * CPU-heavy routes and the web app, so the Workers' CPU and request bill
 * stays at Workers Paid (docs/aws-origin-runbook.md). New names, nothing
 * shared with the turn boxes or the workspace hosts.
 */
/** The region the origin runs in (scripts/infra.ts sets AWS_REGION to it): where the live turn boxes are. */
export const ORIGIN_REGION = "us-east-1";

export const ORIGIN = {
	role: "ytimesy-origin",
	group: "ytimesy-origin",
	template: "ytimesy-origin",
	logGroup: "/ytimesy/origin",
	/** Release tarballs (content addressed); private, read by the instance role. */
	bucket: "ytimesy-origin-releases",
	/**
	 * Where the instance reads its settings (SSM Parameter Store, standard
	 * tier, $0): `<prefix>/tunnel-token` (written by the stack),
	 * `<prefix>/release`, `<prefix>/release-previous` and `<prefix>/env-rev` (the release pointer), and
	 * `<prefix>/env/<NAME>` (one SecureString per environment variable,
	 * written by scripts/publish-origin.ts). Names only; values never live in
	 * code.
	 */
	ssmPrefix: "/ytimesy/origin",
	hostname: "origin.ytimesy.com",
	tunnelName: "ytimesy-origin-production",
	/**
	 * ONE size constant. c7g.large is 2 ARM vCPU / 4 GiB, about $52.93 a month
	 * on demand. Sized from the owner's measurement: about 3 Worker-CPU cores
	 * on average at 100 users, and Node uses less (one long-lived database pool
	 * instead of a TLS handshake per socket), so start small and watch the
	 * CPU alarm.
	 *
	 * To grow: change this one value to c7g.xlarge (4 vCPU / 8 GiB,
	 * about $105.85 a month) or c7g.2xlarge, then roll the instance
	 * (docs/aws-origin-runbook.md, "Resize"). To add a second node instead,
	 * raise `desiredCapacity` on the group by hand: both connect the same
	 * tunnel, which spreads requests across them. Update `instanceMonthlyUsd` below so
	 * the runbook's cost line stays true.
	 */
	instanceType: "c7g.large",
	/** Instance on demand $0.0725/h x 730 h, c7g.large us-east-1 (list price, to re-check). */
	instanceMonthlyUsd: 52.93,
	rootGiB: 20,
	// Two instances always: the app host is served from here, and one instance
	// is a single point of failure. A page render is about 300 ms of one core
	// (a 100-user load test, 2026-12-03: 100 simultaneous page loads took 16 s
	// on two instances, linear in the load), so each instance renders about 3
	// pages a second.
	minSize: 2,
	// Room to grow by hand (raise the group's desired capacity); nothing scales
	// on its own, because scaling out raises the bill. The CPU alarm says when.
	maxSize: 8,
	/** The web server (`node .output/server/index.mjs`) and the edge origin (src/server/origin/main.ts). */
	webPort: 3000,
	edgePort: 8787,
	/** Releases kept on the instance, for rollback without a download. */
	keepReleases: 3,
} as const;

/**
 * The origin wakes and retires a workspace host group on demand (src/server/services/workspace-host-scaling.ts;
 * YTIMESY_EC2_HOST_GROUP names which). Its role may describe groups (Describe has no resource-level permissions) and
 * set the desired capacity of the named groups (the Docker one and the Firecracker one); it may not terminate
 * instances, change min/max, or touch any other group.
 */
export function originHostScalingPolicy(groups: string | readonly string[]) {
	const names = typeof groups === "string" ? [groups] : groups;
	const resources = names.map(
		(group) => `arn:aws:autoscaling:*:*:autoScalingGroup:*:autoScalingGroupName/${group}`,
	);
	return {
		Version: "2012-10-17",
		Statement: [
			{ Effect: "Allow", Action: ["autoscaling:DescribeAutoScalingGroups"], Resource: "*" },
			{
				Effect: "Allow",
				Action: ["autoscaling:SetDesiredCapacity"],
				Resource: resources.length === 1 ? (resources[0] as string) : resources,
			},
		],
	} as const;
}

/** SSM parameter names, one place so the stack, the policy, the script and the tests agree. */
export const ORIGIN_PARAMETERS = {
	tunnelToken: `${ORIGIN.ssmPrefix}/tunnel-token`,
	release: `${ORIGIN.ssmPrefix}/release`,
	/** The release before the current one, for `publish-origin.ts --rollback`. */
	releasePrevious: `${ORIGIN.ssmPrefix}/release-previous`,
	envRevision: `${ORIGIN.ssmPrefix}/env-rev`,
	/**
	 * A rolling release's gate: the instance ids allowed to apply the new
	 * release now ("*" or absent: all). Written by publish-origin.ts --rolling.
	 */
	rollout: `${ORIGIN.ssmPrefix}/rollout`,
	envPrefix: `${ORIGIN.ssmPrefix}/env/`,
} as const;

/**
 * The edge routes the origin process serves (src/server/origin/server.ts:
 * the box socket and API, the Claude relay, git and its grant, the DO
 * pass-through, and /health, its health check; the web server's is /healthz).
 * Everything else at the hostname is the web app. A
 * cloudflared `path` is a regular expression.
 */
export const EDGE_ORIGIN_PATH =
	"^/(box/v1|claude-code|git|machine-git/grant|delta|health)(/|$)";

/**
 * origin.ytimesy.com: the edge routes to the edge origin process, the rest to
 * the web server. Plain HTTP on localhost; Cloudflare terminates TLS and
 * WebSockets pass through.
 */
export function originIngress(
	hostname: string = ORIGIN.hostname,
	/** App hostnames (the rehearsal host, then ytimesy.com): the web server only. */
	appHostnames: readonly string[] = [],
) {
	return [
		{
			hostname,
			path: EDGE_ORIGIN_PATH,
			service: `http://127.0.0.1:${ORIGIN.edgePort}`,
		},
		{ hostname, service: `http://127.0.0.1:${ORIGIN.webPort}` },
		...appHostnames.map((app) => ({
			hostname: app,
			service: `http://127.0.0.1:${ORIGIN.webPort}`,
		})),
		{ service: "http_status:404" },
	];
}

/** The app hostnames the origin tunnel serves: the rehearsal host first (docs/aws-origin-runbook.md, cutover step 5). */
export const ORIGIN_APP_HOSTNAMES = ["app-test.ytimesy.com"] as const;

/**
 * App hostnames the tunnel serves whose DNS record this stack never creates:
 * ytimesy.com itself. Its record belongs to the Worker's custom domain today
 * and is replaced by a proxied CNAME to the tunnel in one reversible manual
 * step (docs/aws-origin-runbook.md, cutover step 5).
 */
export const ORIGIN_APP_INGRESS_ONLY = ["ytimesy.com"] as const;
