import { describe, expect, it } from "vitest";
import {
	chatOwnModelId,
	composerFallbackModel,
	composerModelForChat,
	draftBecomesChat,
} from "./chat-composer-model";

const OPUS = "local/anthropic/claude-opus-5-5";
const SONNET = "local/anthropic/claude-sonnet-5-5";
const CODEX = "local/codex/gpt-6.1-sol";
const LOCAL = [{ id: OPUS }, { id: SONNET }, { id: CODEX }];

describe("chatOwnModelId: the model a chat with messages already runs on", () => {
	it("is the chat's recorded model once it has messages", () => {
		expect(
			chatOwnModelId({
				listedModelId: OPUS,
				hasMessages: true,
				harnessId: "api",
				connectedHarness: null,
			}),
		).toBe(OPUS);
	});
	it("a new chat has none: the server's default for it is not a choice", () => {
		expect(
			chatOwnModelId({
				listedModelId: "gpt-6.1-sol",
				hasMessages: false,
				harnessId: "api",
				connectedHarness: "api",
			}),
		).toBe("");
	});
	it("a model of this computer counts on the harness that runs it, whatever the connection says", () => {
		expect(
			chatOwnModelId({
				listedModelId: SONNET,
				hasMessages: true,
				harnessId: "api",
				connectedHarness: null,
			}),
		).toBe(SONNET);
		expect(
			chatOwnModelId({
				listedModelId: SONNET,
				hasMessages: true,
				harnessId: "codex",
				connectedHarness: "codex",
			}),
		).toBe("");
	});
	it("a cloud model counts only for the harness the chat is connected to", () => {
		expect(
			chatOwnModelId({
				listedModelId: "gpt-6.2-sol",
				hasMessages: true,
				harnessId: "codex",
				connectedHarness: "codex",
			}),
		).toBe("gpt-6.2-sol");
		expect(
			chatOwnModelId({
				listedModelId: "gpt-6.2-sol",
				hasMessages: true,
				harnessId: "api",
				connectedHarness: "codex",
			}),
		).toBe("");
	});
});

describe("composerModelForChat: the model the composer holds for the open chat", () => {
	const base = {
		catalog: LOCAL,
		catalogSettled: true,
		choice: "",
		chatModelId: "",
		current: "",
	};

	it("switching to a chat shows that chat's model, not the one held for the chat before", () => {
		// The composer still holds chat A's Opus; chat B ran on Sonnet.
		expect(
			composerModelForChat({ ...base, current: OPUS, chatModelId: SONNET }),
		).toBe(SONNET);
	});

	it("a chat whose model arrives after its view (first read had none) takes it then", () => {
		// The first view named no model: the composer fell to a default.
		const first = composerModelForChat({ ...base, lastUsedForCatalog: "" });
		expect(first).toBe(OPUS);
		// The chat's own model lands one read later: it replaces the default.
		expect(
			composerModelForChat({ ...base, current: first, chatModelId: SONNET }),
		).toBe(SONNET);
	});

	it("keeps the chat's model while this computer's models are not listed yet (after a reload)", () => {
		// Reload: chat A (Opus) opens before this computer's models are read.
		expect(
			composerModelForChat({
				...base,
				catalog: [],
				current: OPUS,
				chatModelId: OPUS,
			}),
		).toBe(OPUS);
		expect(
			composerModelForChat({
				...base,
				catalog: [{ id: "gpt-6.2-sol" }],
				current: OPUS,
				chatModelId: OPUS,
			}),
		).toBe(OPUS);
	});

	it("holds the chat's model before the catalog is read at all", () => {
		expect(
			composerModelForChat({
				...base,
				catalog: [],
				catalogSettled: false,
				current: "",
				chatModelId: SONNET,
			}),
		).toBe(SONNET);
	});

	it("the model this chat was last sent on or set to in this page wins over its recorded one", () => {
		expect(
			composerModelForChat({
				...base,
				current: OPUS,
				choice: CODEX,
				chatModelId: OPUS,
			}),
		).toBe(CODEX);
	});

	it("a chat whose model is not offered any more keeps it (the send then asks to pick another)", () => {
		const retired = "local/claude-code/claude-opus-4-1";
		expect(
			composerModelForChat({ ...base, current: OPUS, chatModelId: retired }),
		).toBe(retired);
	});

	it("a cloud chat's own retired model is kept until the person picks another", () => {
		const own = chatOwnModelId({
			listedModelId: "gpt-5.5",
			hasMessages: true,
			harnessId: "codex",
			connectedHarness: "codex",
		});
		expect(
			composerModelForChat({
				...base,
				catalog: [{ id: "gpt-6.2-sol" }],
				current: own,
				chatModelId: own,
			}),
		).toBe("gpt-5.5");
	});

	it("a blocked model is never kept: the chat moves to an offered one", () => {
		expect(
			composerModelForChat({
				...base,
				current: SONNET,
				chatModelId: SONNET,
				excludedIds: [SONNET],
				lastUsedForCatalog: SONNET,
			}),
		).toBe(OPUS);
	});

	it("a new chat keeps what its composer holds (no chat model yet)", () => {
		expect(composerModelForChat({ ...base, current: CODEX })).toBe(CODEX);
		expect(
			composerModelForChat({
				...base,
				current: "",
				lastUsedForCatalog: SONNET,
			}),
		).toBe(SONNET);
	});
});

