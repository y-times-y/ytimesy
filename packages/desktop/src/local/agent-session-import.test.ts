import { describe, expect, it, vi } from "vitest";
import type {
	AgentSessionRow,
	AgentSessionsAnswer,
} from "../../../../src/domain/agent-sessions-view.ts";
import type { ImportedHistory } from "../../../../src/local-sessions/import-items.ts";
import type { SessionRef } from "../../../../src/local-sessions/types.ts";
import {
	createSessionImporter,
	type ImportHistoryWrite,
	type ImportStubWrite,
	importedChatId,
	STUB_BATCH,
} from "./agent-session-import.ts";

const key = (n: number) => `s${String(n).padStart(3, "0")}`.padEnd(24, "x");
const row = (
	n: number,
	over: Partial<AgentSessionRow> = {},
): AgentSessionRow => ({
	agent: "claude",
	id: key(n),
	title: `Title ${n}`,
	folder: "/work/app",
	display: "~/app",
	branch: null,
	messages: 4,
	updatedAt: 1_000_000 - n,
	...over,
});
const history = (n: number): ImportedHistory =>
	({
		items: [{ kind: "userMessage", id: `i${n}`, text: `Q${n}` }],
		messages: [{ role: "user", content: `Q${n}` }],
		title: `Full title ${n}`,
		messageCount: 4,
		leftOutEvents: 0,
		trimmedForModel: false,
	}) as unknown as ImportedHistory;

type State = "pending" | "missing" | "ready";

function setup(
	count: number,
	opts: {
		corrupt?: number[];
		/** This session's first read fails, the next one works. */
		failFirstReadOf?: number;
		onRead?: () => void;
		states?: Map<string, State>;
		truncated?: boolean;
		concurrency?: number;
		/** A read the test finishes by hand (by session number). */
		hold?: number[];
		/** Holds the answer of the nth read of the chats' states (from 1), already read. */
		holdStates?: (call: number) => Promise<void> | undefined;
	} = {},
) {
	const rows = Array.from({ length: count }, (_, n) => row(n));
	const answer: AgentSessionsAnswer = {
		sessions: rows,
		problems: [],
		withoutFolder: 0,
		truncated: opts.truncated ?? false,
	};
	const states = opts.states ?? new Map<string, State>();
	const events: string[] = [];
	const readOrder: number[] = [];
	let reading = 0;
	let maxReading = 0;
	let stateReads = 0;
	const failed = new Set<number>();
	const stubs: ImportStubWrite[] = [];
	const histories: ImportHistoryWrite[] = [];
	const missing: string[] = [];
	const releases = new Map<number, () => void>();
	let running: boolean | null = null;
	const statuses: {
		done: number;
		runTotal: number;
		phase: string;
		loading: number;
		imported: number;
	}[] = [];
	const yieldNow = vi.fn(async () => undefined);
	const importer = createSessionImporter({
		list: async () => answer,
		ref: (id) =>
			({
				tool: "claude",
				id,
				location: id,
				cwd: "/work/app",
			}) as unknown as SessionRef,
		read: async (ref) => {
			const n = Number(String(ref.id).slice(1, 4));
			reading++;
			opts.onRead?.();
			maxReading = Math.max(maxReading, reading);
			readOrder.push(n);
			try {
				if (opts.hold?.includes(n))
					await new Promise<void>((resolve) => releases.set(n, resolve));
				else await Promise.resolve();
				if (opts.corrupt?.includes(n)) throw new Error("bad json");
				if (opts.failFirstReadOf === n && !failed.has(n)) {
					failed.add(n);
					throw new Error("busy");
				}
				return history(n);
			} finally {
				reading--;
			}
		},
		states: async (ids) => {
			const found = new Map(
				ids.flatMap((id) => (states.has(id) ? [[id, states.get(id)]] : [])),
			) as Map<string, State>;
			await opts.holdStates?.(++stateReads);
			return found;
		},
		stubs: async (batch) => {
			events.push(`stubs:${batch.length}`);
			for (const stub of batch) {
				if (states.has(stub.chatId)) continue;
				states.set(stub.chatId, "pending");
				stubs.push(stub);
			}
		},
		history: async (input) => {
			if (states.get(input.chatId) === "ready") return "exists";
			states.set(input.chatId, "ready");
			histories.push(input);
			return "written";
		},
		missing: async (chatId) => {
			states.set(chatId, "missing");
			missing.push(chatId);
		},
		concurrency: opts.concurrency ?? 3,
		yieldNow,
		persist: {
			load: () => running === true,
			save: (value) => {
				running = value;
			},
		},
		onStatus: (status) => statuses.push(status),
	});
	return {
		importer,
		rows,
		stubs,
		histories,
		missing,
		states,
		events,
		readOrder,
		yieldNow,
		statuses,
		release: (n: number) => releases.get(n)?.(),
		maxReading: () => maxReading,
		running: () => running,
	};
}

