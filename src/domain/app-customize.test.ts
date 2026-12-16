import { describe, expect, it } from "vitest";
import {
	APP_CUSTOMIZE_TOOL,
	appChangeOf,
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

	it("leaves full-access plugins to Settings, Mods", () => {
		const target = appCustomizeTarget("helper/mod.json");
		if ("error" in target) throw new Error(target.error);
		expect(
			appCustomizeProblems(
				target,
				JSON.stringify({
					id: "helper",
					name: "Helper",
					version: "1.0.0",
					api: 1,
					kind: "plugin",
					node: "main.js",
				}),
			).join(" "),
		).toMatch(/plugin/i);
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
		expect(text).toContain("call look");
		expect(text).toContain("never computer use");
		expect(text).toContain("my app's sidebar");
		expect(text).toContain('"Your project, or ytimesy itself?"');
		expect(text.length).toBeLessThan(900);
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
