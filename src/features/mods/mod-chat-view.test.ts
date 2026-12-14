import { describe, expect, it } from "vitest";
import type { SessionItem } from "#/domain/session-item";
import { modChatView } from "./mod-chat-view";

const items = [
	{ kind: "userMessage", id: "u1", text: "Fix the cart total" },
	{
		kind: "commandExecution",
		id: "c1",
		command: "pnpm test cart",
		cwd: "/repo",
		status: "completed",
		output: "secret output",
		exitCode: 0,
	},
	{
		kind: "fileChange",
		id: "f1",
		status: "completed",
		changes: [
			{
				path: "src/cart.ts",
				change: "update",
				additions: 12,
				deletions: 3,
				preview: "diff body",
			},
		],
	},
	{ kind: "agentMessage", id: "a1", text: "Fixed." },
	{ kind: "userMessage", id: "u2", text: "Now the docs" },
	{
		kind: "dynamicToolCall",
		id: "d1",
		tool: "read",
		input: '{"path":"README.md"}',
		output: "whole file",
		status: "inProgress",
	},
] as unknown as SessionItem[];

describe("the open chat as a mod reads it", () => {
	it("lists the agent's tool calls by turn, with names, status and files, never their output", () => {
		const view = modChatView("c", "Cart", items);
		expect(view.messages.map((m) => m.role)).toEqual([
			"user",
			"assistant",
			"user",
		]);
		expect(view.tools).toEqual([
			{ turn: 0, name: "bash", status: "completed", target: "pnpm test cart" },
			{
				turn: 0,
				name: "edit",
				status: "completed",
				target: "src/cart.ts",
				additions: 12,
				deletions: 3,
			},
			{ turn: 1, name: "read", status: "inProgress", target: "README.md" },
		]);
		expect(JSON.stringify(view)).not.toContain("secret output");
		expect(JSON.stringify(view)).not.toContain("whole file");
	});
});
