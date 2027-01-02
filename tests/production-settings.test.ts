import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { retentionTouchParams } from "#/server/adapters/freestyle/workspace-retention";
import {
	appHostOnTunnel,
	assertBuiltAnalytics,
	assertEc2TrialUsersExist,
	assertProductionBuildAnalytics,
	assertProductionRoutes,
	ec2TrialUserIds,
	localChatSettings,
	originPublishEnvironment,
	PRODUCTION_RETENTION_ENROLL_AFTER,
	PROJECT_FORWARDED_SETTINGS,
	productionAnalyticsSettings,
	productionRuntimeSettings,
	secretDeployEnvironment,
} from "../scripts/production-settings";
import {
	PRODUCTION_TOOLS_IMAGE,
	productionToolsSnapshotId,
} from "../scripts/production-tools-image";
import { PINNED_CLAUDE_AGENT_SDK_VERSION } from "../src/domain/guest-cli-pin";

it("ships the boot-verified SDK image instead of a stale environment override", () => {
	expect(PRODUCTION_TOOLS_IMAGE.claudeAgentSdkVersion).toBe(
		PINNED_CLAUDE_AGENT_SDK_VERSION,
	);
	expect(
		productionRuntimeSettings({ YTIMESY_TOOLS_SNAPSHOT_ID: "sh-stale" })
			.YTIMESY_TOOLS_SNAPSHOT_ID,
	).toBe(PRODUCTION_TOOLS_IMAGE.snapshotId);
	expect(() =>
		productionToolsSnapshotId({
			snapshotId: "sh-stale",
			claudeAgentSdkVersion: "0.0.0",
		}),
	).toThrow("Rebuild and boot-verify");
});

it("deploys production with workspace retention on and an enrollment cutover", () => {
	const settings = productionRuntimeSettings({});
	expect(settings.YTIMESY_ENVIRONMENT).toBe("production");
	expect(settings.YTIMESY_WORKSPACE_RETENTION).toBe("true");
	expect(settings.YTIMESY_INFRASTRUCTURE_ADMISSION).toBe("true");
	expect(settings.YTIMESY_RETENTION_ENROLL_AFTER).toBe(
		PRODUCTION_RETENTION_ENROLL_AFTER,
	);
	expect(
		productionRuntimeSettings({
			YTIMESY_RETENTION_ENROLL_AFTER: "2027-01-01T00:00:00Z",
		}).YTIMESY_RETENTION_ENROLL_AFTER,
	).toBe("2027-01-01T00:00:00Z");
});

it("enrolls production agent VMs created after the cutover, never earlier ones", () => {
	const settings = productionRuntimeSettings({});
	const saved = { ...process.env };
	Object.assign(process.env, settings, {
		YTIMESY_USER_5H_MICRO_USD: "1",
		YTIMESY_USER_WEEKLY_MICRO_USD: "1",
		YTIMESY_FLEET_MONTHLY_MICRO_USD: "1",
		YTIMESY_FLEET_LIFETIME_MICRO_USD: "1",
	});
	try {
		const vm = {
			id: "vm-1",
			slug: "ytimesy-ag-0123456789abcdef",
			resources: { cpu: 1, memory: 1024, storage: 1 },
		};
		const after = retentionTouchParams({
			...vm,
			createdAt: "2026-10-20T00:00:00Z",
		} as never);
		expect(after.slice(3)).toEqual([true, true]);
		const before = retentionTouchParams({
			...vm,
			createdAt: "2026-09-01T00:00:00Z",
		} as never);
		expect(before.slice(3)).toEqual([false, true]);
		// Templates and build VMs are never touched.
		const template = retentionTouchParams({
			...vm,
			slug: "ytimesy-ws-1",
			createdAt: "2026-10-20T00:00:00Z",
		} as never);
		expect(template[4]).toBe(false);
	} finally {
		process.env = saved;
	}
});

