import { describe, expect, it, vi } from "vitest";

vi.mock("../adapters/database", () => ({
	database: () => {
		throw new Error("A computer has no database.");
	},
}));

import {
	codexPlanModels,
	deviceCodexAccess,
	pollCodexSignIn,
	startCodexSignIn,
} from "./device-codex";
import { fakeChatgptToken } from "./device-codex-fixtures";

const NOW = 1_800_000_000_000;
const login = (exp = NOW + 3_600_000, access = fakeChatgptToken({ exp })) =>
	({
		auth_mode: "chatgpt",
		tokens: {
			access_token: access,
			refresh_token: "refresh-1",
			account_id: "acct-1",
		},
	}) as const;

const catalog = {
	models: [
		{ slug: "gpt-6.1-sol", display_name: "GPT-6.1 Sol", priority: 2 },
		{ slug: "gpt-6-luna", display_name: "GPT-6 Luna", priority: 1 },
		{ slug: "internal-only", visibility: "hide", priority: 0 },
	],
};

describe("ChatGPT sign-in on this computer", () => {
	it("gets a code, waits for its approval, then exchanges it for the login", async () => {
		const calls: string[] = [];
		let polls = 0;
		const fetcher = (async (url: string) => {
			calls.push(new URL(url).pathname);
			if (url.endsWith("/deviceauth/usercode"))
				return Response.json({
					device_auth_id: "dev-1",
					user_code: "ABCD-1234",
					interval: "1",
				});
			if (url.endsWith("/deviceauth/token"))
				return ++polls === 1
					? new Response('{"error":{"code":"pending"}}', { status: 403 })
					: Response.json({
							authorization_code: "code-1",
							code_verifier: "verifier-1",
						});
			if (url.endsWith("/oauth/token"))
				return Response.json({
					id_token: fakeChatgptToken({ exp: NOW + 3_600_000 }),
					access_token: fakeChatgptToken({ exp: NOW + 3_600_000 }),
					refresh_token: "refresh-1",
				});
			throw new Error(`unexpected ${url}`);
		}) as typeof fetch;
		const pending = await startCodexSignIn(fetcher, NOW);
		expect(pending.userCode).toBe("ABCD-1234");
		expect(pending.verificationUrl).toBe(
			"https://auth.openai.com/codex/device",
		);
		expect(await pollCodexSignIn(pending, fetcher, NOW)).toEqual({
			status: "pending",
		});
		const done = await pollCodexSignIn(pending, fetcher, NOW);
		expect(done.status).toBe("connected");
		if (done.status === "connected")
			expect(done.login.tokens.account_id).toBe("acct-1");
		expect(calls).toEqual([
			"/api/accounts/deviceauth/usercode",
			"/api/accounts/deviceauth/token",
			"/api/accounts/deviceauth/token",
			"/oauth/token",
		]);
	});

	it("says so when the code expired", async () => {
		const result = await pollCodexSignIn(
			{
				deviceAuthId: "d",
				userCode: "c",
				verificationUrl: "https://auth.openai.com/codex/device",
				intervalSeconds: 5,
				expiresAt: NOW - 1,
			},
			(async () => {
				throw new Error("no request after expiry");
			}) as unknown as typeof fetch,
			NOW,
		);
		expect(result).toEqual({
			status: "failed",
			message: "The ChatGPT sign-in code expired. Sign in again.",
		});
	});
});

