import { heldRunsHere } from "#/domain/chat-place-toggle";
import { isInternalChildTaskMessage } from "#/domain/child-task-activity";
import type { ComputerTurns } from "#/domain/computer-turns";
import type {
	LocalChatSendInput,
	LocalChatsReadBridge,
	LocalChatsState,
} from "#/domain/desktop-bridge";
import { capabilityModels } from "#/domain/local-capabilities";
import {
	isLocalProjectId,
	type LocalChatListEntry,
	type LocalChatPage,
	type LocalViewFields,
} from "#/domain/local-chat-reads";
import {
	isLocalCliProvider,
	isLocalSignInProvider,
	parseLocalRouteId,
} from "#/domain/local-route";
import type {
	SessionReadDelta,
	SessionReadFull,
	SessionViewFields,
} from "#/domain/session-delta";
import type { UserMessageItem } from "#/domain/session-item";
import { localSideChatId } from "#/domain/side-chat";
import type { TranscriptPage } from "#/domain/transcript-page";
import type { PublicCodexSession } from "#/server/services/codex-workspace-session";

/**
 * The desktop page's data source for a chat that runs on this computer
 * (docs/design/local-first-chats.md, phase 2): its page, deltas, older pages
 * and whole items come from the encrypted store through
 * `ytimesyDesktop.chats`, in the shapes the server's reads have, so the
 * delta reader and the components are unchanged. Loaded only in the desktop
 * app (session-source.ts), after the bridge says it has `chats`.
 *
 * A chat is read locally only when the list says this computer holds all of
 * it. Any miss, any error, falls back to the server read, which is what
 * happens without this file. A token from one source is never given to the
 * other: after a switch the next read is a whole one.
 */

type SessionRead = {
	projectId?: string | undefined;
	sessionId?: string | undefined;
	harnessId?: string | undefined;
	createNew?: boolean | undefined;
	userMessageId?: string | undefined;
};
type DeltaInput = SessionRead & {
	since?: { rev: number; count: number } | undefined;
	fields?: boolean | undefined;
};
type OlderInput = { projectId: string; sessionId: string; before: string };
type DetailInput = { sessionId: string; itemId: string };

/** The server reads this source falls back to, and asks for the queue (a send waiting behind a running turn). */
export type ServerReads = {
	delta(
		input: DeltaInput,
	): Promise<SessionReadDelta | SessionReadFull<PublicCodexSession>>;
	session(input: SessionRead): Promise<PublicCodexSession>;
	older(input: OlderInput): Promise<TranscriptPage & { found: boolean }>;
	detail(input: DetailInput): Promise<string | null>;
	queued(sessionId: string): Promise<readonly UserMessageItem[]>;
};

/**
 * session-delta.ts's SESSION_VIEW_FIELD_KEYS, copied: a value import here would
 * make that module shared with the lazy chunk and move it out of the route's
 * chunk (the first-load budget). A test keeps the two equal.
 */
export const VIEW_FIELD_KEYS = [
	"snapshotAvailable",
	"connection",
	"models",
	"blockedListedModelIds",
	"canSend",
	"sendBlockers",
] as const;

/** How long the list of local chats is trusted before it is read again. */
export const LOCAL_LIST_TTL_MS = 3_000;
/** How long a send waits for a restarting runner to list its chats. */
const LIST_WAIT_MS = 8_000;
/** An app from before side chats ran here. */
const SIDE_CHAT_NEEDS_UPDATE =
	"Side chats beside a chat on this computer need the next version of the ytimesy app.";

/** The view fields the page keeps with the local copy (what a delta cannot carry). */
const REMEMBERED = [
	...VIEW_FIELD_KEYS,
	"workspaceId",
	"listedModelId",
	"usage",
] as const;

/**
 * Whether the local copy holds what the server said about the chat (its send
 * permission among it). A copy that only has the chat's model on record (saved
 * here at a send) is not described yet: it is read whole, and the server is
 * still asked once.
 */
function describedByServer(fields: unknown): boolean {
	return (
		Boolean(fields) &&
		typeof fields === "object" &&
		"canSend" in (fields as object)
	);
}

/**
 * The computer that holds the chat is off (a browser's live read,
 * web-live-source.ts). The server has no record of such a chat: its view
 * would blank the open chat's model and place, and the next message would go
 * as a new chat (which the computer refuses when it takes none from other
 * devices). The read fails instead, and the page keeps the view it shows.
 */
function computerOff(error: unknown) {
	return (
		typeof error === "object" &&
		error !== null &&
		(error as { code?: unknown }).code === "computer-off"
	);
}