describe("composerFallbackModel: the model for a chat that names none", () => {
	it("a new chat's draft opens on the model chosen last time", () => {
		expect(
			composerFallbackModel({
				lastUsedHere: "",
				chatModelId: "",
				remembered: SONNET,
				openedFromAnotherChat: false,
			}),
		).toBe(SONNET);
	});
	it("a chat with no model on record opens on the model chosen last time, whichever chat was open before", () => {
		for (const before of [OPUS, CODEX])
			expect(
				composerFallbackModel({
					lastUsedHere: before,
					chatModelId: "",
					remembered: SONNET,
					openedFromAnotherChat: true,
				}),
			).toBe(SONNET);
	});
	it("within the same chat, the model last used here comes first", () => {
		expect(
			composerFallbackModel({
				lastUsedHere: OPUS,
				chatModelId: "",
				remembered: SONNET,
				openedFromAnotherChat: false,
			}),
		).toBe(OPUS);
	});
	it("the chat's own model comes before a remembered one", () => {
		expect(
			composerFallbackModel({
				lastUsedHere: "",
				chatModelId: CODEX,
				remembered: SONNET,
				openedFromAnotherChat: true,
			}),
		).toBe(CODEX);
	});
});

describe("draftBecomesChat: a new chat's draft takes its real id", () => {
	const base = {
		previousChatId: null,
		chatId: "b",
		hasDraftChoice: true,
		draftSent: false,
		chatEmpty: true,
		opening: false,
	};
	it("the model picked and sent in a new chat's draft is that chat's once it has its id", () => {
		// Started from the sidebar "+" on a folder project: the pick and the first
		// send happen while the composer has no chat id; the chat's id comes after.
		expect(
			draftBecomesChat({ ...base, draftSent: true, chatEmpty: false }),
		).toBe(true);
		expect(draftBecomesChat(base)).toBe(true);
	});
	it("opening an existing chat from a draft never gives it the draft's model", () => {
		expect(draftBecomesChat({ ...base, chatEmpty: false })).toBe(false);
		expect(draftBecomesChat({ ...base, opening: true })).toBe(false);
	});
	it("only a draft becomes a chat: switching between chats, or no choice, binds nothing", () => {
		expect(draftBecomesChat({ ...base, previousChatId: "a" })).toBe(false);
		expect(draftBecomesChat({ ...base, chatId: null })).toBe(false);
		expect(draftBecomesChat({ ...base, hasDraftChoice: false })).toBe(false);
	});
});

describe("a chat that moved to the cloud", () => {
	const CLOUD = [
		{ id: "claude-code/claude-opus-5-6" },
		{ id: "claude-code/claude-sonnet-5-6" },
	];
	const rule = {
		current: OPUS,
		choice: "",
		chatModelId: "",
		catalog: CLOUD,
		catalogSettled: true,
	};
	it("never stays on a computer's model, whether chosen, its own or held", () => {
		for (const held of [
			{ choice: OPUS },
			{ chatModelId: OPUS },
			{ current: OPUS },
			{ choice: OPUS, chatModelId: OPUS },
		])
			expect(
				CLOUD.map((model) => model.id),
				JSON.stringify(held),
			).toContain(
				composerModelForChat({ ...rule, ...held, movedToCloud: true }),
			);
	});
	it("keeps a cloud model picked for it", () => {
		expect(
			composerModelForChat({
				...rule,
				choice: "claude-code/claude-sonnet-5-6",
				movedToCloud: true,
			}),
		).toBe("claude-code/claude-sonnet-5-6");
	});
	it("names no model while the cloud's are not read, or there are none", () => {
		for (const catalogSettled of [true, false])
			expect(
				composerModelForChat({
					...rule,
					choice: OPUS,
					catalog: [],
					catalogSettled,
					movedToCloud: true,
				}),
			).toBe("");
	});
	it("a chat that did not move keeps its computer's model, never swapped for a cloud one", () => {
		expect(composerModelForChat({ ...rule, choice: OPUS })).toBe(OPUS);
	});
});
