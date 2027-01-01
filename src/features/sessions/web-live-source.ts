import type {
	LocalChatSendAnswer,
	LocalChatsReadBridge,
} from "#/domain/desktop-bridge";
import { TEXT_ONLY_LINE } from "#/domain/live-computer-send";
import type {
	LocalChatListEntry,
	LocalChatPage,
	LocalHelperReads,
	LocalViewFields,
	LocalViewNote,
} from "#/domain/local-chat-reads";
import { pageItem } from "#/domain/page-item-diet";
import { CHATS_CLOSED_REFUSAL } from "#/domain/remote-starts";
import type { SessionReadToken } from "#/domain/session-delta";
import type {
	SessionItem,
	SessionTurnStatus,
	UserMessageItem,
} from "#/domain/session-item";
import {
	createLocalSessionSource,
	type ServerReads,
} from "./local-session-source";

/**
 * How a browser or phone reads and writes a chat that lives on a computer
 * (docs/design/local-first-chats.md 3.5 and 3.6), loaded only for such a chat
 * (session-source.ts). It is the desktop's data source
 * (local-session-source.ts) over a bridge made of two endpoints of the web
 * Worker, so the page's data layer is the same:
 *
 * - reads go to `/api/local-live/read` (signed, relayed through the hub to the
 *   computer, which asks the person the first time this browser reads);
 * - a send goes to `/api/local-live/send`: sealed to the computer's key, kept
 *   by the server for 10 minutes at most, started by the computer as a turn.
 *   Until the computer's own copy of the chat holds the message, the page
 *   shows it as waiting.
 *
 * Nothing is kept beyond this page's memory: a closed tab forgets the chat.
 */

/**
 * How long the server keeps a sealed message (SEALED_MESSAGE_TTL_MS in
 * domain/device-hub-protocol.ts, not imported: that module carries the hub's
 * schemas, which this lazy chunk does not need; a test keeps them equal).
 */
export const SEALED_MESSAGE_TTL_MS = 10 * 60_000;

/** The relayed read's lines (newline-delimited JSON; it always ends with an end or error line). */
type ReadLine = { t: string; data?: unknown; code?: string };
async function* readLines(body: ReadableStream<Uint8Array>) {
	const decoder = new TextDecoder();
	const reader = body.getReader();
	let buffered = "";
	for (;;) {
		const { done, value } = await reader.read().catch(() => ({
			done: true as const,
			value: undefined,
		}));
		if (value) buffered += decoder.decode(value, { stream: true });
		for (
			let at = buffered.indexOf("\n");
			at >= 0;
			at = buffered.indexOf("\n")
		) {
			const line = buffered.slice(0, at);
			buffered = buffered.slice(at + 1);
			if (!line) continue;
			const parsed = JSON.parse(line) as ReadLine;
			yield parsed;
			if (parsed.t === "end" || parsed.t === "error") return;
		}
		if (done) return;
	}
}

export const LIVE_READ_URL = "/api/local-live/read";
export const LIVE_SEND_URL = "/api/local-live/send";
/** A local-only user's computer as a whole: its list, a send, a stop, a place (nothing queued or kept by the server). */
export const LIVE_COMPUTER_URL = "/api/local-live/computer";

/** Short lines for the page. The longer reason is a tooltip or nothing. */
export const WEB_LIVE_MESSAGES: Record<string, string> = {
	"computer-off": "Your computer is off. Turn it on to read this chat.",
	"computer-gone": "This computer is no longer paired.",
	"reads-off": CHATS_CLOSED_REFUSAL,
	denied: "This computer did not allow this browser.",
	"not-found": "That chat is not on this computer.",
	"starts-off":
		"New chats from other devices are off on this computer. Turn them on in the app's Settings.",
	"no-key": "This computer is not ready yet.",
	files: TEXT_ONLY_LINE,
	busy: "Too many messages are waiting.",
	"rate-limited": "Too many requests. Try again in a moment.",
	"bad-request": "That message could not be sent.",
	unavailable: "Chats on your computer are not available yet.",
};

/** A refusal with a message the page shows as it is. */
export class WebLiveRefused extends Error {
	readonly refusal = true;
	constructor(
		readonly code: string,
		message?: string,
	) {
		super(message ?? WEB_LIVE_MESSAGES[code] ?? "It did not work. Try again.");
	}
}

