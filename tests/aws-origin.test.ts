import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
	EDGE_ORIGIN_PATH,
	ORIGIN,
	ORIGIN_APP_HOSTNAMES,
	ORIGIN_PARAMETERS,
} from "../infra/alchemy/src/origin-fleet";
import {
	EXISTING_IN_PRODUCTION,
	planProblems,
	planRows,
} from "../scripts/infra-plan-guard";
import {
	ORIGIN_REQUIRED_VARIABLES,
	originEnvironment,
	pemWithNewlines,
	plainValue,
	staleParameters,
	unapprovedRemovals,
} from "../scripts/origin-env";
import { MACHINE_GIT_GRANT_ROUTE } from "../src/domain/machine-git";
import { isClaudeCodeEdgePath } from "../src/server/edge/claude-code-routes";
import { isGitEdgePath } from "../src/server/edge/git-routes";
import { isTurnBoxEdgePath } from "../src/server/edge/turn-box-routes";

const source = (path: string) =>
	readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const stack = source("infra/alchemy/origin.run.ts");

/** The logical ids a stack file creates: `yield* AWS.X.Y("Id", ...)`. */
const logicalIds = (text: string) =>
	[...text.matchAll(/yield\* [A-Za-z0-9.]+\(\s*"([A-Za-z0-9]+)"/g)].map(
		(match) => match[1],
	);

describe("the origin stack (infra/alchemy/origin.run.ts)", () => {
	const ids = logicalIds(stack);

	it("declares the whole origin and nothing else", () => {
		expect(ids).toEqual([
			"OriginReleases",
			"OriginTunnel",
			"OriginRoute",
			"OriginTunnelToken",
			"OriginRole",
			"OriginProfile",
			"OriginSecurityGroup",
			"OriginLogs",
			"OriginTemplate",
			"OriginFleet",
			"OriginStatusCheck",
			"OriginCpuHigh",
		]);
	});

	it("reuses no logical id of another stack or of an existing production resource", () => {
		const others = [
			"infra/alchemy/aws.run.ts",
			"infra/alchemy/aws-hosts.run.ts",
			"infra/alchemy/cloudflare.run.ts",
		].flatMap((file) => logicalIds(source(file)));
		for (const id of ids) {
			expect(others).not.toContain(id);
			expect(EXISTING_IN_PRODUCTION as readonly string[]).not.toContain(id);
		}
	});

	it("has no inbound rule, load balancer, NAT gateway, Elastic IP or fixed instance", () => {
		expect(stack).toMatch(/ingress: \[\]/);
		expect(stack).not.toMatch(
			/LoadBalancer|NatGateway|ElasticIp|EIP|EC2\.Instance\(|Subnet\(/,
		);
		expect(stack).not.toMatch(/\bScalingPolicy\b/);
	});

	it("protects or retains every stateful resource, so a plan can never delete it", () => {
		for (const id of [
			"OriginReleases",
			"OriginTunnel",
			"OriginRoute",
			"OriginTunnelToken",
			"OriginRole",
			"OriginProfile",
			"OriginSecurityGroup",
			"OriginFleet",
		])
			expect(stack, id).toMatch(
				new RegExp(
					`\\("${id}",[\\s\\S]*?\\}\\)\\.pipe\\(RemovalPolicy\\.protect\\(\\)\\)`,
				),
			);
		for (const id of ["OriginLogs", "OriginTemplate"])
			expect(stack, id).toMatch(
				new RegExp(
					`\\("${id}",[\\s\\S]*?\\}\\)\\.pipe\\(RemovalPolicy\\.retain\\(\\)\\)`,
				),
			);
	});

	it("adds the origin record and one record per rehearsal app host (new names only); ytimesy.com and edge.ytimesy.com are not named", () => {
		// origin.ytimesy.com, plus the loop that adds each ORIGIN_APP_HOSTNAMES name.
		expect(stack.match(/DNS\.Record\(/g)).toHaveLength(2);
		expect(stack).toMatch(/name: ORIGIN\.hostname/);
		expect(ORIGIN.hostname).toBe("origin.ytimesy.com");
		expect(ORIGIN_APP_HOSTNAMES).toEqual(["app-test.ytimesy.com"]);
		expect(stack).not.toMatch(/"(edge\.)?ytimesy\.com"[^)]*\n?[^)]*DNS/);
		expect(stack).not.toMatch(/Cloudflare\.(Worker|Zone)\.[A-Za-z]+\("/);
	});

	it("keeps the instance in us-east-1 and one size constant", () => {
		expect(stack).toMatch(/instanceType: ORIGIN\.instanceType/);
		expect(stack).not.toMatch(/c7g\.|t3\.|m6i\./);
	});

	it("grants the role only the release prefix, the parameter prefix and decryption through SSM", () => {
		expect(stack).toMatch(/s3:GetObject/);
		expect(stack).not.toMatch(
			/s3:(Put|Delete|List)|ssm:(Put|Delete)|"\*:\*"|Action: \["\*"\]/,
		);
		expect(stack).toMatch(/parameter\$\{ORIGIN\.ssmPrefix\}\/\*/);
		expect(stack).toMatch(/kms:ViaService/);
	});
});

describe("the plan guard on the origin stack", () => {
	const ids = logicalIds(stack);
	const creates = [
		`Plan: ${ids.length} to create`,
		...ids.map((id) => `[${id}] create`),
	].join("\n");

	it("lets a create-only plan through (production, no adoption)", () => {
		expect(planRows(creates)).toHaveLength(ids.length);
		expect(
			planProblems({ output: creates, stage: "production", adopting: false }),
		).toEqual([]);
	});

	it("refuses a plan that deletes, replaces or orphans any of its resources, or drops a binding", () => {
		for (const id of ids)
			for (const action of ["delete", "replace", "orphaned"]) {
				const output = `Plan: 1 to ${action}\n[${id}] ${action}`;
				expect(
					planProblems({ output, stage: "production", adopting: false }),
					`${id} ${action}`,
				).toHaveLength(1);
			}
		expect(
			planProblems({
				output: "Plan: 1 to unbind\n[OriginFleet/Binding] unbind",
				stage: "production",
				adopting: false,
			}),
		).toEqual(["OriginFleet/Binding would lose a binding."]);
	});

	it("never adopts an existing resource unless asked to", () => {
		const output = "Plan: 1 to adopted\n[OriginRole] adopted";
		expect(
			planProblems({ output, stage: "production", adopting: false }),
		).toEqual(["OriginRole would be adopted without --adopt-existing."]);
	});
});

describe("the origin's tunnel routes match the origin server's routes", () => {
	const edge = new RegExp(EDGE_ORIGIN_PATH);

	it("sends every path the edge origin serves to it, and the app's own paths to the web server", () => {
		for (const path of [
			"/box/v1",
			"/box/v1/socket",
			"/box/v1/vm/x",
			"/claude-code",
			"/claude-code/mcp",
			"/claude-code/v1/messages",
			"/git/owner/repo.git/info/refs",
			MACHINE_GIT_GRANT_ROUTE,
			"/delta",
			"/health",
		]) {
			expect(edge.test(path), path).toBe(true);
			expect(
				isTurnBoxEdgePath(path) ||
					isClaudeCodeEdgePath(path) ||
					isGitEdgePath(path) ||
					path === "/delta" ||
					path === "/health",
				path,
			).toBe(true);
		}
		for (const path of [
			"/",
			"/api/agent/live",
			"/assets/a.js",
			"/boxes",
			"/gitlab",
			"/healthz",
		]) {
			expect(edge.test(path), path).toBe(false);
			expect(
				isTurnBoxEdgePath(path) ||
					isClaudeCodeEdgePath(path) ||
					isGitEdgePath(path),
				path,
			).toBe(false);
		}
	});
});

describe("the origin's settings (scripts/origin-env.ts)", () => {
	const file = [
		"APP_URL=https://ytimesy.com",
		"DATABASE_URL=postgres://hyperdrive.invalid/db",
		'GITHUB_PRIVATE_KEY="-----BEGIN KEY-----\\nabc\\n-----END KEY-----"',
		"CLOUDFLARE_DEPLOY_TOKEN=deploy-secret",
		"AWS_SECRET_ACCESS_KEY=aws-secret",
		"YTIMESY_ORIGIN_SIGNING_SECRET=sign-sign-sign-sign-sign-sign-sign-sign",
	].join(" ");
	const overrides = {
		YTIMESY_ORIGIN_SET_DATABASE_URL:
			"postgres://pooler.invalid:5432/db?sslmode=verify-full",
		YTIMESY_ORIGIN_SET_YTIMESY_EDGE_URL: "https://edge.ytimesy.com",
		YTIMESY_ORIGIN_SET_ORIGIN_SHIM_SECRET: "x".repeat(40),
		YTIMESY_ORIGIN_SET_YTIMESY_ORIGIN_SHIM_URL: "https://edge.ytimesy.com",
	};

	it("takes the production file, the CA and the overrides, and leaves deploy credentials out", () => {
		const result = originEnvironment({
			productionEnvFile: file,
			supabaseCaCertificate:
				"-----BEGIN CERTIFICATE-----\nca\n-----END CERTIFICATE-----",
			processEnv: overrides,
		});
		expect(result.problems).toEqual([]);
		const names = [...result.variables.keys()];
		expect(names).toEqual([...names].sort());
		for (const name of ORIGIN_REQUIRED_VARIABLES) expect(names).toContain(name);
		expect(names).not.toContain("CLOUDFLARE_DEPLOY_TOKEN");
		expect(names).not.toContain("AWS_SECRET_ACCESS_KEY");
		expect(result.variables.get("APP_URL")).toBe("https://ytimesy.com");
		// The Workers' Hyperdrive URL is never the origin's.
		expect(result.variables.get("DATABASE_URL")).toContain("pooler.invalid");
		expect(result.variables.get("GITHUB_PRIVATE_KEY")).toBe(
			"-----BEGIN KEY-----\nabc\n-----END KEY-----",
		);
	});

	it("mirrors the web Worker's whole runtime (the settings the deploy computes), leaving out what only a Worker uses", () => {
		const runtime = {
			YTIMESY_USER_HUB_USERS: "*",
			YTIMESY_LIVE_WS_USERS: "owner-id",
			YTIMESY_REALTIME_URL: "https://realtime.invalid",
			YTIMESY_USER_5H_MICRO_USD: "1000000",
			YTIMESY_EC2_WORKSPACES: "1",
			// A Worker-only setting: the origin reads Postgres directly, not through Hyperdrive.
			YTIMESY_DATABASE_VIA_HYPERDRIVE: "1",
			YTIMESY_ORIGIN_URLS: "off",
			ALCHEMY_STAGE: "production",
			// Deploy credentials never reach the origin, wherever they come from.
			CLOUDFLARE_API_TOKEN: "x",
			AWS_SECRET_ACCESS_KEY: "y",
			DATABASE_URL: "postgres://hyperdrive.invalid/db",
			APP_URL: "https://ytimesy.com",
		};
		const result = originEnvironment({
			productionEnvFile: file,
			supabaseCaCertificate:
				"-----BEGIN CERTIFICATE-----\nca\n-----END CERTIFICATE-----",
			processEnv: overrides,
			runtime,
		});
		expect(result.problems).toEqual([]);
		const names = [...result.variables.keys()];
		for (const name of [
			"YTIMESY_USER_HUB_USERS",
			"YTIMESY_LIVE_WS_USERS",
			"YTIMESY_REALTIME_URL",
			"YTIMESY_USER_5H_MICRO_USD",
			"YTIMESY_EC2_WORKSPACES",
		])
			expect(names).toContain(name);
		for (const name of [
			"YTIMESY_DATABASE_VIA_HYPERDRIVE",
			"YTIMESY_ORIGIN_URLS",
			"ALCHEMY_STAGE",
			"CLOUDFLARE_API_TOKEN",
			"AWS_SECRET_ACCESS_KEY",
		])
			expect(names).not.toContain(name);
		expect(result.variables.get("DATABASE_URL")).toContain("pooler.invalid");
		// An override still wins over the mirrored value (the rehearsal's APP_URL).
		const rehearsal = originEnvironment({
			productionEnvFile: file,
			supabaseCaCertificate:
				"-----BEGIN CERTIFICATE-----\nca\n-----END CERTIFICATE-----",
			processEnv: {
				...overrides,
				YTIMESY_ORIGIN_SET_APP_URL: "https://app-test.ytimesy.com",
			},
			runtime,
		});
		expect(rehearsal.variables.get("APP_URL")).toBe(
			"https://app-test.ytimesy.com",
		);
	});

	it("carries the origin's host group and scaling switch from the deploy secrets (YTIMESY_ORIGIN_SET_*), so the wake target can be the Firecracker group", () => {
		const result = originEnvironment({
			productionEnvFile: file,
			supabaseCaCertificate:
				"-----BEGIN CERTIFICATE-----\nca\n-----END CERTIFICATE-----",
			processEnv: {
				...overrides,
				YTIMESY_ORIGIN_SET_YTIMESY_EC2_HOST_GROUP: "ytimesy-workspace-host-fc",
				YTIMESY_ORIGIN_SET_YTIMESY_EC2_HOST_SCALING: "on",
			},
		});
		expect(result.problems).toEqual([]);
		expect(result.variables.get("YTIMESY_EC2_HOST_GROUP")).toBe(
			"ytimesy-workspace-host-fc",
		);
		expect(result.variables.get("YTIMESY_EC2_HOST_SCALING")).toBe("on");
	});

	it("gives pg a certificate with real line breaks even when the secret stores them as backslash-n", () => {
		const real = "-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----";
		const oneLine =
			"-----BEGIN CERTIFICATE-----\\nabc\\n-----END CERTIFICATE-----";
		expect(pemWithNewlines(real)).toBe(real);
		expect(pemWithNewlines(oneLine)).toBe(real);
		const result = originEnvironment({
			productionEnvFile: file,
			supabaseCaCertificate: oneLine,
			processEnv: overrides,
		});
		expect(result.variables.get("DATABASE_SSL_CA")).toBe(real);
	});

	it("refuses missing settings, a weak database URL and a value too large for SSM, naming no value", () => {
		const result = originEnvironment({
			productionEnvFile: file,
			supabaseCaCertificate: undefined,
			processEnv: {
				YTIMESY_ORIGIN_SET_DATABASE_URL:
					"postgres://u:secret@h/db?sslrootcert=/x",
				YTIMESY_ORIGIN_SET_BIG: "y".repeat(5000),
			},
		});
		const text = result.problems.join("\n");
		expect(text).toContain("DATABASE_SSL_CA is not set.");
		expect(text).toContain("ORIGIN_SHIM_SECRET is not set.");
		expect(text).toContain("sslmode=verify-full");
		expect(text).toContain("must not name a certificate file");
		expect(text).toContain("BIG is 5000 bytes");
		expect(text).not.toContain("secret@h");
	});

	it("unquotes values the way the env file reads them, and finds stale parameters", () => {
		expect(plainValue('"a\\nb\\"c\\\\"')).toBe('a\nb"c\\');
		expect(plainValue("plain")).toBe("plain");
		const prefix = ORIGIN_PARAMETERS.envPrefix;
		expect(
			staleParameters(
				[`${prefix}KEEP`, `${prefix}OLD`],
				new Map([["KEEP", "1"]]),
				prefix,
			),
		).toEqual([`${prefix}OLD`]);
	});

	it("refuses to delete a setting nobody approved removing", () => {
		const prefix = ORIGIN_PARAMETERS.envPrefix;
		const stale = [`${prefix}TOKEN_VAULT_KEY`, `${prefix}OLD`];
		expect(unapprovedRemovals(stale, prefix, [])).toEqual([
			"TOKEN_VAULT_KEY",
			"OLD",
		]);
		expect(unapprovedRemovals(stale, prefix, ["OLD"])).toEqual([
			"TOKEN_VAULT_KEY",
		]);
		expect(
			unapprovedRemovals(stale, prefix, ["OLD", "TOKEN_VAULT_KEY"]),
		).toEqual([]);
		expect(unapprovedRemovals([], prefix, [])).toEqual([]);
	});

	it("checks removals before anything is uploaded or written", () => {
		const publish = source("scripts/publish-origin.ts");
		const guard = publish.indexOf("unapprovedRemovals(");
		expect(guard).toBeGreaterThan(-1);
		expect(guard).toBeLessThan(
			publish.indexOf("for (const [name, value] of environment.variables)"),
		);
		expect(guard).toBeLessThan(publish.indexOf('"s3",'));
	});
});
