import { describe, expect, it } from "vitest";
import { chatWakeQueueText } from "./chat-wake";
import {
	type HelperWake,
	helperMayWake,
	helperWaitingText,
	helperWaitsFor,
	restedMs,
} from "./helper-wait";
import type { SessionItem } from "./session-item";

const wake = (extra: Partial<HelperWake> = {}): HelperWake => ({
	id: "w1",
	reason: "the CI run",
	repeats: false,
	active: true,
	fires: 0,
	unread: false,
	...extra,
});
const told = (id: string, fire: number, queued = false) =>
	({
		kind: "userMessage",
		id: `m-${id}-${fire}`,
		text: chatWakeQueueText(id, fire, "Your wake fired: ..."),
		...(queued ? { queued: true } : {}),
	}) as unknown as SessionItem;
const command = (extra: Record<string, unknown> = {}) =>
	({
		kind: "dynamicToolCall",
		id: "c",
		background: {
			id: "c1",
			label: "the tests",
			startedAt: 1_000,
			wake: true,
			...extra,
		},
	}) as unknown as SessionItem;
const waits = (
	wakes: readonly HelperWake[],
	items: readonly SessionItem[] = [],
	toldToStop = false,
) =>
	helperWaitsFor({
		wakes,
		items,
		toldToStop,
		now: 2_000,
		commandMaxSeconds: 60,
	});

describe("whether a helper whose turn ended still waits", () => {
	it("waits for an active wake and for a command it asked to be woken by", () => {
		expect(waits([wake()], [command()])).toEqual(["the CI run", "the tests"]);
	});
	it("does not wait for a command nobody asked to be woken by, or one that ended", () => {
		expect(waits([], [command({ wake: undefined })])).toEqual([]);
		expect(waits([], [command({ exitCode: 0 })])).toEqual([]);
	});
	it("does not wait for a wake that this very turn was", () => {
		// The turn can end before the delivery wrote down that it was sent.
		expect(waits([wake()], [told("w1", 1)])).toEqual([]);
		expect(waits([wake({ active: false, fires: 1 })], [told("w1", 1)])).toEqual(
			[],
		);
	});
	it("waits on while a wake that fired has not been read", () => {
		const fired = wake({ active: false, fires: 1 });
		expect(waits([{ ...fired, unread: true }])).toEqual(["the CI run"]);
		// Read in the middle of a turn: the transcript need not show it.
		expect(waits([fired])).toEqual([]);
		expect(waits([wake()], [told("w1", 1, true)])).toEqual(["the CI run"]);
		expect(waits([wake()], [told("w1", 10)])).toEqual(["the CI run"]);
	});
	it("waits on for a repeating wake after each turn, until it ends", () => {
		const items = [told("w1", 1)];
		expect(waits([wake({ repeats: true, fires: 1 })], items)).toHaveLength(1);
		expect(
			waits([wake({ repeats: true, fires: 1, active: false })], items),
		).toEqual([]);
	});
	it("waits for nothing once it was told to stop", () => {
		expect(waits([wake()], [command()], true)).toEqual([]);
	});
});

it("lets every helper wake itself but a checker, which answers now, and a writer kept in its lead's checkout", () => {
	expect(helperMayWake({ agentRole: "researcher" })).toBe(true);
	expect(helperMayWake({ agentRole: "writer" })).toBe(true);
	expect(helperMayWake({ agentRole: "checker" })).toBe(false);
	expect(
		helperMayWake({
			agentRole: "writer",
			agentBudget: { sidekick: {} } as never,
		}),
	).toBe(false);
	expect(helperMayWake({ agentRole: null })).toBe(false);
});

it("tells the lead in a sentence what is waited for", () => {
	expect(helperWaitingText(["the CI run"])).toBe("Waiting for the CI run");
	expect(helperWaitingText(["a", "b", "c"])).toBe("Waiting for a, b and c");
});

it("counts the time between turns as rest, never a running turn or a message read inside one", () => {
	const turn = (startedAt: number, completedAt?: number) =>
		({
			kind: "userMessage",
			id: `t${startedAt}`,
			text: "x",
			timing: { startedAt, ...(completedAt ? { completedAt } : {}) },
		}) as unknown as SessionItem;
	expect(restedMs([turn(0, 100), turn(1_000, 1_200), turn(5_000)])).toBe(
		900 + 3_800,
	);
	// A message read in the middle of a turn ends with it.
	expect(restedMs([turn(0, 100), turn(50, 100), turn(300)])).toBe(200);
	expect(restedMs([turn(0), turn(500)])).toBe(0);
});
