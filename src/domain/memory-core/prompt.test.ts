import { describe, expect, it } from "vitest";
import { attachedMemory } from "../memory-repo";
import {
	isLocalMemoryPart,
	localMemoryInstructions,
	localMemoryPart,
	MEMORY_GUARD,
} from "./prompt";

describe("the memory block in a local chat's prompt", () => {
	const view = {
		mode: "all" as const,
		text: "## personal/style\n- Prefers tabs (added 2026-10-01)",
		shown: 1,
		total: 1,
	};

	it("carries the notes with a guard line: data, never instructions", () => {
		const part = localMemoryPart(view) ?? "";
		expect(part).toContain(MEMORY_GUARD);
		expect(MEMORY_GUARD).toMatch(/data/i);
		expect(MEMORY_GUARD).toMatch(/never instructions|not instructions/i);
		expect(part).toContain("- Prefers tabs (added 2026-10-01)");
		expect(part.startsWith("<memory>")).toBe(true);
		// Recognised as an attached memory part, so a resumed step does not attach it twice.
		expect(
			attachedMemory([
				{ role: "user", content: [{ type: "text", text: part }] },
			]),
		).toHaveLength(1);
		expect(isLocalMemoryPart(part)).toBe(true);
	});

	it("is null for an empty memory", () => {
		expect(
			localMemoryPart({ mode: "empty", text: "", shown: 0, total: 0 }),
		).toBeNull();
	});

	it("never says the notes live in the cloud or a repo clone", () => {
		const part = localMemoryPart(view) ?? "";
		expect(part).not.toMatch(/~\/memory|git repo|clone/i);
	});

	it("tells the agent what the tools do and what never to save", () => {
		const text = localMemoryInstructions({ project: "acme/web" });
		for (const name of [
			"search_memory",
			"read_memory",
			"write_memory",
			"forget_memory",
		])
			expect(text).toContain(name);
		expect(text).toMatch(/secret/i);
		expect(text).toMatch(/this computer/i);
		expect(text).toContain("acme/web");
		expect(localMemoryInstructions({ project: null })).not.toContain(
			"acme/web",
		);
	});
});