const chat = (n: number) => importedChatId(key(n));

/** A promise the test resolves by hand. */
function gate() {
	let resolve = () => {};
	const promise = new Promise<void>((done) => {
		resolve = done;
	});
	return { promise, resolve: () => resolve() };
}

describe("a list read while an import runs", () => {
	it("a status check that began before the import never makes it skip a history", async () => {
		const first = gate();
		const t = setup(2, {
			hold: [0],
			concurrency: 1,
			holdStates: (call) => (call === 1 ? first.promise : undefined),
		});
		const early = t.importer.status();
		await t.importer.start();
		await vi.waitFor(() => expect(t.readOrder).toEqual([0]));
		// The early check's answer, from before the chats were listed, comes now.
		first.resolve();
		await early;
		t.release(0);
		await t.importer.whenIdle();
		expect(t.histories.map((h) => h.chatId)).toEqual([chat(0), chat(1)]);
		expect(await t.importer.status()).toMatchObject({
			phase: "idle",
			imported: 2,
			loading: 0,
			failed: 0,
		});
	});

	it("an old answer that comes after the import does not bring the old list back", async () => {
		const first = gate();
		const t = setup(1, {
			holdStates: (call) => (call === 1 ? first.promise : undefined),
		});
		const early = t.importer.status();
		await t.importer.start();
		await t.importer.whenIdle();
		await vi.waitFor(() => expect(t.statuses.at(-1)?.phase).toBe("idle"));
		first.resolve();
		expect(await early).toMatchObject({ imported: 1, loading: 0 });
	});

	it("two imports asked for at once are one run", async () => {
		const t = setup(3);
		await Promise.all([t.importer.start(), t.importer.start()]);
		await t.importer.whenIdle();
		expect(t.events).toEqual(["stubs:3"]);
		expect(t.readOrder).toEqual([0, 1, 2]);
	});

	it("an import asked for while the sync reads its list still gets every session", async () => {
		const t = setup(3);
		await Promise.all([
			t.importer.sync({ add: [key(1)], refresh: [] }),
			t.importer.start(),
		]);
		await vi.waitFor(() => expect(t.histories).toHaveLength(3));
		expect([...t.readOrder].sort()).toEqual([0, 1, 2]);
	});
});

