/**
 * The shells another device of the person opens on this computer from the
 * web's channel (src/domain/remote-channel.ts `terminal.*`): one real shell
 * per browser and chat, in the chat's folder, apart from the app's own
 * Terminal tab (manager.ts), so a browser never types into a shell the person
 * here has open, and revoking a browser ends exactly its shells.
 *
 * Output is kept in memory only (the newest characters), each chunk with its
 * offset in the shell's whole output, so a stream that ended (its byte budget,
 * a network change) is opened again from the offset the page has and nothing
 * is shown twice. A quiet stream pings so nothing on the way closes it. A
 * shell nobody watches goes after a while.
 *
 * By the time a call is here the computer has decided it (the browser's
 * Terminal scope, device-live-reads.ts); this file holds no policy.
 */
import type { TerminalLine } from "../../../../src/domain/remote-channel.ts";
import type { PtyProcess, SpawnPty } from "./manager.ts";
import type { TerminalShell } from "./shell.ts";

/** Shells from other devices at once on this computer. */
export const MAX_REMOTE_TERMINALS = 8;
/** What a stream opened again can catch up on (characters, newest kept). */
export const REMOTE_REPLAY_CHARS = 200_000;
/** A stream ends after about this much output; the page opens it again from its offset (under the hub's 4 MB per response). */
export const REMOTE_STREAM_MAX_CHARS = 3 * 1024 * 1024;
/** A quiet stream says it is alive this often (under the hub's 60 s between frames). */
export const REMOTE_PING_MS = 20_000;
/** A shell no stream has watched for this long goes. */
export const REMOTE_IDLE_MS = 15 * 60_000;
/** Output within this many milliseconds goes as one line. */
const BATCH_MS = 8;

type Viewer = { readonly id: string; readonly label: string };

export type RemoteTerminalSession = {
	readonly viewerId: string;
	readonly label: string;
	readonly chatId: string;
};

type Entry = {
	readonly key: string;
	readonly viewer: Viewer;
	readonly chatId: string;
	readonly pty: PtyProcess;
	replay: string;
	/** Offset just past the last character of output. */
	end: number;
	streams: number;
	wakers: Set<() => void>;
	idle: ReturnType<typeof setTimeout> | null;
	exited: { code: number | null } | null;
	used: number;
};

function clamp(value: number, min: number, max: number) {
	const whole = Number.isFinite(value) ? Math.round(value) : min;
	return Math.min(max, Math.max(min, whole));
}

