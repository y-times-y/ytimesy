import { ApiTurnCancelled } from "../../domain/api-turn-failure";
import type { TurnBoxGrant } from "../../domain/turn-box-grant";
import {
	boxSocketMessage,
	type TurnBoxEdgeSocketMessage,
} from "../../domain/turn-box-protocol";
import { isTunnelFrameText } from "../../domain/turn-box-tunnel";
import {
	type ClaudeCallBoxSide,
	isClaudeRelayBoxMessage,
	pumpClaudeCalls,
	recordClaudeBoxMessage,
} from "./claude-relay";
import { grantDeviceId, type TurnBoxEdgeOps } from "./turn-box-routes";
import { createDeviceCheck, type DeviceCheck } from "./turn-box-runner-check";
import {
	createTunnelServer,
	type TunnelServerOptions,
} from "./turn-box-tunnel";

/**
 * A turn's box socket (docs/turn-runner-boxes.md) ends in the edge executor
 * WORKER, never in the chat's Durable Object: the object is billed for every
 * second it stays awake after a message, and a box sends progress every
 * 500 ms for hours. A Worker's WebSocket messages are not billed as requests
 * and its wall time is not billed. Each message is answered from Postgres
 * through the lease-checked writers (TurnBoxEdgeOps), so a zombie box on a
 * lost lease is fenced exactly as over HTTP. Stop reaches the box in the
 * renewal's answer ("cancel", read from Postgres). A Claude Code turn's tool
 * relay travels on this same socket (claude-relay.ts): the box's ack, reply
 * and tool list are written to Postgres, and the turn's calls are read from
 * Postgres and sent to the box.
 */
export const TURN_BOX_SOCKET_TAG = "turn-box";
const MAX_MESSAGE_CHARS = 8 * 1024 * 1024;

/** The Worker's server end of the pair, narrowly typed (the web and executor builds differ). */
export interface TurnBoxWorkerSocket {
	accept(): void;
	send(message: string): void;
	close(code?: number, reason?: string): void;
	addEventListener(
		type: "message",
		listener: (event: { data: string | ArrayBuffer }) => void,
	): void;
	addEventListener(type: "close" | "error", listener: () => void): void;
}

/**
 * Serves one accepted box socket until it closes: each message is answered
 * in order, with `opsFor()` giving the message its own database scope.
 */
export function serveTurnBoxSocket(
	socket: TurnBoxWorkerSocket,
	attachment: TurnBoxSocketAttachment,
	opsFor: () => TurnBoxSocketOps,
	log: (message: string, detail: Record<string, unknown>) => void = () =>
		undefined,
	relay?: ClaudeCallBoxSide,
	tunnel?: TunnelServerOptions,
	/** Called once when the socket ends (it closes the socket's database scope). */
	onClose?: () => Promise<void>,
) {
	socket.accept();
	// The box's HTTP calls ride this socket too (turn-box-tunnel.ts): each runs
	// at once, beside the in-order messages below.
	const tunnelled = tunnel
		? createTunnelServer((text) => socket.send(text), tunnel)
		: undefined;
	// A revoked device's turn stops here too, asked once per few seconds.
	const deviceCheck = createDeviceCheck();
	let pumping = false;
	let lastActivityAt = Date.now();
	let chain: Promise<void> = Promise.resolve();
	let closed = false;
	let ended = false;
	const end = () => {
		closed = true;
		tunnelled?.close();
		if (ended) return;
		ended = true;
		// After the messages and calls still running have settled.
		void chain.then(() => onClose?.()).catch(() => undefined);
	};
	socket.addEventListener("close", end);
	socket.addEventListener("error", end);
	socket.addEventListener("message", (event) => {
		if (typeof event.data === "string" && isTunnelFrameText(event.data)) {
			if (tunnelled && !closed) void tunnelled.frame(event.data);
			return;
		}
		chain = chain.then(async () => {
			if (closed) return;
			try {
				const { reply, close, claude } = await answerTurnBoxSocketMessage(
					attachment,
					event.data,
					opsFor(),
					Date.now(),
					relay,
					deviceCheck,
				);
				if (claude) lastActivityAt = Date.now();
				// The box's first Claude message: from now on the turn's calls
				// are read from Postgres and sent over this socket.
				if (claude && relay && !pumping) {
					pumping = true;
					void pumpClaudeCalls(
						relay,
						{ turnId: attachment.turnId, sessionId: attachment.sessionId },
						socket,
						{ closed: () => closed, lastActivityAt: () => lastActivityAt },
						{ log },
					);
				}
				for (const item of reply) socket.send(JSON.stringify(item));
				if (close) socket.close(1008, "refused");
			} catch (error) {
				// A database failure: the box's next renewal or an HTTP call decides.
				log("A box socket message failed.", {
					turnId: attachment.turnId,
					name: error instanceof Error ? error.name : typeof error,
				});
			}
		});
	});
}

/**
 * Serves a box's own socket (identity, no turn): it carries only the tunnel
 * (register and claim), until it closes.
 */
export function serveTurnBoxLinkSocket(
	socket: TurnBoxWorkerSocket,
	tunnel: TunnelServerOptions,
	onClose?: () => Promise<void>,
) {
	socket.accept();
	const tunnelled = createTunnelServer((text) => socket.send(text), tunnel);
	let closed = false;
	let ended = false;
	const end = () => {
		closed = true;
		tunnelled.close();
		if (ended) return;
		ended = true;
		void onClose?.().catch(() => undefined);
	};
	socket.addEventListener("close", end);
	socket.addEventListener("error", end);
	socket.addEventListener("message", (event) => {
		if (
			!closed &&
			typeof event.data === "string" &&
			isTunnelFrameText(event.data)
		)
			void tunnelled.frame(event.data);
	});
}

