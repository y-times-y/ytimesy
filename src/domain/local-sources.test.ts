import { describe, expect, it } from "vitest";
import { groupLocalModels, localSourceLine } from "./local-sources";

describe("local model sources", () => {
	it("names the login each model comes from", () => {
		expect(localSourceLine("claude-code")).toBe("Claude Code on this computer");
		expect(localSourceLine("codex")).toBe("ChatGPT plan on this computer");
		expect(localSourceLine("anthropic")).toBe("Your Anthropic key");
		expect(localSourceLine("xai")).toBe("Your xAI key");
		expect(localSourceLine("openrouter")).toBe("Your OpenRouter key");
	});

	it("groups models by login, plans first, keeping each group's order", () => {
		const models = [
			{ id: "a", label: "A", provider: "anthropic" as const },
			{ id: "c1", label: "C1", provider: "claude-code" as const },
			{ id: "x", label: "X", provider: "xai" as const },
			{ id: "c2", label: "C2", provider: "claude-code" as const },
			{ id: "g", label: "G", provider: "codex" as const },
		];
		const groups = groupLocalModels(models);
		expect(groups.map((group) => group.provider)).toEqual([
			"claude-code",
			"codex",
			"anthropic",
			"xai",
		]);
		expect(groups[0]).toMatchObject({
			source: "Claude Code on this computer",
		});
		expect(groups[0]?.models.map((model) => model.id)).toEqual(["c1", "c2"]);
	});
});