/** What a local-only user's computer lists of itself: chats, project groups, and the folders a chat may start in (opaque ids, never paths). */
export type ComputerList = {
	readonly rows: readonly {
		readonly id: string;
		readonly title: string | null;
		readonly state: string;
		readonly updatedAt: number;
		readonly group?: string;
		readonly projectId?: string;
		readonly model?: string;
		readonly importedFrom?: string;
		readonly incomplete?: boolean;
	}[];
	readonly groups: readonly { name: string; count: number }[];
	readonly folders: readonly { id: string; name: string }[];
	readonly next?: string;
};

/**
 * One op on a computer as a whole (the computer door): the answer's `result`
 * data, or a refusal the page shows as a short line.
 */
async function computerCall(
	fetcher: typeof fetch,
	input: {
		deviceId: string;
		op: "list" | "send" | "stop" | "place" | "queued";
		chatId?: string;
		args?: object;
		messageId?: string;
		payload?: unknown;
	},
): Promise<unknown> {
	const response = await fetcher(LIVE_COMPUTER_URL, {
		method: "POST",
		credentials: "same-origin",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(input),
	});
	if (response.status !== 200 || !response.body) {
		const body = (await response.json().catch(() => ({}))) as {
			error?: string;
		};
		await response.body?.cancel().catch(() => undefined);
		throw new WebLiveRefused(body.error ?? "unavailable");
	}
	let data: unknown;
	for await (const line of readLines(
		response.body,
	) as AsyncIterable<ReadLine>) {
		if (line.t === "result") data = line.data;
		if (line.t === "error")
			throw new WebLiveRefused(line.code ?? "unavailable");
	}
	return data;
}

/** A page of a computer's chats and project groups, read live. */
export async function listComputer(
	deviceId: string,
	args: { cursor?: string; limit?: number; query?: string } = {},
	fetcher: typeof fetch = (...request) => fetch(...request),
): Promise<ComputerList> {
	return (await computerCall(fetcher, {
		deviceId,
		op: "list",
		args,
	})) as ComputerList;
}

/** Reserves a chat in a folder the computer's list named; the chat exists once its first message is sent. */
export async function placeOnComputer(
	deviceId: string,
	newChat: { projectId: string; folderId: string },
	fetcher: typeof fetch = (...request) => fetch(...request),
): Promise<{ chatId: string }> {
	return (await computerCall(fetcher, {
		deviceId,
		op: "place",
		args: { newChat },
	})) as { chatId: string };
}

/**
 * Starts a new chat on a computer from the browser: the computer reserves the
 * chat's id in a folder it named, and the page then knows the chat by its
 * computer, so the first message (which carries the same folder) goes there.
 */
export async function startChatOnComputer(
	live: {
		noteComputer(
			chatId: string,
			deviceId: string,
			fields?: Record<string, unknown>,
		): void;
	},
	input: { deviceId: string; projectId: string; folderId: string },
	fetcher: typeof fetch = (...request) => fetch(...request),
): Promise<string> {
	const { chatId } = await placeOnComputer(
		input.deviceId,
		{ projectId: input.projectId, folderId: input.folderId },
		fetcher,
	);
	live.noteComputer(chatId, input.deviceId, {
		canSend: true,
		sendBlockers: [],
	});
	return chatId;
}

type Pending = {
	readonly id: string;
	readonly text: string;
	readonly at: number;
};

type SinceData = {
	items?: { position: number; rev: number; item: unknown }[];
	more?: boolean;
	itemsRev?: number;
	state?: string;
	queued?: readonly UserMessageItem[];
};

type PageData = {
	items?: { position: number; rev: number; item: unknown }[];
	hasOlderItems?: boolean;
	itemsRev?: number;
	state?: string;
	restart?: boolean;
	/** What waits in the computer's own queue (an app whose queue takes Send now, Edit and Remove from here). */
	queued?: readonly UserMessageItem[];
	/** The chat's own model on the computer (an app that names it), and when it was set there. */
	model?: string;
	modelAt?: number;
};

