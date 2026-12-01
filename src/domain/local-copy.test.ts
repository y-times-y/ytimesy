import { expect, it } from "vitest";
import { LOCAL_CHAT_WARNING, LOCAL_CHAT_WARNING_TOOLTIP } from "./local-copy";

it("says plainly that a local chat can run commands, in one short line", () => {
	expect(LOCAL_CHAT_WARNING).toBe(
		"Local chats can run commands in your project folder.",
	);
	expect(LOCAL_CHAT_WARNING.length).toBeLessThan(70);
	expect(LOCAL_CHAT_WARNING_TOOLTIP).toContain("Only run chats you trust.");
	expect(LOCAL_CHAT_WARNING_TOOLTIP).toContain("asks before pushing");
});
