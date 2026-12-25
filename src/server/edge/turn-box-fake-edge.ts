import { randomUUID } from "node:crypto";
import {
	DEVICE_CONTENT_PORTS,
	deviceContentPortAnswer,
} from "#/domain/device-content-ports";
import { ApiTurnCancelled } from "../../domain/api-turn-failure";
import { localRevision } from "../../domain/local-route";
import type { SessionItem } from "../../domain/session-item";
import {
	generateTurnBoxKeyPair,
	issueDeviceIdentity,
	issueTurnBoxIdentity,
	TurnBoxReplayGuard,
} from "../../domain/turn-box-grant";
import type {
	BoxPortOp,
	DeviceStartRefusal,
	DeviceStartRequest,
} from "../../domain/turn-box-protocol";
import { settledTurnItems } from "../../domain/turn-end";
import type { ApiTurn } from "../adapters/api-turns";
import {
	routeTurnBoxEdge,
	type TurnBoxEdgeDeps,
	type TurnBoxEdgeOps,
} from "./turn-box-routes";

/**
 * Test double of the edge for the box API: the real routes over an in-memory
 * turn table whose lease predicate mirrors the SQL
 * (id, lease_id, state='running', not cancel_requested). Never ships.
 */
export const FAKE_TURN = {
	// Each test file's own: turns that run real commands keep their scope in the
	// machine's /tmp, where files that run side by side would stop each other's.
	id: randomUUID(),
	session_id: randomUUID(),
	user_id: "user-1",
	lease_id: "33333333-3333-4333-8333-333333333333",
};
/** The user's own computer in device tests (docs/local-execution.md). */
export const FAKE_DEVICE = "44444444-4444-4444-8444-444444444444";

/** The id of the turn's first item in the fake chat (what its row names). */
export const FAKE_ITEMS_FROM = "item-start";

export type FakeRow = ApiTurn & {
	cancel_requested: boolean;
	updated_at: string;
	connection_kind?: string;
	items_from: string;
};

