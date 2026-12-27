import { describe, expect, it } from "vitest";
import type { LocalHelperListEntry } from "./local-chat-reads";
import { localHelperTasks } from "./local-helper-tasks";
import type { SessionItem } from "./session-item";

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
	updatedAt: 1_700_000_000_000,
	...over,
});
const agentText = (text: string) =>
	({ kind: "agentMessage", id: "m1", text }) as unknown as SessionItem;

describe("localHelperTasks", () => {
	it("carries the model and reasoning level each helper runs at", () => {
		const [task] = localHelperTasks({
			rootId: "root",
			helpers: [
				helper({ modelId: "local/codex/gpt-6-luna", reasoning: "low" }),
			],
			pages: new Map(),
			harnessId: "api",
		});
		expect(task).toMatchObject({
			listedModelId: "local/codex/gpt-6-luna",
			subagent: { reasoning: "low" },
		});
	});
	it("shows a chat's helpers as the agent panel's tasks, from the app's own store", () => {
		const tasks = localHelperTasks({
			rootId: "root",
			helpers: [helper(), helper({ id: "other", rootId: "elsewhere" })],
			pages: new Map([
				["h1", { items: [agentText("4 files")], turnStatus: "running" }],
			]),
			harnessId: "codex",
		});
		expect(tasks).toHaveLength(1);
		expect(tasks[0]).toMatchObject({
			id: "h1",
			parentSessionId: "root",
			title: "Count files",
			status: "working",
			depth: 1,
			access: "read_only",
			placement: "shared",
			turnStatus: "running",
		});
		expect(tasks[0]?.local).toBe(true);
		expect(tasks[0]?.subagent?.role).toBe("researcher");
		expect(tasks[0]?.items).toHaveLength(1);
	});
	it("gives a writer its own workspace and write access", () => {
		const [task] = localHelperTasks({
			rootId: "root",
			helpers: [helper({ role: "writer" })],
			pages: new Map(),
			harnessId: "codex",
		});
		expect(task).toMatchObject({ access: "read_write", placement: "fresh" });
		expect(task?.subagent?.vm).toBe("fork");
	});
	it("says what a waiting helper waits for", () => {
		const [task] = localHelperTasks({
			rootId: "root",
			helpers: [
				helper({
					taskState: "waiting",
					waitingFor: "Waiting for the CI run",
				}),
			],
			pages: new Map(),
			harnessId: "api",
		});
		expect(task).toMatchObject({
			status: "waiting",
			summary: "Waiting for the CI run",
		});
	});

	it("says a helper the app closed on was interrupted, never running", () => {
		const [task] = localHelperTasks({
			rootId: "root",
			helpers: [helper({ taskState: "working", interrupted: true })],
			pages: new Map(),
			harnessId: "codex",
		});
		expect(task?.status).toBe("failed");
		expect(task?.summary).toMatch(/interrupted/i);
	});
	it("counts a nested helper's depth through its parents", () => {
		const tasks = localHelperTasks({
			rootId: "root",
			helpers: [
				helper(),
				helper({ id: "h2", parentId: "h1", title: "Deeper" }),
			],
			pages: new Map(),
			harnessId: "codex",
		});
		expect(tasks.find((t) => t.id === "h2")?.depth).toBe(2);
	});
	it("maps done and failed states, oldest update first", () => {
		const tasks = localHelperTasks({
			rootId: "root",
			helpers: [
				helper({ id: "b", taskState: "failed", updatedAt: 2 }),
				helper({ id: "a", taskState: "done", updatedAt: 1 }),
			],
			pages: new Map(),
			harnessId: "codex",
		});
		expect(tasks.map((t) => [t.id, t.status])).toEqual([
			["a", "done"],
			["b", "failed"],
		]);
	});
});
