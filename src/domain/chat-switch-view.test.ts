import { describe, expect, it } from "vitest";
import {
	HELD_VIEW_FRESH_MS,
	heldViewConfirmation,
	liveChatTurnStatus,
	openedTurnStatus,
	overlayLiveStatus,
	savedCopyShown,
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
	// The owner's report (beta.8): a chat running on this computer showed done
	// for a moment after switching away and back, because the server's list
	// (which never hears of a turn this computer runs) said idle.
	it("a chat this computer's store holds takes the store's running, never the server list's idle", () => {
		expect(liveChatTurnStatus({ listed: "idle", store: "running" })).toBe(
			"running",
		);
		expect(liveChatTurnStatus({ listed: "running", store: "running" })).toBe(
			"running",
		);
	});
	it("a chat the store holds and does not run is not called idle by the server list", () => {
		expect(liveChatTurnStatus({ listed: "idle", store: "completed" })).toBe(
			undefined,
		);
		// The hub, when it speaks and the store does not run the chat, still decides.
		expect(
			liveChatTurnStatus({
				hub: "running",
				listed: "idle",
				store: "completed",
			}),
		).toBe("running");
	});
	// Found by the working-state simulation (tests/sim): the hub still held the
	// last turn's "completed" while the server had not yet heard of the new
	// turn this computer started, and that hid the running turn on a switch.
	it("a running turn in the store is not hidden by an older hub status", () => {
		for (const hub of ["completed", "failed", "idle"] as const)
			expect(
				liveChatTurnStatus({ hub, listed: "idle", store: "running" }),
			).toBe("running");
	});
});

describe("openedTurnStatus: what an opened chat shows before its read lands", () => {
	it("is the store's running over a held idle view and a stale hub", () => {
		expect(
			openedTurnStatus(
				{ hub: "completed", listed: "idle", store: "running" },
				{ turnStatus: "completed" },
			),
		).toBe("running");
	});
	it("keeps the held view's status when nothing live disagrees, idle for a chat with no view", () => {
		expect(openedTurnStatus({}, { turnStatus: "failed" })).toBe("failed");
		expect(openedTurnStatus({})).toBe("idle");
		expect(openedTurnStatus({ listed: "completed" })).toBe("completed");
	});
});

// The opposite of that report (seen on a slow CI machine): a chat that had
// ended while the person was elsewhere showed as working when opened again,
// because the held view was read while it ran and the store's "not running"
// was ignored altogether.
describe("liveChatTurnStatus: a chat the store lists as ended", () => {
	it("is idle when the held view is older than a few seconds (the store's ended is no longer behind)", () => {
		expect(
			liveChatTurnStatus({
				listed: "idle",
				store: "completed",
				heldFresh: false,
			}),
		).toBe("idle");
		expect(liveChatTurnStatus({ store: "failed", heldFresh: false })).toBe(
			"idle",
		);
	});
	it("leaves a view read a moment ago as it is (a turn that just started is not in the store yet)", () => {
		expect(
			liveChatTurnStatus({
				listed: "idle",
				store: "completed",
				heldFresh: true,
			}),
		).toBeUndefined();
	});
	it("still takes the store's running first", () => {
		expect(liveChatTurnStatus({ store: "running", heldFresh: false })).toBe(
			"running",
		);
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

describe("savedCopyShown", () => {
	const opened = (turnStatus: SessionTurnStatus) => ({
		...view(turnStatus),
		items: [],
	});
	// Hosted Mac runs of 2026-12-23: 22 of 24 switches back to a chat this
	// computer was running showed done until the store's read landed, because
	// the browser's copy (saved before the turn) said idle.
	it("keeps a turn known to run now over the saved copy's idle, and takes its transcript", () => {
		for (const saved of ["idle", "completed", "failed"] as const) {
			const next = savedCopyShown(opened("running"), view(saved), "c1");
			expect(next.turnStatus).toBe("running");
			expect(next.items).toHaveLength(1);
		}
	});
	it("takes the copy as it is when no turn is known to run", () => {
		const copy = view("completed");
		expect(savedCopyShown(opened("idle"), copy, "c1")).toBe(copy);
	});
	it("leaves another chat, and a transcript already shown, alone", () => {
		const other = { ...opened("running"), agentSessionId: "c2" };
		expect(savedCopyShown(other, view("idle"), "c1")).toBe(other);
		const read = view("running");
		expect(savedCopyShown(read, view("idle"), "c1")).toBe(read);
	});
});
