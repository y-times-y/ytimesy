import { describe, expect, it } from "vitest";
import { SessionItemId } from "./ids";
import { reconcileOpenView } from "./open-view-reconcile";
import {
	type SessionItem,
	type SessionTurnStatus,
	viewIsBehind,
} from "./session-item";

const item = (id: string): SessionItem => ({
	kind: "agentMessage",
	id: SessionItemId(id),
	text: id,
});
const queued = (id: string): SessionItem => ({
	kind: "userMessage",
	id: SessionItemId(id),
	text: id,
	queued: true,
});

describe("viewIsBehind: an older view never replaces a newer state", () => {
	const current = [item("a0"), item("a1"), item("a2")];
	it("a view whose newest item the page already passed is behind", () => {
		expect(viewIsBehind(current, [item("a0"), item("a1")], [])).toBe(true);
		expect(viewIsBehind(current, [item("a1")], [])).toBe(true);
	});
	it("the same tail, a newer tail, or nothing known is not behind", () => {
		expect(viewIsBehind(current, [item("a1"), item("a2")], [])).toBe(false);
		expect(viewIsBehind(current, [...current, item("a3")], [])).toBe(false);
		expect(viewIsBehind(current, [], [])).toBe(false);
		expect(viewIsBehind([], [item("a0")], [])).toBe(false);
	});
	it("an item the page never had is not behind (a new transcript, a rewrite)", () => {
		expect(viewIsBehind(current, [item("x1")], [])).toBe(false);
	});
	it("waiting messages (listed last) and the page's own unconfirmed sends do not count", () => {
		expect(
			viewIsBehind(
				[item("a0"), item("a1"), queued("q1")],
				[item("a0"), item("a1")],
				[],
			),
		).toBe(false);
		const sends = [{ id: "m1", text: "m1", sentAt: 1 }];
		expect(
			viewIsBehind(
				[
					item("a0"),
					{ kind: "userMessage", id: SessionItemId("m1"), text: "m1" },
				],
				[item("a0")],
				sends,
			),
		).toBe(false);
	});
});

describe("reconcileOpenView ignores a view older than the last applied state", () => {
	type View = {
		agentSessionId: string;
		items: readonly SessionItem[];
		hasOlderItems: boolean;
		turnStatus: SessionTurnStatus;
	};
	const view = (turnStatus: SessionTurnStatus, ...ids: string[]): View => ({
		agentSessionId: "c",
		items: ids.map(item),
		hasOlderItems: false,
		turnStatus,
	});
	it("a running view from before the turn settled does not flip a settled chat back", () => {
		const settled = view("completed", "a0", "a1", "a2");
		const older = view("running", "a0", "a1");
		const next = reconcileOpenView({
			current: settled,
			received: older,
			progressFresh: false,
			stopRequested: false,
		});
		expect(next).toBeNull();
	});
	it("a newer view still applies", () => {
		const current = view("running", "a0", "a1");
		const newer = view("completed", "a0", "a1", "a2");
		expect(
			reconcileOpenView({
				current,
				received: newer,
				progressFresh: false,
				stopRequested: false,
			}),
		).toBe(newer);
	});
});
