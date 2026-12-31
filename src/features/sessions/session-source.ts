import {
	type ComputerTurn,
	createComputerTurns,
} from "#/domain/computer-turns";
import { DEVICE_CONTENT_HOME_REFUSAL } from "#/domain/content-home";
import { desktopBridge } from "#/domain/desktop-bridge";
import { localChats } from "#/domain/local-first-active";
import type { IncomingAttachment } from "#/domain/message-attachment";
import {
	getCodexSession,
	getCodexSessionDelta,
	getOlderSessionItems,
	getQueuedMessages,
	getSessionItemDetail,
} from "./codex-session.fn";
import { suggestionsOn } from "./next-suggestion-client";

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

/** What this computer's store last said of each chat's turn (empty in a browser). */
const computerTurns = createComputerTurns();
/** Whether this computer runs a turn of the chat, by its own store; undefined when it has no say. */
export const computerTurn = (chatId: string | null | undefined) =>
	chatId && movedToCloud.has(chatId) ? undefined : computerTurns.of(chatId);

const serverReads = () => ({
	delta: (data: Input<"delta">) => getCodexSessionDelta({ data } as never),
	session: (data: Input<"session">) => getCodexSession({ data } as never),
	older: (data: Input<"older">) => getOlderSessionItems({ data } as never),
	detail: (data: Input<"detail">) => getSessionItemDetail({ data } as never),
	queued: (sessionId: string) => getQueuedMessages({ data: { sessionId } }),
});

/** One dynamic import for both sources (a second call site costs the entry its own preload list). */
const lazyModule = () => import("./local-session-source");

function localSource() {
	const bridge = localChats();
	if (!bridge) return null;
	source ??= lazyModule().then((module) =>
		module.createLocalSessionSource({
			bridge,
			server: serverReads() as never,
			onMoved: markMoved,
			computer: async () => desktopBridge()?.local?.status(),
			turns: computerTurns,
		}),
	);
	return source;
}

/**
 * A browser or phone reading a chat that lives on a computer (the server's
 * view says so: `contentHome`). Those chats are read live from the computer
 * and written as sealed messages (web-live-source.ts, loaded then and only
 * then). Not in the desktop app, which reads its own copy.
 */
const onComputer = new Set<string>();
/** Told when the page first learns that a chat lives on a computer (its helpers are read there then). */
const computerChatListeners = new Set<(chatId: string) => void>();
function markOnComputer(chatId: string) {
	if (onComputer.has(chatId)) return;
	onComputer.add(chatId);
	for (const listener of computerChatListeners) listener(chatId);
}
/** Calls `listener` with each chat the page learns lives on a computer; returns the unsubscribe. */
export function onComputerChat(listener: (chatId: string) => void) {
	computerChatListeners.add(listener);
	return () => {
		computerChatListeners.delete(listener);
	};
}
/** A local-only chat's computer, by chat id (learned from the computer's own list). */
const computerOfChat = new Map<string, string>();
let webSource: Promise<
	Awaited<ReturnType<typeof import("./local-session-source").createWebLive>>
> | null = null;
let webLoaded: { busy(chatId: string): boolean } | null = null;
function liveSource() {
	webSource ??= lazyModule()
		.then((module) =>
			module.createWebLive(serverReads() as never, {
				onMoved: (chatId) => void noteChatMovedToCloud(chatId),
			}),
		)
		.then((web) => {
			webLoaded = web;
			return web;
		});
	return webSource;
}
/**
 * Whether this page should keep reading a chat that lives on a computer: a
 * message it sent has not reached the computer yet, or a turn runs there. False
 * for any other chat and before the live source is loaded (no module is
 * loaded to answer).
 */
export function liveChatBusy(chatId: string | null | undefined) {
	return Boolean(chatId && onComputer.has(chatId) && webLoaded?.busy(chatId));
}
/**
 * A chat's helpers read live from the computer that holds it (a browser, for
 * a chat the server said lives on a computer). Null for any other chat, or
 * when the computer cannot say: the server's read then goes on.
 */
export async function readComputerHelpers(chatId: string | null | undefined) {
	if (!chatId || !onComputer.has(chatId) || desktopBridge()?.chats) return null;
	return (await liveSource()).helpers(chatId);
}
/**
 * True for the view of a chat the server rendered open that lives on a
 * computer, seen by a browser (the desktop reads its own store). The server's
 * first render holds no content for it and nothing reads it again, so the page
 * reads it once through `readSession`, which then takes the live road.
 */
