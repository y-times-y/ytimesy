import { describe, expect, it } from "vitest";
import { settleActionAnswer } from "./action-answer";
import { reconcileOpenView } from "./open-view-reconcile";
import type { SessionItem, SessionTurnStatus } from "./session-item";

type View = {
	agentSessionId: string | null;
	turnStatus: SessionTurnStatus;
	items: readonly SessionItem[];
	hasOlderItems?: boolean;
};

const CHAT = "7039b1f9-2fc1-4745-ae4f-5d71685d82b1";
const asked = {
	kind: "userMessage",
	id: "11111111-1111-4111-8111-111111111111",
	text: "shop-app task 3",
} as SessionItem;
const answered = {
	kind: "agentMessage",
	id: "agent-1",
	text: "Fixed.",
	phase: "final_answer",
} as SessionItem;
const waiting = {
	kind: "userMessage",
	id: "22222222-2222-4222-8222-222222222222",
	text: "Queued behind the failed one",
	queued: true,
} as SessionItem;

/** An imported chat only this computer holds: its last turn ended, one message still waits. */
const open: View = {
	agentSessionId: CHAT,
	turnStatus: "failed",
	items: [asked, answered, waiting],
};
/** What the server answers for a chat it holds no record of: an empty draft, no chat id. */
const emptyDraft: View = {
	agentSessionId: null,
	turnStatus: "idle",
	items: [],
};

/** The page's own path for an action's answer: the settle rule, then the view reducer. */
function pageAfter(shown: View, answer: View) {
	let next = shown;
	let reread = 0;
	settleActionAnswer({
		openChatId: shown.agentSessionId ?? undefined,
		answer,
		apply: (view) => {
			next =
				reconcileOpenView({
					current: next,
					received: view,
					progressFresh: false,
					stopRequested: false,
				}) ?? next;
		},
		reread: () => {
			reread += 1;
		},
	});
	return { next, reread };
}

describe("an action's answer on the open chat (a waiting message's Remove, Edit or Send, Stop)", () => {
	it("even applied as it was, the server's empty draft does not blank a chat that is not running", () => {
		// The fault these answers had, and a failed read after them: the reducer
		// took any view over a chat that is not running.
		const kept = reconcileOpenView({
			current: { ...open, items: [asked, answered] },
			received: emptyDraft,
			progressFresh: false,
			stopRequested: false,
		});
		expect(kept).toBeNull();
	});

	it("Remove: the empty draft never replaces the chat; the chat is read again", () => {
		// The row is taken off at the click; then the server's answer arrives.
		const afterClick = { ...open, items: [asked, answered] };
		const { next, reread } = pageAfter(afterClick, emptyDraft);
		expect(next.agentSessionId).toBe(CHAT);
		expect(next.items).toEqual([asked, answered]);
		expect(reread).toBe(1);
	});

	it("Send: the empty draft never replaces the chat; the chat is read again", () => {
		const afterClick = {
			...open,
			items: [asked, answered, { ...waiting, released: true } as SessionItem],
		};
		const { next, reread } = pageAfter(afterClick, emptyDraft);
		expect(next.agentSessionId).toBe(CHAT);
		expect(next.items).toHaveLength(3);
		expect(reread).toBe(1);
	});

	it("another chat's view is not applied either", () => {
		const { next, reread } = pageAfter(open, {
			agentSessionId: "99999999-9999-4999-8999-999999999999",
			turnStatus: "idle",
			items: [],
		});
		expect(next).toBe(open);
		expect(reread).toBe(1);
	});

	it("the open chat's own view is applied (a chat the server holds)", () => {
		const { next, reread } = pageAfter(open, {
			agentSessionId: CHAT,
			turnStatus: "idle",
			items: [asked, answered],
		});
		expect(next.items).toEqual([asked, answered]);
		expect(reread).toBe(0);
	});

	it("with no chat open (a draft) the answer is applied as before", () => {
		let applied = 0;
		settleActionAnswer({
			openChatId: undefined,
			answer: emptyDraft,
			apply: () => {
				applied += 1;
			},
			reread: () => {
				throw new Error("nothing to read");
			},
		});
		expect(applied).toBe(1);
	});
});
