import { describe, expect, it } from "vitest";
import { childTaskEventQueueText } from "#/domain/child-task-activity";
import { SessionItemId } from "#/domain/ids";
import {
	fileChangesFromSessionItems,
	type SessionItem,
	type SessionTurnStatus,
} from "#/domain/session-item";
import { settledTurnsEnd } from "#/domain/settled-turns";
import type { TimelineRow } from "#/domain/timeline-activity";
import { type RowKeyMemory, timelineRowKeys } from "#/domain/timeline-row-keys";
import {
	reuseUnchangedItems,
	reuseUnchangedRows,
} from "#/domain/unchanged-items";
import {
	stableTimelineRows,
	type TimelineRows,
	timelineRows,
} from "./timeline-rows";

/** A small seeded generator, so a failure repeats. */
function random(seed: number) {
	let state = seed >>> 0;
	return () => {
		state = (state * 1664525 + 1013904223) >>> 0;
		return state / 2 ** 32;
	};
}

const id = (text: string) => SessionItemId(text);

/** One turn's items, of every kind the derivation treats apart. */
function turn(t: number, next: () => number): SessionItem[] {
	const pick = (n: number) => Math.floor(next() * n);
	const items: SessionItem[] = [];
	const start = pick(10);
	if (start === 0)
		items.push({
			kind: "userMessage",
			id: id(`t${t}-wake`),
			text: childTaskEventQueueText(`e${t}`),
		} as SessionItem);
	else if (start === 1)
		items.push({
			kind: "userMessage",
			id: id(`t${t}-pre`),
			text: "You are in a ytimesy workspace VM. Work in /work.",
		} as SessionItem);
	else if (start === 2)
		items.push({
			kind: "handoff",
			id: id(`t${t}-handoff`),
			tool: "codex",
			title: "Port the parser",
			turns: 3,
			at: "2026-10-31T00:00:00Z",
		} as unknown as SessionItem);
	else
		items.push({
			kind: "userMessage",
			id: id(`t${t}-u`),
			text: `Turn ${t}`,
		} as SessionItem);
	const steps = 1 + pick(6);
	for (let s = 0; s < steps; s++) {
		const kind = pick(9);
		const sid = id(`t${t}-${s}`);
		if (kind === 0)
			items.push({
				kind: "agentMessage",
				id: sid,
				text: `Note ${s}`,
				phase: "commentary",
			} as SessionItem);
		else if (kind === 1)
			items.push({
				kind: "commandExecution",
				id: sid,
				command: pick(2) ? "rg parser src" : "pnpm test",
				cwd: "/work",
				status: "completed",
				output: "ok\n",
				exitCode: pick(4) ? 0 : 1,
			} as SessionItem);
		else if (kind === 2)
			items.push({
				kind: "commandExecution",
				id: sid,
				command: `cat > src/f${pick(3)}.ts <<'EOF'\nexport {};\nEOF`,
				cwd: "/work",
				status: "completed",
				output: "",
				exitCode: 0,
			} as SessionItem);
		else if (kind === 3)
			items.push({
				kind: "fileChange",
				id: sid,
				status: "completed",
				changes: [
					{
						path: `src/f${pick(3)}.ts`,
						change: "update",
						additions: 1,
						deletions: pick(3),
						preview: `+ line ${t}`,
					},
				],
			} as SessionItem);
		else if (kind === 4)
			items.push({
				kind: "reasoning",
				id: sid,
				summaries: pick(2) ? ["Thinking it over"] : [],
			} as unknown as SessionItem);
		else if (kind === 5)
			items.push({
				kind: "userQuestion",
				id: sid,
				questions: [],
			} as unknown as SessionItem);
		else if (kind === 6)
			items.push({
				kind: "notice",
				id: sid,
				message: "Changes kept local",
			} as SessionItem);
		else
			items.push({
				kind: "agentMessage",
				id: sid,
				text: pick(5) ? `Done with ${t}` : childTaskEventQueueText(`x${t}`),
			} as SessionItem);
	}
	return items;
}

