import { describe, expect, it, vi } from "vitest";
import type { LocalChatsReadBridge } from "#/domain/desktop-bridge";
import type {
	LocalChatList,
	LocalChatPage,
	LocalChatSince,
} from "#/domain/local-chat-reads";
import {
	SESSION_VIEW_FIELD_KEYS,
	withViewFields,
} from "#/domain/session-delta";
import type { SessionItem, UserMessageItem } from "#/domain/session-item";
import type { PublicCodexSession } from "#/server/services/codex-workspace-session";
import {
	createLocalSessionSource,
	LOCAL_LIST_TTL_MS,
	type ServerReads,
	VIEW_FIELD_KEYS,
} from "./local-session-source";
import { createSessionDeltaReader } from "./session-delta-reader";

const CHAT = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

const user = (id: string, text = id) =>
	({ kind: "userMessage", id, text }) as unknown as SessionItem;
const reply = (id: string) =>
	({ kind: "agentMessage", id, text: id }) as unknown as SessionItem;

const FIELDS = {
	canSend: true,
	connection: { status: "connected" },
	models: [{ id: "m1" }],
	listedModelId: "local/claude-code/sonnet",
	workspaceId: "w1",
};

function serverView(items: SessionItem[], id = CHAT): PublicCodexSession {
	return {
		snapshotAvailable: true,
		workspaceId: "server-ws",
		agentSessionId: id,
		connection: { status: "connected" },
		models: [],
		listedModelId: "server-model",
		blockedListedModelIds: [],
		canSend: true,
		turnStatus: "completed",
		items,
	} as unknown as PublicCodexSession;
}

function setup(
	options: {
		list?: LocalChatList;
		page?: LocalChatPage | (() => Promise<LocalChatPage>);
		since?: LocalChatSince;
		serverDown?: boolean;
		/** What the computer keeps waiting behind a running turn. */
		queued?: UserMessageItem[];
	} = {},
) {
	let clock = 0;
	const list: LocalChatList = options.list ?? {
		available: true,
		chats: [
			{
				id: CHAT,
				title: "local title",
				state: "idle",
				updatedAt: 1,
				itemsRev: 4,
				complete: true,
			},
		],
	};
	const bridge = {
		list: vi.fn(async () => list),
		page: vi.fn(async (): Promise<LocalChatPage> => {
			const page = options.page;
			if (typeof page === "function") return page();
			return (
				page ?? {
					local: true,
					chatId: CHAT,
					items: [user("u1"), reply("a1")],
					hasOlderItems: false,
					pageFound: true,
					token: { rev: 4, count: 2 },
					turnStatus: "completed",
					fields: FIELDS,
				}
			);
		}),
		since: vi.fn(
			async (): Promise<LocalChatSince> =>
				options.since ?? { local: false, reason: "absent" },
		),
		detail: vi.fn(async () => ({ local: true as const, json: '{"id":"t1"}' })),
		blob: vi.fn(async () => null),
		rememberView: vi.fn(async () => undefined),
		send: vi.fn(async () => ({ started: false as const, reason: "off" })),
		queued: vi.fn(
			async (_input?: {
				chatId: string;
				remove?: string;
			}): Promise<readonly UserMessageItem[]> => options.queued ?? [],
		),
	} satisfies LocalChatsReadBridge;
	const down = () => Promise.reject(new Error("offline"));
	const server = {
		delta: vi.fn(async () =>
			options.serverDown
				? down()
				: {
						mode: "full" as const,
						view: serverView([user("u1")]),
						token: { rev: 9, count: 1 },
						queuedCount: 0,
					},
		),
		session: vi.fn(async () =>
			options.serverDown ? down() : serverView([user("u1")]),
		),
		older: vi.fn(async () =>
			options.serverDown
				? down()
				: { items: [], hasOlderItems: false, found: true },
		),
		detail: vi.fn(async () => (options.serverDown ? down() : '{"id":"s"}')),
		queued: vi.fn(async () => []),
	} satisfies ServerReads;
	const onMoved = vi.fn();
	const source = createLocalSessionSource({
		bridge,
		server,
		now: () => clock,
		onMoved,
	});
	return {
		onMoved,
		bridge,
		server,
		source,
		tick: (ms: number) => {
			clock += ms;
		},
	};
}

