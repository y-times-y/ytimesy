import { KIND_TAGS } from "./helper-names";
import { SessionItemId } from "./ids";
import type { SessionItem } from "./session-item";

/**
 * Background commands: shell commands an agent started with its command
 * tool's background option. They outlive the agent's step and turn, run until
 * they exit, the agent or the user stops them, the chat's machine stops, or
 * the safety cap (lean-engine.ts) ends them; the agent that started one gets
 * a notice when it exits (background-command-notices.ts).
 */

/** What a background command's card records (DynamicToolCallItem.background). */
export type BackgroundCommandRecord = {
	readonly id: string;
	/** A short label derived from the command (backgroundCommandLabel). */
	readonly label: string;
	/** Epoch ms. */
	readonly startedAt: number;
	/** The agent waits for it (wake_me): the chat shows what for, with Cancel. */
	readonly wake?: true;
	/** Set once it exited: its exit status, or "interrupted" when none was recorded. */
	readonly exitCode?: number | "interrupted";
	/** Epoch ms; set with exitCode. */
	readonly endedAt?: number;
};

/**
 * A command Claude Code itself runs on a person's computer: it lives in the
 * CLI that started it (local-claude-background.ts), not in a command session
 * of ytimesy's own tools, so it is watched and stopped there.
 */
export const CLAUDE_COMMAND_PREFIX = "claude-";
export const isClaudeCommandId = (id: string) =>
	id.startsWith(CLAUDE_COMMAND_PREFIX);

export type BackgroundCommandStatus =
	| "running"
	| "exited"
	| "failed"
	| "stopped";

const LABEL_MAX_CHARACTERS = 60;

