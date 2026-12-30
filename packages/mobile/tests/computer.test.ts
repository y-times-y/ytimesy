import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ postLines: vi.fn() }));
vi.mock("@/lib/api", () => {
	class ApiError extends Error {
		constructor(readonly kind: string, message: string) {
			super(message);
		}
	}
	return { ApiError, postLines: mocks.postLines };
});

import type { Computer } from "@/lib/computer";

const { askComputer, computerHome, lastLine } = await import("@/lib/computer");

const DEVICE: Computer = { id: "11111111-1111-4111-8111-111111111111", name: "MacBook", online: true, remoteReads: true, capabilities: { providers: ["claude-code"] } };
const place = { device: DEVICE, folderId: "folder-1" };
const PROJECT = "local-0123456789abcdef";
const user = (id: string, more = {}) => ({ kind: "userMessage", id, text: id, ...more });
const lines = (data: unknown) => `${JSON.stringify({ t: "result", data })}\n${JSON.stringify({ t: "end" })}\n`;
let page: Record<string, unknown>;

beforeEach(() => {
	page = { items: [{ position: 0, rev: 1, item: user("first") }], hasOlderItems: true, state: "idle", model: "local/claude-code/claude-opus-5-5" };
	mocks.postLines.mockReset();
	mocks.postLines.mockImplementation(async () => lines(page));
});
const asked = () => mocks.postLines.mock.calls.map(([path, body]) => ({ path, ...body }));

describe("a computer's answer", () => {
	it("is the result line, once the stream has ended", () => {
		expect(lastLine(lines({ ok: 1 }))).toEqual({ ok: 1 });
	});
	it("is a failure when the stream stops early", () => {
		expect(() => lastLine(`${JSON.stringify({ t: "result", data: 1 })}\n`)).toThrow("stopped answering");
	});
	it("says a refusal in words", () => {
		expect(() => lastLine(`${JSON.stringify({ t: "error", code: "denied" })}\n`)).toThrow("did not allow this phone");
	});
});

describe("a computer's projects and threads", () => {
	const row = { id: "chat-1", title: "Fix login", state: "running", updatedAt: 1_000 };
	const answer = {
		rows: [{ ...row, projectId: PROJECT, group: "app" }, { ...row, id: "chat-2", state: "idle", group: "notes" }, { ...row, id: "agent", role: "y2" as const, projectId: PROJECT }],
		groups: [],
		folders: [{ id: "folder-2", name: "notes" }],
		projects: [{ id: PROJECT, name: "app", y2: true, y2ChatId: "agent", folderId: "folder-1" }],
	};
	it("are listed with the computer that holds them", () => {
		const home = computerHome(DEVICE, answer);
		expect(home.chats.map(({ id, turnStatus, role, computerName, executionPlace }) => [id, turnStatus, role, computerName, executionPlace])).toEqual([
			["chat-1", "running", undefined, "MacBook", "device"],
			["agent", "running", "y2", "MacBook", "device"],
			["chat-2", "completed", undefined, "MacBook", "device"],
		]);
		expect(home.projects.map(({ name, computer }) => [name, computer?.device.id, computer?.folderId])).toEqual([
			["app", DEVICE.id, "folder-1"],
			["notes", DEVICE.id, "folder-2"],
		]);
		// Every thread is in a project that is listed.
		const ids = new Set(home.projects.map(({ id }) => id));
		expect(home.chats.every(({ projectId }) => ids.has(projectId))).toBe(true);
	});
	it("two folders of one name offer no place to start", () => {
		const home = computerHome(DEVICE, { ...answer, folders: [...answer.folders, { id: "folder-3", name: "notes" }] });
		expect(home.projects.find(({ name }) => name === "notes")?.computer?.folderId).toBeUndefined();
	});
});

