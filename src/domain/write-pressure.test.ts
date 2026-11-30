import { describe, expect, it } from "vitest";
import {
	DEFAULT_WAL_BUDGET_MB_PER_MIN,
	nextWritePressure,
	pressureFactor,
	type WritePressureState,
	walBudgetBytesPerMinute,
} from "./write-pressure";

const MB = 1024 * 1024;
const budget = 12 * MB;

describe("pressureFactor", () => {
	it("leaves writes alone under the budget and slows them in steps above it", () => {
		expect(pressureFactor(0, budget)).toBe(1);
		expect(pressureFactor(11.9 * MB, budget)).toBe(1);
		expect(pressureFactor(12 * MB, budget)).toBe(2);
		expect(pressureFactor(23 * MB, budget)).toBe(2);
		expect(pressureFactor(24 * MB, budget)).toBe(5);
		expect(pressureFactor(47 * MB, budget)).toBe(5);
		expect(pressureFactor(48 * MB, budget)).toBe(15);
		expect(pressureFactor(5000 * MB, budget)).toBe(15);
	});

	it("never slows writes on a nonsense budget or rate", () => {
		expect(pressureFactor(Number.NaN, budget)).toBe(1);
		expect(pressureFactor(100 * MB, 0)).toBe(1);
		expect(pressureFactor(100 * MB, Number.NaN)).toBe(1);
	});
});

describe("walBudgetBytesPerMinute", () => {
	it("is 12 MB a minute unless the environment sets a sane number", () => {
		expect(DEFAULT_WAL_BUDGET_MB_PER_MIN).toBe(12);
		expect(walBudgetBytesPerMinute({})).toBe(12 * MB);
		expect(
			walBudgetBytesPerMinute({ YTIMESY_WAL_BUDGET_MB_PER_MIN: "30" }),
		).toBe(30 * MB);
		for (const bad of ["", "0", "-5", "abc", "0.1", "100000"])
			expect(
				walBudgetBytesPerMinute({ YTIMESY_WAL_BUDGET_MB_PER_MIN: bad }),
			).toBe(12 * MB);
	});
});

describe("nextWritePressure", () => {
	const at = (s: number) => 1_000_000 + s * 1000;
	const first: WritePressureState = { walBytes: 0, at: at(0), perMinute: 0 };

	it("turns the counter's growth into a smoothed rate per minute", () => {
		const second = nextWritePressure(
			first,
			{ walBytes: 60 * MB, at: at(60) },
			0.5,
		);
		expect(second.perMinute).toBeCloseTo(30 * MB, -3);
		const third = nextWritePressure(
			second,
			{ walBytes: 120 * MB, at: at(120) },
			0.5,
		);
		expect(third.perMinute).toBeCloseTo(45 * MB, -3);
		expect(third.walBytes).toBe(120 * MB);
		expect(third.at).toBe(at(120));
	});

	it("falls back toward zero when writes stop", () => {
		let state: WritePressureState = {
			walBytes: 500 * MB,
			at: at(0),
			perMinute: 60 * MB,
		};
		for (let i = 1; i <= 8; i++)
			state = nextWritePressure(
				state,
				{ walBytes: 500 * MB, at: at(i * 30) },
				0.5,
			);
		expect(state.perMinute).toBeLessThan(1 * MB);
	});

	it("ignores a counter that went backwards (stats reset) and a sample that is too close", () => {
		const state: WritePressureState = {
			walBytes: 900 * MB,
			at: at(0),
			perMinute: 20 * MB,
		};
		const reset = nextWritePressure(
			state,
			{ walBytes: 5 * MB, at: at(30) },
			0.5,
		);
		expect(reset.perMinute).toBe(20 * MB);
		expect(reset.walBytes).toBe(5 * MB);
		const close = nextWritePressure(
			state,
			{ walBytes: 950 * MB, at: at(0.5) },
			0.5,
		);
		expect(close).toEqual(state);
	});
});
