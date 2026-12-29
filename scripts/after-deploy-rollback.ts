/**
 * Reads and moves what production serves, for the after-deploy check
 * (scripts/after-deploy-check.ts): the Workers' versions through the
 * Cloudflare API, the AWS origin's release pointer through SSM, and the
 * build each host reports. Every call is injected (fetch, the AWS CLI, the
 * clock), so tests run it against fakes.
 *
 * A Worker goes back with a forced deployment of the versions it served
 * before. Cloudflare refuses a plain one (error 10220) when a secret changed
 * between the two versions, which every full deploy may do: it uploads its
 * secrets with the code. `wrangler versions deploy` never forces, so the
 * rollback of a deploy that changed a secret used to fail; this one does not.
 * Each version runs with the secrets it was uploaded with.
 */
import { ORIGIN, ORIGIN_PARAMETERS } from "../infra/alchemy/src/origin-fleet";
import {
	type BuildRead,
	buildsMatch,
	type RollbackOutcome,
	type RollbackPoint,
	type RollbackStep,
	rollbackPlan,
	rollbackVerified,
	type ServingState,
	type WorkerName,
} from "./after-deploy-plan";
import { acceptedBy, rollServers } from "./origin-rollout";
import type { ServingVersions } from "./production-deploy-steps";

const API = "https://api.cloudflare.com/client/v4";

export type Fetch = typeof fetch;
/** The AWS CLI: runs `aws <args>` and returns its standard output; throws when it fails. */
export type AwsCli = (args: readonly string[]) => string;

/** Where a target's hosts and Workers are. */
export type TargetHosts = {
	readonly name: "production" | "development";
	/** URLs that answer JSON with a `build` field; null when the target has no such host. */
	readonly site: string | null;
	readonly edge: string | null;
	readonly origin: string | null;
	readonly workers: Partial<Record<WorkerName, string>>;
	/** Whether the target has the AWS origin (its release pointer in SSM). */
	readonly hasOrigin: boolean;
};

export const PRODUCTION_HOSTS: TargetHosts = {
	name: "production",
	site: "https://ytimesy.com/api/version",
	edge: "https://edge.ytimesy.com/health",
	origin: "https://origin.ytimesy.com/healthz",
	workers: {
		edge: "ytimesy-edge-executor-production",
		web: "ytimesy-web-production",
	},
	hasOrigin: true,
};

type CloudflareEnvelope<T> = {
	success?: boolean;
	result?: T;
	errors?: { code?: number; message?: string }[];
};

async function cloudflare<T>(
	fetcher: Fetch,
	token: string,
	path: string,
	init: RequestInit = {},
): Promise<T> {
	const response = await fetcher(`${API}${path}`, {
		...init,
		headers: {
			authorization: `Bearer ${token}`,
			"content-type": "application/json",
			...(init.headers ?? {}),
		},
		signal: AbortSignal.timeout(30_000),
	});
	const body = (await response
		.json()
		.catch(() => ({}))) as CloudflareEnvelope<T>;
	if (!response.ok || body.success === false) {
		const error = body.errors?.[0];
		throw new Error(
			`Cloudflare answered ${response.status}${error ? ` (${error.code ?? "?"}: ${String(error.message ?? "").slice(0, 200)})` : ""}`,
		);
	}
	return body.result as T;
}

/** The one account the token may deploy to (the token sees exactly one). */
export async function cloudflareAccountId(fetcher: Fetch, token: string) {
	const accounts = await cloudflare<{ id: string }[]>(
		fetcher,
		token,
		"/accounts",
	);
	if (accounts.length !== 1)
		throw new Error(
			`The Cloudflare token sees ${accounts.length} accounts; expected exactly one.`,
		);
	return (accounts[0] as { id: string }).id;
}

/** The versions a Worker serves now, with their traffic split (the latest deployment). */
export async function workerVersions(
	fetcher: Fetch,
	token: string,
	accountId: string,
	script: string,
): Promise<ServingVersions> {
	const result = await cloudflare<{
		deployments?: {
			versions?: { version_id?: string; percentage?: number }[];
		}[];
	}>(
		fetcher,
		token,
		`/accounts/${accountId}/workers/scripts/${script}/deployments`,
	);
	return (result.deployments?.[0]?.versions ?? []).flatMap((row) =>
		typeof row.version_id === "string" &&
		typeof row.percentage === "number" &&
		row.percentage > 0
			? [{ versionId: row.version_id, percentage: row.percentage }]
			: [],
	);
}

/**
 * Puts a Worker on these versions at once, forced: Cloudflare refuses an
 * unforced deployment of a version whose secrets differ from the current
 * one's (10220), and every version keeps the secrets it was uploaded with.
 */
