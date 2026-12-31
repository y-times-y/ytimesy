import { afterEach, describe, expect, it, vi } from "vitest";

import { localRouteId } from "#/domain/local-route";

const CHAT = "11111111-1111-4111-8111-111111111111";
const MESSAGE = "33333333-3333-4333-8333-333333333333";

const bridge = vi.hoisted(() => ({
	current: undefined as undefined | Record<string, unknown>,
}));
vi.mock("#/domain/desktop-bridge", () => ({
	desktopBridge: () => (bridge.current ? { chats: bridge.current } : undefined),
}));
vi.mock("./codex-session.fn", () => ({
	getCodexSession: vi.fn(),
	getCodexSessionDelta: vi.fn(),
	getOlderSessionItems: vi.fn(),
	getQueuedMessages: vi.fn(async () => []),
	getSessionItemDetail: vi.fn(),
}));

const page = {
	local: true,
	chatId: CHAT,
	items: [{ kind: "userMessage", id: MESSAGE, text: "hi" }],
	hasOlderItems: false,
	pageFound: true,
	turnStatus: "running",
	token: { rev: 2, count: 1 },
	fields: {
		canSend: true,
		connection: { status: "connected" },
		models: [],
		listedModelId: "m",
		workspaceId: "w",
	},
	branch: null,
};

function wiredBridge(
	send: (input: unknown) => Promise<unknown>,
	held: Record<string, unknown> = {},
) {
	const calls: string[] = [];
	bridge.current = {
		list: vi.fn(async () => ({
			available: true,
			chats: [
				{
					id: CHAT,
					title: "t",
					state: "idle",
					updatedAt: 1,
					itemsRev: 2,
					complete: true,
					...held,
				},
			],
		})),
		page: vi.fn(async () => page),
		since: vi.fn(),
		detail: vi.fn(),
		blob: vi.fn(),
		rememberView: vi.fn(async () => true),
		send: vi.fn(async (input: unknown) => {
			calls.push("send");
			return send(input);
		}),
	};
	return calls;
}

afterEach(() => {
	bridge.current = undefined;
	vi.resetModules();
	vi.restoreAllMocks();
});

const SEND = {
	chatId: CHAT,
	projectId: "p",
	harnessId: "h",
	text: "hi",
	modelId: localRouteId("anthropic", "claude-x"),
	messageId: MESSAGE,
	serverOnly: undefined as string | undefined,
};