it("deploys the PostHog token under the name the server reads", () => {
	expect(
		productionAnalyticsSettings({
			POSTHOG_PROJECT_TOKEN: "phc_server",
			VITE_POSTHOG_PROJECT_TOKEN: "phc_browser",
		}),
	).toEqual({
		POSTHOG_PROJECT_TOKEN: "phc_server",
		POSTHOG_HOST: "https://us.i.posthog.com",
	});
	expect(() =>
		productionAnalyticsSettings({
			POSTHOG_KEY: "phc_old",
			VITE_POSTHOG_PROJECT_TOKEN: "phc_browser",
		}),
	).toThrow(/rename it to POSTHOG_PROJECT_TOKEN/);
	expect(() =>
		productionAnalyticsSettings({ POSTHOG_PROJECT_TOKEN: "phc_server" }),
	).toThrow(/missing VITE_POSTHOG_PROJECT_TOKEN/);
});

it("fails only a production web build that lacks the browser token", () => {
	expect(() =>
		assertProductionBuildAnalytics({ CLOUDFLARE_ENV: "production" }),
	).toThrow(/VITE_POSTHOG_PROJECT_TOKEN/);
	expect(() =>
		assertProductionBuildAnalytics({
			CLOUDFLARE_ENV: "production",
			VITE_POSTHOG_PROJECT_TOKEN: "phc_browser",
		}),
	).not.toThrow();
	expect(() => assertProductionBuildAnalytics({})).not.toThrow();
	expect(() =>
		assertProductionBuildAnalytics({ CLOUDFLARE_ENV: "development" }),
	).not.toThrow();
});

const productionConfig = (extra: string) =>
	`{ "env": { "development": { "routes": [{ "pattern": "dev.example.com" }] },
	  "production": { "name": "x", ${extra} "workers_dev": false } } }`;
const gate = (file: string, extra: string) => () =>
	assertProductionRoutes({
		file,
		text: productionConfig(extra),
		gitProxyUrl: "https://edge.ytimesy.com",
		appUrl: "https://ytimesy.com",
	});

it("lets only the executor route its own Git proxy custom domain in production", () => {
	expect(gate("wrangler.web.jsonc", "")).not.toThrow();
	expect(gate("wrangler.edge-executor.jsonc", "")).not.toThrow();
	expect(
		gate(
			"wrangler.edge-executor.jsonc",
			'"routes": [{ "pattern": "edge.ytimesy.com", "custom_domain": true }],',
		),
	).not.toThrow();
	// The web Worker stays route-less until launch, even on the same domain.
	expect(
		gate(
			"wrangler.web.jsonc",
			'"routes": [{ "pattern": "edge.ytimesy.com", "custom_domain": true }],',
		),
	).toThrow("no routes until launch");
	for (const routes of [
		'"routes": [{ "pattern": "ytimesy.com", "custom_domain": true }],',
		'"routes": [{ "pattern": "edge.ytimesy.com/*", "zone_name": "ytimesy.com" }],',
		'"routes": [{ "pattern": "edge.ytimesy.com" }],',
		'"routes": [{ "pattern": "edge.ytimesy.com", "custom_domain": true }, { "pattern": "other.ytimesy.com", "custom_domain": true }],',
		'"route": "edge.ytimesy.com/*",',
	])
		expect(gate("wrangler.edge-executor.jsonc", routes), routes).toThrow();
	expect(() =>
		assertProductionRoutes({
			file: "wrangler.edge-executor.jsonc",
			text: '{ "env": { "production": { "workers_dev": true } } }',
			gitProxyUrl: "https://edge.ytimesy.com",
			appUrl: "https://ytimesy.com",
		}),
	).toThrow("workers_dev off");
});

it("passes the committed production wrangler configs, and the web Worker declares no route (the app host is served by the AWS origin; its Worker domain is never re-attached by a deploy)", () => {
	const check = (file: string, goLive: boolean) => () =>
		assertProductionRoutes({
			file,
			text: readFileSync(file, "utf8"),
			gitProxyUrl: "https://edge.ytimesy.com",
			appUrl: "https://ytimesy.com",
			goLive,
		});
	for (const file of ["wrangler.web.jsonc", "wrangler.edge-executor.jsonc"])
		expect(check(file, true)).not.toThrow();
	// The web Worker has no route of its own: the app host is a CNAME to the
	// origin tunnel, and a route here would make a deploy take the domain back.
	const web = readFileSync("wrangler.web.jsonc", "utf8");
	expect(web.slice(web.indexOf('"production"'))).not.toMatch(/"routes"\s*:/);
	expect(check("wrangler.web.jsonc", false)).not.toThrow();
});

