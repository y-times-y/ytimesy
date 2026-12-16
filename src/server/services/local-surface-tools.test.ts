import { describe, expect, it } from "vitest";
import { COMPUTER_TOOL_NAMES } from "#/domain/local-computer";
import { localToolsOnEverySurface } from "./local-surface-tools";

const tool = (name: string) => ({ description: name }) as never;
const all = Object.fromEntries(
	[
		"execute_command",
		"browser_open",
		"browser_click",
		"request_computer_use",
		...COMPUTER_TOOL_NAMES,
		"web_fetch",
	].map((name) => [name, tool(name)]),
);

describe("localToolsOnEverySurface", () => {
	it("passes the built-in browser's tools when the chat has the browser", () => {
		expect(
			Object.keys(localToolsOnEverySurface(all, { browser: true })).sort(),
		).toEqual(["browser_click", "browser_open"]);
	});

	it("passes the computer tools when the chat has computer use (a lean surface had none of them)", () => {
		expect(
			Object.keys(localToolsOnEverySurface(all, { computer: true })).sort(),
		).toEqual([...COMPUTER_TOOL_NAMES].sort());
	});

	it("passes only the request tool when computer use is off (a lean surface had none of it)", () => {
		expect(
			Object.keys(localToolsOnEverySurface(all, { computerOff: true })),
		).toEqual(["request_computer_use"]);
	});

	it("passes both, and nothing else, and nothing when the chat has neither", () => {
		const both = Object.keys(
			localToolsOnEverySurface(all, { browser: true, computer: true }),
		);
		expect(both).toHaveLength(2 + COMPUTER_TOOL_NAMES.length);
		expect(both).not.toContain("execute_command");
		expect(both).not.toContain("web_fetch");
		expect(localToolsOnEverySurface(all, {})).toEqual({});
	});
});
