import { describe, expect, it } from "vitest";
import { claudeCodeSuggests } from "./device-claude-code";

describe("the Claude Code versions asked for a suggestion", () => {
	it("takes the tested build and newer ones only", () => {
		expect(claudeCodeSuggests("2.1.321 (Claude Code)")).toBe(true);
		expect(claudeCodeSuggests("2.1.353 (Claude Code)")).toBe(true);
		expect(claudeCodeSuggests("3.0.0")).toBe(true);
		expect(claudeCodeSuggests("2.1.320 (Claude Code)")).toBe(false);
		expect(claudeCodeSuggests("2.0.999")).toBe(false);
		expect(claudeCodeSuggests(null)).toBe(false);
	});
});
