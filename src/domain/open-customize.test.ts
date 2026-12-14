import { describe, expect, it } from "vitest";
import { SessionItemId } from "./ids";
import {
	CUSTOMIZE_REQUEST_LIMIT,
	customizeDeepLink,
	customizeInstructions,
	customizePrefillFromSearch,
	customizeRequestOf,
	OPEN_CUSTOMIZE_TOOL,
} from "./open-customize";
import type { DynamicToolCallItem } from "./session-item";

const call = (
	input: unknown,
	overrides: Partial<DynamicToolCallItem> = {},
): DynamicToolCallItem => ({
	kind: "dynamicToolCall",
	id: SessionItemId("i1"),
	tool: OPEN_CUSTOMIZE_TOOL,
	input: typeof input === "string" ? input : JSON.stringify(input, null, 2),
	status: "completed",
	...overrides,
});

describe("the chat agent's Customize rule", () => {
	it("names Customize in the desktop app, tells ytimesy from the person's project, and asks one short question when unclear", () => {
		const text = customizeInstructions();
		expect(text).toContain("Customize in the desktop app (Settings, Mods)");
		expect(text).toContain(OPEN_CUSTOMIZE_TOOL);
		expect(text).toContain("my app's sidebar");
		expect(text).toContain('"Your project, or ytimesy itself?"');
		// The Customize chat itself and work on ytimesy's own source stay normal work.
		expect(text).toContain("Customizations for ytimesy");
		expect(text).toContain("ytimesy's own source code");
	});

	it("is short and names the tool the route offers", () => {
		expect(customizeInstructions().length).toBeLessThan(900);
		expect(customizeInstructions("mcp__ytimesy__open_customize")).toContain(
			"mcp__ytimesy__open_customize",
		);
	});
});

describe("the Open Customize card", () => {
	it("reads the request from the call", () => {
		expect(
			customizeRequestOf(call({ request: " Make the sidebar blue " })),
		).toBe("Make the sidebar blue");
	});

	it("reads it from the Claude Code route's MCP name too", () => {
		expect(
			customizeRequestOf(
				call(
					{ request: "Hide the right panel" },
					{ tool: "mcp__ytimesy__open_customize" },
				),
			),
		).toBe("Hide the right panel");
	});

	it("is no card for another tool, a failed call or an unreadable input", () => {
		expect(customizeRequestOf(call({ request: "x" }, { tool: "canvas" }))).toBe(
			null,
		);
		expect(
			customizeRequestOf(call({ request: "x" }, { status: "failed" })),
		).toBe(null);
		expect(customizeRequestOf(call("not json"))).toBe(null);
		expect(customizeRequestOf(call({ request: "   " }))).toBe(null);
	});

	it("caps a long request", () => {
		const long = "a".repeat(CUSTOMIZE_REQUEST_LIMIT + 50);
		expect(customizeRequestOf(call({ request: long }))?.length).toBe(
			CUSTOMIZE_REQUEST_LIMIT,
		);
	});
});

describe("the ytimesy:// link to Customize", () => {
	it("opens Settings, Mods with the request", () => {
		const link = customizeDeepLink("Make the sidebar blue & compact");
		expect(link.startsWith("ytimesy://open/?")).toBe(true);
		const search = new URL(link).search;
		expect(new URLSearchParams(search).get("settings")).toBe("mods");
		expect(customizePrefillFromSearch(search)).toBe(
			"Make the sidebar blue & compact",
		);
	});

	it("prefills only for Settings, Mods, trimmed and capped", () => {
		expect(customizePrefillFromSearch("?customize=hi")).toBe(null);
		expect(customizePrefillFromSearch("?settings=mods")).toBe(null);
		expect(customizePrefillFromSearch("?settings=mods&customize=%20%20")).toBe(
			null,
		);
		expect(
			customizePrefillFromSearch(
				`?settings=mods&customize=${"b".repeat(CUSTOMIZE_REQUEST_LIMIT + 9)}`,
			)?.length,
		).toBe(CUSTOMIZE_REQUEST_LIMIT);
	});
});