describe("the list after a chat moved to the cloud", () => {
	const entry = {
		id: CHAT,
		title: "t",
		state: "idle" as const,
		updatedAt: 1,
		itemsRev: 4,
		complete: true,
	};
	const before = { available: true as const, chats: [entry] };
	const after = {
		available: true as const,
		chats: [{ ...entry, complete: false, movedToCloud: true as const }],
	};

	it("is read again at once when told the list changed, not kept for its 3 s", async () => {
		const { source, bridge } = setup({ list: before });
		await source.entries();
		bridge.list.mockResolvedValue(after);
		expect((await source.entries())?.[0]?.movedToCloud).toBeUndefined();
		source.forgetList();
		expect((await source.entries())?.[0]?.movedToCloud).toBe(true);
	});

	it("says a chat moved before the server's copy of it lands, for a delta and a whole read", async () => {
		for (const kind of ["delta", "session"] as const) {
			const { source, server, onMoved } = setup({ list: after });
			const toldFirst: number[] = [];
			const answer = server[kind].getMockImplementation() as () => never;
			server[kind].mockImplementation((() => {
				toldFirst.push(onMoved.mock.calls.length);
				return answer();
			}) as never);
			await source[kind]({ projectId: "p", sessionId: CHAT } as never);
			expect(onMoved, kind).toHaveBeenCalledWith(CHAT);
			expect(toldFirst, kind).toEqual([1]);
		}
	});

	it("does not call a chat moved because it is missing from the list, or not held whole", async () => {
		for (const chats of [[], [{ ...entry, complete: false }]]) {
			const { source, onMoved } = setup({ list: { available: true, chats } });
			await source.delta({ projectId: "p", sessionId: CHAT } as never);
			expect(onMoved).not.toHaveBeenCalled();
		}
	});

	it("does not take a read that began before the change for the list after it", async () => {
		const { source, bridge } = setup({ list: before });
		let answerOld: (list: typeof before) => void = () => undefined;
		bridge.list.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					answerOld = resolve;
				}),
		);
		const old = source.entries();
		source.forgetList();
		bridge.list.mockResolvedValue(after);
		const next = source.entries();
		answerOld(before);
		await old;
		expect((await next)[0]?.movedToCloud).toBe(true);
		expect((await source.entries())?.[0]?.movedToCloud).toBe(true);
	});
});

