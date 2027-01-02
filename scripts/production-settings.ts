import { productionToolsSnapshotId } from "./production-tools-image";

/**
 * The fixed runtime settings production always deploys with, kept apart from
 * scripts/deploy-production.ts (which has deployment side effects) so they
 * can be tested.
 */

/**
 * Retention only enrolls agent VMs created at or after this instant. Production
 * had no VMs before launch, so every production VM is enrolled.
 */
export const PRODUCTION_RETENTION_ENROLL_AFTER = "2026-10-01T00:00:00.000Z";

/**
 * Settings the deploy takes from the project's environment (project secrets,
 * not the shared production env bundle) and gives the edge Worker as they are,
 * when set: the EC2 workspace hosts' tunnel token and the owner-trial switches
 * (docs/workspace-placement.md). A name not on this list is never forwarded,
 * and with none set no EC2 setting reaches the Worker (EC2 stays off).
 */
export const PROJECT_FORWARDED_SETTINGS = [
	"WORKSPACE_HOST_TUNNEL_API_TOKEN",
	"YTIMESY_EC2_WORKSPACES",
	"YTIMESY_EC2_WORKSPACE_USERS",
	"YTIMESY_EC2_PREFER_USERS",
	"YTIMESY_WORKSPACE_HOSTS_FROM_DATABASE",
	// The AWS origin's shared signing secrets (docs/aws-origin-runbook.md): the same
	// values the origin holds, so the Worker's shim routes accept its signed calls.
	"ORIGIN_SHIM_SECRET",
	"YTIMESY_ORIGIN_SIGNING_SECRET",
	// The turn boxes' edge keys and scope: the same values on the Worker and the origin
	// (the origin serves /box/v1 with them). Rotated 2026-12-02: the originals were
	// write-only Worker secrets nobody had a copy of.
	"TURN_BOX_EDGE_PRIVATE_KEY",
	"TURN_BOX_EDGE_PUBLIC_KEY",
	"YTIMESY_BOX_TURN_USERS",
	"TURN_BOX_AWS_ACCOUNT_ID",
	// Load tests: the one extra model origin a flagged load user's turn may reach
	// (load-model-origin.ts). It must be on the edge Worker, which serves the box model proxy.
	"YTIMESY_LOAD_MODEL_ORIGIN",
	// Who gets "make the app your own" (src/domain/customization-flag.ts): user ids
	// or emails, or "*". Unset (the default): nobody, and none of it shows.
	"YTIMESY_CUSTOMIZATION_USERS",
	// Sign in with Apple in the phone app (src/server/auth/apple-sign-in.ts): all
	// three or none.
	"APPLE_TEAM_ID",
	"APPLE_SIGN_IN_KEY_ID",
	"APPLE_SIGN_IN_PRIVATE_KEY",
	// The box of every agent on an iPhone's Lock Screen (apple-push.ts), with APPLE_TEAM_ID.
	"APPLE_PUSH_KEY_ID",
	"APPLE_PUSH_PRIVATE_KEY",
] as const;

/** The EC2 owner-trial lists, whose ids must be production user ids. */
const EC2_TRIAL_USER_LISTS = [
	"YTIMESY_EC2_WORKSPACE_USERS",
	"YTIMESY_EC2_PREFER_USERS",
] as const;

/** Every user id the EC2 trial settings name ("*" is not an id). */
export function ec2TrialUserIds(
	env: Readonly<Record<string, string | undefined>>,
): string[] {
	return [
		...new Set(
			EC2_TRIAL_USER_LISTS.flatMap((name) =>
				(env[name] ?? "").split(",").map((id) => id.trim()),
			).filter(
				// "*" and the load user family (a prefix no real user id can match) name no one to check.
				(id) => id && id !== "*" && id !== "ytimesy-load-*",
			),
		),
	];
}

/**
 * Refuses a deploy whose EC2 trial names a user id production does not have.
 * On 2026-11-30 the trial named the owner's development user id: placement
 * read it as "not in the rollout" and put the owner on Freestyle, silently.
 * The message counts the ids; it never prints them.
 */