describe("a send from the desktop on this computer", () => {
	it("starts here, and never marks the chat as a server send first (the mark pins reads to the server and declined this very send)", async () => {
		const calls = wiredBridge(async () => ({ started: true }));
		const source = await import("./session-source");
		const viaServer = vi.fn(async () => ({ via: "server" }));
		const view = await source.sendOnThisComputerOrServer({
			...SEND,
			viaServer,
		});
		expect(calls).toEqual(["send"]);
		expect(viaServer).not.toHaveBeenCalled();
		expect(view).toMatchObject({ agentSessionId: CHAT, turnStatus: "running" });
		// A later read of the chat is still served by the local copy.
		const list = bridge.current?.list as ReturnType<typeof vi.fn>;
		const reading = await source.readSession({
			data: { sessionId: CHAT } as never,
		});
		expect(reading).toMatchObject({ agentSessionId: CHAT });
		expect(list).toHaveBeenCalled();
	});

	it("goes the server's way when the app declines, and then the chat reads from the server until the local copy holds the message", async () => {
		const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
		const calls = wiredBridge(async () => ({
			started: false,
			reason: "route-changed",
		}));
		const source = await import("./session-source");
		const viaServer = vi.fn(async () => ({ via: "server" }));
		const view = await source.sendOnThisComputerOrServer({
			...SEND,
			viaServer,
		});
		expect(calls).toEqual(["send"]);
		expect(view).toEqual({ via: "server" });
		// The reason is logged, with no content.
		const line = info.mock.calls.map((call) => call.join(" ")).join("\n");
		expect(line).toContain("local-send");
		expect(line).toContain("app-declined:route-changed");
		expect(line).not.toContain(SEND.text);
		expect(line).not.toContain(CHAT);
	});

	it("forgets a server send that failed, so the next send can start on this computer again", async () => {
		vi.spyOn(console, "info").mockImplementation(() => undefined);
		let answer: unknown = { started: false, reason: "claude-code" };
		const calls = wiredBridge(async () => answer);
		const source = await import("./session-source");
		const other = "55555555-5555-4555-8555-555555555555";
		await expect(
			source.sendOnThisComputerOrServer({
				...SEND,
				messageId: other,
				viaServer: async () => {
					throw new Error("Session is not available.");
				},
			}),
		).rejects.toThrow("Session is not available.");
		// The failed message is in no copy: it must not pin the chat to the server.
		answer = { started: true };
		const viaServer = vi.fn(async () => ({ via: "server" }));
		const view = await source.sendOnThisComputerOrServer({
			...SEND,
			viaServer,
		});
		expect(calls).toEqual(["send", "send"]);
		expect(viaServer).not.toHaveBeenCalled();
		expect(view).toMatchObject({ agentSessionId: CHAT });
	});

	it("names the chat's own project to the server send (the page may still show another project)", async () => {
		vi.spyOn(console, "info").mockImplementation(() => undefined);
		wiredBridge(async () => ({ started: false, reason: "claude-code" }), {
			projectId: "chat-project",
			folder: "/code/app",
		});
		const source = await import("./session-source");
		const viaServer = vi.fn(async (_held?: { projectId?: string }) => ({
			via: "server",
		}));
		await source.sendOnThisComputerOrServer({ ...SEND, viaServer });
		expect(viaServer).toHaveBeenCalledWith({ projectId: "chat-project" });
	});

	it("says plainly that Claude Code cannot continue a chat whose messages stay on this computer (the server's refusal names another computer)", async () => {
		vi.spyOn(console, "info").mockImplementation(() => undefined);
		wiredBridge(async () => ({ started: false, reason: "claude-code" }));
		const source = await import("./session-source");
		const { DEVICE_CONTENT_HOME_REFUSAL } = await import(
			"#/domain/content-home"
		);
		await expect(
			source.sendOnThisComputerOrServer({
				...SEND,
				modelId: localRouteId("claude-code", "opus"),
				viaServer: async () => {
					throw new Error(DEVICE_CONTENT_HOME_REFUSAL);
				},
			}),
		).rejects.toThrow(source.CLAUDE_CODE_DEVICE_CHAT_REFUSAL);
	});

	it("hands the app the files of a send, and the server never sees them", async () => {
		const seen: unknown[] = [];
		wiredBridge(async (input) => {
			seen.push(input);
			return { started: true };
		});
		const source = await import("./session-source");
		const viaServer = vi.fn(async () => ({ via: "server" }));
		const attachments = [
			{ name: "a.txt", mediaType: "text/plain", base64: "aGk=" },
		];
		await source.sendOnThisComputerOrServer({
			...SEND,
			attachments,
			viaServer,
		});
		expect(seen).toEqual([expect.objectContaining({ attachments })]);
		expect(viaServer).not.toHaveBeenCalled();
	});

	it("shows a message the computer queued behind a running turn, and never sends it the server's way", async () => {
		const calls = wiredBridge(async () => ({
			started: false,
			queued: true,
			position: 1,
		}));
		const waiting = {
			kind: "userMessage",
			id: "44444444-4444-4444-8444-444444444444",
			text: "later",
			queued: true,
		};
		(bridge.current as { queued: unknown }).queued = vi.fn(async () => [
			waiting,
		]);
		const source = await import("./session-source");
		const viaServer = vi.fn(async () => ({ via: "server" }));
		const view = (await source.sendOnThisComputerOrServer({
			...SEND,
			viaServer,
		})) as unknown as { items: { id: string; queued?: boolean }[] };
		expect(calls).toEqual(["send"]);
		expect(viaServer).not.toHaveBeenCalled();
		expect(view.items.find((item) => item.id === waiting.id)).toMatchObject({
			queued: true,
		});
	});

	it.each([["environment-setup", "environment-setup"]])(
		"never asks the app for a send that only the server can do (%s)",
		async (_name, serverOnly) => {
			const info = vi
				.spyOn(console, "info")
				.mockImplementation(() => undefined);
			const calls = wiredBridge(async () => ({ started: true }));
			const source = await import("./session-source");
			const viaServer = vi.fn(async () => ({ via: "server" }));
			await source.sendOnThisComputerOrServer({
				...SEND,
				serverOnly,
				viaServer,
			});
			expect(calls).toEqual([]);
			expect(viaServer).toHaveBeenCalledTimes(1);
			expect(info.mock.calls.join(" ")).toContain(
				`page-server-only:${serverOnly}`,
			);
		},
	);

	it("says why a chat that the page does not read from the store is sent the server's way", async () => {
		const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
		const calls = wiredBridge(async () => ({ started: true }));
		vi.mocked(
			bridge.current?.list as ReturnType<typeof vi.fn>,
		).mockResolvedValue({
			available: true,
			chats: [],
		});
		const source = await import("./session-source");
		const viaServer = vi.fn(async () => ({ via: "server" }));
		await source.sendOnThisComputerOrServer({ ...SEND, viaServer });
		expect(calls).toEqual([]);
		expect(viaServer).toHaveBeenCalledTimes(1);
		expect(info.mock.calls.join(" ")).toContain("not-held-whole");
	});

	it("is the server's send without the bridge, silently", async () => {
		const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
		const source = await import("./session-source");
		const viaServer = vi.fn(async () => ({ via: "server" }));
		expect(
			await source.sendOnThisComputerOrServer({ ...SEND, viaServer }),
		).toEqual({ via: "server" });
		expect(info).not.toHaveBeenCalled();
	});
});