export function needsLiveRead(view: {
	agentSessionId?: string | null;
	contentHome?: string;
}) {
	return (
		view.contentHome === "device" &&
		Boolean(view.agentSessionId) &&
		// The app's own bridge, not whether its store is open yet: that answer
		// arrives after the first render, and a desktop never reads live.
		!desktopBridge()?.chats
	);
}

type ReadKind = "delta" | "session" | "older" | "detail";
/**
 * One read: this computer's store (desktop), the live source (a browser, for a
 * chat the server said lives on a computer), or the server. The server's first
 * whole view of such a chat carries `contentHome`: the chat is then read live.
 */
function read<K extends ReadKind>(
	kind: K,
	data: Input<K>,
	server: () => Promise<Output<K>>,
): Promise<Output<K>> {
	type Reader = Record<ReadKind, (input: unknown) => Promise<Output<K>>>;
	const local = localSource() as Promise<Reader> | null;
	if (local) return local.then((reader) => reader[kind](data));
	const live = liveSource as unknown as () => Promise<
		Reader & { note(chat: string, view: unknown): void }
	>;
	const id = (data as { sessionId?: string }).sessionId;
	if (id && onComputer.has(id)) return live().then((web) => web[kind](data));
	return server().then((result) => {
		// Learned while the server was asked (the computer's list came): what the
		// server holds of such a chat is an empty record, never the chat.
		if (id && onComputer.has(id)) return live().then((web) => web[kind](data));
		// A whole delta holds the view; a session read is the view.
		const marked = ((result as { view?: unknown }).view ?? result) as {
			agentSessionId?: string;
			contentHome?: string;
		};
		if (marked.contentHome !== "device" || !marked.agentSessionId)
			return result;
		// The desktop app reads its own store: now, when that opened meanwhile,
		// else the page reads the chat again once it does.
		if (desktopBridge()?.chats) {
			const opened = localSource() as Promise<Reader> | null;
			return opened ? opened.then((reader) => reader[kind](data)) : result;
		}
		const chat = marked.agentSessionId;
		markOnComputer(chat);
		return live().then((web) => {
			web.note(chat, marked);
			return web[kind](data);
		});
	});
}

const reader =
	<K extends ReadKind>(kind: K, server: (options: never) => unknown) =>
	(options: { data: Input<K> }) =>
		read(kind, options.data, () => server(options as never) as never);
export const readSessionDelta = reader("delta", (o) => getCodexSessionDelta(o));
export const readSession = reader("session", (o) => getCodexSession(o));
export const readOlderSessionItems = reader("older", (o) =>
	getOlderSessionItems(o),
);
export const readSessionItemDetail = reader("detail", (o) =>
	getSessionItemDetail(o),
);

/** Shown when a chat that keeps its messages on this computer is sent on Claude Code after another model ran it. */
export const CLAUDE_CODE_DEVICE_CHAT_REFUSAL =
	"Claude Code cannot continue this chat yet. Pick another model, or start a new chat with Claude Code. Nothing was sent.";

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

