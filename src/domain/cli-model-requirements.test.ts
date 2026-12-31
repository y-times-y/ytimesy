import { expect, it } from "vitest";
import { OFFERED_API_MODELS } from "./api-model-list";
import {
	CLAUDE_CODE_MODEL_KNOWN_SINCE,
	CLAUDE_CODE_MODEL_MINIMUMS,
	modelCliMinimum,
	modelNeedsCliUpdate,
} from "./cli-model-requirements";
import {
	cliToolStatus,
	compareVersions,
	parseVersion,
	versionText,
} from "./cli-tools";

it("lists every Anthropic model the route offers, so a new model forces a decision", () => {
	const ids = OFFERED_API_MODELS.filter(
		(model) => model.author === "anthropic" && model.directId,
	).map((model) => model.directId as string);
	expect(ids.length).toBeGreaterThan(0);
	for (const id of ids)
		expect(Object.keys(CLAUDE_CODE_MODEL_MINIMUMS)).toContain(id);
});

it("only writes minimums that look like versions or say unknown", () => {
	for (const value of Object.values(CLAUDE_CODE_MODEL_MINIMUMS))
		expect(value === "unknown" || /^\d+\.\d+\.\d+$/.test(value)).toBe(true);
});

it("locks a model only when the installed CLI is older than a known minimum", () => {
	const need = (version: string) =>
		modelNeedsCliUpdate("claude-code", "claude-fable-5-2", version);
	expect(need("2.1.300")).toBe("2.1.321");
	expect(need("2.1.321")).toBeNull();
	expect(need("2.2.0")).toBeNull();
	expect(need("10.0.0")).toBeNull();
});

it("never locks a model for a build that only gives it a smaller window", () => {
	for (const model of Object.keys(CLAUDE_CODE_MODEL_KNOWN_SINCE))
		if (model !== "claude-fable-5-2")
			expect(modelNeedsCliUpdate("claude-code", model, "2.1.300")).toBeNull();
});

it("allows unknown minimums, unknown models and unreadable versions", () => {
	expect(modelCliMinimum("claude-code", "claude-opus-5-5")).toBe("unknown");
	expect(modelCliMinimum("claude-code", "claude-opus-5-6")).toBe("unknown");
	expect(modelCliMinimum("claude-code", "claude-sonnet-5-6")).toBe("unknown");
	expect(
		modelNeedsCliUpdate("claude-code", "claude-opus-5-5", "1.0.0"),
	).toBeNull();
	expect(
		modelNeedsCliUpdate("claude-code", "claude-new-9", "1.0.0"),
	).toBeNull();
	expect(
		modelNeedsCliUpdate("claude-code", "claude-fable-5-2", null),
	).toBeNull();
	expect(
		modelNeedsCliUpdate("claude-code", "claude-fable-5-2", "installed"),
	).toBeNull();
});

it("gates no other route: Codex and Grok chats do not run their CLIs", () => {
	expect(modelCliMinimum("codex", "gpt-6-astra")).toBe("unknown");
	expect(modelNeedsCliUpdate("codex", "gpt-6-astra", "0.0.1")).toBeNull();
	expect(modelNeedsCliUpdate("xai", "grok-5", "0.0.1")).toBeNull();
});

it("reads and compares versions", () => {
	expect(parseVersion("2.1.337 (Claude Code)")).toEqual([2, 1, 337]);
	expect(parseVersion("codex-cli 0.174.0")).toEqual([0, 174, 0]);
	expect(parseVersion("installed")).toBeNull();
	expect(versionText("codex-cli 0.174.0-beta.1\n")).toBe("0.174.0-beta.1");
	expect(compareVersions("2.1.9", "2.1.10")).toBeLessThan(0);
	expect(compareVersions("2.1.10", "2.1.10")).toBe(0);
	expect(compareVersions("x", "2.1.10")).toBeNull();
});

it("says up to date, update available, unknown or not installed", () => {
	expect(cliToolStatus(null, "1.0.0")).toBe("not-installed");
	expect(cliToolStatus("1.0.0", null)).toBe("unknown");
	expect(cliToolStatus("1.0.0", "1.0.1")).toBe("update-available");
	expect(cliToolStatus("1.0.1", "1.0.1")).toBe("up-to-date");
	expect(cliToolStatus("1.0.2", "1.0.1")).toBe("up-to-date");
});
