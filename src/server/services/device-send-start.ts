import type {
	DeviceStartRefusal,
	DeviceStartRequest,
} from "#/domain/turn-box-protocol";
import type { ApiTurn } from "../adapters/api-turns";

/**
 * A computer's own send, registered after the computer already started the
 * turn (local-first phase 2, docs/design/local-first-chats.md section 3.4).
 * It runs the SAME send the web runs (`sendComposerMessage`: the message is
 * stored, the title set, the conversation point recorded, a send behind a
 * running turn queued, the usage windows and the chat's place checked), with
 * one difference: inside `withDeviceStart` the turn is created with the id
 * the computer chose, already running under a lease for that computer. The
 * old claim path only takes queued turns, so it never hands the same turn
 * out again: exactly once by the shared id.
 */
export type DeviceStartOutcome =
	| { readonly ok: true; readonly turn: ApiTurn; readonly messageCount: number }
	| {
			readonly ok: false;
			readonly code: DeviceStartRefusal;
			readonly message: string;
	  };

/** What the registration needs from the database and the send; injected so the rules test without one. */
export type DeviceStartPorts = {
	/** The turn row by id, when it exists (any state) and is this user's. */
	readTurn(
		userId: string,
		turnId: string,
	): Promise<{
		readonly turn: ApiTurn;
		readonly sessionId: string;
		readonly deviceId: string | null;
		readonly messageCount: number;
	} | null>;
	/** The chat's place and project; null when it is not the user's. */
	chat(
		userId: string,
		chatId: string,
	): Promise<{
		readonly projectId: string;
		readonly place: "cloud" | "device";
		readonly deviceId: string | null;
		readonly canary: boolean;
	} | null>;
	/** The per-user send rate limit the web send consumes. */
	rate(userId: string): Promise<void>;
	/** The web's send, run as this computer with the turn named. Resolves when the send committed. */
	send(input: {
		readonly userId: string;
		readonly deviceId: string;
		readonly projectId: string;
		readonly request: DeviceStartRequest;
		readonly start: {
			readonly turnId: string;
			readonly leaseId: string;
			readonly startedAt: number;
		};
	}): Promise<void>;
};

const NOT_HERE = "This chat does not run on this computer.";

export async function startDeviceSend(
	input: {
		readonly userId: string;
		readonly deviceId: string;
		readonly request: DeviceStartRequest;
	},
	ports: DeviceStartPorts,
): Promise<DeviceStartOutcome> {
	const { userId, deviceId, request } = input;
	// A registration repeated (a retry after a lost answer) finds its turn: the
	// same turn, the same lease, so the grant is issued again. A turn id that
	// exists for anything else is a collision, never adopted.
	const existing = await ports.readTurn(userId, request.turnId);
	if (existing) {
		if (
			existing.sessionId === request.chatId &&
			existing.deviceId === deviceId &&
			existing.turn.state === "running" &&
			existing.turn.lease_id
		)
			return {
				ok: true,
				turn: existing.turn,
				messageCount: existing.messageCount,
			};
		return {
			ok: false,
			code: "duplicate",
			message: "This message was already sent.",
		};
	}
	const chat = await ports.chat(userId, request.chatId);
	if (!chat)
		return {
			ok: false,
			code: "not-found",
			message: "This chat is not available.",
		};
	if (chat.place !== "device" || chat.deviceId !== deviceId)
		return { ok: false, code: "not-here", message: NOT_HERE };
	if (chat.canary)
		return {
			ok: false,
			code: "refused",
			message: "This chat is internal and cannot be messaged.",
		};
	const start = {
		turnId: request.turnId,
		leaseId: request.leaseId,
		startedAt: request.startedAt,
	};
	try {
		await ports.rate(userId);
		await ports.send({
			userId,
			deviceId,
			projectId: chat.projectId,
			request,
			start,
		});
	} catch (error) {
		return {
			ok: false,
			code: "refused",
			message: error instanceof Error ? error.message : "The send failed.",
		};
	}
	const created = await ports.readTurn(userId, request.turnId);
	// The send committed but made another turn (or none): a turn was already
	// running and the message waits in the chat's queue, or the message id was
	// already sent. Either way the server holds the message and the old path
	// delivers it; the computer's own start is cancelled.
	if (
		!created ||
		created.deviceId !== deviceId ||
		created.turn.state !== "running"
	)
		return {
			ok: false,
			code: "queued",
			message: "A turn is already running in this chat.",
		};
	return { ok: true, turn: created.turn, messageCount: created.messageCount };
}
