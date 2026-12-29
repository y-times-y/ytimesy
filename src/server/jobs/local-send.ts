import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ModelMessage } from "ai";
import { isEnvironmentSetupPrompt } from "../../domain/environment-setup";
import type { OutboxEntry } from "../../domain/local-outgoing";
import {
	type LocalProvider,
	localRevision,
	parseLocalRouteId,
} from "../../domain/local-route";
import {
	AGENT_ATTACHMENT_DIRECTORY,
	declaredMediaType,
	type IncomingAttachment,
	incomingAttachments,
	type MessageAttachment,
	safeAttachmentName,
	withAttachmentNote,
} from "../../domain/message-attachment";
import { isPastedText, pastedTextFields } from "../../domain/pasted-text";
import {
	closeUnansweredToolCalls,
	providerNeutralHistory,
	UNANSWERED_TOOL_CALL,
} from "../../domain/runtime-handoff";
import {
	type MessageSender,
	queuedUserItem,
	type SessionItem,
} from "../../domain/session-item";
import { sideChatModelText } from "../../domain/side-chat";
import type {
	DeviceStartRefusal,
	TurnBoxTurnIdentity,
} from "../../domain/turn-box-protocol";
import { apiReasoningEffort } from "../adapters/api-reasoning-effort";
import {
	type DeviceEdgeClient,
	DeviceNotAuthorized,
	type TurnBoxTurnSession,
} from "./turn-box-client";

/**
 * A send from the desktop app to a chat that runs on this computer starts the
 * turn HERE at once and registers the same send with the server in parallel
 * (local-first phase 2; docs/design/local-first-chats.md section 3.4, path 1).
 *
 * - The computer chooses the turn id and the lease, builds the turn's first
 *   history from its own store (the chat's saved model messages plus the new
 *   message, exactly as the server's own send builds it), and runs the turn.
 * - The same send goes to the server (`DeviceEdgeClient.startSend`), which
 *   stores the message, creates the turn row with THAT id already running
 *   under that lease (so the claim path never hands it out again), checks the
 *   usual gates and answers with the per-turn grant.
 * - Until the grant arrives, every call to the server waits (the session's
 *   grant gate); the model call itself (the user's own login) does not. A few
 *   reads that do not change are served from what the chat's last turn asked
 *   (the port cache).
 * - A refusal, or no grant within the bound, cancels the local turn and rolls
 *   its copy back: the server never held the message, so the computer does
 *   not either (the server is the source of truth in this phase).
 */

/** How long the computer waits for the server's grant before it cancels its own turn. */
export const LOCAL_START_GRANT_WAIT_MS = 30_000;
/** How long a refused send waits for its local turn to stop before the rollback. */
export const LOCAL_START_STOP_WAIT_MS = 10_000;
/** A registration that failed to reach the server is repeated this often (the turn id makes a repeat harmless). */
export const LOCAL_START_RETRY_MS = 2_000;

/** Why a send did not start on this computer: the page then sends the old way (the server's). */
export type LocalSendDeclined =
	/** The local store is off, or the runner is stopped or refused. */
	| "off"
	/** The chat is in the cloud now: what this computer holds is a snapshot. */
	| "moved-to-cloud"
	| "not-a-local-route"
	| "claude-code"
	| "empty"
	| "setup-prompt"
	| "history-too-large"
	| "no-local-copy"
	| "incomplete-copy"
	| "turn-running"
	| "route-changed"
	/** Attached files over the limits the server also holds. */
	| "attachments-invalid"
	/** The files could not be written on this computer. */
	| "attachments-unwritable";

