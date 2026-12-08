import { describe, expect, it } from "vitest";
import { localClaudeConfig } from "./local-claude-config";
import {
	LOCAL_DELEGATION_TOOLS,
	localDelegationTools,
} from "./local-delegation";
import type { TurnBoxTurnSession } from "./turn-box-client";

type Call = { op: string; args: { dep?: string; args?: unknown[] } };

function fakeSession(input: {
	contentStaysHere?: boolean;
	tree?: unknown[] | Error;
}) {
	const calls: Call[] = [];
	const session = {
		turn: { user_id: "u1", session_id: "chat-1", id: "turn-1" },
		contentStaysHereNow: () => input.contentStaysHere ?? false,
		port: async (op: string, args: Call["args"]) => {
			calls.push({ op, args });
			if (op === "subagent" && args.dep === "tree") {
				if (input.tree instanceof Error) throw input.tree;
				return input.tree ?? [];
			}
			if (op === "devicePlacement") return { folder: null };
			return null;
		},
	} as unknown as TurnBoxTurnSession;
	return { session, calls };
}

const record = {
	id: "chat-1",
	userId: "u1",
	projectId: "p1",
	listedModelId: "local/claude-code/sonnet",
	items: [],
};

const worktree = { directory: "/tmp/work", branch: "ytimesy/local-chat-1" };

describe("localDelegationTools", () => {
	it("serves agent and agent_send for a chat the server holds", async () => {
		const { session, calls } = fakeSession({ tree: [record] });
		const tools = await localDelegationTools({
			session,
			env: {},
			worktree,
			items: () => [],
			signal: new AbortController().signal,
		});
		expect(Object.keys(tools).sort()).toEqual(
			[...LOCAL_DELEGATION_TOOLS].sort(),
		);
		// It asked the edge for the chat's own tree, as the user and chat of the turn.
		expect(calls.find((c) => c.args.dep === "tree")?.args.args).toEqual([
			"u1",
			"chat-1",
		]);
	});

	it("serves nothing for a chat whose content stays on this computer", async () => {
		const { session, calls } = fakeSession({
			contentStaysHere: true,
			tree: [record],
		});
		expect(
			await localDelegationTools({
				session,
				env: {},
				worktree,
				items: () => [],
				signal: new AbortController().signal,
			}),
		).toEqual({});
		expect(calls).toEqual([]);
	});

	it("serves nothing when the edge will not name the chat's tree", async () => {
		const refused = fakeSession({ tree: new Error("forbidden") });
		expect(
			await localDelegationTools({
				session: refused.session,
				env: {},
				worktree,
				items: () => [],
				signal: new AbortController().signal,
			}),
		).toEqual({});
		const missing = fakeSession({ tree: [] });
		expect(
			await localDelegationTools({
				session: missing.session,
				env: {},
				worktree,
				items: () => [],
				signal: new AbortController().signal,
			}),
		).toEqual({});
	});

	it("turns Claude's own Task tool off only when the tools are served", async () => {
		const { session } = fakeSession({ tree: [record] });
		const served = await localDelegationTools({
			session,
			env: {},
			worktree,
			items: () => [],
			signal: new AbortController().signal,
		});
		const withTools = localClaudeConfig({
			offered: ["ask_user", ...Object.keys(served)],
			userSettings: true,
		});
		expect(withTools.disallowedTools).toContain("Task");
		expect(withTools.toolsPrompt).toContain('"agent" starts a helper agent');
		const without = localClaudeConfig({
			offered: ["ask_user"],
			userSettings: true,
		});
		expect(without.disallowedTools).not.toContain("Task");
	});
});
