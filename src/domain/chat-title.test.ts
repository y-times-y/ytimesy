import { expect, it } from "vitest";
import { CHAT_TITLE_MAX, normalizeChatTitle } from "./chat-title";

it("trims and folds a title to one line", () => {
	expect(normalizeChatTitle("  Fix   the\n login  ")).toBe("Fix the login");
});

it("returns null for an empty title", () => {
	expect(normalizeChatTitle("")).toBeNull();
	expect(normalizeChatTitle("   \n\t ")).toBeNull();
	expect(normalizeChatTitle(null)).toBeNull();
	expect(normalizeChatTitle(7)).toBeNull();
});

it("caps a long title", () => {
	const out = normalizeChatTitle("a".repeat(CHAT_TITLE_MAX + 50));
	expect(out?.length).toBe(CHAT_TITLE_MAX);
	expect(out?.endsWith("…")).toBe(true);
});