export async function fakeEdge(
	options: {
		users?: string;
		revoked?: boolean;
		/** YTIMESY_LOCAL_DEVICES (none by default). */
		deviceUsers?: string;
		/** Keys to sign and verify with (a stack that shares them with another edge). */
		keys?: Awaited<ReturnType<typeof generateTurnBoxKeyPair>>;
		/** The one computer this edge knows (default FAKE_DEVICE). */
		deviceId?: string;
		bundle?: TurnBoxEdgeDeps["bundle"];
		enroll?: TurnBoxEdgeDeps["enroll"];
	} = {},
) {
	const keys = options.keys ?? (await generateTurnBoxKeyPair());
	const ownDevice = options.deviceId ?? FAKE_DEVICE;
	const row: FakeRow = {
		...FAKE_TURN,
		connection_id: "conn-1",
		connection_revision: "rev-1",
		model_id: "gpt",
		state: "running",
		messages: [],
		items: [],
		items_from: FAKE_ITEMS_FROM,
		cancel_requested: false,
		updated_at: "2026-11-17T00:00:00.000Z",
		run_attempts: 0,
	};
	const queue: FakeRow[] = [];
	/** Turns queued for devices: claimed only by their own user's device. */
	const deviceQueue: FakeRow[] = [];
	const calls: string[] = [];
	const state = {
		revoked: options.revoked ?? false,
		deviceRevoked: false,
		/** Move steps a computer sent (local-only chats, phase 5), and the answer to give. */
		moves: [] as unknown[],
		moveAnswer: { ok: true } as Awaited<
			ReturnType<NonNullable<TurnBoxEdgeOps["deviceMove"]>>
		>,
		deviceSeen: 0,
		/** What the computer last reported offering (its heartbeat's capabilities). */
		deviceOffered: null as unknown,
		reserveOk: true,
		/** Answer of the one-box-at-a-time restart approval; undefined leaves the field out. */
		restartApproved: undefined as boolean | undefined,
		now: 1_000_000,
		/** A computer's own sends registered (local-first phase 2), in order. */
		started: [] as DeviceStartRequest[],
		/** What the next registration answers: ok, or a refusal (code and message). */
		/** A message sent now waits in the chat's inbox (the renewal's own read saw it). */
		sentWaiting: false,
		startVerdict: "ok" as "ok" | { code: DeviceStartRefusal; message: string },
		/** The saved model messages the server holds for a started turn (its count is answered). */
		startMessages: [] as unknown[],
		/** What the last finalize carried (a computer's helper report). */
		finalized: null as null | {
			state: string;
			report?: unknown;
			failure?: string;
		},
		/** What the box was sent as history and wrote back (counts, to assert nothing grows with the chat). */
		historySent: [] as { messages: number; items: number }[],
		written: [] as { path: string; items: number }[],
		/** In-memory handlers of the turn ports (an op with none answers 501). */
		ports: { replyRenderers: () => [] } as Partial<
			Record<
				BoxPortOp,
				(args: never, turn: ApiTurn) => Promise<unknown> | unknown
			>
		>,
	};
	const holds = (turn: ApiTurn, allowStopped = false) =>
		turn.id === row.id &&
		turn.lease_id === row.lease_id &&
		row.state === "running" &&
		(allowStopped || !row.cancel_requested);
	const fence = (turn: ApiTurn, allowStopped = false) => {
		if (!holds(turn, allowStopped)) throw new Error("API turn lease was lost.");
	};
	const ops: TurnBoxEdgeOps = {
		boxActive: async () => !state.revoked,
		register: async () => !state.revoked,
		deviceActive: async (userId, deviceId) =>
			!state.deviceRevoked &&
			userId === FAKE_TURN.user_id &&
			deviceId === ownDevice,
		registerDevice: async (userId, deviceId, input) => {
			calls.push("device-register");
			if (await ops.deviceActive(userId, deviceId)) {
				state.deviceSeen++;
				if (input.capabilities) state.deviceOffered = input.capabilities;
				return true;
			}
			return false;
		},
		startDeviceSend: async (userId, deviceId, request) => {
			calls.push("device-start");
			state.started.push(request);
			if (state.startVerdict !== "ok")
				return { ok: false, ...state.startVerdict };
			// Like the real registration: the turn is created with the computer's id
			// and lease, already running; the claim queue never holds it.
			Object.assign(row, {
				id: request.turnId,
				session_id: request.chatId,
				user_id: userId,
				lease_id: request.leaseId,
				state: "running",
				executor: "device",
				device_id: deviceId,
				connection_id: null,
				connection_revision: localRevision("anthropic"),
				model_id: request.modelId,
				messages: state.startMessages,
				items: [],
				items_from: request.messageId,
				cancel_requested: false,
				content_home: request.contentFree ? "device" : "account",
			});
			return {
				ok: true,
				turn: { ...row },
				messageCount: state.startMessages.length,
				...(request.contentFree ? { contentHome: "device" as const } : {}),
			};
		},
		deviceMove: async (_userId, _deviceId, request) => {
			calls.push("device-move");
			state.moves.push(request);
			return state.moveAnswer;
		},
		claimDevice: async (userId, deviceId) => {
			calls.push("device-claim");
			const index = deviceQueue.findIndex(
				(turn) => turn.user_id === userId && turn.device_id === deviceId,
			);
			if (index < 0) return null;
			const [claimed] = deviceQueue.splice(index, 1);
			// The claimed turn becomes the running row the grant endpoints fence on.
			Object.assign(row, claimed, { state: "running", executor: "device" });
			return { ...row };
		},
		restartApproved: async () => {
			if (state.restartApproved === undefined) throw new Error("no answer");
			return state.restartApproved;
		},
		claim: async () => {
			calls.push("claim");
			return queue.shift() ?? null;
		},
		noteStarted: async () => {
			calls.push("noteStarted");
		},
		handToObject: async () => {
			calls.push("handToObject");
			row.state = "queued";
		},
		releaseClaim: async () => {
			calls.push("release");
		},
		loadOwnedIdentity: async (grant) => {
			calls.push("loadOwnedIdentity");
			return row.state === "running" &&
				row.id === grant.turnId &&
				row.lease_id === grant.leaseId &&
				row.user_id === grant.userId &&
				row.session_id === grant.sessionId
				? { ...row, messages: [], items: [] }
				: null;
		},
		history: async (_turn, input) => {
			calls.push("history");
			const version = row.updated_at;
			if (input.version === version) return { notModified: true, version };
			const skipped = input.messageTail
				? Math.max(0, row.messages.length - input.messageTail)
				: 0;
			// A turn's items start with its request, the item its row names.
			const items = row.items.length
				? row.items
				: ([
						{ kind: "userMessage", id: row.items_from, text: "request" },
					] as unknown as SessionItem[]);
			state.historySent.push({
				messages: row.messages.length - skipped,
				items: items.length,
			});
			return {
				notModified: false,
				version,
				messages: row.messages.slice(skipped),
				messagesFrom: skipped,
				items,
			};
		},
		loadOwned: async (grant) => {
			calls.push("loadOwned");
			return row.state === "running" &&
				row.id === grant.turnId &&
				row.lease_id === grant.leaseId &&
				row.user_id === grant.userId &&
				row.session_id === grant.sessionId
				? { ...row }
				: null;
		},
		renew: async (turn) => {
			calls.push("renew");
			return holds(turn);
		},
		sentMessageWaiting: () => state.sentWaiting,
		checkpoint: async (turn, input) => {
			calls.push("checkpoint");
			fence(turn);
			row.messages = [
				...row.messages.slice(0, input.messagesFrom ?? 0),
				...input.messages,
			];
			row.items = input.items;
			state.written.push({ path: "checkpoint", items: input.items.length });
			row.updated_at = new Date(
				Date.parse(row.updated_at) + 1000,
			).toISOString();
		},
		progress: async (turn, items) => {
			calls.push("progress");
			fence(turn);
			row.items = items;
			state.written.push({ path: "progress", items: items.length });
		},
		finalize: async (turn, input) => {
			calls.push("finalize");
			state.finalized = {
				state: input.state,
				...(input.report ? { report: input.report } : {}),
				...(input.failure ? { failure: input.failure } : {}),
			};
			// Like finalizeApiTurn's SQL: a turn asked to stop still finalizes (as
			// cancelled); only a lease that moved, or a settled turn, is refused.
			if (
				turn.id !== row.id ||
				turn.lease_id !== row.lease_id ||
				row.state !== "running"
			)
				return null;
			row.state = row.cancel_requested ? "cancelled" : input.state;
			// Like finalizeApiTurn: the settled turn's messages record when it ended.
			row.items = settledTurnItems(input.items, Date.now());
			if (input.messages)
				row.messages = [
					...row.messages.slice(0, input.messagesFrom ?? 0),
					...input.messages,
				];
			state.written.push({ path: "finalize", items: input.items.length });
			return row.state as "completed" | "failed" | "cancelled";
		},
		cancelRequested: async () => row.cancel_requested,
		reserve: async () =>
			state.reserveOk
				? { ok: true }
				: { ok: false, message: "API usage safety budget reached." },
		port: async (turn, op, args) => {
			calls.push(`port:${op}`);
			fence(turn);
			// Like the real edge for a chat whose content stays on its computer.
			if (row.content_home === "device" && DEVICE_CONTENT_PORTS.has(op))
				return deviceContentPortAnswer(op, args);
			const handler = state.ports[op];
			if (!handler) return { served: false };
			return { served: true, result: await handler(args as never, turn) };
		},
		authorizeModel: async () => ({
			kind: "ok",
			connectionKind: row.connection_kind ?? "key",
			provider: "openai",
			baseUrl: "https://api.openai.com/v1",
			apiKey: "sk-real",
		}),
	};
	const upstream = async () => new Response("ok");
	const deps: TurnBoxEdgeDeps = {
		publicKey: keys.publicKey,
		privateKey: keys.privateKey,
		boxUsers: new Set((options.users ?? "*").split(",")),
		deviceUsers: new Set(
			(options.deviceUsers ?? "").split(",").filter(Boolean),
		),
		ops,
		replay: new TurnBoxReplayGuard(),
		forwardSocket: async () => new Response(null, { status: 204 }),
		upstream: upstream as unknown as typeof fetch,
		// A long-polled claim looks again at once here (no real waiting in tests).
		sleep: async () => undefined,
		...(options.bundle ? { bundle: options.bundle } : {}),
		...(options.enroll ? { enroll: options.enroll } : {}),
		now: () => state.now,
		log: () => undefined,
	};
	const identity = await issueTurnBoxIdentity(
		keys.privateKey,
		{ boxId: "box-a" },
		state.now,
	);
	const deviceIdentity = await issueDeviceIdentity(
		keys.privateKey,
		{ userId: FAKE_TURN.user_id, deviceId: ownDevice },
		state.now,
	);
	/** A fetch against the real routes, as a box would call the edge. */
	const fetchEdge = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const response = await routeTurnBoxEdge(new Request(input, init), deps);
		// A real fetch inflates a gzip response; so does this one.
		if (response.headers.get("content-encoding") !== "gzip" || !response.body)
			return response;
		const headers = new Headers(response.headers);
		headers.set("x-was-gzip", "1");
		headers.delete("content-encoding");
		return new Response(
			response.body.pipeThrough(new DecompressionStream("gzip")),
			{ status: response.status, headers },
		);
	}) as typeof fetch;
	return {
		keys,
		row,
		queue,
		calls,
		state,
		deps,
		identity,
		deviceIdentity,
		deviceQueue,
		fetchEdge,
		ops,
		ApiTurnCancelled,
	};
}
