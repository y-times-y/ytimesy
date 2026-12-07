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

it("says where a computer's history lives per mode, short, without claiming the server never sees it", async () => {
	const { localHistoryCopy } = await import("./local-copy");
	const account = localHistoryCopy("account");
	const device = localHistoryCopy("device");
	expect(account.line).toBe("Your history stays in your account.");
	expect(device.line).toBe("New chats here are saved on this computer.");
	for (const copy of [account, device]) {
		expect(copy.line.length).toBeLessThan(60);
		expect(copy.line + copy.detail).not.toMatch(/never|nothing leaves/i);
	}
	// What still reaches ytimesy is said in the detail.
	expect(device.detail).toContain("another device");
	expect(device.detail).toContain("pass through ytimesy");
	expect(device.detail).toContain("already in your account");
});
