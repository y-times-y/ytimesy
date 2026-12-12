import { describe, expect, it } from "vitest";
import {
	handleLocalLiveRead,
	LIVE_CHANNEL_PATH,
	LIVE_COMPUTER_PATH,
	LIVE_READ_PATH,
	type LocalLiveHandlerDeps,
} from "./local-live-read";

/**
 * The web Worker's endpoint for a local-only user's computer: the origin and
 * sign-in checks, the shape of what is asked, and what reaches the service
 * (the viewer is the signed-in browser, never a name the page supplies).
 */
const DEVICE = "11111111-1111-4111-8111-111111111111";
const CHAT = "22222222-2222-4222-8222-222222222222";

function harness() {
	const calls: { kind: string; input: Record<string, unknown> }[] = [];
	const deps: LocalLiveHandlerDeps = {
		trustedOrigins: () => ["https://ytimesy.com"],
		session: async (headers) =>
			headers.get("cookie") === "session=ok"
				? { userId: "user-1", sessionId: "session-1" }
				: null,
		read: (async (input: Record<string, unknown>) => {
			calls.push({ kind: "read", input });
			return new Response("{}");
		}) as never,
		send: (async (input: Record<string, unknown>) => {
			calls.push({ kind: "send", input });
			return new Response("{}");
		}) as never,
		computer: (async (input: Record<string, unknown>) => {
			calls.push({ kind: "computer", input });
			return new Response("{}");
		}) as never,
		channel: (async (input: Record<string, unknown>) => {
			calls.push({ kind: "channel", input });
			return new Response("{}");
		}) as never,
	};
	const post = (path: string, body: unknown, headers: HeadersInit = {}) =>
		handleLocalLiveRead(
			new Request(`https://ytimesy.com${path}`, {
				method: "POST",
				headers: {
					origin: "https://ytimesy.com",
					cookie: "session=ok",
					"user-agent": "Mozilla/5.0 Chrome/140 Macintosh",
					...headers,
				},
				body: JSON.stringify(body),
			}),
			deps,
		);
	return { calls, post, deps };
}

describe("the channel endpoint", () => {
	it("hands a call to the service with the chat, the computer the page named, the signed-in user, this browser and the hops timed so far", async () => {
		const { calls, post } = harness();
		const response = await post(LIVE_CHANNEL_PATH, {
			chatId: CHAT,
			deviceId: DEVICE,
			request: { v: 1, call: { m: "files.list" } },
		});
		expect(response?.status).toBe(200);
		expect(calls).toHaveLength(1);
		expect(calls[0]).toMatchObject({
			kind: "channel",
			input: {
				userId: "user-1",
				chatId: CHAT,
				deviceId: DEVICE,
				request: { v: 1, call: { m: "files.list" } },
			},
		});
		const input = calls[0]?.input as {
			viewer: { id: string };
			timing: { header(): string };
		};
		expect(input.viewer.id).toMatch(/^[0-9a-f]{32}$/);
		expect(input.timing.header()).toMatch(/^auth;dur=/);
	});

	it("refuses a call without a chat, or from another site", async () => {
		const { calls, post } = harness();
		expect((await post(LIVE_CHANNEL_PATH, { request: {} }))?.status).toBe(400);
		expect(
			(
				await post(
					LIVE_CHANNEL_PATH,
					{ chatId: CHAT, request: {} },
					{ origin: "https://evil.example" },
				)
			)?.status,
		).toBe(403);
		expect(calls).toEqual([]);
	});
});

describe("the computer endpoint", () => {
	it("hands a list to the service with the signed-in user and a viewer of this browser", async () => {
		const { calls, post } = harness();
		const response = await post(LIVE_COMPUTER_PATH, {
			deviceId: DEVICE,
			op: "list",
			args: { limit: 20 },
		});
		expect(response?.status).toBe(200);
		expect(calls).toHaveLength(1);
		expect(calls[0]?.kind).toBe("computer");
		expect(calls[0]?.input).toMatchObject({
			userId: "user-1",
			deviceId: DEVICE,
			op: "list",
			args: { limit: 20 },
		});
		const viewer = calls[0]?.input.viewer as { id: string; label: string };
		expect(viewer.id).toMatch(/^[0-9a-f]{32}$/);
		expect(viewer.label).not.toBe("");
	});

	it("passes a send's chat, message id and payload, and a stop's chat", async () => {
		const { calls, post } = harness();
		await post(LIVE_COMPUTER_PATH, {
			deviceId: DEVICE,
			op: "send",
			chatId: CHAT,
			messageId: "message-0001",
			payload: { v: 1, text: "hi", modelId: "local:x:y" },
		});
		await post(LIVE_COMPUTER_PATH, {
			deviceId: DEVICE,
			op: "stop",
			chatId: CHAT,
		});
		expect(calls[0]?.input).toMatchObject({
			chatId: CHAT,
			messageId: "message-0001",
			payload: { v: 1, text: "hi", modelId: "local:x:y" },
		});
		expect(calls[1]?.input).toMatchObject({ op: "stop", chatId: CHAT });
	});

	it("refuses without a session, from another origin, with a bad body, or with ids that are not ids", async () => {
		const { calls, post } = harness();
		expect(
			(
				await post(
					LIVE_COMPUTER_PATH,
					{ deviceId: DEVICE, op: "list" },
					{ cookie: "" },
				)
			)?.status,
		).toBe(401);
		expect(
			(
				await post(
					LIVE_COMPUTER_PATH,
					{ deviceId: DEVICE, op: "list" },
					{ origin: "https://evil.example" },
				)
			)?.status,
		).toBe(403);
		expect((await post(LIVE_COMPUTER_PATH, { op: "list" }))?.status).toBe(400);
		expect(
			(await post(LIVE_COMPUTER_PATH, { deviceId: "../x", op: "list" }))
				?.status,
		).toBe(400);
		expect(
			(
				await post(LIVE_COMPUTER_PATH, {
					deviceId: DEVICE,
					op: "stop",
					chatId: "not-a-chat",
				})
			)?.status,
		).toBe(400);
		expect(calls).toHaveLength(0);
	});

	it("answers only POST", async () => {
		const { deps } = harness();
		const response = await handleLocalLiveRead(
			new Request(`https://ytimesy.com${LIVE_COMPUTER_PATH}`, {
				method: "GET",
			}),
			deps,
		);
		expect(response?.status).toBe(405);
	});
});

describe("a chat read by computer", () => {
	it("names the computer to the service when the page sends one, and none otherwise", async () => {
		const { calls, post } = harness();
		await post(LIVE_READ_PATH, {
			sessionId: CHAT,
			deviceId: DEVICE,
			op: "page",
			args: {},
		});
		await post(LIVE_READ_PATH, { sessionId: CHAT, op: "page", args: {} });
		expect(calls[0]?.input.deviceId).toBe(DEVICE);
		expect(calls[1]?.input.deviceId).toBeUndefined();
	});

	it("refuses a device id that is not an id", async () => {
		const { calls, post } = harness();
		const response = await post(LIVE_READ_PATH, {
			sessionId: CHAT,
			deviceId: "../../x",
			op: "page",
		});
		expect(response?.status).toBe(400);
		expect(calls).toHaveLength(0);
	});
});
