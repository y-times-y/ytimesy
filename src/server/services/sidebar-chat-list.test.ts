import { describe, expect, it, vi } from "vitest";
import { sidebarChatList } from "./sidebar-chat-list";

const context = { desktop: false, localOnly: false };
const rows = (...ids: string[]) => ids.map((id) => ({ id })) as never;
const set = (...ids: string[]) => ({ ids, cloudId: null, computers: [] });

describe("sidebarChatList", () => {
	it("reads the threads and the Super agents at the same time", async () => {
		let release = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		const list = vi.fn(async () => rows("y2", "a"));
		const done = sidebarChatList("u", "p", context, {
			list,
			ySquaredSet: async () => {
				await held;
				return set("y2");
			},
		});
		expect(list).toHaveBeenCalledOnce();
		release();
		expect(await done).toEqual({
			sessions: [{ id: "y2" }, { id: "a" }],
			ySquaredIds: ["y2"],
		});
		expect(list).toHaveBeenCalledOnce();
	});

	it("reads again when a Super agent was made meanwhile", async () => {
		const list = vi
			.fn()
			.mockResolvedValueOnce(rows("a"))
			.mockResolvedValueOnce(rows("new", "a"));
		const result = await sidebarChatList("u", "p", context, {
			list,
			ySquaredSet: async () => set("new"),
		});
		expect(result.sessions.map((session) => session.id)).toEqual(["new", "a"]);
	});

	it("a failed Super agent read still lists the threads; a failed list fails", async () => {
		const failing = async () => {
			throw new Error("no database");
		};
		expect(
			await sidebarChatList("u", "p", context, {
				list: async () => rows("a"),
				ySquaredSet: failing,
			}),
		).toEqual({ sessions: [{ id: "a" }], ySquaredIds: [] });
		await expect(
			sidebarChatList("u", "p", context, {
				list: failing,
				ySquaredSet: async () => set(),
			}),
		).rejects.toThrow("no database");
	});
});