/** Fired when this computer took a message: its list is read again at once. Where the chat runs did not change. */
export const LOCAL_MESSAGE_TAKEN = "ytimesy:local-message-taken";
/** Fired when a turn starts or ends on this computer: its chat list says since when the chat works. */
export const LOCAL_TURN_CHANGED = "ytimesy:local-turn-changed";
/** The last word heard of each chat's turn: progress says "running" many times a turn. */
const heardTurns = new Map<string, ComputerTurn>();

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
 * `{ accepted: true }`: the computer has the message, but the chat could not be
 * read after it. It is sent; the page reads the chat again.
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
	/** Fast mode, for a send that starts on this computer. */
	speed?: "fast" | undefined;
	attachments?: readonly IncomingAttachment[] | undefined;
	serverOnly?: string | undefined;
	/**
	 * The first message of a new chat on this computer (local-first phase 3): the
	 * app makes the chat and keeps its content here; the server gets a metadata
	 * row with an opaque folder id.
	 */
	newChat?: { projectId: string; folder: string } | undefined;
	/**
	 * The server send. It is handed the project this computer holds the chat
	 * under, when it knows one: the server refuses a chat named under another
	 * project, and the page may still show the project it was on before the
	 * chat joined its folder's project.
	 */
	viaServer: (held?: { projectId?: string }) => Promise<Server>;
}) {
	const { viaServer, serverOnly, newChat, ...send } = input;
	// A browser's send to a chat that lives on a computer goes sealed through the live source.
	const local = onComputer.has(send.chatId as string)
		? liveSource()
		: localSource();
	let declined: string | null = null;
	if (!local) declined = null;
	else if (!send.chatId && !newChat) declined = "no-chat";
	else if (serverOnly) declined = `page-server-only:${serverOnly}`;
	else {
		const answer = await (await local).send({
			...send,
			...(suggestionsOn() ? { suggest: true as const } : {}),
			chatId: send.chatId ?? crypto.randomUUID(),
			...(newChat ? { newChat } : {}),
		});
		if ("view" in answer || "accepted" in answer) {
			// A new chat has its title and project in the computer's list from now on.
			if (typeof window !== "undefined")
				window.dispatchEvent(new Event(LOCAL_MESSAGE_TAKEN));
			return "view" in answer ? answer.view : answer;
		}
		if ("refused" in answer) throw new Error(answer.refused);
		declined = answer.declined;
	}
	// A chat only this computer's store holds (the server has no record of it,
	// so no history there) is never sent the server's way: a send that could
	// not start here sends nothing.
	if (await heldOnlyHere(send.chatId)) {
		if (declined) console.info(`[local-send] declined: ${declined}`);
		throw new Error(
			"This chat could not be continued on this computer. Nothing was sent.",
		);
	}
	if (declined) console.info(`[local-send] declined: ${declined}`);
	// A send that goes the server's way still sets this chat's model here.
	await noteChatModel(send.chatId, send.modelId).catch(() => undefined);
	noteSentViaServer(send.chatId, send.messageId);
	const heldProject = await projectHeldHere(send.chatId);
	try {
		return await viaServer(
			heldProject ? { projectId: heldProject } : undefined,
		);
	} catch (error) {
		// The message reached no copy: the mark would decline every later send
		// here ("server-send-pending") until the page is loaded again.
		forgetServerSend(send.chatId, send.messageId);
		// This computer declined a Claude Code turn and the server takes no
		// message for a chat whose content stays here: say that, not the
		// server's line (it tells the person to send from the computer they are on).
		if (
			declined === "app-declined:claude-code" &&
			error instanceof Error &&
			error.message.includes(DEVICE_CONTENT_HOME_REFUSAL)
		)
			throw new Error(CLAUDE_CODE_DEVICE_CHAT_REFUSAL);
		throw error;
	}
}

/** The project this computer's store holds the chat under, if any. */
async function projectHeldHere(chatId: string | null | undefined) {
	if (!chatId) return undefined;
	const local = localSource();
	if (!local) return undefined;
	return (await local).projectOf(chatId).catch(() => undefined);
}

function forgetServerSend(
	chatId: string | null | undefined,
	messageId: string,
) {
	if (chatId)
		void localSource()?.then((read) =>
			read.forgetServerSend(chatId, messageId),
		);
}

