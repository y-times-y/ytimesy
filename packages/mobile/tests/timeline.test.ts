import { describe, expect, it } from "vitest";
import type { SessionItem } from "#/domain/session-item";
import { diffLines, reuseRows, stepLabel, timelineRows, workSummary } from "@/lib/timeline";

const items = (...list: object[]) => list as unknown as SessionItem[];
const command = (id: string, more: object = {}) => ({ kind: "commandExecution", id, command: "pnpm test", cwd: "/", status: "completed", output: "", exitCode: 0, ...more });
const edit = (id: string, path: string) => ({ kind: "fileChange", id, status: "completed", changes: [{ path, change: "update", additions: 2, deletions: 1, preview: null }] });

describe("timeline", () => {
	it("folds a run of steps into one row, between what was said", () => {
		const rows = timelineRows(items({ kind: "userMessage", id: "u", text: "go" }, command("c1"), edit("f1", "a.ts"), { kind: "agentMessage", id: "a", text: "ok" }, command("c2")));
		expect(rows.map((row) => row.id)).toEqual(["u", "work-c1", "a", "work-c2"]);
	});
	it("keeps a grown machine in view between the steps around it, in words", () => {
		const grown = { kind: "dynamicToolCall", id: "m", tool: "change_machine", status: "completed", input: '{"size":"large"}', output: '{"changed":true,"fromGiB":8,"toGiB":16}' };
		const rows = timelineRows(items(command("c1"), command("c2"), grown, command("c3")));
		expect(rows.map((row) => row.id)).toEqual(["work-c1", "work-m", "work-c3"]);
		expect(stepLabel(items(grown)[0] as SessionItem).title).toBe("Upgraded its machine 8 GB → 16 GB");
	});
	it("says nothing for an empty reply, and does not split steps around it", () => {
		expect(timelineRows(items(command("c1"), { kind: "agentMessage", id: "a", text: " " }, command("c2")))).toHaveLength(1);
	});
	it("never shows a quiet wake's marker, whole or in part", () => {
		const said = { kind: "userMessage", id: "u", text: "go" };
		const wake = { kind: "notice", id: "w", message: "", wake: true };
		const rowsWith = (text: string, streaming: boolean) =>
			timelineRows(items(said, wake, { kind: "agentMessage", id: "a", text, streaming })).map((row) => row.id);
		expect(rowsWith("NOTHING_TO", true)).toEqual(["u"]);
		expect(rowsWith("NOTHING_TO", false)).toEqual(["u"]);
		expect(rowsWith("NOTHING_TO_REPORT", false)).toEqual(["u"]);
		expect(rowsWith("Nothing broke.", true)).toEqual(["u", "a"]);
	});
	it("counts a file edited twice once", () => {
		expect(workSummary(items(edit("f1", "a.ts"), edit("f2", "a.ts"), command("c1"))).title).toBe("Edited 1 file, ran 1 command");
	});
	it("marks a command that exited with an error", () => {
		expect(stepLabel(items(command("c1", { exitCode: 1 }))[0] as SessionItem).failed).toBe(true);
	});
	it("keeps the rows a streaming reply did not touch", () => {
		const said = { kind: "userMessage", id: "u", text: "go" };
		const before = timelineRows(items(said, { kind: "agentMessage", id: "a", text: "He" }));
		const after = reuseRows(before, timelineRows(items({ ...said }, { kind: "agentMessage", id: "a", text: "Hello" })));
		expect(after[0]).toBe(before[0]);
		expect(after[1]).not.toBe(before[1]);
		expect(reuseRows(after, timelineRows(items({ ...said }, { kind: "agentMessage", id: "a", text: "Hello" })))).toBe(after);
	});
});

describe("diffLines", () => {
	it("numbers lines and drops git's headers, not lines that look like them", () => {
		const patch = "diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -3,3 +3,3 @@ run()\n same\n--- old flag\n+++ new flag\n\\ No newline at end of file\n";
		expect(diffLines(patch)).toEqual([
			{ kind: "hunk", text: "run()", number: null },
			{ kind: "context", text: "same", number: 3 },
			{ kind: "removed", text: "-- old flag", number: 4 },
			{ kind: "added", text: "++ new flag", number: 4 },
		]);
	});
	it("leaves what the agent does right now to the working line", () => {
		expect(timelineRows([{ kind: "reasoning", id: "now", summaries: [], step: { doing: "retrying", why: "busy", startedAt: 0 } } as unknown as SessionItem])).toEqual([]);
	});
});