describe("the page's data source for a chat on this computer", () => {
	it("opens a complete local chat from the store with the server's read blocked", async () => {
		const { source, server, bridge } = setup({ serverDown: true });
		const read = await source.delta({ projectId: "p", sessionId: CHAT });
		expect(read.mode).toBe("full");
		if (read.mode !== "full") return;
		expect(read.view.items.map((item) => item.id)).toEqual(["u1", "a1"]);
		expect(read.view.canSend).toBe(true);
		expect(read.view.models).toEqual([{ id: "m1" }]);
		expect(read.token).toEqual({ rev: 4, count: 2 });
		expect(server.delta).not.toHaveBeenCalled();
		expect(server.queued).not.toHaveBeenCalled();
		expect(bridge.page).toHaveBeenCalledTimes(1);
	});

	it("shows the messages the computer holds behind a running turn, with the server out of reach", async () => {
		const waiting = {
			kind: "userMessage",
			id: "q1",
			text: "later",
			queued: true,
		} as unknown as UserMessageItem;
		const running = {
			local: true as const,
			chatId: CHAT,
			items: [user("u1"), reply("a1")],
			hasOlderItems: false,
			pageFound: true,
			token: { rev: 4, count: 2 },
			turnStatus: "running" as const,
			fields: FIELDS,
		};
		const { source } = setup({
			serverDown: true,
			queued: [waiting],
			page: running,
		});
		const read = await source.delta({ projectId: "p", sessionId: CHAT });
		expect(read.mode).toBe("full");
		if (read.mode !== "full") return;
		expect(read.view.items.map((item) => item.id)).toEqual(["u1", "a1", "q1"]);
		expect(read.queuedCount).toBe(1);
	});

	it("marks the computer's own waiting messages, and takes one back through the app", async () => {
		const waiting = {
			kind: "userMessage",
			id: "q1",
			text: "later",
			queued: true,
		} as unknown as UserMessageItem;
		const { source, bridge } = setup({ queued: [waiting] });
		const read = await source.delta({ projectId: "p", sessionId: CHAT });
		if (read.mode !== "full") throw new Error("expected a whole read");
		// Not running, and still listed: the row the person can only take back.
		expect(read.view.items.at(-1)).toMatchObject({
			id: "q1",
			queued: true,
			onComputer: true,
		});
		// An older app ignores `remove`: the message is still listed.
		expect(await source.removeQueued(CHAT, "q1")).toBe("kept");
		expect(bridge.queued).toHaveBeenLastCalledWith({
			chatId: CHAT,
			remove: "q1",
		});
		// Not the computer's (the server's queue, or already gone): the caller asks the server.
		expect(await source.removeQueued(CHAT, "elsewhere")).toBe("not-here");
		// An app that drops it answers what still waits.
		bridge.queued.mockImplementation(async (input?: { remove?: string }) =>
			input?.remove ? [] : [waiting],
		);
		expect(await source.removeQueued(CHAT, "q1")).toBe("removed");
	});

	it("never shows ytimesy's own note to the Super agent (a wake waiting behind its answer) as a waiting message", async () => {
		const wake = {
			kind: "userMessage",
			id: "w1",
			text: "\u2063ytimesy-child-event:y2:1\nSomething changed in this project's threads.",
			queued: true,
		} as unknown as UserMessageItem;
		const typed = {
			kind: "userMessage",
			id: "q1",
			text: "later",
			queued: true,
		} as unknown as UserMessageItem;
		const { source } = setup({ queued: [wake, typed] });
		const read = await source.delta({ projectId: "p", sessionId: CHAT });
		if (read.mode !== "full") throw new Error("expected a whole read");
		expect(read.view.items.map((item) => item.id)).not.toContain("w1");
		expect(read.view.items.at(-1)).toMatchObject({ id: "q1", queued: true });
	});

	it("lists this computer's chats for the sidebar, and tells the store which project lists each", async () => {
		const { source, bridge } = setup({
			list: {
				available: true,
				chats: [
					{
						id: CHAT,
						title: "local title",
						state: "idle",
						updatedAt: 1,
						itemsRev: 4,
						complete: true,
					},
				],
			},
		});
		expect((await source.entries())?.map((entry) => entry.id)).toEqual([CHAT]);
		await source.noteProject(CHAT, "p1");
		expect(bridge.rememberView).toHaveBeenCalledWith({
			chatId: CHAT,
			projectId: "p1",
		});
		// A chat the store does not hold is never noted; a known project is not noted twice.
		bridge.rememberView.mockClear();
		await source.noteProject(OTHER, "p1");
		expect(bridge.rememberView).not.toHaveBeenCalled();
	});

	it("never notes a server project for a chat that runs on this computer alone", async () => {
		const { source, bridge } = setup({
			list: {
				available: true,
				chats: [
					{
						id: CHAT,
						title: "local title",
						state: "running",
						updatedAt: 1,
						itemsRev: 4,
						complete: true,
						localOnly: true,
						folder: "/work/shop-app",
					},
				],
			},
		});
		// The server lists only the empty draft row it made for the composer: the
		// chat belongs to its folder's project on this computer, not to that one.
		await source.noteProject(CHAT, "p1");
		expect(bridge.rememberView).not.toHaveBeenCalled();
	});

	it("reads a chat the store does not hold, or holds only in part, from the server", async () => {
		const missing = setup({ list: { available: true, chats: [] } });
		await missing.source.delta({ projectId: "p", sessionId: CHAT });
		expect(missing.server.delta).toHaveBeenCalledTimes(1);
		expect(missing.bridge.page).not.toHaveBeenCalled();

		const partial = setup({
			list: {
				available: true,
				chats: [
					{
						id: CHAT,
						title: null,
						state: "idle",
						updatedAt: 1,
						itemsRev: 1,
						complete: false,
					},
				],
			},
		});
		await partial.source.delta({ projectId: "p", sessionId: CHAT });
		expect(partial.server.delta).toHaveBeenCalledTimes(1);
		expect(partial.bridge.page).not.toHaveBeenCalled();

		const off = setup({ list: { available: false } });
		await off.source.session({ projectId: "p", sessionId: CHAT });
		expect(off.server.session).toHaveBeenCalledTimes(1);
	});

	it("falls back to the server when the store answers a miss or throws", async () => {
		const miss = setup({ page: { local: false, reason: "incomplete" } });
		const view = await miss.source.delta({ projectId: "p", sessionId: CHAT });
		expect(view.mode).toBe("full");
		expect(miss.server.delta).toHaveBeenCalledTimes(1);

		const throwing = setup({
			page: () => Promise.reject(new Error("ipc closed")),
		});
		await throwing.source.delta({ projectId: "p", sessionId: CHAT });
		expect(throwing.server.delta).toHaveBeenCalledTimes(1);
	});

	it("a failed read of a chat whose words are only on its computer is a failed read, not the server's empty record", async () => {
		const { source, server } = setup({
			page: () => Promise.reject(new Error("slow-computer")),
		});
		const record = {
			...serverView([]),
			agentSessionId: CHAT,
			contentHome: "device",
		} as PublicCodexSession;
		server.delta.mockResolvedValue({
			mode: "full",
			view: record,
			token: null,
			queuedCount: 0,
		} as never);
		server.session.mockResolvedValue(record as never);
		const read = { projectId: "p", sessionId: CHAT };
		await expect(source.delta(read)).rejects.toThrow("slow-computer");
		await expect(source.session(read)).rejects.toThrow("slow-computer");
	});

	it("a failed read of a chat the server has no record of is a failed read, not an empty chat", async () => {
		const { source, server } = setup({
			page: () => Promise.reject(new Error("unavailable")),
		});
		const nothing = {
			...serverView([]),
			agentSessionId: null,
		} as PublicCodexSession;
		server.delta.mockResolvedValue({
			mode: "full",
			view: nothing,
			token: null,
			queuedCount: 0,
		} as never);
		server.session.mockResolvedValue(nothing as never);
		const read = { projectId: "p", sessionId: CHAT };
		await expect(source.delta(read)).rejects.toThrow("unavailable");
		await expect(source.session(read)).rejects.toThrow("unavailable");
	});

	describe("a message the computer took", () => {
		const SEND = {
			chatId: CHAT,
			harnessId: "api",
			text: "Add a changelog",
			modelId: "local/anthropic/x",
			messageId: "sent",
		};
		const held = {
			local: true as const,
			chatId: CHAT,
			items: [user("u1"), user("sent")],
			hasOlderItems: false,
			pageFound: true,
			token: { rev: 5, count: 2 },
			turnStatus: "running" as const,
			fields: FIELDS,
		};

		it("is sent, whether or not the read after it works", async () => {
			const throwing = setup({
				page: () => Promise.reject(new Error("unavailable")),
			});
			throwing.bridge.send.mockResolvedValue({
				started: false,
				queued: true,
				position: 1,
			} as never);
			expect(await throwing.source.send(SEND)).toEqual({ accepted: true });

			vi.useFakeTimers();
			try {
				const missing = setup({ page: { local: false, reason: "absent" } });
				missing.bridge.send.mockResolvedValue({
					started: true,
					turnId: "t",
					messageId: "sent",
				} as never);
				const answer = missing.source.send(SEND);
				await vi.advanceTimersByTimeAsync(10_000);
				expect(await answer).toEqual({ accepted: true });
			} finally {
				vi.useRealTimers();
			}
		});

		it("is sent when the computer's answer was lost but the chat holds it", async () => {
			const lost = Object.assign(new Error("lost"), {
				refusal: true,
				code: "device-disconnected",
			});
			const { source, bridge } = setup({ page: held });
			bridge.send.mockRejectedValueOnce(lost);
			expect(await source.send(SEND)).toMatchObject({
				view: { items: [{ id: "u1" }, { id: "sent" }] },
			});
			// The app's own runner did not answer in time: "off".
			expect(await source.send(SEND)).toHaveProperty("view");
		});

		it("is not sent when the chat does not hold it: the page says why", async () => {
			const lost = Object.assign(new Error("lost"), {
				refusal: true,
				code: "device-disconnected",
			});
			const { source, bridge } = setup();
			bridge.send.mockRejectedValueOnce(lost);
			expect(await source.send(SEND)).toEqual({ refused: "lost" });
			expect(await source.send(SEND)).toEqual({ declined: "app-declined:off" });
		});
	});

	it("with the server offline and no local copy, the read fails as it does today", async () => {
		const { source } = setup({
			list: { available: true, chats: [] },
			serverDown: true,
		});
		await expect(
			source.delta({ projectId: "p", sessionId: CHAT }),
		).rejects.toThrow("offline");
	});

	it("does not ask the store about a chat it does not hold, and keeps a server token for the server", async () => {
		const { source, server, bridge } = setup();
		await source.delta({
			projectId: "p",
			sessionId: OTHER,
			since: { rev: 5, count: 3 },
		});
		expect(bridge.page).not.toHaveBeenCalled();
		expect(bridge.since).not.toHaveBeenCalled();
		expect(server.delta).toHaveBeenCalledWith({
			projectId: "p",
			sessionId: OTHER,
			since: { rev: 5, count: 3 },
		});
	});

	it("reads a delta locally after a local read, and the whole chat from the server after a switch", async () => {
		const { source, server, bridge } = setup({
			since: {
				local: true,
				token: { rev: 6, count: 3 },
				turnStatus: "running",
				change: { anchorId: "a1", tail: [user("u2")] },
				fields: FIELDS,
				branch: "main",
			},
		});
		await source.delta({ projectId: "p", sessionId: CHAT });
		const delta = await source.delta({
			projectId: "p",
			sessionId: CHAT,
			since: { rev: 4, count: 2 },
		});
		expect(delta.mode).toBe("delta");
		if (delta.mode !== "delta") return;
		expect(delta.token).toEqual({ rev: 6, count: 3 });
		expect(delta.row).toMatchObject({
			turnStatus: "running",
			selectedBranch: "main",
			listedModelId: "local/claude-code/sonnet",
		});
		expect(server.delta).not.toHaveBeenCalled();
		// Running: the waiting messages are asked of the server, and a failure is no queue.
		expect(server.queued).toHaveBeenCalledWith(CHAT);

		// The store stops answering: the server is asked whole, never given the local token.
		bridge.since.mockResolvedValueOnce({ local: false, reason: "incomplete" });
		await source.delta({
			projectId: "p",
			sessionId: CHAT,
			since: { rev: 6, count: 3 },
		});
		expect(server.delta).toHaveBeenCalledWith({
			projectId: "p",
			sessionId: CHAT,
		});
	});

	it("reads from the server for a send that went through it, until the local copy holds the message", async () => {
		let holds = false;
		const { source, server, bridge } = setup({
			page: async () => ({
				local: true,
				chatId: CHAT,
				items: holds ? [user("u1"), user("sent")] : [user("u1")],
				hasOlderItems: false,
				pageFound: true,
				token: { rev: 4, count: 2 },
				turnStatus: "running",
				fields: FIELDS,
			}),
		});
		source.noteServerSend(CHAT, "sent");
		await source.delta({ projectId: "p", sessionId: CHAT });
		expect(server.delta).toHaveBeenCalledTimes(1);
		holds = true;
		const view = await source.delta({ projectId: "p", sessionId: CHAT });
		expect(server.delta).toHaveBeenCalledTimes(1);
		expect(view.mode === "full" && view.view.items.map((i) => i.id)).toEqual([
			"u1",
			"sent",
		]);
		expect(bridge.page).toHaveBeenCalled();
	});

	it("a chat keeps the model it was last sent on: the send records it before the chat is read again", async () => {
		const { source, bridge } = setup();
		const order: string[] = [];
		bridge.rememberView.mockImplementation(async () => {
			order.push("remember");
			return undefined;
		});
		bridge.send.mockImplementation(async () => {
			order.push("send");
			return { started: false as const, reason: "off" };
		});
		await source.send({
			chatId: CHAT,
			harnessId: "api",
			text: "hi",
			modelId: "local/claude-code/sonnet",
			messageId: "m1",
		});
		expect(bridge.rememberView).toHaveBeenCalledWith({
			chatId: CHAT,
			fields: {
				listedModelId: "local/claude-code/sonnet",
				listedModelAt: expect.any(Number),
			},
		});
		// Recorded first, so the view read after the send already names it.
		expect(order.slice(0, 2)).toEqual(["remember", "send"]);
	});

	it("a list this computer did not answer in time says nothing, never 'no chats': the sidebar keeps the rows it has", async () => {
		const { source, bridge, tick } = setup();
		expect(await source.entries()).toHaveLength(1);
		tick(60_000);
		bridge.list.mockResolvedValueOnce({ available: false } as never);
		expect(await source.entries()).toBeNull();
		tick(60_000);
		bridge.list.mockRejectedValueOnce(new Error("no answer"));
		expect(await source.entries()).toBeNull();
		tick(60_000);
		expect(await source.entries()).toHaveLength(1);
		// A computer that answers with no chats has none.
		tick(60_000);
		bridge.list.mockResolvedValueOnce({ available: true, chats: [] });
		expect(await source.entries()).toEqual([]);
	});

	it("a list the restarting runner could not answer is not taken for 'no chats': a send waits for it and is asked of the runner", async () => {
		const { source, bridge } = setup();
		const held = {
			available: true as const,
			chats: [
				{
					id: CHAT,
					title: "local title",
					state: "idle" as const,
					updatedAt: 1,
					itemsRev: 4,
					complete: true,
				},
			],
		};
		bridge.list
			.mockResolvedValueOnce({ available: false } as never)
			.mockResolvedValueOnce({ available: false } as never)
			.mockResolvedValue(held as never);
		bridge.send.mockResolvedValue({ started: true } as never);
		const answer = await source.send({
			chatId: CHAT,
			harnessId: "api",
			text: "hi",
			modelId: "local/claude-code/sonnet",
			messageId: "m1",
		});
		expect(bridge.send).toHaveBeenCalledTimes(1);
		expect(answer).toHaveProperty("view");
	});

	it("a send the computer started is read back from the restarting runner, not taken for one that sent nothing", async () => {
		// The runner died a moment after it started the turn (journey runner-crash-recovers,
		// CI): the read of the chat that follows the start found no runner, the send
		// was reported as "Nothing was sent" and the person saw an error for a message
		// that ran.
		const { source, bridge } = setup();
		bridge.send.mockResolvedValue({ started: true } as never);
		let misses = 2;
		const page = bridge.page.getMockImplementation();
		bridge.page.mockImplementation(async (input) => {
			if (misses-- > 0) return { local: false, reason: "off" } as never;
			return (page as (i: unknown) => Promise<never>)(input);
		});
		const answer = await source.send({
			chatId: CHAT,
			harnessId: "api",
			text: "hi",
			modelId: "local/claude-code/sonnet",
			messageId: "m1",
		});
		expect(bridge.send).toHaveBeenCalledTimes(1);
		expect(answer).toHaveProperty("view");
	});

	it("a new chat's first send records its model once the store holds the chat (it held nothing before the send)", async () => {
		const { source, bridge } = setup();
		let made = false;
		bridge.list.mockImplementation(async () => ({
			available: true,
			chats: made
				? [
						{
							id: CHAT,
							title: "t",
							state: "running",
							updatedAt: 1,
							itemsRev: 1,
							complete: true,
						},
					]
				: [],
		}));
		bridge.send.mockImplementation(async () => {
			made = true;
			return { started: true as const } as never;
		});
		await source.send({
			chatId: CHAT,
			harnessId: "api",
			text: "hi",
			modelId: "local/anthropic/claude-opus-5-5",
			messageId: "m1",
			newChat: { folder: "/f" } as never,
		});
		expect(bridge.rememberView).toHaveBeenCalledWith({
			chatId: CHAT,
			fields: {
				listedModelId: "local/anthropic/claude-opus-5-5",
				listedModelAt: expect.any(Number),
			},
		});
	});

	it("records a model picked for a chat this computer holds, and nothing for a chat it does not hold", async () => {
		const { source, bridge } = setup();
		await source.noteChatModel(CHAT, "local/codex/gpt");
		expect(bridge.rememberView).toHaveBeenCalledWith({
			chatId: CHAT,
			fields: {
				listedModelId: "local/codex/gpt",
				listedModelAt: expect.any(Number),
			},
		});
		bridge.rememberView.mockClear();
		await source.noteChatModel("not-held", "local/codex/gpt");
		await source.noteChatModel(CHAT, "");
		expect(bridge.rememberView).not.toHaveBeenCalled();
	});

	it("does not invent send permission when the page never learned it", async () => {
		const { source } = setup({
			page: {
				local: true,
				chatId: CHAT,
				items: [user("u1")],
				hasOlderItems: false,
				pageFound: true,
				token: { rev: 1, count: 1 },
				turnStatus: "completed",
				fields: null,
			},
		});
		const read = await source.delta({ projectId: "p", sessionId: CHAT });
		expect(read.mode === "full" && read.view.canSend).toBe(false);
	});

	it("a delta for a chat that only has its model on record still names a connection, models and send permission (the page removes any view field a delta leaves out)", async () => {
		const { source } = setup({
			page: {
				local: true,
				chatId: CHAT,
				items: [user("u1"), reply("a1")],
				hasOlderItems: false,
				pageFound: true,
				token: { rev: 4, count: 2 },
				turnStatus: "completed",
				// What a chat the server never described holds once its model is saved.
				fields: { listedModelId: "local/codex/gpt" },
			},
			since: {
				local: true,
				token: { rev: 6, count: 3 },
				turnStatus: "completed",
				change: { anchorId: "a1", tail: [user("u2")] },
				fields: { listedModelId: "local/codex/gpt" },
			},
		});
		await source.delta({ projectId: "p", sessionId: CHAT });
		const delta = await source.delta({
			projectId: "p",
			sessionId: CHAT,
			since: { rev: 4, count: 2 },
			fields: true,
		});
		// Not described by the server yet: read whole, with every field a view needs.
		expect(delta.mode).toBe("full");
		if (delta.mode !== "full") return;
		expect(delta.view.connection).toEqual({ status: "disconnected" });
		expect(delta.view.models).toEqual([]);
		expect(delta.view.listedModelId).toBe("local/codex/gpt");
	});

	it("a local delta always carries every view field, with the same defaults as a whole read", async () => {
		const { source } = setup({
			since: {
				local: true,
				token: { rev: 6, count: 3 },
				turnStatus: "completed",
				change: { anchorId: "a1", tail: [user("u2")] },
				// The server's description without a connection or models.
				fields: { canSend: true, listedModelId: "m1" },
			},
		});
		await source.delta({ projectId: "p", sessionId: CHAT });
		const delta = await source.delta({
			projectId: "p",
			sessionId: CHAT,
			since: { rev: 4, count: 2 },
			fields: true,
		});
		expect(delta.mode).toBe("delta");
		if (delta.mode !== "delta") return;
		expect(delta.fields).toMatchObject({
			connection: { status: "disconnected" },
			models: [],
			blockedListedModelIds: [],
			canSend: true,
			snapshotAvailable: false,
		});
		const view = withViewFields(
			{ connection: { status: "disconnected" }, items: [] } as never,
			delta.fields ?? {},
		) as { connection?: unknown };
		expect(view.connection).toEqual({ status: "disconnected" });
	});

	it("asks the server once for the fields a chat's local copy lacks, and keeps what it says", async () => {
		const { source, server, bridge } = setup({
			page: {
				local: true,
				chatId: CHAT,
				items: [user("u1")],
				hasOlderItems: false,
				pageFound: true,
				token: { rev: 1, count: 1 },
				turnStatus: "completed",
				fields: null,
			},
		});
		await source.delta({ projectId: "p", sessionId: CHAT });
		await source.delta({ projectId: "p", sessionId: CHAT });
		await vi.waitFor(() => expect(bridge.rememberView).toHaveBeenCalled());
		expect(server.session).toHaveBeenCalledTimes(1);
		expect(server.session).toHaveBeenCalledWith({
			projectId: "p",
			sessionId: CHAT,
		});
	});

	it("does not fail a local read when the server cannot give the fields", async () => {
		const { source } = setup({
			page: {
				local: true,
				chatId: CHAT,
				items: [user("u1")],
				hasOlderItems: false,
				pageFound: true,
				token: { rev: 1, count: 1 },
				turnStatus: "completed",
				fields: null,
			},
			serverDown: true,
		});
		const read = await source.delta({ projectId: "p", sessionId: CHAT });
		expect(read.mode).toBe("full");
	});

	it("keeps the server's display fields with the local copy of a chat it holds", async () => {
		const { source, bridge, tick } = setup({
			list: {
				available: true,
				chats: [
					{
						id: CHAT,
						title: "t",
						state: "idle",
						updatedAt: 1,
						itemsRev: 1,
						complete: false,
					},
				],
			},
		});
		await source.delta({ projectId: "p", sessionId: CHAT });
		tick(LOCAL_LIST_TTL_MS + 1);
		await Promise.resolve();
		await vi.waitFor(() => expect(bridge.rememberView).toHaveBeenCalled());
		expect(bridge.rememberView).toHaveBeenCalledWith(
			expect.objectContaining({
				chatId: CHAT,
				fields: expect.objectContaining({ canSend: true }),
			}),
		);
	});

	it("a server view that names no model never erases the model the chat's copy holds", async () => {
		const { source, bridge, server, tick } = setup({
			list: {
				available: true,
				chats: [
					{
						id: CHAT,
						title: "t",
						state: "idle",
						updatedAt: 1,
						itemsRev: 1,
						complete: false,
					},
				],
			},
		});
		server.delta.mockResolvedValue({
			mode: "full" as const,
			view: { ...serverView([user("u1")]), listedModelId: "" },
			token: { rev: 9, count: 1 },
			queuedCount: 0,
		});
		await source.delta({ projectId: "p", sessionId: CHAT });
		tick(LOCAL_LIST_TTL_MS + 1);
		await Promise.resolve();
		await vi.waitFor(() => expect(bridge.rememberView).toHaveBeenCalled());
		const note = (bridge.rememberView.mock.calls as unknown[][])[0]?.[0] as {
			fields: Record<string, unknown>;
		};
		expect(note.fields.canSend).toBe(true);
		expect("listedModelId" in note.fields).toBe(false);
	});

	const heldChat = {
		id: CHAT,
		title: "t",
		state: "idle" as const,
		updatedAt: 1,
		itemsRev: 1,
	};
	const notedFields = (bridge: ReturnType<typeof setup>["bridge"]) =>
		(bridge.rememberView.mock.calls as unknown[][]).map(
			(call) => (call[0] as { fields?: Record<string, unknown> }).fields ?? {},
		);

	it("a cloud model the server names for a chat that runs here never replaces the model picked for it", async () => {
		const { source, bridge } = setup({
			list: { available: true, chats: [{ ...heldChat, complete: false }] },
		});
		await source.session({ projectId: "p", sessionId: CHAT });
		await vi.waitFor(() => expect(notedFields(bridge)).toHaveLength(1));
		expect(notedFields(bridge)[0]).toMatchObject({ canSend: true });
		expect(notedFields(bridge)[0]).not.toHaveProperty("listedModelId");
	});

	it("keeps the cloud model of a chat that moved to the cloud with its copy", async () => {
		const { source, bridge } = setup({
			list: {
				available: true,
				chats: [{ ...heldChat, complete: false, movedToCloud: true }],
			},
		});
		await source.session({ projectId: "p", sessionId: CHAT });
		await vi.waitFor(() => expect(notedFields(bridge)).toHaveLength(1));
		expect(notedFields(bridge)[0]).toMatchObject({
			listedModelId: "server-model",
		});
	});

	it("a thread the Super agent started opens on the model it runs on: its copy keeps no model from a composer, the computer's list names its last turn's", async () => {
		const model = "local/claude-code/claude-opus-5-6";
		const { source } = setup({
			list: {
				available: true,
				chats: [{ ...heldChat, complete: true, model }],
			},
			page: {
				local: true,
				chatId: CHAT,
				items: [user("u1"), reply("a1")],
				hasOlderItems: false,
				pageFound: true,
				token: { rev: 4, count: 2 },
				turnStatus: "running",
				fields: null,
			},
			since: {
				local: true,
				token: { rev: 6, count: 3 },
				turnStatus: "running",
				change: { anchorId: "a1", tail: [user("u2")] },
				fields: null,
			},
		});
		const view = await source.session({ projectId: "p", sessionId: CHAT });
		expect(view.listedModelId).toBe(model);
		const delta = await source.delta({
			projectId: "p",
			sessionId: CHAT,
			since: { rev: 4, count: 2 },
		});
		expect(delta.mode).toBe("delta");
		if (delta.mode !== "delta") return;
		expect(delta.row.listedModelId).toBe(model);
	});

	it("an app that names the last turn's model without its login: matched to this computer's models, a plan before a paid key, never a guess", async () => {
		const opened = async (
			providers: readonly ("anthropic" | "claude-code")[],
			entry: object = {},
			fields: object | null = null,
		) => {
			const { bridge, server } = setup({
				list: {
					available: true,
					chats: [
						{
							...heldChat,
							complete: true,
							model: "claude-opus-5-6",
							...entry,
						},
					],
				},
				page: {
					local: true,
					chatId: CHAT,
					items: [user("u1")],
					hasOlderItems: false,
					pageFound: true,
					token: { rev: 4, count: 1 },
					turnStatus: "completed",
					fields,
				} as LocalChatPage,
			});
			const source = createLocalSessionSource({
				bridge,
				server,
				computer: async () => ({ providers }),
			});
			return (await source.session({ projectId: "p", sessionId: CHAT }))
				.listedModelId;
		};
		const plan = "local/claude-code/claude-opus-5-6";
		expect(await opened(["claude-code"])).toBe(plan);
		expect(await opened(["anthropic", "claude-code"])).toBe(plan);
		expect(await opened([])).toBe("");
		// A cloud model the server named for it is not what it ran on here.
		expect(
			await opened(["claude-code"], {}, { listedModelId: "claude-opus-5-6" }),
		).toBe("");
	});

	it("the model a chat was last sent on or set to stays its own, over its last turn's", async () => {
		const { source } = setup({
			list: {
				available: true,
				chats: [
					{
						...heldChat,
						complete: true,
						model: "local/claude-code/claude-opus-5-6",
					},
				],
			},
		});
		const view = await source.session({ projectId: "p", sessionId: CHAT });
		expect(view.listedModelId).toBe(FIELDS.listedModelId);
	});

	it("a copy that already holds a cloud model is read as naming none, set at no time, in its view and its row", async () => {
		const { source } = setup({
			list: {
				available: true,
				chats: [{ ...heldChat, complete: true, model: "gpt-6.2-sol" }],
			},
			page: {
				local: true,
				chatId: CHAT,
				items: [user("u1")],
				hasOlderItems: false,
				turnStatus: "completed",
				token: { rev: 1, count: 1 },
				fields: {
					...FIELDS,
					listedModelId: "gpt-6.2-sol",
					listedModelAt: 5,
				},
			} as unknown as LocalChatPage,
		});
		const view = await source.session({ projectId: "p", sessionId: CHAT });
		expect(view.listedModelId).toBe("");
		expect(view.listedModelAt).toBeUndefined();
		expect(view.canSend).toBe(true);
		expect((await source.entries())?.[0]?.model).toBeUndefined();
	});

	it("pages older items and reads whole items locally, else from the server", async () => {
		const { source, server, bridge } = setup({
			page: {
				local: true,
				chatId: CHAT,
				items: [user("u0")],
				hasOlderItems: true,
				pageFound: true,
				token: { rev: 1, count: 1 },
				turnStatus: "completed",
				fields: null,
			},
		});
		const older = await source.older({
			projectId: "p",
			sessionId: CHAT,
			before: "u1",
		});
		expect(older).toEqual({
			items: [expect.objectContaining({ id: "u0" })],
			hasOlderItems: true,
			found: true,
		});
		expect(bridge.page).toHaveBeenCalledWith({ chatId: CHAT, beforeId: "u1" });
		expect(await source.detail({ sessionId: CHAT, itemId: "t1" })).toBe(
			'{"id":"t1"}',
		);
		expect(server.older).not.toHaveBeenCalled();
		await source.detail({ sessionId: OTHER, itemId: "t1" });
		expect(server.detail).toHaveBeenCalledTimes(1);
	});

	it("lists local titles for the sidebar", async () => {
		const { source } = setup();
		expect((await source.titles()).get(CHAT)).toBe("local title");
	});

	it("drives the page's own delta reader unchanged", async () => {
		const { source } = setup({
			since: {
				local: true,
				token: { rev: 6, count: 4 },
				turnStatus: "completed",
				change: { anchorId: "a1", tail: [user("u2"), reply("a2")] },
				fields: FIELDS,
			},
		});
		const reader = createSessionDeltaReader({
			read: (data) => source.delta(data),
		});
		const selection = {
			projectId: "p",
			sessionId: CHAT,
			harnessId: "codex" as const,
		};
		const first = await reader.read(selection);
		expect(first.items.map((item) => item.id)).toEqual(["u1", "a1"]);
		const second = await reader.read(selection);
		expect(second.items.map((item) => item.id)).toEqual([
			"u1",
			"a1",
			"u2",
			"a2",
		]);
	});
});

