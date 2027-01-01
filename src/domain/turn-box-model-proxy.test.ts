import { describe, expect, it, vi } from "vitest";
import {
	CodexEgressUnavailable,
	CodexReconnectRequired,
	XaiSubscriptionUnavailable,
} from "./api-turn-failure";
import { REFUSED_ENDPOINTS } from "./custom-model-endpoint-cases";
import { modelConnectionInput } from "./model-connection";
import {
	CUSTOM_CHOICE,
	keyChoiceConnection,
	keyProviderChoices,
} from "./provider-access";
import { generateTurnBoxKeyPair, issueTurnBoxGrant } from "./turn-box-grant";
import {
	proxyTurnBoxModel,
	TURN_BOX_MODEL_ORIGINS,
	type TurnBoxModelAuthorization,
	turnBoxModelPath,
} from "./turn-box-model-proxy";
import {
	SUBSCRIPTION_ERROR_HEADER,
	subscriptionErrorOf,
	subscriptionRefusalOf,
} from "./turn-box-subscription";

const scope = {
	userId: "user-1",
	sessionId: "11111111-1111-4111-8111-111111111111",
	turnId: "22222222-2222-4222-8222-222222222222",
	leaseId: "33333333-3333-4333-8333-333333333333",
	boxId: "box-a",
};
const ok = (
	over: Partial<Extract<TurnBoxModelAuthorization, { kind: "ok" }>> = {},
) =>
	({
		kind: "ok",
		connectionKind: "key",
		provider: "openai",
		baseUrl: "https://api.openai.com/v1",
		apiKey: "sk-real-key",
		...over,
	}) as TurnBoxModelAuthorization;

const sentHeaders = (upstream: { mock: { calls: unknown[][] } }) =>
	new Headers(((upstream.mock.calls[0] ?? [])[1] as RequestInit).headers);

async function setup(
	authorization: TurnBoxModelAuthorization | Error,
	path = "chat/completions",
) {
	const keys = await generateTurnBoxKeyPair();
	const grant = await issueTurnBoxGrant(keys.privateKey, scope);
	const upstream = vi.fn(
		async (_url: string, _init: RequestInit) =>
			new Response("data: hi\n\n", {
				headers: { "content-type": "text/event-stream", "set-cookie": "x=1" },
			}),
	);
	const run = (headers: Record<string, string> = {}, method = "POST") =>
		proxyTurnBoxModel(
			new Request(`https://edge.test/box/v1/model/${path}`, {
				method,
				headers: {
					authorization: `Bearer ${grant}`,
					"content-type": "application/json",
					cookie: "secret",
					...headers,
				},
				body: method === "POST" ? JSON.stringify({ model: "m" }) : undefined,
			}),
			{
				publicKey: keys.publicKey,
				authorize: async () => {
					if (authorization instanceof Error) throw authorization;
					return authorization;
				},
				upstream: upstream as unknown as typeof fetch,
				log: () => undefined,
			},
		);
	return { run, upstream, keys, grant };
}