export async function deployWorkerVersions(input: {
	readonly fetcher: Fetch;
	readonly token: string;
	readonly accountId: string;
	readonly script: string;
	readonly versions: ServingVersions;
	readonly message: string;
}) {
	if (!input.versions.length) throw new Error("No versions to deploy.");
	await cloudflare(
		input.fetcher,
		input.token,
		`/accounts/${input.accountId}/workers/scripts/${input.script}/deployments?force=true`,
		{
			method: "POST",
			body: JSON.stringify({
				strategy: "percentage",
				versions: input.versions.map((v) => ({
					version_id: v.versionId,
					percentage: v.percentage,
				})),
				annotations: { "workers/message": input.message.slice(0, 100) },
			}),
		},
	);
}

/** The origin's release pointer (releases/<hash>.tgz), or null when none is published. */
export function readOriginRelease(aws: AwsCli): string | null {
	const value = aws([
		"ssm",
		"get-parameter",
		"--name",
		ORIGIN_PARAMETERS.release,
		"--query",
		"Parameter.Value",
		"--output",
		"text",
	]).trim();
	return /^releases\/[0-9a-f]{32}\.tgz$/.test(value) ? value : null;
}

/**
 * Points the origin back at a release, as publish-origin.ts --rollback does
 * but at the release recorded before the deploy (release-previous may name an
 * older one after several deploys). The servers take it one at a time, so the
 * site keeps answering. release-previous is left as it is.
 */
export async function pointOriginAt(
	aws: AwsCli,
	release: string,
	servers: readonly string[],
	clock: {
		readonly sleep: (ms: number) => Promise<unknown>;
		readonly now: () => number;
		readonly log?: (line: string) => void;
	},
) {
	if (!/^releases\/[0-9a-f]{32}\.tgz$/.test(release))
		throw new Error(`Not a release key: ${release}`);
	const put = (name: string, value: string) =>
		aws([
			"ssm",
			"put-parameter",
			"--name",
			name,
			"--value",
			value,
			"--type",
			"String",
			"--overwrite",
		]);
	const started = clock.now();
	await rollServers({
		...clock,
		servers,
		movePointer: () => {
			put(ORIGIN_PARAMETERS.release, release);
			put(ORIGIN_PARAMETERS.envRevision, new Date().toISOString());
		},
		setRollout: (value) => put(ORIGIN_PARAMETERS.rollout, value),
		reports: () => originReports(aws, release, started),
		// Two servers and the verification fit the step's 20 minutes.
		waitMs: 4 * 60_000,
	});
}

/** The origin servers in service now. */
export function originServersInService(aws: AwsCli): string[] {
	return JSON.parse(
		aws([
			"autoscaling",
			"describe-auto-scaling-groups",
			"--auto-scaling-group-names",
			ORIGIN.group,
			"--query",
			"AutoScalingGroups[0].Instances[?LifecycleState=='InService'].InstanceId",
			"--output",
			"json",
		]) || "[]",
	) as string[];
}

