import { describe, expect, it } from "vitest";
import { localClaudeConfig } from "./local-claude-config";
import {
	fileHelperReport,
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
		hasLocalHelpers: () => false,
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

describe("fileHelperReport", () => {
	function reporting(input: {
		ancestors?: unknown[] | Error;
		contentStaysHere?: boolean;
	}) {
		const session = {
			turn: { user_id: "u1", session_id: "chat-1", id: "turn-1" },
			contentStaysHereNow: () => input.contentStaysHere ?? false,
			hasLocalHelpers: () => false,
			reportAtFinalize: undefined as unknown,
			port: async (_op: string, args: { dep?: string }) => {
				if (args.dep === "ancestors") {
					if (input.ancestors instanceof Error) throw input.ancestors;
					return input.ancestors ?? [];
				}
				return null;
			},
		};
		return session;
	}
	it("files a helper's answer as its report", async () => {
		const session = reporting({ ancestors: [{ id: "lead" }] });
		await fileHelperReport(
			session as unknown as TurnBoxTurnSession,
			"completed",
			"  There are 2 entries.  ",
		);
		expect(session.reportAtFinalize).toEqual({
			summary: "There are 2 entries.",
			eventType: "completed",
		});
	});
	it("says so when a helper failed or wrote nothing", async () => {
		const failed = reporting({ ancestors: [{ id: "lead" }] });
		await fileHelperReport(
			failed as unknown as TurnBoxTurnSession,
			"failed",
			"",
		);
		expect(failed.reportAtFinalize).toMatchObject({ eventType: "failed" });
		const empty = reporting({ ancestors: [{ id: "lead" }] });
		await fileHelperReport(
			empty as unknown as TurnBoxTurnSession,
			"completed",
			"   ",
		);
		expect((empty.reportAtFinalize as { summary: string }).summary).toContain(
			"without a written report",
		);
	});
	it("files nothing for a lead's own turn, an unaskable chat or a content-free chat", async () => {
		for (const input of [
			{ ancestors: [] },
			{ ancestors: new Error("forbidden") },
			{ ancestors: [{ id: "lead" }], contentStaysHere: true },
		]) {
			const session = reporting(input);
			await fileHelperReport(
				session as unknown as TurnBoxTurnSession,
				"completed",
				"answer",
			);
			expect(session.reportAtFinalize).toBeUndefined();
		}
	});
});

describe("localDelegationTools", () => {
	it("serves agent, agent_send and the model list for a chat the server holds", async () => {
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
		expect(tools.agent?.description).toContain("model and reasoning set");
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
		expect(withTools.toolsPrompt).toContain('"agent_models" lists');
		const without = localClaudeConfig({
			offered: ["ask_user"],
			userSettings: true,
		});
		expect(without.disallowedTools).not.toContain("Task");
	});
});
