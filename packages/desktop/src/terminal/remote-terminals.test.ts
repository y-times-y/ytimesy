import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { TerminalLine } from "../../../../src/domain/remote-channel.ts";
import type { PtyProcess } from "./manager.ts";
import { createRemoteTerminals } from "./remote-terminals.ts";

/**
 * The shells another device of the person opens on this computer from the
 * web (src/domain/remote-channel.ts `terminal.*`): one per browser and chat,
 * apart from the app's own Terminal tab. Output carries its offset so a
 * stream opened again shows nothing twice; a quiet stream pings; a stream
 * ends near its byte budget; a shell nobody watches goes after a while, and
 * every shell of a browser goes at once when it is revoked.
 */
class FakePty implements PtyProcess {
	written: string[] = [];
	size = { cols: 0, rows: 0 };
	killed = false;
	private data: ((chunk: string) => void)[] = [];
	private exit: ((code: number | null) => void)[] = [];
	onData(listener: (chunk: string) => void) {
		this.data.push(listener);
	}
	onExit(listener: (code: number | null) => void) {
		this.exit.push(listener);
	}
	write(chunk: string) {
		this.written.push(chunk);
	}
	resize(cols: number, rows: number) {
		this.size = { cols, rows };
	}
	kill() {
		this.killed = true;
		for (const listener of this.exit) listener(null);
	}
	emit(chunk: string) {
		for (const listener of this.data) listener(chunk);
	}
	finish(code: number) {
		for (const listener of this.exit) listener(code);
	}
}

const CHAT = "abcdef12-0000-4000-8000-000000000000";
const VIEWER = { id: "viewer-1", label: "Chrome on Mac" };
let ptys: FakePty[];
let cwds: string[];

beforeEach(() => {
	vi.useFakeTimers();
	ptys = [];
	cwds = [];
});
afterEach(() => vi.useRealTimers());

function make(options: { streamMaxChars?: number; maxReplay?: number } = {}) {
	return createRemoteTerminals({
		spawn: (_file, _args, spawnOptions) => {
			cwds.push(spawnOptions.cwd);
			const pty = new FakePty();
			ptys.push(pty);
			return pty;
		},
		shell: () => ({ file: "/bin/zsh", args: ["-l"], env: { TERM: "x" } }),
		...options,
	});
}

/** Opens a stream and collects its lines until it ends. */
function watch(
	terminals: ReturnType<typeof make>,
	options: { from?: number; viewer?: typeof VIEWER } = {},
) {
	const lines: TerminalLine[] = [];
	const abort = new AbortController();
	const done = terminals.open(
		{
			viewer: options.viewer ?? VIEWER,
			chatId: CHAT,
			cwd: "/work/app",
			cols: 80,
			rows: 24,
			...(options.from !== undefined ? { from: options.from } : {}),
		},
		{
			signal: abort.signal,
			emit: async (line) => {
				lines.push(line);
				return "ok";
			},
		},
	);
	return { lines, abort, done };
}

const flush = () => vi.advanceTimersByTimeAsync(20);

it("starts a shell in the chat's folder and streams its output with offsets", async () => {
	const terminals = make();
	const { lines } = watch(terminals);
	await flush();
	expect(cwds).toEqual(["/work/app"]);
	ptys[0]?.emit("hello ");
	ptys[0]?.emit("there");
	await flush();
	expect(lines).toEqual([{ kind: "data", at: 0, data: "hello there" }]);
	ptys[0]?.emit("!");
	await flush();
	expect(lines.at(-1)).toEqual({ kind: "data", at: 11, data: "!" });
});

