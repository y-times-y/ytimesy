import { describe, expect, it } from "vitest";
import {
	BIGGEST_CHAT_ITEMS,
	CHAT_MIX,
	chatBytes,
	chatItemCount,
	dutyCycle,
	HEARTBEAT_MS,
	historyMessages,
	idleGapMs,
	itemKindAt,
	mulberry32,
	planTurn,
	progressIntervalMs,
	turnDurationMs,
	userChatSizes,
} from "./workload";

describe("workload shape", () => {
	it("is repeatable from its seed", () => {
		const a = userChatSizes(mulberry32(7), 50, 1);
		const b = userChatSizes(mulberry32(7), 50, 1);
		expect(a).toEqual(b);
		expect(userChatSizes(mulberry32(8), 50, 1)).not.toEqual(a);
	});

	it("sizes chats like production: most 100 to 2,000 items, a few of 7,000", () => {
		const sizes = userChatSizes(mulberry32(1), 4_000, 1);
		const ordinary = sizes.filter((n) => n >= 100 && n <= 2_000).length;
		const biggest = sizes.filter((n) => n === BIGGEST_CHAT_ITEMS).length;
		expect(ordinary / sizes.length).toBeGreaterThan(CHAT_MIX.ordinary - 0.04);
		expect(ordinary / sizes.length).toBeLessThan(CHAT_MIX.ordinary + 0.04);
		expect(biggest / sizes.length).toBeGreaterThan(CHAT_MIX.biggest - 0.015);
		expect(biggest / sizes.length).toBeLessThan(CHAT_MIX.biggest + 0.015);
	});

	it("shrinks ordinary chats with the scale but never the biggest", () => {
		const sizes = Array.from({ length: 2_000 }, (_, n) =>
			chatItemCount(mulberry32(n + 1), 0.1),
		);
		expect(sizes.every((n) => n === BIGGEST_CHAT_ITEMS || n <= 400)).toBe(true);
		expect(sizes.some((n) => n === BIGGEST_CHAT_ITEMS)).toBe(true);
	});

	it("makes items about 2 KB and the biggest chat about 13 MB", () => {
		const bytes = chatBytes(BIGGEST_CHAT_ITEMS);
		expect(bytes / BIGGEST_CHAT_ITEMS).toBeGreaterThan(1_700);
		expect(bytes / BIGGEST_CHAT_ITEMS).toBeLessThan(2_300);
		expect(bytes).toBeGreaterThan(11 * 1024 * 1024);
		expect(bytes).toBeLessThan(15 * 1024 * 1024);
		const kinds = new Set(Array.from({ length: 50 }, (_, n) => itemKindAt(n)));
		expect(kinds).toEqual(
			new Set(["userMessage", "agentMessage", "dynamicToolCall", "canvas"]),
		);
	});

	it("derives the duty cycle from 26 turn-hours a day", () => {
		const average = dutyCycle({ turnHoursPerDay: 26, slots: 2, peak: 1 });
		expect(average).toBeCloseTo(26 / 24 / 2, 5);
		expect(dutyCycle({ turnHoursPerDay: 26, slots: 2, peak: 1.5 })).toBeCloseTo(
			0.8125,
			3,
		);
		expect(dutyCycle({ turnHoursPerDay: 26, slots: 1, peak: 2 })).toBe(1);
	});

	it("keeps a slot busy about its duty share of the time", () => {
		const rng = mulberry32(3);
		const duty = 0.5;
		let busy = 0;
		let idle = 0;
		for (let n = 0; n < 4_000; n++) {
			const turn = turnDurationMs(rng, 180_000);
			busy += turn;
			idle += idleGapMs(rng, turn, duty);
		}
		expect(busy / (busy + idle)).toBeGreaterThan(0.45);
		expect(busy / (busy + idle)).toBeLessThan(0.55);
		expect(idleGapMs(rng, 1_000, 1)).toBe(0);
	});

	it("plans a turn of model steps that adds up to its length", () => {
		const rng = mulberry32(5);
		for (let n = 0; n < 50; n++) {
			const plan = planTurn(rng, { medianMs: 180_000 });
			expect(plan.steps.length).toBeGreaterThanOrEqual(1);
			const total = plan.steps.reduce(
				(sum, step) => sum + step.streamMs + step.toolMs,
				0,
			);
			expect(Math.abs(total - plan.durationMs)).toBeLessThan(
				plan.steps.length * 2,
			);
			expect(plan.durationMs).toBeGreaterThanOrEqual(30_000);
			expect(plan.durationMs).toBeLessThanOrEqual(30 * 60_000);
		}
	});

	it("paces progress writes like the production writer", () => {
		const small = progressIntervalMs({
			snapshotBytes: 2_000,
			chatBytes: 200_000,
			writeMs: 5,
			tail: false,
		});
		expect(small).toBe(250);
		// A 13 MB chat written whole is written every 3.25 s; the tail ignores the chat.
		const whole = progressIntervalMs({
			snapshotBytes: 2_000,
			chatBytes: 13 * 1024 * 1024,
			writeMs: 5,
			tail: false,
		});
		expect(whole).toBeGreaterThan(3_000);
		expect(whole).toBeLessThanOrEqual(5_000);
		expect(
			progressIntervalMs({
				snapshotBytes: 2_000,
				chatBytes: 13 * 1024 * 1024,
				writeMs: 5,
				tail: true,
			}),
		).toBe(250);
		// A slow database widens the window (duty factor 20).
		expect(
			progressIntervalMs({
				snapshotBytes: 0,
				chatBytes: 0,
				writeMs: 100,
				tail: true,
			}),
		).toBe(2_000);
	});

	it("caps the model history at the measured 3.3 MB", () => {
		expect(historyMessages(100)).toBe(45);
		expect(historyMessages(7_000)).toBe(2_200);
		expect(HEARTBEAT_MS).toBe(20_000);
	});
});
