/**
 * The shells behind the right panel's Terminal tab for chats on this computer:
 * one real shell (a pty) per chat, started in the chat's worktree. A pty is
 * how a shell knows it talks to a terminal (colors, line editing, full-screen
 * programs). The output lives here, in memory, only so a page that comes
 * back (another chat and back) sees what it left; it is never written to disk
 * and never sent to the server.
 *
 * The pty itself is injected (pty.ts has the real one), so this file is plain
 * logic with no native code.
 */
import type { TerminalShell } from "./shell.ts";

/** The part of a pty this file uses (node-pty's IPty satisfies it through pty.ts). */
export interface PtyProcess {
	onData(listener: (chunk: string) => void): void;
	onExit(listener: (code: number | null) => void): void;
	write(chunk: string): void;
	resize(cols: number, rows: number): void;
	kill(): void;
}

export type SpawnPty = (
	file: string,
	args: string[],
	options: {
		cwd: string;
		env: Record<string, string>;
		cols: number;
		rows: number;
	},
) => PtyProcess;

/** What the page is told about a chat's shell. */
export type TerminalEvent =
	| { readonly chatId: string; readonly kind: "data"; readonly data: string }
	| {
			readonly chatId: string;
			readonly kind: "exit";
			readonly code: number | null;
	  };

export const MAX_TERMINALS = 8;
/** What a returning page sees of the output so far (characters, newest kept). */
export const MAX_REPLAY_CHARS = 200_000;
/** Output within this many milliseconds goes to the page as one message. */
export const OUTPUT_BATCH_MS = 8;
export const MIN_COLS = 1;
export const MAX_COLS = 500;
export const MIN_ROWS = 1;
export const MAX_ROWS = 200;

function clamp(value: number, min: number, max: number) {
	const whole = Number.isFinite(value) ? Math.round(value) : min;
	return Math.min(max, Math.max(min, whole));
}

type Entry = {
	pty: PtyProcess;
	owner: unknown;
	replay: string;
	pending: string;
	timer: ReturnType<typeof setTimeout> | null;
	used: number;
};

export function createTerminalManager(input: {
	readonly spawn: SpawnPty;
	readonly shell: () => TerminalShell;
	/** Delivers an event to the window that holds the chat's terminal. */
	readonly push: (owner: unknown, event: TerminalEvent) => void;
	readonly maxTerminals?: number;
	readonly maxReplayBytes?: number;
}) {
	const maxTerminals = input.maxTerminals ?? MAX_TERMINALS;
	const maxReplay = input.maxReplayBytes ?? MAX_REPLAY_CHARS;
	const entries = new Map<string, Entry>();
	let clock = 0;

	const flush = (chatId: string, entry: Entry) => {
		if (entry.timer) clearTimeout(entry.timer);
		entry.timer = null;
		if (!entry.pending) return;
		const data = entry.pending;
		entry.pending = "";
		input.push(entry.owner, { chatId, kind: "data", data });
	};

	const drop = (chatId: string, entry: Entry) => {
		if (entry.timer) clearTimeout(entry.timer);
		entries.delete(chatId);
	};

	function start(
		chatId: string,
		cwd: string,
		cols: number,
		rows: number,
		owner: unknown,
	) {
		const shell = input.shell();
		let pty: PtyProcess;
		try {
			pty = input.spawn(shell.file, shell.args, {
				cwd,
				env: shell.env,
				cols,
				rows,
			});
		} catch {
			// The reason (a missing native piece, a bad folder) stays in the logs
			// of whoever runs the app; the page gets one plain sentence.
			throw new Error("The terminal could not start on this computer.");
		}
		const entry: Entry = {
			pty,
			owner,
			replay: "",
			pending: "",
			timer: null,
			used: ++clock,
		};
		entries.set(chatId, entry);
		pty.onData((chunk) => {
			if (entries.get(chatId) !== entry) return;
			entry.replay += chunk;
			if (entry.replay.length > maxReplay)
				entry.replay = entry.replay.slice(-maxReplay);
			entry.pending += chunk;
			if (!entry.timer)
				entry.timer = setTimeout(() => flush(chatId, entry), OUTPUT_BATCH_MS);
		});
		pty.onExit((code) => {
			if (entries.get(chatId) !== entry) return;
			flush(chatId, entry);
			drop(chatId, entry);
			input.push(entry.owner, { chatId, kind: "exit", code });
		});
		return entry;
	}

	function evictOldest() {
		let oldest: [string, Entry] | null = null;
		for (const found of entries)
			if (!oldest || found[1].used < oldest[1].used) oldest = found;
		if (!oldest) return;
		const [chatId, entry] = oldest;
		drop(chatId, entry);
		input.push(entry.owner, { chatId, kind: "exit", code: null });
		entry.pty.kill();
	}

	return {
		/** Starts the chat's shell, or attaches to the one it has; `replay` is its output so far. */
		open(open: {
			chatId: string;
			cwd: string;
			cols: number;
			rows: number;
			owner: unknown;
		}) {
			const cols = clamp(open.cols, MIN_COLS, MAX_COLS);
			const rows = clamp(open.rows, MIN_ROWS, MAX_ROWS);
			const existing = entries.get(open.chatId);
			if (existing) {
				existing.owner = open.owner;
				existing.used = ++clock;
				// What was not sent yet is in the replay already.
				if (existing.timer) clearTimeout(existing.timer);
				existing.timer = null;
				existing.pending = "";
				existing.pty.resize(cols, rows);
				return { replay: existing.replay };
			}
			while (entries.size >= maxTerminals) evictOldest();
			start(open.chatId, open.cwd, cols, rows, open.owner);
			return { replay: "" };
		},
		write(chatId: string, data: string) {
			const entry = entries.get(chatId);
			if (!entry) return;
			entry.used = ++clock;
			entry.pty.write(data);
		},
		resize(chatId: string, cols: number, rows: number) {
			entries
				.get(chatId)
				?.pty.resize(
					clamp(cols, MIN_COLS, MAX_COLS),
					clamp(rows, MIN_ROWS, MAX_ROWS),
				);
		},
		/** The tab closed: the shell and its output go. */
		close(chatId: string) {
			const entry = entries.get(chatId);
			if (!entry) return;
			drop(chatId, entry);
			entry.pty.kill();
		},
		/** The app quits: every shell goes. */
		closeAll() {
			for (const chatId of [...entries.keys()]) this.close(chatId);
		},
		count: () => entries.size,
	};
}

export type TerminalManager = ReturnType<typeof createTerminalManager>;