it("refuses a production deploy without the PR repair webhook secret", () => {
	const script = readFileSync("scripts/deploy-production.ts", "utf8");
	const required = script.slice(
		script.indexOf("const required = ["),
		script.indexOf("] as const;"),
	);
	expect(required).toContain('"GITHUB_PR_REPAIR_WEBHOOK_SECRET"');
});

it("lets the web Worker route only the app host, and only at go-live", () => {
	const web = (extra: string, goLive?: boolean) => () =>
		assertProductionRoutes({
			file: "wrangler.web.jsonc",
			text: productionConfig(extra),
			gitProxyUrl: "https://edge.ytimesy.com",
			appUrl: "https://ytimesy.com",
			goLive,
		});
	const app = `"routes": [{ "pattern": "ytimesy.com", "custom_domain": true }],`;
	expect(web(app)).toThrow(/no routes until launch/);
	expect(web(app, true)).not.toThrow();
	expect(
		web(
			`"routes": [{ "pattern": "www.ytimesy.com", "custom_domain": true }],`,
			true,
		),
	).toThrow(/only route the app host ytimesy.com/);
	expect(
		web(
			`"routes": [{ "pattern": "ytimesy.com/*", "zone_name": "ytimesy.com" }],`,
			true,
		),
	).toThrow(/only route the app host/);
});

it("passes the EC2 workspace host settings from the project's environment, and nothing else", () => {
	// Off by default: no EC2 setting reaches the Worker unless the deploy has it.
	const none = productionRuntimeSettings({});
	for (const name of PROJECT_FORWARDED_SETTINGS)
		expect(none[name]).toBeUndefined();
	const given = productionRuntimeSettings({
		WORKSPACE_HOST_TUNNEL_API_TOKEN: "tunnel-read-token",
		YTIMESY_EC2_WORKSPACES: "1",
		YTIMESY_EC2_WORKSPACE_USERS: "owner-id",
		YTIMESY_EC2_PREFER_USERS: "owner-id",
		YTIMESY_WORKSPACE_HOSTS_FROM_DATABASE: "1",
		// Not on the list: never forwarded.
		SOME_OTHER_SECRET: "x",
		YTIMESY_EC2_WORKSPACE_HOSTS: "https://fixed-host.invalid",
	});
	expect(given.WORKSPACE_HOST_TUNNEL_API_TOKEN).toBe("tunnel-read-token");
	expect(given.YTIMESY_EC2_WORKSPACES).toBe("1");
	expect(given.YTIMESY_EC2_PREFER_USERS).toBe("owner-id");
	expect(given.SOME_OTHER_SECRET).toBeUndefined();
	// A blank value is not a setting.
	expect(
		productionRuntimeSettings({ YTIMESY_EC2_WORKSPACES: "  " })
			.YTIMESY_EC2_WORKSPACES,
	).toBeUndefined();
});
it("refuses an EC2 trial naming a user id production does not have (a development id), without printing it", () => {
	const env = {
		YTIMESY_EC2_WORKSPACE_USERS: " prod-owner , dev-owner",
		YTIMESY_EC2_PREFER_USERS: "dev-owner,*",
	};
	expect(ec2TrialUserIds(env)).toEqual(["prod-owner", "dev-owner"]);
	let message = "";
	try {
		assertEc2TrialUsersExist(env, new Set(["prod-owner"]));
	} catch (error) {
		message = (error as Error).message;
	}
	expect(message).toMatch(/names 1 user id\(s\) that production does not have/);
	// It names the setting to fix, so a thread holding the development id knows what to change.
	expect(message).toMatch(
		/project secrets YTIMESY_EC2_WORKSPACE_USERS and YTIMESY_EC2_PREFER_USERS/,
	);
	expect(message).not.toContain("dev-owner");
	expect(() =>
		assertEc2TrialUsersExist(
			{
				YTIMESY_EC2_WORKSPACE_USERS: "prod-owner",
				YTIMESY_EC2_PREFER_USERS: "prod-owner",
			},
			new Set(["prod-owner"]),
		),
	).not.toThrow();
	// No trial, or everyone: nothing to check.
	expect(() => assertEc2TrialUsersExist({}, new Set())).not.toThrow();
	expect(() =>
		assertEc2TrialUsersExist({ YTIMESY_EC2_WORKSPACE_USERS: "*" }, new Set()),
	).not.toThrow();
});

