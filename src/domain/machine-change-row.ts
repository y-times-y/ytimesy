import type { SessionItem } from "./session-item";

/**
 * change_machine as the thread shows it: one tool row from the call to its
 * result, for the web, the desktop and the phone. The tool itself and what an
 * agent reads are in own-machine.ts.
 */
export const CHANGE_MACHINE_TOOL = "change_machine";
/** How a change that could not be checked starts; the row must not say what became of it. */
export const NOT_CONFIRMED_START = "It is not confirmed";

const SIZE_GB: Readonly<Record<string, string>> = {
	medium: "8 GB",
	large: "16 GB",
};

type Call = Pick<
	Extract<SessionItem, { kind: "dynamicToolCall" }>,
	"input" | "output" | "status"
>;

function record(text: string | undefined): Record<string, unknown> | null {
	try {
		const value = JSON.parse(text ?? "");
		return value && typeof value === "object" ? value : null;
	} catch {
		return null;
	}
}
const string = (value: unknown) =>
	typeof value === "string" && value ? value : undefined;

function read(call: Call) {
	const input = record(call.input) ?? {};
	const result = call.status === "completed" ? record(call.output) : null;
	return {
		size: string(input.size),
		agent: string(input.agent),
		result,
		grew:
			result?.changed === true &&
			typeof result.fromGiB === "number" &&
			typeof result.toGiB === "number"
				? `${result.fromGiB} GB → ${result.toGiB} GB`
				: null,
	};
}

/** The machine really grew: the row stays in view when the turn's work folds. */
export const changedMachine = (item: SessionItem) =>
	item.kind === "dynamicToolCall" &&
	item.tool === CHANGE_MACHINE_TOOL &&
	read(item).grew !== null;

export function machineChangeRow(call: Call): {
	verb: string;
	target?: string;
	note?: string;
	glyph: "memory";
} {
	const { size, agent, result, grew } = read(call);
	const glyph = "memory" as const;
	const machine = (id: string | undefined) =>
		id ? `subagent ${id.slice(0, 20)}'s machine` : "its machine";
	const target = size ? { target: SIZE_GB[size] ?? size } : {};
	if (grew)
		return {
			verb: `Upgraded ${machine(string(result?.agent))}`,
			target: grew,
			glyph,
		};
	if (!size) {
		const use = /(\d+) GB memory with ([\d.]+) GB in use/.exec(
			string(result?.now) ?? "",
		);
		return {
			verb:
				call.status === "inProgress"
					? "Checking its machine"
					: "Checked its machine",
			...(use ? { target: `${use[2]} of ${use[1]} GB memory in use` } : {}),
			glyph,
		};
	}
	if (call.status === "inProgress")
		return { verb: `Upgrading ${machine(agent)}`, ...target, glyph };
	const reason = string(result?.reason);
	if (!reason || reason.startsWith(NOT_CONFIRMED_START))
		return {
			verb: `Tried to upgrade ${machine(agent)}`,
			...target,
			note: reason ? "not confirmed" : "no answer",
			glyph,
		};
	return {
		verb: `Kept ${machine(agent)}'s size`,
		note: (reason.split(". ")[0] ?? reason)
			.replace(/^The machine kept its size: /, "")
			.replace(/\.$/, ""),
		glyph,
	};
}

/** The opened row: the call as it was made, and what came back, in plain lines. */
export function machineChangeDetail(call: Call): {
	call: string;
	lines: string[];
} {
	const { size, agent, result, grew } = read(call);
	const now = string(result?.now);
	return {
		call: [
			CHANGE_MACHINE_TOOL,
			...(size ? [`size: ${size}`] : []),
			...(agent ? [`agent: ${agent}`] : []),
		].join(", "),
		lines: [
			grew ? `Memory: ${grew}` : undefined,
			string(result?.reason),
			now ? `Now: ${now}` : undefined,
			string(result?.next),
			result ? undefined : string(call.output),
		].filter((line) => line !== undefined),
	};
}
