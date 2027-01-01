import { describe, expect, it } from "vitest";
import {
	codeLanguage,
	diffInput,
	fileExtension,
	fileViewerInput,
	newThreadInput,
	threadListInput,
} from "./mod-part-inputs";

describe("what a part's frame is given", () => {
	it("the thread list: the rows as listed, with selection, pins and status", () => {
		expect(
			threadListInput(
				[
					{
						chat: { id: "a", title: "Fix login", updatedAt: "2026-12-01" },
						project: "web",
						status: "working",
					},
					{
						chat: { id: "b", title: "Docs", listedModelId: "m1" },
						project: null,
						status: "done",
					},
				],
				{ selectedId: "b", pinnedIds: ["a"] },
			),
		).toEqual({
			selectedId: "b",
			superAgents: [],
			threads: [
				{
					id: "a",
					title: "Fix login",
					project: "web",
					status: "working",
					updatedAt: "2026-12-01",
					pinned: true,
					selected: false,
					model: null,
					branch: null,
				},
				{
					id: "b",
					title: "Docs",
					project: null,
					status: "done",
					updatedAt: null,
					pinned: false,
					selected: true,
					model: "m1",
					branch: null,
				},
			],
		});
	});

	it("the thread list: the Super agents beside the threads, by the name their row shows", () => {
		const input = threadListInput([], {
			selectedId: "s1",
			pinnedIds: [],
			superAgents: [
				{ id: "s1", title: "web", project: "web", status: "working" },
				{ id: "s2", title: "Reviewer", project: "web", status: "done" },
			],
		});
		expect(input.threads).toEqual([]);
		expect(input.superAgents).toEqual([
			{
				id: "s1",
				title: "web",
				project: "web",
				status: "working",
				selected: true,
			},
			{
				id: "s2",
				title: "Reviewer",
				project: "web",
				status: "done",
				selected: false,
			},
		]);
	});

	it("a file: its name, extension and text, cut at 512 KB", () => {
		expect(fileExtension("data/Sales.CSV")).toBe("csv");
		expect(fileExtension(".env")).toBe("");
		expect(fileExtension("Makefile")).toBe("");
		const big = fileViewerInput("a/b.csv", "x".repeat(600 * 1024));
		expect(big).toMatchObject({
			name: "b.csv",
			extension: "csv",
			truncated: true,
		});
		expect(big.text.length).toBe(512 * 1024);
	});

	it("a diff: its hunks, cut at 4000 lines", () => {
		const line = {
			kind: "add" as const,
			text: "x",
			oldNumber: null,
			newNumber: 1,
		};
		const input = diffInput(
			{ path: "a.ts", change: "edit", additions: 3, deletions: 0 },
			[
				{ oldStart: 1, newStart: 1, lines: Array(3000).fill(line) },
				{ oldStart: 9, newStart: 9, lines: Array(3000).fill(line) },
			],
		);
		expect(input.truncated).toBe(true);
		expect(input.hunks.map((hunk) => hunk.lines.length)).toEqual([3000, 1000]);
	});

	it("a code block: the fence's language", () => {
		expect(codeLanguage("language-Mermaid")).toBe("mermaid");
		expect(codeLanguage("foo language-c++")).toBe("c++");
		expect(codeLanguage(undefined)).toBe("");
	});

	it("the new-thread screen: the project, and the latest threads only for a mod that may read them", () => {
		const list = threadListInput(
			Array.from({ length: 12 }, (_, index) => ({
				chat: { id: `t${index}`, title: `T${index}` },
				project: "web",
				status: "done",
			})),
			{ selectedId: null, pinnedIds: [] },
		);
		expect(newThreadInput("web", list).recent).toHaveLength(8);
		expect(newThreadInput(null, undefined)).toEqual({ project: null });
	});
});