/** Whether this computer's store holds the chat and the server has no record of it. */
async function heldOnlyHere(chatId: string | null | undefined) {
	if (!chatId) return false;
	const local = localSource();
	return local ? (await local).isLocalOnly(chatId) : false;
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

/**
 * Where a chat's side chat is: this computer's store for a chat it alone
 * holds, "computer" for one a browser reads from a computer, else null (the
 * server's).
 */
async function sideChatPlace(parentId: string) {
	if (onComputer.has(parentId)) return "computer" as const;
	const local = localSource();
	return local && (await heldOnlyHere(parentId)) ? await local : null;
}

/** The side chat of a chat the server has no record of; null: the server holds Main, ask it. */
export async function readSideChatHere(parentId: string) {
	const place = await sideChatPlace(parentId);
	if (place === "computer") return { sessionId: null, view: null };
	return place?.sideChat(parentId);
}

/** Sends to that side chat; null: the server holds Main, send there. */
export async function sendSideChatHere(
	input: Parameters<
		Awaited<NonNullable<ReturnType<typeof localSource>>>["sendSideChat"]
	>[0],
) {
	const place = await sideChatPlace(input.parentId);
	if (place === "computer")
		throw new Error("Open this chat in the ytimesy app to use its side chat.");
	return place?.sendSideChat(input);
}

/** The chat's last turns as this computer's own store holds them; null when it does not hold the chat whole. */
export async function readLocalChatPage(chatId: string) {
	const page = await localChats()
		?.page({ chatId })
		.catch(() => null);
	return page?.local ? page : null;
}

/**
 * Stop for a chat whose turn runs on this computer alone (local-only chats):
 * true when the app had such a turn and told it to stop. False for every other
 * chat, in an older app, or in a browser: the caller then stops it the server's way.
 */
export async function stopLocalOnlyTurn(chatId: string) {
	// A browser's chat on a local-only user's computer: the computer stops it (the server holds no turn).
	if (onComputer.has(chatId)) return (await liveSource()).stopLocalTurn(chatId);
	const local = localSource();
	return local ? (await local).stopLocalTurn(chatId) : false;
}

/**
 * Takes back a waiting message this computer keeps in its own queue (a chat
 * that runs here): "removed", "kept" (an older app cannot drop one) or
 * "not-here" (the server's queue holds it, a browser, or no local store): the
 * caller then removes it the server's way.
 */
export async function removeQueuedOnThisComputer(
	chatId: string,
	messageId: string,
) {
	const local = queueSource(chatId);
	return local
		? (await local).removeQueued(chatId, messageId)
		: ("not-here" as const);
}

/** Where a computer's queue for the chat is reached: the app's own, or the computer a browser reads the chat from. */
const queueSource = (chatId: string) =>
	onComputer.has(chatId) ? liveSource() : localSource();

/**
 * Send now or Edit on a waiting message a computer keeps in its own queue.
 * False: it is the server's (or already taken), and the caller asks there.
 */
export async function changeQueuedOnComputer(
	chatId: string | null | undefined,
	change: { act: "send" | "edit"; messageId: string; text?: string },
) {
	const local = chatId ? queueSource(chatId) : null;
	return local && chatId ? (await local).changeQueued(chatId, change) : false;
}

const readiedAt = new Map<string, number>();
/** Typing goes on: a CLI that waits is asked to stay at most this often. */
const READY_AGAIN_MS = 3_000;

/**
 * The person types in a chat that runs on this very computer: its Claude Code
 * starts now, so the message does not wait for it. Never for another computer's.
 */
export function readyOnComputer(
	chatId: string,
	picked: {
		readonly modelId: string;
		readonly variant?: string;
		readonly newIn?: string;
	},
) {
	const at = [chatId, picked.modelId, picked.variant, picked.newIn].join(" ");
	if (Date.now() - (readiedAt.get(at) ?? 0) < READY_AGAIN_MS) return;
	readiedAt.set(at, Date.now());
	void desktopBridge()
		?.chats?.ready?.({ chatId, ...picked })
		.catch(() => undefined);
}

/** The chat was put away, or goes elsewhere: nothing waits for its next message. */
export function endReadyOnComputer(chatId: string) {
	// Typed in again, it is asked for at once.
	for (const at of readiedAt.keys())
		if (at.startsWith(`${chatId} `)) readiedAt.delete(at);
	void desktopBridge()
		?.chats?.ready?.({ chatId, end: true })
		.catch(() => undefined);
}

/** Ends one command Claude Code left running in a chat on a computer (its row in the agents list). */
export async function stopCommandOnComputer(chatId: string, commandId: string) {
	const local = queueSource(chatId);
	return local ? (await local).stopCommand(chatId, commandId) : false;
}

/**
 * A browser learned from a computer's own list that a chat lives there (a
 * local-only user: the server has no record of it). The page then reads it
 * live from that computer, sends to it and stops it there. Not in the desktop
 * app, which reads its own store.
 */
export async function noteComputerChat(chatId: string, deviceId: string) {
	if (desktopBridge()?.chats) return;
	markOnComputer(chatId);
	movedToCloud.delete(chatId);
	const known = computerOfChat.get(chatId) === deviceId;
	computerOfChat.set(chatId, deviceId);
	// The computer answers sends for its own chat; nothing on the server says otherwise, so the page may send.
	try {
		(await liveSource()).noteComputer(chatId, deviceId, {
			canSend: true,
			sendBlockers: [],
		});
	} finally {
		// A place, and a chat, read before the page knew this (a reload opens the
		// chat before the computer's list arrives) were the server's: both are
		// read again, now that the reads go to the computer.
		if (!known && typeof window !== "undefined")
			window.dispatchEvent(
				new CustomEvent(COMPUTER_CHAT_NOTED, { detail: { chatId } }),
			);
	}
}

/** The chats this page saw move from a computer to the cloud. */
const movedToCloud = new Set<string>();
const moveListeners = new Set<() => void>();
export const chatMovedToCloud = (chatId: string) => movedToCloud.has(chatId);
/** Calls `listener` whenever the page learns that a chat moved; returns the unsubscribe. */
export function onChatMoved(listener: () => void) {
	moveListeners.add(listener);
	return () => {
		moveListeners.delete(listener);
	};
}
function markMoved(chatId: string) {
	if (movedToCloud.has(chatId)) return;
	movedToCloud.add(chatId);
	computerTurns.forget(chatId);
	for (const listener of moveListeners) listener();
}
/** The person moved the chat back to a computer: neither an earlier move nor a list read before now says where it is. */
export async function noteChatMovedToComputer(chatId: string) {
	const local = localSource();
	if (local) (await local).forgetList();
	if (!movedToCloud.delete(chatId)) return;
	for (const listener of moveListeners) listener();
}

/**
 * A chat of a computer is in the cloud now: the page keeps nothing that says
 * it runs on the computer. In the app that is the list of its chats (kept for
 * some seconds: read before the move, it named the chat as one that runs
 * here); in a browser, what it learned from the computer's own list. Resolves
 * once the next read of the chat's place sees the move.
 */
export async function noteChatMovedToCloud(chatId: string) {
	computerOfChat.delete(chatId);
	markMoved(chatId);
	if (onComputer.delete(chatId)) {
		(await liveSource()).forgetComputer(chatId);
		// Its place was the computer's: it is read again, from the server.
		window.dispatchEvent(
			new CustomEvent(COMPUTER_CHAT_NOTED, { detail: { chatId } }),
		);
	}
	const local = localSource();
	if (local) (await local).forgetList();
}

/** The computers this browser lists live (a local-only user's): a new chat there starts through the relay, never on the server. */
const liveComputers = new Set<string>();
export function noteLiveComputers(deviceIds: readonly string[]) {
	liveComputers.clear();
	if (desktopBridge()?.chats) return;
	for (const id of deviceIds) liveComputers.add(id);
}
export function isLiveComputer(deviceId: string | null | undefined) {
	return Boolean(deviceId && liveComputers.has(deviceId));
}

/**
 * Starts a new chat on a live computer, in a folder its own list named (the
 * opaque id the composer holds as the folder). The chat is then known by its
 * computer, so the first message goes there, sealed, and nothing is recorded
 * on the server.
 */
export async function startChatOnLiveComputer(input: {
	deviceId: string;
	projectId: string;
	folderId: string;
}) {
	const chatId = await (await liveSource()).startChat(input);
	markOnComputer(chatId);
	computerOfChat.set(chatId, input.deviceId);
	return chatId;
}

/** Fired when the page learns which computer holds a chat, or that none does any more (`detail.chatId`): its place is read again. */
export const COMPUTER_CHAT_NOTED = "ytimesy:computer-chat-noted";

/** The computer a local-only chat lives on, when the page learned it from that computer's list (else null). */
export function computerChatDeviceId(chatId: string | null | undefined) {
	return chatId ? (computerOfChat.get(chatId) ?? null) : null;
}

/** Archives a chat only this computer holds (it stays here, off the list), or brings it back; false when the app cannot. */
export async function archiveLocalChat(chatId: string, hidden: boolean) {
	const local = localSource();
	return local ? (await local).archive(chatId, hidden) : false;
}

/** Gives a chat held on this computer the person's own title; the saved title, or null when the app cannot or the title is empty. */
export async function renameLocalChat(chatId: string, title: string) {
	const local = localSource();
	return local ? (await local).rename(chatId, title) : null;
}

/**
 * The real folder of a chat on this computer for the opaque id the server
 * holds (the id is for the server only). The same value without the app's
 * store, or for a folder it does not know.
 */
export async function resolveLocalFolder(folder: string) {
	const local = localSource();
	return local ? (await local).resolveFolder(folder) : folder;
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

/**
 * The model chosen for a chat (a pick in its composer, or a send): kept with
 * this computer's copy of the chat, so the chat opens on its own model.
 */
export function noteChatModel(
	chatId: string | null | undefined,
	modelId: string,
) {
	if (!chatId || !modelId) return Promise.resolve();
	return (
		localSource()?.then((read) => read.noteChatModel(chatId, modelId)) ??
		Promise.resolve()
	);
}

/** The runner says a turn of the chat runs or ended here: the local source looks again for the chat. */
export function noteLocalTurn(chatId: string, turn: ComputerTurn) {
	computerTurns.heard(chatId, turn);
	const changed = heardTurns.get(chatId) !== turn;
	heardTurns.set(chatId, turn);
	void source?.then((read) => {
		read.noteLocalTurn(chatId);
		if (!changed) return;
		read.forgetList();
		if (typeof window !== "undefined")
			window.dispatchEvent(new Event(LOCAL_TURN_CHANGED));
	});
}