export type LocalSendRequest = {
	readonly chatId: string;
	readonly text: string;
	/** Who wrote it: every road names itself (undefined: queued before messages were marked). */
	readonly sentBy: MessageSender | undefined;
	/** The local route id (`local:<provider>:<model>`). */
	readonly modelId: string;
	readonly variant?: string;
	/** Fast mode, when the composer chose it. */
	readonly speed?: "fast";
	/** The page shows next message suggestions. */
	readonly suggest?: true;
	/** The turn id the page chose (so the answer, the relay events and the server agree). */
	readonly clientTurnId: string;
	/** The message's id (its transcript item and idempotency key); made here when absent. */
	readonly messageId?: string;
	/**
	 * Files attached to the message, as the composer encodes them. They become
	 * files on this computer; the server's registration carries the text only.
	 */
	readonly attachments?: readonly IncomingAttachment[];
	/**
	 * The first message of a chat the server does not know as one with a local
	 * copy: the computer opens the chat's metadata row with its project and the
	 * folder (a path on this computer; the server only ever gets an opaque id).
	 */
	readonly newChat?: LocalPlacement;
};

/** Where a new chat works; `sideOf`: it is the side chat of that chat, and works in its checkout. */
export type LocalPlacement = {
	readonly projectId: string;
	readonly folder: string;
	readonly sideOf?: string;
};

export type LocalSendResult =
	| {
			readonly started: true;
			readonly turnId: string;
			readonly messageId: string;
	  }
	| { readonly started: false; readonly reason: LocalSendDeclined };

/** What the local copy of a chat says (the store's reads, narrowed). */
export type LocalSendStore = {
	chat(chatId: string): {
		readonly state: string;
		readonly incomplete: boolean;
	} | null;
	/** The model messages of the chat, in order, from position 0 (null: none saved). */
	messages(chatId: string): readonly unknown[] | null;
	/** Whether the chat began as a coding agent's session on this computer and has no route yet. */
	imported?(chatId: string): boolean;
	/** Whether a turn already ran this chat with no record on the server (local-only chats). */
	localOnly?(chatId: string): boolean;
	/** The chat this one is the side chat of, if it is one. */
	sideOf?(chatId: string): string | null;
	/** A chat's transcript as it is now (Main's, for its side chat's snapshot). */
	items?(chatId: string): readonly SessionItem[];
	/** The newest turn of the chat: its id, state and the model route it ran on. */
	lastTurn(chatId: string): {
		readonly state: string;
	} | null;
	/** Whether the chat moved to the cloud (this copy is a snapshot nobody reads). */
	movedToCloud?(chatId: string): boolean;
	/**
	 * Writes a started send's message now, before the send is answered: the
	 * queue lets go of it then, and the turn's own first write comes later.
	 */
	receive?(
		session: TurnBoxTurnSession,
		history: {
			readonly items: readonly SessionItem[];
			readonly messages: readonly unknown[];
		},
	): void;
	/** Removes the turn's rows (the server never held the message). */
	discardTurn(chatId: string, turnId: string): void;
};

/** The route of a chat's last turn (known from a turn this launch ran). */
export type LocalRoute = {
	readonly modelId: string;
	readonly revision: string;
};

export type LocalSendRefusal = {
	readonly chatId: string;
	readonly turnId: string;
	readonly code: DeviceStartRefusal | "offline" | "not-authorized";
	readonly message: string;
};

/** What the outbox needs from the store. */
export type LocalOutbox = {
	outboxPut(entry: OutboxEntry): void;
	outboxRemove(turnId: string): void;
	outboxList(): OutboxEntry[];
};

/** How long a repeated registration waits at most (it backs off from `retryMs` to this). */
export const OUTBOX_RETRY_MAX_MS = 10_000;

