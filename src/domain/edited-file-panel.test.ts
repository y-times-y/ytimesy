import { describe, expect, it } from "vitest";
import { panelForFileClick } from "./edited-file-panel";
import { SessionItemId } from "./ids";
import type { DynamicToolCallItem, FileChangeEntry } from "./session-item";
import { toolActivity } from "./tool-detail";

const change = (path: string): FileChangeEntry => ({
	path,
	change: "update",
	additions: 1,
	deletions: 1,
	preview: "@@ -1 +1 @@\n-a\n+b\n",
});

describe("which panel a file click opens", () => {
	const changes = [change("src/app.ts"), change("src/lib/util.ts")];

	it("opens an edit's file in the Changes panel while the chat's changes list it", () => {
		expect(panelForFileClick("src/app.ts", "edit", changes)).toEqual({
			view: "diff",
			path: "src/app.ts",
		});
	});

	it("matches the edit's path to the listed change (workspace prefix)", () => {
		expect(
			panelForFileClick("/workspace/repo/src/lib/util.ts", "edit", changes),
		).toEqual({ view: "diff", path: "src/lib/util.ts" });
	});

	it("falls back to Files when the edit's diff is gone (reverted or no changes)", () => {
		expect(panelForFileClick("src/gone.ts", "edit", changes)).toEqual({
			view: "files",
			path: "src/gone.ts",
		});
		expect(panelForFileClick("src/app.ts", "edit", [])).toEqual({
			view: "files",
			path: "src/app.ts",
		});
	});

	it("keeps opening the file for a mention in prose or a read tool call", () => {
		expect(panelForFileClick("src/app.ts", undefined, changes)).toEqual({
			view: "files",
			path: "src/app.ts",
		});
	});
});

const call = (tool: string, input: unknown): DynamicToolCallItem => ({
	kind: "dynamicToolCall",
	id: SessionItemId("call-1"),
	tool,
	status: "completed",
	input: typeof input === "string" ? input : JSON.stringify(input),
});

describe("an edit tool call names the file it changed", () => {
	it.each([
		[
			"Edit",
			{
				file_path: "/workspace/repo/src/app.ts",
				old_string: "a",
				new_string: "b",
			},
		],
		["Write", { file_path: "/workspace/repo/src/app.ts", content: "b\n" }],
		["replace_text", { path: "src/app.ts" }],
		["create_file", { path: "src/app.ts" }],
		[
			"apply_patch",
			"*** Begin Patch\n*** Update File: src/app.ts\n@@\n-a\n+b\n*** End Patch",
		],
	])("%s", (tool, input) => {
		expect(toolActivity(call(tool, input)).editPath).toMatch(/src\/app\.ts$/);
	});

	it.each([
		["Read", { file_path: "/workspace/repo/src/app.ts" }],
		["Grep", { pattern: "app" }],
		["Glob", { pattern: "src/**" }],
	])("but a read-only %s call does not", (tool, input) => {
		expect(toolActivity(call(tool, input)).editPath).toBeUndefined();
	});
});
