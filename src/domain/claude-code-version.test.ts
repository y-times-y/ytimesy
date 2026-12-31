import { describe, expect, it } from "vitest";
import {
	CLAUDE_CODE_PINNED_VERSION,
	claudeCodeVersionNote,
	parseClaudeCodeVersion,
} from "./claude-code-version";
import { PINNED_CLAUDE_AGENT_SDK_VERSION } from "./guest-cli-pin";

describe("the Claude Code version ytimesy has tested", () => {
	it("is the one the cloud pins: the SDK's patch number is the CLI's", () => {
		const sdkPatch = PINNED_CLAUDE_AGENT_SDK_VERSION.split(".")[2];
		expect(CLAUDE_CODE_PINNED_VERSION.split(".")[2]).toBe(sdkPatch);
	});
});

describe("parseClaudeCodeVersion", () => {
	it("reads what `claude --version` prints", () => {
		expect(parseClaudeCodeVersion("2.1.321 (Claude Code)")).toEqual([
			2, 1, 321,
		]);
		expect(parseClaudeCodeVersion("claude 2.2.0")).toEqual([2, 2, 0]);
	});
	it("answers null for anything else", () => {
		expect(parseClaudeCodeVersion("")).toBeNull();
		expect(parseClaudeCodeVersion("claude")).toBeNull();
		expect(parseClaudeCodeVersion(null)).toBeNull();
	});
});

describe("claudeCodeVersionNote", () => {
	it("says nothing for a version that knows every model, or a newer patch", () => {
		expect(claudeCodeVersionNote("2.1.354 (Claude Code)")).toBeNull();
		expect(claudeCodeVersionNote("2.1.357 (Claude Code)")).toBeNull();
		expect(claudeCodeVersionNote("2.1.400 (Claude Code)")).toBeNull();
	});
	it("says nothing when the version is unknown: it never blocks", () => {
		expect(claudeCodeVersionNote(null)).toBeNull();
		expect(claudeCodeVersionNote("something odd")).toBeNull();
	});
	it("asks for an update when it does not know the newest models", () => {
		const note = claudeCodeVersionNote("2.1.353 (Claude Code)");
		expect(note).toContain("2.1.353");
		expect(note).toContain("2.1.354");
		expect(note?.length).toBeLessThan(160);
	});
	it("says it is newer than ytimesy has tested when the line moved on", () => {
		const note = claudeCodeVersionNote("2.3.0 (Claude Code)");
		expect(note).toContain("2.3.0");
		expect(note).toContain("newer");
		expect(note?.length).toBeLessThan(160);
	});
});
