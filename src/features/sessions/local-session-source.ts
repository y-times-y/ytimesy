import type { LocalChatsReadBridge } from "#/domain/desktop-bridge";
import type {
	LocalChatListEntry,
	LocalChatPage,
	LocalViewFields,
} from "#/domain/local-chat-reads";
import type {
	SessionReadDelta,
	SessionReadFull,
	SessionViewFields,
} from "#/domain/session-delta";
import { SESSION_VIEW_FIELD_KEYS } from "#/domain/session-delta";
import type { UserMessageItem } from "#/domain/session-item";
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

/** How long the list of local chats is trusted before it is read again. */
export const LOCAL_LIST_TTL_MS = 3_000;

/** The view fields the page keeps with the local copy (what a delta cannot carry). */
const REMEMBERED = [
	...SESSION_VIEW_FIELD_KEYS,
	"workspaceId",
	"listedModelId",
	"usage",
] as const;

function rememberedFields(view: Partial<PublicCodexSession>): LocalViewFields {
	const out: Record<string, unknown> = {};
	for (const key of REMEMBERED)
		if (view[key as keyof PublicCodexSession] !== undefined)
			out[key] = view[key as keyof PublicCodexSession];
	return out;
}

export function createLocalSessionSource(options: {
	readonly bridge: LocalChatsReadBridge;
	readonly server: ServerReads;
	readonly now?: () => number;
}) {
	const { bridge, server } = options;
	const now = options.now ?? Date.now;
	let listed: {
		at: number;
		chats: Map<string, LocalChatListEntry>;
	} | null = null;
	let listing: Promise<Map<string, LocalChatListEntry>> | null = null;
	/** Chats whose last read was local: their token is a local token. */
	const local = new Set<string>();

	async function chats() {
		if (listed && now() - listed.at < LOCAL_LIST_TTL_MS) return listed.chats;
		listing ??= bridge
			.list()
			.then((result) => {
				const map = new Map<string, LocalChatListEntry>();
				if (result.available)
					for (const chat of result.chats) map.set(chat.id, chat);
				listed = { at: now(), chats: map };
				return map;
			})
			.catch(() => {
				listed = { at: now(), chats: new Map() };
				return listed.chats;
			})
			.finally(() => {
				listing = null;
			});
		return listing;
	}

	/**
	 * Chats with a send that went through the server (not started on this
	 * computer): the message is in the server's copy before it reaches the local
	 * one, so the chat is read from the server until the local copy holds it.
	 */
	const serverSends = new Map<string, string>();

	/** The chat is this computer's, its copy is whole, and it holds every message the page sent. */
	async function reads(chatId: string) {
		if ((await chats()).get(chatId)?.complete !== true) return false;
		const sent = serverSends.get(chatId);
		if (sent === undefined) return true;
		const page = await bridge.page({ chatId }).catch(() => null);
		if (!page?.local || !page.items.some((item) => item.id === sent))
			return false;
		serverSends.delete(chatId);
		return true;
	}

	/** The next list read sees a chat that just started here. */
	function noteLocalTurn(chatId: string) {
		if (!listed?.chats.get(chatId)?.complete) listed = null;
	}

	function remember(chatId: string, view: Partial<PublicCodexSession>) {
		void bridge
			.rememberView({
				chatId,
				fields: rememberedFields(view),
				...(view.selectedBranch ? { branch: view.selectedBranch } : {}),
			})
			.catch(() => undefined);
	}

	/** A server read of a chat this computer holds: keep its display fields with the local copy. */
	async function noteServerView(chatId: string, view: PublicCodexSession) {
		local.delete(chatId);
		if (view.agentSessionId === chatId && (await chats()).has(chatId))
			remember(chatId, view);
	}

	function viewOf(
		page: Extract<LocalChatPage, { local: true }>,
		queued: readonly UserMessageItem[],
	): PublicCodexSession {
		const fields = (page.fields ?? {}) as Partial<PublicCodexSession>;
		const known = page.fields !== null;
		const shown = queued.filter(
			(item) => !page.items.some((held) => held.id === item.id),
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
		};
	}

	async function queuedFor(chatId: string, status: string) {
		// Messages waiting behind a running turn live on the server, not in the transcript.
		if (status !== "running") return [];
		return server.queued(chatId).catch(() => []);
	}

	async function full(
		chatId: string,
		page: Extract<LocalChatPage, { local: true }>,
	): Promise<SessionReadFull<PublicCodexSession>> {
		const queued = await queuedFor(chatId, page.turnStatus);
		const view = viewOf(page, queued);
		local.add(chatId);
		return {
			mode: "full",
			view,
			token: page.token,
			queuedCount: view.items.length - page.items.length,
		};
	}

	async function viaServerDelta(input: DeltaInput) {
		const chatId = input.sessionId;
		// A local token never goes to the server (and the other way round): after a
		// local read the server is asked for the whole chat.
		const wasLocal = chatId ? local.delete(chatId) : false;
		const { since: _since, ...whole } = input;
		const result = await server.delta(wasLocal ? whole : input);
		if (chatId) {
			if (result.mode === "full") void noteServerView(chatId, result.view);
			else if (result.fields)
				void chats().then((held) => {
					if (held.has(chatId))
						remember(chatId, {
							...(result.fields as Partial<PublicCodexSession>),
							workspaceId: result.row.workspaceId,
							listedModelId: result.row.listedModelId,
						});
				});
		}
		return result;
	}

	return {
		noteLocalTurn,
		/** The page sent this message through the server: read from the server until the local copy has it. */
		noteServerSend(chatId: string, messageId: string) {
			serverSends.set(chatId, messageId);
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
						since.change !== undefined && (!input.fields || since.fields);
					if (usable && since.change !== undefined) {
						const fields = (since.fields ?? {}) as Partial<PublicCodexSession>;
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
							...(input.fields
								? { fields: pickViewFields(since.fields as LocalViewFields) }
								: {}),
						};
						return delta;
					}
				}
				const page = await bridge.page({ chatId });
				if (!page.local) throw new Error(page.reason);
				return await full(chatId, page);
			} catch {
				// Missing, incomplete or failing: the server, whole.
				listed = null;
				return viaServerDelta(input);
			}
		},
		/** `getCodexSession`: the page whole. */
		async session(input: SessionRead) {
			const chatId = input.sessionId;
			if (chatId && (await reads(chatId))) {
				try {
					const page = await bridge.page({ chatId });
					if (page.local) return (await full(chatId, page)).view;
				} catch {
					listed = null;
				}
			}
			const view = await server.session(input);
			if (chatId) void noteServerView(chatId, view);
			return view;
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
		/** `getSessionItemDetail`. */
		async detail(input: DetailInput) {
			if (await reads(input.sessionId)) {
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
		/** The sidebar's titles for chats on this computer (the local copy's title, when it has one). */
		async titles() {
			const map = await chats();
			const titles = new Map<string, string>();
			for (const [id, chat] of map) if (chat.title) titles.set(id, chat.title);
			return titles;
		},
	};
}

function pickViewFields(fields: LocalViewFields | null): SessionViewFields {
	const out: Record<string, unknown> = {};
	for (const key of SESSION_VIEW_FIELD_KEYS)
		if (fields && key in fields) out[key] = fields[key];
	return out as SessionViewFields;
}

export type LocalSessionSource = ReturnType<typeof createLocalSessionSource>;
