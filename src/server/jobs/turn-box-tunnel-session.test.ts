import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiTurnCancelled } from "#/domain/api-turn-failure";
import {
	issueTurnBoxGrant,
	presentedTurnBoxToken,
	verifyTurnBoxGrant,
	verifyTurnBoxIdentity,
} from "#/domain/turn-box-grant";
import {
	TURN_BOX_PATHS,
	TurnBoxPortForbidden,
} from "#/domain/turn-box-protocol";
import {
	isTunnelTurnPath,
	TURN_BOX_TUNNEL_LINK_PATHS,
} from "#/domain/turn-box-tunnel";
import { isCutConnection } from "../adapters/freestyle/provider-retry";
import { FAKE_ITEMS_FROM, fakeEdge } from "../edge/turn-box-fake-edge";
import { routeTurnBoxEdge } from "../edge/turn-box-routes";
import {
	serveTurnBoxLinkSocket,
	serveTurnBoxSocket,
	type TurnBoxWorkerSocket,
} from "../edge/turn-box-socket";
import {
	type BoxSocket,
	type BoxSocketFactory,
	TurnBoxEdgeClient,
	TurnBoxLeaseLost,
	type TurnBoxTurnSession,
} from "./turn-box-client";
import { TurnPortUnavailable } from "./turn-ports";

/**
 * A box's calls over its Worker sockets (domain/turn-box-tunnel.ts): the real
 * client, the real socket servers and the real routes over the fake database,
 * joined by in-memory sockets that can be dropped. Worker requests are the
 * HTTP calls plus one per socket upgrade.
 */
const START = { id: FAKE_ITEMS_FROM } as never;

afterEach(() => {
	vi.useRealTimers();
});