describe("folders", () => {
	const OPAQUE = "folder:0123456789abcdef01234567";
	it("resolves the server's opaque folder id to the real folder through the computer's list", async () => {
		const { source } = setup({
			list: {
				available: true,
				chats: [],
				folders: { [OPAQUE]: "/Users/me/code/proof-app" },
			},
		});
		expect(await source.resolveFolder(OPAQUE)).toBe("/Users/me/code/proof-app");
		// A real path, or an id this computer does not know, is returned as it is.
		expect(await source.resolveFolder("/Users/me/other")).toBe(
			"/Users/me/other",
		);
		expect(await source.resolveFolder("folder:ffffffffffffffffffffffff")).toBe(
			"folder:ffffffffffffffffffffffff",
		);
	});
});

describe("hiding an imported chat", () => {
	it("asks the app to hide it and reads the list again after", async () => {
		const { bridge, server } = setup();
		const hide = vi.fn(
			async (_input: { chatId: string; hidden: boolean }) => true,
		);
		const source = createLocalSessionSource({
			bridge: { ...bridge, hide },
			server,
			now: () => 0,
		});
		await source.entries();
		expect(bridge.list).toHaveBeenCalledTimes(1);
		expect(await source.archive(CHAT, true)).toBe(true);
		expect(hide).toHaveBeenCalledWith({ chatId: CHAT, hidden: true });
		await source.entries();
		expect(bridge.list).toHaveBeenCalledTimes(2);
		expect(await source.archive(CHAT, false)).toBe(true);
		expect(hide).toHaveBeenLastCalledWith({ chatId: CHAT, hidden: false });
	});

	it("says no in an older app and when the app refuses", async () => {
		const { source } = setup();
		expect(await source.archive(CHAT, true)).toBe(false);
		const { bridge, server } = setup();
		const refusing = createLocalSessionSource({
			bridge: {
				...bridge,
				hide: vi.fn(async (_input: { chatId: string; hidden: boolean }) =>
					Promise.reject(new Error("x")),
				),
			},
			server,
			now: () => 0,
		});
		expect(await refusing.archive(CHAT, true)).toBe(false);
	});
});

