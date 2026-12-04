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
	| {
			readonly ok: true;
			readonly turn: ApiTurn;
			readonly messageCount: number;
			/** `device`: the server stored no content for this chat (local-first phase 3). */
			readonly contentHome?: "device";
	  }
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
	/**
	 * Local-first phase 3 (YTIMESY_LOCAL_FIRST): a chat whose content stays on
	 * the computer. Absent: content-free registrations are refused.
	 */
	readonly contentFree?: {
		/** Whether the user is on the rollout. */
		enabled(userId: string): boolean;
		/** A new chat for the computer's first message: a metadata row placed on it. */
		openChat(input: {
			readonly userId: string;
			readonly deviceId: string;
			readonly projectId: string;
			readonly chatId: string;
			readonly folderId: string;
		}): Promise<void>;
		/** The turn's state row and nothing else. */
		register(input: {
			readonly userId: string;
			readonly deviceId: string;
			readonly request: DeviceStartRequest;
		}): Promise<
			| { readonly ok: true }
			| {
					readonly ok: false;
					readonly code: DeviceStartRefusal;
					readonly message: string;
			  }
		>;
	};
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
				...(request.contentFree ? { contentHome: "device" as const } : {}),
			};
		return {
			ok: false,
			code: "duplicate",
			message: "This message was already sent.",
		};
	}
	if (request.contentFree) return startContentFree(input, ports);
	if (!request.text)
		return { ok: false, code: "refused", message: "The message is missing." };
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

/**
 * A content-free registration (local-first phase 3): the server opens the
 * chat's metadata row when the computer names a new chat, then records the
 * turn's state. It never receives the message and stores no content.
 */
async function startContentFree(
	input: {
		readonly userId: string;
		readonly deviceId: string;
		readonly request: DeviceStartRequest;
	},
	ports: DeviceStartPorts,
): Promise<DeviceStartOutcome> {
	const { userId, deviceId, request } = input;
	const free = ports.contentFree;
	// Not on the rollout (or an older server): the chat's content stays in the
	// account, and the computer registers the send with its text as before.
	if (!free?.enabled(userId))
		return {
			ok: false,
			code: "account-chat",
			message: "Local-first chats are not enabled for your account yet.",
		};
	try {
		await ports.rate(userId);
		// A new chat's first message: the chat the app opened ahead of it is placed
		// on this computer by the registration; one that does not exist yet (the
		// computer made its id) gets its metadata row here.
		if (request.newChat && !(await ports.chat(userId, request.chatId)))
			await free.openChat({
				userId,
				deviceId,
				projectId: request.newChat.projectId,
				chatId: request.chatId,
				folderId: request.newChat.folderId,
			});
		const registered = await free.register({ userId, deviceId, request });
		if (!registered.ok) return registered;
	} catch (error) {
		return {
			ok: false,
			code: "refused",
			message: error instanceof Error ? error.message : "The send failed.",
		};
	}
	const created = await ports.readTurn(userId, request.turnId);
	if (!created || created.deviceId !== deviceId)
		return {
			ok: false,
			code: "refused",
			message: "The turn could not be registered.",
		};
	return {
		ok: true,
		turn: created.turn,
		messageCount: 0,
		contentHome: "device",
	};
}