/** A short label for a command: its first meaningful line, without a leading `cd …`. */
export function backgroundCommandLabel(command: string): string {
	const line =
		command
			.split("\n")
			.map((part) => part.trim())
			.find(
				(part) => part && !part.startsWith("#") && !/^cd\s+[^;&|]+$/.test(part),
			) ?? "";
	const text = line
		.replace(/^(cd\s+(?:"[^"]*"|'[^']*'|\S+)\s*(?:&&|;)\s*)+/, "")
		.replace(/\s+/g, " ")
		.trim();
	if (!text) return "command";
	return text.length > LABEL_MAX_CHARACTERS
		? `${text.slice(0, LABEL_MAX_CHARACTERS - 1)}…`
		: text;
}

/** The record of a tool result that started a background command, by itself (lean-engine.ts) or to wait for it (chat-wake-tool.ts). */
export function startedBackgroundRecord(
	value: unknown,
	now: number,
): BackgroundCommandRecord | null {
	const output = value as Record<string, unknown> | null;
	if (
		output?.background !== true ||
		output.status !== "running" ||
		typeof output.id !== "string" ||
		typeof output.command !== "string"
	)
		return null;
	return {
		id: output.id,
		label:
			typeof output.label === "string"
				? output.label
				: backgroundCommandLabel(output.command),
		startedAt: now,
		...(output.wake === true ? { wake: true as const } : {}),
	};
}

/** The command wrapper's line when the kernel's own count of memory kills rose while the command ran. */
export const MEMORY_KILL_LINE =
	"[Out of memory: the system killed a process on this machine while this ran.]";

/**
 * What an agent reads beside the exit code when memory ran out: it can grow
 * the machine itself (own-machine.ts). Where it cannot, its reply tells the
 * person or the Super agent. The code is often not 137: a script around the
 * killed type check ends with its own.
 */
export const outOfMemoryNote = (
	exitCode: number | "interrupted" | null,
	output = "",
) =>
	exitCode === 137 || output.includes(MEMORY_KILL_LINE)
		? ` (${exitCode === 137 ? "killed" : "something in it was killed"}${output.includes(MEMORY_KILL_LINE) ? ":" : ", most likely because"} the machine ran out of memory. change_machine gives it more if you have that tool, and then run this again; otherwise say so in your reply)`
		: "";

/**
 * The exit code of a command somebody ended: Ctrl-C (130), or `kill` and the
 * like (143). 137 is not one: the system does that when memory runs out.
 */
export const wasStopped = (exitCode: number | "interrupted" | undefined) =>
	exitCode === 130 || exitCode === 143;

export function backgroundCommandStatus(
	record: BackgroundCommandRecord,
): BackgroundCommandStatus {
	if (record.exitCode === undefined) return "running";
	if (wasStopped(record.exitCode)) return "stopped";
	return record.exitCode === 0 ? "exited" : "failed";
}

/** "45s", "3m", "1h 5m". */
export function formatCommandDuration(milliseconds: number): string {
	const seconds = Math.max(0, Math.round(milliseconds / 1000));
	if (seconds < 60) return `${seconds}s`;
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes}m`;
	const hours = Math.floor(minutes / 60);
	return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
}

/** The card's live state: "running 3m", "exited 0", "failed (exit 2)", "interrupted". */
export function backgroundCommandStateText(
	record: BackgroundCommandRecord,
	now: number,
): string {
	if (record.exitCode === undefined)
		return `running ${formatCommandDuration(now - record.startedAt)}`;
	if (record.exitCode === "interrupted") return "interrupted";
	if (wasStopped(record.exitCode)) return "stopped";
	return record.exitCode === 0
		? "exited 0"
		: `failed (exit ${record.exitCode})`;
}

/** How long a background command may run (the server's default; YTIMESY_BACKGROUND_COMMAND_MAX_SECONDS overrides it there). */
export const BACKGROUND_COMMAND_DEFAULT_MAX_SECONDS = 6 * 60 * 60;

export type RunningBackgroundCommand = {
	readonly id: string;
	readonly label: string;
	readonly startedAt: number;
	readonly wake?: true;
	readonly status: "running";
};

/**
 * The background commands a chat's timeline records as still running, oldest
 * first. Commands older than `maxSeconds` are past the safety cap and left out.
 */
export function runningBackgroundCommands(
	items: readonly SessionItem[],
	now: number,
	maxSeconds: number,
): RunningBackgroundCommand[] {
	const running = new Map<string, RunningBackgroundCommand>();
	for (const item of items) {
		if (item.kind !== "dynamicToolCall" || !item.background) continue;
		const record = item.background;
		if (record.exitCode !== undefined) {
			running.delete(record.id);
			continue;
		}
		// Claude Code's own have no safety cap: they end with the app at the latest.
		if (
			now - record.startedAt > maxSeconds * 1000 &&
			!isClaudeCommandId(record.id)
		)
			continue;
		running.set(record.id, {
			id: record.id,
			label: record.label,
			startedAt: record.startedAt,
			...(record.wake ? { wake: true as const } : {}),
			status: "running",
		});
	}
	return [...running.values()].sort((a, b) => a.startedAt - b.startedAt);
}

/**
 * What the computer that keeps a chat says runs in it: every command its
 * timeline left open when `at` was read. The open chat keeps older turns as
 * they were when they were read, so their cards alone do not say an end.
 */
export type OpenCommands = {
	/** Epoch ms. A command started later (by the turn that runs now) is not judged by this. */
	readonly at: number;
	readonly running: readonly BackgroundCommandRecord[];
};

/** The commands that run, by the computer's word, and by the cards for what started after it. */
export function runningCommandsOfHeldChat(
	items: readonly SessionItem[],
	open: OpenCommands | undefined,
	now: number,
	maxSeconds: number,
): RunningBackgroundCommand[] {
	const shown = runningBackgroundCommands(items, now, maxSeconds);
	if (!open) return shown;
	const said = open.running
		.filter(
			(record) =>
				isClaudeCommandId(record.id) ||
				now - record.startedAt <= maxSeconds * 1000,
		)
		.map(
			({ id, label, startedAt, wake }): RunningBackgroundCommand => ({
				id,
				label,
				startedAt,
				...(wake ? { wake } : {}),
				status: "running",
			}),
		);
	// A card shown here may already say the end of one the word still names.
	const ended = new Set(
		items.flatMap((item) =>
			item.kind === "dynamicToolCall" && item.background?.exitCode !== undefined
				? [item.background.id]
				: [],
		),
	);
	const known = new Set(said.map(({ id }) => id));
	return [
		...said.filter(({ id }) => !ended.has(id)),
		...shown.filter(
			({ id, startedAt }) => startedAt > open.at && !known.has(id),
		),
	].sort((a, b) => a.startedAt - b.startedAt);
}

/** Whether the timeline records a background command that has not exited yet. */
export function hasOpenBackgroundCommand(items: readonly SessionItem[]) {
	return items.some(
		(item) =>
			item.kind === "dynamicToolCall" &&
			item.background !== undefined &&
			item.background.exitCode === undefined,
	);
}

/**
 * An item as a chat's copy on another machine holds it: a command still
 * running stays where it was started, and nothing there would ever report its
 * end, so the copy records it as ended without a status.
 */
export function withCommandLeftBehind<T>(item: T, now: number): T {
	const { background } = item as {
		readonly background?: BackgroundCommandRecord | true;
	};
	if (typeof background !== "object" || background.exitCode !== undefined)
		return item;
	return {
		...item,
		background: { ...background, exitCode: "interrupted", endedAt: now },
	};
}

/** An exited background command as observed on the machine. */
export type BackgroundCommandExit = {
	readonly id: string;
	readonly label: string;
	readonly startedAt: number;
	readonly endedAt: number;
	readonly exitCode: number | "interrupted";
	readonly stopped?: "timeout" | "output_limit" | null;
	readonly outputPath: string;
	readonly lastLines: string;
};

const NOTICE_TAIL_CHARACTERS = 1200;

/** The notice the agent that started the command reads (bounded). */
export function backgroundCommandNotice(exit: BackgroundCommandExit): string {
	const status =
		exit.exitCode === "interrupted"
			? "was interrupted (no exit status)"
			: `finished with exit ${exit.exitCode}${exit.stopped === "timeout" ? " (stopped at its time limit)" : exit.stopped === "output_limit" ? " (stopped: output limit)" : outOfMemoryNote(exit.exitCode, exit.lastLines)}`;
	const tail = exit.lastLines.trim();
	const lastLines = tail
		? tail.length > NOTICE_TAIL_CHARACTERS
			? `…${tail.slice(-NOTICE_TAIL_CHARACTERS)}`
			: tail
		: "(no output)";
	return `Background command ${exit.id} (${exit.label}) ${status} after ${formatCommandDuration(exit.endedAt - exit.startedAt)}; output: ${exit.outputPath}; last lines:\n${lastLines}`;
}

/** The model message carrying one or more notices: runtime status, not a user request. */
export function backgroundCommandNoticeMessage(
	exits: readonly BackgroundCommandExit[],
): string {
	return `${exits.map(backgroundCommandNotice).join("\n\n")}\n\n(Runtime notice, not a new user request.)`;
}

/** The quiet timeline line for an exit. */
export function backgroundCommandNoticeLine(exit: {
	readonly label: string;
	readonly exitCode: number | "interrupted";
	readonly startedAt: number;
	readonly endedAt: number;
}): string {
	const how =
		exit.exitCode === "interrupted"
			? "was interrupted"
			: exit.exitCode === 0
				? "finished"
				: wasStopped(exit.exitCode)
					? "was stopped"
					: `failed (exit ${exit.exitCode})`;
	return `${KIND_TAGS.background}: ${exit.label} ${how} after ${formatCommandDuration(exit.endedAt - exit.startedAt)}`;
}

/**
 * Records exits on the cards that started those commands and appends a quiet
 * notice line for each exit that was `announced` (not stopped or waited on by
 * the agent itself). Returns the same array when nothing changed.
 */
export function withBackgroundCommandExits(
	items: readonly SessionItem[],
	exits: readonly (BackgroundCommandExit & { readonly announced: boolean })[],
): SessionItem[] {
	const byId = new Map(exits.map((exit) => [exit.id, exit]));
	let changed = false;
	const next: SessionItem[] = [];
	const notices: SessionItem[] = [];
	for (const item of items) {
		const exit =
			item.kind === "dynamicToolCall" && item.background
				? byId.get(item.background.id)
				: undefined;
		if (
			!exit ||
			item.kind !== "dynamicToolCall" ||
			!item.background ||
			item.background.exitCode !== undefined
		) {
			next.push(item);
			continue;
		}
		changed = true;
		next.push({
			...item,
			background: {
				...item.background,
				exitCode: exit.exitCode,
				endedAt: exit.endedAt,
			},
		});
		if (exit.announced)
			notices.push({
				kind: "notice",
				id: SessionItemId(`${item.id}:background-exit`),
				message: backgroundCommandNoticeLine(exit),
				background: true,
			});
	}
	return changed ? [...next, ...notices] : (items as SessionItem[]);
}