export type WebLiveOptions = {
	readonly fetch?: typeof fetch;
	readonly now?: () => number;
	/** The computer was off when a message was sent: it waits sealed. */
	readonly notify?: (event: "offline") => void;
	/** The computer says the chat moved to the cloud: it is the server's from now on. */
	readonly onMoved?: (chatId: string) => void;
};

function turnStatusOf(
	state: string | undefined,
	items: number,
): SessionTurnStatus {
	if (state === "running") return "running";
	if (state === "failed") return "failed";
	return items > 0 ? "completed" : "idle";
}

export function createWebLiveBridge(options: WebLiveOptions = {}) {
	const fetcher = options.fetch ?? ((...args) => fetch(...args));
	const now = options.now ?? Date.now;
	/** Chats of a computer this page has been told about, with the display fields of the server's last read. */
	const known = new Map<
		string,
		{
			fields: LocalViewFields | null;
			/** A local-only user's chat: the computer that holds it (the server has no record to say). */
			deviceId?: string;
		}
	>();
	/** Messages sent and not yet in the computer's copy of the chat, oldest first. */
	const pending = new Map<string, Pending[]>();
	/** What the computer said waits in its queue, by chat (absent: an app that does not say). */
	const waitingThere = new Map<string, readonly UserMessageItem[]>();
	const noteWaiting = (
		chatId: string,
		queued: readonly UserMessageItem[] | undefined,
	) => {
		if (!queued) return;
		waitingThere.set(chatId, queued);
		settle(chatId, new Set(queued.map((item) => String(item.id))));
	};
	/** The last page read of each chat (this page's memory only), shown while a sent message waits for an off computer. */
	const lastPage = new Map<string, Extract<LocalChatPage, { local: true }>>();
	/** Chats whose last successful read said a turn runs (a failed read forgets it: no polling an unreachable computer). */
	const running = new Set<string>();
	/** The item id at each position of the pages this page read, per chat (a delta attaches after one of them). */
	const positions = new Map<string, Map<number, string>>();

	async function read(
		chatId: string,
		op: string,
		args: object,
	): Promise<unknown> {
		const response = await fetcher(LIVE_READ_URL, {
			method: "POST",
			credentials: "same-origin",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				sessionId: chatId,
				...(known.get(chatId)?.deviceId
					? { deviceId: known.get(chatId)?.deviceId }
					: {}),
				op,
				args,
			}),
		});
		if (response.status !== 200 || !response.body) {
			const body = (await response.json().catch(() => ({}))) as {
				error?: string;
			};
			await response.body?.cancel().catch(() => undefined);
			throw new WebLiveRefused(body.error ?? "unavailable");
		}
		let data: unknown;
		for await (const line of readLines(
			response.body,
		) as AsyncIterable<ReadLine>) {
			if (line.t === "result") data = line.data;
			if (line.t === "error")
				throw new WebLiveRefused(
					(line as { code?: string }).code ?? "unavailable",
				);
		}
		if ((data as { moved?: unknown } | null | undefined)?.moved === true) {
			forget(chatId);
			options.onMoved?.(chatId);
			// The caller then reads the server, whole.
			throw new WebLiveRefused("moved");
		}
		return data;
	}

	/** The chat is the server's now: nothing of it is read from the computer. */
	function forget(chatId: string) {
		known.delete(chatId);
		pending.delete(chatId);
		running.delete(chatId);
	}

	function settle(chatId: string, held: ReadonlySet<string>) {
		const waiting = pending.get(chatId);
		if (!waiting) return;
		const left = waiting.filter(
			(entry) =>
				!held.has(entry.id) && now() - entry.at < SEALED_MESSAGE_TTL_MS,
		);
		if (left.length) pending.set(chatId, left);
		else pending.delete(chatId);
	}

	const bridge: LocalChatsReadBridge = {
		async list() {
			const chats: LocalChatListEntry[] = [...known.keys()].map((id) => ({
				id,
				title: null,
				state: "idle",
				updatedAt: now(),
				itemsRev: 0,
				complete: true,
			}));
			return { available: true as const, chats };
		},
		async page(input) {
			let data: PageData | undefined;
			try {
				data = (await read(input.chatId, "page", {
					...(input.turns ? { turns: input.turns } : {}),
					...(input.beforeId ? { beforeId: input.beforeId } : {}),
				})) as PageData | undefined;
			} catch (error) {
				running.delete(input.chatId);
				// A computer that went off after a send: the page as it was, with the
				// message shown waiting. Anything else is the caller's to handle.
				const shown = lastPage.get(input.chatId);
				if (
					shown &&
					pending.has(input.chatId) &&
					error instanceof WebLiveRefused &&
					error.code === "computer-off"
				)
					return shown;
				if (error instanceof WebLiveRefused && error.code === "not-local")
					known.delete(input.chatId);
				throw error;
			}
			const rows = data?.items ?? [];
			noteWaiting(input.chatId, data?.queued);
			// The computer names the chat's own model: the server has no record of a
			// computer's chat, so the composer showed the last model picked anywhere.
			const held = known.get(input.chatId);
			if (held && typeof data?.model === "string" && data.model)
				held.fields = {
					...held.fields,
					listedModelId: data.model,
					...(typeof data.modelAt === "number"
						? { listedModelAt: data.modelAt }
						: {}),
				};
			const fields = held?.fields ?? null;
			// Which item sits at which position, so a later delta knows where it attaches.
			if (!data?.restart) {
				const shown = input.beforeId
					? (positions.get(input.chatId) ?? new Map<number, string>())
					: new Map<number, string>();
				for (const row of rows)
					shown.set(row.position, String((row.item as { id?: unknown }).id));
				positions.set(input.chatId, shown);
			}
			const token: SessionReadToken = {
				rev: data?.itemsRev ?? 0,
				count: rows.reduce((top, row) => Math.max(top, row.position + 1), 0),
			};
			const page: Extract<LocalChatPage, { local: true }> = {
				local: true,
				chatId: input.chatId,
				// The computer cut the items as a page carries them (page-item-diet.ts).
				items: data?.restart ? [] : rows.map((row) => row.item as SessionItem),
				hasOlderItems: data?.hasOlderItems === true,
				pageFound: !data?.restart,
				token,
				turnStatus: turnStatusOf(data?.state, rows.length),
				fields,
			};
			if (!input.beforeId) {
				if (page.turnStatus === "running") running.add(input.chatId);
				else running.delete(input.chatId);
				settle(
					input.chatId,
					new Set(page.items.map((item) => String(item.id))),
				);
				lastPage.set(input.chatId, page);
			}
			return page;
		},
		async since(input) {
			// Only what the computer wrote after the page's revision; the page is read
			// whole only when the rows do not say where they attach.
			const unknown = {
				local: true as const,
				token: { rev: input.rev, count: input.count },
				turnStatus: "running" as const,
				change: undefined,
				fields: null,
			};
			const shown = positions.get(input.chatId);
			if (!shown) return unknown;
			let data: SinceData | undefined;
			try {
				data = (await read(input.chatId, "since", {
					rev: input.rev,
				})) as SinceData | undefined;
			} catch (error) {
				running.delete(input.chatId);
				throw error;
			}
			noteWaiting(input.chatId, data?.queued);
			if (!data || data.more) return unknown;
			const rows = [...(data.items ?? [])].sort(
				(a, b) => a.position - b.position,
			);
			const count = Math.max(
				input.count,
				...rows.map((row) => row.position + 1),
			);
			const turnStatus = turnStatusOf(data.state, count);
			if (turnStatus === "running") running.add(input.chatId);
			else running.delete(input.chatId);
			const fields = known.get(input.chatId)?.fields ?? null;
			const token = { rev: data.itemsRev ?? input.rev, count };
			if (!rows.length)
				return {
					local: true as const,
					token,
					turnStatus,
					change: null,
					fields,
				};
			const from = rows[0]?.position ?? 0;
			// The tail runs from its first row to the end with no gap, after an item the page holds.
			const whole = rows.every((row, index) => row.position === from + index);
			const anchorId = from === 0 ? null : shown.get(from - 1);
			if (!whole || rows.length !== count - from || anchorId === undefined)
				return unknown;
			for (const row of rows)
				shown.set(row.position, String((row.item as { id?: unknown }).id));
			const tail = rows.map((row) =>
				pageItem(row.item as SessionItem, input.chatId),
			);
			settle(input.chatId, new Set(tail.map((item) => String(item.id))));
			return {
				local: true as const,
				token,
				turnStatus,
				change: { anchorId, tail },
				fields,
			};
		},
		async detail(input) {
			try {
				const found = (await read(input.chatId, "detail", {
					itemId: input.itemId,
				})) as { item?: unknown } | undefined;
				return {
					local: true as const,
					json: found?.item === undefined ? null : JSON.stringify(found.item),
				};
			} catch (error) {
				if (error instanceof WebLiveRefused && error.code === "not-found")
					return { local: true as const, json: null };
				throw error;
			}
		},
		async blob() {
			return null;
		},
		async rememberView(note: LocalViewNote) {
			const held = known.get(note.chatId);
			if (held && note.fields) held.fields = { ...held.fields, ...note.fields };
		},
		async queued(input) {
			const deviceId = known.get(input.chatId)?.deviceId;
			const change =
				input.change ??
				(input.remove
					? { act: "remove" as const, messageId: input.remove }
					: null);
			// Only what the computer has can be changed there: what it lists, or
			// what it just took from this page.
			if (
				change &&
				deviceId &&
				[
					...(waitingThere.get(input.chatId) ?? []),
					...(pending.get(input.chatId) ?? []),
				].some((item) => item.id === change.messageId)
			) {
				const text = "text" in change ? change.text : undefined;
				const answer = (await computerCall(fetcher, {
					deviceId,
					op: "queued",
					chatId: input.chatId,
					messageId: change.messageId,
					args: { act: change.act },
					...(text ? { payload: { v: 1, text, modelId: "queued" } } : {}),
				})) as { queued?: readonly UserMessageItem[] } | undefined;
				noteWaiting(input.chatId, answer?.queued);
			}
			const there = waitingThere.get(input.chatId) ?? [];
			return [
				...there,
				...(pending.get(input.chatId) ?? [])
					.filter((entry) => !there.some((item) => item.id === entry.id))
					.map(
						(entry) =>
							({
								kind: "userMessage",
								id: entry.id,
								text: entry.text.trim(),
								// On its way: nothing holds it yet that could change it.
								changeable: false,
							}) as UserMessageItem,
					),
			];
		},
		async stop(input) {
			const chatId = input.inChat ?? input.chatId;
			const deviceId = known.get(chatId)?.deviceId;
			// Only a chat held by a computer the page named: the server holds no turn of it.
			if (!deviceId) return false;
			const answer = (await computerCall(fetcher, {
				deviceId,
				op: "stop",
				chatId,
				...(input.inChat ? { args: { itemId: input.chatId } } : {}),
			})) as { stopped?: boolean } | undefined;
			return answer?.stopped === true;
		},
		async send(input): Promise<LocalChatSendAnswer> {
			// Only the text and its model are sealed to the computer: files would be
			// dropped on the way, so the person is told and nothing is sent.
			if (input.attachments?.length) throw new WebLiveRefused("files");
			const deviceId = known.get(input.chatId)?.deviceId;
			if (deviceId) {
				// Live, to the computer that holds the chat: nothing is queued or kept
				// by the server, so an off computer takes nothing (the call refuses).
				const id = input.messageId ?? crypto.randomUUID();
				await computerCall(fetcher, {
					deviceId,
					op: "send",
					chatId: input.chatId,
					messageId: id,
					payload: {
						v: 1,
						text: input.text,
						modelId: input.modelId,
						...(input.variant ? { variant: input.variant } : {}),
					},
					...(input.newChat
						? {
								args: {
									newChat: {
										projectId: input.newChat.projectId,
										folderId: input.newChat.folder,
									},
								},
							}
						: {}),
				});
				const waiting = pending.get(input.chatId) ?? [];
				if (!waiting.some((entry) => entry.id === id))
					pending.set(input.chatId, [
						...waiting,
						{ id, text: input.text, at: now() },
					]);
				return {
					started: false,
					queued: true,
					position: pending.get(input.chatId)?.length ?? 1,
				};
			}
			const response = await fetcher(LIVE_SEND_URL, {
				method: "POST",
				credentials: "same-origin",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					sessionId: input.chatId,
					messageId: input.messageId,
					payload: {
						v: 1,
						text: input.text,
						modelId: input.modelId,
						...(input.variant ? { variant: input.variant } : {}),
					},
				}),
			});
			const body = (await response.json().catch(() => ({}))) as {
				error?: string;
				offline?: boolean;
			};
			if (response.status !== 200 && response.status !== 202)
				throw new WebLiveRefused(body.error ?? "unavailable");
			const id = input.messageId ?? crypto.randomUUID();
			const waiting = pending.get(input.chatId) ?? [];
			if (!waiting.some((entry) => entry.id === id))
				pending.set(input.chatId, [
					...waiting,
					{ id, text: input.text, at: now() },
				]);
			if (body.offline) options.notify?.("offline");
			return {
				started: false,
				queued: true,
				position: pending.get(input.chatId)?.length ?? 1,
			};
		},
	};

	return {
		bridge,
		/** A chat's helpers, read from the computer that holds it (null when it cannot say). */
		async helpers(chatId: string): Promise<LocalHelperReads | null> {
			try {
				return ((await read(chatId, "helpers", {})) ??
					null) as LocalHelperReads | null;
			} catch {
				return null;
			}
		},
		/** The page learned from the server that this chat lives on a computer, with the view it read. */
		note(chatId: string, view: Record<string, unknown>) {
			const fields: Record<string, unknown> = {};
			for (const key of [
				"snapshotAvailable",
				"connection",
				"models",
				"blockedListedModelIds",
				"canSend",
				"sendBlockers",
				"workspaceId",
				"listedModelId",
				"usage",
			])
				if (view[key] !== undefined) fields[key] = view[key];
			const deviceId = known.get(chatId)?.deviceId;
			known.set(chatId, { fields, ...(deviceId ? { deviceId } : {}) });
		},
		/** A local-only user's chat the computer's list named: read, sent to and stopped by the computer that holds it. */
		noteComputer(
			chatId: string,
			deviceId: string,
			fields?: Record<string, unknown>,
		) {
			const held = known.get(chatId);
			known.set(chatId, { fields: fields ?? held?.fields ?? null, deviceId });
		},
		forget,
		has: (chatId: string) => known.has(chatId),
		/** The computer the page named for a local-only chat (the server has no record of it), or undefined. */
		computerOf: (chatId: string) => known.get(chatId)?.deviceId,
		/**
		 * Something is happening on the computer that this page should keep reading:
		 * a message it sent has not reached the computer's copy of the chat yet (for
		 * at most the time the server keeps it), or the computer's last page said a
		 * turn runs. False when idle: the page then reads only when told or shown.
		 */
		busy(chatId: string) {
			const waiting = pending.get(chatId);
			if (waiting?.some((entry) => now() - entry.at < SEALED_MESSAGE_TTL_MS))
				return true;
			return running.has(chatId);
		},
	};
}

