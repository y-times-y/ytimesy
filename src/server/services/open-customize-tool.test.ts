import type { ToolSet } from "ai";
import { describe, expect, it } from "vitest";
import {
	CUSTOMIZE_REQUEST_LIMIT,
	OPEN_CUSTOMIZE_TOOL,
} from "#/domain/open-customize";
import { openCustomizeTools } from "./open-customize-tool";

const options = {
	toolCallId: "c",
	messages: [],
	abortSignal: new AbortController().signal,
	context: {},
};

const run = (tool: ToolSet[string], input: object) =>
	(tool.execute as NonNullable<typeof tool.execute>)(input, options);

describe("open_customize", () => {
	it("shows the card with the request and tells the model nothing changed yet", async () => {
		const tool = openCustomizeTools()[OPEN_CUSTOMIZE_TOOL];
		if (!tool) throw new Error("no tool");
		const output = await run(tool, { request: " Make the sidebar blue " });
		expect(output).toEqual({ shown: true, request: "Make the sidebar blue" });
		const told = await (
			tool.toModelOutput as NonNullable<typeof tool.toModelOutput>
		)({ toolCallId: "c", input: {}, output });
		expect(JSON.stringify(told)).toContain("Open Customize");
	});

	it("refuses an empty request and caps a long one", async () => {
		const tool = openCustomizeTools()[OPEN_CUSTOMIZE_TOOL];
		if (!tool) throw new Error("no tool");
		await expect(run(tool, { request: "  " })).rejects.toThrow();
		const output = (await run(tool, {
			request: "x".repeat(CUSTOMIZE_REQUEST_LIMIT + 20),
		})) as { request: string };
		expect(output.request.length).toBe(CUSTOMIZE_REQUEST_LIMIT);
	});
});