/** The derivation as it was: everything, every update. */
type Reference = {
	rows: TimelineRow[];
	presented: readonly SessionItem[];
	memory?: RowKeyMemory;
};
function reference(
	previous: Reference | null,
	items: readonly SessionItem[],
	turnStatus: SessionTurnStatus,
) {
	const next = timelineRows(items, turnStatus, (presented) =>
		previous ? reuseUnchangedItems(previous.presented, presented) : presented,
	);
	const rows = previous
		? reuseUnchangedRows(previous.rows, next.rows)
		: next.rows;
	const { keys, memory } = timelineRowKeys(rows, previous?.memory);
	return {
		...next,
		rows,
		keys: rows.map((row) => keys.get(row)),
		memory,
		fileChanges: fileChangesFromSessionItems(next.items),
	};
}

function check(view: TimelineRows, expected: ReturnType<typeof reference>) {
	expect(view.rows).toEqual(expected.rows);
	expect(view.rows.map((row) => view.rowKeys.get(row))).toEqual(expected.keys);
	expect(view.presented).toEqual(expected.presented);
	expect(view.visible).toEqual(expected.visible);
	expect(view.items).toEqual(expected.items);
	expect(view.queued).toEqual(expected.queued);
	expect(view.fileChanges).toEqual(expected.fileChanges);
}

/** Streams `turns` turns item by item, each snapshot's last turns as new objects. */
function* stream(seed: number, turns: number) {
	const next = random(seed);
	const all: SessionItem[] = [];
	for (let t = 0; t < turns; t++) {
		for (const item of turn(t, next)) {
			all.push(item);
			const copy = all.map((each, index) =>
				index >= all.length - 12 ? { ...each } : each,
			);
			// Sometimes a message waits at the end.
			if (next() < 0.1)
				copy.push({
					kind: "userMessage",
					id: id(`q${t}`),
					text: "next",
					queued: true,
				} as SessionItem);
			yield {
				items: copy,
				status: (next() < 0.8 ? "running" : "completed") as SessionTurnStatus,
			};
		}
	}
}

describe("timeline rows derived in parts", () => {
	it("are the rows, keys, items and file changes of deriving everything", () => {
		for (let seed = 1; seed <= 40; seed++) {
			let view: TimelineRows | null = null;
			let expected: ReturnType<typeof reference> | null = null;
			for (const { items, status } of stream(seed, 25)) {
				view = stableTimelineRows(view, items, status);
				expected = reference(expected, items, status);
				check(view, expected);
			}
		}
	});

	it("keep every settled row the same object while the last turn streams", () => {
		const items: SessionItem[] = [];
		const next = random(7);
		for (let t = 0; t < 50; t++) items.push(...turn(t, next));
		items.push({ kind: "userMessage", id: id("last"), text: "Go" } as SessionItem);
		let view = stableTimelineRows(null, items, "running");
		const settledRows = view.settled.rows;
		expect(settledRows.length).toBeGreaterThan(0);
		for (let n = 1; n <= 5; n++) {
			const reply = {
				kind: "agentMessage",
				id: id("live"),
				text: "word ".repeat(n),
			} as SessionItem;
			view = stableTimelineRows(view, [...items, reply], "running");
			expect(view.settled.rows).toBe(settledRows);
			for (let index = 0; index < settledRows.length; index++)
				expect(view.rows[index]).toBe(settledRows[index]);
		}
	});

	it("starts over at a message that answers a question card", () => {
		const items = [
			{ kind: "userMessage", id: id("a"), text: "a" },
			{ kind: "agentMessage", id: id("b"), text: "b" },
			{ kind: "userMessage", id: id("c"), text: "c" },
			{ kind: "userQuestion", id: id("q"), questions: [] },
			{ kind: "userMessage", id: id("reply"), text: "yes" },
		] as unknown as SessionItem[];
		// The reply is drawn in the card: no split at it, the split is at "c".
		expect(settledTurnsEnd(items)).toBe(2);
		expect(settledTurnsEnd(items.slice(0, 2))).toBe(0);
	});
});