describe("turn box model proxy", () => {
	it("streams to the official origin with the real key, forwarding only allowlisted headers", async () => {
		const { run, upstream } = await setup(ok());
		const response = await run();
		expect(response.status).toBe(200);
		expect(await response.text()).toBe("data: hi\n\n");
		expect(response.headers.get("set-cookie")).toBeNull();
		const [url, init] = upstream.mock.calls[0] as [string, RequestInit];
		expect(url).toBe("https://api.openai.com/v1/chat/completions");
		const headers = new Headers(init.headers);
		expect(headers.get("authorization")).toBe("Bearer sk-real-key");
		expect(headers.get("cookie")).toBeNull();
		expect(init.redirect).toBe("manual");
	});

	it("says which model was served, for a key and a plan alike, and only when it was", async () => {
		const served = vi.fn(async (_model: string) => undefined);
		const key = await setup(ok({ served }));
		const answer = await key.run();
		expect(await answer.text()).toBe("data: hi\n\n");
		expect(served.mock.calls).toEqual([["m"]]);
		// The provider still gets the whole request.
		const sent = (key.upstream.mock.calls[0] as [string, RequestInit])[1];
		expect(await new Response(sent.body).text()).toBe('{"model":"m"}');
		const google = await setup(
			ok({
				served,
				provider: "google",
				baseUrl: "https://generativelanguage.googleapis.com/v1beta",
			}),
			"models/gemini-x:streamGenerateContent",
		);
		await google.run();
		expect(served).toHaveBeenLastCalledWith("gemini-x");
		served.mockClear();
		const plan = (status: number) =>
			setup({
				kind: "ok",
				connectionKind: "subscription",
				subscription: "xai",
				baseUrl: "https://api.x.ai/v1",
				send: async () => new Response("{}", { status }),
				served,
			});
		await (await plan(429)).run();
		expect(served).not.toHaveBeenCalled();
		await (await plan(200)).run();
		expect(served.mock.calls).toEqual([["m"]]);
		// Clearing a memory that fails never fails the answer.
		served.mockRejectedValueOnce(new Error("database down"));
		expect((await (await plan(200)).run()).status).toBe(200);
	});

	it("uses each provider's key header", async () => {
		const anthropic = await setup(
			ok({ provider: "anthropic", baseUrl: "https://api.anthropic.com/v1" }),
			"messages",
		);
		await anthropic.run();
		expect(sentHeaders(anthropic.upstream).get("x-api-key")).toBe(
			"sk-real-key",
		);
		const google = await setup(
			ok({
				provider: "google",
				baseUrl: "https://generativelanguage.googleapis.com/v1beta",
			}),
			"models/gemini-x:streamGenerateContent",
		);
		await google.run();
		expect(sentHeaders(google.upstream).get("x-goog-api-key")).toBe(
			"sk-real-key",
		);
	});

	it("refuses origins outside the official allowlist, without calling upstream", async () => {
		for (const baseUrl of [
			"https://evil.example/v1",
			"http://api.openai.com/v1",
			"https://api.openai.com.evil.example/v1",
			"https://user:pw@api.openai.com/v1",
			"https://api.openai.com:8443/v1",
		]) {
			const { run, upstream } = await setup(ok({ baseUrl }));
			expect((await run()).status).toBe(403);
			expect(upstream).not.toHaveBeenCalled();
		}
		expect(TURN_BOX_MODEL_ORIGINS.has("https://api.openai.com")).toBe(true);
	});

	it("reaches every maker whose key Settings takes, and nothing beyond those", async () => {
		// An xAI key was refused here while Settings offers it.
		for (const choice of keyProviderChoices()) {
			if (choice.id === CUSTOM_CHOICE) continue;
			const { baseUrl } = modelConnectionInput.parse(
				keyChoiceConnection(choice.id, {
					label: "",
					apiKey: "sk-real-key",
					baseUrl: "",
				}),
			);
			const { run, upstream } = await setup(
				ok({ provider: "compatible", baseUrl }),
			);
			expect((await run()).status, choice.id).toBe(200);
			expect(upstream.mock.calls[0]?.[0]).toBe(`${baseUrl}/chat/completions`);
		}
		expect([...TURN_BOX_MODEL_ORIGINS].sort()).toEqual([
			"https://api.anthropic.com",
			"https://api.deepseek.com",
			"https://api.meta.ai",
			"https://api.mistral.ai",
			"https://api.openai.com",
			"https://api.x.ai",
			"https://generativelanguage.googleapis.com",
			"https://openrouter.ai",
		]);
	});

	it("calls a person's own endpoint: their saved address, their key, model calls only", async () => {
		const mine = {
			provider: "compatible" as const,
			baseUrl: "https://gateway.example.com/v1",
		};
		const { run, upstream } = await setup(ok(mine));
		expect((await run()).status).toBe(200);
		const [url, init] = upstream.mock.calls[0] as [string, RequestInit];
		expect(url).toBe("https://gateway.example.com/v1/chat/completions");
		const sent = new Headers(init.headers);
		expect(sent.get("authorization")).toBe("Bearer sk-real-key");
		expect(sent.get("cookie")).toBeNull();
		expect(init.redirect).toBe("manual");
		// Nothing but a model call reaches it.
		for (const path of ["models", "admin/keys", "chat/completions/x"]) {
			const other = await setup(ok(mine), path);
			expect((await other.run()).status, path).toBe(403);
			expect(other.upstream).not.toHaveBeenCalled();
		}
	});

	it("does not follow a person's endpoint anywhere else", async () => {
		const { run, upstream } = await setup(
			ok({ provider: "compatible", baseUrl: "https://gateway.example.com/v1" }),
		);
		upstream.mockResolvedValue(
			new Response(null, {
				status: 307,
				headers: { location: "https://edge.ytimesy.com/" },
			}),
		);
		expect((await run()).status).toBe(502);
		expect(upstream).toHaveBeenCalledTimes(1);
	});

	it.each(REFUSED_ENDPOINTS)(
		"never calls %s, even when it is what was saved",
		async (baseUrl) => {
			const { run, upstream } = await setup(
				ok({ provider: "compatible", baseUrl }),
			);
			expect((await run()).status).toBe(403);
			expect(upstream).not.toHaveBeenCalled();
		},
	);

	it("reaches one extra origin only when the authorization carries exactly that permitted origin", async () => {
		const fake = "https://fake.example.workers.dev";
		const allowed = await setup(
			ok({
				provider: "anthropic",
				baseUrl: `${fake}/v1`,
				permittedOrigin: fake,
			}),
		);
		expect((await allowed.run()).status).not.toBe(403);
		expect(allowed.upstream).toHaveBeenCalled();
		// The same host without the permission, or with a different permitted origin, is refused.
		for (const over of [
			{ baseUrl: `${fake}/v1` },
			{ baseUrl: `${fake}/v1`, permittedOrigin: "https://other.example" },
			{ baseUrl: "https://evil.example/v1", permittedOrigin: fake },
		]) {
			const { run, upstream } = await setup(
				ok({ provider: "anthropic", ...over }),
			);
			expect((await run()).status).toBe(403);
			expect(upstream).not.toHaveBeenCalled();
		}
	});

	it("refuses non-API-key connections and refused authorizations", async () => {
		for (const kind of ["subscription", "codex", "claude"]) {
			const { run, upstream } = await setup(ok({ connectionKind: kind }));
			expect((await run()).status).toBe(403);
			expect(upstream).not.toHaveBeenCalled();
		}
		const stale = await setup({ kind: "refused", status: 401 });
		expect((await stale.run()).status).toBe(401);
		expect(stale.upstream).not.toHaveBeenCalled();
		const down = await setup(new Error("db down"));
		expect((await down.run()).status).toBe(503);
	});

	it("reserves the request's tokens from its size, refusing a spent budget or an undeclared size", async () => {
		const keys = await generateTurnBoxKeyPair();
		const grant = await issueTurnBoxGrant(keys.privateKey, scope);
		const upstream = vi.fn(async () => new Response("ok"));
		const run = (reserve: () => Promise<boolean>, length?: string) =>
			proxyTurnBoxModel(
				new Request("https://edge.test/box/v1/model/chat/completions", {
					method: "POST",
					headers: {
						authorization: `Bearer ${grant}`,
						...(length ? { "content-length": length } : {}),
					},
					body: "{}",
				}),
				{
					publicKey: keys.publicKey,
					authorize: async () => ok(),
					reserve,
					upstream: upstream as unknown as typeof fetch,
					log: () => undefined,
				},
			);
		const reserved = vi.fn(async () => true);
		expect((await run(reserved, "2")).status).toBe(200);
		expect(reserved).toHaveBeenCalledWith(
			expect.objectContaining({ turnId: scope.turnId }),
			2,
		);
		expect((await run(async () => false, "2")).status).toBe(429);
		expect((await run(async () => true)).status).toBe(411);
		expect(upstream).toHaveBeenCalledOnce();
	});

	it("refuses a bad or forged grant, wrong method and unsafe paths", async () => {
		const { run, upstream } = await setup(ok());
		expect((await run({ authorization: "Bearer ytbg1.x.y" })).status).toBe(401);
		expect((await run({}, "GET")).status).toBe(404);
		for (const path of [
			"../admin",
			"%2e%2e/admin",
			"a//b",
			"a%2Fb",
			"a?key=1",
			"a@b",
		]) {
			const url = new URL(`https://edge.test/box/v1/model/${path}`);
			expect(turnBoxModelPath(url)).toBeNull();
		}
		expect(
			turnBoxModelPath(
				new URL("https://edge.test/box/v1/model/m:stream?alt=sse"),
			),
		).toBe("/m:stream?alt=sse");
		expect(
			turnBoxModelPath(new URL("https://edge.test/box/v1/model/m?key=abc")),
		).toBeNull();
		expect(upstream).not.toHaveBeenCalled();
	});
});