export function assertEc2TrialUsersExist(
	env: Readonly<Record<string, string | undefined>>,
	existing: ReadonlySet<string>,
) {
	const missing = ec2TrialUserIds(env).filter((id) => !existing.has(id));
	if (missing.length)
		throw new Error(
			`The EC2 trial (YTIMESY_EC2_WORKSPACE_USERS / YTIMESY_EC2_PREFER_USERS) names ${missing.length} user id(s) that production does not have (likely the development id). Set the project secrets YTIMESY_EC2_WORKSPACE_USERS and YTIMESY_EC2_PREFER_USERS to the owner's production user id (auth_user in the production database), or override both for this deploy.`,
		);
}

/**
 * Local chats (the desktop app, docs/local-execution.md): given to BOTH Workers
 * as secret bindings in the same upload as the rest (never wrangler vars). Only
 * names that are set are forwarded: unset YTIMESY_LOCAL_DEVICES leaves the
 * feature off. YTIMESY_DEVICE_EDGE_URL is forwarded only when given (the code
 * defaults it to https://edge.ytimesy.com for ytimesy.com). The box key pair
 * (TURN_BOX_EDGE_PRIVATE_KEY / PUBLIC_KEY) that the web Worker signs device
 * identities with and the edge verifies is NOT listed here: it is in
 * PROJECT_FORWARDED_SETTINGS, which reaches both Workers' secrets upload once.
 */
export const LOCAL_CHAT_SETTINGS = [
	"YTIMESY_LOCAL_DEVICES",
	// Whose chats stay on their computer, and whose computers the web lists
	// live: the app asks the Workers for both ('*' or a list of user ids;
	// local-only also needs local-first).
	"YTIMESY_LOCAL_FIRST",
	"YTIMESY_LOCAL_ONLY",
	"YTIMESY_DEVICE_EDGE_URL",
] as const;

export function localChatSettings(
	env: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
	return Object.fromEntries(
		LOCAL_CHAT_SETTINGS.flatMap((name) => {
			const value = env[name]?.trim();
			return value ? [[name, value] as const] : [];
		}),
	);
}

function projectForwardedSettings(
	env: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
	return Object.fromEntries(
		PROJECT_FORWARDED_SETTINGS.flatMap((name) => {
			const value = env[name]?.trim();
			return value ? [[name, value] as const] : [];
		}),
	);
}