it("forwards no local chat setting when none is set (the feature stays off)", () => {
	expect(localChatSettings({})).toEqual({});
	expect(
		localChatSettings({
			YTIMESY_LOCAL_DEVICES: "  ",
			YTIMESY_DEVICE_EDGE_URL: "",
		}),
	).toEqual({});
});

it("forwards YTIMESY_LOCAL_DEVICES as '*' or a user list, trimmed", () => {
	expect(localChatSettings({ YTIMESY_LOCAL_DEVICES: "*" })).toEqual({
		YTIMESY_LOCAL_DEVICES: "*",
	});
	expect(
		localChatSettings({ YTIMESY_LOCAL_DEVICES: " user-a,user-b \n" }),
	).toEqual({ YTIMESY_LOCAL_DEVICES: "user-a,user-b" });
});

it("forwards the local-first and local-only rollouts (the app asks the Workers for both), trimmed and only when set", () => {
	expect(
		localChatSettings({
			YTIMESY_LOCAL_DEVICES: "*",
			YTIMESY_LOCAL_FIRST: " * ",
			YTIMESY_LOCAL_ONLY: "user-a,user-b",
		}),
	).toEqual({
		YTIMESY_LOCAL_DEVICES: "*",
		YTIMESY_LOCAL_FIRST: "*",
		YTIMESY_LOCAL_ONLY: "user-a,user-b",
	});
	expect(
		localChatSettings({ YTIMESY_LOCAL_FIRST: "", YTIMESY_LOCAL_ONLY: " " }),
	).toEqual({});
});

it("forwards the device edge URL only when given, and never the box keys (main's list carries those)", () => {
	expect(
		localChatSettings({
			YTIMESY_LOCAL_DEVICES: "*",
			TURN_BOX_EDGE_PRIVATE_KEY: "priv",
			TURN_BOX_EDGE_PUBLIC_KEY: "pub",
			UNRELATED: "x",
		}),
	).toEqual({ YTIMESY_LOCAL_DEVICES: "*" });
	expect(
		localChatSettings({ YTIMESY_DEVICE_EDGE_URL: "https://edge.ytimesy.com" }),
	).toEqual({ YTIMESY_DEVICE_EDGE_URL: "https://edge.ytimesy.com" });
});

it("gives both Workers the box key pair once, as secrets, and never as a var", () => {
	const env = {
		YTIMESY_LOCAL_DEVICES: "*",
		TURN_BOX_EDGE_PRIVATE_KEY: "priv",
		TURN_BOX_EDGE_PUBLIC_KEY: "pub",
	};
	// Each name has exactly one forwarding path into the secrets object.
	const forwarded = PROJECT_FORWARDED_SETTINGS as readonly string[];
	const local = Object.keys(localChatSettings(env));
	expect(local).toEqual(["YTIMESY_LOCAL_DEVICES"]);
	for (const name of local) expect(forwarded).not.toContain(name);
	expect(forwarded).toContain("TURN_BOX_EDGE_PRIVATE_KEY");
	expect(forwarded).toContain("TURN_BOX_EDGE_PUBLIC_KEY");
	const runtime = productionRuntimeSettings(env);
	expect(runtime.TURN_BOX_EDGE_PRIVATE_KEY).toBe("priv");
	expect(runtime).not.toHaveProperty("YTIMESY_LOCAL_DEVICES");
	// Both feed `secrets`, which becomes the edge and (minus wrangler vars) the
	// web secrets files; no wrangler config declares either key as a var.
	const deploy = readFileSync("scripts/deploy-production.ts", "utf8");
	expect(deploy).toContain(
		"Object.assign(secrets, productionRuntimeSettings(process.env))",
	);
	expect(deploy).toContain(
		"Object.assign(secrets, localChatSettings(process.env))",
	);
	for (const file of ["wrangler.edge-executor.jsonc", "wrangler.web.jsonc"]) {
		if (existsSync(file))
			expect(readFileSync(file, "utf8")).not.toContain("TURN_BOX_EDGE_");
	}
});