describe("a local chat's model access on the ChatGPT plan", () => {
	it("sends the login only to ChatGPT's Codex backend, with the account header", async () => {
		const seen: { url: string; auth: string | null; account: string | null }[] =
			[];
		const access = deviceCodexAccess({
			login: login(),
			save: async () => {},
			userId: "u1",
			now: () => NOW,
			fetch: (async (url: string, init?: RequestInit) => {
				const headers = new Headers(init?.headers);
				seen.push({
					url,
					auth: headers.get("authorization"),
					account: headers.get("chatgpt-account-id"),
				});
				return new Response("{}");
			}) as typeof fetch,
		});
		await access.fetch("https://chatgpt.com/backend-api/codex/responses", {
			method: "POST",
		});
		expect(seen[0]?.auth).toMatch(/^Bearer /);
		expect(seen[0]?.account).toBe("acct-1");
		await expect(
			access.fetch("https://evil.example/codex/responses"),
		).rejects.toThrow("Unexpected subscription destination.");
		expect(seen).toHaveLength(1);
	});

	it("refreshes a login about to expire, and a refused one, and keeps it", async () => {
		const saved: string[] = [];
		const fresh = login(
			NOW + 7_200_000,
			fakeChatgptToken({ exp: NOW + 7_200_000 }),
		);
		const refresh = vi.fn(async () => fresh);
		let first = true;
		const access = deviceCodexAccess({
			login: login(NOW + 60_000),
			save: async (next) => {
				saved.push(next.tokens.access_token);
			},
			userId: "u1",
			now: () => NOW,
			refresh: refresh as never,
			fetch: (async () => {
				if (first) {
					first = false;
					return new Response(null, { status: 401 });
				}
				return new Response("{}");
			}) as typeof fetch,
		});
		const response = await access.fetch(
			"https://chatgpt.com/backend-api/codex/responses",
			{ method: "POST" },
		);
		expect(response.status).toBe(200);
		// Once before the request (it was about to expire), once after the 401.
		expect(refresh).toHaveBeenCalledTimes(2);
		expect(saved).toEqual([
			fresh.tokens.access_token,
			fresh.tokens.access_token,
		]);
	});

	it("chooses the turn's model from the account's own catalog", async () => {
		const access = deviceCodexAccess({
			login: login(),
			save: async () => {},
			userId: "u1",
			now: () => NOW,
			fetch: (async () => Response.json(catalog)) as unknown as typeof fetch,
		});
		const selection = await access.codexSelection?.({
			modelId: "gpt-6.1-sol",
			fast: false,
			alternateContext: false,
			cacheScopeId: "chat-1",
		});
		expect(selection?.selected.slug).toBe("gpt-6.1-sol");
		expect(selection?.cacheKey).toMatch(/^[0-9a-f]{64}$/);
		await expect(
			access.codexSelection?.({
				modelId: "not-on-this-plan",
				fast: false,
				alternateContext: false,
				cacheScopeId: "chat-1",
			}),
		).rejects.toThrow("no longer available on your current Codex plan");
	});

	it("reads the real catalog, which is hundreds of kilobytes (each model carries its instructions)", async () => {
		const big = {
			models: catalog.models.map((row) => ({
				...row,
				base_instructions: "x".repeat(150_000),
			})),
		};
		const fetched = (async () =>
			new Response(JSON.stringify(big))) as unknown as typeof fetch;
		const access = deviceCodexAccess({
			login: login(),
			save: async () => {},
			userId: "u1",
			now: () => NOW,
			fetch: fetched,
		});
		const selection = await access.codexSelection?.({
			modelId: "gpt-6.1-sol",
			fast: false,
			alternateContext: false,
			cacheScopeId: "chat-1",
		});
		expect(selection?.selected.slug).toBe("gpt-6.1-sol");
		expect(
			await codexPlanModels(
				login(
					Date.now() + 3_600_000,
					fakeChatgptToken({ exp: Date.now() + 3_600_000 }),
				),
				async () => {},
				fetched,
			),
		).toHaveLength(2);
	});

	it("lists the plan's models for the picker as the cloud does: visible, in order", async () => {
		expect(
			await codexPlanModels(
				login(
					Date.now() + 3_600_000,
					fakeChatgptToken({ exp: Date.now() + 3_600_000 }),
				),
				async () => {},
				(async () => Response.json(catalog)) as unknown as typeof fetch,
			),
		).toEqual([
			{ id: "gpt-6-luna", label: "GPT-6 Luna" },
			{ id: "gpt-6.1-sol", label: "GPT-6.1 Sol" },
		]);
	});

	it("marks the models whose plan has Fast mode", async () => {
		const withFast = {
			models: [
				{
					slug: "gpt-6.1-sol",
					display_name: "GPT-6.1 Sol",
					priority: 1,
					service_tiers: [{ id: "priority" }],
				},
				{ slug: "gpt-6-luna", display_name: "GPT-6 Luna", priority: 2 },
			],
		};
		expect(
			await codexPlanModels(
				login(
					Date.now() + 3_600_000,
					fakeChatgptToken({ exp: Date.now() + 3_600_000 }),
				),
				async () => {},
				(async () => Response.json(withFast)) as unknown as typeof fetch,
			),
		).toEqual([
			{ id: "gpt-6.1-sol", label: "GPT-6.1 Sol", fast: true },
			{ id: "gpt-6-luna", label: "GPT-6 Luna" },
		]);
	});
});
