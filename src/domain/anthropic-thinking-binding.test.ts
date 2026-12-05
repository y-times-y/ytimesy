import { expect, it } from "vitest";
import {
	ANTHROPIC_THINKING_BINDING,
	anthropicThinkingOption,
} from "./anthropic-thinking-binding";

it("never errors on a thinking block made under another system prompt", () => {
	expect(ANTHROPIC_THINKING_BINDING.blockBinding.prefixMismatchBehavior).toBe(
		"drop_block",
	);
});

import { thinkingBindingApplies } from "./anthropic-thinking-binding";

it("applies to every direct Anthropic connection, whether or not the model catalog answered with compaction support", () => {
	expect(
		thinkingBindingApplies({
			provider: "anthropic",
			origin: "https://api.anthropic.com",
		}),
	).toBe(true);
});

it("does not apply to other providers or other endpoints", () => {
	expect(
		thinkingBindingApplies({
			provider: "openai",
			origin: "https://api.openai.com",
		}),
	).toBe(false);
	expect(
		thinkingBindingApplies({
			provider: "anthropic",
			origin: "https://openrouter.ai",
		}),
	).toBe(false);
	expect(
		thinkingBindingApplies({
			provider: "compatible",
			origin: "https://api.anthropic.com",
		}),
	).toBe(false);
});

it("sends the binding with an explicit adaptive type for Haiku and Sonnet, which answer 400 'thinking.type: Field required' to the binding alone, and as it was for other models", () => {
	for (const id of [
		"claude-haiku-5-5",
		"claude-sonnet-5-5",
		"claude-sonnet-4-5",
		"claude-3-5-haiku-20241022",
	])
		expect(anthropicThinkingOption(id), id).toEqual({
			type: "adaptive",
			...ANTHROPIC_THINKING_BINDING,
		});
	// Opus takes the binding alone (checked against the API 2026-12-03); an unknown model keeps today's behavior.
	for (const id of ["claude-opus-5-5", "claude-fable-5-2", "some-new-model"])
		expect(anthropicThinkingOption(id), id).toEqual(ANTHROPIC_THINKING_BINDING);
});
