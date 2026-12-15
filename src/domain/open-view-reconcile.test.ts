import { expect, it } from "vitest";
import { SessionItemId } from "./ids";
import { reconcileOpenView } from "./open-view-reconcile";
import {
	itemsWithSendRegistered,
	type SessionItem,
	type SessionTurnStatus,
	sendsAfterView,
	sessionItemsQueuedWithUser,
} from "./session-item";

// A new chat's first message on this computer (2026-12-14): the page shows it
// and the working line at Enter, before the computer's store holds the chat;
// the store's view of the chat then replaces it with one copy, never none.

type View = {
	agentSessionId: string;
	items: readonly SessionItem[];
	turnStatus: SessionTurnStatus;
};
const MESSAGE = "m1";

function sentAtEnter(now: number) {
	const items = sessionItemsQueuedWithUser(
		[],
		"Write the release notes",
		MESSAGE,
	);
	const shown: View = { agentSessionId: "chat", items, turnStatus: "running" };
	const { sends } = itemsWithSendRegistered([], items, MESSAGE, now);
	return { shown, sends };
}

it("shows the person's message and a running turn at Enter, before any store or server view", () => {
	const { shown } = sentAtEnter(1_000);
	expect(shown.turnStatus).toBe("running");
	expect(
		shown.items.filter((item) => item.kind === "userMessage"),
	).toHaveLength(1);
});

it("keeps the message through a view read before the store held it, and shows it once when the store's view holds it", () => {
	const now = 1_000;
	const { shown, sends } = sentAtEnter(now);
	// Read before the runner wrote the message: the chat, running, with nothing in it yet.
	const early = reconcileOpenView({
		current: shown,
		received: { agentSessionId: "chat", items: [], turnStatus: "running" },
		progressFresh: false,
		stopRequested: false,
		sends,
		now: now + 50,
	});
	const afterEarly = early ?? shown;
	expect(afterEarly.items.map((item) => item.id)).toEqual([MESSAGE]);
	// The store's view holds the message (its own copy, same id) and the start of the reply.
	const stored: View = {
		agentSessionId: "chat",
		turnStatus: "running",
		items: [
			{
				kind: "userMessage",
				id: SessionItemId(MESSAGE),
				text: "Write the release notes",
			},
			{ kind: "agentMessage", id: SessionItemId("a1"), text: "Echo" },
		],
	};
	const replaced = reconcileOpenView({
		current: afterEarly,
		received: stored,
		progressFresh: false,
		stopRequested: false,
		sends,
		now: now + 120,
	});
	expect(replaced?.items.map((item) => item.id)).toEqual([MESSAGE, "a1"]);
	// The record is confirmed by that view, so a stale view later cannot bring a second copy.
	const confirmed = sendsAfterView(sends, stored.items, now + 120);
	expect(confirmed[0]?.confirmedAt).toBe(now + 120);
});