describe("a thread on a computer", () => {
	it("reads as the server's do, what waits there last", async () => {
		page.queued = [user("later")];
		const { view } = (await askComputer(place, "readChat", { sessionId: "chat-1" })) as { view: Record<string, unknown> };
		expect(view).toMatchObject({ agentSessionId: "chat-1", turnStatus: "completed", hasOlderItems: true, canSend: true, listedModelId: page.model });
		expect(view.items).toEqual([user("first"), user("later", { queued: true })]);
		expect((view.models as { id: string }[]).every(({ id }) => id.startsWith("local/claude-code/"))).toBe(true);
		expect(asked()[0]).toMatchObject({ path: "/api/local-live/read", sessionId: "chat-1", deviceId: DEVICE.id, op: "page" });
	});
	it("one that moved to the cloud is not shown from here", async () => {
		page.moved = true;
		await expect(askComputer(place, "readChat", { sessionId: "chat-1" })).rejects.toThrow("moved to the cloud");
	});
	it("older messages say when the history was rewritten", async () => {
		page = { items: [], restart: true };
		expect(await askComputer(place, "olderItems", { sessionId: "chat-1", before: "first" })).toMatchObject({ found: false });
	});
	it("a message goes to the computer, and shows until its copy has it", async () => {
		const send = { sessionId: "chat-1", text: "go", modelId: "local/claude-code/x", userMessageId: "message-1", variant: "high" };
		const view = (await askComputer(place, "send", send)) as { items: unknown[]; turnStatus: string };
		expect(asked()[0]).toMatchObject({ path: "/api/local-live/computer", op: "send", chatId: "chat-1", messageId: "message-1", payload: { v: 1, text: "go", modelId: "local/claude-code/x", variant: "high" } });
		expect(asked()[0].args).toBeUndefined();
		expect(view.items).toEqual([user("first"), { kind: "userMessage", id: "message-1", text: "go", sending: true }]);
		expect(view.turnStatus).toBe("running");
		page.items = [{ position: 0, rev: 1, item: user("first") }, { position: 1, rev: 2, item: user("message-1") }];
		const read = (await askComputer(place, "readChat", { sessionId: "chat-1" })) as { view: { items: unknown[]; turnStatus: string } };
		expect(read.view.items).toHaveLength(2);
		expect(read.view.turnStatus).toBe("completed");
	});
	it("a sent message is not lost when the read after it fails", async () => {
		mocks.postLines.mockImplementation(async (path: string) => {
			if (path.endsWith("/read")) throw new Error("No connection.");
			return lines({ status: "accepted" });
		});
		const view = (await askComputer(place, "send", { sessionId: "chat-9", text: "go", modelId: "m", userMessageId: "message-9" })) as { items?: unknown[]; turnStatus: string };
		// No items: the screen keeps the ones it has.
		expect(view).toMatchObject({ turnStatus: "running" });
		expect(view.items).toBeUndefined();
	});
	it("a new one asks the computer for its place first", async () => {
		mocks.postLines.mockImplementation(async (_path: string, body: { op: string }) => lines(body.op === "place" ? { chatId: "chat-new" } : { items: [], state: "running" }));
		const view = (await askComputer(place, "send", { projectId: PROJECT, text: "go", modelId: "m", userMessageId: "message-2", createNew: true })) as { agentSessionId: string };
		const newChat = { projectId: PROJECT, folderId: "folder-1" };
		expect(asked().slice(0, 2)).toMatchObject([{ op: "place", args: { newChat } }, { op: "send", chatId: "chat-new", args: { newChat } }]);
		expect(view.agentSessionId).toBe("chat-new");
	});
	it("images are refused before anything is sent", async () => {
		await expect(askComputer(place, "send", { sessionId: "chat-1", text: "go", modelId: "m", attachments: [{}] })).rejects.toThrow("text only");
		expect(mocks.postLines).not.toHaveBeenCalled();
	});
	it("a waiting message is removed and sent there", async () => {
		await askComputer(place, "removeQueued", { sessionId: "chat-1", messageId: "message-3" });
		await askComputer(place, "releaseQueued", { sessionId: "chat-1", messageId: "message-3" });
		expect(asked().map(({ op, args, messageId }) => [op, args?.act, messageId])).toEqual([["queued", "remove", "message-3"], ["queued", "send", "message-3"]]);
	});
});