describe("the sidebar's list after a send on this computer", () => {
	const listening = () => {
		const page = new EventTarget();
		vi.stubGlobal("window", page);
		return page;
	};
	afterEach(() => vi.unstubAllGlobals());

	it("is read again once the computer has the message, past a read that began before it was taken", async () => {
		const page = listening();
		const clock = vi.spyOn(Date, "now");
		const chat = {
			id: CHAT,
			state: "idle",
			updatedAt: 1,
			itemsRev: 2,
			complete: true,
		};
		const list = vi.fn();
		list.mockResolvedValueOnce({ available: true, chats: [] });
		// Under way while the computer takes the message: it does not hold the chat.
		list.mockImplementationOnce(async () => {
			await new Promise((resolve) => setTimeout(resolve, 300));
			return { available: true, chats: [] };
		});
		list.mockResolvedValue({
			available: true,
			chats: [{ ...chat, title: "hi", projectId: "folder-project" }],
		});
		const source = await import("./session-source");
		wiredBridge(async () => {
			// The page's list is older than it trusts, and it looks again.
			clock.mockReturnValue(Date.now() + 60_000);
			void source.readLocalChatEntries();
			await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(2));
			return { started: true };
		});
		if (bridge.current) bridge.current.list = list;
		let after: ReturnType<typeof source.readLocalChatEntries> | undefined;
		page.addEventListener(source.LOCAL_MESSAGE_TAKEN, () => {
			after = source.readLocalChatEntries();
		});
		await source.sendOnThisComputerOrServer({
			...SEND,
			newChat: { projectId: "folder-project", folder: "/code/app" },
			viaServer: vi.fn(),
		});
		expect(await after).toMatchObject([
			{ id: CHAT, title: "hi", projectId: "folder-project" },
		]);
	});

	it("is read again when a turn starts or ends here, once each, not at every step", async () => {
		const page = listening();
		const list = vi.fn(async () => ({ available: true, chats: [] }));
		wiredBridge(async () => ({ started: true }));
		if (bridge.current) bridge.current.list = list;
		const source = await import("./session-source");
		await source.readLocalChatEntries();
		const reads: Promise<unknown>[] = [];
		page.addEventListener(source.LOCAL_TURN_CHANGED, () =>
			reads.push(source.readLocalChatEntries()),
		);
		for (const turn of ["running", "running", "ended", "running"] as const) {
			source.noteLocalTurn(CHAT, turn);
			await new Promise((resolve) => setTimeout(resolve));
			await Promise.all(reads);
		}
		expect(reads).toHaveLength(3);
		expect(list).toHaveBeenCalledTimes(4);
	});

	it("is left alone when the computer did not take the message", async () => {
		vi.spyOn(console, "info").mockImplementation(() => undefined);
		const page = listening();
		wiredBridge(async () => ({ started: false, reason: "route-changed" }));
		const source = await import("./session-source");
		const heard = vi.fn();
		page.addEventListener(source.LOCAL_MESSAGE_TAKEN, heard);
		await source.sendOnThisComputerOrServer({
			...SEND,
			viaServer: vi.fn(async () => ({ via: "server" })),
		});
		expect(heard).not.toHaveBeenCalled();
	});
});

describe("the first message of a chat only this computer holds", () => {
	it("opens the chat on this computer with its folder project and is never sent the server's way, even when the app declines", async () => {
		const sent: unknown[] = [];
		wiredBridge(
			async (input) => {
				sent.push(input);
				return { started: false, reason: "off" };
			},
			// In the store under a folder, with no project: the server has no record.
			{ folder: "/f" },
		);
		// It did not take the message, so its copy of the chat does not hold it.
		if (bridge.current)
			bridge.current.page = vi.fn(async () => ({ ...page, items: [] }));
		const { sendOnThisComputerOrServer } = await import("./session-source");
		const viaServer = vi.fn(async () => "server");
		await expect(
			sendOnThisComputerOrServer({
				...SEND,
				newChat: { projectId: "p-folder", folder: "/f" },
				viaServer,
			}),
		).rejects.toThrow(/could not be continued on this computer/);
		expect(viaServer).not.toHaveBeenCalled();
		expect(sent[0]).toMatchObject({
			chatId: CHAT,
			newChat: { projectId: "p-folder", folder: "/f" },
		});
	});
});