describe("the bulk import job: the list first, the history after", () => {
	it("lists every session as a chat first, newest first, before any history is read", async () => {
		const t = setup(5);
		await t.importer.start();
		await t.importer.whenIdle();
		expect(t.stubs.map((s) => s.sessionKey)).toEqual([0, 1, 2, 3, 4].map(key));
		expect(t.stubs[0]).toMatchObject({
			chatId: chat(0),
			sessionKey: key(0),
			title: "Title 0",
			source: "Claude Code",
			folder: "/work/app",
			originalUpdatedAt: 1_000_000,
		});
		// Every stub batch is written before the first history read starts.
		expect(t.events[0]).toBe("stubs:5");
	});

	it("lists in batches, so the sidebar fills as it goes", async () => {
		const t = setup(STUB_BATCH * 2 + 3);
		await t.importer.start();
		await t.importer.whenIdle();
		expect(t.events.filter((e) => e.startsWith("stubs:"))).toEqual([
			`stubs:${STUB_BATCH}`,
			`stubs:${STUB_BATCH}`,
			"stubs:3",
		]);
	});

	it("reports 'listed N of M' while it lists, with the history still loading", async () => {
		const t = setup(STUB_BATCH + 5, { hold: [0, 1, 2] });
		await t.importer.start();
		await vi.waitFor(() => expect(t.readOrder.length).toBeGreaterThan(0));
		const status = await t.importer.status();
		expect(status).toMatchObject({
			phase: "running",
			total: STUB_BATCH + 5,
			imported: STUB_BATCH + 5,
			pending: 0,
			done: STUB_BATCH + 5,
			runTotal: STUB_BATCH + 5,
			loading: STUB_BATCH + 5,
		});
		for (const n of [0, 1, 2]) t.release(n);
		await t.importer.whenIdle();
		expect(await t.importer.status()).toMatchObject({
			phase: "idle",
			loading: 0,
		});
	});

	it("reads the history newest first, three readers at a time, and writes each into its chat", async () => {
		const t = setup(8, { hold: [0, 1, 2, 3] });
		await t.importer.start();
		await vi.waitFor(() => expect(t.readOrder).toEqual([0, 1, 2]));
		expect(t.maxReading()).toBe(3);
		t.release(0);
		await vi.waitFor(() => expect(t.readOrder).toEqual([0, 1, 2, 3]));
		for (const n of [1, 2, 3]) t.release(n);
		await t.importer.whenIdle();
		expect(t.maxReading()).toBeLessThanOrEqual(3);
		expect(t.histories).toHaveLength(8);
		expect(t.histories[0]).toMatchObject({
			chatId: chat(0),
			title: "Full title 0",
		});
		expect([...t.states.values()].every((state) => state === "ready")).toBe(
			true,
		);
	});

	it("gives a session the same chat id every time, shaped like a uuid", () => {
		expect(importedChatId("abc")).toBe(importedChatId("abc"));
		expect(importedChatId("abc")).not.toBe(importedChatId("abd"));
		expect(importedChatId("abc")).toMatch(
			/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
		);
	});

	it("yields between sessions so the app stays responsive", async () => {
		const t = setup(4);
		await t.importer.start();
		await t.importer.whenIdle();
		expect(t.yieldNow).toHaveBeenCalledTimes(4);
	});

	it("a session whose original cannot be read stays listed, says so, and is counted", async () => {
		const t = setup(4, { corrupt: [1] });
		await t.importer.start();
		await t.importer.whenIdle();
		expect(t.histories).toHaveLength(3);
		expect(t.missing).toEqual([chat(1)]);
		const end = await t.importer.status();
		expect(end).toMatchObject({
			imported: 4,
			pending: 0,
			loading: 0,
			failed: 1,
		});
	});

	it("reads a session again once when the first read fails (a store that was busy, a file mid-write)", async () => {
		let attempts = 0;
		const t = setup(2, { failFirstReadOf: 1, onRead: () => attempts++ });
		await t.importer.start();
		await t.importer.whenIdle();
		expect(t.histories).toHaveLength(2);
		expect(t.missing).toEqual([]);
		expect(await t.importer.status()).toMatchObject({ failed: 0, loading: 0 });
		expect(attempts).toBe(3);
	});

	it("never lists a session twice: a second run does only what is left", async () => {
		const t = setup(3);
		await t.importer.start();
		await t.importer.whenIdle();
		const again = await t.importer.start();
		await t.importer.whenIdle();
		expect(t.stubs).toHaveLength(3);
		expect(t.histories).toHaveLength(3);
		expect(again.runTotal).toBe(0);
	});

	it("a later run reads again a session whose original was missing", async () => {
		const t = setup(2, { corrupt: [0] });
		await t.importer.start();
		await t.importer.whenIdle();
		expect(t.states.get(chat(0))).toBe("missing");
		const second = setup(2, { states: t.states });
		await second.importer.start();
		await second.importer.whenIdle();
		expect(second.histories.map((h) => h.chatId)).toEqual([chat(0)]);
		expect(second.stubs).toHaveLength(0);
	});

	it("cancel stops after the sessions being read and keeps what is listed and filled", async () => {
		const t = setup(12, { concurrency: 1 });
		let handled = 0;
		t.yieldNow.mockImplementation(async () => {
			handled++;
			if (handled === 2) void t.importer.cancel();
		});
		await t.importer.start();
		await t.importer.whenIdle();
		expect(t.histories).toHaveLength(2);
		const end = await t.importer.status();
		expect(end).toMatchObject({ phase: "idle", imported: 12, loading: 10 });
		expect(t.running()).toBe(false);
	});

	it("resumes after a quit: a run left marked running lists what is left and fills the rest", async () => {
		const states = new Map<string, State>([
			[chat(0), "ready"],
			[chat(1), "pending"],
		]);
		const fresh = setup(5, { states });
		fresh.importer.markInterrupted();
		await fresh.importer.resume();
		await fresh.importer.whenIdle();
		expect(fresh.stubs.map((s) => s.chatId)).toEqual([2, 3, 4].map(chat));
		expect(fresh.histories).toHaveLength(4);
		expect(fresh.running()).toBe(false);
	});

	it("does not resume when it was not interrupted", async () => {
		const t = setup(2);
		await t.importer.resume();
		await t.importer.whenIdle();
		expect(t.stubs).toHaveLength(0);
	});

	it("a second start while running joins the run", async () => {
		const t = setup(3);
		const a = t.importer.start();
		const b = t.importer.start();
		await Promise.all([a, b]);
		await t.importer.whenIdle();
		expect(t.stubs).toHaveLength(3);
		expect(t.histories).toHaveLength(3);
	});
});

