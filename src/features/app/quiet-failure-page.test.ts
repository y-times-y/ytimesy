import { expect, it } from "vitest";
import { messageSnippet, openChatId } from "./quiet-failure-page";

// The page's listeners and looks run in a real page: the journeys
// (packages/desktop/e2e/journeys/quiet-failures.e2e.ts) prove each kind.

it("finds a sent message on the page by its first line, at most 40 characters", () => {
	expect(messageSnippet("\n  Fix the parser\nand the tests")).toBe(
		"Fix the parser",
	);
	expect(messageSnippet("x".repeat(100))).toBe("x".repeat(40));
	expect(messageSnippet("   ")).toBe("");
});

it("the open chat's id comes from the path", () => {
	expect(openChatId("/projects/acme/thread/7039b1f9")).toBe("7039b1f9");
	expect(openChatId("/thread/abc?x=1")).toBe("abc");
	expect(openChatId("/projects/acme")).toBeNull();
});
