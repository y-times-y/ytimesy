import { type ChildProcess, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
	type BackgroundCommandExit,
	CLAUDE_COMMAND_PREFIX,
	isClaudeCommandId,
} from "#/domain/background-command";

/**
 * Commands a Claude Code turn on this computer left running (a dev server, a
 * long test run). They live inside the CLI that started them, so the turn
 * ends with its answer and that CLI is kept, parked, until its last command
 * ends, the person stops it, or the app quits. While it is parked:
 *
 *  - the chat is free: its next message starts another CLI on a fork of the
 *    session (device-claude-code.ts), which the parked one never writes to;
 *  - the parked CLI does no work of its own: it answers a finished command
 *    with a turn nobody sees, so the last command's end stops it, and any
 *    earlier one's follow-up is interrupted as it begins;
 *  - an end the person did not ask for wakes the chat (local-background-wake.ts).
 *
 * What is parked is also written to a small file, so a command that outlived
 * an app that was killed is ended, and its card closed, at the next launch.
 * The CLIs of turns still running are noted too: one that already started a
 * server would otherwise outlive the app with it.
 */

/** A command the CLI reported as running in the background. */
export type ClaudeTask = {
	/** The CLI's own id for it. */
	readonly taskId: string;
	/** The id its card carries (`claude-…`). */
	readonly commandId: string;
	readonly label: string;
	readonly startedAt: number;
};

type Kept = {
	readonly chatId: string;
	/** Absent: the CLI of a turn that was running, with no card of its own. */
	readonly commandId?: string;
	readonly label: string;
	readonly startedAt: number;
	readonly pid: number;
	/** The app's process: a turn of this very app still runs, and is left alone. */
	readonly app?: number;
	/** Text only this CLI's command line holds: proof that the pid is still it. */
	readonly marker: string;
};

type Parked = {
	readonly chatId: string;
	readonly child: ChildProcess;
	readonly marker: string;
	readonly tasks: Map<string, ClaudeTask>;
	/** Commands the person asked to stop: their end wakes nobody. */
	readonly stopping: Set<string>;
	/** A command ended while others run: the CLI's follow-up turn is interrupted as it begins. */
	quiet: boolean;
};

export type ClaudePids = {
	/** Kept for the commands they left running, or for their chat's next message. */
	readonly parked: readonly number[];
	/** Of turns that run now. */
	readonly running: readonly number[];
};

export type LocalClaudeBackgroundOptions = {
	/** Where what is parked is noted for the next launch; absent: it is not. */
	readonly stateFile?: string;
	/** Ends a CLI and everything it started. */
	readonly end: (child: ChildProcess) => void;
	/** A command ended: its card is closed at once. */
	readonly closed?: (chatId: string, exit: BackgroundCommandExit) => void;
	/** A chat has commands to watch now. */
	readonly onPark?: (chatId: string) => void;
	/** The process ids of the CLIs changed (the app ends them if this process cannot). */
	readonly onPids?: (pids: ClaudePids) => void;
	readonly now?: () => number;
	/** A process's whole command line, or null when it is gone. */
	readonly commandLine?: (pid: number) => string | null;
	readonly killGroup?: (pid: number) => void;
};

const TAIL_BYTES = 4_000;

function tailOf(file: string) {
	if (!file) return "";
	try {
		const handle = fs.openSync(file, "r");
		try {
			const { size } = fs.fstatSync(handle);
			const length = Math.min(size, TAIL_BYTES);
			const bytes = Buffer.alloc(length);
			fs.readSync(handle, bytes, 0, length, size - length);
			return bytes.toString("utf8").split("\n").slice(-20).join("\n").trim();
		} finally {
			fs.closeSync(handle);
		}
	} catch {
		return "";
	}
}

/** The exit status of a task notification: the CLI names a failure's code only in its summary. */
function exitCodeOf(status: unknown, summary: string): number | "interrupted" {
	if (status === "completed") return 0;
	if (status !== "failed") return "interrupted";
	const code = /exit code (\d+)/.exec(summary)?.[1];
	return code ? Number(code) : 1;
}

function processCommandLine(pid: number) {
	if (process.platform === "win32") return null;
	try {
		return execFileSync("ps", ["-ww", "-o", "command=", "-p", String(pid)], {
			encoding: "utf8",
			timeout: 5_000,
		});
	} catch {
		return null;
	}
}

function endGroup(pid: number) {
	try {
		process.kill(-pid, "SIGTERM");
	} catch {
		// Gone already.
	}
}

