import { describe, expect, it } from "vitest";
import type { SessionScan } from "./agent-session-counts";
import type {
	AgentSessionRow,
	AgentSessionsAnswer,
} from "./agent-sessions-view";
import {
	escapeAction,
	failedLine,
	IDLE_IMPORT,
	IMPORT_DETAIL,
	importCardView,
	progressLine,
	progressPercent,
	type SessionImportStatus,
} from "./session-import-view";

const row = (agent: AgentSessionRow["agent"], n: number): AgentSessionRow => ({
	agent,
	id: `${agent}-${n}`.padEnd(24, "0"),
	title: "t",
	folder: "/a",
	display: "~/a",
	branch: null,
	messages: 3,
	updatedAt: 1,
});
const ready = (
	claude: number,
	codex: number,
	truncated = false,
): SessionScan => {
	const answer: AgentSessionsAnswer = {
		sessions: [
			...Array.from({ length: claude }, (_, n) => row("claude", n)),
			...Array.from({ length: codex }, (_, n) => row("codex", n)),
		],
		problems: [],
		withoutFolder: 0,
		truncated,
	};
	return { kind: "ready", answer };
};
const status = (over: Partial<SessionImportStatus>): SessionImportStatus => ({
	...IDLE_IMPORT,
	...over,
});

describe("the import card", () => {
	it("found: total heading, split by count, Import", () => {
		expect(
			importCardView(ready(100, 28), status({ total: 128, pending: 128 })),
		).toEqual({
			kind: "found",
			heading: "128 sessions",
			rows: [
				{ agent: "claude", name: "Claude Code", label: "100" },
				{ agent: "codex", name: "Codex", label: "28" },
			],
			action: "Import",
		});
	});
	it("orders the split by count and hides agents with none", () => {
		const view = importCardView(
			ready(2, 9),
			status({ total: 11, pending: 11 }),
		);
		expect(view).toMatchObject({
			rows: [
				{ agent: "codex", label: "9" },
				{ agent: "claude", label: "2" },
			],
		});
		expect(view.kind === "found" && view.rows).toHaveLength(2);
	});
	it("says 300+ when the list was cut", () => {
		const view = importCardView(
			ready(250, 50, true),
			status({ total: 300, pending: 300 }),
		);
		expect(view).toMatchObject({ heading: "300+ sessions" });
	});
	it("one session reads in the singular", () => {
		expect(importCardView(ready(1, 0), status({ pending: 1 }))).toMatchObject({
			heading: "1 session",
		});
	});
	it("Esc: Skip in setup, close elsewhere, nothing while importing", () => {
		expect(escapeAction("found", true)).toBe("skip");
		expect(escapeAction("done", false)).toBe("close");
		expect(escapeAction("importing", true)).toBe("none");
	});
	it("scanning, none, error and off", () => {
		expect(importCardView({ kind: "scanning" }, IDLE_IMPORT)).toEqual({
			kind: "scanning",
		});
		expect(importCardView({ kind: "error" }, IDLE_IMPORT)).toEqual({
			kind: "error",
		});
		expect(importCardView(ready(0, 0), IDLE_IMPORT)).toEqual({ kind: "none" });
		expect(importCardView({ kind: "off" }, IDLE_IMPORT)).toEqual({
			kind: "off",
		});
	});
	it("importing: one quiet progress line, and the skipped count", () => {
		const view = importCardView(
			ready(100, 28),
			status({ phase: "running", done: 40, runTotal: 128, failed: 2 }),
		);
		expect(view).toMatchObject({
			kind: "importing",
			line: "Imported 40 of 128",
			failedLine: "2 could not be imported",
		});
	});
	it("done: Imported N sessions, no button until new ones appear", () => {
		expect(
			importCardView(ready(100, 28), status({ total: 128, imported: 128 })),
		).toMatchObject({
			kind: "done",
			heading: "Imported 128 sessions",
			action: null,
			failedLine: null,
		});
		expect(
			importCardView(
				ready(100, 32),
				status({ total: 132, imported: 128, pending: 4 }),
			),
		).toMatchObject({ action: "Import new (4)" });
	});
	it("the import keeps showing while the scan is still reading again", () => {
		expect(
			importCardView(
				{ kind: "scanning" },
				status({ phase: "running", done: 0, runTotal: 5 }),
			),
		).toMatchObject({ kind: "importing" });
	});
	it("off wins even mid-run", () => {
		expect(
			importCardView({ kind: "off" }, status({ phase: "running" })),
		).toEqual({ kind: "off" });
	});
	it("helper lines", () => {
		expect(failedLine(0)).toBeNull();
		expect(failedLine(1)).toBe("1 could not be imported");
		expect(progressLine(status({ done: 128, runTotal: 128 }))).toBe(
			"Imported 128 of 128",
		);
	});
	it("while the list fills the line counts chats listed; after, the histories still loading", () => {
		expect(
			progressLine(
				status({ total: 300, done: 41, runTotal: 300, loading: 41 }),
			),
		).toBe("Imported 41 of 300");
		expect(
			progressLine(
				status({ total: 300, done: 300, runTotal: 300, loading: 180 }),
			),
		).toBe("Loading history 120 of 300");
		// A run that lists nothing new (only histories left) is a loading line from the start.
		expect(
			progressLine(status({ total: 300, done: 0, runTotal: 0, loading: 300 })),
		).toBe("Loading history 0 of 300");
	});
	it("the bar follows the chats listed, then the histories in", () => {
		expect(
			progressPercent(
				status({ total: 300, done: 75, runTotal: 300, loading: 75 }),
			),
		).toBe(25);
		expect(
			progressPercent(
				status({ total: 300, done: 300, runTotal: 300, loading: 150 }),
			),
		).toBe(50);
		expect(progressPercent(IDLE_IMPORT)).toBe(0);
	});
	it("the detail says each history is read from its original file as it loads", () => {
		expect(IMPORT_DETAIL).toContain("Nothing is uploaded.");
		expect(IMPORT_DETAIL).toContain("original");
	});
});
