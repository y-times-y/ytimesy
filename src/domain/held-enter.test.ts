import { describe, expect, it } from "vitest";
import { enterMayWait, HELD_ENTER_MS, heldEnterStep } from "./held-enter";
import { composerSendBlock } from "./send-blocked";

const SONNET = "local/anthropic/claude-sonnet-5-6";
const held = { text: "Add a changelog", modelId: SONNET, box: "c1", at: 1_000 };
const now = { ...held, at: 2_000, blocked: false };

describe("an Enter that met a block", () => {
	it("waits when the computer's model is missing from one read of the list", () => {
		const block = composerSendBlock({
			harnessId: "api",
			modelId: SONNET,
			availableModelIds: [],
		});
		expect(block).not.toBeNull();
		expect(enterMayWait(block, SONNET)).toBe(true);
	});

	it("does not wait for what the person has to do", () => {
		const github = composerSendBlock({
			harnessId: "codex",
			blockers: ["github"],
			modelId: "gpt-6.1-sol",
			availableModelIds: ["gpt-6.1-sol"],
		});
		expect(github?.kind).toBe("github");
		expect(enterMayWait(github, "gpt-6.1-sol")).toBe(false);
		expect(enterMayWait(null, SONNET)).toBe(false);
	});

	it("goes once the block is gone, and not before", () => {
		expect(heldEnterStep(held, { ...now, blocked: true })).toBe("wait");
		expect(heldEnterStep(held, now)).toBe("send");
	});

	it.each([
		["the text was edited", { text: "Add a changelog please" }],
		["the box was emptied", { text: "" }],
		["another model was chosen", { modelId: "gpt-6.1-sol" }],
		["another chat was opened", { box: "c2" }],
		["too long ago", { at: held.at + HELD_ENTER_MS + 1 }],
	])("is dropped: %s", (_why, change) => {
		expect(heldEnterStep(held, { ...now, ...change })).toBe("drop");
	});
});