/**
 * The server's answer after this computer's copy could not be read. A server
 * with no record of the chat answers with an empty view that names none, and
 * one that only keeps a record of it (its words are on the computer:
 * `contentHome`) with an empty view that does: both are a failed read, never
 * an empty chat.
 */
function serverHasIt<Answer>(
	answer: Answer,
	view: Pick<PublicCodexSession, "agentSessionId" | "contentHome"> | null,
	failure: unknown,
): Answer {
	if (view && (!view.agentSessionId || view.contentHome === "device"))
		throw failure;
	return answer;
}

/** Failures after which the computer may still have taken the send: the way back broke, not the send. */
const LOST_ANSWERS = new Set([
	"unavailable",
	"slow-computer",
	"idle",
	"device-disconnected",
	"cancelled",
	"internal",
]);
function answerWasLost(error: unknown) {
	const code = (error as { code?: unknown } | null)?.code;
	return code === undefined || LOST_ANSWERS.has(String(code));
}

function rememberedFields(view: Partial<PublicCodexSession>): LocalViewFields {
	const out: Record<string, unknown> = {};
	for (const key of REMEMBERED)
		if (view[key as keyof PublicCodexSession] !== undefined)
			out[key] = view[key as keyof PublicCodexSession];
	// A read that names no model never erases the model the copy holds (the
	// model of its last send or pick here): the chat then opened on none, and
	// the composer took another chat's model.
	if (!out.listedModelId) delete out.listedModelId;
	return out;
}

/**
 * What the copy holds about a chat that runs on this computer, without a model
 * that is not this computer's. The server's row for such a chat can name a
 * cloud model (the empty chat it made for the composer takes the project's):
 * kept as the chat's own, it replaced the model the person picked, nothing
 * here offers it, and the chat took no more messages. A copy that already
 * holds one is read as naming no model, set at no time, so a pick stands.
 */
function ownModelOnly<Fields extends object>(fields: Fields): Fields {
	const named = (fields as { listedModelId?: string }).listedModelId;
	if (!named || parseLocalRouteId(named)) return fields;
	const out = { ...fields } as Fields & {
		listedModelId?: string;
		listedModelAt?: number;
	};
	delete out.listedModelId;
	delete out.listedModelAt;
	return out;
}

/** The list's row of such a chat: the same rule. */
function rowOwnModel(chat: LocalChatListEntry): LocalChatListEntry {
	if (!chat.model || chat.movedToCloud || parseLocalRouteId(chat.model))
		return chat;
	const { model: _cloud, ...row } = chat;
	return row;
}

/** The bridge, telling `turns` what the store says of each chat's turn with every read of it. */
function heardBridge(
	bridge: LocalChatsReadBridge,
	turns: ComputerTurns,
): LocalChatsReadBridge {
	const word = (status: string) =>
		status === "running" ? ("running" as const) : ("ended" as const);
	return {
		...bridge,
		async list() {
			const at = turns.ask();
			const result = await bridge.list();
			if (result.available)
				turns.listed(
					new Map(
						result.chats
							.filter((chat) => chat.complete && !chat.movedToCloud)
							.map((chat) => [chat.id, word(chat.state)]),
					),
					at,
				);
			else turns.gone();
			return result;
		},
		async page(input) {
			const at = turns.ask();
			const page = await bridge.page(input);
			if (page.local) turns.heard(input.chatId, word(page.turnStatus), at);
			else if (page.reason === "moved") turns.forget(input.chatId);
			return page;
		},
		async since(input) {
			const at = turns.ask();
			const since = await bridge.since(input);
			if (since.local) turns.heard(input.chatId, word(since.turnStatus), at);
			else if (since.reason === "moved") turns.forget(input.chatId);
			return since;
		},
	};
}