it("keeps its copy of the view field names equal to the page's", () => {
	expect([...VIEW_FIELD_KEYS]).toEqual([...SESSION_VIEW_FIELD_KEYS]);
});

describe("isLocalOnly: the same rule as the place toggle (heldRunsHere)", () => {
	const entry = (extra: Record<string, unknown>) => ({
		available: true as const,
		chats: [
			{
				id: CHAT,
				title: "t",
				state: "idle",
				updatedAt: 1,
				itemsRev: 1,
				complete: true,
				...extra,
			},
		],
	});
	// The owner's shape: a Claude Code session imported in bulk into a folder
	// that is one of their projects on this computer (local-only mode): listed
	// under that local project, with no localOnly flag.
	it("is true for an imported session listed under a project of this computer", async () => {
		const { source } = setup({
			list: entry({ folder: "/code/app", projectId: "local-0123456789abcdef" }),
		});
		expect(await source.isLocalOnly(CHAT)).toBe(true);
	});

	it("is true for a chat under a folder with no project, and for one a local-only turn ran", async () => {
		expect(
			await setup({ list: entry({ folder: "/code/app" }) }).source.isLocalOnly(
				CHAT,
			),
		).toBe(true);
		expect(
			await setup({
				list: entry({ folder: "/code/app", projectId: "p1", localOnly: true }),
			}).source.isLocalOnly(CHAT),
		).toBe(true);
	});

	it("is false for a chat the server lists under its own project, and for one moved to the cloud", async () => {
		expect(
			await setup({
				list: entry({ folder: "/code/app", projectId: "p1" }),
			}).source.isLocalOnly(CHAT),
		).toBe(false);
		expect(
			await setup({
				list: entry({ folder: "/code/app", movedToCloud: true }),
			}).source.isLocalOnly(CHAT),
		).toBe(false);
	});

	it("names no project for a chat that moved to the cloud: the server lists it under another", async () => {
		const entry = {
			id: CHAT,
			title: "local title",
			projectId: "local-1",
			state: "idle" as const,
			updatedAt: 1,
			itemsRev: 4,
			complete: true,
		};
		const here = setup({ list: { available: true, chats: [entry] } });
		expect(await here.source.projectOf(CHAT)).toBe("local-1");
		const moved = setup({
			list: { available: true, chats: [{ ...entry, movedToCloud: true }] },
		});
		expect(await moved.source.projectOf(CHAT)).toBeUndefined();
	});
});
