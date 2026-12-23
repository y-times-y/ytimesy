import { describe, expect, it } from "vitest";
import type { SidebarChat } from "#/domain/sidebar-chats";
import { withShownModel } from "./shown-chat-model";

const OPUS = "local/claude-code/claude-opus-5-5";
const chat: SidebarChat = {
	id: "c",
	title: "New session",
	executionPlace: "cloud",
	listedModelId: "gpt-5",
};

describe("a sidebar row with what its composer shows", () => {
	it("nothing sent: the selected model and place", () => {
		expect(
			withShownModel(chat, { modelId: OPUS, unsent: true, place: "device" }),
		).toMatchObject({ listedModelId: OPUS, executionPlace: "device" });
	});

	it("nothing sent here, then sent from elsewhere: the chat's own record", () => {
		const sent = { ...chat, title: "Fix the login" };
		expect(
			withShownModel(sent, { modelId: OPUS, unsent: true, place: "device" }),
		).toBe(sent);
	});

	it("a chat with messages: the selected model, never another place", () => {
		expect(
			withShownModel(
				{ ...chat, title: "Fix the login" },
				{ modelId: OPUS, unsent: false },
			),
		).toMatchObject({ listedModelId: OPUS, executionPlace: "cloud" });
	});

	it("a chat with messages: the place its toggle shows, whatever an older list says", () => {
		const sent = { ...chat, title: "Fix the login" };
		expect(
			withShownModel(sent, { modelId: OPUS, unsent: false, place: "device" }),
		).toMatchObject({ executionPlace: "device" });
		expect(
			withShownModel(
				{ ...sent, executionPlace: "device" },
				{ modelId: "gpt-5", unsent: false, place: "cloud" },
			),
		).toMatchObject({ executionPlace: "cloud" });
	});

	it("a chat no composer has shown is left as it is", () => {
		expect(withShownModel(chat, undefined)).toBe(chat);
	});
});