it("a stream opened again from an offset shows only what is new; one from a forgotten offset starts over", async () => {
	const terminals = make({ maxReplay: 10 });
	const first = watch(terminals);
	await flush();
	ptys[0]?.emit("abcdef");
	await flush();
	first.abort.abort();
	await first.done;
	ptys[0]?.emit("gh");
	const again = watch(terminals, { from: 6 });
	await flush();
	expect(again.lines).toEqual([{ kind: "data", at: 6, data: "gh" }]);
	again.abort.abort();
	await again.done;
	ptys[0]?.emit("ijklmnop");
	const late = watch(terminals, { from: 2 });
	await flush();
	expect(late.lines).toEqual([
		{ kind: "reset" },
		{ kind: "data", at: 6, data: "ghijklmnop" },
	]);
	expect(ptys).toHaveLength(1);
});

it("input and resize reach the browser's own shell only", async () => {
	const terminals = make();
	watch(terminals);
	await flush();
	expect(terminals.input(VIEWER.id, CHAT, "echo hi\r")).toBe(true);
	expect(terminals.resize(VIEWER.id, CHAT, 120, 40)).toBe(true);
	expect(ptys[0]?.written).toEqual(["echo hi\r"]);
	expect(ptys[0]?.size).toEqual({ cols: 120, rows: 40 });
	// Another browser has no shell here: nothing is typed into this one.
	expect(terminals.input("viewer-2", CHAT, "rm -rf /\r")).toBe(false);
	expect(ptys[0]?.written).toEqual(["echo hi\r"]);
});

it("pings a quiet stream every 20 s", async () => {
	const terminals = make();
	const { lines } = watch(terminals);
	await vi.advanceTimersByTimeAsync(20_100);
	expect(lines).toEqual([{ kind: "ping" }]);
});

it("ends a stream near its byte budget so the page opens it again from its offset", async () => {
	const terminals = make({ streamMaxChars: 10 });
	const { lines, done } = watch(terminals);
	await flush();
	ptys[0]?.emit("0123456789AB");
	await flush();
	await done;
	expect(lines).toEqual([{ kind: "data", at: 0, data: "0123456789AB" }]);
	// The shell lives on.
	expect(ptys[0]?.killed).toBe(false);
	expect(terminals.live()).toHaveLength(1);
});

it("tells the stream when the shell exits, and ends it", async () => {
	const terminals = make();
	const { lines, done } = watch(terminals);
	await flush();
	ptys[0]?.finish(3);
	await done;
	expect(lines.at(-1)).toEqual({ kind: "exit", code: 3 });
	expect(terminals.live()).toEqual([]);
});

it("a shell nobody watches goes after 15 minutes; one being watched stays", async () => {
	const terminals = make();
	const watched = watch(terminals);
	await vi.advanceTimersByTimeAsync(20 * 60_000);
	expect(ptys[0]?.killed).toBe(false);
	watched.abort.abort();
	await watched.done;
	await vi.advanceTimersByTimeAsync(14 * 60_000);
	expect(ptys[0]?.killed).toBe(false);
	await vi.advanceTimersByTimeAsync(2 * 60_000);
	expect(ptys[0]?.killed).toBe(true);
	expect(terminals.live()).toEqual([]);
});

it("a revoked browser's shells go at once, and their streams end", async () => {
	const terminals = make();
	const { lines, done } = watch(terminals);
	const other = watch(terminals, {
		viewer: { id: "viewer-2", label: "Safari on iPhone" },
	});
	await flush();
	const changes: number[] = [];
	terminals.onChange(() => changes.push(terminals.live().length));
	expect(terminals.closeViewer(VIEWER.id)).toBe(1);
	await done;
	expect(lines.at(-1)).toEqual({ kind: "exit", code: null });
	expect(ptys[0]?.killed).toBe(true);
	expect(ptys[1]?.killed).toBe(false);
	expect(terminals.live()).toEqual([
		{ viewerId: "viewer-2", label: "Safari on iPhone", chatId: CHAT },
	]);
	expect(changes).toContain(1);
	other.abort.abort();
});

it("lists the live shells for the computer's banner", async () => {
	const terminals = make();
	watch(terminals);
	await flush();
	expect(terminals.live()).toEqual([
		{ viewerId: VIEWER.id, label: VIEWER.label, chatId: CHAT },
	]);
	terminals.closeAll();
	expect(terminals.live()).toEqual([]);
});