async function rig(
	input: {
		/** No sockets at all: every call is HTTP (the count before this change). */
		noSockets?: boolean;
		/** Called with each tunnelled request before the route answers it. */
		onRequest?: (path: string, upgradeNumber: number) => Promise<void> | void;
	} = {},
) {
	const edge = await fakeEdge();
	edge.queue.push({ ...edge.row });
	const http: string[] = [];
	const upgrades: string[] = [];
	const tunnelled: string[] = [];
	const live: { dropBoth: () => void; kind: "turn" | "link" }[] = [];

	const counted = (async (target: RequestInfo | URL, init?: RequestInit) => {
		let next = init;
		if (typeof next?.body === "string") {
			// A real fetch computes it; the in-process routes need it for the model proxy.
			const headers = new Headers(next.headers);
			headers.set(
				"content-length",
				String(new TextEncoder().encode(next.body).length),
			);
			next = { ...next, headers };
		}
		http.push(new URL(String(target)).pathname);
		return edge.fetchEdge(target, next);
	}) as typeof fetch;

	const factory: BoxSocketFactory = async (url, token) => {
		if (input.noSockets) throw new Error("no socket in this test");
		const path = new URL(url).pathname;
		const kind = path === TURN_BOX_PATHS.link ? "link" : "turn";
		upgrades.push(path);
		const upgradeNumber = upgrades.length;
		const boxMessages: ((data: string) => void)[] = [];
		const boxCloses: (() => void)[] = [];
		const edgeListeners: Record<
			string,
			((event: { data: unknown }) => void)[]
		> = {};
		let open = true;
		const deliver = (run: () => void) =>
			queueMicrotask(() => {
				if (open) run();
			});
		const serverSocket: TurnBoxWorkerSocket = {
			accept: () => undefined,
			send: (message) =>
				deliver(() => {
					for (const handler of boxMessages) handler(message);
				}),
			close: () => dropBoth(),
			addEventListener: ((
				type: string,
				listener: (event: { data: unknown }) => void,
			) => {
				edgeListeners[type] = [...(edgeListeners[type] ?? []), listener];
			}) as TurnBoxWorkerSocket["addEventListener"],
		};
		function dropBoth() {
			if (!open) return;
			open = false;
			for (const listener of edgeListeners.close ?? [])
				listener({ data: null });
			for (const handler of boxCloses) handler();
		}
		const handle = async (request: Request) => {
			const pathname = new URL(request.url).pathname;
			tunnelled.push(pathname);
			await input.onRequest?.(pathname, upgradeNumber);
			return routeTurnBoxEdge(request, edge.deps);
		};
		const grant = await verifyTurnBoxGrant(
			edge.keys.publicKey,
			token,
			edge.state.now,
		);
		if (kind === "turn") {
			if (!grant) throw new Error("socket refused");
			serveTurnBoxSocket(
				serverSocket,
				{
					userId: grant.userId,
					sessionId: grant.sessionId,
					turnId: grant.turnId,
					leaseId: grant.leaseId,
					boxId: grant.boxId,
				},
				() => edge.ops,
				undefined,
				undefined,
				{
					allowed: isTunnelTurnPath,
					authorize: async (headers) => {
						const presented = await verifyTurnBoxGrant(
							edge.keys.publicKey,
							presentedTurnBoxToken(headers) ?? headers.get("x-api-key"),
							edge.state.now,
						);
						return (
							!!presented &&
							presented.turnId === grant.turnId &&
							presented.leaseId === grant.leaseId &&
							presented.boxId === grant.boxId
						);
					},
					handle,
					coalesceMs: 1,
				},
			);
		} else {
			serveTurnBoxLinkSocket(serverSocket, {
				allowed: (pathname) => TURN_BOX_TUNNEL_LINK_PATHS.has(pathname),
				authorize: async (headers) =>
					!!(await verifyTurnBoxIdentity(
						edge.keys.publicKey,
						presentedTurnBoxToken(headers),
						edge.state.now,
					)),
				handle,
				coalesceMs: 1,
			});
		}
		const socket: BoxSocket = {
			send: (data) =>
				deliver(() => {
					for (const listener of edgeListeners.message ?? [])
						listener({ data });
				}),
			close: () => dropBoth(),
			onMessage: (handler) => boxMessages.push(handler),
			onClose: (handler) => boxCloses.push(handler),
		};
		live.push({ dropBoth, kind });
		return socket;
	};

	const client = new TurnBoxEdgeClient({
		edgeUrl: "https://edge.test",
		identity: edge.identity,
		fetch: counted,
		now: () => edge.state.now,
		socket: factory,
		link: true,
	});
	const claim = async (): Promise<TurnBoxTurnSession> => {
		await client.register({ capacity: 4, running: 0 });
		const session = await client.claim(undefined, 20_000);
		if (!session) throw new Error("nothing claimed");
		await session.openSocket();
		return session;
	};
	return {
		edge,
		client,
		claim,
		http,
		upgrades,
		tunnelled,
		live,
		/** Worker requests: HTTP calls plus one per upgrade. */
		requests: () => http.length + upgrades.length,
	};
}

/** One step of a tool turn: a model call, then the checkpoint after it. */
async function step(
	session: TurnBoxTurnSession,
	index: number,
	messages: unknown[],
) {
	const model = session.modelSdkSettings();
	const body = JSON.stringify({ model: "gpt", stream: true, step: index });
	const response = await model.fetch(`${model.baseUrl}/chat/completions`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body,
	});
	await response.text();
	messages.push({ role: "assistant", content: `step ${index}` });
	await session.checkpoint(messages as never, [START]);
}

async function wholeTurn(
	scenario: Awaited<ReturnType<typeof rig>>,
	steps: number,
) {
	const { edge } = scenario;
	edge.state.ports.sessionMetadata = () => ({ ok: true });
	edge.state.ports.userHubNote = () => null;
	const session = await scenario.claim();
	await session.history();
	const messages: unknown[] = [];
	await session.port("sessionMetadata", { sessionId: edge.row.session_id });
	for (let index = 1; index <= steps; index++) {
		await step(session, index, messages);
		if (index % 10 === 0)
			await session.port("userHubNote", { topics: ["turn"] });
	}
	expect(await session.renew()).toBe("renewed");
	await session.finalize("completed", [START]);
	return session;
}