export function productionRuntimeSettings(
	env: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
	return {
		...projectForwardedSettings(env),
		// Set here, not in a wrangler vars block (that breaks the generated types).
		YTIMESY_ENVIRONMENT: "production",
		// Image and SDK ship as one approved pair, not a stale environment override.
		YTIMESY_TOOLS_SNAPSHOT_ID: productionToolsSnapshotId(),
		GIT_PROXY_ENABLED: "1",
		MODEL_EXECUTION_ENABLED: "1",
		ENVIRONMENT_EXECUTION_ENABLED: "1",
		BACKGROUND_EXECUTION_ENABLED: "1",
		YTIMESY_BACKGROUND_CRON_ENABLED: "1",
		YTIMESY_MODEL_EXECUTION_TARGET: "durable-object",
		// Production meters regardless (usage-admission.ts); kept explicit.
		YTIMESY_INFRASTRUCTURE_ADMISSION: "true",
		// Recycling stopped on 2026-11-11: idle VMs stay paused and Freestyle
		// deletes them after 90 days unused (docs/workspace-retention.md). This
		// stays on only so chats recycled before then restore from, and expire,
		// their snapshots. Turn it off once none is left in phase 'retained'.
		YTIMESY_WORKSPACE_RETENTION: "true",
		YTIMESY_RETENTION_ENROLL_AFTER:
			env.YTIMESY_RETENTION_ENROLL_AFTER || PRODUCTION_RETENTION_ENROLL_AFTER,
		// New chat, environment and job objects start near the production database
		// (Supabase us-east-2, Ohio); see src/server/edge/durable-object-location.ts.
		YTIMESY_DURABLE_OBJECT_LOCATION_HINT:
			env.YTIMESY_PRODUCTION_DURABLE_OBJECT_LOCATION_HINT || "enam",
		// Auth email goes out through the EMAIL send_email binding (wrangler config).
		AUTH_EMAIL_FROM: env.AUTH_EMAIL_FROM || "noreply@ytimesy.com",
		// Claude Code runs push their output to the chat object, which sleeps
		// between batches (src/domain/claude-feed.ts). "0" turns it off.
		YTIMESY_CLAUDE_FEED: env.YTIMESY_CLAUDE_FEED === "0" ? "0" : "1",
		// A Claude run on a runner box serves its workspace tools itself, with
		// a token for that one VM (docs/claude-code-placement.md). "0" turns it off.
		YTIMESY_CLAUDE_BOX_TOOLS: env.YTIMESY_CLAUDE_BOX_TOOLS === "0" ? "0" : "1",
		// A turn's VM pauses while the model thinks (thinking-pause.ts). "false" turns it off.
		YTIMESY_PAUSE_VM_WHILE_THINKING:
			env.YTIMESY_PAUSE_VM_WHILE_THINKING === "false" ? "false" : "true",
		// Turn boxes use the AWS origin only when a URL is given here
		// (docs/aws-origin-runbook.md step 4). "off" is written explicitly: an unset
		// Worker secret keeps its old value, so leaving it out would not revert.
		// 2026-12-02: the origin refused Claude turns ("claude:disabled"), so boxes
		// are back on the Worker until its Claude relay settings are published.
		YTIMESY_ORIGIN_URLS: env.YTIMESY_ORIGIN_URLS || "off",
		// Where boxes wait for work: an idle box asks four times a second, which was
		// most of the Worker's CPU. Their turns' own calls stay on the Worker. The
		// boxes that do so: instance ids, or "*". "off" sends them all back.
		YTIMESY_CLAIM_ORIGIN_URLS:
			env.YTIMESY_CLAIM_ORIGIN_URLS || "https://origin.ytimesy.com",
		YTIMESY_CLAIM_ORIGIN_BOXES:
			env.YTIMESY_CLAIM_ORIGIN_BOXES || "i-0900e9f256bd92d89",
		// EC2 workspace hosts admit by real memory (infra/workspace-host/density.mjs), about 40 per
		// host in practice; the daily cap covers a small fleet (3 hosts at $1.008/h is $72 a day).
		YTIMESY_EC2_SLOTS_PER_HOST: env.YTIMESY_EC2_SLOTS_PER_HOST || "40",
		YTIMESY_EC2_DAILY_BUDGET_USD: env.YTIMESY_EC2_DAILY_BUDGET_USD || "80",
		// Daily Freestyle allowance in metered dollars: past it, new workspaces go to the cheaper EC2 until the next UTC day.
		// "0" is off (an unset Worker secret keeps its old value, so off is written explicitly). Set it to the Freestyle
		// credit left divided by the days until it ends (2026-12-05: about 9300 over the 100 days to 2027-03-15 is 93).
		YTIMESY_FREESTYLE_DAILY_ALLOWANCE_USD:
			env.YTIMESY_FREESTYLE_DAILY_ALLOWANCE_USD || "0",
		// Load-test fault injection: "on" refuses load users a Freestyle machine (never real users). Written "off" explicitly.
		YTIMESY_LOAD_FREESTYLE_REFUSE:
			env.YTIMESY_LOAD_FREESTYLE_REFUSE === "on" ? "on" : "off",
		YTIMESY_USER_RUNNING_CEILING: env.YTIMESY_USER_RUNNING_CEILING || "40",
	};
}

/**
 * Server analytics and exception capture read POSTHOG_PROJECT_TOKEN
 * (src/server/adapters/analytics.ts); the browser bundle reads
 * VITE_POSTHOG_PROJECT_TOKEN at build time. An older name, POSTHOG_KEY, was
 * deployed but never read, so production silently had no analytics.
 */
export function productionAnalyticsSettings(
	env: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
	if (env.POSTHOG_KEY && !env.POSTHOG_PROJECT_TOKEN)
		throw new Error(
			"POSTHOG_KEY is not read by the app; rename it to POSTHOG_PROJECT_TOKEN.",
		);
	const missing = [
		"POSTHOG_PROJECT_TOKEN",
		"VITE_POSTHOG_PROJECT_TOKEN",
	].filter((name) => !env[name]?.trim());
	if (missing.length)
		throw new Error(
			`Production deployment is missing ${missing.join(", ")} (PostHog project token; analytics and error capture).`,
		);
	return {
		POSTHOG_PROJECT_TOKEN: env.POSTHOG_PROJECT_TOKEN as string,
		POSTHOG_HOST: env.POSTHOG_HOST || "https://us.i.posthog.com",
		// Account deletion removes the PostHog person (person:write key);
		// without them it logs the person as a leftover.
		...Object.fromEntries(
			(["POSTHOG_PERSONAL_API_KEY", "POSTHOG_PROJECT_ID"] as const)
				.filter((name) => env[name]?.trim())
				.map((name) => [name, env[name] as string]),
		),
	};
}