it("keeps boxes on the Worker unless an origin URL is given", () => {
	expect(productionRuntimeSettings({}).YTIMESY_ORIGIN_URLS).toBe("off");
	expect(
		productionRuntimeSettings({
			YTIMESY_ORIGIN_URLS: "https://origin.ytimesy.com",
		}).YTIMESY_ORIGIN_URLS,
	).toBe("https://origin.ytimesy.com");
});

it("boxes named here wait for work on the AWS origin, and one setting sends them back", () => {
	expect(productionRuntimeSettings({}).YTIMESY_CLAIM_ORIGIN_URLS).toBe(
		"https://origin.ytimesy.com",
	);
	expect(
		productionRuntimeSettings({ YTIMESY_CLAIM_ORIGIN_URLS: "off" })
			.YTIMESY_CLAIM_ORIGIN_URLS,
	).toBe("off");
});

it("sizes EC2 placement for packed hosts: many workspaces per host and a daily cap that covers a fleet", () => {
	const settings = productionRuntimeSettings({});
	expect(settings.YTIMESY_EC2_SLOTS_PER_HOST).toBe("40");
	expect(settings.YTIMESY_EC2_DAILY_BUDGET_USD).toBe("80");
	expect(
		productionRuntimeSettings({
			YTIMESY_EC2_SLOTS_PER_HOST: "60",
			YTIMESY_EC2_DAILY_BUDGET_USD: "120",
		}),
	).toMatchObject({
		YTIMESY_EC2_SLOTS_PER_HOST: "60",
		YTIMESY_EC2_DAILY_BUDGET_USD: "120",
	});
});

describe("appHostOnTunnel (the app host is served by the AWS origin)", () => {
	const tunnel = "bcc4b6eb-7922-420f-b459-40e3bd2fb4a5.cfargotunnel.com";
	it("is true only for a CNAME on the host that points at a Cloudflare tunnel", () => {
		expect(
			appHostOnTunnel(
				[{ type: "CNAME", name: "ytimesy.com", content: tunnel }],
				"ytimesy.com",
			),
		).toBe(true);
		// The Worker's custom domain leaves a proxied AAAA (100::): not the origin.
		expect(
			appHostOnTunnel(
				[{ type: "AAAA", name: "ytimesy.com", content: "100::" }],
				"ytimesy.com",
			),
		).toBe(false);
		// A tunnel on another name, or a CNAME elsewhere, does not count.
		expect(
			appHostOnTunnel(
				[{ type: "CNAME", name: "origin.ytimesy.com", content: tunnel }],
				"ytimesy.com",
			),
		).toBe(false);
		expect(
			appHostOnTunnel(
				[{ type: "CNAME", name: "ytimesy.com", content: "example.net" }],
				"ytimesy.com",
			),
		).toBe(false);
		expect(appHostOnTunnel([], "ytimesy.com")).toBe(false);
	});
});

it("lets the EC2 lists name the load user family by prefix, and only that family", () => {
	const existing = new Set(["owner"]);
	const lists = (value: string) => ({
		YTIMESY_EC2_WORKSPACE_USERS: value,
		YTIMESY_EC2_PREFER_USERS: value,
	});
	expect(() =>
		assertEc2TrialUsersExist(lists("owner,ytimesy-load-*"), existing),
	).not.toThrow();
	// Any other prefix would never match a real user id: still refused.
	expect(() =>
		assertEc2TrialUsersExist(lists("owner,someone-*"), existing),
	).toThrow("1 user id");
	expect(() =>
		assertEc2TrialUsersExist(lists("owner,ytimesy-*"), existing),
	).toThrow("1 user id");
	expect(() =>
		assertEc2TrialUsersExist(lists("owner,ghost"), existing),
	).toThrow("1 user id");
});

