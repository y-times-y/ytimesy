import { type ToolSet, tool } from "ai";
import { z } from "zod";

export const STOP_COMMAND_TOOL = "stop_command";

/**
 * Ends a command an earlier turn of a Claude Code chat left running on this
 * computer. The CLI of this turn did not start it and cannot reach it: without
 * this the agent starts a second watcher beside the first.
 */
export function stopCommandTools(input: {
	readonly running: () => readonly { readonly commandId: string }[];
	readonly stop: (commandId: string) => boolean;
}): ToolSet {
	return {
		[STOP_COMMAND_TOOL]: tool({
			description:
				"Ends a background command you started in an earlier turn of this chat, by the id you were given for it. One you no longer need keeps using the person's computer until it is ended.",
			inputSchema: z.object({
				id: z
					.string()
					.trim()
					.min(1)
					.max(100)
					.describe("The command's id (claude-...)."),
			}),
			execute: async ({ id }: { id: string }) => {
				// Only this chat's own.
				const own = input.running().some(({ commandId }) => commandId === id);
				if (own && input.stop(id)) return { stopped: true };
				throw new Error(
					"No command of this chat runs under that id: it has ended already.",
				);
			},
		}),
	};
}
