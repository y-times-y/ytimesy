import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ModelMessage, ToolSet } from "ai";
import type { AgentProviderId } from "#/domain/agent-provider";
import { CLAUDE_RUNNER_Y_SQUARED_DISALLOWED_TOOLS } from "#/domain/claude-runner";
import { isProjectYSquared } from "#/domain/project-y-mode";
import type { SessionItem } from "#/domain/session-item";
import { ySquaredInstructions } from "#/domain/y-squared";
import { ySquaredClaudePrompt } from "#/domain/y-squared-claude";
import { ySquaredModelMessages } from "#/domain/y-squared-images";
import { askUserTools } from "../services/ask-user-tool";
import { ySquaredTextExpansions } from "../services/y-squared-text-expansions";
import { ySquaredTools } from "../services/y-squared-tools";
import { type LoopbackToolCall, startLoopbackMcp } from "./local-browser-mcp";
import { localWorkspaceMachines } from "./local-workspace-machines";
import type { TurnBoxTurnSession } from "./turn-box-client";
import { boxTurnPorts } from "./turn-box-ports";

/**
 * A computer's Y² on Claude Code (docs/local-execution.md, "Y² on a Claude
 * Code model"). The user's own `claude` CLI runs the turn, so Y²'s tools reach
 * it as MCP tools (mcp__ytimesy__threads, ...) on the same per-turn loopback
 * server the built-in browser uses. They are the API route's own tools
 * (y-squared-tools.ts, `onComputer`) over the box port: every read, send and
 * stop goes through the edge, which reads Y²'s placement from the database
 * and keeps it to this computer's threads and local models
 * (turn-box-y-squared-port.ts). Nothing of that is decided here.
 *
 * Y² never reaches a workspace: the CLI's own tools are off and it runs in an
 * empty folder of its own.
 */

/** The turn is not one this computer may run as Y² (the reason is shown in the chat). */
export class ClaudeYSquaredRefused extends Error {}

export type ClaudeYSquared = {
	/** Added to the CLI's arguments: its tools, prompt and the MCP server. */
	readonly args: readonly string[];
	/** The CLI's working directory: an empty folder, one per Y² chat. */
	readonly cwd: string;
	/** Variables for the CLI (no CLAUDE.md files or memory of the user's are read into Y²). */
	readonly env: Readonly<Record<string, string>>;
	/** Y²'s model input: the attachment note, with text files shown inline. */
	messages(messages: readonly ModelMessage[]): Promise<ModelMessage[]>;
	close(): Promise<void>;
};

/** Where one Y² chat's CLI runs and keeps its session (never a repository). */
export function ySquaredWorkdir(env: NodeJS.ProcessEnv, chatId: string) {
	return path.join(
		env.YTIMESY_STATE_DIR ?? path.join(env.HOME ?? os.homedir(), ".ytimesy"),
		"y-squared",
		chatId.replace(/[^0-9a-f-]/gi, ""),
	);
}

/**
 * Whether this turn's chat is a Y² and, if so, what its CLI turn gets. Null
 * for any other chat (a plain Claude Code chat is unchanged). Fails closed:
 * a chat whose role cannot be read does not start as a plain coding chat.
 */
export async function startClaudeYSquared(
	session: TurnBoxTurnSession,
	input: {
		readonly env: NodeJS.ProcessEnv;
		/** The turn's items now (to see which canvas revisions Y² already shows). */
		readonly items: () => readonly SessionItem[];
		/** Each tool call, to show it in the chat. */
		readonly onCall: (call: LoopbackToolCall) => void;
	},
): Promise<ClaudeYSquared | null> {
	const turn = session.turn;
	// The role is read through the edge's own ports; a plain chat builds nothing more.
	type Owner = {
		id: string;
		projectId?: string | null;
		parentSessionId?: string | null;
		listedModelId?: string | null;
		harness?: AgentProviderId;
	};
	let owner: Owner | null;
	let isY2 = false;
	try {
		owner = (await session.port("sessionMetadata", {
			sessionId: turn.session_id,
		})) as Owner | null;
		if (owner?.projectId && !owner.parentSessionId)
			isY2 = isProjectYSquared(
				(await session.port("projectYMode", {
					projectId: owner.projectId,
				})) as Parameters<typeof isProjectYSquared>[0],
				owner.id,
			);
	} catch {
		throw new ClaudeYSquaredRefused(
			"This chat's role could not be read, so Claude Code did not start. Send again.",
		);
	}
	if (!isY2 || !owner?.projectId) return null;
	const ports = boxTurnPorts(session);
	const selfId = owner.id;
	const projectId = owner.projectId;
	const deps = ports.ySquaredToolDeps;
	if (!deps?.placeOf || !deps.download)
		throw new ClaudeYSquaredRefused("Y² is not available on this computer.");
	// A cloud Y² never runs here. The edge reads this from the database; a
	// turn that says otherwise is not run.
	const place = await deps.placeOf(turn.user_id, selfId).catch(() => null);
	if (place?.place !== "device")
		throw new ClaudeYSquaredRefused(
			"This Y² is not placed on this computer, so it cannot run here.",
		);
	const tools: ToolSet = {
		...askUserTools(),
		...ySquaredTools({
			userId: turn.user_id,
			projectId,
			selfId,
			// Only passed on to the box port, which ignores it: the edge's own do the work.
			machines: localWorkspaceMachines({ env: input.env }),
			modelId: owner.listedModelId,
			harnessId: owner.harness,
			turnId: turn.id,
			onComputer: true,
			items: input.items,
			deps,
		}),
	};
	const mcp = await startLoopbackMcp({
		tools,
		filePrefix: "ytimesy-y2-mcp",
		onCall: input.onCall,
	});
	const cwd = ySquaredWorkdir(input.env, selfId);
	fs.mkdirSync(cwd, { recursive: true, mode: 0o700 });
	return {
		args: [
			// Y² has no repository, shell, files or web: every built-in tool off,
			// the same names refused as well, and only this MCP server loaded.
			"--tools",
			"",
			"--disallowedTools",
			CLAUDE_RUNNER_Y_SQUARED_DISALLOWED_TOOLS.join(","),
			"--strict-mcp-config",
			"--mcp-config",
			mcp.configFile,
			"--disable-slash-commands",
			"--system-prompt",
			ySquaredClaudePrompt(ySquaredInstructions(), Object.keys(tools)),
		],
		cwd,
		env: {
			CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1",
			CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
		},
		messages: async (messages) =>
			ySquaredModelMessages(
				messages,
				await ySquaredTextExpansions(
					messages,
					(id) => deps.download?.(turn.user_id, selfId, id) ?? Promise.reject(),
				),
			),
		close: () => mcp.close(),
	};
}