/**
 * The clean environment scripts/deploy-production-from-secret.ts gives the
 * deploy: only these names, so a chat's own settings cannot win over
 * production's. A name the deploy needs and this leaves out is simply missing.
 */
export function secretDeployEnvironment(
	env: Readonly<Record<string, string | undefined>>,
	overlay: string | null,
): Record<string, string | undefined> {
	return {
		PATH: env.PATH,
		HOME: env.HOME,
		// The servers' own Node, for what they load (server-node.ts).
		SERVER_NODE: env.SERVER_NODE,
		CLOUDFLARE_API_TOKEN: env.CLOUDFLARE_DEPLOY_TOKEN,
		// The migration check (scripts/db-migrate.ts) reads the certificate
		// itself; --preflight-only never reaches it.
		SUPABASE_CA_CERT: env.SUPABASE_CA_CERT,
		YTIMESY_GO_LIVE: "1",
		// Who uploads the Workers, and the one-time takeover of Workers made
		// before the infra/alchemy stacks existed (docs/infrastructure-as-code.md).
		...(env.YTIMESY_DEPLOY_ENGINE
			? { YTIMESY_DEPLOY_ENGINE: env.YTIMESY_DEPLOY_ENGINE }
			: {}),
		...(env.YTIMESY_INFRA_ADOPT
			? { YTIMESY_INFRA_ADOPT: env.YTIMESY_INFRA_ADOPT }
			: {}),
		// The EC2 workspace host settings (the tunnel token and the owner-trial
		// switches): only these names, only when the project has them.
		...Object.fromEntries(
			PROJECT_FORWARDED_SETTINGS.flatMap((name) =>
				env[name] ? [[name, env[name]]] : [],
			),
		),
		// The workspace hosts' Cloudflare Tunnels (infra/alchemy/src/workspace-host-tunnels.ts): off unless "true".
		...(env.YTIMESY_WORKSPACE_HOST_TUNNELS
			? {
					YTIMESY_WORKSPACE_HOST_TUNNELS: env.YTIMESY_WORKSPACE_HOST_TUNNELS,
				}
			: {}),
		...(overlay ? { YTIMESY_PRODUCTION_OVERLAY: overlay } : {}),
		// The AWS origin is published by the deploy itself, from the settings it
		// computes for the web Worker (deploy-production.ts publishOrigin): off
		// unless asked for ("env": settings only; "1": settings and release).
		...(env.YTIMESY_ORIGIN_PUBLISH
			? {
					YTIMESY_ORIGIN_PUBLISH: env.YTIMESY_ORIGIN_PUBLISH,
					...Object.fromEntries(
						Object.entries(env).filter(([name]) =>
							/^(AWS_[A-Z_]+|YTIMESY_ORIGIN_SET_[A-Z0-9_]+)$/.test(name),
						),
					),
				}
			: {}),
	};
}

/**
 * What publishing the AWS origin runs with: the settings the deploy computed,
 * AWS access, and the public VITE_ values its own web build embeds. The origin
 * serves the site's visitors; built without VITE_POSTHOG_PROJECT_TOKEN it
 * recorded none of them from 2026-12-20 to 2026-12-25.
 */
export function originPublishEnvironment(
	env: Readonly<Record<string, string | undefined>>,
	runtime: Readonly<Record<string, string>>,
): Record<string, string | undefined> {
	return {
		PATH: env.PATH,
		HOME: env.HOME,
		SUPABASE_CA_CERT: env.SUPABASE_CA_CERT,
		SERVER_NODE: env.SERVER_NODE,
		YTIMESY_ORIGIN_RUNTIME_JSON: JSON.stringify(runtime),
		...Object.fromEntries(
			Object.entries(env).filter(([name]) =>
				/^(AWS_[A-Z_]+|YTIMESY_ORIGIN_SET_[A-Z0-9_]+|YTIMESY_BUILD_ID|VITE_POSTHOG_[A-Z_]+)$/.test(
					name,
				),
			),
		),
	};
}

/** Refuses a built release whose browser files do not hold the analytics key. */
export function assertBuiltAnalytics(
	token: string | undefined,
	files: Iterable<string>,
) {
	if (!token?.trim())
		throw new Error(
			"The origin's web build requires VITE_POSTHOG_PROJECT_TOKEN (browser analytics and error capture).",
		);
	for (const file of files) if (file.includes(token)) return;
	throw new Error(
		"The built site does not hold the browser analytics key: no visitor would be recorded. Nothing was published.",
	);
}

