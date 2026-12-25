import { describe, expect, it, vi } from "vitest";
import { localRevision } from "#/domain/local-route";
import { deviceTurnPorts } from "./device-turn-ports";
import type { TurnBoxTurnSession } from "./turn-box-client";

describe("a computer's helper model choices", () => {
	it.each([
		{ asks: undefined, usable: ["local/codex/gpt-6-luna"] },
		{ asks: true, usable: ["local/codex/gpt-6-luna"] },
		{
			asks: false,
			usable: ["local/codex/gpt-6-luna", "local/openai/gpt-6-luna"],
		},
	])(
		"come from the computer's own list, a paid key held back unless the person is not asked (ask: $asks)",
		async ({ asks, usable }) => {
			const port = vi.fn(async (op: string) =>
				op === "deviceModels"
					? {
							models: [
								{ id: "local/codex/gpt-6-luna", usable: true, billing: "plan" },
								{ id: "local/openai/gpt-6-luna", usable: true, billing: "key" },
							],
							...(asks === undefined ? {} : { askBeforePaid: asks }),
						}
					: null,
			);
			const session = {
				turn: {
					user_id: "u1",
					session_id: "s1",
					connection_revision: localRevision("openai"),
				},
				port,
				modelSdkSettings: () => ({}),
				adapters: () => ({}),
				edgeOrigin: () => "https://edge.test",
				claudeRelay: () => undefined,
			} as unknown as TurnBoxTurnSession;
			const ports = await deviceTurnPorts(session, {
				logins: { apiKey: async () => "key" },
				workspace: (() => {
					throw new Error("unused");
				}) as never,
				commit: async () => undefined,
			});
			const models = await ports.subagentToolDeps?.modelChoices?.(
				"u1",
				"p1",
				"local/codex/gpt-6-luna",
			);
			expect(
				models?.filter((model) => model.usable).map((model) => model.id),
			).toEqual(usable);
			expect(port.mock.calls.map(([op]) => op)).toEqual(["deviceModels"]);
		},
	);
});

describe("Grok with the computer's xAI sign-in", () => {
	const session = () =>
		({
			turn: {
				user_id: "u1",
				session_id: "s1",
				connection_revision: localRevision("xai"),
			},
			port: vi.fn(),
			modelSdkSettings: () => ({}),
			adapters: () => ({}),
			edgeOrigin: () => "https://edge.test",
			claudeRelay: () => undefined,
		}) as unknown as TurnBoxTurnSession;
	const build = (stored: string, transport: typeof fetch) =>
		deviceTurnPorts(session(), {
			logins: { apiKey: async () => stored, saveLogin: async () => {} },
			workspace: (() => {
				throw new Error("unused");
			}) as never,
			commit: async () => undefined,
			fetch: transport,
		});

	it("sends the stored access token to api.x.ai", async () => {
		const transport = vi.fn(async () => new Response("{}"));
		const ports = await build(
			JSON.stringify({
				accessToken: "tok-1",
				refreshToken: "ref-1",
				expiresAt: Date.now() + 3_600_000,
			}),
			transport as never,
		);
		await (ports.modelAccess as { fetch: typeof fetch }).fetch(
			"https://api.x.ai/v1/models",
			{},
		);
		const headers = new Headers(
			(transport.mock.calls[0] as unknown as [string, RequestInit])[1].headers,
		);
		expect(headers.get("authorization")).toBe("Bearer tok-1");
	});

	it("an API key is sent as a key, untouched", async () => {
		const transport = vi.fn(async () => new Response("{}"));
		const ports = await build("xai-key", transport as never);
		expect((ports.modelAccess as { apiKey: string }).apiKey).toBe("xai-key");
		expect((ports.modelAccess as { fetch: unknown }).fetch).toBe(transport);
	});
});
