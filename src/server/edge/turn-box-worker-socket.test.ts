import { afterEach, describe, expect, it, vi } from "vitest";
import { issueTurnBoxGrant } from "../../domain/turn-box-grant";
import { TURN_BOX_PATHS } from "../../domain/turn-box-protocol";
import type { ClaudeCallBoxSide } from "./claude-relay";
import { FAKE_ITEMS_FROM, fakeEdge } from "./turn-box-fake-edge";

const START = { from: FAKE_ITEMS_FROM, items: [{ id: FAKE_ITEMS_FROM }] };

import {
	serveTurnBoxSocket,
	type TurnBoxWorkerSocket,
} from "./turn-box-socket";

/**
 * The box's progress and renewal socket ends in the edge Worker, never in the
 * chat's Durable Object (a message there bills the object for the seconds it
 * stays awake). These tests pin the Worker's end: each message is answered
 * from the lease-checked writers, Stop is carried in the renewal's answer, and
 * the Worker's route for the socket never calls the chat's object.
 */

const held = vi.hoisted(() => ({
	ops: null as unknown,
	relay: null as unknown,
}));
vi.mock("./background-jobs", () => ({
	admitQueuedTurns: async () => undefined,
	startBackgroundJob: async () => undefined,
}));
vi.mock("../adapters/turn-box-edge", () => ({
	createTurnBoxEdgeOps: () => held.ops,
}));
vi.mock("../adapters/turn-box-vm-edge", () => ({
	createTurnBoxVmOps: () => ({ machines: {} }),
}));
vi.mock("./durable-object-location", () => ({
	durableObjectLocation: () => undefined,
}));
vi.mock("./claude-relay-postgres", () => ({
	claudeCallBoxSide: () => held.relay,
}));
vi.mock("./turn-box-bundle", () => ({ turnBoxBundleFromR2: undefined }));

function fakeSocket() {
	const sent: unknown[] = [];
	const listeners: Record<string, ((event: { data: unknown }) => void)[]> = {};
	let closedWith: number | null = null;
	const socket: TurnBoxWorkerSocket = {
		accept: () => undefined,
		send: (message) => sent.push(JSON.parse(message)),
		close: (code) => {
			closedWith = code ?? 1000;
		},
		addEventListener: ((
			type: string,
			listener: (event: { data: unknown }) => void,
		) => {
			listeners[type] = [...(listeners[type] ?? []), listener];
		}) as TurnBoxWorkerSocket["addEventListener"],
	};
	return {
		socket,
		sent,
		closedWith: () => closedWith,
		/** The box's end closing. */
		closeFromBox() {
			for (const listener of listeners.close ?? []) listener({ data: null });
		},
		/** One message from the box, resolved once the Worker has answered it. */
		async say(message: unknown) {
			for (const listener of listeners.message ?? [])
				listener({
					data: typeof message === "string" ? message : JSON.stringify(message),
				});
			await vi.waitFor(() => undefined);
			await new Promise((resolve) => setTimeout(resolve, 5));
		},
	};
}

/** A relay side that remembers what the box said and has calls to send. */
function fakeRelay(calls: Record<string, unknown>[] = []) {
	const said: string[] = [];
	let reads = 0;
	const side: ClaudeCallBoxSide = {
		take: async (_ids, options) => {
			reads += 1;
			return options.force ? calls : [];
		},
		ack: async (_ids, callIds) => {
			said.push(`ack:${callIds.join(",")}`);
		},
		storeReply: async (_ids, id, reply) => {
			said.push(`reply:${id}:${reply.text}`);
		},
		storeTools: async (_ids, definitions) => {
			said.push(`tools:${definitions.length}`);
		},
	};
	return { side, said, reads: () => reads };
}

async function served(relay?: ClaudeCallBoxSide) {
	const edge = await fakeEdge();
	const box = fakeSocket();
	serveTurnBoxSocket(
		box.socket,
		{
			userId: edge.row.user_id,
			sessionId: edge.row.session_id,
			turnId: edge.row.id,
			leaseId: edge.row.lease_id as string,
			boxId: "box-a",
		},
		() => edge.ops,
		undefined,
		relay,
	);
	return { edge, box };
}