export type LocalSendDeps = {
	readonly client: Pick<DeviceEdgeClient, "startSend" | "startedSession">;
	readonly store: LocalSendStore;
	/**
	 * Local-only chats (YTIMESY_LOCAL_ONLY, docs/design/local-only-chats.md):
	 * present, a send for a chat the server has no record of (a new chat, an
	 * imported session's first message, or a chat an earlier local-only turn
	 * ran) runs its whole turn here on a standalone session: no registration,
	 * grant, outbox, lease or history call to the server. A chat the server
	 * already holds a record of goes on as before.
	 */
	readonly localOnly?: {
		/**
		 * Whether the local-only mode is on (default: yes, when this is present).
		 * Off: the session still runs what only this computer holds (a chat a
		 * standalone turn ran; an imported session's first Claude Code message).
		 */
		readonly mode?: boolean;
		/** The turn's session. `placement` is a new chat's project and folder (a path on this computer). */
		readonly session: (
			identity: TurnBoxTurnIdentity,
			placement?: LocalPlacement,
		) => TurnBoxTurnSession;
	};
	/**
	 * Present: a send whose registration cannot reach the server is KEPT (the
	 * turn runs on, the message and turn are in the sealed outbox) and
	 * registered when the server returns, however long that takes. Absent: the
	 * send is cancelled after `grantWaitMs`.
	 */
	readonly outbox?: LocalOutbox;
	/** Where attached files are written (default: the agent's attachment directory). */
	readonly attachmentDirectory?: string;
	/**
	 * The started turn has ended (its run settled): the queue starts the chat's
	 * next message, also after a Stop.
	 */
	readonly ended?: (
		chatId: string,
		turnId: string,
		outcome?: {
			readonly stopped: boolean;
		},
	) => void;
	/** The registration's longest wait between two tries (default 10 s). */
	readonly retryMaxMs?: number;
	readonly userId: string;
	/**
	 * Local-first phase 3 (YTIMESY_LOCAL_FIRST): a chat's content stays on this
	 * computer. A send is registered without its text; a chat stored in the
	 * account (the server says so) keeps the registration with the text. The
	 * function makes the folder's opaque id from a path.
	 */
	readonly contentFree?: { readonly folderId: (path: string) => string };
	/** Runs the started session (runDeviceTurn): resolves when the turn ends. */
	readonly run: (session: TurnBoxTurnSession) => Promise<unknown>;
	/** What the chat's last turn ran on, from this launch (undefined: unknown, the send goes the server's way). */
	readonly lastRoute: (chatId: string) => LocalRoute | undefined;
	/** The turn's session got its route and cache: the hooks around it (store, relay) are in `run`. */
	readonly portCache?: (chatId: string, serve: boolean) => PortCacheLike;
	/** The send was refused or never granted: show it, the local turn is cancelled and rolled back. */
	readonly refused: (refusal: LocalSendRefusal) => void;
	/** The registration's grant arrived, with how many model messages the server holds. */
	readonly granted?: (info: {
		readonly chatId: string;
		readonly turnId: string;
		readonly serverMessages: number;
		readonly localMessages: number;
	}) => void;
	readonly now?: () => number;
	readonly wait?: (ms: number) => Promise<void>;
	readonly grantWaitMs?: number;
	readonly retryMs?: number;
	readonly randomId?: () => string;
};

export type PortCacheLike = {
	get(op: string, args: unknown): { readonly value: unknown } | undefined;
	set(op: string, args: unknown, value: unknown): void;
};

/**
 * Reads of the chat's server-side facts that do not change between two turns
 * (kept in memory only, never on disk), so a send does not wait for the grant
 * to ask them again. The project's secrets are the one that can: they live
 * for 60 seconds, and the live answer replaces them after every real call.
 */
const STATIC_PORTS: Readonly<Record<string, number>> = {
	sessionMetadata: 5 * 60_000,
	sessionAncestors: 5 * 60_000,
	importedSessions: 5 * 60_000,
	projectYMode: 5 * 60_000,
	devicePlacement: 5 * 60_000,
	deviceModels: 5 * 60_000,
	pluginSkillIndex: 5 * 60_000,
	harnessVariant: 5 * 60_000,
	isDevEvalUser: 5 * 60_000,
	replyRenderers: 60_000,
	projectSecretNames: 60_000,
	deviceProjectSecrets: 60_000,
	preparedCheckoutDirectory: 60_000,
	verificationBaseline: 5 * 60_000,
	mcpListing: 60_000,
	// An empty peer inbox is already trusted for 10 s by the turn's own loop.
	peerInboxRead: 10_000,
};

/**
 * How long a read is kept, by op and arguments (undefined: never). Memory is
 * the exception that is not static: only its `init` (the user's memory mode,
 * null when memory is off) is kept; recall depends on the request and always
 * asks the server.
 */
