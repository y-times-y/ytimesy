import type { ToolSet } from "ai";
import { describe, expect, it } from "vitest";
import {
	editsWithBash,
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
	variant: "lean" | "lean-bash" | "lean-by-model",
	modelId = "claude-opus-5-6",
	more: { readOnly?: boolean; onWindows?: boolean } = {},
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

	it("is what a tested model gets in the product, and nobody else", () => {
		expect(PRODUCT_HARNESS_VARIANT.toolSurface).toBe("lean-by-model");
		expect(DEFAULT_HARNESS_VARIANT.toolSurface).toBe("lean");
		for (const id of [
			"claude-opus-5-6",
			"claude-code/claude-opus-5-5",
			"anthropic/claude-opus-5.6",
			"us.anthropic.claude-opus-5-5-v1:0",
			"gpt-6.3-astra",
			"openai/gpt-6-astra",
			"global.openai.gpt-6-astra",
		])
			expect(Object.keys(surface("lean-by-model", id).tools), id).toEqual([
				"bash",
				"view_image",
			]);
		for (const id of [
			"claude-sonnet-5-6",
			"claude-haiku-5-5",
			"claude-opus-4-5",
			"gpt-6.1-sol",
			"gpt-6-astra-mini",
			"deepseek/deepseek-v4",
			"qwen/qwen4-coder",
		]) {
			expect(editsWithBash(id), id).toBe(false);
			expect(Object.keys(surface("lean-by-model", id).tools).sort()).toEqual([
				"bash",
				"edit",
				"read",
				"write",
			]);
		}
	});

	it("keeps the four tools on a Windows computer", () => {
		const { tools } = surface("lean-by-model", undefined, { onWindows: true });
		expect(Object.keys(tools)).toContain("edit");
	});

	it("leaves a read-only helper its shell", () => {
		const { tools } = surface("lean-by-model", undefined, { readOnly: true });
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
