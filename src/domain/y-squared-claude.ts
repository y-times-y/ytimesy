import { CLAUDE_CODE_MCP_SERVER } from "./claude-code-stream";
import { Y_SQUARED_TOOLS } from "./y-squared";

/** "a, b and c" over the offered tool names (Y_SQUARED_TOOLS when none are named). */
export function ySquaredToolList(names?: readonly string[]): string {
	const list = names?.length ? names : [...Y_SQUARED_TOOLS];
	return list.length > 1
		? `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`
		: (list[0] ?? "");
}

/**
 * Y²'s system prompt on Claude Code, on a runner box or on the user's own
 * computer: Y²'s instructions, then the way its tools are named by the CLI.
 */
export function ySquaredClaudePrompt(
	instructions: string,
	tools?: readonly string[],
) {
	return [
		"You are running inside ytimesy.",
		instructions,
		`Your tools are ytimesy's, offered as mcp__${CLAUDE_CODE_MCP_SERVER}__*: ${ySquaredToolList(tools)}. You have no repository, shell, files or web of your own: your built-in tools are off. When these instructions name a tool, call its mcp__${CLAUDE_CODE_MCP_SERVER}__ form.`,
	].join("\n");
}
