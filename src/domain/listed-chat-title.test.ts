import { expect, it } from "vitest";
import { listedChatTitle } from "./listed-chat-title";

const chat = (id: string, title: string) => ({ id, title });

it("finds the title in the open project's list first", () => {
	expect(
		listedChatTitle("a", {
			open: [chat("a", "Open one")],
			projects: [{ chats: [chat("a", "Other one")] }],
			local: new Map([["a", "Local one"]]),
		}),
	).toBe("Open one");
});

it("finds a chat of another project", () => {
	expect(
		listedChatTitle("b", {
			open: [chat("a", "A")],
			projects: [{ chats: [chat("b", "Of another project")] }],
			local: null,
		}),
	).toBe("Of another project");
});

it("finds a local or imported chat by its local title", () => {
	expect(
		listedChatTitle("c", {
			open: [],
			projects: [],
			local: new Map([["c", "From a session"]]),
		}),
	).toBe("From a session");
});

it("is undefined when nothing lists the chat, and for no open chat", () => {
	expect(
		listedChatTitle("d", { open: [], projects: [], local: null }),
	).toBeUndefined();
	expect(
		listedChatTitle(undefined, {
			open: [chat("a", "A")],
			projects: [],
			local: null,
		}),
	).toBeUndefined();
});
