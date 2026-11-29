import { describe, expect, it } from "vitest";
import { ARTIFACT_VS_CANVAS, artifactInstructions } from "#/domain/artifact";
import { canvasInstructions } from "#/domain/canvas";
import { ySquaredInstructions } from "#/domain/y-squared";
import { canvasTools } from "./canvas-tool";

const rule = ARTIFACT_VS_CANVAS;

describe("artifact versus canvas guidance, on every route", () => {
	it("is in the artifact instructions (API, Codex, Claude runner, Y²)", () => {
		expect(artifactInstructions()).toContain(rule);
		expect(ySquaredInstructions()).toContain(rule);
	});

	it("is in the canvas instructions, under either tool name", () => {
		expect(canvasInstructions()).toContain(rule);
		expect(canvasInstructions("mcp__x__canvas")).toContain(rule);
	});

	it("is in the canvas tool's own description", () => {
		const tools = canvasTools({
			items: () => [],
			workspace: async () => {
				throw new Error("unused");
			},
		});
		const description = Object.values(tools)[0]?.description ?? "";
		expect(description).toContain(rule);
	});

	it("never tells an agent that an artifact expands into a canvas", () => {
		for (const text of [
			artifactInstructions(),
			canvasInstructions(),
			ySquaredInstructions(),
		])
			expect(text).not.toMatch(
				/artifact[^.]{0,40}(expand|open[^.]{0,20}canvas)/i,
			);
	});

	it("tells agents to put the fence tag and the closing fence on their own lines", () => {
		expect(artifactInstructions()).toMatch(
			/tag alone on its line.*closing ``` on its own line/s,
		);
	});
});