function ttlFor(op: string, args: unknown): number | undefined {
	if (op === "memory")
		return (args as { op?: string } | null)?.op === "init" ? 60_000 : undefined;
	return STATIC_PORTS[op];
}

export function createPortCache(now: () => number = Date.now) {
	const entries = new Map<string, { value: unknown; at: number }>();
	const key = (chatId: string, op: string, args: unknown) =>
		`${chatId}|${op}|${JSON.stringify(args ?? null)}`;
	/** A cache bound to one chat: `serve` false only records (a claimed turn warms it, never reads it). */
	return (chatId: string, serve: boolean): PortCacheLike => ({
		get(op, args) {
			const ttl = ttlFor(op, args);
			if (!serve || ttl === undefined) return undefined;
			const entry = entries.get(key(chatId, op, args));
			return entry && now() - entry.at <= ttl
				? { value: entry.value }
				: undefined;
		},
		set(op, args, value) {
			if (ttlFor(op, args) === undefined) return;
			entries.set(key(chatId, op, args), { value, at: now() });
		},
	});
}

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** What the server is told of a send: the whole message, or (content-free) only that it happened. */
export function registrationOf(
	entry: {
		readonly chatId: string;
		readonly turnId: string;
		readonly leaseId: string;
		readonly startedAt: number;
		readonly messageId: string;
		readonly text: string;
		readonly modelId: string;
		readonly variant?: string;
		readonly speed?: "fast";
		readonly newChat?: {
			readonly projectId: string;
			readonly folderId: string;
		};
	},
	contentFree: boolean,
) {
	const common = {
		chatId: entry.chatId,
		turnId: entry.turnId,
		leaseId: entry.leaseId,
		startedAt: entry.startedAt,
		messageId: entry.messageId,
		modelId: entry.modelId,
		...(entry.variant ? { variant: entry.variant } : {}),
	};
	return contentFree
		? {
				...common,
				contentFree: true as const,
				...(entry.newChat ? { newChat: entry.newChat } : {}),
			}
		: { ...common, text: entry.text };
}

/**
 * What in the request itself the computer cannot do the way the server does
 * (not the chat's state): the page sends such a message the server's way, even
 * behind a running turn.
 */
export function contentDecline(
	request: LocalSendRequest,
	/** A local-only send runs Claude Code on the computer too (there is no server queue to send it through). */
	options: { readonly claudeCode?: boolean } = {},
): LocalSendDeclined | null {
	const route = parseLocalRouteId(request.modelId);
	if (!route) return "not-a-local-route";
	if (route.provider === "claude-code" && !options.claudeCode)
		return "claude-code";
	const text = request.text.trim();
	if (!text) return "empty";
	// A key typed in the message is the person's own call: it sends like any
	// message and stays on this computer (the server neither saves nor sees it).
	// A project setup request has its own start.
	if (isEnvironmentSetupPrompt(text)) return "setup-prompt";
	if (
		request.attachments?.length &&
		!incomingAttachments.safeParse(request.attachments).success
	)
		return "attachments-invalid";
	return null;
}

/** The states of a chat's last turn a local send continues from. */
const CONTINUABLE_TURN_STATES: ReadonlySet<string> = new Set([
	"completed",
	"cancelled",
	"interrupted",
]);

/**
 * Whether this send runs as a local-only turn (no server record, no server
 * call): the mode is on and the chat is one the server holds nothing of. A
 * new chat, an imported session never continued here (its first message), and
 * a chat an earlier local-only turn ran. A chat the server already knows (it
 * was registered before) keeps its server turns.
 */
