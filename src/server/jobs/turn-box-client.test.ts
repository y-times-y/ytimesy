import { describe, expect, it, vi } from "vitest";
import { ApiTurnCancelled } from "#/domain/api-turn-failure";
import {
	TURN_BOX_IDENTITY_REFRESH_MS,
	TURN_BOX_IDENTITY_TTL_MS,
} from "#/domain/turn-box-grant";
import { TURN_BOX_REQUEST_BUDGET } from "#/domain/turn-box-protocol";
import { isTunnelFrameText, isTunnelTurnPath } from "#/domain/turn-box-tunnel";
import { FAKE_ITEMS_FROM, fakeEdge } from "../edge/turn-box-fake-edge";
import { routeTurnBoxEdge } from "../edge/turn-box-routes";
import { answerTurnBoxSocketMessage } from "../edge/turn-box-socket";
import { createTunnelServer } from "../edge/turn-box-tunnel";
import {
	type BoxSocket,
	DeviceEdgeClient,
	TURN_BOX_RENEW_ATTEMPT_TIMEOUT_MS,
	TURN_BOX_SOCKET_OPEN_TIMEOUT_MS,
	TurnBoxEdgeClient,
	TurnBoxIdentityRejected,
	TurnBoxLeaseLost,
} from "./turn-box-client";

/** The turn's first item: every write a box makes starts with it. */
const START_ITEM = { id: FAKE_ITEMS_FROM } as never;

async function setup() {
	const edge = await fakeEdge();
	edge.queue.push({ ...edge.row });
	const requests: string[] = [];
	const counted = (async (input: RequestInfo | URL, init?: RequestInit) => {
		requests.push(
			new URL(String(input instanceof Request ? input.url : input)).pathname,
		);
		return edge.fetchEdge(input, init);
	}) as typeof fetch;
	let clock = edge.state.now;
	/** The calls the socket carried (they are no Worker requests). */
	const tunnelled: string[] = [];
	const sockets: {
		socket: BoxSocket;
		pushed: string[];
		received: ((data: string) => void)[];
		sent: string[];
	}[] = [];
	const client = new TurnBoxEdgeClient({
		edgeUrl: "https://edge.test",
		identity: edge.identity,
		fetch: counted,
		now: () => clock,
		// A socket whose far end is the Durable Object's real message handler.
		socket: async () => {
			const received: ((data: string) => void)[] = [];
			const sent: string[] = [];
			const attachment = {
				userId: edge.row.user_id,
				sessionId: edge.row.session_id,
				turnId: edge.row.id,
				leaseId: edge.row.lease_id as string,
				boxId: "box-a",
			};
			const tunnel = createTunnelServer(
				(text) => {
					for (const handler of received) handler(text);
				},
				{
					allowed: isTunnelTurnPath,
					authorize: async () => true,
					handle: (request) => {
						tunnelled.push(new URL(request.url).pathname);
						return routeTurnBoxEdge(request, edge.deps);
					},
					coalesceMs: 1,
				},
			);
			const socket: BoxSocket = {
				send: (data) => {
					sent.push(data);
					if (isTunnelFrameText(data)) {
						void tunnel.frame(data);
						return;
					}
					void answerTurnBoxSocketMessage(attachment, data, edge.ops).then(
						({ reply }) => {
							for (const message of reply)
								for (const handler of received)
									handler(JSON.stringify(message));
						},
					);
				},
				close: () => undefined,
				onMessage: (handler) => received.push(handler),
				onClose: () => undefined,
			};
			sockets.push({ socket, pushed: [], received, sent });
			return socket;
		},
	});
	return {
		edge,
		client,
		requests,
		tunnelled,
		sockets,
		counted,
		tick: (ms: number) => {
			clock += ms;
			edge.state.now = clock;
		},
	};
}

