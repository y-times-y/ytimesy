import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
	createTerminalManager,
	type PtyProcess,
	type TerminalEvent,
} from "./manager.ts";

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

const OWNER = { id: 1 };
let spawned: { file: string; cwd: string; cols: number; rows: number }[];
let ptys: FakePty[];
let events: { owner: unknown; event: TerminalEvent }[];

function make(
	options: { maxTerminals?: number; maxReplayBytes?: number } = {},
) {
	return createTerminalManager({
		spawn: (file, _args, spawnOptions) => {
			spawned.push({
				file,
				cwd: spawnOptions.cwd,
				cols: spawnOptions.cols,
				rows: spawnOptions.rows,
			});
			const pty = new FakePty();
			ptys.push(pty);
			return pty;
		},
		shell: () => ({ file: "/bin/zsh", args: ["-l"], env: { TERM: "x" } }),
		push: (owner, event) => events.push({ owner, event }),
		...options,
	});
}

beforeEach(() => {
	vi.useFakeTimers();
	spawned = [];
	ptys = [];
	events = [];
});
afterEach(() => vi.useRealTimers());

const open = (manager: ReturnType<typeof make>, id = "chat-1") =>
	manager.open({
		chatId: id,
		cwd: `/work/${id}`,
		cols: 80,
		rows: 24,
		owner: OWNER,
	});

it("starts one shell in the chat's worktree at the asked size", () => {
	const manager = make();
	const result = open(manager);
	expect(result).toEqual({ replay: "" });
	expect(spawned).toEqual([
		{ file: "/bin/zsh", cwd: "/work/chat-1", cols: 80, rows: 24 },
	]);
});

it("keeps one shell per chat: opening again attaches to it and replays its output", () => {
	const manager = make();
	open(manager);
	ptys[0]?.emit("hello\r\n");
	vi.advanceTimersByTime(50);
	const again = manager.open({
		chatId: "chat-1",
		cwd: "/elsewhere",
		cols: 100,
		rows: 30,
		owner: { id: 2 },
	});
	expect(spawned).toHaveLength(1);
	expect(again.replay).toBe("hello\r\n");
	expect(ptys[0]?.size).toEqual({ cols: 100, rows: 30 });
	// Output now goes to the window that attached last.
	ptys[0]?.emit("more");
	vi.advanceTimersByTime(50);
	expect(events.at(-1)?.owner).toEqual({ id: 2 });
});

it("sends output as events, coalescing a burst into one", () => {
	const manager = make();
	open(manager);
	ptys[0]?.emit("a");
	ptys[0]?.emit("b");
	ptys[0]?.emit("c");
	expect(events).toHaveLength(0);
	vi.advanceTimersByTime(50);
	expect(events).toEqual([
		{ owner: OWNER, event: { chatId: "chat-1", kind: "data", data: "abc" } },
	]);
});

it("writes input and resizes only the chat's own shell", () => {
	const manager = make();
	open(manager, "a");
	open(manager, "b");
	manager.write("a", "pwd\r");
	manager.resize("b", 120, 40);
	expect(ptys[0]?.written).toEqual(["pwd\r"]);
	expect(ptys[1]?.written).toEqual([]);
	expect(ptys[1]?.size).toEqual({ cols: 120, rows: 40 });
	expect(ptys[0]?.size).toEqual({ cols: 0, rows: 0 });
});

it("clamps a silly size and ignores input for a chat with no shell", () => {
	const manager = make();
	open(manager);
	manager.resize("chat-1", 100_000, 0);
	expect(ptys[0]?.size).toEqual({ cols: 500, rows: 1 });
	expect(() => manager.write("nope", "x")).not.toThrow();
	expect(() => manager.resize("nope", 80, 24)).not.toThrow();
});

it("tells the page when the shell exits and starts a fresh one on the next open", () => {
	const manager = make();
	open(manager);
	ptys[0]?.finish(0);
	expect(events.at(-1)?.event).toEqual({
		chatId: "chat-1",
		kind: "exit",
		code: 0,
	});
	open(manager);
	expect(spawned).toHaveLength(2);
});

it("closes the chat's shell on request", () => {
	const manager = make();
	open(manager);
	manager.close("chat-1");
	expect(ptys[0]?.killed).toBe(true);
	expect(manager.count()).toBe(0);
	open(manager);
	expect(spawned).toHaveLength(2);
});

it("closes every shell when the app quits", () => {
	const manager = make();
	open(manager, "a");
	open(manager, "b");
	manager.closeAll();
	expect(ptys.every((pty) => pty.killed)).toBe(true);
	expect(manager.count()).toBe(0);
});

it("keeps only the newest output for a returning page, in memory only", () => {
	const manager = make({ maxReplayBytes: 10 });
	open(manager);
	ptys[0]?.emit("0123456789");
	ptys[0]?.emit("abcde");
	const again = open(manager);
	expect(again.replay).toBe("56789abcde");
});

it("limits how many shells live at once by closing the longest-unused one", () => {
	const manager = make({ maxTerminals: 2 });
	open(manager, "a");
	open(manager, "b");
	open(manager, "c");
	expect(ptys[0]?.killed).toBe(true);
	expect(ptys[1]?.killed).toBe(false);
	expect(manager.count()).toBe(2);
});

it("ignores output and exit from a shell that was already replaced", () => {
	const manager = make();
	open(manager);
	manager.close("chat-1");
	events.length = 0;
	ptys[0]?.emit("late");
	ptys[0]?.finish(1);
	vi.advanceTimersByTime(50);
	expect(events).toEqual([]);
});

it("reports a shell that cannot start without leaving a half-made entry", () => {
	const manager = createTerminalManager({
		spawn: () => {
			throw new Error("posix_spawnp failed.");
		},
		shell: () => ({ file: "/bin/zsh", args: [], env: {} }),
		push: () => undefined,
	});
	expect(() =>
		manager.open({ chatId: "x", cwd: "/w", cols: 80, rows: 24, owner: OWNER }),
	).toThrow("The terminal could not start on this computer.");
	expect(manager.count()).toBe(0);
});
