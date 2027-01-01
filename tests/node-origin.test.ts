import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { ANDROID_BUILD } from "../src/domain/android-release";
import { CLAUDE_CODE_NEEDS } from "../src/domain/cli-model-requirements";
import {
	buildNodeOrigin,
	REPOSITORY,
	type RunningOrigin,
	seedSession,
	startNodeOrigin,
	startTestDatabase,
} from "./support/node-origin";

let database: Awaited<ReturnType<typeof startTestDatabase>>;
let origin: RunningOrigin;

beforeAll(async () => {
	buildNodeOrigin();
	database = await startTestDatabase();
	origin = await startNodeOrigin(database.url);
}, 300_000);

afterAll(async () => {
	await origin?.stop("SIGKILL");
	await database?.stop();
});

const wsUrl = (path: string) => `${origin.url.replace("http", "ws")}${path}`;

/** The HTTP status a WebSocket upgrade was refused with, or 101 when it opened. */
function upgradeStatus(path: string, headers: Record<string, string>) {
	return new Promise<number>((done) => {
		const socket = new WebSocket(wsUrl(path), { headers });
		socket.on("unexpected-response", (_, response) =>
			done(response.statusCode ?? 0),
		);
		socket.on("open", () => {
			socket.close();
			done(101);
		});
		socket.on("error", () => undefined);
	});
}

describe("the Node origin, built and run as production runs it", () => {
	it("answers /healthz and reports its build", async () => {
		const response = await fetch(`${origin.url}/healthz`);
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			status: "ok",
			build: "node-origin-test",
		});
	});

	it("renders the home page on the server", async () => {
		const response = await fetch(origin.url, {
			headers: { accept: "text/html" },
		});
		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toContain("text/html");
		const html = await response.text();
		expect(html).toContain("<html");
		expect(html).toContain("/assets/");
	});

	it("serves built files with long cache headers and refuses path escapes", async () => {
		const page = await (await fetch(origin.url)).text();
		const asset = /\/assets\/[^"' )]+\.js/.exec(page)?.[0];
		expect(asset).toBeTruthy();
		const response = await fetch(`${origin.url}${asset}`);
		expect(response.status).toBe(200);
		expect(response.headers.get("cache-control")).toBe(
			"public, max-age=31536000, immutable",
		);
		expect(response.headers.get("content-type")).toContain("javascript");
		const again = await fetch(`${origin.url}${asset}`, {
			headers: { "if-none-match": response.headers.get("etag") ?? "" },
		});
		expect(again.status).toBe(304);
		const outside = await fetch(`${origin.url}/..%2f..%2fpackage.json`);
		expect(outside.status).not.toBe(200);
		const headers = await fetch(`${origin.url}/_headers`);
		expect(headers.status).not.toBe(200);
	});

	it("serves /api routes", async () => {
		const version = await fetch(`${origin.url}/api/version`);
		expect(version.status).toBe(200);
		expect(await version.json()).toEqual({
			build: "node-origin-test",
			androidBuild: ANDROID_BUILD,
			// The desktop version policy (docs/desktop-versioning.md): null when unset.
			minDesktopVersion: null,
			latestStable: null,
			latestBeta: null,
			// What each Claude model needs, for an app older than the model (docs/local-execution.md).
			claudeCodeNeeds: CLAUDE_CODE_NEEDS,
		});
		const providers = await fetch(`${origin.url}/api/identity/providers`);
		expect(providers.status).toBe(200);
		expect(
			((await providers.json()) as { socialProviders: string[] })
				.socialProviders,
		).toContain("github");
	});

	it("runs a server function", async () => {
		// readPrivacyRegionFn: a GET server function that reads the visitor's country
		// (Cloudflare's cf-ipcountry header reaches the origin through the tunnel).
		const assets = join(REPOSITORY, ".output/server/app/assets");
		const bundle = readdirSync(assets).find((name) =>
			name.startsWith("privacy-region.fn-"),
		);
		const id = /id: "([0-9a-f]{64})",\s+name: "readPrivacyRegionFn"/.exec(
			readFileSync(join(assets, bundle ?? ""), "utf8"),
		)?.[1];
		expect(id).toBeTruthy();
		const call = (country: string) =>
			fetch(`${origin.url}/_serverFn/${id}`, {
				headers: {
					"x-tsr-serverFn": "true",
					accept: "application/json",
					"cf-ipcountry": country,
				},
			});
		const outside = await call("US");
		expect(outside.status).toBe(200);
		expect(await outside.text()).toContain("strict");
		const inside = await (await call("DE")).text();
		expect(inside).not.toBe(await (await call("US")).text());
	});

	it("round-trips the session cookie: read the session, sign out, no session", async () => {
		const user = await seedSession(database.db, "cookie");
		const headers = { cookie: user.cookie, origin: origin.url };
		const read = await fetch(`${origin.url}/api/auth/get-session`, { headers });
		expect(read.status).toBe(200);
		const session = (await read.json()) as { user?: { email?: string } } | null;
		expect(session?.user?.email).toBe(user.email);

		const signOut = await fetch(`${origin.url}/api/auth/sign-out`, {
			method: "POST",
			headers: { ...headers, "content-type": "application/json" },
			body: "{}",
		});
		expect(signOut.status).toBe(200);
		// The cookie is cleared in the browser and the row is gone in the database.
		expect(
			signOut.headers
				.getSetCookie()
				.some((cookie) => /Max-Age=0/i.test(cookie)),
		).toBe(true);
		const rows = await database.db.query(
			"select 1 from auth_session where token = $1",
			[user.token],
		);
		expect(rows.rows).toHaveLength(0);
	});

	it("upgrades the hub socket and answers its first message", async () => {
		const user = await seedSession(database.db, "hub");
		// No session: refused before a socket exists. Foreign Origin: refused.
		expect(await upgradeStatus("/api/user/live", { origin: origin.url })).toBe(
			401,
		);
		expect(
			await upgradeStatus("/api/user/live", {
				origin: "https://evil.example",
				cookie: user.cookie,
			}),
		).toBe(403);

		const first = await new Promise<string>((done, fail) => {
			const socket = new WebSocket(wsUrl("/api/user/live"), {
				headers: { origin: origin.url, cookie: user.cookie },
			});
			socket.once("message", (data) => {
				done(data.toString());
				socket.close();
			});
			socket.once("error", fail);
			socket.once("unexpected-response", (_, response) =>
				fail(new Error(`upgrade answered ${response.statusCode}`)),
			);
		});
		expect(JSON.parse(first)).toBeTypeOf("object");
	});

	it("shuts down gracefully on SIGTERM: sockets get 1001, the process exits 0", async () => {
		const own = await startNodeOrigin(database.url);
		const user = await seedSession(database.db, "shutdown");
		const closed = new Promise<number>((done, fail) => {
			const socket = new WebSocket(
				`${own.url.replace("http", "ws")}/api/user/live`,
				{ headers: { origin: own.url, cookie: user.cookie } },
			);
			socket.once("message", () => void own.stop("SIGTERM"));
			socket.once("close", (code) => done(code));
			socket.once("error", fail);
		});
		expect(await closed).toBe(1001);
		await new Promise<void>((done) => own.child.once("exit", () => done()));
		expect(own.child.exitCode).toBe(0);
		expect(own.output()).toContain("ytimesy origin stopping");
		await expect(fetch(`${own.url}/healthz`)).rejects.toThrow();
	}, 60_000);
});