export function runsLocalOnly(
	deps: Pick<LocalSendDeps, "store" | "lastRoute"> & {
		readonly localOnly?: { readonly mode?: boolean } | undefined;
	},
	request: LocalSendRequest,
): boolean {
	if (!deps.localOnly) return false;
	// The standalone session is always there; the mode decides which sends use it.
	const modeOn = deps.localOnly.mode !== false;
	const chat = deps.store.chat(request.chatId);
	// A side chat's Main is held here alone, so it is too, whatever the mode.
	if (!chat)
		return Boolean(request.newChat && (modeOn || request.newChat.sideOf));
	// A chat a standalone turn already ran has no server record to go on with.
	if (deps.store.localOnly?.(request.chatId)) return true;
	// "Never continued here": the import writes a finished turn of its own, so the
	// last turn says nothing; the route memory does (an import leaves none).
	const firstOfImported =
		Boolean(deps.store.imported?.(request.chatId)) &&
		!deps.lastRoute(request.chatId);
	if (!firstOfImported) return false;
	// Without the mode, an imported session's first message still goes the way
	// it always went, except on Claude Code: that turn is run from the server's
	// queue, and an imported session has no server record to queue it under.
	return (
		modeOn || parseLocalRouteId(request.modelId)?.provider === "claude-code"
	);
}

/** Whether this send can start on the computer now: the local copy is whole and the server's own build is reproducible from it. */
/**
 * Whether no turn runs in the chat. The store marks a chat "failed" when its
 * last turn failed (endTurn): that turn is over, so the chat takes the next
 * message. Treating it as mid-turn queued every later message for good.
 */
export function chatSettled(state: string) {
	return state === "idle" || state === "failed";
}

export function localSendDeclined(
	deps: LocalSendDeps,
	request: LocalSendRequest,
): LocalSendDeclined | null {
	const alone = runsLocalOnly(deps, request);
	const content = contentDecline(request, { claudeCode: alone });
	if (content) return content;
	if (deps.store.movedToCloud?.(request.chatId)) return "moved-to-cloud";
	const route = parseLocalRouteId(request.modelId);
	if (!route) return "not-a-local-route";
	const chat = deps.store.chat(request.chatId);
	// The first message of a new chat on this computer has no local copy yet.
	if (!chat && request.newChat && (deps.contentFree || alone)) return null;
	if (!chat) return "no-local-copy";
	if (chat.incomplete) return "incomplete-copy";
	if (!chatSettled(chat.state)) return "turn-running";
	const last = deps.store.lastTurn(request.chatId);
	// A turn the person stopped or the app was killed in is continued like the
	// server continues it: its unanswered tool calls are closed (startLocalSend).
	// A failed one goes the server's way.
	// A chat brought in from a coding agent's session has no turn here yet and
	// has run on no route here: its history is the whole copy.
	const imported = !last && Boolean(deps.store.imported?.(request.chatId));
	// A local-only chat has no server to send a failed turn's chat through: it
	// continues from a failed turn too (its calls are closed like a stopped one's).
	const continuable = (state: string) =>
		CONTINUABLE_TURN_STATES.has(state) || (alone && state === "failed");
	if (!imported && (!last || !continuable(last.state))) return "no-local-copy";
	const messages = deps.store.messages(request.chatId);
	if (!messages?.length) return "no-local-copy";
	// The server continues the saved history only on the same model and login.
	// A local-only turn hands the history over to another model itself (the
	// provider-neutral history, startLocalSend); there is no server build to match.
	if (alone) return null;
	const before = deps.lastRoute(request.chatId);
	if (!before && deps.store.imported?.(request.chatId)) return null;
	if (
		!before ||
		before.modelId !== route.modelId ||
		before.revision !== localRevision(route.provider as LocalProvider)
	)
		return "route-changed";
	// The server refuses a history over its transport bound with its own message.
	if (JSON.stringify(messages).length > 7_000_000) return "history-too-large";
	return null;
}

/** The settings a local turn carries: the effort and the speed the composer chose. */
export function localTurnSettings(request: {
	readonly variant?: string | undefined;
	readonly speed?: "fast" | undefined;
	readonly suggest?: true | undefined;
}) {
	const effort = apiReasoningEffort(request.variant);
	return {
		...(effort ? { reasoning: effort } : {}),
		...(request.speed === "fast" ? { speed: "fast" as const } : {}),
		...(request.suggest ? { suggest: true as const } : {}),
	};
}

