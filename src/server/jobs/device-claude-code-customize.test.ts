import { describe, expect, it } from "vitest";
import { appCustomizeForClaude } from "./device-claude-code";

describe("changing the app from a Claude Code chat on the computer", () => {
	it("offers the app's own app_customize, run by the app", async () => {
		const calls: unknown[] = [];
		const tools = await appCustomizeForClaude(async () => [
			{
				name: "app_customize",
				description: "Change ytimesy itself.",
				inputSchema: { type: "object", properties: {} },
				builtIn: true,
				call: async (input) => {
					calls.push(input);
					return "ok";
				},
			},
		]);
		expect(Object.keys(tools)).toEqual(["app_customize"]);
		const run = tools.app_customize?.execute as (
			input: unknown,
			options: unknown,
		) => Promise<string>;
		expect(await run({ action: "guide" }, {})).toBe("ok");
		expect(calls).toEqual([{ action: "guide" }]);
	});

	it("falls back to the Open Customize card without it (a plugin's tool of that name does not count)", async () => {
		expect(Object.keys(await appCustomizeForClaude(undefined))).toEqual([
			"open_customize",
		]);
		const plugin = await appCustomizeForClaude(async () => [
			{
				name: "app_customize",
				description: "x",
				inputSchema: {},
				call: async () => "",
			},
		]);
		expect(Object.keys(plugin)).toEqual(["open_customize"]);
	});
});
