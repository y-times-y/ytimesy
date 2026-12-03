import { expect, it } from "vitest";
import { isNeutralChatTitle, withLocalChatTitles } from "./local-chat-reads";

const chats = [
	{ id: "a", title: "Chat on Het.local" },
	{ id: "b", title: "Fix the login" },
	{ id: "c", title: "New session" },
	{ id: "d", title: "" },
];

it("names a neutral title", () => {
	for (const title of ["", "New session", "Chat on Het.local", " "])
		expect(isNeutralChatTitle(title), title).toBe(true);
	for (const title of ["Fix the login", "Chat about it"])
		expect(isNeutralChatTitle(title), title).toBe(false);
});

it("shows the computer's title only where the server holds a neutral label", () => {
	const titles = new Map([
		["a", "Add dark mode"],
		["b", "Something else"],
		["c", "Refactor router"],
	]);
	expect(withLocalChatTitles(chats, titles).map((chat) => chat.title)).toEqual([
		"Add dark mode",
		"Fix the login",
		"Refactor router",
		"",
	]);
});

it("returns the same list when nothing changes", () => {
	expect(withLocalChatTitles(chats, null)).toBe(chats);
	expect(withLocalChatTitles(chats, new Map())).toBe(chats);
	expect(withLocalChatTitles(chats, new Map([["b", "x"]]))).toBe(chats);
});