export function createLocalSessionSource(options: {
	readonly bridge: LocalChatsReadBridge;
	readonly server: ServerReads;
	readonly now?: () => number;
	/**
	 * A chat the page knows a computer holds (its list names it): when that
	 * computer does not answer, the read fails. The server may keep an empty
	 * record of such a chat, which would show as an empty new chat.
	 */
	readonly onlyThere?: (chatId: string) => boolean;
	/** A chat this computer's list marks moved to the cloud is about to be read from the server. */
	readonly onMoved?: (chatId: string) => void;
	/** The logins and plan models this computer runs chats on (the desktop app only). */
	readonly computer?: () => Promise<
		Pick<LocalChatsState, "providers" | "planModels"> | undefined
	>;
	/** Told what this computer's store says of each chat's turn (the desktop app only). */
	readonly turns?: ComputerTurns;
}) {
	const { server } = options;
	const bridge = options.turns
		? heardBridge(options.bridge, options.turns)
		: options.bridge;
	const now = options.now ?? Date.now;
	let listed: {
		at: number;
		chats: Map<string, LocalChatListEntry>;
	} | null = null;
	/** The server's opaque folder ids this computer can name (from the last list it answered). */
	let folderPaths: Readonly<Record<string, string>> = {};
	let listing: Promise<Map<string, LocalChatListEntry>> | null = null;
	/** The last list read got no answer from the computer's runner. */
	let listUnavailable = false;
	/** The last list read got no answer at all: what this computer holds is not known. */
	let unanswered = false;
	/** The last model of chats whose row names one without its login (older apps). */
	const bareModels = new Map<string, string>();
	/** Chats whose last read was local: their token is a local token. */
	const local = new Set<string>();

	async function chats() {
		if (listed && now() - listed.at < LOCAL_LIST_TTL_MS) return listed.chats;
		if (listing) return listing;
		const reading: Promise<Map<string, LocalChatListEntry>> = bridge
			.list()
			.then((result) => {
				const map = new Map<string, LocalChatListEntry>();
				// The list changed while this read was under way (forgetList): a later read holds it.
				if (listing !== reading) {
					if (result.available)
						for (const chat of result.chats)
							map.set(chat.id, rowOwnModel(chat));
					return map;
				}
				if (result.available) {
					bareModels.clear();
					for (const chat of result.chats) {
						const row = rowOwnModel(chat);
						map.set(chat.id, row);
						if (chat.model && !row.model && !chat.imported)
							bareModels.set(chat.id, chat.model);
					}
					folderPaths = result.folders ?? folderPaths;
					listed = { at: now(), chats: map };
				} else {
					// A runner that restarts answers "not available" for a moment: that is
					// not "this computer holds no chats", and is not kept as if it were.
					listed = null;
					listUnavailable = true;
					unanswered = true;
					return map;
				}
				listUnavailable = false;
				unanswered = false;
				return map;
			})
			.catch(() => {
				const none = new Map<string, LocalChatListEntry>();
				if (listing === reading) {
					listed = { at: now(), chats: none };
					unanswered = true;
				}
				return none;
			})
			.finally(() => {
				if (listing === reading) listing = null;
			});
		listing = reading;
		return listing;
	}

	/** The computer's list changed (a chat moved to the cloud): the kept one, and a read under way, no longer count. */
	function forgetList() {
		listed = null;
		listing = null;
	}

	/**
	 * Chats with a send that went through the server (not started on this
	 * computer): the message is in the server's copy before it reaches the local
	 * one, so the chat is read from the server until the local copy holds it.
	 */
	const serverSends = new Map<string, string>();

	/** The chat is this computer's, its copy is whole, and it holds every message the page sent. */
	async function reads(chatId: string) {
		// Known to be a computer's: the kept list may be from before the page knew.
		if (
			!options.onlyThere?.(chatId) &&
			(await chats()).get(chatId)?.complete !== true
		)
			return false;
		const sent = serverSends.get(chatId);
		if (sent === undefined) return true;
		const page = await bridge.page({ chatId }).catch(() => null);
		if (!page?.local || !page.items.some((item) => item.id === sent))
			return false;
		serverSends.delete(chatId);
		return true;
	}

	/** Why `reads` said no, for the decline log (no content: a name only). */
	async function whyNotRead(chatId: string) {
		const entry = (await chats()).get(chatId);
		if (!entry) return "not-held-whole:not-in-list";
		if (entry.complete !== true) return "not-held-whole:incomplete-copy";
		return serverSends.has(chatId)
			? "not-held-whole:server-send-pending"
			: "not-held-whole:message-missing";
	}

	/** The next list read sees a chat that just started here. */
	function noteLocalTurn(chatId: string) {
		if (!listed?.chats.get(chatId)?.complete) listed = null;
	}

	/** What the server says of a chat held here, kept with its copy (a moved chat's copy takes its cloud model too). */
	function remember(
		chatId: string,
		view: Partial<PublicCodexSession>,
		moved?: boolean,
	) {
		const fields = rememberedFields(view);
		void bridge
			.rememberView({
				chatId,
				fields: moved ? fields : ownModelOnly(fields),
				...(view.selectedBranch ? { branch: view.selectedBranch } : {}),
			})
			.catch(() => undefined);
	}

	/** A server read of a chat this computer holds: keep its display fields with the local copy. */
	async function noteServerView(chatId: string, view: PublicCodexSession) {
		local.delete(chatId);
		const held = (await chats()).get(chatId);
		if (view.agentSessionId === chatId && held)
			remember(chatId, view, held.movedToCloud);
	}

	/**
	 * The display fields the copy holds, naming the model the chat runs on. A
	 * chat no composer here sent to (a thread the Super agent started) keeps no
	 * model with them: the list names its last turn's. Without it the composer
	 * took the last model of another chat, and the next message ran on that.
	 */
	async function ownFields(
		chatId: string,
		kept: LocalViewFields | null,
	): Promise<Partial<PublicCodexSession>> {
		const fields = ownModelOnly((kept ?? {}) as Partial<PublicCodexSession>);
		if (fields.listedModelId) return fields;
		const entry = (await chats()).get(chatId);
		const ran =
			entry?.model ??
			// A cloud model the server named is not what the chat ran on here.
			(kept?.listedModelId
				? undefined
				: await modelHere(bareModels.get(chatId)));
		return ran && parseLocalRouteId(ran)
			? { ...fields, listedModelId: ran }
			: fields;
	}

	/**
	 * This computer's model of that bare name. Apps up to 0.2.0-beta.13 list a
	 * chat's last model without the login it ran on. On several logins, a plan
	 * comes before a key that is billed; two keys are not chosen between.
	 */
	async function modelHere(bare: string | undefined) {
		if (!bare || !options.computer) return undefined;
		const computer = await options.computer().catch(() => undefined);
		if (!computer) return undefined;
		const same = capabilityModels(computer).filter(
			(model) => parseLocalRouteId(model.id)?.modelId === bare,
		);
		const plan = same.find(
			({ provider }) =>
				isLocalCliProvider(provider) || isLocalSignInProvider(provider),
		);
		return (plan ?? (same.length === 1 ? same[0] : undefined))?.id;
	}

	function viewOf(
		page: Extract<LocalChatPage, { local: true }>,
		fields: Partial<PublicCodexSession>,
		queued: readonly UserMessageItem[],
	): PublicCodexSession {
		const known = describedByServer(page.fields);
		const shown = queued.filter(
			(item) =>
				!page.items.some((held) => held.id === item.id) &&
				// ytimesy's own note (a Super agent's wake waiting behind its
				// answer) is never a message the person sees waiting.
				!isInternalChildTaskMessage(item.text ?? ""),
		);
		return {
			...fields,
			snapshotAvailable: fields.snapshotAvailable ?? false,
			workspaceId: fields.workspaceId ?? null,
			agentSessionId: page.chatId,
			...(page.branch ? { selectedBranch: page.branch } : {}),
			connection: fields.connection ?? { status: "disconnected" },
			models: fields.models ?? [],
			listedModelId: fields.listedModelId ?? "",
			blockedListedModelIds: fields.blockedListedModelIds ?? [],
			// Without the server's last word on sending, the chat reads but does not send.
			canSend: known ? fields.canSend === true : false,
			turnStatus: page.turnStatus,
			items: [
				...page.items,
				...shown.map((item) => ({ ...item, queued: true as const })),
			],
			...(page.hasOlderItems ? { hasOlderItems: true } : {}),
			...(page.openCommands ? { openCommands: page.openCommands } : {}),
		};
	}

	/** The side chats read here: never in the list, so a detail read knows them by this. */
	const sideChats = new Set<string>();

	/** A side chat as this computer holds it; null before its first message. */
	async function sideView(chatId: string) {
		const page = await bridge.page({ chatId });
		if (!page.local) {
			// A runner that restarts answers for no chat: the side chat is not gone.
			if (page.reason === "off") throw new Error(page.reason);
			return null;
		}
		sideChats.add(chatId);
		const queued = (await bridge.queued?.({ chatId }).catch(() => [])) ?? [];
		return viewOf(page, (page.fields ?? {}) as LocalViewFields, queued);
	}

	async function queuedFor(chatId: string, status: string) {
		// Messages this computer keeps behind a running turn (sealed, in its own
		// store): always asked, they outlive the turn for a moment while it starts them.
		const mine: readonly UserMessageItem[] =
			typeof bridge.queued === "function"
				? await bridge.queued({ chatId }).catch(() => [])
				: [];
		// Messages waiting behind a running turn on the server's side live there, not in the transcript.
		const theirs: readonly UserMessageItem[] =
			status === "running" ? await server.queued(chatId).catch(() => []) : [];
		if (!mine.length) return theirs;
		const known = new Set(theirs.map((item) => item.id));
		return [
			...theirs,
			...mine
				.filter((item) => !known.has(item.id))
				// The computer's own (`changeable`: its app takes Send now and Edit).
				.map((item) => ({ ...item, onComputer: true as const })),
		];
	}

	/** Chats whose display fields were asked of the server once (so a chat the store holds learns its send permission). */
	const fieldsAsked = new Set<string>();

	/**
	 * The store has the chat but not what the server last said about sending
	 * (connection, models, permission): read the chat from the server once, in
	 * the background; its answer is kept with the local copy (noteServerView).
	 * Until then the chat reads but does not send.
	 */
	function askForFields(input: SessionRead) {
		const chatId = input.sessionId;
		if (!chatId || fieldsAsked.has(chatId)) return;
		fieldsAsked.add(chatId);
		void server
			.session(input)
			.then((view) => noteServerView(chatId, view))
			.catch(() => fieldsAsked.delete(chatId));
	}

	async function full(
		chatId: string,
		page: Extract<LocalChatPage, { local: true }>,
		input?: SessionRead,
	): Promise<SessionReadFull<PublicCodexSession>> {
		if (!describedByServer(page.fields) && input) askForFields(input);
		const queued = await queuedFor(chatId, page.turnStatus);
		const fields = await ownFields(chatId, page.fields);
		const view = viewOf(page, fields, queued);
		local.add(chatId);
		return {
			mode: "full",
			view,
			token: page.token,
			queuedCount: view.items.length - page.items.length,
		};
	}

	/**
	 * Said before the server's copy of a moved chat lands: that copy has no end
	 * of the turn that made the move, and names no model.
	 */
	async function noteIfMoved(chatId: string | null | undefined) {
		if (chatId && (await chats()).get(chatId)?.movedToCloud)
			options.onMoved?.(chatId);
	}

	async function viaServerDelta(input: DeltaInput) {
		const chatId = input.sessionId;
		await noteIfMoved(chatId);
		// A local token never goes to the server (and the other way round): after a
		// local read the server is asked for the whole chat.
		const wasLocal = chatId ? local.delete(chatId) : false;
		const { since: _since, ...whole } = input;
		const result = await server.delta(wasLocal ? whole : input);
		if (chatId) {
			if (result.mode === "full") void noteServerView(chatId, result.view);
			else if (result.fields)
				void chats().then((held) => {
					const entry = held.get(chatId);
					if (entry)
						remember(
							chatId,
							{
								...(result.fields as Partial<PublicCodexSession>),
								workspaceId: result.row.workspaceId,
								listedModelId: result.row.listedModelId,
							},
							entry.movedToCloud,
						);
				});
		}
		return result;
	}

	/** The chat as this computer holds it, if it has the message (in the chat or waiting). */
	async function viewHolding(sent: { chatId: string; messageId: string }) {
		try {
			const page = await bridge.page({ chatId: sent.chatId });
			if (!page.local) return null;
			const { view } = await full(sent.chatId, page);
			return view.items.some((item) => item.id === sent.messageId)
				? view
				: null;
		} catch {
			return null;
		}
	}

	/**
	 * The model a chat this computer holds was last set to (a send, or a pick in
	 * its composer). The chat's view names it from then on, so opening the chat
	 * again shows its own model, never the last model of another chat.
	 */
	async function noteChatModel(chatId: string, modelId: string) {
		if (!modelId || !(await chats()).has(chatId)) return;
		await bridge
			.rememberView({
				chatId,
				fields: { listedModelId: modelId, listedModelAt: now() },
			})
			.catch(() => undefined);
	}

	return {
		noteLocalTurn,
		noteChatModel,
		/** The page sent this message through the server: read from the server until the local copy has it. */
		noteServerSend(chatId: string, messageId: string) {
			serverSends.set(chatId, messageId);
		},
		/** That server send failed: the message is in no copy, so the chat is read and sent here again. */
		forgetServerSend(chatId: string, messageId: string) {
			if (serverSends.get(chatId) === messageId) serverSends.delete(chatId);
		},
		/** The project this computer holds the chat under, when it knows one. */
		async projectOf(chatId: string) {
			const held = (await chats()).get(chatId);
			// Moved to the cloud: the copy here still notes its folder's project, which the server refuses.
			return held?.movedToCloud ? undefined : held?.projectId;
		},
		/** `getCodexSessionDelta`: a delta over the local store, or the server's. */
		async delta(input: DeltaInput) {
			const chatId = input.sessionId;
			if (!chatId || !(await reads(chatId))) return viaServerDelta(input);
			try {
				if (input.since && local.has(chatId)) {
					const since = await bridge.since({ chatId, ...input.since });
					if (!since.local) throw new Error(since.reason);
					const usable =
						since.change !== undefined &&
						(!input.fields || describedByServer(since.fields));
					if (usable && since.change !== undefined) {
						const fields = await ownFields(chatId, since.fields);
						const queued = await queuedFor(chatId, since.turnStatus);
						const row = {
							turnStatus: since.turnStatus,
							workspaceId: fields.workspaceId ?? null,
							selectedBranch: since.branch ?? null,
							listedModelId: fields.listedModelId ?? "",
						};
						const delta: SessionReadDelta = {
							mode: "delta",
							token: since.token,
							row,
							change: since.change,
							queued,
							...(since.openCommands
								? { openCommands: since.openCommands }
								: {}),
							...(input.fields
								? { fields: pickViewFields(since.fields as LocalViewFields) }
								: {}),
						};
						return delta;
					}
				}
				const page = await bridge.page({ chatId });
				if (!page.local) throw new Error(page.reason);
				return await full(chatId, page, input);
			} catch (error) {
				if (computerOff(error) || options.onlyThere?.(chatId)) throw error;
				// Missing, incomplete or failing: the server, whole.
				listed = null;
				const answer = await viaServerDelta(input);
				return serverHasIt(
					answer,
					answer.mode === "full" ? answer.view : null,
					error,
				);
			}
		},
		/** `getCodexSession`: the page whole. */
		async session(input: SessionRead) {
			const chatId = input.sessionId;
			let failure: unknown;
			if (chatId && (await reads(chatId))) {
				try {
					const page = await bridge.page({ chatId });
					if (page.local) return (await full(chatId, page, input)).view;
					failure = new Error(page.reason);
				} catch (error) {
					if (computerOff(error) || options.onlyThere?.(chatId)) throw error;
					failure = error;
					listed = null;
				}
			}
			await noteIfMoved(chatId);
			const view = await server.session(input);
			if (chatId) void noteServerView(chatId, view);
			return failure ? serverHasIt(view, view, failure) : view;
		},
		/** `getOlderSessionItems`. */
		async older(input: OlderInput) {
			if (await reads(input.sessionId)) {
				try {
					const page = await bridge.page({
						chatId: input.sessionId,
						beforeId: input.before,
					});
					if (page.local)
						return {
							items: page.items,
							hasOlderItems: page.hasOlderItems,
							found: page.pageFound,
						};
				} catch {
					listed = null;
				}
			}
			return server.older(input);
		},
		/**
		 * The side chat of a chat this computer alone holds: nothing until its
		 * first message, as on the server.
		 */
		async sideChat(parentId: string) {
			const chatId = localSideChatId(parentId);
			const view = await sideView(chatId);
			return { sessionId: view ? chatId : null, view };
		},
		/** Sends to that side chat; a send that does not start throws the line to show. */
		async sendSideChat(input: {
			parentId: string;
			text: string;
			modelId: string;
			messageId: string;
			variant?: string;
			speed?: "fast";
			attachments?: LocalChatSendInput["attachments"];
		}) {
			if (!bridge.send || !bridge.sideChats)
				throw new Error(SIDE_CHAT_NEEDS_UPDATE);
			const chatId = localSideChatId(input.parentId);
			const { parentId: sideOf, ...message } = input;
			const answer = await bridge.send({
				...message,
				chatId,
				sideOf,
				clientTurnId: crypto.randomUUID(),
			});
			const taken = answer.started || "queued" in answer;
			// The first message makes the chat a moment after the send is taken; a
			// runner that did not answer in time may have taken it too.
			const end = Date.now() + LIST_WAIT_MS;
			let view = await sideView(chatId).catch(() => null);
			const holds = () =>
				view?.items.some((item) => item.id === input.messageId) === true;
			while (!holds() && Date.now() < end) {
				if (!taken && !("reason" in answer && answer.reason === "off")) break;
				await new Promise((resolve) => setTimeout(resolve, 100));
				view = await sideView(chatId).catch(() => null);
			}
			if (!taken && !holds())
				throw new Error(
					"The side chat could not start on this computer. Nothing was sent.",
				);
			await bridge
				.rememberView({
					chatId,
					fields: { listedModelId: input.modelId, listedModelAt: now() },
				})
				.catch(() => undefined);
			return {
				sessionId: chatId,
				view: view && { ...view, listedModelId: input.modelId },
			};
		},
		/** `getSessionItemDetail`. */
		async detail(input: DetailInput) {
			if (sideChats.has(input.sessionId) || (await reads(input.sessionId))) {
				try {
					const found = await bridge.detail({
						chatId: input.sessionId,
						itemId: input.itemId,
					});
					if (found.local) return found.json;
				} catch {
					listed = null;
				}
			}
			return server.detail(input);
		},
		/**
		 * `chats.send`: the turn starts on this computer at once (the app registers
		 * it with the server in parallel). The chat's local view, or why not (the
		 * page then sends through the server, same message id): a content-free
		 * reason that is also logged (see session-source.ts).
		 */
		async send(input: {
			chatId: string;
			projectId?: string | undefined;
			harnessId: string;
			text: string;
			modelId: string;
			messageId: string;
			variant?: string | undefined;
			speed?: "fast" | undefined;
			suggest?: true | undefined;
			attachments?: LocalChatSendInput["attachments"];
			/** The first message of a new chat on this computer (local-first phase 3). */
			newChat?: LocalChatSendInput["newChat"];
		}): Promise<
			| { readonly view: PublicCodexSession }
			// The computer has the message; the chat could not be read after it.
			| { readonly accepted: true }
			| { readonly declined: string }
			// The bridge refused with a line the page shows as it is (a browser's send to a computer).
			| { readonly refused: string }
		> {
			if (!bridge.send) return { declined: "no-send-bridge" };
			// The route id of a chat on a computer is `local/<provider>/<model>`.
			if (!parseLocalRouteId(input.modelId))
				return { declined: "not-a-local-route" };
			// A runner that restarted a moment ago does not list yet: wait for it
			// rather than take a chat held only here for one that is not.
			if (!input.newChat) {
				const end = Date.now() + LIST_WAIT_MS;
				await chats();
				while (listUnavailable && Date.now() < end) {
					await new Promise((resolve) => setTimeout(resolve, 100));
					await chats();
				}
			}
			if (!input.newChat && !(await reads(input.chatId)))
				return { declined: await whyNotRead(input.chatId) };
			// Before the send: the view read after it already names this model.
			await noteChatModel(input.chatId, input.modelId);
			let answer: Awaited<ReturnType<NonNullable<typeof bridge.send>>>;
			try {
				answer = await bridge.send({
					chatId: input.chatId,
					...(input.newChat ? { newChat: input.newChat } : {}),
					text: input.text,
					modelId: input.modelId,
					...(input.variant ? { variant: input.variant } : {}),
					...(input.speed === "fast" ? { speed: "fast" as const } : {}),
					...(input.suggest ? { suggest: true as const } : {}),
					clientTurnId: crypto.randomUUID(),
					messageId: input.messageId,
					...(input.attachments?.length
						? { attachments: input.attachments }
						: {}),
				});
			} catch (error) {
				const landed = answerWasLost(error) ? await viewHolding(input) : null;
				if (landed) return { view: landed };
				if (error instanceof Error && "refusal" in error)
					return { refused: error.message };
				return { declined: "send-error" };
			}
			const queued = !answer.started && "queued" in answer;
			if (!answer.started && !queued) {
				const reason = ("reason" in answer && answer.reason) || "unknown";
				// "off" is also a runner that took the send and did not answer in time.
				const landed = reason === "off" ? await viewHolding(input) : null;
				return landed
					? { view: landed }
					: { declined: `app-declined:${reason}` };
			}
			// The computer has the message from here on: whatever the reads below
			// say, it is sent. Reported as not sent, it went back into the box and
			// the next Enter ran it a second time. A list read under way began
			// before it and does not hold it.
			forgetList();
			try {
				// A new chat exists in the store only now: the note before the send
				// found nothing to keep the model with.
				if (input.newChat) await noteChatModel(input.chatId, input.modelId);
				// The read may meet a runner that died a moment later: it is waited
				// for like the list above.
				let page = await bridge.page({ chatId: input.chatId });
				const readEnd = Date.now() + LIST_WAIT_MS;
				while (!page.local && Date.now() < readEnd) {
					await new Promise((resolve) => setTimeout(resolve, 100));
					page = await bridge.page({ chatId: input.chatId });
				}
				if (page.local) return { view: (await full(input.chatId, page)).view };
			} catch {
				// Read again by the page (it follows every send until a view holds it).
			}
			return { accepted: true };
		},
		/**
		 * Takes back a message this computer keeps in its own queue. "removed": the
		 * app dropped it (or a turn took it first); "kept": the app still holds it
		 * (an older app cannot drop one); "not-here": it is not the computer's (the
		 * server's queue, or nothing): the caller asks the server.
		 */
		async removeQueued(
			chatId: string,
			messageId: string,
		): Promise<"removed" | "kept" | "not-here"> {
			if (typeof bridge.queued !== "function") return "not-here";
			const holds = (items: readonly UserMessageItem[]) =>
				items.some((item) => item.id === messageId);
			const before = await bridge.queued({ chatId }).catch(() => []);
			if (!holds(before)) return "not-here";
			const after = await bridge
				.queued({ chatId, remove: messageId })
				.catch(() => before);
			return holds(after) ? "kept" : "removed";
		},
		/**
		 * Send now or Edit on a message this computer keeps in its own queue.
		 * False: it is not there (the server's queue, or a turn took it): the
		 * caller asks the server, or reads the chat again.
		 */
		async changeQueued(
			chatId: string,
			change: { act: "send" | "edit"; messageId: string; text?: string },
		) {
			if (typeof bridge.queued !== "function") return false;
			const held = (await bridge.queued({ chatId }).catch(() => [])).find(
				(item) => item.id === change.messageId,
			);
			if (!held?.changeable) return false;
			await bridge.queued({ chatId, change });
			return true;
		},
		/** Ends one command left running in a chat this computer holds. */
		async stopCommand(chatId: string, commandId: string) {
			return (
				(await bridge.stop?.({ chatId: commandId, inChat: chatId })) === true
			);
		},
		/**
		 * A folder as the server holds it for a chat on this computer is an opaque
		 * id (`folder:...`); the real folder is known here. Anything else, or an
		 * id this computer does not know, comes back as it is.
		 */
		async resolveFolder(folder: string) {
			await chats();
			return folderPaths[folder] ?? folder;
		},
		forgetList,
		/** This computer's chats, for the sidebar's list (titles, state, and the project each was last seen under). */
		/**
		 * This computer's chats; null when it did not answer (busy, or its runner
		 * restarts). Taken for "no chats", every chat of this computer left the
		 * sidebar until the next answer.
		 */
		async entries() {
			const held = await chats();
			return unanswered ? null : [...held.values()];
		},
		/**
		 * The store holds the chat as one that runs here and the server has no
		 * record of it: the place toggle's rule (heldRunsHere), so the send and
		 * the toggle never disagree. An imported session listed under a project
		 * of this computer (local-only mode) is one, as is a chat a local-only
		 * turn ran, even when the page once saw an empty row of it listed under
		 * a project.
		 */
		async isLocalOnly(chatId: string) {
			const held = (await chats()).get(chatId);
			// A chat that moved to the cloud is on the server now: sends go there.
			if (held?.movedToCloud) return false;
			return Boolean(held?.localOnly) || heldRunsHere(held);
		},
		/**
		 * Archives a chat only this computer holds, or brings it back (the app
		 * keeps it, unlisted). False in an older app or for any other chat.
		 */
		async archive(chatId: string, hidden: boolean) {
			if (!bridge.hide) return false;
			const done = await bridge.hide({ chatId, hidden }).catch(() => false);
			listed = null;
			return done;
		},
		/**
		 * The person's own title for a chat this computer holds. The saved
		 * title, or null (empty, not held here, an older app).
		 */
		async rename(chatId: string, title: string) {
			if (!bridge.rename) return null;
			const saved = await bridge.rename({ chatId, title }).catch(() => null);
			listed = null;
			return saved;
		},
		/**
		 * Stops a turn that runs on this computer alone (local-only chats): the
		 * server holds no such turn. True when one was running and was told to
		 * stop; false for any other chat or in an older app.
		 */
		async stopLocalTurn(chatId: string) {
			if (!bridge.stop) return false;
			return bridge.stop({ chatId }).catch(() => false);
		},
		/** The page saw the server list this chat under a project: kept, so the list works without the server. */
		async noteProject(chatId: string, projectId: string) {
			const held = (await chats()).get(chatId);
			if (!held || held.projectId === projectId) return;
			// A chat that runs on this computer alone belongs to its folder's project
			// here: the server lists only the empty draft row it made for the
			// composer, under whatever project was selected.
			if (held.localOnly && !isLocalProjectId(projectId)) return;
			await bridge.rememberView({ chatId, projectId }).catch(() => undefined);
			// What the page holds of the list says it too, until the list is read again.
			listed?.chats.set(chatId, { ...held, projectId });
		},
		/** The sidebar's titles for chats on this computer (the local copy's title, when it has one). */
		async titles() {
			const map = await chats();
			const titles = new Map<string, string>();
			for (const [id, chat] of map) if (chat.title) titles.set(id, chat.title);
			return titles;
		},
	};
}

/**
 * The view fields a local delta carries. The page removes any of them a delta
 * leaves out (withViewFields), so the ones the local copy does not hold are
 * given the same values a whole local read gives (viewOf): a chat that only
 * has its model on record must not lose its connection, its models or its
 * send permission to a delta.
 */
function pickViewFields(fields: LocalViewFields | null): SessionViewFields {
	const held = (fields ?? {}) as Partial<PublicCodexSession>;
	const out: Record<string, unknown> = {
		snapshotAvailable: held.snapshotAvailable ?? false,
		connection: held.connection ?? { status: "disconnected" },
		models: held.models ?? [],
		blockedListedModelIds: held.blockedListedModelIds ?? [],
		canSend: held.canSend === true,
	};
	for (const key of VIEW_FIELD_KEYS)
		if (fields && key in fields && !(key in out)) out[key] = fields[key];
	return out as SessionViewFields;
}

export type LocalSessionSource = ReturnType<typeof createLocalSessionSource>;

// A browser's source for a chat that lives on a computer (web-live-source.ts):
// the same chunk as this file, so the page entry holds one dynamic import for both.
export { createWebLive } from "./web-live-source";
