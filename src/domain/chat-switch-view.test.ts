import { describe, expect, it } from "vitest";
import {
	HELD_VIEW_FRESH_MS,
	heldViewConfirmation,
	liveChatTurnStatus,
	overlayLiveStatus,
} from "./chat-switch-view";
import type { SessionTurnStatus } from "./session-item";

const view = (turnStatus: SessionTurnStatus) => ({
	agentSessionId: "c1",
	turnStatus,
	items: [{ kind: "agentMessage" as const, id: "a" as never, text: "x" }],
});

describe("liveChatTurnStatus", () => {
	it("takes the hub's status first, then the sidebar's, else nothing", () => {
		expect(liveChatTurnStatus({ hub: "completed", listed: "running" })).toBe(
			"completed",
		);
		expect(liveChatTurnStatus({ listed: "running" })).toBe("running");
		expect(liveChatTurnStatus({})).toBeUndefined();
	});
});

describe("overlayLiveStatus: the status line never comes from the old snapshot", () => {
	it("a cached running chat that has finished shows finished at first paint", () => {
		const shown = overlayLiveStatus(view("running"), "completed");
		expect(shown.turnStatus).toBe("completed");
		expect(shown.items).toEqual(view("running").items);
	});
	it("a cached idle chat that is running now shows running", () => {
		expect(overlayLiveStatus(view("completed"), "running").turnStatus).toBe(
			"running",
		);
	});
	it("keeps the view itself when the live status agrees or is unknown", () => {
		const held = view("running");
		expect(overlayLiveStatus(held, "running")).toBe(held);
		expect(overlayLiveStatus(held, undefined)).toBe(held);
		const done = view("completed");
		// Completed and failed are both "not running": the cached one stays (it knows which).
		expect(overlayLiveStatus(done, "failed")).toBe(done);
	});
});

describe("heldViewConfirmation: what the page may show of a held view before the read lands", () => {
	const now = 1_000_000;
	it("is current when it was read moments ago and agrees with the live status", () => {
		expect(
			heldViewConfirmation({
				heldAt: now - 1_000,
				now,
				viewStatus: "running",
				live: "running",
			}),
		).toBe("current");
	});
	it("is unconfirmed once older than the freshness window", () => {
		expect(
			heldViewConfirmation({
				heldAt: now - HELD_VIEW_FRESH_MS - 1,
				now,
				viewStatus: "completed",
				live: "completed",
			}),
		).toBe("unconfirmed");
	});
	it("is unconfirmed when the live status disagrees, however fresh", () => {
		expect(
			heldViewConfirmation({
				heldAt: now - 100,
				now,
				viewStatus: "running",
				live: "completed",
			}),
		).toBe("unconfirmed");
	});
	it("a copy restored from the browser's storage (no read time) is unconfirmed", () => {
		expect(
			heldViewConfirmation({
				heldAt: 0,
				now,
				viewStatus: "completed",
				live: undefined,
			}),
		).toBe("unconfirmed");
	});
	it("with no live status and a fresh read it is current", () => {
		expect(
			heldViewConfirmation({
				heldAt: now - 500,
				now,
				viewStatus: "completed",
				live: undefined,
			}),
		).toBe("current");
	});
});