it("forwards the load-test model origin to the edge Worker only when the deploy has it", () => {
	// The edge Worker serves the turn boxes' model proxy (edge.ytimesy.com); the origin's
	// own override never reaches it, so a load user's fake model was refused there.
	expect(
		productionRuntimeSettings({}).YTIMESY_LOAD_MODEL_ORIGIN,
	).toBeUndefined();
	expect(
		productionRuntimeSettings({
			YTIMESY_LOAD_MODEL_ORIGIN: "https://fake.example.workers.dev",
		}).YTIMESY_LOAD_MODEL_ORIGIN,
	).toBe("https://fake.example.workers.dev");
});

it('leaves "make the app your own" off in production unless the project names who gets it', () => {
	expect(productionRuntimeSettings({}).YTIMESY_CUSTOMIZATION_USERS).toBe(
		undefined,
	);
	expect(
		productionRuntimeSettings({ YTIMESY_CUSTOMIZATION_USERS: " " })
			.YTIMESY_CUSTOMIZATION_USERS,
	).toBe(undefined);
	expect(
		productionRuntimeSettings({ YTIMESY_CUSTOMIZATION_USERS: "owner-id" })
			.YTIMESY_CUSTOMIZATION_USERS,
	).toBe("owner-id");
});

it("the origin's own build gets the browser analytics key: without it the live site records no visitor", () => {
	const publish = originPublishEnvironment(
		{
			PATH: "/bin",
			AWS_ACCESS_KEY_ID: "id",
			YTIMESY_BUILD_ID: "b1",
			YTIMESY_ORIGIN_SET_FLAG: "on",
			VITE_POSTHOG_PROJECT_TOKEN: "phc_browser",
			DATABASE_URL: "postgres://never",
		},
		{ APP_URL: "https://example.test" },
	);
	expect(publish).toMatchObject({
		PATH: "/bin",
		AWS_ACCESS_KEY_ID: "id",
		YTIMESY_BUILD_ID: "b1",
		YTIMESY_ORIGIN_SET_FLAG: "on",
		VITE_POSTHOG_PROJECT_TOKEN: "phc_browser",
		YTIMESY_ORIGIN_RUNTIME_JSON: '{"APP_URL":"https://example.test"}',
	});
	expect(publish).not.toHaveProperty("DATABASE_URL");
});

it("the servers' own Node reaches the check of the release through both clean environments", () => {
	const workflow = {
		SERVER_NODE: "/opt/node22/bin/node",
		YTIMESY_ORIGIN_PUBLISH: "1",
		AWS_ACCESS_KEY_ID: "id",
		DATABASE_URL: "postgres://never",
	};
	const deploy = secretDeployEnvironment(workflow, null);
	expect(deploy).not.toHaveProperty("DATABASE_URL");
	expect(deploy.AWS_ACCESS_KEY_ID).toBe("id");
	expect(originPublishEnvironment(deploy, {}).SERVER_NODE).toBe(
		workflow.SERVER_NODE,
	);
});

it("a release whose browser files do not hold the analytics key is refused", () => {
	const files = ["const a=1", 'init("phc_browser",{})'];
	expect(() => assertBuiltAnalytics("phc_browser", files)).not.toThrow();
	expect(() => assertBuiltAnalytics("phc_browser", ["const a=1"])).toThrow(
		/analytics/,
	);
	expect(() => assertBuiltAnalytics(undefined, files)).toThrow(
		/VITE_POSTHOG_PROJECT_TOKEN/,
	);
});

it("Sign in with Apple and its push key reach the deploy from their own secrets, and an unset one is left out", () => {
	const names = [
		"APPLE_TEAM_ID",
		"APPLE_SIGN_IN_KEY_ID",
		"APPLE_SIGN_IN_PRIVATE_KEY",
		"APPLE_PUSH_KEY_ID",
		"APPLE_PUSH_PRIVATE_KEY",
	];
	const workflow = readFileSync(
		".github/workflows/production-deploy.yml",
		"utf8",
	);
	for (const name of names) {
		expect(workflow).toContain(`${name}: \${{ secrets.${name} }}`);
		expect(secretDeployEnvironment({ [name]: "given" }, null)[name]).toBe(
			"given",
		);
		expect(productionRuntimeSettings({ [name]: "given" })[name]).toBe("given");
		// GitHub gives a missing secret as an empty string.
		expect(secretDeployEnvironment({ [name]: "" }, null)).not.toHaveProperty(
			name,
		);
	}
});