/** A production web build without the browser PostHog token ships blind. */
export function assertProductionBuildAnalytics(
	env: Readonly<Record<string, string | undefined>>,
) {
	if (env.CLOUDFLARE_ENV !== "production") return;
	if (!env.VITE_POSTHOG_PROJECT_TOKEN?.trim())
		throw new Error(
			"Production web build requires VITE_POSTHOG_PROJECT_TOKEN (browser analytics and error capture).",
		);
}

/**
 * Launch gate on a production wrangler config: workers_dev stays off and the
 * web Worker has no route until the owner says go live. The one exception is
 * the edge executor's own custom domain (docs/guest-hostname-design.md), which
 * VM guests use for the signed Git proxy: exactly one route, a custom domain
 * whose host is YTIMESY_GIT_PROXY_URL's, never the app's hostname.
 */
export function assertProductionRoutes(input: {
	readonly file: string;
	readonly text: string;
	readonly gitProxyUrl: string;
	readonly appUrl: string;
	/** YTIMESY_GO_LIVE=1: the owner's go-live for this deploy. */
	readonly goLive?: boolean;
}) {
	const production = input.text.slice(input.text.indexOf('"production"'));
	const refuse = (reason: string) =>
		new Error(`${input.file} production ${reason}`);
	if (!/"workers_dev":\s*false/.test(production))
		throw refuse("must keep workers_dev off.");
	if (/"route"\s*:/.test(production))
		throw refuse("must not set a route; only the executor custom domain.");
	const declared = production.match(/"routes"\s*:/g)?.length ?? 0;
	if (!declared) return;
	if (input.file !== "wrangler.edge-executor.jsonc") {
		// Go live: the web Worker may serve exactly the app host, and only when
		// the owner says so for this deploy (YTIMESY_GO_LIVE=1).
		if (!input.goLive) throw refuse("must have no routes until launch.");
		const block = production.match(/"routes"\s*:\s*(\[[^\]]*\])/)?.[1];
		let parsed: unknown = null;
		try {
			parsed = block ? JSON.parse(block) : null;
		} catch {}
		const appHost = new URL(input.appUrl).host;
		const only =
			Array.isArray(parsed) && parsed.length === 1 ? parsed[0] : null;
		if (
			declared !== 1 ||
			!only ||
			typeof only !== "object" ||
			Object.keys(only).sort().join(",") !== "custom_domain,pattern" ||
			(only as { custom_domain: unknown }).custom_domain !== true ||
			(only as { pattern: unknown }).pattern !== appHost
		)
			throw refuse(
				`may only route the app host ${appHost} (APP_URL): [{ "pattern": "${appHost}", "custom_domain": true }].`,
			);
		return;
	}
	const blocks = [...production.matchAll(/"routes"\s*:\s*(\[[^\]]*\])/g)];
	let routes: unknown;
	try {
		routes = declared === 1 && blocks.length === 1 && JSON.parse(blocks[0][1]);
	} catch {
		routes = null;
	}
	const host = new URL(input.gitProxyUrl).host;
	const route = Array.isArray(routes) && routes.length === 1 ? routes[0] : null;
	if (
		!route ||
		typeof route !== "object" ||
		Object.keys(route).sort().join(",") !== "custom_domain,pattern" ||
		(route as { custom_domain: unknown }).custom_domain !== true ||
		(route as { pattern: unknown }).pattern !== host ||
		host === new URL(input.appUrl).host
	)
		throw refuse(
			`may only route its custom domain ${host} (YTIMESY_GIT_PROXY_URL): [{ "pattern": "${host}", "custom_domain": true }].`,
		);
}

/**
 * Whether the app host is served by the AWS origin: its DNS record is a CNAME to
 * a Cloudflare tunnel (docs/aws-origin-runbook.md, cutover step 5). While the
 * Worker holds the custom domain the record is a proxied AAAA instead. The
 * deploy asks this to know whether the origin must be published with it.
 */
export function appHostOnTunnel(
	records: readonly {
		readonly type: string;
		readonly name: string;
		readonly content: string;
	}[],
	host: string,
): boolean {
	return records.some(
		(record) =>
			record.type === "CNAME" &&
			record.name.toLowerCase() === host.toLowerCase() &&
			record.content.toLowerCase().endsWith(".cfargotunnel.com"),
	);
}
