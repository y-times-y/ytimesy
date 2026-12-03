import { describe, expect, it, vi } from "vitest";

vi.mock("#/domain/desktop-bridge", () => ({ desktopBridge: () => undefined }));
vi.mock("./codex-session.fn", () => ({
	getCodexSession: vi.fn(),
	getCodexSessionDelta: vi.fn(),
	getOlderSessionItems: vi.fn(),
	getQueuedMessages: vi.fn(),
	getSessionItemDetail: vi.fn(),
}));

import { serverOnlySendReason } from "./session-source";

describe("which sends only the server can do", () => {
	it("is nothing for a plain send, which names the standard context window", () => {
		expect(serverOnlySendReason({})).toBeUndefined();
		// The composer sends `alternateContext: false` with every message.
		expect(serverOnlySendReason({ alternateContext: false })).toBeUndefined();
		expect(serverOnlySendReason({ attachments: [] })).toBeUndefined();
		// Files go to the computer with the message (it keeps them and queues in order).
		expect(serverOnlySendReason({ attachments: [{}] })).toBeUndefined();
	});

	it("names what needs the server", () => {
		expect(serverOnlySendReason({ alternateContext: true })).toBe(
			"alternate-context",
		);
		expect(serverOnlySendReason({ heldForSetup: true })).toBe("held-for-setup");
		expect(serverOnlySendReason({ approvesPlan: true })).toBe("approves-plan");
		expect(serverOnlySendReason({ continueOn: {} })).toBe("continue-on");
		expect(serverOnlySendReason({ environmentSetup: true })).toBe(
			"environment-setup",
		);
	});
});
