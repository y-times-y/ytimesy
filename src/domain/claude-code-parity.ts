/**
 * What the cloud's Claude Code turn and the one on a person's computer share
 * (docs/local-claude-parity.md): the groups of Claude Code's own tools the
 * cloud switches off, and the line that names ytimesy's MCP tools in the
 * system prompt. One place, so the two cannot drift apart.
 */

import { OWN_MACHINE_GAIN } from "./own-machine";
import { OWN_MODEL_GAIN } from "./own-model";
import { SUBAGENT_MODEL_GAIN } from "./subagent-model-choice";

/** The file tools. Bash does their work everywhere, with `view_image` beside it (docs/builder-tool-surface.md). */
export const CLAUDE_FILE_NATIVE_TOOLS = [
	"Read",
	"Write",
	"Edit",
	"MultiEdit",
	"NotebookEdit",
	"Glob",
	"Grep",
	"LS",
] as const;

/** Claude Code's own shell: a computer's files are right here, so it stays on there. */
export const CLAUDE_SHELL_NATIVE_TOOLS = [
	"Bash",
	"BashOutput",
	"KillBash",
	"KillShell",
] as const;

/** File and shell tools: the cloud's files are on a remote machine, which only ytimesy's own tools reach. */
export const CLAUDE_WORKSPACE_NATIVE_TOOLS = [
	...CLAUDE_SHELL_NATIVE_TOOLS,
	...CLAUDE_FILE_NATIVE_TOOLS,
] as const;

/** The file tools that change files: off for a helper that only reads. */
export const CLAUDE_EDIT_NATIVE_TOOLS = [
	"Write",
	"Edit",
	"MultiEdit",
	"NotebookEdit",
] as const;

/** Delegation: ytimesy's `agent` and `agent_send` replace them in the cloud. */
export const CLAUDE_DELEGATION_NATIVE_TOOLS = [
	"Task",
	"Agent",
	"TaskOutput",
	"TaskStop",
] as const;

/** The question tool: ytimesy's `ask_user` shows the question as a card. */
export const CLAUDE_QUESTION_NATIVE_TOOLS = ["AskUserQuestion"] as const;

/**
 * Native orchestration and scheduling: each starts or schedules work that
 * ytimesy's job lifecycle (Stop, restart recovery, completion notices) cannot
 * see, or moves the run out of the chat's own worktree.
 */
export const CLAUDE_ORCHESTRATION_NATIVE_TOOLS = [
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
] as const;

/** Services behind Anthropic's own account (mobile push, Claude Design). */
export const CLAUDE_ACCOUNT_SERVICE_NATIVE_TOOLS = [
	"PushNotification",
	"DesignSync",
	"ClaudeDesign",
] as const;

/**
 * The tools Claude Code's own list loses on a computer. Its shell stays (it
 * works on the computer's own files). The question and delegation tools, and
 * the file tools, go only when ytimesy's replacement is offered to this run, so
 * a run is never left with neither.
 */
export function localClaudeDisallowedTools(offered: {
	/** ytimesy's `ask_user` is served to this run. */
	readonly askUser: boolean;
	/** ytimesy's `agent` and `agent_send` are served to this run. */
	readonly delegation: boolean;
	/** ytimesy's `view_image` is served, and nothing of the person's needs the file tools. */
	readonly bashOnly?: boolean;
}): string[] {
	return [
		...(offered.bashOnly ? CLAUDE_FILE_NATIVE_TOOLS : []),
		...(offered.delegation ? CLAUDE_DELEGATION_NATIVE_TOOLS : []),
		...(offered.askUser ? CLAUDE_QUESTION_NATIVE_TOOLS : []),
		...CLAUDE_ORCHESTRATION_NATIVE_TOOLS,
		...CLAUDE_ACCOUNT_SERVICE_NATIVE_TOOLS,
	];
}

/** What a helper that only reads is told, in the cloud and on a computer. */
export const READ_ONLY_HELPER_LINE =
	"You are a read-only helper: do not change files; report what you find.";

const TOOL_LINES: Readonly<Record<string, string>> = {
	agent:
		'"agent" starts a helper agent (a writer gets its own machine; read-only helpers share this one) and its report comes back to you',
	agent_models: `"agent_models" lists the models a helper can run on and how much of each plan is left; agent's ${SUBAGENT_MODEL_GAIN}`,
	change_model: `"change_model" ${OWN_MODEL_GAIN}`,
	change_machine: `"change_machine" ${OWN_MACHINE_GAIN}`,
	view_image:
		'"view_image" shows you an image file; everything else about files is Bash',
	request_project_secret: '"request_project_secret" asks the user for a secret',
	ask_user: '"ask_user" asks the user a question (end your turn after asking)',
	wake_me:
		'"wake_me" wakes you in this chat later, when a command ends, at a time, or when something happens elsewhere: use it when work goes on after your turn (tests, a deploy, a review), so the person gets the result without coming back to ask',
	read_thread:
		'"read_thread" shows what another thread of this project did, without waking it; without an id, which threads there are',
	message_thread:
		'"message_thread" sends another thread of this project a message, on your own when it knows something you need or needs what you found; its reply comes back and wakes you',
	stop_command:
		'"stop_command" ends a background command an earlier turn of yours left running',
	move_to_cloud:
		'"move_to_cloud" moves this chat to ytimesy\'s cloud when the user asks: call it with action "plan" at once and show what it returns, never a plan of your own, then move after their yes',
};

/** The tools of these that are offered, in the order the cloud has always named them (agent_models, view_image, the two thread tools, stop_command and move_to_cloud only a computer names here). */
const NAMED_ORDER = [
	"agent",
	"agent_models",
	"change_model",
	"change_machine",
	"view_image",
	"request_project_secret",
	"ask_user",
	"wake_me",
	"read_thread",
	"message_thread",
	"stop_command",
	"move_to_cloud",
] as const;

/**
 * The system prompt line that names ytimesy's own MCP tools, naming only the
 * ones really offered to this run. agent, request_project_secret and ask_user
 * alone: exactly the cloud's line.
 */
export function ytimesyToolsPrompt(
	server: string,
	offered: readonly string[],
): string {
	const named = NAMED_ORDER.filter((name) => offered.includes(name)).map(
		(name) => TOOL_LINES[name] as string,
	);
	if (!named.length) return "";
	return `ytimesy adds tools as mcp__${server}__*: ${named.join("; ")}. Tools these instructions name without the prefix are offered the same way.`;
}