describe("opening a chat whose history is not in yet", () => {
	it("reads that chat first, even in the middle of a run, and answers when it is in", async () => {
		const t = setup(10, { hold: [0, 1, 2, 7], concurrency: 3 });
		await t.importer.start();
		await vi.waitFor(() => expect(t.readOrder).toEqual([0, 1, 2]));
		const opened = t.importer.prioritize(chat(7));
		await vi.waitFor(() => expect(t.readOrder).toContain(7));
		// Before the background readers moved on, the opened chat was read.
		expect(t.readOrder).toEqual([0, 1, 2, 7]);
		t.release(7);
		await expect(opened).resolves.toBe("ready");
		expect(t.states.get(chat(7))).toBe("ready");
		for (const n of [0, 1, 2]) t.release(n);
		await t.importer.whenIdle();
		// Read once only.
		expect(t.readOrder.filter((n) => n === 7)).toHaveLength(1);
		expect(t.histories.filter((h) => h.chatId === chat(7))).toHaveLength(1);
	});

	it("reads it with no run going at all, and a second ask joins the first", async () => {
		const states = new Map<string, State>([[chat(3), "pending"]]);
		const t = setup(5, { states, hold: [3] });
		const first = t.importer.prioritize(chat(3));
		const second = t.importer.prioritize(chat(3));
		await vi.waitFor(() => expect(t.readOrder).toEqual([3]));
		t.release(3);
		await expect(Promise.all([first, second])).resolves.toEqual([
			"ready",
			"ready",
		]);
		expect(t.histories).toHaveLength(1);
	});

	it("answers 'ready' at once for a chat whose history is in, 'unknown' for one it never listed", async () => {
		const states = new Map<string, State>([[chat(1), "ready"]]);
		const t = setup(3, { states });
		await expect(t.importer.prioritize(chat(1))).resolves.toBe("ready");
		await expect(t.importer.prioritize("not-a-session")).resolves.toBe(
			"unknown",
		);
		expect(t.readOrder).toEqual([]);
	});

	it("answers 'missing' when the original is gone", async () => {
		const states = new Map<string, State>([[chat(2), "pending"]]);
		const t = setup(4, { states, corrupt: [2] });
		await expect(t.importer.prioritize(chat(2))).resolves.toBe("missing");
		expect(t.missing).toEqual([chat(2)]);
	});
});
