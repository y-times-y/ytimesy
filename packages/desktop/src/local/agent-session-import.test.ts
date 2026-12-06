import { describe, expect, it, vi } from "vitest";
import type {
	AgentSessionRow,
	AgentSessionsAnswer,
} from "../../../../src/domain/agent-sessions-view.ts";
import type { ImportedHistory } from "../../../../src/local-sessions/import-items.ts";
import type { SessionRef } from "../../../../src/local-sessions/types.ts";
import {
	createSessionImporter,
	type ImportWrite,
	importedChatId,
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
		title: `Title ${n}`,
		messageCount: 4,
		leftOutEvents: 0,
		trimmedForModel: false,
	}) as unknown as ImportedHistory;

function setup(
	count: number,
	opts: {
		corrupt?: number[];
		stored?: Set<string>;
		truncated?: boolean;
	} = {},
) {
	const rows = Array.from({ length: count }, (_, n) => row(n));
	const answer: AgentSessionsAnswer = {
		sessions: rows,
		problems: [],
		withoutFolder: 0,
		truncated: opts.truncated ?? false,
	};
	const stored = opts.stored ?? new Set<string>();
	const order: string[] = [];
	let reading = 0;
	let maxReading = 0;
	const writes: ImportWrite[] = [];
	let running: boolean | null = null;
	const statuses: { done: number; runTotal: number; phase: string }[] = [];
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
			reading++;
			maxReading = Math.max(maxReading, reading);
			await Promise.resolve();
			reading--;
			const n = Number(String(ref.id).slice(1, 4));
			if (opts.corrupt?.includes(n)) throw new Error("bad json");
			order.push(String(ref.id));
			return history(n);
		},
		existing: async (ids) => new Set(ids.filter((id) => stored.has(id))),
		write: async (input) => {
			if (stored.has(input.chatId)) return "exists";
			stored.add(input.chatId);
			writes.push(input);
			return "written";
		},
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
		writes,
		stored,
		order,
		yieldNow,
		statuses,
		maxReading: () => maxReading,
		running: () => running,
	};
}

describe("the bulk import job", () => {
	it("imports every session, newest first, one read at a time", async () => {
		const t = setup(5);
		await t.importer.start();
		await t.importer.whenIdle();
		expect(t.order).toEqual([0, 1, 2, 3, 4].map(key));
		expect(t.maxReading()).toBe(1);
		expect(t.writes).toHaveLength(5);
		const first = t.writes[0];
		expect(first).toMatchObject({
			sessionKey: key(0),
			title: "Title 0",
			source: "Claude Code",
			folder: "/work/app",
			originalUpdatedAt: 1_000_000,
		});
		expect(first?.chatId).toBe(importedChatId(key(0)));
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

	it("reports progress as it goes and ends idle with everything imported", async () => {
		const t = setup(3);
		await t.importer.start();
		await t.importer.whenIdle();
		expect(
			t.statuses.some((s) => s.phase === "running" && s.runTotal === 3),
		).toBe(true);
		const end = await t.importer.status();
		expect(end).toMatchObject({
			phase: "idle",
			total: 3,
			imported: 3,
			pending: 0,
			failed: 0,
		});
	});

	it("skips a corrupt session, counts it, and carries on", async () => {
		const t = setup(4, { corrupt: [1] });
		await t.importer.start();
		await t.importer.whenIdle();
		expect(t.writes).toHaveLength(3);
		const end = await t.importer.status();
		expect(end).toMatchObject({ imported: 3, pending: 1, failed: 1 });
	});

	it("never imports a session twice: a second run does only the new ones", async () => {
		const t = setup(3);
		await t.importer.start();
		await t.importer.whenIdle();
		const again = await t.importer.start();
		await t.importer.whenIdle();
		expect(t.writes).toHaveLength(3);
		expect(again.runTotal).toBe(0);
	});

	it("a write that finds the chat already there changes nothing", async () => {
		const t = setup(2, { stored: new Set([importedChatId(key(0))]) });
		await t.importer.start();
		await t.importer.whenIdle();
		expect(t.writes.map((w) => w.sessionKey)).toEqual([key(1)]);
	});

	it("cancel stops after the current session and keeps what was imported", async () => {
		const t = setup(6);
		let handled = 0;
		const original = t.yieldNow.getMockImplementation();
		t.yieldNow.mockImplementation(async () => {
			handled++;
			if (handled === 2) void t.importer.cancel();
			await original?.();
		});
		await t.importer.start();
		await t.importer.whenIdle();
		expect(t.writes).toHaveLength(2);
		const end = await t.importer.status();
		expect(end).toMatchObject({ phase: "idle", imported: 2, pending: 4 });
		expect(t.running()).toBe(false);
	});

	it("resumes after a quit: a run left marked running starts again and finishes the rest", async () => {
		const stored = new Set([importedChatId(key(0)), importedChatId(key(1))]);
		// the app was quit mid-run: the marker says so
		const fresh = setup(5, { stored });
		fresh.importer.markInterrupted();
		await fresh.importer.resume();
		await fresh.importer.whenIdle();
		expect(fresh.writes).toHaveLength(3);
		expect(fresh.running()).toBe(false);
	});

	it("does not resume when it was not interrupted", async () => {
		const t = setup(2);
		await t.importer.resume();
		await t.importer.whenIdle();
		expect(t.writes).toHaveLength(0);
	});

	it("a second start while running joins the run", async () => {
		const t = setup(3);
		const a = t.importer.start();
		const b = t.importer.start();
		await Promise.all([a, b]);
		await t.importer.whenIdle();
		expect(t.writes).toHaveLength(3);
	});
});
