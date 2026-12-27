import { beforeEach, describe, expect, it } from "vitest";
import type { OwnModelChange } from "#/domain/own-model";
import type { SessionItem } from "#/domain/session-item";
import {
	chatModelChoice,
	composerHarnessOf,
	followedModelChange,
	forgetChatModelChoices,
	noteChatModelChoice,
	noteFollowedModelChange,
} from "./chat-model-choices";

describe("the model each chat was last sent on or set to in this page", () => {
	beforeEach(() => forgetChatModelChoices());

	it("is kept per chat, so a choice in one chat never shows in another", () => {
		noteChatModelChoice("a", "api", "local/anthropic/claude-opus-5-5");
		noteChatModelChoice("b", "api", "local/anthropic/claude-sonnet-5-5");
		expect(chatModelChoice("a", "api")).toBe("local/anthropic/claude-opus-5-5");
		expect(chatModelChoice("b", "api")).toBe(
			"local/anthropic/claude-sonnet-5-5",
		);
		expect(chatModelChoice("c", "api")).toBe("");
	});

	it("names the model for the harness it was made on only", () => {
		noteChatModelChoice("a", "codex", "gpt-6.2-sol");
		expect(chatModelChoice("a", "api")).toBe("");
		expect(chatModelChoice("a", "codex")).toBe("gpt-6.2-sol");
	});

	it("a later choice replaces the earlier one; an empty one is ignored", () => {
		noteChatModelChoice("a", "api", "m1");
		noteChatModelChoice("a", "api", "m2");
		noteChatModelChoice("a", "api", "");
		noteChatModelChoice(null, "api", "m3");
		expect(chatModelChoice("a", "api")).toBe("m2");
		expect(chatModelChoice(null, "api")).toBe("");
	});

	it("gives way to the chat's own model when the computer that holds the chat set it later (a send or a pick on another device)", () => {
		noteChatModelChoice("a", "api", "m1", 1_000);
		expect(chatModelChoice("a", "api", 900)).toBe("m1");
		expect(chatModelChoice("a", "api", undefined)).toBe("m1");
		expect(chatModelChoice("a", "api", 1_500)).toBe("");
	});
});

describe("the agent changed its own model", () => {
	beforeEach(() => forgetChatModelChoices());
	const change: OwnModelChange = {
		modelId: "claude-code/opus",
		harness: "api",
		label: "Opus",
		reasoning: "high",
		at: 1_000,
	};
	const items = [
		{ kind: "userMessage", id: "u", text: "go", sentBy: "person" },
		{ kind: "notice", id: "c", message: "Model changed", modelChange: change },
	] as unknown as SessionItem[];

	it("is the chat's choice over what the person sent on before it", () => {
		noteChatModelChoice("a", "codex", "gpt-6.2-sol", 500);
		expect(followedModelChange("a", { items })).toEqual(change);
		noteFollowedModelChange("a", change);
		expect(chatModelChoice("a", "api")).toBe("claude-code/opus");
		// Still followed once noted: the composer may be drawn again.
		expect(followedModelChange("a", { items })).toEqual(change);
	});

	it("gives way to the person's pick, also when this page's clock is behind", () => {
		noteFollowedModelChange("a", change);
		noteChatModelChoice("a", "codex", "gpt-6.2-sol", 10);
		expect(followedModelChange("a", { items })).toBeNull();
		noteFollowedModelChange("a", change);
		expect(chatModelChoice("a", "codex")).toBe("gpt-6.2-sol");
	});

	it("gives way to a pick on another device, not to its own record of the change", () => {
		const own = { items, listedModelId: change.modelId, listedModelAt: 1_001 };
		expect(followedModelChange("a", own)).toEqual(change);
		expect(
			followedModelChange("a", { ...own, listedModelId: "gpt-6.2-sol" }),
		).toBeNull();
	});

	it("a computer's model runs on ytimesy's own harness", () => {
		expect(
			composerHarnessOf({
				...change,
				harness: "codex",
				modelId: "local/codex/gpt-6-luna",
			}),
		).toBe("api");
	});
});
