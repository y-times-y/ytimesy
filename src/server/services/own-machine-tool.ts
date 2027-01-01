import { type ToolSet, tool } from "ai";
import { z } from "zod";
import { machineSize } from "#/domain/machine-size";
import {
	CHANGE_MACHINE_TOOL,
	NOT_CONFIRMED,
	OWN_MACHINE_GAIN,
	OWN_MACHINE_SIZES,
	type OwnMachineAnswer,
	type OwnMachineRequest,
} from "#/domain/own-machine";
import type { GrownTo } from "./machine-facts";

/** An agent's own machine (own-machine.ts). `answer` goes to where the chat is kept. */
export function changeMachineTools(input: {
	/** It may start subagents, so it can also choose for one. */
	readonly leads: boolean;
	/** What this agent's machine has and uses now (machineInUse), once it shows what it grew to. */
	readonly look: (grownTo?: GrownTo) => Promise<string | null>;
	readonly answer: (request: OwnMachineRequest) => Promise<OwnMachineAnswer>;
}): ToolSet {
	const fields = z.object({
		size: z
			.enum(OWN_MACHINE_SIZES)
			.optional()
			.describe(
				"medium: 8 GB. large: 16 GB. Leave out to only see what is in use now.",
			),
	});
	return {
		[CHANGE_MACHINE_TOOL]: tool({
			description: `This ${OWN_MACHINE_GAIN}. Agents that share the machine all get it. The thread shows the person one line.`,
			inputSchema: (input.leads
				? fields.extend({
						agent: z
							.string()
							.min(1)
							.max(40)
							.optional()
							.describe("A subagent's id: its machine instead of yours"),
					})
				: fields) as typeof fields,
			execute: async ({
				size,
				agent,
			}: Partial<OwnMachineRequest>): Promise<OwnMachineAnswer> => {
				const look = async (...grownTo: [] | [GrownTo]) => {
					const now = await input.look(...grownTo).catch(() => null);
					return now ? { now } : {};
				};
				if (!size) return { changed: false, ...(await look()) };
				const answer = await input
					.answer({ size, ...(agent ? { agent } : {}) })
					.catch(() => ({ changed: false, reason: NOT_CONFIRMED }) as const);
				// Another machine's use is not this one's.
				if (agent) return answer;
				return {
					...answer,
					...(await (answer.changed
						? look({ cpu: machineSize(size).cpu, memoryGiB: answer.toGiB })
						: look())),
				};
			},
		}),
	};
}