/** The turn's identity, whole before the server answers (what a claim would return for it). */
function identityFor(
	deps: LocalSendDeps,
	request: LocalSendRequest,
	leaseId: string,
): TurnBoxTurnIdentity {
	const route = parseLocalRouteId(request.modelId);
	return {
		id: request.clientTurnId,
		session_id: request.chatId,
		user_id: deps.userId,
		connection_id: null,
		connection_revision: localRevision(route?.provider as LocalProvider),
		model_id: route?.modelId ?? "",
		lease_id: leaseId,
		settings: localTurnSettings(request),
		failover: null,
		run_attempts: 0,
	};
}

/** The files of a send, written on this computer; the message's own record of them (no bytes). */
export function materializeAttachments(
	files: readonly (IncomingAttachment & { readonly id?: string })[],
	directory: string = AGENT_ATTACHMENT_DIRECTORY,
	randomId: () => string = randomUUID,
): MessageAttachment[] {
	return files.map((file) => {
		const id = file.id ?? randomId();
		const name = safeAttachmentName(file.name);
		const bytes = Buffer.from(file.base64, "base64");
		const folder = path.join(directory, id);
		fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
		fs.writeFileSync(path.join(folder, name), bytes, { mode: 0o600 });
		return {
			id,
			name,
			mediaType: declaredMediaType(file.mediaType),
			size: bytes.byteLength,
			...(isPastedText({ name, mediaType: file.mediaType })
				? pastedTextFields(bytes.toString("utf8"))
				: {}),
		};
	});
}