/** The browser's source for chats on a computer: the desktop source over the live endpoints. */
export function createWebLiveSource(input: {
	readonly server: ServerReads;
	readonly options?: WebLiveOptions;
}) {
	const live = createWebLiveBridge({
		...input.options,
		notify:
			input.options?.notify ??
			(() =>
				void import("sonner").then(({ toast }) =>
					toast("This computer is offline", {
						description: "Your message waits up to 10 minutes.",
					}),
				)),
	});
	return {
		live,
		source: createLocalSessionSource({
			bridge: live.bridge,
			onlyThere: (chatId) => live.computerOf(chatId) !== undefined,
			server: {
				...input.server,
				// A chat only a computer holds (named by its list) has no queue on the
				// server: asking would be one more round trip on every read of a running turn.
				queued: (chatId: string) =>
					live.computerOf(chatId)
						? Promise.resolve([])
						: input.server.queued(chatId),
			},
		}),
	};
}

/** What the page uses: the source, with `note` (the page learned the chat lives on a computer). */
export function createWebLive(
	server: ServerReads,
	options: Pick<WebLiveOptions, "onMoved"> = {},
) {
	const { source, live } = createWebLiveSource({ server, options });
	return Object.assign(source, {
		helpers: live.helpers,
		note: live.note,
		noteComputer: live.noteComputer,
		busy: live.busy,
		forgetComputer(chatId: string) {
			live.forget(chatId);
			source.forgetList();
		},
		startChat: (input: {
			deviceId: string;
			projectId: string;
			folderId: string;
		}) => startChatOnComputer(live, input),
	});
}
