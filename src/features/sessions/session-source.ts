import { desktopBridge } from "#/domain/desktop-bridge";
import type { IncomingAttachment } from "#/domain/message-attachment";
import {
	getCodexSession,
	getCodexSessionDelta,
	getOlderSessionItems,
	getQueuedMessages,
	getSessionItemDetail,
} from "./codex-session.fn";

/**
 * The one seam where the page picks where a chat's transcript is read from
 * (docs/design/local-first-chats.md, phase 2). These stand where the page
 * called the server functions: same call, same answer. In a browser, and in
 * the desktop app without YTIMESY_LOCAL_FIRST, `ytimesyDesktop.chats` does
 * not exist and each one is the server function itself. With it, a chat that
 * runs on this computer and is held whole there is read from the local store
 * (local-session-source.ts, loaded then and only then); anything else, and
 * any failure, is the server read.
 */

type Local = import("./local-session-source").LocalSessionSource;
type Input<Method extends keyof Local> = Parameters<Local[Method]>[0];
type Output<Method extends keyof Local> = Awaited<ReturnType<Local[Method]>>;

let source: Promise<
	import("./local-session-source").LocalSessionSource
> | null = null;

function localSource() {
	const bridge = desktopBridge()?.chats;
	if (!bridge) return null;
	source ??= import("./local-session-source").then((module) =>
		module.createLocalSessionSource({
			bridge,
			server: {
				delta: (data) => getCodexSessionDelta({ data } as never),
				session: (data) => getCodexSession({ data } as never),
				older: (data) => getOlderSessionItems({ data } as never),
				detail: (data) => getSessionItemDetail({ data } as never),
				queued: (sessionId) => getQueuedMessages({ data: { sessionId } }),
			},
		}),
	);
	return source;
}

export function readSessionDelta(options: {
	data: Input<"delta">;
}): Promise<Output<"delta">> {
	const local = localSource();
	return local
		? local.then((read) => read.delta(options.data))
		: (getCodexSessionDelta(options as never) as Promise<Output<"delta">>);
}

export function readSession(options: {
	data: Input<"session">;
}): Promise<Output<"session">> {
	const local = localSource();
	return local
		? local.then((read) => read.session(options.data))
		: (getCodexSession(options as never) as Promise<Output<"session">>);
}

export function readOlderSessionItems(options: {
	data: Input<"older">;
}): Promise<Output<"older">> {
	const local = localSource();
	return local
		? local.then((read) => read.older(options.data))
		: (getOlderSessionItems(options as never) as Promise<Output<"older">>);
}

export function readSessionItemDetail(options: {
	data: Input<"detail">;
}): Promise<Output<"detail">> {
	const local = localSource();
	return local
		? local.then((read) => read.detail(options.data))
		: (getSessionItemDetail(options as never) as Promise<Output<"detail">>);
}

/** What only the server can do in a send (a name for the decline log), or undefined for a plain one. */
export function serverOnlySendReason(pending: {
	attachments?: readonly unknown[] | undefined;
	heldForSetup?: boolean | undefined;
	approvesPlan?: boolean | undefined;
	continueOn?: unknown;
	environmentSetup?: boolean | undefined;
	alternateContext?: boolean | undefined;
}) {
	// Files go to the computer with the message (it keeps them; local-queue.ts).
	if (pending.heldForSetup) return "held-for-setup";
	if (pending.approvesPlan) return "approves-plan";
	if (pending.continueOn) return "continue-on";
	if (pending.environmentSetup) return "environment-setup";
	// `false` is the standard window every plain send names; only a chosen
	// alternate window is the server's.
	if (pending.alternateContext === true) return "alternate-context";
	return undefined;
}

/**
 * What a desktop send does: start the turn on this computer when the chat is
 * held whole here and the app takes it (`chats.send`), else send through the
 * server (`viaServer`) with the same message id. This function owns the order:
 * the chat is marked as sent through the server only once the local start has
 * declined (the mark pins the chat's reads to the server until the local copy
 * holds the message, so marking first would decline the very send it
 * precedes). Why a send goes the server's way is logged, content-free (a name,
 * never an id or text): `[local-send] declined: <reason>`.
 *
 * `serverOnly` is a name for what only the server can do (attachments, a held
 * setup, a plan approval, ...): the app is not asked at all.
 */
export async function sendOnThisComputerOrServer<Server>(input: {
	chatId: string | null | undefined;
	projectId: string | undefined;
	harnessId: string;
	text: string;
	modelId: string;
	messageId: string;
	variant?: string | undefined;
	attachments?: readonly IncomingAttachment[] | undefined;
	serverOnly?: string | undefined;
	/**
	 * The first message of a new chat on this computer (local-first phase 3): the
	 * app makes the chat and keeps its content here; the server gets a metadata
	 * row with an opaque folder id.
	 */
	newChat?: { projectId: string; folder: string } | undefined;
	viaServer: () => Promise<Server>;
}) {
	const { viaServer, serverOnly, newChat, ...send } = input;
	const local = localSource();
	let declined: string | null = null;
	if (!local) declined = null;
	else if (!send.chatId && !newChat) declined = "no-chat";
	else if (serverOnly) declined = `page-server-only:${serverOnly}`;
	else {
		const answer = await (await local).send({
			...send,
			chatId: send.chatId ?? crypto.randomUUID(),
			...(!send.chatId && newChat ? { newChat } : {}),
		});
		if ("view" in answer) return answer.view;
		declined = answer.declined;
	}
	if (declined) console.info(`[local-send] declined: ${declined}`);
	noteSentViaServer(send.chatId, send.messageId);
	return viaServer();
}

/** The page sent a message through the server (not started on this computer). */
function noteSentViaServer(
	chatId: string | null | undefined,
	messageId: string,
) {
	if (chatId)
		void localSource()?.then((read) => read.noteServerSend(chatId, messageId));
}

/**
 * This computer's chats for the sidebar's list, or null without
 * `ytimesyDesktop.chats` (and until the first read: the first paint is the
 * server's).
 */
export async function readLocalChatEntries() {
	const local = localSource();
	return local ? (await local).entries() : null;
}

/** The page saw the server list these chats under the project: the store keeps it. */
export function noteLocalChatProjects(
	projectId: string,
	chatIds: readonly string[],
) {
	const local = localSource();
	if (!local) return;
	void local.then(async (read) => {
		for (const chatId of chatIds) await read.noteProject(chatId, projectId);
	});
}

/** A turn started on this computer: the local source looks again for the chat. */
export function noteLocalTurnStarted(chatId: string) {
	void source?.then((read) => read.noteLocalTurn(chatId));
}
