import { desktopBridge } from "#/domain/desktop-bridge";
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

/**
 * Starts a send on this computer (the app's `chats.send`) and answers the
 * chat's local view, or null: not a chat the store holds, an eligible-only
 * send ("plain") it declined, or no bridge. Null means: send through the server.
 */
export async function startSendOnThisComputer(input: {
	chatId: string | null | undefined;
	projectId: string | undefined;
	harnessId: string;
	text: string;
	modelId: string;
	messageId: string;
	variant?: string | undefined;
	plain: boolean;
}) {
	const local = localSource();
	if (!local || !input.chatId || !input.plain) return null;
	return (await local).send({ ...input, chatId: input.chatId });
}

/** The page sent a message through the server (not started on this computer). */
export function noteSentViaServer(
	chatId: string | null | undefined,
	messageId: string,
) {
	if (chatId)
		void localSource()?.then((read) => read.noteServerSend(chatId, messageId));
}

/**
 * This computer's titles for its chats (the sidebar shows one where the server
 * holds a neutral label). Null without `ytimesyDesktop.chats`, and until the
 * first read: the first paint is always the server's.
 */
export async function readLocalChatTitles() {
	const local = localSource();
	return local ? (await local).titles() : null;
}

/** A turn started on this computer: the local source looks again for the chat. */
export function noteLocalTurnStarted(chatId: string) {
	void source?.then((read) => read.noteLocalTurn(chatId));
}
