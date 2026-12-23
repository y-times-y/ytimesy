import { describe, expect, it } from "vitest";
import {
	childTaskEventQueueText,
	childTaskPublicItems,
	INTERNAL_EVENT_PREFIX,
} from "./child-task-activity";
import { SessionItemId } from "./ids";
import type { SessionItem } from "./session-item";
import {
	HELD_DELIVERY_POLL_MS,
	LIVE_COMPUTER_POLL_MS,
	LIVE_STREAM_RECONCILE_MS,
	progressIsFresh,
	progressMatchesTurn,
	progressRevivesStoppedTurn,
	progressStreamWanted,
	SEND_TIMEOUT_MESSAGE,
	sessionReadInterval,
	withinTimeout,
} from "./session-progress";

it("treats a missing progress mark as no live stream", () => {
	expect(progressIsFresh(null, "s", 1000)).toBe(false);
});

it("only protects fresh updates belonging to the same session", () => {
	const mark = { sessionId: "s", receivedAt: 1000 };
	expect(progressIsFresh(mark, "s", 2000)).toBe(true);
	expect(progressIsFresh(mark, "other", 2000)).toBe(false);
	expect(progressIsFresh(mark, "s", 21000)).toBe(false);
});

const user = {
	kind: "userMessage" as const,
	id: SessionItemId("u"),
	text: "hello",
};
it("rejects a previous turn even when the user repeats the same prompt", () => {
	// Two sends of the same words are two messages, each with its own id.
	const again = { ...user, id: SessionItemId("u-again") };
	expect(progressMatchesTurn([user, again], [user])).toBe(false);
	expect(progressMatchesTurn([user], [user])).toBe(true);
});

it("accepts a server-started wake-up turn after the open chat's last message", () => {
	const wake = {
		kind: "userMessage" as const,
		id: SessionItemId("wake"),
		text: "\u2063ytimesy-child-event:e1",
	};
	expect(progressMatchesTurn([user], [user, wake])).toBe(true);
	// A snapshot from before the open chat's own send still never erases it.
	const sent = { ...user, id: SessionItemId("sent"), text: "next" };
	expect(progressMatchesTurn([user, sent], [user, wake])).toBe(false);
});

describe("progressStreamWanted", () => {
	it("listens while the turn runs, helpers work, or a wake-up may follow", () => {
		const idle = {
			turnRunning: false,
			helpersWorking: false,
			watchingForWake: false,
			projectId: "3f0c5f0e-6a1b-4f7e-9f52-0d1b6f1c2a11",
		};
		expect(progressStreamWanted(idle)).toBe(false);
		expect(progressStreamWanted({ ...idle, turnRunning: true })).toBe(true);
		expect(progressStreamWanted({ ...idle, helpersWorking: true })).toBe(true);
		expect(progressStreamWanted({ ...idle, watchingForWake: true })).toBe(true);
	});
	it("never listens for a project that is only a folder on a computer: the server has no such stream", () => {
		expect(
			progressStreamWanted({
				turnRunning: true,
				helpersWorking: true,
				watchingForWake: true,
				openingPullRequest: true,
				projectId: "local-3653318d386c5c6a",
			}),
		).toBe(false);
	});
});

describe("progressRevivesStoppedTurn", () => {
	it("ignores a stale running snapshot of a stopped turn, not a wake-up after it", () => {
		const wake = {
			kind: "userMessage" as const,
			id: SessionItemId("wake"),
			text: "\u2063ytimesy-child-event:e1",
		};
		const input = {
			stopRequested: true,
			current: [user],
			next: [user],
			nextStatus: "running" as const,
		};
		expect(progressRevivesStoppedTurn(input)).toBe(true);
		expect(progressRevivesStoppedTurn({ ...input, nextStatus: "idle" })).toBe(
			false,
		);
		expect(progressRevivesStoppedTurn({ ...input, next: [user, wake] })).toBe(
			false,
		);
		expect(progressRevivesStoppedTurn({ ...input, stopRequested: false })).toBe(
			false,
		);
	});
	it("lets a wake-up turn through as the browser gets it (a silent start)", () => {
		const next = childTaskPublicItems([
			user,
			{
				kind: "userMessage",
				id: SessionItemId("wake"),
				text: childTaskEventQueueText("e1"),
				timing: { startedAt: 1 },
			},
		]);
		expect(
			next.some((item) => item.kind === "userMessage" && item.id === "wake"),
		).toBe(false);
		expect(
			progressRevivesStoppedTurn({
				stopRequested: true,
				current: [user],
				next,
				nextStatus: "running",
			}),
		).toBe(false);
	});
});

