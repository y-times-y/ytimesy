import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { RollbackPoint } from "../scripts/after-deploy-plan";
import { issueTitle } from "../scripts/after-deploy-report";
import {
	capturePoint,
	deployWorkerVersions,
	executeRollback,
	type TargetHosts,
	workerVersions,
} from "../scripts/after-deploy-rollback";

const OLD = `releases/${"a".repeat(32)}.tgz`;
const NEW = `releases/${"b".repeat(32)}.tgz`;
const hosts: TargetHosts = {
	name: "production",
	site: "https://site.test/api/version",
	edge: "https://edge.test/health",
	origin: "https://origin.test/healthz",
	workers: { edge: "edge-prod", web: "web-prod" },
	hasOrigin: true,
};

/**
 * A fake of what production serves: each Worker's deployment, the origin's
 * pointer and servers, and the build each host reports, which follows them.
 */
function fakeProduction(
	options: { refuseUnforcedSecretChange?: boolean } = {},
) {
	const state = {
		workers: {
			"edge-prod": [{ version_id: "edge-new", percentage: 100 }],
			"web-prod": [{ version_id: "web-new", percentage: 100 }],
		} as Record<string, { version_id: string; percentage: number }[]>,
		pointer: NEW,
		/** What each origin server runs, applied on the next read after the pointer moves. */
		servers: { "i-1": NEW, "i-2": NEW } as Record<string, string>,
		logs: [] as { at: number; message: string }[],
		clock: 1_000_000,
		deploys: [] as { url: string; body: unknown }[],
		ssmWrites: [] as string[],
		rollout: "*",
		/** How many servers restarted in each tick: two at once is an outage. */
		restarts: [] as string[][],
	};
	const buildOf = (thing: string) =>
		thing.includes("old") || thing === OLD ? "old-build" : "new-build";
	const fetcher = (async (url: string | URL, init?: RequestInit) => {
		const u = String(url);
		const json = (body: unknown, status = 200) =>
			new Response(JSON.stringify(body), { status });
		if (u.endsWith("/accounts"))
			return json({ success: true, result: [{ id: "acc" }] });
		const deployments = u.match(
			/scripts\/([^/]+)\/deployments(\?force=true)?$/,
		);
		if (deployments) {
			const script = deployments[1] as string;
			if (init?.method === "POST") {
				const body = JSON.parse(String(init.body));
				state.deploys.push({ url: u, body });
				if (options.refuseUnforcedSecretChange && !deployments[2])
					return json(
						{
							success: false,
							errors: [
								{
									code: 10220,
									message: "The following secrets have changed: A",
								},
							],
						},
						400,
					);
				state.workers[script] = body.versions;
				return json({ success: true, result: {} });
			}
			return json({
				success: true,
				result: { deployments: [{ versions: state.workers[script] }] },
			});
		}
		// Hosts answer with the build they serve now.
		if (u === hosts.edge)
			return json({
				build: buildOf(state.workers["edge-prod"]?.[0]?.version_id ?? ""),
			});
		if (u === hosts.site || u === hosts.origin) {
			const running = Object.values(state.servers);
			return json({ build: buildOf(running[0] as string) });
		}
		return json({}, 404);
	}) as typeof fetch;
	const aws = (args: readonly string[]) => {
		if (args[1] === "get-parameter") return `${state.pointer}\n`;
		if (args[1] === "put-parameter") {
			const name = args[args.indexOf("--name") + 1] as string;
			const value = args[args.indexOf("--value") + 1] as string;
			state.ssmWrites.push(
				`${name}=${name.endsWith("env-rev") ? "<now>" : value}`,
			);
			if (name.endsWith("/release")) state.pointer = value;
			if (name.endsWith("/rollout")) state.rollout = value;
			return "{}";
		}
		if (args[1] === "describe-auto-scaling-groups")
			return JSON.stringify(Object.keys(state.servers));
		if (args[1] === "filter-log-events") {
			const since = Number(args[args.indexOf("--start-time") + 1]);
			const id = (
				args[args.indexOf("--filter-pattern") + 1] as string
			).replaceAll('"', "");
			return JSON.stringify(
				state.logs
					.filter((l) => l.at >= since && l.message.includes(id))
					.map((l) => l.message),
			);
		}
		throw new Error(`unexpected aws ${args.join(" ")}`);
	};
	/** Servers apply the pointer on their next timer tick, when the rollout lets them. */
	const tick = () => {
		state.clock += 5_000;
		const restarted: string[] = [];
		state.restarts.push(restarted);
		for (const id of Object.keys(state.servers))
			if (
				state.servers[id] !== state.pointer &&
				(state.rollout === "*" || state.rollout.includes(`${id}=out`))
			) {
				restarted.push(id);
				state.servers[id] = state.pointer;
				const rel = state.pointer.replace("releases/", "").replace(".tgz", "");
				state.logs.push({
					at: state.clock,
					message: `ytimesy-origin-update: release ${rel} is healthy [${id}]`,
				});
			}
	};
	return { state, fetcher, aws, tick };
}