describe("a chat the server also lists", () => {
	it("still goes the server's way when the app declines the send", async () => {
		vi.spyOn(console, "info").mockImplementation(() => undefined);
		wiredBridge(async () => ({ started: false, reason: "route-changed" }), {
			folder: "/f",
			projectId: "p1",
		});
		const { sendOnThisComputerOrServer } = await import("./session-source");
		const viaServer = vi.fn(async () => ({ via: "server" }));
		expect(await sendOnThisComputerOrServer({ ...SEND, viaServer })).toEqual({
			via: "server",
		});
	});
});

describe("a browser that is given a chat on a computer already open", () => {
	// The server renders the open chat and nothing reads it again: its view is
	// the content-free one, so the page has to ask for the computer's copy itself.
	it("must read it live once, and only a browser (the desktop reads its own store)", async () => {
		const source = await import("./session-source");
		const onComputer = { agentSessionId: CHAT, contentHome: "device" } as never;
		expect(source.needsLiveRead(onComputer)).toBe(true);
		expect(source.needsLiveRead({ agentSessionId: CHAT } as never)).toBe(false);
		expect(source.needsLiveRead({ contentHome: "device" } as never)).toBe(
			false,
		);
		bridge.current = {};
		expect(source.needsLiveRead(onComputer)).toBe(false);
	});

	it("the desktop never reads a chat live, not even in the moment before the app says its store is open (a reload loaded the thread blank because the page asked the server then)", async () => {
		const source = await import("./session-source");
		bridge.current = { state: () => new Promise(() => undefined) };
		expect(
			source.needsLiveRead({
				agentSessionId: CHAT,
				contentHome: "device",
			} as never),
		).toBe(false);
	});
});

describe("a browser that learns late that a chat is on a computer", () => {
	it("never takes the server's empty record of it for the chat (the read began before the computer's list came)", async () => {
		const server = await import("./codex-session.fn");
		const source = await import("./session-source");
		let answer: (view: unknown) => void = () => undefined;
		vi.mocked(server.getCodexSession).mockReturnValue(
			new Promise((resolve) => {
				answer = resolve;
			}) as never,
		);
		// The computer does not answer either.
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => new Response("", { status: 504 })),
		);
		const read = source.readSession({
			data: { projectId: "p", sessionId: CHAT, harnessId: "api" },
		} as never);
		await source.noteComputerChat(CHAT, "device");
		answer({ agentSessionId: CHAT, items: [], turnStatus: "idle" });
		await expect(read).rejects.toThrow();
		vi.unstubAllGlobals();
	});
});

describe("a read the server answered while this computer's store opened", () => {
	const EMPTY = { agentSessionId: CHAT, items: [], contentHome: "device" };
	it("is made again on this computer: the server's record of its chat is empty", async () => {
		wiredBridge(async () => ({ accepted: true }));
		let opened: (state: { active: boolean }) => void = () => {};
		Object.assign(bridge.current as object, {
			state: () => new Promise((done) => (opened = done as never)),
			onState: vi.fn(),
		});
		const source = await import("./session-source");
		const server = await import("./codex-session.fn");
		let answer: (view: unknown) => void = () => {};
		vi.mocked(server.getCodexSession).mockReturnValue(
			new Promise((done) => (answer = done)) as never,
		);
		const view = source.readSession({
			data: { projectId: "p", sessionId: CHAT, harnessId: "api" } as never,
		});
		opened({ active: true });
		await new Promise((done) => setTimeout(done, 0));
		answer(EMPTY);
		expect((await view).items).toHaveLength(1);
	});
	it("stands while the store is still closed", async () => {
		wiredBridge(async () => ({ accepted: true }));
		Object.assign(bridge.current as object, {
			state: () => new Promise(() => {}),
			onState: vi.fn(),
		});
		const source = await import("./session-source");
		const server = await import("./codex-session.fn");
		vi.mocked(server.getCodexSession).mockResolvedValue(EMPTY as never);
		const view = await source.readSession({
			data: { projectId: "p", sessionId: CHAT, harnessId: "api" } as never,
		});
		expect(view.items).toHaveLength(0);
	});
});

describe("typing in a chat here", () => {
	it("names a new chat's folder, asks once while typing goes on, and again after it was ended", async () => {
		const ready = vi.fn(async () => true);
		bridge.current = { ready };
		const { readyOnComputer, endReadyOnComputer } = await import(
			"./session-source"
		);
		const chatId = "44444444-4444-4444-8444-444444444444";
		const picked = { modelId: "local/claude-code/m", newIn: "/work/app" };
		readyOnComputer(chatId, picked);
		readyOnComputer(chatId, picked);
		expect(ready.mock.calls).toEqual([[{ chatId, ...picked }]]);
		readyOnComputer(chatId, { ...picked, newIn: "/work/other" });
		expect(ready).toHaveBeenCalledTimes(2);
		endReadyOnComputer(chatId);
		readyOnComputer(chatId, picked);
		expect(ready).toHaveBeenCalledTimes(4);
	});
});