/** A pair of the Workers runtime's sockets (`[client, server]`). */
export function turnBoxWorkerSocketPair(): {
	client: unknown;
	server: TurnBoxWorkerSocket;
} {
	const Pair = (
		globalThis as unknown as {
			WebSocketPair: new () => { 0: unknown; 1: TurnBoxWorkerSocket };
		}
	).WebSocketPair;
	const pair = new Pair();
	return { client: pair[0], server: pair[1] };
}

/** What a socket remembers across hibernation (serializeAttachment). */
export type TurnBoxSocketAttachment = Pick<
	TurnBoxGrant,
	"userId" | "sessionId" | "turnId" | "leaseId" | "boxId"
>;

export type TurnBoxSocketOps = Pick<
	TurnBoxEdgeOps,
	"loadOwned" | "renew" | "progress" | "cancelRequested" | "boxActive"
> &
	Pick<
		TurnBoxEdgeOps,
		"loadOwnedIdentity" | "deviceActive" | "sentMessageWaiting"
	>;

/** The reply for one message from the box; `close` when it is malformed. */
export async function answerTurnBoxSocketMessage(
	attachment: TurnBoxSocketAttachment,
	message: string | ArrayBuffer,
	ops: TurnBoxSocketOps,
	now = Date.now(),
	relay?: ClaudeCallBoxSide,
	/** Remembers a device's answer for a few seconds (one per socket). */
	deviceCheck?: DeviceCheck,
): Promise<{
	reply: TurnBoxEdgeSocketMessage[];
	close: boolean;
	/** The message was a Claude relay message (recorded when `relay` is given). */
	claude?: boolean;
}> {
	if (typeof message !== "string" || message.length > MAX_MESSAGE_CHARS)
		return { reply: [], close: true };
	let parsed: ReturnType<typeof boxSocketMessage.safeParse>;
	try {
		parsed = boxSocketMessage.safeParse(JSON.parse(message));
	} catch {
		return { reply: [], close: true };
	}
	if (!parsed.success) return { reply: [], close: true };
	const grant: TurnBoxGrant = { ...attachment, expiresAt: now, nonce: "" };
	const lost = async (
		turn: Parameters<TurnBoxEdgeOps["cancelRequested"]>[0] | null,
	): Promise<TurnBoxEdgeSocketMessage> =>
		turn && (await ops.cancelRequested(turn))
			? { t: "cancel" }
			: { t: "lease-lost" };
	// The same first check as every HTTP endpoint: running under this lease.
	// Identity only: a long chat's full row is megabytes, twice a second.
	const turn = await (ops.loadOwnedIdentity ?? ops.loadOwned)(grant);
	if (!turn) return { reply: [{ t: "lease-lost" }], close: false };
	const seq = parsed.data.seq;
	// A revoked or removed computer's running turn ends within seconds.
	const deviceId = grantDeviceId(attachment.boxId);
	const deviceOk = async () => {
		if (!deviceId) return true;
		const load = () => ops.deviceActive(attachment.userId, deviceId);
		return deviceCheck
			? deviceCheck(`${attachment.userId}:${deviceId}`, now, load)
			: load();
	};
	// Claude relay messages go to Postgres (claude-relay.ts).
	if (isClaudeRelayBoxMessage(parsed.data)) {
		if (relay)
			await recordClaudeBoxMessage(
				relay,
				{ turnId: attachment.turnId, sessionId: attachment.sessionId },
				parsed.data,
			);
		return { reply: [], close: false, claude: true };
	}
	if (parsed.data.t !== "renew" && parsed.data.t !== "progress")
		return { reply: [], close: false };
	if (!(await deviceOk())) return { reply: [{ t: "lease-lost" }], close: true };
	if (parsed.data.t === "renew") {
		if (!deviceId && !(await ops.boxActive(attachment.boxId)))
			return { reply: [{ t: "lease-lost" }], close: true };
		if (!(await ops.renew(turn)))
			return { reply: [await lost(turn)], close: false };
		// Stop reaches the box here: a stop asked for after the renewal ran.
		return (await ops.cancelRequested(turn))
			? { reply: [{ t: "cancel" }], close: false }
			: {
					reply: [
						{
							t: "ack",
							seq,
							ok: true,
							...(ops.sentMessageWaiting?.(turn) ? { sent: true } : {}),
						},
					],
					close: false,
				};
	}
	// A chat whose content stays on its computer (local-first phase 3): progress
	// is never stored here, whatever a client sends.
	if (turn.content_home === "device")
		return { reply: [{ t: "ack", seq, ok: true }], close: false };
	// The turn's own items from the item its row names (turn-box-routes.ts
	// `ownItems`): anything else would replace the chat with a slice.
	if (
		!turn.items_from ||
		parsed.data.from !== turn.items_from ||
		parsed.data.items[0]?.id !== parsed.data.from
	)
		return { reply: [], close: true };
	try {
		await ops.progress(turn, parsed.data.items);
		return { reply: [{ t: "ack", seq, ok: true }], close: false };
	} catch (error) {
		if (error instanceof ApiTurnCancelled)
			return { reply: [{ t: "cancel" }], close: false };
		if (error instanceof Error && /lease was lost/i.test(error.message))
			return { reply: [await lost(turn)], close: false };
		throw error;
	}
}

/** Pushes Stop to the box running `turnId` over its socket (a sleeping object is woken by the Stop request that calls this). */
export function pushCancelToTurnBox(
	sockets: readonly { send(data: string): void }[],
) {
	const text = JSON.stringify({
		t: "cancel",
	} satisfies TurnBoxEdgeSocketMessage);
	for (const socket of sockets) {
		try {
			socket.send(text);
		} catch {
			// A socket that already closed: the box's renewal learns of the stop.
		}
	}
}