export const newClaudeCommandId = () =>
	`${CLAUDE_COMMAND_PREFIX}${randomUUID()}`;

export function createLocalClaudeBackground(
	options: LocalClaudeBackgroundOptions,
) {
	const now = options.now ?? Date.now;
	const parked = new Set<Parked>();
	/** The CLIs of turns that run now. */
	const active = new Map<
		ChildProcess,
		{ chatId: string; marker: string; resting?: true }
	>();
	/** Ends the chat has not been told of yet. */
	const untold = new Map<string, BackgroundCommandExit[]>();

	function note() {
		const pidsOf = (children: readonly ChildProcess[]) =>
			children.flatMap(({ pid }) => (pid ? [pid] : []));
		options.onPids?.({
			parked: pidsOf([
				...[...parked].map(({ child }) => child),
				...[...active].flatMap(([child, { resting }]) =>
					resting ? [child] : [],
				),
			]),
			running: pidsOf(
				[...active].flatMap(([child, { resting }]) => (resting ? [] : [child])),
			),
		});
		if (!options.stateFile) return;
		const kept: Kept[] = [...parked].flatMap((entry) =>
			entry.child.pid
				? [...entry.tasks.values()].map((task) => ({
						chatId: entry.chatId,
						commandId: task.commandId,
						label: task.label,
						startedAt: task.startedAt,
						pid: entry.child.pid as number,
						marker: entry.marker,
					}))
				: [],
		);
		for (const [child, { chatId, marker }] of active)
			if (child.pid)
				kept.push({
					chatId,
					label: "",
					startedAt: now(),
					pid: child.pid,
					marker,
					app: process.pid,
				});
		try {
			fs.mkdirSync(path.dirname(options.stateFile), { recursive: true });
			fs.writeFileSync(options.stateFile, JSON.stringify(kept), {
				mode: 0o600,
			});
		} catch {
			// The next launch then finds nothing to tidy.
		}
	}

	function finish(
		entry: Parked,
		task: ClaudeTask,
		end: {
			exitCode: number | "interrupted";
			outputPath?: string;
			/** Wakes the chat: not for a stop, or an app that is closing. */
			tell: boolean;
		},
	) {
		if (!entry.tasks.delete(task.taskId)) return;
		const exit: BackgroundCommandExit = {
			id: task.commandId,
			label: task.label,
			startedAt: task.startedAt,
			endedAt: now(),
			exitCode: end.exitCode,
			outputPath: end.outputPath || "(not kept)",
			lastLines: tailOf(end.outputPath ?? ""),
		};
		if (end.tell)
			untold.set(entry.chatId, [...(untold.get(entry.chatId) ?? []), exit]);
		options.closed?.(entry.chatId, exit);
	}

	function write(entry: Parked, request: Record<string, unknown>) {
		const { stdin } = entry.child;
		if (!stdin?.writable) return false;
		stdin.write(
			`${JSON.stringify({ type: "control_request", request_id: randomUUID(), request })}\n`,
		);
		return true;
	}

	/** Every command of the CLI is over: nothing it could still do is wanted. */
	function release(entry: Parked) {
		if (!parked.delete(entry)) return;
		options.end(entry.child);
		note();
	}

	function line(entry: Parked, text: string) {
		if (!parked.has(entry) || !text.includes('"system"')) return;
		let event: Record<string, unknown>;
		try {
			event = JSON.parse(text) as Record<string, unknown>;
		} catch {
			return;
		}
		if (event.type !== "system") return;
		if (event.subtype === "init" && entry.quiet) {
			entry.quiet = false;
			write(entry, { subtype: "interrupt" });
			return;
		}
		if (event.subtype !== "task_notification") return;
		const task = entry.tasks.get(String(event.task_id));
		if (!task) return;
		const stopped = entry.stopping.has(task.commandId);
		finish(entry, task, {
			exitCode: stopped
				? "interrupted"
				: exitCodeOf(event.status, String(event.summary ?? "")),
			outputPath:
				typeof event.output_file === "string" ? event.output_file : "",
			tell: !stopped,
		});
		if (!entry.tasks.size) return release(entry);
		entry.quiet = true;
		note();
	}

	return {
		/** A turn's CLI started: it ends with the app, whatever it has started by then. */
		track(input: {
			readonly chatId: string;
			readonly child: ChildProcess;
			readonly marker: string;
		}) {
			const known = active.has(input.child);
			active.set(input.child, { chatId: input.chatId, marker: input.marker });
			if (!known)
				input.child.once("close", () => {
					if (active.delete(input.child)) note();
				});
			note();
		},
		/** A tracked CLI waits for its chat's next message (local-claude-kept.ts): it ends with the app too. */
		rest(child: ChildProcess) {
			const entry = active.get(child);
			if (!entry) return;
			active.set(child, { ...entry, resting: true });
			note();
		},
		/** Keeps a turn's CLI while its commands run; the turn hands every later line of its output on. */
		park(input: {
			readonly chatId: string;
			readonly child: ChildProcess;
			readonly marker: string;
			readonly tasks: readonly ClaudeTask[];
		}) {
			const entry: Parked = {
				chatId: input.chatId,
				child: input.child,
				marker: input.marker,
				tasks: new Map(input.tasks.map((task) => [task.taskId, task])),
				stopping: new Set(),
				quiet: false,
			};
			parked.add(entry);
			active.delete(input.child);
			input.child.once("close", () => {
				if (!parked.delete(entry)) return;
				// The CLI went away by itself, and its commands with it.
				for (const task of [...entry.tasks.values()])
					finish(entry, task, {
						exitCode: "interrupted",
						tell: !entry.stopping.has(task.commandId),
					});
				note();
			});
			note();
			options.onPark?.(input.chatId);
			return {
				line: (text: string) => line(entry, text),
				/** The turn did not settle: the CLI is not kept after all. */
				end() {
					for (const task of [...entry.tasks.values()])
						finish(entry, task, { exitCode: "interrupted", tell: false });
					release(entry);
				},
			};
		},
		/** The chat's commands that still run, oldest first. */
		running: (chatId: string): ClaudeTask[] =>
			[...parked]
				.filter((entry) => entry.chatId === chatId)
				.flatMap((entry) => [...entry.tasks.values()]),
		/** The commands whose end the chat has not been told of. */
		untold: (chatId: string) =>
			(untold.get(chatId) ?? []).map((exit) => exit.id),
		/** Those ends, handed over once. */
		take(chatId: string) {
			const exits = untold.get(chatId) ?? [];
			untold.delete(chatId);
			return exits;
		},
		/** The person's Stop on one command: true when it was one of these. */
		stop(commandId: string) {
			for (const entry of parked)
				for (const task of entry.tasks.values()) {
					if (task.commandId !== commandId) continue;
					entry.stopping.add(commandId);
					if (
						entry.tasks.size > 1 &&
						write(entry, { subtype: "stop_task", task_id: task.taskId })
					)
						return true;
					for (const other of [...entry.tasks.values()])
						finish(entry, other, {
							exitCode: "interrupted",
							tell: other.commandId !== commandId,
						});
					release(entry);
					return true;
				}
			return false;
		},
		/** The app is closing: every parked CLI and its commands end now. */
		stopAll() {
			for (const entry of [...parked]) {
				for (const task of [...entry.tasks.values()])
					finish(entry, task, { exitCode: "interrupted", tell: false });
				parked.delete(entry);
				options.end(entry.child);
			}
			untold.clear();
			note();
		},
		/** What an earlier launch left behind: its processes are ended and its cards closed. */
		recover() {
			if (!options.stateFile) return;
			let kept: Kept[];
			try {
				kept = JSON.parse(fs.readFileSync(options.stateFile, "utf8")) as Kept[];
			} catch {
				return;
			}
			if (!Array.isArray(kept)) return;
			const commandLine = options.commandLine ?? processCommandLine;
			const seen = new Set<number>();
			for (const entry of kept) {
				if (entry.app === process.pid) continue;
				if (!seen.has(entry.pid)) {
					seen.add(entry.pid);
					// A pid is reused: only a process that is still that CLI is ended.
					if (entry.marker && commandLine(entry.pid)?.includes(entry.marker))
						(options.killGroup ?? endGroup)(entry.pid);
				}
				if (!isClaudeCommandId(entry.commandId ?? "")) continue;
				options.closed?.(entry.chatId, {
					id: entry.commandId as string,
					label: entry.label,
					startedAt: entry.startedAt,
					endedAt: now(),
					exitCode: "interrupted",
					outputPath: "(not kept)",
					lastLines: "",
				});
			}
			note();
		},
	};
}

export type LocalClaudeBackground = ReturnType<
	typeof createLocalClaudeBackground
>;