describe("a box's socket served by the edge Worker", () => {
	it("closes on a message it cannot read, writing nothing", async () => {
		const { edge, box } = await served();
		await box.say("not json");
		expect(box.closedWith()).toBe(1008);
		expect(edge.calls).not.toContain("progress");
	});

	it("writes progress to the turn's tail and acknowledges it", async () => {
		const { edge, box } = await served();
		const items = START.items;
		await box.say({ t: "progress", seq: 1, ...START });
		expect(edge.row.items).toEqual(items);
		expect(box.sent).toEqual([{ t: "ack", seq: 1, ok: true }]);
	});

	it("renews the lease and acknowledges it", async () => {
		const { edge, box } = await served();
		await box.say({ t: "renew", seq: 7 });
		expect(edge.calls).toContain("renew");
		expect(box.sent).toEqual([{ t: "ack", seq: 7, ok: true }]);
	});

	it("answers a renewal with cancel once Stop was asked for", async () => {
		const { edge, box } = await served();
		edge.row.cancel_requested = true;
		await box.say({ t: "renew", seq: 2 });
		expect(box.sent).toEqual([{ t: "cancel" }]);
	});

	it("answers progress with cancel when the turn was stopped", async () => {
		const { edge, box } = await served();
		edge.row.cancel_requested = true;
		await box.say({ t: "progress", seq: 3, ...START });
		expect(box.sent).toEqual([{ t: "cancel" }]);
		expect(edge.row.items).toEqual([]);
	});

	it("answers lease-lost, writing nothing, when another lease holds the turn", async () => {
		const { edge, box } = await served();
		edge.row.lease_id = "66666666-6666-4666-8666-666666666666";
		await box.say({ t: "progress", seq: 1, ...START });
		await box.say({ t: "renew", seq: 2 });
		expect(box.sent).toEqual([{ t: "lease-lost" }, { t: "lease-lost" }]);
		expect(edge.row.items).toEqual([]);
	});

	it("answers lease-lost once the turn is finalized", async () => {
		const { edge, box } = await served();
		edge.row.state = "completed";
		await box.say({ t: "renew", seq: 1 });
		expect(box.sent).toEqual([{ t: "lease-lost" }]);
	});

	it("refuses the renewal of a revoked box and closes", async () => {
		const { edge, box } = await served();
		edge.state.revoked = true;
		await box.say({ t: "renew", seq: 1 });
		expect(box.sent).toEqual([{ t: "lease-lost" }]);
		expect(box.closedWith()).toBe(1008);
	});

	it("answers messages in the order they were sent", async () => {
		const { box } = await served();
		await box.say({ t: "renew", seq: 1 });
		await box.say({ t: "progress", seq: 2, ...START });
		await box.say({ t: "renew", seq: 3 });
		expect(box.sent).toEqual([
			{ t: "ack", seq: 1, ok: true },
			{ t: "ack", seq: 2, ok: true },
			{ t: "ack", seq: 3, ok: true },
		]);
	});
});

describe("a Claude Code turn's relay on the box's one socket", () => {
	const CALL = {
		t: "claude-call",
		id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
		name: "read",
		args: {},
		timeoutMs: 1000,
		graceMs: 0,
	};

	it("records the box's tools, ack and reply in Postgres, never answering them on the socket", async () => {
		const relay = fakeRelay();
		const { box } = await served(relay.side);
		await box.say({ t: "claude-tools", seq: 1, definitions: [{ name: "a" }] });
		await box.say({ t: "claude-ack", seq: 2, ids: [CALL.id] });
		await box.say({
			t: "claude-reply",
			seq: 3,
			id: CALL.id,
			reply: { text: "ok", isError: false },
		});
		expect(relay.said).toEqual([
			"tools:1",
			`ack:${CALL.id}`,
			`reply:${CALL.id}:ok`,
		]);
		expect(box.sent).toEqual([]);
		box.closeFromBox();
	});

	it("sends the turn's unacked calls over the socket once the box speaks Claude, and stops when it closes", async () => {
		const relay = fakeRelay([CALL]);
		const { box } = await served(relay.side);
		// Before the box says anything about Claude nothing reads the calls.
		await box.say({ t: "renew", seq: 1 });
		expect(relay.reads()).toBe(0);
		await box.say({ t: "claude-ack", seq: 2, ids: [] });
		await vi.waitFor(() => expect(box.sent).toContainEqual(CALL));
		box.closeFromBox();
		const reads = relay.reads();
		await new Promise((resolve) => setTimeout(resolve, 700));
		expect(relay.reads()).toBeLessThanOrEqual(reads + 1);
	});

	it("checks the lease first: a box that lost it records nothing", async () => {
		const relay = fakeRelay();
		const { edge, box } = await served(relay.side);
		edge.row.lease_id = "66666666-6666-4666-8666-666666666666";
		await box.say({
			t: "claude-reply",
			seq: 1,
			id: CALL.id,
			reply: { text: "x", isError: false },
		});
		expect(relay.said).toEqual([]);
		expect(box.sent).toEqual([{ t: "lease-lost" }]);
	});
});

