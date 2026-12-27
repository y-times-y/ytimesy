import { describe, expect, it } from "vitest";
import {
	CLAUDE_ACCOUNT_SERVICE_NATIVE_TOOLS,
	CLAUDE_DELEGATION_NATIVE_TOOLS,
	CLAUDE_FILE_NATIVE_TOOLS,
	CLAUDE_ORCHESTRATION_NATIVE_TOOLS,
	CLAUDE_QUESTION_NATIVE_TOOLS,
	CLAUDE_SHELL_NATIVE_TOOLS,
	CLAUDE_WORKSPACE_NATIVE_TOOLS,
	localClaudeDisallowedTools,
	ytimesyToolsPrompt,
} from "./claude-code-parity";
import { CLAUDE_RUNNER_DISALLOWED_TOOLS } from "./claude-runner";
import { OWN_MODEL_GAIN } from "./own-model";

describe("the cloud's disallowed native tools, as one shared list", () => {
	it("is exactly what the cloud turn has always switched off, in the same order", () => {
		expect([...CLAUDE_RUNNER_DISALLOWED_TOOLS]).toEqual([
			"Bash",
			"BashOutput",
			"KillBash",
			"KillShell",
			"Read",
			"Write",
			"Edit",
			"MultiEdit",
			"NotebookEdit",
			"Glob",
			"Grep",
			"LS",
			"Task",
			"Agent",
			"TaskOutput",
			"TaskStop",
			"AskUserQuestion",
			"Workflow",
			"ListAgents",
			"SendMessage",
			"CronCreate",
			"CronDelete",
			"CronList",
			"ScheduleWakeup",
			"RemoteTrigger",
			"EnterWorktree",
			"ExitWorktree",
			"PushNotification",
			"DesignSync",
			"ClaudeDesign",
		]);
	});
	it("is built from the groups the local turn picks from", () => {
		expect([...CLAUDE_RUNNER_DISALLOWED_TOOLS]).toEqual([
			...CLAUDE_WORKSPACE_NATIVE_TOOLS,
			...CLAUDE_DELEGATION_NATIVE_TOOLS,
			...CLAUDE_QUESTION_NATIVE_TOOLS,
			...CLAUDE_ORCHESTRATION_NATIVE_TOOLS,
			...CLAUDE_ACCOUNT_SERVICE_NATIVE_TOOLS,
		]);
	});
});

describe("localClaudeDisallowedTools", () => {
	it("switches off the file tools only when Bash and view_image do their work, and never the shell", () => {
		const kept = localClaudeDisallowedTools({
			askUser: true,
			delegation: true,
		});
		for (const name of CLAUDE_WORKSPACE_NATIVE_TOOLS)
			expect(kept).not.toContain(name);
		const off = localClaudeDisallowedTools({
			askUser: true,
			delegation: true,
			bashOnly: true,
		});
		expect(off).toEqual(expect.arrayContaining([...CLAUDE_FILE_NATIVE_TOOLS]));
		for (const name of CLAUDE_SHELL_NATIVE_TOOLS)
			expect(off).not.toContain(name);
	});
	it("switches off the question tool only when ytimesy's ask_user replaces it", () => {
		expect(
			localClaudeDisallowedTools({ askUser: true, delegation: false }),
		).toContain("AskUserQuestion");
		expect(
			localClaudeDisallowedTools({ askUser: false, delegation: false }),
		).not.toContain("AskUserQuestion");
	});
	it("keeps the built-in Task tool while ytimesy's agent tools are not offered here", () => {
		const off = localClaudeDisallowedTools({
			askUser: true,
			delegation: false,
		});
		for (const name of CLAUDE_DELEGATION_NATIVE_TOOLS)
			expect(off).not.toContain(name);
		const withAgents = localClaudeDisallowedTools({
			askUser: true,
			delegation: true,
		});
		for (const name of CLAUDE_DELEGATION_NATIVE_TOOLS)
			expect(withAgents).toContain(name);
	});
	it("switches off what the cloud switches off beyond the workspace tools", () => {
		const off = localClaudeDisallowedTools({ askUser: true, delegation: true });
		expect(off).toEqual(
			expect.arrayContaining([
				...CLAUDE_ORCHESTRATION_NATIVE_TOOLS,
				...CLAUDE_ACCOUNT_SERVICE_NATIVE_TOOLS,
			]),
		);
	});
});

describe("ytimesyToolsPrompt", () => {
	it("is the line the cloud has always written when all three tools are offered", () => {
		expect(
			ytimesyToolsPrompt("ytimesy", [
				"agent",
				"request_project_secret",
				"ask_user",
			]),
		).toBe(
			'ytimesy adds tools as mcp__ytimesy__*: "agent" starts a helper agent (a writer gets its own machine; read-only helpers share this one) and its report comes back to you; "request_project_secret" asks the user for a secret; "ask_user" asks the user a question (end your turn after asking). Tools these instructions name without the prefix are offered the same way.',
		);
	});
	it("names only the tools really offered", () => {
		const line = ytimesyToolsPrompt("ytimesy", ["ask_user"]);
		expect(line).toContain('"ask_user" asks the user a question');
		expect(line).not.toContain("agent");
		expect(line).not.toContain("request_project_secret");
	});
	it("names move_to_cloud where it is offered (a chat on a computer)", () => {
		const line = ytimesyToolsPrompt("ytimesy", ["ask_user", "move_to_cloud"]);
		expect(line).toContain('"move_to_cloud" moves this chat');
		expect(ytimesyToolsPrompt("ytimesy", ["ask_user"])).not.toContain(
			"move_to_cloud",
		);
	});
	it("names change_model where it is offered, with what it is good for", () => {
		expect(ytimesyToolsPrompt("ytimesy", ["change_model"])).toContain(
			`"change_model" ${OWN_MODEL_GAIN}`,
		);
		expect(ytimesyToolsPrompt("ytimesy", ["agent"])).not.toContain(
			"change_model",
		);
	});
	it("says nothing when none of them is offered", () => {
		expect(ytimesyToolsPrompt("ytimesy", [])).toBe("");
	});
});
