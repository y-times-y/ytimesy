import { randomUUID } from "node:crypto";
import type { ModelMessage } from "ai";
import { isEnvironmentSetupPrompt } from "../../domain/environment-setup";
import {
	type LocalProvider,
	localRevision,
	parseLocalRouteId,
} from "../../domain/local-route";
import { findPastedSecrets } from "../../domain/pasted-secrets";
import { queuedUserItem, type SessionItem } from "../../domain/session-item";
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
	| "not-a-local-route"
	| "claude-code"
	| "empty"
	| "pasted-secrets"
	| "setup-prompt"
	| "history-too-large"
	| "no-local-copy"
	| "incomplete-copy"
	| "turn-running"
	| "route-changed";

export type LocalSendRequest = {
	readonly chatId: string;
	readonly text: string;
	/** The local route id (`local:<provider>:<model>`). */
	readonly modelId: string;
	readonly variant?: string;
	/** The turn id the page chose (so the answer, the relay events and the server agree). */
	readonly clientTurnId: string;
	/** The message's id (its transcript item and idempotency key); made here when absent. */
	readonly messageId?: string;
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
	/** The newest turn of the chat: its id, state and the model route it ran on. */
	lastTurn(chatId: string): {
		readonly state: string;
	} | null;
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

export type LocalSendDeps = {
	readonly client: Pick<DeviceEdgeClient, "startSend" | "startedSession">;
	readonly store: LocalSendStore;
	readonly userId: string;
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

/** Whether this send can start on the computer now: the local copy is whole and the server's own build is reproducible from it. */
function declined(
	deps: LocalSendDeps,
	request: LocalSendRequest,
): LocalSendDeclined | null {
	const route = parseLocalRouteId(request.modelId);
	if (!route) return "not-a-local-route";
	if (route.provider === "claude-code") return "claude-code";
	const text = request.text.trim();
	if (!text) return "empty";
	// What the server does to a message that the computer cannot reproduce:
	// secrets pasted in it are saved and replaced, and a project setup request
	// has its own start.
	if (findPastedSecrets(text).length) return "pasted-secrets";
	if (isEnvironmentSetupPrompt(text)) return "setup-prompt";
	const chat = deps.store.chat(request.chatId);
	if (!chat) return "no-local-copy";
	if (chat.incomplete) return "incomplete-copy";
	if (chat.state !== "idle") return "turn-running";
	const last = deps.store.lastTurn(request.chatId);
	// A turn that did not complete may leave unanswered tool calls, which the
	// server closes before the next send.
	if (!last || last.state !== "completed") return "no-local-copy";
	const messages = deps.store.messages(request.chatId);
	if (!messages?.length) return "no-local-copy";
	// The server continues the saved history only on the same model and login.
	const before = deps.lastRoute(request.chatId);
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

/** The turn's identity, whole before the server answers (what a claim would return for it). */
function identityFor(
	deps: LocalSendDeps,
	request: LocalSendRequest,
	leaseId: string,
): TurnBoxTurnIdentity {
	const route = parseLocalRouteId(request.modelId);
	const effort = apiReasoningEffort(request.variant);
	return {
		id: request.clientTurnId,
		session_id: request.chatId,
		user_id: deps.userId,
		connection_id: null,
		connection_revision: localRevision(route?.provider as LocalProvider),
		model_id: route?.modelId ?? "",
		lease_id: leaseId,
		settings: effort ? { reasoning: effort } : {},
		failover: null,
		run_attempts: 0,
	};
}

export async function startLocalSend(
	deps: LocalSendDeps,
	request: LocalSendRequest,
): Promise<LocalSendResult> {
	const reason = declined(deps, request);
	if (reason) return { started: false, reason };
	const now = deps.now ?? Date.now;
	const messageId = request.messageId ?? (deps.randomId ?? randomUUID)();
	const leaseId = (deps.randomId ?? randomUUID)();
	const startedAt = now();
	const item = queuedUserItem(request.text, messageId);
	if (!item) return { started: false, reason: "empty" };
	// The computer's start time is the message's (the server keeps it).
	const userItem = {
		...item,
		timing: { ...(item.timing ?? { startedAt }), startedAt },
	} as SessionItem;
	const previous = (deps.store.messages(request.chatId) ??
		[]) as ModelMessage[];
	// What the server's own send builds: the saved history, then the request
	// (nextTurnMessages, without attachments: a send with files goes the server's way).
	const messages: ModelMessage[] = [
		...previous,
		{ role: "user", content: item.text },
	];
	const identity = identityFor(deps, request, leaseId);
	const session = deps.client.startedSession(identity);
	session.seedHistory({ messages, items: [userItem] }, userItem.id, 0);
	session.portCache = deps.portCache?.(request.chatId, true) ?? null;

	const wait = deps.wait ?? sleep;
	let ended = false;
	const running = deps.run(session).then(
		() => undefined,
		() => undefined,
	);
	void running.then(() => {
		ended = true;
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
		deps.refused(refusal);
	};

	const deadline = now() + (deps.grantWaitMs ?? LOCAL_START_GRANT_WAIT_MS);
	const retry = deps.retryMs ?? LOCAL_START_RETRY_MS;
	/** Registers the send; repeats while the server cannot be reached, up to the bound. */
	const register = async () => {
		for (;;) {
			if (ended) return;
			try {
				const answer = await deps.client.startSend({
					chatId: request.chatId,
					turnId: request.clientTurnId,
					leaseId,
					startedAt,
					messageId,
					text: request.text,
					modelId: request.modelId,
					...(request.variant ? { variant: request.variant } : {}),
				});
				if (!answer.ok) {
					return finish({
						chatId: request.chatId,
						turnId: request.clientTurnId,
						code: answer.code,
						message: answer.message,
					});
				}
				session.grantArrived(answer.grant);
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
				if (now() + retry >= deadline) {
					return finish({
						chatId: request.chatId,
						turnId: request.clientTurnId,
						code: "offline",
						message: "ytimesy could not be reached. The message was not sent.",
					});
				}
				await wait(retry);
			}
		}
	};
	void register();
	return { started: true, turnId: request.clientTurnId, messageId };
}

export type { DeviceStartRefusal };