export function createRemoteTerminals(input: {
	readonly spawn: SpawnPty;
	readonly shell: () => TerminalShell;
	readonly maxTerminals?: number;
	readonly maxReplay?: number;
	readonly streamMaxChars?: number;
	readonly pingMs?: number;
	readonly idleMs?: number;
}) {
	const maxTerminals = input.maxTerminals ?? MAX_REMOTE_TERMINALS;
	const maxReplay = input.maxReplay ?? REMOTE_REPLAY_CHARS;
	const streamMax = input.streamMaxChars ?? REMOTE_STREAM_MAX_CHARS;
	const pingMs = input.pingMs ?? REMOTE_PING_MS;
	const idleMs = input.idleMs ?? REMOTE_IDLE_MS;
	const entries = new Map<string, Entry>();
	const listeners = new Set<() => void>();
	let clock = 0;
	const keyOf = (viewerId: string, chatId: string) => `${viewerId}|${chatId}`;

	const changed = () => {
		for (const listener of listeners) {
			try {
				listener();
			} catch {
				// One listener's failure never hides a change from the others.
			}
		}
	};
	const wake = (entry: Entry) => {
		for (const waker of [...entry.wakers]) waker();
	};
	const armIdle = (entry: Entry) => {
		if (entry.idle) clearTimeout(entry.idle);
		entry.idle = null;
		if (entry.streams > 0 || entry.exited) return;
		entry.idle = setTimeout(() => kill(entry), idleMs);
	};
	const kill = (entry: Entry) => {
		if (entry.exited) return;
		try {
			entry.pty.kill();
		} catch {
			// Already gone.
		}
		// A pty that never reports its exit still ends here.
		finish(entry, null);
	};
	const finish = (entry: Entry, code: number | null) => {
		if (entry.exited) return;
		entry.exited = { code };
		if (entry.idle) clearTimeout(entry.idle);
		entry.idle = null;
		if (entries.get(entry.key) === entry) entries.delete(entry.key);
		wake(entry);
		changed();
	};

	function start(
		viewer: Viewer,
		chatId: string,
		cwd: string,
		cols: number,
		rows: number,
	) {
		while (entries.size >= maxTerminals) {
			let oldest: Entry | null = null;
			for (const found of entries.values())
				if (!oldest || found.used < oldest.used) oldest = found;
			if (!oldest) break;
			kill(oldest);
		}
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
			throw new Error("The terminal could not start on this computer.");
		}
		const entry: Entry = {
			key: keyOf(viewer.id, chatId),
			viewer: { id: viewer.id, label: viewer.label },
			chatId,
			pty,
			replay: "",
			end: 0,
			streams: 0,
			wakers: new Set(),
			idle: null,
			exited: null,
			used: ++clock,
		};
		entries.set(entry.key, entry);
		pty.onData((chunk) => {
			if (entry.exited) return;
			entry.replay += chunk;
			entry.end += chunk.length;
			if (entry.replay.length > maxReplay)
				entry.replay = entry.replay.slice(-maxReplay);
			wake(entry);
		});
		pty.onExit((code) => finish(entry, code));
		changed();
		return entry;
	}

	/** Waits for output, the shell's exit, the stream's end, or the ping time. */
	const waitFor = (entry: Entry, signal: AbortSignal) =>
		new Promise<"data" | "ping" | "end">((resolve) => {
			let timer: ReturnType<typeof setTimeout> | null = null;
			const done = (why: "data" | "ping" | "end") => {
				if (timer) clearTimeout(timer);
				entry.wakers.delete(waker);
				signal.removeEventListener("abort", onAbort);
				resolve(why);
			};
			const waker = () => done("data");
			const onAbort = () => done("end");
			if (signal.aborted) return done("end");
			entry.wakers.add(waker);
			signal.addEventListener("abort", onAbort, { once: true });
			timer = setTimeout(() => done("ping"), pingMs);
		});
	const pause = (ms: number, signal: AbortSignal) =>
		new Promise<void>((resolve) => {
			const timer = setTimeout(finish, ms);
			function finish() {
				clearTimeout(timer);
				signal.removeEventListener("abort", finish);
				resolve();
			}
			signal.addEventListener("abort", finish, { once: true });
		});

	return {
		/**
		 * Starts the browser's shell for the chat (or attaches to it) and streams
		 * it until the stream is aborted, the shell exits, the viewer is slow, or
		 * about `streamMaxChars` were sent. `from` is the offset the page has.
		 */
		async open(
			open: {
				viewer: Viewer;
				chatId: string;
				cwd: string;
				cols: number;
				rows: number;
				from?: number;
			},
			stream: {
				signal: AbortSignal;
				emit: (
					line: TerminalLine,
				) => Promise<"ok" | "cancelled" | "slow-viewer">;
			},
		): Promise<void> {
			const cols = clamp(open.cols, 1, 500);
			const rows = clamp(open.rows, 1, 200);
			let entry = entries.get(keyOf(open.viewer.id, open.chatId));
			if (entry) {
				entry.used = ++clock;
				entry.pty.resize(cols, rows);
			} else entry = start(open.viewer, open.chatId, open.cwd, cols, rows);
			const held = entry;
			held.streams++;
			armIdle(held);
			const { signal, emit } = stream;
			try {
				const first = held.end - held.replay.length;
				let cursor = first;
				if (open.from !== undefined) {
					if (open.from >= first && open.from <= held.end) cursor = open.from;
					else if ((await emit({ kind: "reset" })) !== "ok") return;
				}
				let sent = 0;
				let caughtUp = cursor >= held.end;
				for (;;) {
					if (signal.aborted) return;
					if (cursor < held.end) {
						// New output: wait a moment so a burst goes as one line.
						if (caughtUp) await pause(BATCH_MS, signal);
						if (signal.aborted) return;
						const oldest = held.end - held.replay.length;
						if (cursor < oldest) {
							// The viewer fell behind what is kept: say so, go on from there.
							if ((await emit({ kind: "reset" })) !== "ok") return;
							cursor = oldest;
						}
						const data = held.replay.slice(cursor - oldest);
						const at = cursor;
						cursor = held.end;
						caughtUp = true;
						if ((await emit({ kind: "data", at, data })) !== "ok") return;
						// As sent: escapes make a terminal's control characters longer.
						sent += JSON.stringify(data).length;
						if (sent >= streamMax) return;
						continue;
					}
					if (held.exited) {
						await emit({ kind: "exit", code: held.exited.code });
						return;
					}
					const why = await waitFor(held, signal);
					if (why === "end") return;
					if (why === "ping" && (await emit({ kind: "ping" })) !== "ok") return;
				}
			} finally {
				held.streams--;
				armIdle(held);
			}
		},
		/** Keystrokes into the browser's own shell for the chat (false: it has none). */
		input(viewerId: string, chatId: string, data: string) {
			const entry = entries.get(keyOf(viewerId, chatId));
			if (!entry) return false;
			entry.used = ++clock;
			entry.pty.write(data);
			return true;
		},
		resize(viewerId: string, chatId: string, cols: number, rows: number) {
			const entry = entries.get(keyOf(viewerId, chatId));
			if (!entry) return false;
			entry.pty.resize(clamp(cols, 1, 500), clamp(rows, 1, 200));
			return true;
		},
		/** The browser closed its tab: the shell goes. */
		close(viewerId: string, chatId: string) {
			const entry = entries.get(keyOf(viewerId, chatId));
			if (!entry) return false;
			kill(entry);
			return true;
		},
		/** A browser was revoked or lost Terminal here: all its shells go now. How many. */
		closeViewer(viewerId: string) {
			let closed = 0;
			for (const entry of [...entries.values()])
				if (entry.viewer.id === viewerId) {
					kill(entry);
					closed++;
				}
			return closed;
		},
		/** The person pressed Stop here, or the app quits: every shell goes. */
		closeAll() {
			for (const entry of [...entries.values()]) kill(entry);
		},
		/** The shells other devices have open here now (the computer's banner). */
		live(): RemoteTerminalSession[] {
			return [...entries.values()].map((entry) => ({
				viewerId: entry.viewer.id,
				label: entry.viewer.label,
				chatId: entry.chatId,
			}));
		},
		onChange(listener: () => void) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
	};
}

export type RemoteTerminals = ReturnType<typeof createRemoteTerminals>;
