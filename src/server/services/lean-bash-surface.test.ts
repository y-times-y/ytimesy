import type { ToolSet } from "ai";
import { describe, expect, it } from "vitest";
import {
	harnessModelToolInstructions,
	leanSurfaceShape,
	leanToolNames,
	leanToolRole,
} from "#/domain/harness-model-profile";
import {
	DEFAULT_HARNESS_VARIANT,
	PRODUCT_HARNESS_VARIANT,
} from "#/domain/harness-variant";
import {
	codeModeInstructions,
	leanToolInstructions,
} from "#/domain/lean-tool-instructions";
import { builderToolSurface } from "./builder-shell-surface";
import type { LeanSurfaceContext } from "./lean-tools";

const surface = (
	variant: "lean" | "lean-bash",
	modelId = "claude-opus-5-6",
	more: { readOnly?: boolean } = {},
) =>
	builderToolSurface({
		variant,
		modelId,
		...more,
		tools: {} as ToolSet,
		lean: {
			workspace: async () => {
				throw new Error("not used");
			},
			sessionId: "s",
			turnId: "t",
			signal: new AbortController().signal,
			once: (_id: string, _f: unknown, run: () => Promise<unknown>) => run(),
		} as unknown as LeanSurfaceContext,
	});

/** The benchmark's only difference: which file tools exist, and the lines that name them. */
describe("bash alone against bash with read, write and edit", () => {
	it("offers bash and image viewing, with the same description and arguments", () => {
		const all = surface("lean").tools;
		const one = surface("lean-bash").tools;
		expect(Object.keys(all).sort()).toEqual(["bash", "edit", "read", "write"]);
		expect(Object.keys(one)).toEqual(["bash", "view_image"]);
		expect(one.bash?.description).toBe(all.bash?.description);
	});

	it("is recognised as its own shape, and a reader of the core shape is not", () => {
		expect(leanSurfaceShape(["bash", "view_image"])).toBe("bash");
		expect(leanSurfaceShape(["bash", "read"])).toBe("core");
		expect(leanSurfaceShape(["bash", "read", "write", "edit"])).toBe("core");
	});

	it("never names a tool the model does not have, and keeps every other line", () => {
		const text = (shape: "core" | "bash", names: string[]) =>
			[
				leanToolInstructions(shape, { unattended: true }),
				harnessModelToolInstructions("anthropic", false, names),
			].join("\n");
		const bash = text("bash", ["bash", "view_image"]);
		const core = text("core", ["bash", "read", "write", "edit"]);
		expect(bash).not.toMatch(/undefined|with edit|edit and write|read shows/);
		const lines = (value: string) => value.split(/\n|(?<=\.) /);
		const onlyIn = (a: string, b: string) =>
			lines(a).filter((line) => !lines(b).includes(line));
		expect(onlyIn(bash, core).length).toBeLessThanOrEqual(4);
	});

	it("is what every model gets in the product", () => {
		expect(PRODUCT_HARNESS_VARIANT.toolSurface).toBe("lean-bash");
		expect(DEFAULT_HARNESS_VARIANT.toolSurface).toBe("lean");
		for (const id of [
			"claude-opus-5-6",
			"claude-code/claude-sonnet-5-6",
			"us.anthropic.claude-haiku-5-5-v1:0",
			"gpt-6.1-sol",
			"openai/gpt-6-luna",
			"google/gemini-3-pro",
			"qwen/qwen4-coder",
			"local/ollama/any-model",
		])
			expect(Object.keys(surface("lean-bash", id).tools), id).toEqual([
				"bash",
				"view_image",
			]);
	});

	it("leaves a read-only helper its shell", () => {
		const { tools } = surface("lean-bash", undefined, { readOnly: true });
		expect(Object.keys(tools)).toEqual(["bash", "view_image"]);
	});

	it("counts bash as a command, never as an edit or a harmless read", () => {
		expect(leanToolRole("bash")).toBe("command");
		expect(leanToolNames(["write", "edit"])).not.toContain("bash");
		expect(leanToolNames(["read", "image"])).not.toContain("bash");
	});

	it("names each tool once in run_code's line", () => {
		expect(codeModeInstructions("bash")).toContain("(tools.bash, …)");
	});
});