/** The servers whose update log says `release` is healthy (or failed) since `sinceMs`. */
export function originReports(aws: AwsCli, release: string, sinceMs: number) {
	const id = release.replace(/^releases\//, "").replace(/\.tgz$/, "");
	let lines: string[] = [];
	try {
		lines = JSON.parse(
			aws([
				"logs",
				"filter-log-events",
				"--log-group-name",
				ORIGIN.logGroup,
				"--start-time",
				String(sinceMs),
				"--filter-pattern",
				`"${id}"`,
				"--query",
				"events[].message",
				"--output",
				"json",
			]) || "[]",
		) as string[];
	} catch {
		lines = [];
	}
	return acceptedBy(lines, id);
}

async function readBuild(fetcher: Fetch, url: string | null) {
	if (!url) return null;
	try {
		const response = await fetcher(url, {
			headers: { "cache-control": "no-cache" },
			signal: AbortSignal.timeout(10_000),
		});
		if (!response.ok) return null;
		const build = ((await response.json()) as { build?: unknown }).build;
		return typeof build === "string" ? build : null;
	} catch {
		return null;
	}
}

/** The build each host reports now (null for a host that does not answer). */
export async function readBuilds(
	fetcher: Fetch,
	hosts: TargetHosts,
): Promise<BuildRead> {
	const [site, edge, origin] = await Promise.all([
		readBuild(fetcher, hosts.site),
		readBuild(fetcher, hosts.edge),
		readBuild(fetcher, hosts.origin),
	]);
	return { site, edge, origin };
}

export type ServingDeps = {
	readonly fetcher: Fetch;
	readonly aws: AwsCli | null;
	readonly token: string | null;
	readonly accountId: string | null;
};

/** What the target serves now: the origin pointer and each Worker's versions. */
export async function readServing(
	deps: ServingDeps,
	hosts: TargetHosts,
): Promise<ServingState> {
	const workers: Partial<Record<WorkerName, ServingVersions>> = {};
	if (deps.token && deps.accountId)
		for (const [name, script] of Object.entries(hosts.workers) as [
			WorkerName,
			string,
		][])
			workers[name] = await workerVersions(
				deps.fetcher,
				deps.token,
				deps.accountId,
				script,
			);
	return {
		originRelease:
			hosts.hasOrigin && deps.aws ? readOriginRelease(deps.aws) : null,
		workers,
	};
}

/** The rollback point: what the target serves before a deploy. */
export async function capturePoint(
	deps: ServingDeps,
	hosts: TargetHosts,
	commit: string,
	now = new Date(),
): Promise<RollbackPoint> {
	const serving = await readServing(deps, hosts);
	const builds = await readBuilds(deps.fetcher, hosts);
	return {
		capturedAt: now.toISOString(),
		target: hosts.name,
		commit,
		builds,
		originRelease: serving.originRelease,
		workers: Object.fromEntries(
			Object.entries(hosts.workers).map(([name, script]) => [
				name,
				{ script, versions: serving.workers[name as WorkerName] ?? [] },
			]),
		),
	};
}

/**
 * Rolls the target back to the point and checks it landed: every host
 * reports the point's build on three reads in a row, and every origin server
 * that took the failed release reports the previous one healthy again.
 */
export async function executeRollback(input: {
	readonly point: RollbackPoint;
	/** What served when the check started (what the deploy left). */
	readonly deployed: ServingState;
	readonly hosts: TargetHosts;
	readonly deps: ServingDeps;
	readonly sleep?: (ms: number) => Promise<unknown>;
	readonly now?: () => number;
	readonly log?: (line: string) => void;
	readonly verifyTimeoutMs?: number;
	readonly pollMs?: number;
	readonly message?: string;
}): Promise<RollbackOutcome> {
	const sleep =
		input.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
	const now = input.now ?? Date.now;
	const log = input.log ?? (() => {});
	const { deps, point, hosts } = input;
	const started = now();
	const current = await readServing(deps, hosts);
	const steps: RollbackStep[] = rollbackPlan({
		point,
		deployed: input.deployed,
		current,
	});
	const errors: string[] = [];
	// The servers that took the failed release must each take the previous one back.
	let originServers = new Set<string>();
	let originTarget: string | null = null;
	for (const step of steps) {
		try {
			if (step.kind === "origin") {
				if (!deps.aws) throw new Error("no AWS access");
				originServers = originReports(
					deps.aws,
					step.from,
					Date.parse(point.capturedAt),
				).healthy;
				let servers = [...originServers];
				try {
					servers = originServersInService(deps.aws);
				} catch {
					// The servers that took the failed release are the ones to move.
				}
				originTarget = step.to;
				await pointOriginAt(deps.aws, step.to, servers, { sleep, now, log });
				log(`origin: back on ${step.to}`);
			} else if (step.kind === "worker") {
				if (!deps.token || !deps.accountId)
					throw new Error("no Cloudflare token");
				await deployWorkerVersions({
					fetcher: deps.fetcher,
					token: deps.token,
					accountId: deps.accountId,
					script: step.script,
					versions: step.versions,
					message:
						input.message ??
						"Rolled back by the after-deploy check: a path failed.",
				});
				log(
					`${step.name} Worker: back on ${step.versions.map((v) => v.versionId).join(", ")}`,
				);
			} else log(`${step.what}: ${step.reason}`);
		} catch (error) {
			errors.push(
				`${step.kind === "worker" ? `${step.name} Worker` : step.kind === "origin" ? "origin" : step.what}: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}
	const reads: BuildRead[] = [];
	const deadline = now() + (input.verifyTimeoutMs ?? 6 * 60_000);
	let originDone = originTarget === null;
	let verified = false;
	while (now() < deadline) {
		reads.push(await readBuilds(deps.fetcher, hosts));
		if (!originDone && originTarget && deps.aws) {
			const back = originReports(deps.aws, originTarget, started);
			if (back.failed.size)
				errors.push(
					`origin: ${[...back.failed].join(", ")} rejected the previous release ${originTarget}`,
				);
			originDone =
				back.failed.size > 0 ||
				(back.healthy.size > 0 &&
					[...originServers].every((id) => back.healthy.has(id)));
		}
		if (originDone && rollbackVerified(reads, point.builds)) {
			verified = !errors.length;
			break;
		}
		if (errors.some((e) => e.includes("rejected the previous release"))) break;
		await sleep(input.pollMs ?? 5_000);
	}
	const lastRead = reads.at(-1);
	if (
		!verified &&
		lastRead &&
		buildsMatch(lastRead, point.builds).length === 0 &&
		!originDone
	)
		errors.push(
			"origin: the servers did not report the previous release healthy in time",
		);
	return { steps, errors, verified, lastRead };
}
