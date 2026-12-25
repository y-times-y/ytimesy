import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({ Keyboard: { dismiss() {} } }));
vi.mock("@/lib/storage", () => ({ readStored: () => null, writeStored() {} }));
vi.mock("@/stores/app", () => ({ useApp: { subscribe() {} } }));

const { leaveChat, nameChat, newThread, openChat, startingProject, useHere } =
	await import("@/stores/here");

const project = (id: string) => ({ id, fullName: `acme/${id}`, branch: "main" });

describe("the thread on screen", () => {
	it("starts in the last project, else the most recently active, else the first", () => {
		const projects = [project("a"), project("b"), project("c")];
		const chats = [{ projectId: "b" }];
		expect(startingProject(projects, chats, "c")?.id).toBe("c");
		expect(startingProject(projects, chats, "gone")?.id).toBe("b");
		expect(startingProject(projects, [], null)?.id).toBe("a");
		expect(startingProject([], [], "a")).toBeUndefined();
	});
	it("gives each opening a fresh screen, but not a new thread's first message", () => {
		newThread("a");
		const { opened } = useHere.getState();
		nameChat("one");
		expect(useHere.getState()).toMatchObject({ chatId: "one", opened });
		openChat({ id: "one", projectId: "a" });
		expect(useHere.getState().opened).toBe(opened);
		openChat({ id: "two", projectId: "b" });
		expect(useHere.getState()).toMatchObject({ projectId: "b", chatId: "two", typing: false, opened: opened + 1 });
	});
	it("leaves an archived thread only when it is the one on screen", () => {
		openChat({ id: "two", projectId: "b" });
		leaveChat({ id: "other", projectId: "b" });
		expect(useHere.getState().chatId).toBe("two");
		leaveChat({ id: "two", projectId: "b" });
		expect(useHere.getState()).toMatchObject({ projectId: "b", chatId: null });
	});
});
