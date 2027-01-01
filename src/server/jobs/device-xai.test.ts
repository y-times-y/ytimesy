import { describe, expect, it, vi } from "vitest";
import { XaiSubscriptionUnavailable } from "#/domain/api-turn-failure";
import { failoverReason } from "#/domain/model-failover-reason";
import {
	deviceXaiFetch,
	grokCliLogin,
	parseXaiLogin,
	XaiLoginExpired,
	xaiLoginJson,
} from "./device-xai";

const KEY = "https://auth.x.ai::client";
const file = (over: Record<string, unknown> = {}) => ({
	[KEY]: {
		auth_mode: "oidc",
		key: "access-1",
		refresh_token: "refresh-1",
		expires_at: "2026-10-02T11:44:01.026652Z",
		oidc_issuer: "https://auth.x.ai/oauth2",
		oidc_client_id: "b1a00492-073a-47ea-816f-4c329264a828",
		...over,
	},
});

describe("grokCliLogin", () => {
	it("reads the CLI's xAI login", () => {
		expect(grokCliLogin(file())).toEqual({
			accessToken: "access-1",
			refreshToken: "refresh-1",
			expiresAt: Date.parse("2026-10-02T11:44:01.026652Z"),
		});
	});
	it("refuses a file with no refresh token, another issuer, or junk", () => {
		expect(grokCliLogin(file({ refresh_token: undefined }))).toBeNull();
		expect(
			grokCliLogin(file({ oidc_issuer: "https://acme.okta.com" })),
		).toBeNull();
		expect(grokCliLogin({})).toBeNull();
		expect(grokCliLogin("x")).toBeNull();
	});
	it("treats a missing or odd expiry as already expired", () => {
		expect(grokCliLogin(file({ expires_at: undefined }))?.expiresAt).toBe(0);
	});
});

describe("parseXaiLogin", () => {
	it("tells a stored login from an API key", () => {
		const login = grokCliLogin(file()) as NonNullable<
			ReturnType<typeof grokCliLogin>
		>;
		expect(parseXaiLogin(xaiLoginJson(login))).toEqual(login);
		expect(parseXaiLogin("xai-abc")).toBeNull();
		expect(parseXaiLogin("{bad")).toBeNull();
	});
});

describe("a used-up Grok plan", () => {
	const answer = (status: number, body: string) =>
		deviceXaiFetch({
			login: {
				accessToken: "a",
				refreshToken: "r",
				expiresAt: Date.now() + 3_600_000,
			},
			renew: async () => {
				throw new Error("not asked");
			},
			transport: (async () =>
				new Response(body, { status })) as unknown as typeof fetch,
		})("https://api.x.ai/v1/responses", { method: "POST", body: "{}" });
	it("is read from xAI's 403, as in the cloud", async () => {
		const failed = await answer(
			403,
			"You have run out of credits or need a Grok subscription",
		).catch((error: unknown) => error);
		expect(failed).toBeInstanceOf(XaiSubscriptionUnavailable);
		expect(failoverReason(failed)).toBe("usage-limit");
	});
	it("is not any other refusal: that one is answered as xAI wrote it", async () => {
		const other = await answer(403, "blocked at the edge");
		expect(other.status).toBe(403);
		expect(await other.text()).toBe("blocked at the edge");
	});
});

describe("deviceXaiFetch", () => {
	const ok = () => new Response("{}", { status: 200 });
	const renewed = (accessToken: string) => ({
		accessToken,
		refreshToken: "refresh-2",
		expiresAt: Date.now() + 3_600_000,
	});
	const bearerOf = (call: unknown[]) =>
		new Headers((call[1] as RequestInit).headers).get("authorization");

	it("sends a fresh token as is, without refreshing", async () => {
		const transport = vi.fn(async () => ok());
		const renew = vi.fn();
		const fetcher = deviceXaiFetch({
			login: {
				accessToken: "a",
				refreshToken: "r",
				expiresAt: Date.now() + 3_600_000,
			},
			renew,
			transport: transport as never,
		});
		await fetcher("https://api.x.ai/v1/models", {});
		expect(renew).not.toHaveBeenCalled();
		expect(bearerOf(transport.mock.calls[0] as never)).toBe("Bearer a");
	});

	it("renews an expired sign-in first, and goes on with the new one", async () => {
		const transport = vi.fn(async () => ok());
		const renew = vi.fn(async (_token: string) => renewed("a2"));
		const fetcher = deviceXaiFetch({
			login: { accessToken: "a", refreshToken: "r", expiresAt: 1 },
			renew,
			transport: transport as never,
		});
		await fetcher("https://api.x.ai/v1/models", {});
		await fetcher("https://api.x.ai/v1/models", {});
		expect(renew.mock.calls).toEqual([["r"]]);
		expect(bearerOf(transport.mock.calls[0] as never)).toBe("Bearer a2");
	});

	it("on a 401 refreshes once and retries", async () => {
		const transport = vi
			.fn()
			.mockResolvedValueOnce(new Response("no", { status: 401 }))
			.mockResolvedValueOnce(ok());
		const fetcher = deviceXaiFetch({
			login: {
				accessToken: "a",
				refreshToken: "r",
				expiresAt: Date.now() + 3_600_000,
			},
			renew: async () => renewed("a3"),
			transport: transport as never,
		});
		const response = await fetcher("https://api.x.ai/v1/x", {
			method: "POST",
			body: "{}",
		});
		expect(response.status).toBe(200);
		expect(bearerOf(transport.mock.calls[1] as never)).toBe("Bearer a3");
	});

	it("passes a refusal of one model on as the model's, not a spent plan", async () => {
		const fetcher = deviceXaiFetch({
			login: {
				accessToken: "a",
				refreshToken: "r",
				expiresAt: Date.now() + 3_600_000,
			},
			renew: async () => renewed("a4"),
			transport: (async () =>
				new Response(
					JSON.stringify({
						error: "Access to grok-5-beta is limited to selected teams.",
					}),
					{ status: 403 },
				)) as never,
		});
		const response = await fetcher("https://api.x.ai/v1/responses", {
			method: "POST",
			body: "{}",
		});
		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({
			error: { code: "model_not_found" },
		});
	});

	it("says the sign-in expired when xAI rejects the refresh token", async () => {
		const fetcher = deviceXaiFetch({
			login: { accessToken: "a", refreshToken: "r", expiresAt: 1 },
			transport: (async () => ok()) as never,
			renew: async () => {
				throw new XaiLoginExpired();
			},
		});
		await expect(fetcher("https://api.x.ai/v1/models", {})).rejects.toThrow(
			/Sign in with Grok again/,
		);
	});
});
