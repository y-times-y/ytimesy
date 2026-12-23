import { describe, expect, it } from "vitest";
import {
	APP_CUSTOMIZE_TOOL,
	appChangeDecisions,
	appChangeOf,
	appChangeRestores,
	appCustomizeInstructions,
	appCustomizeProblems,
	appCustomizeTarget,
} from "./app-customize";
import { SessionItemId } from "./ids";
import type { DynamicToolCallItem } from "./session-item";

const manifest = (extra: Record<string, unknown> = {}) =>
	JSON.stringify({
		id: "cost-panel",
		name: "Cost panel",
		version: "1.0.0",
		api: 1,
		slots: [
			{ type: "panel.tab", id: "cost", title: "Cost", entry: "panel.html" },
		],
		...extra,
	});

describe("where app_customize may write", () => {
	it("takes a user style or a mod's file, relative to the customizations folder", () => {
		expect(appCustomizeTarget("styles/mario.css")).toEqual({
			kind: "style",
			path: "styles/mario.css",
		});
		expect(appCustomizeTarget("cost-panel/panel.html")).toEqual({
			kind: "mod",
			folder: "cost-panel",
			file: "panel.html",
			path: "cost-panel/panel.html",
		});
		expect(appCustomizeTarget("cost-panel")).toEqual({
			kind: "folder",
			folder: "cost-panel",
			path: "cost-panel",
		});
	});

	it("never leaves the folder or reaches its git, guide or other files", () => {
		for (const path of [
			"",
			"/etc/passwd",
			"../outside.css",
			"styles/../../x.css",
			"cost-panel/../../x",
			".git/config",
			"AGENTS.md",
			".agents/skills/customize-ytimesy/SKILL.md",
			"styles/nested/a.css",
			"styles/a.js",
			"Bad_Folder/mod.json",
			"node_modules/x/mod.json",
			"cost-panel/run.sh",
			"cost-panel\\mod.json",
			"cost-panel/.hidden.js",
		])
			expect(appCustomizeTarget(path), path).toHaveProperty("error");
		expect(appCustomizeTarget(42)).toHaveProperty("error");
	});
});

describe("what app_customize accepts", () => {
	it("checks a mod's manifest against the mod API", () => {
		const target = appCustomizeTarget("cost-panel/mod.json");
		if ("error" in target) throw new Error(target.error);
		expect(appCustomizeProblems(target, manifest())).toEqual([]);
		expect(appCustomizeProblems(target, "{not json")[0]).toMatch(
			/not valid JSON/,
		);
		expect(
			appCustomizeProblems(target, manifest({ slots: [{ type: "nope" }] }))
				.length,
		).toBeGreaterThan(0);
	});

	it("accepts a full-access plugin's manifest (it runs only once the person allows it) and checks it", () => {
		const target = appCustomizeTarget("helper/mod.json");
		if ("error" in target) throw new Error(target.error);
		const plugin = {
			id: "helper",
			name: "Helper",
			version: "1.0.0",
			api: 2,
			kind: "plugin",
			node: "plugin.js",
		};
		expect(appCustomizeProblems(target, JSON.stringify(plugin))).toEqual([]);
		expect(
			appCustomizeProblems(target, JSON.stringify({ ...plugin, node: "../x" }))
				.length,
		).toBeGreaterThan(0);
	});

	it("bounds a file's size", () => {
		const style = appCustomizeTarget("styles/big.css");
		if ("error" in style) throw new Error(style.error);
		expect(appCustomizeProblems(style, "a".repeat(300 * 1024))[0]).toMatch(
			/too large/,
		);
		expect(appCustomizeProblems(style, ":root { --x: 1px; }")).toEqual([]);
	});
});