const pointBefore = (): RollbackPoint => ({
	capturedAt: new Date(0).toISOString(),
	target: "production",
	commit: "abc",
	builds: { site: "old-build", edge: "old-build", origin: "old-build" },
	originRelease: OLD,
	workers: {
		edge: {
			script: "edge-prod",
			versions: [{ versionId: "edge-old", percentage: 100 }],
		},
		web: {
			script: "web-prod",
			versions: [{ versionId: "web-old", percentage: 100 }],
		},
	},
});

describe("the Cloudflare calls", () => {
	it("reads a Worker's serving versions from its latest deployment", async () => {
		const p = fakeProduction();
		expect(await workerVersions(p.fetcher, "t", "acc", "web-prod")).toEqual([
			{ versionId: "web-new", percentage: 100 },
		]);
	});

	it("deploys a rollback forced, so a secret changed by the deploy cannot block it (error 10220)", async () => {
		const p = fakeProduction({ refuseUnforcedSecretChange: true });
		await deployWorkerVersions({
			fetcher: p.fetcher,
			token: "t",
			accountId: "acc",
			script: "web-prod",
			versions: [{ versionId: "web-old", percentage: 100 }],
			message: "rollback",
		});
		expect(p.state.deploys[0]?.url).toMatch(/\?force=true$/);
		expect(p.state.workers["web-prod"]).toEqual([
			{ version_id: "web-old", percentage: 100 },
		]);
	});

	it("names Cloudflare's error when a deploy is refused", async () => {
		const refusing = (async () =>
			new Response(
				JSON.stringify({
					success: false,
					errors: [{ code: 10211, message: "Durable Object migration" }],
				}),
				{ status: 400 },
			)) as unknown as typeof fetch;
		await expect(
			deployWorkerVersions({
				fetcher: refusing,
				token: "t",
				accountId: "acc",
				script: "edge-prod",
				versions: [{ versionId: "x", percentage: 100 }],
				message: "m",
			}),
		).rejects.toThrow(/400 \(10211: Durable Object migration\)/);
	});
});

describe("capture, then roll back", () => {
	it("captures what serves before a deploy", async () => {
		const p = fakeProduction();
		p.state.workers["edge-prod"] = [
			{ version_id: "edge-old", percentage: 100 },
		];
		p.state.pointer = OLD;
		p.state.servers = { "i-1": OLD, "i-2": OLD };
		const point = await capturePoint(
			{ fetcher: p.fetcher, aws: p.aws, token: "t", accountId: "acc" },
			hosts,
			"abc",
			new Date(0),
		);
		expect(point.originRelease).toBe(OLD);
		expect(point.workers.edge?.versions).toEqual([
			{ versionId: "edge-old", percentage: 100 },
		]);
		expect(point.builds).toEqual({
			site: "old-build",
			edge: "old-build",
			origin: "old-build",
		});
	});

	it("puts origin and both Workers back, then verifies every host serves the previous build", async () => {
		const p = fakeProduction({ refuseUnforcedSecretChange: true });
		// Both servers took the failed release during the deploy.
		p.state.logs.push(
			{ at: 10, message: `release ${"b".repeat(32)} is healthy [i-1]` },
			{ at: 11, message: `release ${"b".repeat(32)} is healthy [i-2]` },
		);
		const deployed = {
			originRelease: NEW,
			workers: {
				edge: [{ versionId: "edge-new", percentage: 100 }],
				web: [{ versionId: "web-new", percentage: 100 }],
			},
		};
		const outcome = await executeRollback({
			point: pointBefore(),
			deployed,
			hosts,
			deps: { fetcher: p.fetcher, aws: p.aws, token: "t", accountId: "acc" },
			now: () => p.state.clock,
			sleep: async () => p.tick(),
		});
		expect(outcome.errors).toEqual([]);
		expect(outcome.verified).toBe(true);
		expect(p.state.pointer).toBe(OLD);
		// One server at a time (2026-12-26: both restarted at once and people saw a 502).
		expect(p.state.restarts.filter((r) => r.length)).toEqual([
			["i-1"],
			["i-2"],
		]);
		// The others are held before the pointer moves; the gate opens last.
		expect(p.state.ssmWrites).toEqual([
			"/ytimesy/origin/rollout=i-1=out,i-2=serve",
			`/ytimesy/origin/release=${OLD}`,
			"/ytimesy/origin/env-rev=<now>",
			"/ytimesy/origin/rollout=i-1=serve,i-2=serve",
			"/ytimesy/origin/rollout=i-1=serve,i-2=out",
			"/ytimesy/origin/rollout=*",
		]);
		expect(p.state.workers["edge-prod"]?.[0]?.version_id).toBe("edge-old");
		expect(p.state.workers["web-prod"]?.[0]?.version_id).toBe("web-old");
	});

	it("does not call a rollback verified while a host still serves the failed build", async () => {
		const p = fakeProduction();
		const deployed = {
			originRelease: NEW,
			workers: {
				edge: [{ versionId: "edge-new", percentage: 100 }],
				web: [{ versionId: "web-new", percentage: 100 }],
			},
		};
		// The origin servers never apply the pointer (their timer is stuck).
		const outcome = await executeRollback({
			point: pointBefore(),
			deployed,
			hosts,
			deps: { fetcher: p.fetcher, aws: p.aws, token: "t", accountId: "acc" },
			now: () => (p.state.clock += 5_000),
			sleep: async () => {},
			verifyTimeoutMs: 60_000,
		});
		expect(outcome.verified).toBe(false);
		expect(outcome.lastRead?.site).toBe("new-build");
		// The first server never took it: nobody else was taken out of service.
		expect(p.state.rollout).toBe("i-1=serve,i-2=serve");
	});

	it("leaves a Worker another deploy replaced since the check started", async () => {
		const p = fakeProduction();
		p.state.workers["web-prod"] = [
			{ version_id: "web-newer", percentage: 100 },
		];
		const outcome = await executeRollback({
			point: pointBefore(),
			deployed: {
				originRelease: NEW,
				workers: {
					edge: [{ versionId: "edge-new", percentage: 100 }],
					web: [{ versionId: "web-new", percentage: 100 }],
				},
			},
			hosts,
			deps: { fetcher: p.fetcher, aws: p.aws, token: "t", accountId: "acc" },
			now: () => p.state.clock,
			sleep: async () => p.tick(),
			verifyTimeoutMs: 30_000,
		});
		expect(p.state.workers["web-prod"]?.[0]?.version_id).toBe("web-newer");
		expect(outcome.steps).toContainEqual(
			expect.objectContaining({
				kind: "leave",
				what: "web Worker",
				problem: true,
			}),
		);
	});
});