export async function startLocalSend(
	deps: LocalSendDeps,
	request: LocalSendRequest,
): Promise<LocalSendResult> {
	const reason = localSendDeclined(deps, request);
	if (reason) return { started: false, reason };
	const now = deps.now ?? Date.now;
	const messageId = request.messageId ?? (deps.randomId ?? randomUUID)();
	const leaseId = (deps.randomId ?? randomUUID)();
	const startedAt = now();
	let attachments: MessageAttachment[] | undefined;
	if (request.attachments?.length) {
		try {
			attachments = materializeAttachments(
				request.attachments,
				deps.attachmentDirectory ?? AGENT_ATTACHMENT_DIRECTORY,
				deps.randomId ?? randomUUID,
			);
		} catch {
			return { started: false, reason: "attachments-unwritable" };
		}
	}
	const item = queuedUserItem(
		request.text,
		messageId,
		undefined,
		attachments,
		request.sentBy,
	);
	if (!item) return { started: false, reason: "empty" };
	// The computer's start time is the message's (the server keeps it).
	const userItem = {
		...item,
		timing: { ...(item.timing ?? { startedAt }), startedAt },
	} as SessionItem;
	const alone = runsLocalOnly(deps, request);
	const lastState = deps.store.lastTurn(request.chatId)?.state;
	const saved = (deps.store.messages(request.chatId) ?? []) as ModelMessage[];
	// What the server does for a turn that did not complete: a call left
	// unanswered gets a stand-in result, so the history is well formed.
	const unanswered =
		lastState === "interrupted" || lastState === "failed"
			? UNANSWERED_TOOL_CALL.interrupted
			: UNANSWERED_TOOL_CALL.stopped;
	// A local-only turn does the hand-over to another model itself, as the
	// server's turn does (continuedTurnHistory): the same transport continues
	// natively, any other gets the provider-neutral history.
	const route = parseLocalRouteId(request.modelId);
	const before = alone ? deps.lastRoute(request.chatId) : undefined;
	const sameTransport = Boolean(
		before &&
			route &&
			before.modelId === route.modelId &&
			before.revision === localRevision(route.provider as LocalProvider),
	);
	const previous =
		alone && saved.length && !sameTransport
			? providerNeutralHistory(saved, unanswered)
			: lastState === "completed" || lastState === undefined
				? saved
				: closeUnansweredToolCalls(saved, unanswered);
	// What the server's own send builds: the saved history, then the request
	// (nextTurnMessages: the text with the note that names the attached files).
	const asked = withAttachmentNote(item.text, attachments);
	// A side chat's model also reads Main as it is now; the person's words alone are shown.
	const sideOf =
		request.newChat?.sideOf ?? deps.store.sideOf?.(request.chatId) ?? null;
	const messages: ModelMessage[] = [
		...previous,
		{
			role: "user",
			content: sideOf
				? sideChatModelText(asked, deps.store.items?.(sideOf) ?? [])
				: asked,
		},
	];
	if (alone && deps.localOnly) {
		// A local-only turn: its session is the computer's own and nothing is
		// registered anywhere. It runs now; its end starts the chat's next message.
		const identity = identityFor(deps, request, leaseId);
		const standalone = deps.localOnly.session(identity, request.newChat);
		standalone.seedHistory({ messages, items: [userItem] }, userItem.id, 0);
		deps.store.receive?.(standalone, { messages, items: [userItem] });
		void deps
			.run(standalone)
			.then(
				() => undefined,
				() => undefined,
			)
			.then(() =>
				deps.ended?.(request.chatId, request.clientTurnId, {
					stopped: standalone.wasStopped(),
				}),
			);
		return { started: true, turnId: request.clientTurnId, messageId };
	}
	const newChat =
		deps.contentFree && request.newChat
			? {
					projectId: request.newChat.projectId,
					folderId: deps.contentFree.folderId(request.newChat.folder),
				}
			: undefined;
	const identity = identityFor(deps, request, leaseId);
	const session = deps.client.startedSession(identity);
	session.seedHistory({ messages, items: [userItem] }, userItem.id, 0);
	session.portCache = deps.portCache?.(request.chatId, true) ?? null;
	if (deps.contentFree) session.expectContentFree();

	// The send is kept (sealed) until the server answers it: the turn runs on
	// while the server is out of reach, and a restart still registers it.
	let kept = false;
	if (deps.outbox) {
		try {
			deps.outbox.outboxPut({
				chatId: request.chatId,
				turnId: request.clientTurnId,
				leaseId,
				messageId,
				startedAt,
				text: request.text,
				modelId: request.modelId,
				...(request.variant ? { variant: request.variant } : {}),
				...(request.speed ? { speed: request.speed } : {}),
				...(deps.contentFree ? { contentFree: true } : {}),
				...(newChat ? { newChat } : {}),
			});
			kept = true;
		} catch {
			// Without the keep the send takes the bound below.
		}
	}
	const forget = () => {
		if (!kept) return;
		try {
			deps.outbox?.outboxRemove(request.clientTurnId);
		} catch {
			// The next resume finds the entry registered (the turn id makes it harmless).
		}
	};

	deps.store.receive?.(session, { messages, items: [userItem] });
	const wait = deps.wait ?? sleep;
	let ended = false;
	const running = deps.run(session).then(
		() => undefined,
		() => undefined,
	);
	void running.then(() => {
		ended = true;
		deps.ended?.(request.chatId, request.clientTurnId, {
			stopped: session.wasStopped(),
		});
	});
	/**
	 * The server will not have this turn: stop the local one, wait until it has
	 * stopped writing, take its rows out of the local copy (the server never
	 * held the message), then say why.
	 */
	const finish = async (refusal: LocalSendRefusal) => {
		session.grantRefused(new Error(refusal.message));
		session.cancelNow();
		await Promise.race([running, wait(LOCAL_START_STOP_WAIT_MS)]);
		try {
			deps.store.discardTurn(request.chatId, request.clientTurnId);
		} catch {
			// The copy stays; the next full write of the chat replaces it.
		}
		forget();
		deps.refused(refusal);
	};

	const deadline = now() + (deps.grantWaitMs ?? LOCAL_START_GRANT_WAIT_MS);
	const retry = deps.retryMs ?? LOCAL_START_RETRY_MS;
	const retryMax = deps.retryMaxMs ?? OUTBOX_RETRY_MAX_MS;
	/**
	 * Registers the send. Repeats while the server cannot be reached: up to the
	 * bound without an outbox; with one, for as long as it takes (backing off).
	 */
	const register = async () => {
		let free = Boolean(deps.contentFree);
		let pause = retry;
		for (;;) {
			// A turn that ended before the server answered still registers when it is kept.
			if (ended && !kept) return;
			try {
				const entry = {
					chatId: request.chatId,
					turnId: request.clientTurnId,
					leaseId,
					startedAt,
					messageId,
					text: request.text,
					modelId: request.modelId,
					...(request.variant ? { variant: request.variant } : {}),
					...(request.speed ? { speed: request.speed } : {}),
					...(newChat ? { newChat } : {}),
				};
				let answer = await deps.client.startSend(registrationOf(entry, free));
				// A chat stored in the account keeps the registration with the text.
				if (!answer.ok && answer.code === "account-chat" && free) {
					free = false;
					answer = await deps.client.startSend(registrationOf(entry, false));
				}
				if (!answer.ok) {
					return finish({
						chatId: request.chatId,
						turnId: request.clientTurnId,
						code: answer.code,
						message: answer.message,
					});
				}
				session.grantArrived(answer.grant, answer.contentHome);
				forget();
				deps.granted?.({
					chatId: request.chatId,
					turnId: request.clientTurnId,
					serverMessages: answer.messageCount,
					localMessages: messages.length,
				});
				return;
			} catch (error) {
				if (error instanceof DeviceNotAuthorized) {
					return finish({
						chatId: request.chatId,
						turnId: request.clientTurnId,
						code: "not-authorized",
						message: error.message,
					});
				}
				if (!kept && now() + retry >= deadline) {
					return finish({
						chatId: request.chatId,
						turnId: request.clientTurnId,
						code: "offline",
						message: "ytimesy could not be reached. The message was not sent.",
					});
				}
				await wait(pause);
				if (kept) pause = Math.min(pause * 2, retryMax);
			}
		}
	};
	void register();
	return { started: true, turnId: request.clientTurnId, messageId };
}