describe("a box's calls over its sockets", () => {
	it("a 40-step turn: Worker requests before (HTTP) and after (sockets)", async () => {
		const before = await rig({ noSockets: true });
		await wholeTurn(before, 40);
		const after = await rig();
		await wholeTurn(after, 40);
		console.info("Worker requests for one 40-step turn", {
			before: before.requests(),
			after: after.requests(),
			afterHttp: after.http,
			afterUpgrades: after.upgrades,
		});
		// register, claim, history, 40 model, 40 checkpoint, 1 + 4 ports, renew, finalize.
		expect(before.requests()).toBeGreaterThanOrEqual(90);
		// Two upgrades (the box's socket and the turn's), nothing else.
		expect(after.http).toEqual([]);
		expect(after.upgrades).toEqual([
			TURN_BOX_PATHS.link,
			TURN_BOX_PATHS.socket,
		]);
		expect(after.requests()).toBe(2);
		expect(
			after.tunnelled.filter((path) => path.includes("/model/")),
		).toHaveLength(40);
		// The routes ran the same writes.
		expect(
			after.edge.calls.filter((call) => call === "checkpoint"),
		).toHaveLength(40);
	});

	it("a streamed model answer arrives whole over the socket", async () => {
		const scenario = await rig();
		scenario.edge.deps.upstream = (async () =>
			new Response(
				new ReadableStream({
					start(controller) {
						for (let index = 0; index < 50; index++)
							controller.enqueue(
								new TextEncoder().encode(`data: token ${index}\n\n`),
							);
						controller.close();
					},
				}),
				{ headers: { "content-type": "text/event-stream" } },
			)) as typeof fetch;
		const session = await scenario.claim();
		const model = session.modelSdkSettings();
		const response = await model.fetch(`${model.baseUrl}/chat/completions`, {
			method: "POST",
			body: "{}",
		});
		expect(response.headers.get("content-type")).toBe("text/event-stream");
		const text = await response.text();
		expect(text.match(/data: token/g)).toHaveLength(50);
		expect(text.indexOf("token 0")).toBeLessThan(text.indexOf("token 49"));
		expect(scenario.http).toEqual([]);
	});

	it("port: a result, a refusal, an unserved op and a cancelled turn keep their meaning", async () => {
		const scenario = await rig();
		scenario.edge.state.ports.sessionMetadata = () => ({ title: "chat" });
		scenario.edge.state.ports.projectYMode = () => {
			throw new TurnBoxPortForbidden("projectYMode");
		};
		scenario.edge.state.ports.canvasRevision = () => {
			throw new ApiTurnCancelled();
		};
		const session = await scenario.claim();
		expect(
			await session.port("sessionMetadata", {
				sessionId: scenario.edge.row.session_id,
			}),
		).toEqual({ title: "chat" });
		await expect(
			session.port("projectYMode", { projectId: "p" }),
		).rejects.toBeInstanceOf(TurnBoxPortForbidden);
		await expect(session.port("codexAuth", {})).rejects.toBeInstanceOf(
			TurnPortUnavailable,
		);
		await expect(
			session.port("canvasRevision", { title: "t" }),
		).rejects.toBeInstanceOf(ApiTurnCancelled);
		expect(scenario.http).toEqual([]);
	});

	it("lease lost: the route's 409 reaches the box as TurnBoxLeaseLost", async () => {
		const scenario = await rig();
		scenario.edge.state.ports.sessionMetadata = () => ({});
		const session = await scenario.claim();
		scenario.edge.row.state = "queued";
		await expect(
			session.port("sessionMetadata", {
				sessionId: scenario.edge.row.session_id,
			}),
		).rejects.toBeInstanceOf(TurnBoxLeaseLost);
	});

	it("a box revoked meanwhile is refused on its very next call over an open socket", async () => {
		const scenario = await rig();
		scenario.edge.state.ports.sessionMetadata = () => ({});
		const session = await scenario.claim();
		scenario.edge.state.revoked = true;
		await expect(
			session.port("sessionMetadata", {
				sessionId: scenario.edge.row.session_id,
			}),
		).rejects.toBeInstanceOf(TurnBoxPortForbidden);
	});

	it("another turn's grant on this socket reaches no route (auth refused per message)", async () => {
		const scenario = await rig();
		const session = await scenario.claim();
		// The socket's far end refuses a frame whose grant names another lease.
		const foreign = await issueTurnBoxGrant(
			scenario.edge.keys.privateKey,
			{
				userId: "user-1",
				sessionId: scenario.edge.row.session_id,
				turnId: scenario.edge.row.id,
				leaseId: "44444444-4444-4444-8444-444444444444",
				boxId: "box-a",
			},
			scenario.edge.state.now,
		);
		(session as unknown as { grantToken: string }).grantToken = foreign;
		await expect(
			session.port("sessionMetadata", {
				sessionId: scenario.edge.row.session_id,
			}),
		).rejects.toBeInstanceOf(TurnBoxLeaseLost);
		expect(scenario.tunnelled.filter((p) => p === TURN_BOX_PATHS.port)).toEqual(
			[],
		);
	});

	it("reconnect mid-call: a read in flight is sent again on the new socket, a write is not", async () => {
		vi.useFakeTimers();
		let hung = false;
		const scenario = await rig({
			onRequest: async (path, upgradeNumber) => {
				// The first turn socket (upgrade 2) answers nothing for a read: the link drops under it.
				if (upgradeNumber === 2 && path === TURN_BOX_PATHS.history) {
					hung = true;
					await new Promise(() => undefined);
				}
			},
		});
		const session = await scenario.claim();
		const history = session.history();
		await vi.waitFor(() => expect(hung).toBe(true));
		scenario.live.find((socket) => socket.kind === "turn")?.dropBoth();
		await vi.advanceTimersByTimeAsync(1_100);
		const loaded = await history;
		expect(loaded.items.length).toBeGreaterThan(0);
		// The read ran again on the reopened socket, not over HTTP.
		expect(
			scenario.upgrades.filter((p) => p === TURN_BOX_PATHS.socket),
		).toHaveLength(2);
		expect(scenario.http).toEqual([]);
	});

	it("reconnect mid-call: a write in flight fails like a cut connection and is not repeated", async () => {
		vi.useFakeTimers();
		let portReached = false;
		const scenario = await rig({
			onRequest: async (path) => {
				if (path === TURN_BOX_PATHS.port) {
					portReached = true;
					await new Promise(() => undefined);
				}
			},
		});
		scenario.edge.state.ports.saveTaskResult = () => ({ saved: true });
		const session = await scenario.claim();
		const saved = session
			.port("saveTaskResult", { summary: "s", eventType: "completed" })
			.catch((error: unknown) => error);
		await vi.waitFor(() => expect(portReached).toBe(true));
		scenario.live.find((socket) => socket.kind === "turn")?.dropBoth();
		await vi.advanceTimersByTimeAsync(1_100);
		const error = await saved;
		expect(isCutConnection(error)).toBe(true);
		expect(scenario.edge.calls).not.toContain("port:saveTaskResult");
		expect(scenario.http).toEqual([]);
	});

	it("while the socket is down a call goes over HTTP, and the socket comes back", async () => {
		vi.useFakeTimers();
		const scenario = await rig();
		scenario.edge.state.ports.sessionMetadata = () => ({ ok: true });
		const session = await scenario.claim();
		scenario.live.find((socket) => socket.kind === "turn")?.dropBoth();
		await session.port("sessionMetadata", {
			sessionId: scenario.edge.row.session_id,
		});
		expect(scenario.http).toEqual([TURN_BOX_PATHS.port]);
		await vi.advanceTimersByTimeAsync(1_100);
		await vi.waitFor(() =>
			expect((session as unknown as { tunnel: unknown }).tunnel).not.toBeNull(),
		);
		await session.port("sessionMetadata", {
			sessionId: scenario.edge.row.session_id,
		});
		expect(scenario.http).toEqual([TURN_BOX_PATHS.port]);
	});

	it("a call that never answers does not hold up the in-order renewal on the same socket", async () => {
		const scenario = await rig({
			onRequest: async (path) => {
				if (path === TURN_BOX_PATHS.port) await new Promise(() => undefined);
			},
		});
		scenario.edge.state.ports.sessionMetadata = () => ({});
		const session = await scenario.claim();
		void session
			.port("sessionMetadata", { sessionId: scenario.edge.row.session_id })
			.catch(() => undefined);
		expect(await session.renew()).toBe("renewed");
	});

	it("after finalize the box's last calls go over HTTP, never onto the closing socket", async () => {
		const scenario = await rig();
		scenario.edge.state.ports.sessionMetadata = () => ({ ok: true });
		const session = await scenario.claim();
		await session.finalize("completed", [START]);
		// The turn is over (the lease answers 409), but the call itself went over HTTP.
		await session
			.port("sessionMetadata", { sessionId: scenario.edge.row.session_id })
			.catch(() => undefined);
		expect(scenario.http).toEqual([TURN_BOX_PATHS.port]);
	});

	it("Stop still reaches the box as a push beside the tunnel", async () => {
		const scenario = await rig();
		const session = await scenario.claim();
		let stopped = 0;
		session.onCancel = () => stopped++;
		scenario.edge.row.cancel_requested = true;
		// The socket's renewal answers Stop (the in-order messages are untouched by the tunnel).
		expect(await session.renew()).toBe("cancel");
		expect(stopped).toBe(1);
	});

	it("register and claim travel over the box's own socket", async () => {
		const scenario = await rig();
		expect(await scenario.client.register({ capacity: 4, running: 0 })).toBe(
			true,
		);
		expect(await scenario.client.claim(undefined, 20_000)).not.toBeNull();
		expect(await scenario.client.claim(undefined, 20_000)).toBeNull();
		expect(scenario.http).toEqual([]);
		expect(scenario.tunnelled).toEqual([
			TURN_BOX_PATHS.register,
			TURN_BOX_PATHS.claim,
			TURN_BOX_PATHS.claim,
		]);
	});

	it("a revoked box is refused over its socket as over HTTP", async () => {
		const scenario = await rig();
		scenario.edge.state.revoked = true;
		expect(await scenario.client.register({ capacity: 4, running: 0 })).toBe(
			false,
		);
	});

	it("a claim cut by the socket is never sent again; a heartbeat falls back to HTTP", async () => {
		vi.useFakeTimers();
		let claims = 0;
		const scenario = await rig({
			onRequest: async (path) => {
				if (path === TURN_BOX_PATHS.claim) {
					claims++;
					await new Promise(() => undefined);
				}
			},
		});
		await scenario.client.register({ capacity: 4, running: 0 });
		const claim = scenario.client
			.claim(undefined, 20_000)
			.catch((error: unknown) => error);
		await vi.waitFor(() => expect(claims).toBe(1));
		scenario.live.find((socket) => socket.kind === "link")?.dropBoth();
		expect(isCutConnection(await claim)).toBe(true);
		expect(claims).toBe(1);
		// The heartbeat right after goes over HTTP (the link is in its short pause).
		expect(await scenario.client.register({ capacity: 4, running: 0 })).toBe(
			true,
		);
		expect(scenario.http).toEqual([TURN_BOX_PATHS.register]);
	});

	it("a box socket that cannot open leaves register and claim on HTTP", async () => {
		const scenario = await rig({ noSockets: true });
		expect(await scenario.client.register({ capacity: 4, running: 0 })).toBe(
			true,
		);
		expect(await scenario.client.claim()).not.toBeNull();
		expect(scenario.http).toEqual([
			TURN_BOX_PATHS.register,
			TURN_BOX_PATHS.claim,
		]);
	});
});