describe("wiring", () => {
	const read = (path: string) =>
		readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

	it("the production deploy's own smoke-check rollback forces past a changed secret too", () => {
		const script = read("scripts/deploy-production.ts");
		expect(script).toContain("await deployWorkerVersions({");
		expect(script).not.toMatch(
			/run\("pnpm", \["exec", "wrangler", \.\.\.step\]/,
		);
	});

	it("both deploy workflows record a rollback point before publishing and check after", () => {
		for (const file of [
			".github/workflows/production-deploy.yml",
			".github/workflows/origin-deploy.yml",
		]) {
			const text = read(file);
			const capture = text.indexOf("after-deploy-check.ts capture");
			const publish = Math.max(
				text.lastIndexOf(
					"deploy-production-from-secret.ts --confirm-production",
				),
				text.lastIndexOf("publish-origin.ts --release-only"),
			);
			const check = text.indexOf("after-deploy-check.ts check");
			expect(capture, file).toBeGreaterThan(0);
			expect(capture, file).toBeLessThan(publish);
			expect(check, file).toBeGreaterThan(publish);
			// The key is worked out in its own step; the check gets the key alone.
			const key = text.indexOf("scripts/test-session-token-from-secret.ts");
			expect(key, file).toBeGreaterThan(publish);
			expect(key, file).toBeLessThan(check);
			expect(text, file).toMatch(
				/YTIMESY_TEST_SESSION_TOKEN: \$\{\{ steps\.test-key\.outputs\.token \}\}/,
			);
			// A key that cannot be worked out skips the check, never undoes a deploy.
			expect(text.slice(text.indexOf("id: test-key"), key), file).toContain(
				"continue-on-error: true",
			);
			expect(
				text.slice(text.indexOf("name: After-deploy check")),
				file,
			).not.toContain("PRODUCTION_ENV_FILE");
			expect(text, file).toContain("issues: write");
			expect(text, file).toContain("after-deploy-report.ts");
			// Never observe-only in a deploy: a failure must roll back.
			expect(text, file).not.toContain("--observe-only");
		}
	});

	it("a deploy is tagged only after its check (the tag marks a good build)", () => {
		const text = read(".github/workflows/production-deploy.yml");
		expect(text.indexOf("name: After-deploy check")).toBeLessThan(
			text.indexOf("name: Tag and release"),
		);
	});
});

describe("the issue", () => {
	it("is opened for a rollback, a failed rollback, a check that could not run and a flaky pass; never for a pass or a skip", () => {
		expect(issueTitle({ action: "rolled-back", verified: true }, "b1")).toMatch(
			/rolled back$/,
		);
		expect(
			issueTitle({ action: "rolled-back", verified: false }, "b1"),
		).toMatch(/NOT verify/);
		expect(issueTitle({ action: "roll-back-impossible" }, "b1")).toMatch(
			/could not be rolled back/,
		);
		expect(issueTitle({ action: "inconclusive" }, "b1")).toMatch(
			/could not run/,
		);
		expect(issueTitle({ action: "pass-flaky" }, "b1")).toMatch(/second run/);
		expect(issueTitle({ action: "pass" }, "b1")).toBeNull();
		expect(issueTitle({ action: "skipped" }, "b1")).toBeNull();
	});
});
