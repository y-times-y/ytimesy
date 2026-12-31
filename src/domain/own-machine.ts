import type { ModelMessage } from "ai";
import { type MachineSizeId, machineSize } from "./machine-size";
import { machineHourlyUsd } from "./machine-size-policy";
import { sharesParentMachine } from "./subagent";

/**
 * An agent gives the machine it works on more memory (change_machine): its
 * own thread's, or a subagent's. It grows in place while everything on it
 * goes on, so the agent runs again what was killed in the same turn.
 */
export const CHANGE_MACHINE_TOOL = "change_machine";

export const OWN_MACHINE_SIZES = ["medium", "large"] as const;
export type OwnMachineRequest = {
	readonly size: (typeof OWN_MACHINE_SIZES)[number];
	/** One of the asking agent's subagents, by the id agent_send takes. */
	readonly agent?: string;
};

const price = (size: MachineSizeId) =>
	`${machineSize(size).memory / 1024} GB $${machineHourlyUsd(size).toFixed(2)}`;

/** What it is for, wherever an agent learns of the tool. */
export const OWN_MACHINE_GAIN = `gives your machine more memory at once, files and running processes kept: a build or test suite that was killed (exit 137) can then finish. An hour of running costs ${price("small")}, ${price("medium")}, ${price("large")}, out of the person's machine time`;

export type OwnMachineAnswer =
	| {
			readonly changed: true;
			readonly fromGiB: number;
			readonly toGiB: number;
			/** The subagent whose own machine it was; absent for the asking agent's machine. */
			readonly agent?: string;
			readonly next: string;
			/** What the machine has and uses after it. */
			readonly now?: string;
	  }
	| {
			readonly changed: false;
			readonly reason?: string;
			readonly now?: string;
	  };

/** The thread's line for a change_machine result; null when no machine changed. */
export function ownMachineLine(
	output: unknown,
	failed: boolean | undefined,
): string | null {
	const result = output as Partial<
		Extract<OwnMachineAnswer, { changed: true }>
	> | null;
	if (
		failed ||
		result?.changed !== true ||
		typeof result.fromGiB !== "number" ||
		typeof result.toGiB !== "number"
	)
		return null;
	const whose =
		typeof result.agent === "string"
			? `Subagent ${result.agent.slice(0, 20)}'s machine`
			: "Machine";
	return `${whose} moved from ${result.fromGiB} GB to ${result.toGiB} GB`;
}

export const NOT_CONFIRMED =
	"It is not confirmed that the machine grew. `free -g` shows what it has now.";

/** Works on its parent's machine: a reader, or a writer in a folder of its own there. */
export const worksOnParentMachine = (
	session: Parameters<typeof sharesParentMachine>[0] & {
		readonly agentFork?: { readonly worktree?: string } | null;
	},
) => sharesParentMachine(session) || !!session.agentFork?.worktree;

export type MachineFacts = {
	readonly cpus: number;
	readonly memoryGiB: number;
	readonly usedGiB: number;
	readonly diskGiB: number;
	readonly diskFreeGiB: number;
};

/** The machine's own numbers (KiB): right after any change, whoever made it. */
export const MACHINE_PROBE = [
	'echo "cpus $(nproc)"',
	"awk '/^MemTotal:/{t=$2} /^MemAvailable:/{a=$2} END{print \"memory\",t,a}' /proc/meminfo",
	"df -Pk / | awk 'END{print \"disk\",$2,$4}'",
].join("; ");

export function parseMachineProbe(stdout: string): MachineFacts | null {
	const cpus = /^cpus (\d+)$/m.exec(stdout);
	const memory = /^memory (\d+) (\d+)$/m.exec(stdout);
	const disk = /^disk (\d+) (\d+)$/m.exec(stdout);
	if (!cpus || !memory || !disk) return null;
	const gib = (kib: string | undefined) => Number(kib) / 1024 ** 2;
	return {
		cpus: Number(cpus[1]),
		memoryGiB: Math.round(gib(memory[1])),
		usedGiB: Math.round((gib(memory[1]) - gib(memory[2])) * 10) / 10,
		diskGiB: Math.round(gib(disk[1])),
		diskFreeGiB: Math.round(gib(disk[2])),
	};
}

export const machineInUse = (facts: MachineFacts) =>
	`${facts.cpus} CPUs, ${facts.memoryGiB} GB memory with ${facts.usedGiB} GB in use now, ${facts.diskGiB} GB disk with ${facts.diskFreeGiB} GB free`;

const MACHINE_HEADING = "Your machine:";
const SHARING = {
	leads:
		"Your subagents work on it too, except a writer given a machine of its own.",
	shared: "You share it with the agent that started you and its subagents.",
	alone: "Only you work on it.",
} as const;
export type MachineSharing = keyof typeof SHARING;

/** The line an agent reads: only what stays the same until the machine changes. */
export const machineFactsLine = (
	facts: MachineFacts,
	sharing: MachineSharing,
) =>
	`${MACHINE_HEADING} ${facts.cpus} CPUs, ${facts.memoryGiB} GB memory, ${facts.diskGiB} GB disk. ${SHARING[sharing]} ${CHANGE_MACHINE_TOOL} gives it more memory, or shows what is in use.`;

/**
 * Append-only, so the cached start of the conversation stays as it is: ahead
 * of a new chat's first request, later at the end, and only when the last
 * such line says something else.
 */
export function withMachineFacts(
	messages: ModelMessage[],
	line: string | null,
): ModelMessage[] {
	const last = messages.findLast(
		(message) =>
			message.role === "user" &&
			typeof message.content === "string" &&
			message.content.startsWith(MACHINE_HEADING),
	);
	if (!line || last?.content === line) return messages;
	const message: ModelMessage = { role: "user", content: line };
	return messages.some((entry) => entry.role !== "user")
		? [...messages, message]
		: [message, ...messages];
}