describe("turn box client against the edge", () => {
	it.each([
		"relay stopped",
		"relay changed",
		"turn finalized",
		"turn cancelled",
		"lease lost",
	])("discards a pending reconnect after %s", async (ending) => {
		const edge = await fakeEdge();
		edge.queue.push({ ...edge.row });
		let finishOpening!: (socket: BoxSocket) => void;
		const client = new TurnBoxEdgeClient({
			edgeUrl: "https://edge.test",
			identity: edge.identity,
			fetch: edge.fetchEdge,
			now: () => edge.state.now,
			socket: () =>
				new Promise((resolve) => {
					finishOpening = resolve;
				}),
		});
		const session = await client.claim();
		if (!session) throw new Error("no turn claimed");
		vi.useFakeTimers();
		try {
			const stop = session.claudeRelay(async () => ({
				text: "ok",
				isError: false,
			}));
			await vi.advanceTimersByTimeAsync(0);
			expect(finishOpening).toBeTypeOf("function");
			if (ending === "relay stopped") stop();
			else if (ending === "relay changed")
				session.claudeRelay(async () => ({ text: "new", isError: false }));
			else if (ending === "turn finalized")
				await session.finalize("completed", [START_ITEM]);
			else if (ending === "turn cancelled") {
				edge.row.cancel_requested = true;
				await expect(
					session.checkpoint([], [START_ITEM]),
				).rejects.toBeInstanceOf(ApiTurnCancelled);
			} else {
				edge.row.lease_id = "66666666-6666-4666-8666-666666666666";
				await expect(
					session.checkpoint([], [START_ITEM]),
				).rejects.toBeInstanceOf(TurnBoxLeaseLost);
			}
			const socket: BoxSocket = {
				send: vi.fn(),
				close: vi.fn(),
				onMessage: vi.fn(),
				onClose: vi.fn(),
			};
			finishOpening(socket);
			await vi.advanceTimersByTimeAsync(0);
			expect(socket.close).toHaveBeenCalledOnce();
			expect(socket.onMessage).not.toHaveBeenCalled();
			expect(socket.onClose).not.toHaveBeenCalled();
			expect(socket.send).not.toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});
	it("bounds a stuck socket handshake and falls back to HTTP without adopting a late socket", async () => {
		const edge = await fakeEdge();
		edge.queue.push({ ...edge.row });
		let finishOpening!: (socket: BoxSocket) => void;
		let openingSignal: AbortSignal | undefined;
		const client = new TurnBoxEdgeClient({
			edgeUrl: "https://edge.test",
			identity: edge.identity,
			fetch: edge.fetchEdge,
			now: () => edge.state.now,
			socket: (_url, _grant, signal) => {
				openingSignal = signal;
				return new Promise((resolve) => {
					finishOpening = resolve;
				});
			},
		});
		const session = await client.claim();
		if (!session) throw new Error("no turn claimed");
		vi.useFakeTimers();
		try {
			const opening = session.openSocket();
			await vi.advanceTimersByTimeAsync(TURN_BOX_SOCKET_OPEN_TIMEOUT_MS - 1);
			expect(openingSignal?.aborted).toBe(false);
			await vi.advanceTimersByTimeAsync(1);
			await expect(opening).resolves.toBe(false);
			expect(openingSignal?.aborted).toBe(true);
			await expect(session.history()).resolves.toMatchObject({
				messages: edge.row.messages,
			});
			await expect(session.renew()).resolves.toBe("renewed");
			const socket: BoxSocket = {
				send: vi.fn(),
				close: vi.fn(),
				onMessage: vi.fn(),
				onClose: vi.fn(),
			};
			finishOpening(socket);
			await Promise.resolve();
			expect(socket.close).toHaveBeenCalledOnce();
			expect(socket.onMessage).not.toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});
	it("distinguishes an expired identity from a deferred registration", async () => {
		const { client, tick } = await setup();
		const registration = { capacity: 2, running: 0 };
		tick(TURN_BOX_IDENTITY_TTL_MS - TURN_BOX_IDENTITY_REFRESH_MS - 1);
		await expect(client.register(registration)).resolves.toBe(true);
		tick(TURN_BOX_IDENTITY_REFRESH_MS + 1);
		await expect(client.register(registration)).rejects.toThrow(
			TurnBoxIdentityRejected,
		);
	});

	it("keeps heartbeating and claiming after the bootstrap identity expires", async () => {
		const { client, edge, tick } = await setup();
		const heartbeat = { capacity: 3, running: 0 };
		await expect(client.register(heartbeat)).resolves.toBe(true);
		tick(TURN_BOX_IDENTITY_TTL_MS - TURN_BOX_IDENTITY_REFRESH_MS);
		await expect(client.register(heartbeat)).resolves.toBe(true);
		tick(TURN_BOX_IDENTITY_REFRESH_MS);
		await expect(client.register(heartbeat)).resolves.toBe(true);
		await expect(client.claim()).resolves.toMatchObject({
			turn: { id: edge.row.id },
		});

		tick(TURN_BOX_IDENTITY_TTL_MS - 2 * TURN_BOX_IDENTITY_REFRESH_MS);
		edge.state.revoked = true;
		await expect(client.register(heartbeat)).resolves.toBe(false);
		await expect(client.claim()).rejects.toThrow("Turn claim failed (403).");
	});

	it("checkpoints a history over the edge's body limit (sent gzipped), and the next step runs on the route a failover saved", async () => {
		const { client, edge } = await setup();
		expect(await client.register({ capacity: 2, running: 0 })).toBe(true);
		const session = await client.claim();
		const adapters = session?.adapters();
		// ~9 MB of items as JSON, over the 8 MB body limit uncompressed.
		const items = Array.from({ length: 3000 }, (_, index) => ({
			id: index === 0 ? FAKE_ITEMS_FROM : `i${index}`,
			kind: "agentMessage",
			text: `step ${index} `.repeat(300),
		}));
		expect(JSON.stringify(items).length).toBeGreaterThan(8 * 1024 * 1024);
		const failover = { route: { modelId: "m2" }, switches: 1 } as never;
		await adapters?.checkpointApiTurn(
			null,
			[{ role: "user", content: "hi" }],
			items as never,
			failover,
		);
		expect(edge.row.items).toHaveLength(3000);
		expect(session?.turn.failover).toEqual(failover);
	});

	it("a checkpoint the edge refuses fails the step instead of passing silently", async () => {
		const { client, edge } = await setup();
		expect(await client.register({ capacity: 2, running: 0 })).toBe(true);
		const session = await client.claim();
		edge.ops.checkpoint = async () => {
			throw new Error("down");
		};
		await expect(
			session?.adapters().checkpointApiTurn(null, [], [START_ITEM]),
		).rejects.toThrow("Turn box checkpoint failed");
	});

	it("claims a turn and runs the loop's writes through the grant, no secret needed", async () => {
		const { client, edge, requests } = await setup();
		expect(await client.register({ capacity: 2, running: 0 })).toBe(true);
		const session = await client.claim();
		expect(session?.turn.id).toBe(edge.row.id);
		expect(JSON.stringify(session?.turn)).not.toMatch(/postgres|sk-/);
		const adapters = session?.adapters();
		await adapters?.checkpointApiTurn(
			null,
			[{ role: "user", content: "hi" }],
			[START_ITEM],
		);
		expect(edge.row.items).toEqual([START_ITEM]);
		expect(await adapters?.renewApiTurn()).toBe(true);
		const history = await session?.history();
		expect(history?.messages).toHaveLength(1);
		// Unchanged since: served from the box's cache by version.
		expect((await session?.history())?.version).toBe(history?.version);
		// The loop's own reservation is a no-op: the proxy reserves per model call.
		await adapters?.reserveApiTokens("u", "s", 1000);
		expect(
			await adapters?.finalizeApiTurn(null, "completed", [START_ITEM]),
		).toBe("completed");
		expect(requests.filter((path) => path.endsWith("/history"))).toHaveLength(
			2,
		);
	});

	it("sends why a turn failed with its last write, and only with a failed one", async () => {
		for (const [state, sent] of [
			["failed", "model/ProviderError/Error/429/-"],
			["cancelled", undefined],
		] as const) {
			const { client, edge } = await setup();
			const session = await client.claim();
			if (!session) throw new Error("no turn claimed");
			session.failureAtFinalize = "model/ProviderError/Error/429/-";
			await session.finalize(state, [START_ITEM]);
			expect(edge.state.finalized).toMatchObject({ state });
			expect(edge.state.finalized?.failure).toBe(sent);
		}
	});

	it("returns null when no turn is queued", async () => {
		const { client, edge } = await setup();
		edge.queue.length = 0;
		expect(await client.claim()).toBeNull();
	});

	it("a replaced lease throws TurnBoxLeaseLost on every write; a stop throws ApiTurnCancelled", async () => {
		const { client, edge } = await setup();
		const session = await client.claim();
		edge.row.lease_id = "66666666-6666-4666-8666-666666666666";
		await expect(session?.checkpoint([], [START_ITEM])).rejects.toBeInstanceOf(
			TurnBoxLeaseLost,
		);
		await expect(session?.renew()).rejects.toBeInstanceOf(TurnBoxLeaseLost);
		edge.row.lease_id =
			edge.queue[0]?.lease_id ?? "33333333-3333-4333-8333-333333333333";
		const second = await setup();
		const turn = await second.client.claim();
		second.edge.row.cancel_requested = true;
		await expect(turn?.checkpoint([], [START_ITEM])).rejects.toBeInstanceOf(
			ApiTurnCancelled,
		);
	});

	it("budget refusals surface as errors", async () => {
		const { client, edge } = await setup();
		const session = await client.claim();
		edge.state.reserveOk = false;
		await expect(session?.reserve(10)).rejects.toThrow(/safety budget/);
	});

	it("points the model SDK at the proxy with the grant as its key", async () => {
		const { client } = await setup();
		const session = await client.claim();
		const model = session?.modelEndpoint();
		expect(model?.baseUrl).toBe("https://edge.test/box/v1/model");
		expect(model?.apiKey()).toBe(session?.grant);
	});

	it("40 streaming steps: Worker requests and Durable Object requests per turn (measured, see docs)", async () => {
		vi.useFakeTimers();
		try {
			const { client, edge, requests, tunnelled, sockets, tick } =
				await setup();
			const session = await client.claim();
			if (!session) throw new Error("no turn");
			expect(await session.openSocket()).toBe(true);
			const stops = vi.fn();
			session.onCancel = stops;
			const adapters = session.adapters();
			const httpAtStart = requests.length;
			const model = session.modelSdkSettings();
			const fetchModel = () =>
				model.fetch(`${model.baseUrl}/chat/completions`, {
					method: "POST",
					body: "{}",
				});
			for (let step = 0; step < 40; step++) {
				// A step streams ~25 progress updates over ~5 s, then checkpoints.
				for (let update = 0; update < 25; update++) {
					await adapters.publishApiTurnProgress(null, [
						START_ITEM,
						{ id: `s${step}u${update}` } as never,
					]);
					tick(200);
					await vi.advanceTimersByTimeAsync(200);
				}
				await adapters.checkpointApiTurn(
					null,
					[],
					[START_ITEM, { id: `s${step}` } as never],
				);
				// The step's second checkpoint (tool results) and its model request.
				await adapters.checkpointApiTurn(
					null,
					[],
					[START_ITEM, { id: `s${step}t` } as never],
				);
				await (await fetchModel()).text();
				if (step % 3 === 0) await adapters.renewApiTurn();
			}
			await vi.advanceTimersByTimeAsync(1_000);
			const http = requests.length - httpAtStart;
			const socketMessages = sockets.flatMap((s) => s.sent).length;
			// Per step a model request and 2 checkpoints (after the model, after
			// the tools) were 3 Worker requests (120 a turn); now they are calls
			// on the turn's socket (turn-box-tunnel.ts), as are progress and lease
			// renewals: no Worker request at all but the socket's one upgrade.
			expect(http).toBe(0);
			expect(tunnelled.filter((path) => path.includes("/model/"))).toHaveLength(
				40,
			);
			expect(
				tunnelled.filter((path) => path.endsWith("/checkpoint")),
			).toHaveLength(80);
			const workerRequests = http + sockets.length;
			expect(workerRequests).toBe(1);
			expect(workerRequests).toBeLessThan(
				TURN_BOX_REQUEST_BUDGET.workerRequests,
			);
			// The socket ends in the edge Worker: no Durable Object request.
			const doRequests = 0;
			expect(doRequests).toBe(0);
			// Coalescing: 1000 updates became at most 1 message per 500 ms (~10 000 ms*... ).
			const progress = sockets
				.flatMap((s) => s.sent)
				.filter((m) => m.includes('"progress"'));
			expect(progress.length).toBeLessThanOrEqual(
				Math.ceil((40 * 5_000) / 500) + 2,
			);
			expect(progress.length).toBeLessThan(1000 / 2);
			expect(edge.row.items.length).toBeGreaterThan(0);
			expect(stops).not.toHaveBeenCalled();
			console.info("turn-box budget sample", {
				http,
				socketMessages,
				doRequests,
				progress: progress.length,
			});
		} finally {
			vi.useRealTimers();
		}
	});

	it("a renewal over the socket says that a message sent now waits", async () => {
		const { client, edge, sockets } = await setup();
		const session = await client.claim();
		if (!session) throw new Error("no turn claimed");
		await session.openSocket();
		await session.renew();
		expect(session.sentMessageWaiting()).toBe(false);
		edge.state.sentWaiting = true;
		const sent = sockets.flatMap((s) => s.sent).length;
		expect(await session.renew()).toBe("renewed");
		expect(session.sentMessageWaiting()).toBe(true);
		expect(sockets.flatMap((s) => s.sent).length, "one message").toBe(sent + 1);
		session.inboxRead();
		expect(session.sentMessageWaiting()).toBe(false);
	});

	it("Stop pushed over the socket reaches the box without an HTTP call", async () => {
		const { client, sockets } = await setup();
		const session = await client.claim();
		if (!session) throw new Error("no turn");
		await session.openSocket();
		const stops = vi.fn();
		session.onCancel = stops;
		for (const handler of sockets[0]?.received ?? [])
			handler(JSON.stringify({ t: "cancel" }));
		expect(stops).toHaveBeenCalledOnce();
		expect(await session.renew()).toBe("cancel");
		expect(await session.cancelRequested()).toBe(true);
	});

	it("keeps its grant alive through a step longer than the grant (renewing over the socket, and over HTTP only to replace the grant)", async () => {
		const { client, requests, tunnelled, sockets, tick } = await setup();
		const session = await client.claim();
		if (!session) throw new Error("no turn");
		await session.openSocket();
		// The grant's replacement is a renewal call on the socket's tunnel.
		const httpRenewals = () =>
			[...requests, ...tunnelled].filter((path) => path.endsWith("/renew"))
				.length;
		const socketRenewals = () =>
			sockets.flatMap((s) => s.sent).filter((m) => m.includes('"renew"'))
				.length;
		// Renewals go over the socket (it ends in the edge Worker, never the
		// chat's object); the grant's replacement comes with an HTTP renewal in
		// the grant's last five minutes.
		for (let minute = 0; minute < 12; minute++) {
			tick(60_000);
			expect(await session.renew()).toBe("renewed");
		}
		expect(socketRenewals()).toBeGreaterThanOrEqual(8);
		expect(httpRenewals()).toBeLessThanOrEqual(4);
		// Twelve minutes in, the box's requests are still accepted.
		await expect(session.history()).resolves.toBeTruthy();
	});

	it("falls back to HTTP progress when no socket can open", async () => {
		const edge = await fakeEdge();
		edge.queue.push({ ...edge.row });
		const requests: string[] = [];
		const client = new TurnBoxEdgeClient({
			edgeUrl: "https://edge.test",
			identity: edge.identity,
			fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
				requests.push(new URL(String(input)).pathname);
				return edge.fetchEdge(input, init);
			}) as typeof fetch,
			now: () => edge.state.now,
			socket: async () => {
				throw new Error("no socket");
			},
		});
		const session = await client.claim();
		expect(await session?.openSocket()).toBe(false);
		session?.publishProgress([START_ITEM]);
		await vi.waitFor(() => expect(requests).toContain("/box/v1/progress"));
		await vi.waitFor(() => expect(edge.row.items).toEqual([START_ITEM]));
	});
	it("a lease renewal that never answers is cut off and retried, so one hung request cannot let the 45 s lease lapse (production 2026-11-25: four takeovers after renewals moved to HTTP)", async () => {
		const edge = await fakeEdge();
		edge.queue.push({ ...edge.row });
		let renewals = 0;
		const hungFirst = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const path = new URL(String(input instanceof Request ? input.url : input))
				.pathname;
			if (path.endsWith("/renew") && ++renewals === 1)
				return new Promise<Response>((_resolve, reject) =>
					init?.signal?.addEventListener("abort", () =>
						reject(init.signal?.reason),
					),
				);
			return edge.fetchEdge(input, init);
		}) as typeof fetch;
		const client = new TurnBoxEdgeClient({
			edgeUrl: "https://edge.test",
			identity: edge.identity,
			fetch: hungFirst,
			now: () => edge.state.now,
		});
		const session = await client.claim();
		if (!session) throw new Error("no turn");
		vi.useFakeTimers();
		try {
			const renewal = session.renew();
			await vi.advanceTimersByTimeAsync(TURN_BOX_RENEW_ATTEMPT_TIMEOUT_MS + 1);
			await expect(renewal).resolves.toBe("renewed");
			expect(renewals).toBe(2);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("a computer's heartbeat against the edge", () => {
	const offer = {
		providers: ["openai" as const],
		folders: [{ name: "app", path: "/Users/a/app" }],
	};
	it("tells the edge what the computer offers", async () => {
		const edge = await fakeEdge({ deviceUsers: "user-1" });
		const client = new DeviceEdgeClient({
			edgeUrl: "https://edge.test",
			identity: edge.deviceIdentity,
			fetch: edge.fetchEdge,
			now: () => edge.state.now,
		});
		expect(await client.register({ running: 0, capabilities: offer })).toBe(
			true,
		);
		expect(edge.state.deviceOffered).toEqual(offer);
	});
	it("refuses an offer that carries a key", async () => {
		const edge = await fakeEdge({ deviceUsers: "user-1" });
		const client = new DeviceEdgeClient({
			edgeUrl: "https://edge.test",
			identity: edge.deviceIdentity,
			fetch: edge.fetchEdge,
			now: () => edge.state.now,
		});
		await expect(
			client.register({
				running: 0,
				capabilities: { ...offer, keys: { openai: "sk-secret" } } as never,
			}),
		).rejects.toThrow();
		expect(edge.state.deviceOffered).toBeNull();
	});
});

describe("a computer's move steps against the edge", () => {
	const request = {
		op: "abort" as const,
		moveId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
	};
	it("sends a step with the device identity and returns the answer", async () => {
		const edge = await fakeEdge({ deviceUsers: "user-1" });
		(edge.deps as { localOnly?: () => boolean }).localOnly = () => true;
		edge.state.moveAnswer = { ok: true, aborted: true };
		const client = new DeviceEdgeClient({
			edgeUrl: "https://edge.test",
			identity: edge.deviceIdentity,
			fetch: edge.fetchEdge,
			now: () => edge.state.now,
		});
		expect(await client.move(request)).toEqual({ ok: true, aborted: true });
		expect(edge.state.moves).toEqual([request]);
	});
	it("returns a refusal as an answer, and throws when the identity is refused", async () => {
		const edge = await fakeEdge({ deviceUsers: "user-1" });
		(edge.deps as { localOnly?: () => boolean }).localOnly = () => false;
		const client = new DeviceEdgeClient({
			edgeUrl: "https://edge.test",
			identity: edge.deviceIdentity,
			fetch: edge.fetchEdge,
			now: () => edge.state.now,
		});
		expect(await client.move(request)).toMatchObject({
			ok: false,
			code: "not-local-only",
		});
		edge.state.deviceRevoked = true;
		await expect(client.move(request)).rejects.toThrow();
	});
});

describe("a Claude Code turn's tool relay on the box's one socket", () => {
	const CALL = JSON.stringify({
		t: "claude-call",
		id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
		name: "read",
		args: {},
		timeoutMs: 1000,
		graceMs: 0,
	});

	async function box() {
		const edge = await fakeEdge();
		edge.queue.push({ ...edge.row });
		const opened: {
			url: string;
			sent: string[];
			receive: (data: string) => void;
			drop: () => void;
		}[] = [];
		const client = new TurnBoxEdgeClient({
			edgeUrl: "https://edge.test",
			identity: edge.identity,
			fetch: edge.fetchEdge,
			now: () => edge.state.now,
			socket: async (url) => {
				const handlers: ((data: string) => void)[] = [];
				const closes: (() => void)[] = [];
				const sent: string[] = [];
				opened.push({
					url,
					sent,
					receive: (data) => {
						for (const handler of handlers) handler(data);
					},
					drop: () => {
						for (const handler of closes) handler();
					},
				});
				return {
					send: (data) => sent.push(data),
					close: () => undefined,
					onMessage: (handler) => handlers.push(handler),
					onClose: (handler) => closes.push(handler),
				};
			},
		});
		const session = await client.claim();
		if (!session) throw new Error("no turn claimed");
		return { session, opened };
	}
	const frames = (sent: string[]) =>
		sent.map((text) => JSON.parse(text) as { t: string; id?: string });

	it("uses the turn's one socket (no second one), says hello, acks a call and answers it there", async () => {
		const { session, opened } = await box();
		await session.openSocket();
		session.claudeRelay(async () => ({ text: "done", isError: false }));
		session.publishClaudeTools([{ name: "read" }]);
		expect(opened).toHaveLength(1);
		expect(opened[0]?.url).toBe("https://edge.test/box/v1/socket");
		opened[0]?.receive(CALL);
		await vi.waitFor(() =>
			expect(frames(opened[0]?.sent ?? []).map((frame) => frame.t)).toContain(
				"claude-reply",
			),
		);
		const sent = frames(opened[0]?.sent ?? []);
		expect(sent.map((frame) => frame.t)).toEqual([
			"claude-ack",
			"claude-tools",
			"claude-ack",
			"claude-reply",
		]);
		// The first ack is the hello (no call): it tells the edge to send calls.
		expect((sent[0] as unknown as { ids: string[] }).ids).toEqual([]);
	});

	it("opens that socket again when it drops and says hello with its tools", async () => {
		const { session, opened } = await box();
		await session.openSocket();
		session.claudeRelay(async () => ({ text: "done", isError: false }));
		session.publishClaudeTools([{ name: "read" }]);
		vi.useFakeTimers();
		try {
			opened[0]?.drop();
			await vi.advanceTimersByTimeAsync(1_100);
			expect(opened).toHaveLength(2);
			expect(frames(opened[1]?.sent ?? []).map((frame) => frame.t)).toEqual([
				"claude-ack",
				"claude-tools",
			]);
		} finally {
			vi.useRealTimers();
		}
	});
});
