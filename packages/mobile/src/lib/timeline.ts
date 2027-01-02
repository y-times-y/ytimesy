import { childTaskPublicItems } from "#/domain/child-task-activity";
import {
	CHANGE_MACHINE_TOOL,
	changedMachine,
	machineChangeRow,
} from "#/domain/machine-change-row";
import {
	type FileChangeEntry,
	liveActivityStatus,
	type SessionItem,
	type UserMessageItem,
} from "#/domain/session-item";

/** What the transcript draws: one item, or a run of tool steps under one line. */
export type TimelineRow =
	| { readonly kind: "item"; readonly id: string; readonly item: SessionItem }
	| {
			readonly kind: "work";
			readonly id: string;
			readonly items: readonly SessionItem[];
	  };

const STEPS: ReadonlySet<SessionItem["kind"]> = new Set([
	"reasoning",
	"commandExecution",
	"fileChange",
	"mcpToolCall",
	"dynamicToolCall",
	"webSearch",
]);

export const isStep = (item: SessionItem) => STEPS.has(item.kind);
export const isStepRunning = (item: SessionItem) =>
	isStep(item) && liveActivityStatus(item) === "inProgress";

/** Items that say nothing on a phone. */
function isSilent(item: SessionItem) {
	if (item.kind === "unknown") return true;
	// What the agent does right now: the working line says it.
	if (item.kind === "reasoning" && item.step) return true;
	if (item.kind === "agentMessage") return !item.text.trim();
	if (item.kind !== "notice") return false;
	return Boolean(
		item.wake ||
			item.pushResult ||
			!(item.message || item.pullRequest || item.stopped),
	);
}

/**
 * Behind the running turn: shown on the message box until the agent takes it.
 * One held for the project's setup begins its thread, so it stays in it.
 */
export const isWaiting = (item: SessionItem): item is UserMessageItem =>
	item.kind === "userMessage" &&
	item.queued === true &&
	item.heldForSetup !== true;

export function timelineRows(items: readonly SessionItem[]): TimelineRow[] {
	const rows: TimelineRow[] = [];
	let run: SessionItem[] = [];
	const flush = () => {
		if (run[0])
			rows.push({ kind: "work", id: `work-${run[0].id}`, items: run });
		run = [];
	};
	for (const item of childTaskPublicItems(items)) {
		if (isSilent(item) || isWaiting(item)) continue;
		if (changedMachine(item)) {
			// Alone, so the line says it and not "used 1 tool".
			flush();
			run.push(item);
			flush();
		} else if (isStep(item)) run.push(item);
		else {
			flush();
			rows.push({ kind: "item", id: item.id, item });
		}
	}
	flush();
	return rows;
}

/**
 * The rows, reusing each earlier row whose content did not change, so a
 * streaming reply redraws one row and not the whole transcript.
 */
export function reuseRows(
	before: readonly TimelineRow[],
	next: readonly TimelineRow[],
): readonly TimelineRow[] {
	const known = new Map(before.map((row) => [row.id, row]));
	const merged = next.map((row) => {
		const old = known.get(row.id);
		return old && JSON.stringify(old) === JSON.stringify(row) ? old : row;
	});
	const same =
		merged.length === before.length &&
		merged.every((row, index) => row === before[index]);
	return same ? before : merged;
}

export type StepIcon = "thought" | "command" | "edit" | "search" | "tool";

export type StepLabel = {
	readonly icon: StepIcon;
	readonly title: string;
	readonly failed?: boolean;
	/** Tapping it shows more. */
	readonly opens?: boolean;
	readonly additions?: number;
	readonly deletions?: number;
};

const fileName = (path: string) => path.split("/").at(-1) || path;
const firstLine = (text: string) => text.trim().split("\n")[0] ?? "";
const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const plural = (count: number, one: string) =>
	`${count} ${one}${count === 1 ? "" : "s"}`;
const sum = (
	changes: readonly FileChangeEntry[],
	field: "additions" | "deletions",
) => changes.reduce((total, change) => total + change[field], 0);

const CHANGE_VERBS = {
	add: ["Creating", "Created"],
	delete: ["Deleting", "Deleted"],
	update: ["Editing", "Edited"],
} as const;