describe("the chat agent's rule for changing ytimesy", () => {
	it("sends ytimesy itself to the tool, the user's project to code, and asks one short question when unclear", () => {
		const text = appCustomizeInstructions();
		expect(text).toContain(APP_CUSTOMIZE_TOOL);
		expect(text).toContain('"guide"');
		expect(text).toContain("look shows the app as pictures");
		expect(text).toContain("inspect says what is on its page");
		expect(text).toContain("never computer use");
		expect(text).toContain("My app's sidebar");
		expect(text).toContain('"Your project, or ytimesy itself?"');
		expect(text).toContain('People also call it "you"');
		expect(text).toContain("their own project, page or picture stays that");
		expect(text.length).toBeLessThan(1000);
	});
});

describe("the chat's card for a change to the app", () => {
	const call = (
		input: object,
		output: object | string,
		status: DynamicToolCallItem["status"] = "completed",
	): DynamicToolCallItem => ({
		kind: "dynamicToolCall",
		id: SessionItemId("c"),
		tool: APP_CUSTOMIZE_TOOL,
		input: JSON.stringify(input, null, 2),
		output: typeof output === "string" ? output : JSON.stringify(output),
		status,
	});

	it("reads a write or a delete that went through", () => {
		expect(
			appChangeOf(
				call(
					{ action: "write", path: "styles/mario.css", content: "x" },
					{ changed: true, path: "styles/mario.css", before: "abc1234" },
				),
			),
		).toEqual({
			action: "write",
			path: "styles/mario.css",
			before: "abc1234",
			safeMode: false,
		});
		expect(
			appChangeOf(
				call(
					{ action: "delete", path: "cost-panel" },
					{
						changed: true,
						path: "cost-panel",
						before: "abc1234",
						safeMode: true,
					},
				),
			)?.safeMode,
		).toBe(true);
	});

	it("is no card for a read, a failed or refused call, or another tool", () => {
		expect(
			appChangeOf(call({ action: "read", path: "styles/a.css" }, "a {}")),
		).toBe(null);
		expect(
			appChangeOf(
				call({ action: "write", path: "styles/a.css" }, "refused", "failed"),
			),
		).toBe(null);
		expect(
			appChangeOf({
				...call(
					{ action: "write", path: "styles/a.css" },
					{ changed: true, path: "styles/a.css", before: "a" },
				),
				tool: "write",
			}),
		).toBe(null);
	});
});

describe("Keep and Undo wait until the stretch is finished", () => {
	const write = (id: string, path: string, before: string) =>
		({
			kind: "dynamicToolCall",
			id: SessionItemId(id),
			tool: APP_CUSTOMIZE_TOOL,
			input: JSON.stringify({ action: "write", path, content: "x" }),
			output: JSON.stringify({ changed: true, path, before }),
			status: "completed",
		}) as const;

	it("offers one decision on the last change, and none while the turn is still running", () => {
		const items = [
			{
				kind: "userMessage" as const,
				id: SessionItemId("u"),
				text: "change it",
			},
			write("w1", "styles/a.css", "h1"),
			write("w2", "mods/x/mod.json", "h1"),
		];
		expect(appChangeDecisions(items, true).size).toBe(0);
		const done = appChangeDecisions(items, false);
		expect([...done.keys()]).toEqual(["w2"]);
		expect(appChangeRestores(done.get("w2") ?? [])).toEqual([
			{ path: "styles/a.css", before: "h1" },
			{ path: "mods/x/mod.json", before: "h1" },
		]);
	});

	it("a later message gets its own decision, and a path keeps the version from before the stretch", () => {
		const done = appChangeDecisions(
			[
				write("w1", "styles/a.css", "h1"),
				write("w2", "styles/a.css", "h2"),
				{ kind: "userMessage", id: SessionItemId("u"), text: "again" },
				write("w3", "styles/b.css", "h3"),
			],
			false,
		);
		expect([...done.keys()]).toEqual(["w2", "w3"]);
		expect(appChangeRestores(done.get("w2") ?? [])).toEqual([
			{ path: "styles/a.css", before: "h1" },
		]);
	});
});