describe("turn box model proxy, subscription routes", () => {
	const codex = (send: (url: string, init: RequestInit) => Promise<Response>) =>
		({
			kind: "ok",
			connectionKind: "subscription",
			subscription: "codex",
			baseUrl: "https://chatgpt.com/backend-api/codex",
			send,
		}) as TurnBoxModelAuthorization;
	const call = async (
		authorization: TurnBoxModelAuthorization,
		path: string,
		headers: Record<string, string> = {},
	) => {
		const keys = await generateTurnBoxKeyPair();
		const grant = await issueTurnBoxGrant(keys.privateKey, scope);
		return proxyTurnBoxModel(
			new Request(`https://edge.test/box/v1/model/${path}`, {
				method: "POST",
				headers: {
					authorization: `Bearer ${grant}`,
					"content-type": "application/json",
					"chatgpt-account-id": "from-the-box",
					...headers,
				},
				body: JSON.stringify({ model: "m" }),
			}),
			{
				publicKey: keys.publicKey,
				authorize: async () => authorization,
				// A subscription is not an API key: no token reservation is asked.
				reserve: async () => {
					throw new Error("a subscription turn reserves no API tokens");
				},
				log: () => undefined,
			},
		);
	};

	it("hands the edge the request body whole and never the box's authorization or account header", async () => {
		const send = vi.fn(
			async (_url: string, _init: RequestInit) => new Response("ok"),
		);
		const response = await call(codex(send), "codex/responses", {
			"session-id": "a".repeat(64),
		});
		expect(response.status).toBe(200);
		const [url, init] = send.mock.calls[0] as [string, RequestInit];
		expect(url).toBe("https://chatgpt.com/backend-api/codex/responses");
		expect(init.body).toBe(JSON.stringify({ model: "m" }));
		expect(init.redirect).toBe("manual");
		const headers = new Headers(init.headers);
		expect(headers.get("session-id")).toBe("a".repeat(64));
		expect(headers.get("authorization")).toBeNull();
		expect(headers.get("chatgpt-account-id")).toBeNull();
		expect(headers.get("cookie")).toBeNull();
	});

	it("serves only the Codex responses path and the account's own origins", async () => {
		const send = vi.fn(async () => new Response("ok"));
		for (const path of [
			"codex/models",
			"codex/responses/compact",
			"wham/usage",
		])
			expect((await call(codex(send), path)).status).toBe(403);
		const elsewhere = {
			...codex(send),
			baseUrl: "https://evil.example/backend-api/codex",
		} as TurnBoxModelAuthorization;
		expect((await call(elsewhere, "codex/responses")).status).toBe(403);
		expect(send).not.toHaveBeenCalled();
	});

	it("streams the answer through without waiting for it to end, passing the plan's usage headers", async () => {
		let finish!: () => void;
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new TextEncoder().encode("data: one\n\n"));
				finish = () => controller.close();
			},
		});
		const response = await call(
			codex(
				async () =>
					new Response(stream, {
						headers: {
							"content-type": "text/event-stream",
							"x-codex-primary-used-percent": "42",
							"set-cookie": "cf=1",
							"x-internal": "no",
						},
					}),
			),
			"codex/responses",
		);
		// The first chunk is readable while the upstream is still open.
		const reader = (response.body as ReadableStream<Uint8Array>).getReader();
		expect(new TextDecoder().decode((await reader.read()).value)).toBe(
			"data: one\n\n",
		);
		finish();
		expect((await reader.read()).done).toBe(true);
		expect(response.headers.get("x-codex-primary-used-percent")).toBe("42");
		expect(response.headers.get("set-cookie")).toBeNull();
		expect(response.headers.get("x-internal")).toBeNull();
	});

	it("tells the box a sign-in problem by code, with no upstream detail", async () => {
		const response = await call(
			codex(async () => {
				throw new CodexReconnectRequired();
			}),
			"codex/responses",
		);
		expect(response.status).toBe(403);
		expect(response.headers.get(SUBSCRIPTION_ERROR_HEADER)).toBe(
			"codex-reconnect",
		);
		expect(subscriptionErrorOf("codex-reconnect", {})).toBeInstanceOf(
			CodexReconnectRequired,
		);
		const grok = await call(
			{
				...codex(async () => {
					throw new XaiSubscriptionUnavailable("not-eligible");
				}),
				subscription: "xai",
				baseUrl: "https://api.x.ai/v1",
			} as TurnBoxModelAuthorization,
			"chat/completions",
		);
		expect(grok.headers.get(SUBSCRIPTION_ERROR_HEADER)).toBe(
			"xai-not-eligible",
		);
		expect(subscriptionErrorOf("xai-not-eligible", null)).toMatchObject({
			reason: "not-eligible",
		});
		const egress = subscriptionRefusalOf(
			new CodexEgressUnavailable([{ path: "vpc", reason: "blocked" }]),
		);
		expect(egress).toMatchObject({ code: "codex-egress", status: 503 });
		expect(subscriptionErrorOf("codex-egress", egress?.body)).toBeInstanceOf(
			CodexEgressUnavailable,
		);
		// Anything else is an ordinary failure, not a sign-in problem.
		const other = await call(
			codex(async () => {
				throw new Error("boom");
			}),
			"codex/responses",
		);
		expect(other.status).toBe(502);
		expect(other.headers.get(SUBSCRIPTION_ERROR_HEADER)).toBeNull();
	});
});

