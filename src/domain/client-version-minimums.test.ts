import { describe, expect, it } from "vitest";
import { CLAUDE_CODE_MODELS } from "./claude-code-route";
import {
	CLAUDE_CODE_MODEL_KNOWN_SINCE,
	CLAUDE_CODE_MODEL_MINIMUMS,
} from "./cli-model-requirements";
import { compareVersions } from "./cli-tools";
import {
	PINNED_CLAUDE_AGENT_SDK_VERSION,
	PINNED_CLAUDE_CODE_VERSION,
	PINNED_CODEX_CLI_VERSION,
} from "./guest-cli-pin";
import { MODEL_REGISTRY } from "./model-registry";

/**
 * A model a plan offers only to new enough clients is hidden when the version
 * ytimesy identifies as is older (GPT-6.3 Astra needed Codex 0.177.0 while the
 * pin was 0.169.0, 2026-12-11). These fail the moment a model is added whose
 * minimum the pins do not meet.
 */
describe("the client versions ytimesy identifies as", () => {
	it("every ChatGPT plan model states the oldest Codex client the plan lists it for", () => {
		for (const model of MODEL_REGISTRY.filter((entry) => entry.planSlug))
			expect(model.planMinClientVersion, model.label).toMatch(
				/^\d+\.\d+\.\d+$/,
			);
	});

	it("is new enough for every ChatGPT plan model", () => {
		for (const model of MODEL_REGISTRY) {
			if (!model.planMinClientVersion) continue;
			expect(
				compareVersions(PINNED_CODEX_CLI_VERSION, model.planMinClientVersion),
				`${model.label} needs Codex ${model.planMinClientVersion}; PINNED_CODEX_CLI_VERSION is ${PINNED_CODEX_CLI_VERSION}`,
			).toBeGreaterThanOrEqual(0);
		}
	});

	it("runs a Claude Code new enough for every Claude Code model", () => {
		for (const [model, minimum] of Object.entries(CLAUDE_CODE_MODEL_MINIMUMS)) {
			if (minimum === "unknown") continue;
			expect(
				compareVersions(PINNED_CLAUDE_CODE_VERSION, minimum),
				`${model} needs Claude Code ${minimum}; the pinned Agent SDK bundles ${PINNED_CLAUDE_CODE_VERSION}`,
			).toBeGreaterThanOrEqual(0);
		}
	});

	it("runs a Claude Code that knows every model it lists: an older build gives a new model 200K instead of 1M (Opus 5.6, 2026-12-31)", () => {
		for (const model of CLAUDE_CODE_MODELS) {
			const since = CLAUDE_CODE_MODEL_KNOWN_SINCE[model.id];
			expect(
				since,
				`${model.label}: write the first Claude Code build that knows it`,
			).toMatch(/^\d+\.\d+\.\d+$/);
			expect(
				compareVersions(PINNED_CLAUDE_CODE_VERSION, since ?? "") ?? -1,
				`${model.label} needs Claude Code ${since}; the pinned Agent SDK bundles ${PINNED_CLAUDE_CODE_VERSION}`,
			).toBeGreaterThanOrEqual(0);
		}
	});

	it("names the Claude Code build the pinned Agent SDK bundles (0.3.N bundles 2.1.N)", () => {
		const sdk = PINNED_CLAUDE_AGENT_SDK_VERSION.split(".");
		const code = PINNED_CLAUDE_CODE_VERSION.split(".");
		expect(sdk.slice(0, 2)).toEqual(["0", "3"]);
		expect(code.slice(0, 2)).toEqual(["2", "1"]);
		expect(code[2]).toBe(sdk[2]);
	});
});
