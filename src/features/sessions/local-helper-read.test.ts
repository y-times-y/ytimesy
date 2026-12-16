import { describe, expect, it, vi } from "vitest";
import type {
	LocalChatList,
	LocalHelperListEntry,
} from "#/domain/local-chat-reads";
import type { SessionItem } from "#/domain/session-item";
import { computerHelperTasks, readLocalHelperTasks } from "./local-helper-read";

const helper = (
	over: Partial<LocalHelperListEntry> = {},
): LocalHelperListEntry => ({
	id: "h1",
	parentId: "root",
	rootId: "root",
	role: "researcher",
	title: "Count files",
	taskState: "working",
	interrupted: false,
	updatedAt: 1,
	...over,
});
const page = (items: SessionItem[]) => ({
	local: true as const,
	chatId: "h1",
	items,
	hasOlderItems: false,
	pageFound: true,
	token: {} as never,
	turnStatus: "running" as const,
	fields: null,
});

describe("readLocalHelperTasks", () => {
	it("reads a chat's helpers and their transcripts from the app, and asks no server", async () => {
		const list = vi.fn(
			async (): Promise<LocalChatList> => ({
				available: true,
				chats: [],
				helpers: [helper(), helper({ id: "x", rootId: "elsewhere" })],
			}),
		);
		const pageRead = vi.fn(async () =>
			page([
				{ kind: "agentMessage", id: "m", text: "4" } as unknown as SessionItem,
			]),
		);
		const tasks = await readLocalHelperTasks(
			{ list, page: pageRead },
			"root",
			"codex",
		);
		expect(tasks).toHaveLength(1);
		expect(tasks?.[0]?.items).toHaveLength(1);
		expect(pageRead).toHaveBeenCalledTimes(1);
		expect(pageRead).toHaveBeenCalledWith({ chatId: "h1", turns: 3 });
	});
	it("answers null for a chat with no local helpers, so the server's read goes on", async () => {
		const tasks = await readLocalHelperTasks(
			{
				list: async () => ({ available: true, chats: [], helpers: [] }),
				page: async () => page([]),
			},
			"root",
			"codex",
		);
		expect(tasks).toBeNull();
	});
	it("answers null when the app is off or older, and when the list fails", async () => {
		expect(
			await readLocalHelperTasks(
				{
					list: async () => ({ available: false }),
					page: async () => page([]),
				},
				"root",
				"codex",
			),
		).toBeNull();
		expect(
			await readLocalHelperTasks(
				{
					list: async () => {
						throw new Error("bridge");
					},
					page: async () => page([]),
				},
				"root",
				"codex",
			),
		).toBeNull();
	});
	it("keeps a helper whose transcript cannot be read, with no items", async () => {
		const tasks = await readLocalHelperTasks(
			{
				list: async () => ({
					available: true,
					chats: [],
					helpers: [helper()],
				}),
				page: async () => ({ local: false, reason: "absent" }),
			},
			"root",
			"codex",
		);
		expect(tasks).toHaveLength(1);
		expect(tasks?.[0]?.items).toEqual([]);
	});
});

describe("a computer's helpers read by a browser", () => {
	it("are the same tasks the app makes from its store, and none when the computer has none", () => {
		const helper = {
			id: "h1",
			parentId: "lead",
			rootId: "lead",
			role: "researcher",
			title: "Read the readme",
			taskState: "done",
			interrupted: false,
			updatedAt: 1,
		};
		const tasks = computerHelperTasks(
			{ helpers: [helper], pages: { h1: { items: [], turnStatus: "idle" } } },
			"lead",
			"api" as never,
		);
		expect(tasks?.map((task) => [task.id, task.status])).toEqual([
			["h1", "done"],
		]);
		expect(computerHelperTasks(null, "lead", "api" as never)).toBeNull();
		expect(
			computerHelperTasks({ helpers: [], pages: {} }, "lead", "api" as never),
		).toBeNull();
	});
});
