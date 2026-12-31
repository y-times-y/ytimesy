import { expect, it } from "vitest";
import { folderGroupProject } from "#/domain/local-thread-list";
import type { Project } from "#/domain/projects";
import type { SidebarChat } from "#/domain/sidebar-chats";
import { threadCardData, threadCardModel } from "./thread-card-data";

const cloudProject = {
	id: "p1",
	name: "alpha",
	repositoryId: 1,
	installationId: 1,
	fullName: "o/alpha",
	branch: "main",
} as Project;

const chat = (over: Partial<SidebarChat> = {}): SidebarChat => ({
	id: "c1",
	title: "Fix it",
	updatedAt: "2026-12-01T00:00:00.000Z",
	...over,
});

const card = (c: SidebarChat, project: Project = cloudProject) =>
	threadCardData({
		chat: c,
		project,
		projectName: project.name ?? null,
		status: null,
		projectColor: "#000",
	});

it("a cloud chat names its model and keeps its cloud workspace", () => {
	const data = card(chat({ listedModelId: "gpt-6-astra", workspaceId: "w1" }));
	expect(data.model).toBe("gpt-6-astra");
	expect(data.cloud).toBe(true);
	expect(data.computer).toBe(false);
	expect(threadCardModel(data.model)).toMatchObject({
		name: "GPT 6 Astra",
		provider: "openai",
	});
});

it("a chat on this computer in a cloud project shows its model and 'This computer', no machine", () => {
	const data = card(
		chat({
			executionPlace: "device",
			workspaceId: "old",
			listedModelId: "local/claude-code/claude-sonnet-5-5",
		}),
	);
	expect(data.computer).toBe(true);
	expect(data.cloud).toBe(false);
	expect(data.machine).toBeNull();
	expect(threadCardModel(data.model)).toEqual({
		name: "Claude Sonnet 5.5",
		title: "local/claude-code/claude-sonnet-5-5",
		provider: "claude-code",
	});
});

it("a chat of a local-only project gets the same card data, on this computer", () => {
	const data = card(
		chat({
			localOnly: true,
			executionPlace: "device",
			listedModelId: "local/codex/gpt-6.1-sol",
		}),
		folderGroupProject("/Users/me/code/app"),
	);
	expect(data.computer).toBe(true);
	expect(data.projectName).toBe("app");
	expect(threadCardModel(data.model)).toMatchObject({
		name: "GPT 6.1 Sol",
		provider: "codex",
	});
});

it("a Claude Code CLI model name that is no known family still gets its own maker's mark", () => {
	expect(threadCardModel("local/claude-code/sonnet")).toMatchObject({
		name: "Sonnet",
		provider: "claude-code",
	});
});

it("an unknown model shows no row, never a wrong one", () => {
	expect(card(chat()).model).toBeNull();
	expect(card(chat({ listedModelId: "  " })).model).toBeNull();
	expect(threadCardModel(null)).toBeNull();
	expect(threadCardModel("")).toBeNull();
	// A computer route that names no model is not guessed at.
	expect(threadCardModel("local/")).toBeNull();
	expect(threadCardModel("local/nowhere/x")).toBeNull();
});

it("a chat switched mid-chat shows the model it lists now (the composer's), not an earlier one", () => {
	const before = chat({ listedModelId: "local/openai/gpt-5" });
	const after = {
		...before,
		listedModelId: "local/claude-code/claude-opus-5-5",
	};
	expect(threadCardModel(card(before).model)?.provider).toBe("openai");
	expect(threadCardModel(card(after).model)).toMatchObject({
		name: "Claude Opus 5.5",
		provider: "claude-code",
	});
});

it("shows the thread's own machine size, and the project's when it has none", () => {
	const project = { ...cloudProject, machineSize: "medium" } as Project;
	const machine = (over: Partial<SidebarChat>) =>
		card(chat({ workspaceId: "w1", ...over }), project).machine;
	expect(machine({ machineSize: "large" })).toContain("Large");
	expect(machine({ machineSize: null })).toContain("Medium");
	expect(machine({})).toContain("Medium");
});