describe("the Worker's route for the box socket", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	async function worker() {
		const edge = await fakeEdge();
		held.ops = edge.ops;
		held.relay = fakeRelay().side;
		const pair = [{ client: true }, fakeSocket()] as const;
		vi.stubGlobal(
			"WebSocketPair",
			class {
				0 = pair[0];
				1 = pair[1].socket;
			},
		);
		// Node's Response refuses a 101; the Workers runtime allows it.
		const NodeResponse = Response;
		vi.stubGlobal(
			"Response",
			class extends NodeResponse {
				private readonly upgraded: boolean;
				constructor(body?: BodyInit | null, init?: ResponseInit) {
					super(body, init?.status === 101 ? { ...init, status: 200 } : init);
					this.upgraded = init?.status === 101;
				}
				get status() {
					return this.upgraded ? 101 : super.status;
				}
			},
		);
		const objectCalls: string[] = [];
		const env = {
			YTIMESY_BOX_TURN_USERS: "*",
			TURN_BOX_EDGE_PUBLIC_KEY: edge.keys.publicKey,
			TURN_BOX_EDGE_PRIVATE_KEY: edge.keys.privateKey,
			HYPERDRIVE: { connectionString: "postgres://unused" },
			CODEX_EGRESS: { fetch: async () => new Response(null) },
			MODEL_CONVERSATIONS: {
				getByName: (name: string) => {
					objectCalls.push(name);
					return { fetch: async () => new Response(null, { status: 204 }) };
				},
			},
		};
		const { routeTurnBoxWorker } = await import("./turn-box-worker");
		const upgrade = async (query = "", token?: string) => {
			const grant =
				token ??
				(await issueTurnBoxGrant(
					edge.keys.privateKey,
					{
						userId: edge.row.user_id,
						sessionId: edge.row.session_id,
						turnId: edge.row.id,
						leaseId: edge.row.lease_id as string,
						boxId: "box-a",
					},
					Date.now(),
				));
			return routeTurnBoxWorker(
				new Request(`https://edge.test${TURN_BOX_PATHS.socket}${query}`, {
					headers: {
						upgrade: "websocket",
						authorization: `Bearer ${grant}`,
					},
				}),
				env as never,
			);
		};
		return { edge, pair, objectCalls, upgrade };
	}

	it("refuses a socket without a valid grant, and never calls the chat's object", async () => {
		const { upgrade, objectCalls } = await worker();
		expect((await upgrade("", "ytbg1.forged.forged")).status).toBe(401);
		expect(objectCalls).toEqual([]);
	});

	it("accepts the box's socket in the Worker: no call to the chat's object for the upgrade or any message", async () => {
		const { edge, pair, upgrade, objectCalls } = await worker();
		const response = await upgrade();
		expect(response.status).toBe(101);
		const box = pair[1];
		await box.say({ t: "progress", seq: 1, ...START });
		await box.say({ t: "renew", seq: 2 });
		expect(edge.row.items).toEqual(START.items);
		expect(box.sent).toEqual([
			{ t: "ack", seq: 1, ok: true },
			{ t: "ack", seq: 2, ok: true },
		]);
		expect(objectCalls).toEqual([]);
	});

	it("accepts a Claude Code turn's tool relay on the same socket in the Worker, never calling the chat's object", async () => {
		const { pair, upgrade, objectCalls } = await worker();
		const response = await upgrade();
		expect(response.status).toBe(101);
		await pair[1].say({ t: "claude-tools", seq: 1, definitions: [] });
		pair[1].closeFromBox();
		expect(objectCalls).toEqual([]);
	});
});