describe("turn box model proxy: an upstream error says what answered", () => {
	it("logs the status, the server and a short body head of an upstream 4xx or 5xx, never a key", async () => {
		const keys = await generateTurnBoxKeyPair();
		const grant = await issueTurnBoxGrant(keys.privateKey, scope);
		const logged: { message: string; detail: Record<string, unknown> }[] = [];
		const upstream = vi.fn(
			async () =>
				new Response("error code: 1010 sk-real-key", {
					status: 403,
					headers: { server: "cloudflare", "cf-ray": "abc123-IAD" },
				}),
		);
		const response = await proxyTurnBoxModel(
			new Request("https://edge.test/box/v1/model/chat/completions", {
				method: "POST",
				headers: {
					authorization: `Bearer ${grant}`,
					"content-type": "application/json",
				},
				body: JSON.stringify({ model: "m" }),
			}),
			{
				publicKey: keys.publicKey,
				authorize: async () => ok(),
				upstream: upstream as unknown as typeof fetch,
				log: (message, detail) => logged.push({ message, detail }),
			},
		);
		expect(response.status).toBe(403);
		// The box still gets the full upstream body.
		expect(await response.text()).toContain("error code: 1010");
		const entry = logged.find((row) => row.message.includes("upstream error"));
		expect(entry?.detail).toMatchObject({
			status: 403,
			server: "cloudflare",
			cfRay: "abc123-IAD",
		});
		expect(String(entry?.detail.bodyHead)).toContain("error code: 1010");
		expect(JSON.stringify(entry)).not.toContain("sk-real-key");
	});

	it("logs nothing extra for a successful upstream", async () => {
		const keys = await generateTurnBoxKeyPair();
		const grant = await issueTurnBoxGrant(keys.privateKey, scope);
		const logged: string[] = [];
		await proxyTurnBoxModel(
			new Request("https://edge.test/box/v1/model/chat/completions", {
				method: "POST",
				headers: {
					authorization: `Bearer ${grant}`,
					"content-type": "application/json",
				},
				body: JSON.stringify({ model: "m" }),
			}),
			{
				publicKey: keys.publicKey,
				authorize: async () => ok(),
				upstream: (async () =>
					new Response("{}", { status: 200 })) as unknown as typeof fetch,
				log: (message) => logged.push(message),
			},
		);
		expect(logged).toEqual([]);
	});
});