describe("sessionReadInterval", () => {
	it("reads an idle chat while its held message is being delivered, and only then", () => {
		expect(
			sessionReadInterval({
				polling: false,
				streamOpen: false,
				pollMs: 700,
				awaitingHeldDelivery: true,
			}),
		).toBe(HELD_DELIVERY_POLL_MS);
		expect(
			sessionReadInterval({
				polling: false,
				streamOpen: false,
				pollMs: 700,
				awaitingHeldDelivery: false,
			}),
		).toBe(false);
		// Its turn runs: the running chat's own reads take over.
		expect(
			sessionReadInterval({
				polling: true,
				streamOpen: true,
				pollMs: 700,
				awaitingHeldDelivery: true,
			}),
		).toBe(LIVE_STREAM_RECONCILE_MS);
	});

	it("reads a chat on a computer every second and a half while a message or turn is live there, whatever a stream says, and never idle", () => {
		for (const streamOpen of [true, false])
			for (const polling of [true, false])
				expect(
					sessionReadInterval({
						polling,
						streamOpen,
						pollMs: 2_000,
						liveBusy: true,
					}),
				).toBe(LIVE_COMPUTER_POLL_MS);
		expect(LIVE_COMPUTER_POLL_MS).toBeLessThanOrEqual(2_000);
		expect(
			sessionReadInterval({
				polling: false,
				streamOpen: false,
				pollMs: 2_000,
				liveBusy: false,
			}),
		).toBe(false);
	});

	it("re-reads a streaming chat at most every 5 minutes (Worker request budget)", () => {
		expect(LIVE_STREAM_RECONCILE_MS).toBeGreaterThanOrEqual(5 * 60_000);
	});

	it("polls a running chat quickly only while no progress stream is open", () => {
		expect(
			sessionReadInterval({ polling: true, streamOpen: false, pollMs: 700 }),
		).toBe(700);
		expect(
			sessionReadInterval({ polling: true, streamOpen: true, pollMs: 700 }),
		).toBe(LIVE_STREAM_RECONCILE_MS);
		expect(
			sessionReadInterval({ polling: false, streamOpen: false, pollMs: 700 }),
		).toBe(false);
	});
});

describe("withinTimeout", () => {
	it("passes a settled result through and reports one that hangs", async () => {
		expect(await withinTimeout(Promise.resolve("sent"), 50, "slow")).toBe(
			"sent",
		);
		await expect(
			withinTimeout(Promise.reject(new Error("refused")), 50, "slow"),
		).rejects.toThrow("refused");
		await expect(
			withinTimeout(new Promise(() => {}), 10, SEND_TIMEOUT_MESSAGE),
		).rejects.toThrow(SEND_TIMEOUT_MESSAGE);
	});
});

describe("progressMatchesTurn with a repeated message", () => {
	const person = (id: string, text: string): SessionItem => ({
		kind: "userMessage",
		id: SessionItemId(id),
		text,
	});
	const wakeStart = (id: string): SessionItem => ({
		kind: "userMessage",
		id: SessionItemId(id),
		text: `${INTERNAL_EVENT_PREFIX}y2:1\nSomething changed in this project's threads.`,
	});

	it("a snapshot lacking the newest 'yes' does not match, even with a wake message shifting the count", () => {
		const current = [person("p1", "yes"), person("p2", "yes")];
		const snapshot = [wakeStart("w1"), person("p1", "yes")];
		expect(progressMatchesTurn(current, snapshot)).toBe(false);
	});

	it("a snapshot holding both ids matches, and extra wake messages are fine", () => {
		const current = [person("p1", "yes"), person("p2", "yes")];
		const snapshot = [
			person("p1", "yes"),
			wakeStart("w1"),
			person("p2", "yes"),
		];
		expect(progressMatchesTurn(current, snapshot)).toBe(true);
	});
});