/** How one step reads as a line. */
export function stepLabel(item: SessionItem): StepLabel {
	const running = isStepRunning(item);
	const failed = liveActivityStatus(item) === "failed";
	switch (item.kind) {
		case "reasoning": {
			const said = firstLine(item.summaries[0] ?? "")
				.replace(/[*#]/g, "")
				.trim();
			const took = item.durationSeconds ? ` for ${item.durationSeconds}s` : "";
			return {
				icon: "thought",
				title: said || (running ? "Thinking" : `Thought${took}`),
				opens: item.summaries.some((text) => text.trim()),
			};
		}
		case "commandExecution":
			return {
				icon: "command",
				title: `${running ? "Running" : "Ran"} ${firstLine(item.command)}`,
				failed: failed || Boolean(item.exitCode),
				opens: true,
			};
		case "fileChange": {
			const only = item.changes.length === 1 ? item.changes[0] : undefined;
			const verb = CHANGE_VERBS[only?.change ?? "update"][running ? 0 : 1];
			return {
				icon: "edit",
				title: `${verb} ${only ? fileName(only.path) : plural(item.changes.length, "file")}`,
				failed,
				opens: item.changes.length > 0,
				additions: sum(item.changes, "additions"),
				deletions: sum(item.changes, "deletions"),
			};
		}
		case "webSearch":
			return {
				icon: "search",
				title: item.query ? `Searched ${item.query}` : "Searched the web",
			};
		case "mcpToolCall":
		case "dynamicToolCall":
			if (item.tool === CHANGE_MACHINE_TOOL && "input" in item) {
				const { verb, target, note } = machineChangeRow(item);
				return {
					icon: "tool",
					title: [verb, target, note].filter(Boolean).join(" "),
					failed,
					opens: true,
				};
			}
			return {
				icon: "tool",
				title: sentence(item.tool.replace(/[_-]+/g, " ").trim()),
				failed,
				opens:
					item.kind === "dynamicToolCall" && Boolean(item.input || item.output),
			};
		default:
			return { icon: "tool", title: "" };
	}
}

/** "Edited 2 files, ran 3 commands": a finished run of steps as one line. */
export function workSummary(items: readonly SessionItem[]): StepLabel {
	const files = new Set(
		items.flatMap((item) =>
			item.kind === "fileChange" ? item.changes.map(({ path }) => path) : [],
		),
	).size;
	const count = (...kinds: SessionItem["kind"][]) =>
		items.filter((item) => kinds.includes(item.kind)).length;
	const commands = count("commandExecution");
	const searches = count("webSearch");
	const tools = count("mcpToolCall", "dynamicToolCall");
	const parts: (readonly [number, StepIcon, string])[] = [
		[files, "edit", `edited ${plural(files, "file")}`],
		[commands, "command", `ran ${plural(commands, "command")}`],
		[searches, "search", `searched ${plural(searches, "time")}`],
		[tools, "tool", `used ${plural(tools, "tool")}`],
	];
	const done = parts.filter(([times]) => times > 0);
	return {
		icon: done[0]?.[1] ?? "thought",
		title: sentence(done.map(([, , text]) => text).join(", ")) || "Thought",
	};
}

export type DiffLine = {
	readonly kind: "added" | "removed" | "context" | "hunk";
	readonly text: string;
	readonly number: number | null;
};

/** A unified diff as numbered lines, without git's file headers. */
export function diffLines(patch: string): DiffLine[] {
	const lines: DiffLine[] = [];
	const headers = !/^@@ /m.test(patch) ? "none" : "before-hunk";
	let inHunk = headers === "none";
	let before = 1;
	let after = 1;
	for (const line of patch.replace(/\n$/, "").split("\n")) {
		const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/.exec(line);
		if (line.startsWith("diff --git ")) inHunk = false;
		if (hunk) {
			before = Number(hunk[1]);
			after = Number(hunk[2]);
			inHunk = true;
			lines.push({ kind: "hunk", text: hunk[3] ?? "", number: null });
		} else if (!inHunk || line.startsWith("\\ No newline")) {
			// git's file headers, and its note about the last line
		} else if (line.startsWith("+")) {
			lines.push({ kind: "added", text: line.slice(1), number: after++ });
		} else if (line.startsWith("-")) {
			lines.push({ kind: "removed", text: line.slice(1), number: before++ });
		} else {
			before++;
			const text = line.replace(/^ /, "");
			lines.push({ kind: "context", text, number: after++ });
		}
	}
	return lines;
}
