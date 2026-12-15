import type { ToolSet } from "ai";
import {
	computerUseInstructions,
	computerUseOffInstructions,
	type LocalComputerLink,
	type TurnOrigin,
} from "#/domain/local-computer";
import {
	computerUseRequestTools,
	localComputerTools,
} from "../services/local-computer-tools";

/**
 * Opt-in computer use for a local Claude Code chat: the same computer_* tools
 * as the harness route, served to the CLI as MCP tools on the turn's loopback
 * server (local-browser-mcp.ts), with the same guidance. Kept apart from
 * device-claude-code.ts so that file only names it. None for a Y² turn, and
 * none when the app has no computer link (Windows, Linux, an unbuilt checkout).
 * With the switch off it still offers request_computer_use and says computer use is off.
 */
export type ComputerTurnForClaude = {
	/** MCP tools for the turn's loopback server. */
	readonly tools: ToolSet;
	/** The guidance, with the tool names as Claude Code sees them. */
	instructions(named: (name: string) => string): string;
	/** The turn is over. */
	end(): void;
};

export function startComputerTurnForClaude(input: {
	readonly link: LocalComputerLink | undefined;
	readonly chatId: string;
	readonly turnId: string;
	readonly origin: TurnOrigin;
	readonly ySquared: boolean;
	readonly signal?: AbortSignal;
}): ComputerTurnForClaude | undefined {
	if (!input.link || input.ySquared) return undefined;
	// This app has no computer use (not a Mac, or no helper): the agent is told nothing of it.
	if (input.link.available && !input.link.available()) return undefined;
	// The person's switch is off: no computer tools, only the way to ask for them,
	// and the agent is told computer use exists (never to look elsewhere).
	if (input.link.enabled && !input.link.enabled())
		return {
			tools: computerUseRequestTools(),
			instructions: (named) =>
				computerUseOffInstructions(named, { claudeCode: true }),
			end: () => undefined,
		};
	const turn = input.link.turn(input.chatId, input.turnId, input.origin);
	return {
		tools: localComputerTools({
			computer: turn,
			signal: input.signal ?? new AbortController().signal,
			once: (_id, run) => run(),
		}),
		instructions: (named) => computerUseInstructions(named),
		end: () => turn.end(),
	};
}