/**
 * A restart's look at the outbox: every unregistered send whose turn this
 * process does not run (`live`) is registered now. An answer that the server
 * holds it clears the entry (the turn is running there under a lease nobody
 * renews, so the server's requeue gives the same turn back to this computer,
 * which writes it again from the same message id); a refusal rolls the local
 * copy back and says why; an unreachable server leaves the entry for the next
 * pass. Safe to repeat: the turn id makes a second registration harmless.
 */
export async function resumeOutbox(deps: {
	readonly client: Pick<DeviceEdgeClient, "startSend">;
	readonly store: Pick<LocalSendStore, "discardTurn">;
	readonly outbox: LocalOutbox;
	readonly live: ReadonlySet<string>;
	readonly refused: (refusal: LocalSendRefusal) => void;
}) {
	let registered = 0;
	let refused = 0;
	let waiting = 0;
	for (const entry of deps.outbox.outboxList()) {
		if (deps.live.has(entry.turnId)) continue;
		// Only waits to be settled as interrupted (local-settle.ts): registered already.
		if (entry.registered) continue;
		let answer: Awaited<ReturnType<typeof deps.client.startSend>>;
		try {
			answer = await deps.client.startSend(
				registrationOf(entry, entry.contentFree === true),
			);
			if (!answer.ok && answer.code === "account-chat" && entry.contentFree)
				answer = await deps.client.startSend(registrationOf(entry, false));
		} catch {
			waiting++;
			continue;
		}
		if (answer.ok) {
			// An interrupted turn is kept: it is settled with the server next.
			if (entry.interrupted)
				deps.outbox.outboxPut({ ...entry, registered: true });
			else deps.outbox.outboxRemove(entry.turnId);
			registered++;
			continue;
		}
		try {
			deps.store.discardTurn(entry.chatId, entry.turnId);
		} catch {
			// The copy stays; the next full write of the chat replaces it.
		}
		deps.outbox.outboxRemove(entry.turnId);
		refused++;
		deps.refused({
			chatId: entry.chatId,
			turnId: entry.turnId,
			code: answer.code,
			message: answer.message,
		});
	}
	return { registered, refused, waiting };
}

export type { DeviceStartRefusal };
