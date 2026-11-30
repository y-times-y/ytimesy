import { expect, it, vi } from "vitest";
import { createWritePressure } from "./write-pressure";

const MB = 1024 * 1024;

function harness(budgetMb = 12) {
	let clock = 1_000_000;
	let counter = 0;
	const reads = vi.fn(async () => counter);
	const alerts: unknown[] = [];
	const logs: [string, Record<string, unknown>][] = [];
	const pressure = createWritePressure({
		readCounter: reads,
		now: () => clock,
		budget: () => budgetMb * MB,
		alert: async (alert) => {
			alerts.push(alert);
		},
		log: (message, fields) => logs.push([message, fields]),
	});
	return {
		pressure,
		reads,
		alerts,
		logs,
		/** Time moves on `seconds` and the database wrote `megabytes` of log meanwhile. */
		async tick(seconds: number, megabytes: number) {
			clock += seconds * 1000;
			counter += megabytes * MB;
			await pressure.sampleIfDue();
		},
	};
}

it("slows nothing until it has two readings, and nothing while writes stay within the budget", async () => {
	const h = harness();
	expect(h.pressure.factor()).toBe(1);
	await h.tick(0, 0); // the first reading: a baseline
	expect(h.pressure.factor()).toBe(1);
	for (let i = 0; i < 6; i++) await h.tick(30, 3); // 6 MB a minute
	expect(h.pressure.factor()).toBe(1);
	expect(h.alerts).toEqual([]);
});

it("reads the counter at most every 30 seconds, however often it is asked", async () => {
	const h = harness();
	await h.tick(0, 0);
	await h.pressure.sampleIfDue();
	await h.pressure.sampleIfDue();
	expect(h.reads).toHaveBeenCalledTimes(1);
	await h.tick(29, 1);
	expect(h.reads).toHaveBeenCalledTimes(1);
	await h.tick(2, 1);
	expect(h.reads).toHaveBeenCalledTimes(2);
});

it("slows every writer when the log rate passes the budget, in steps, and eases when it falls", async () => {
	const h = harness(12);
	await h.tick(0, 0);
	for (let i = 0; i < 4; i++) await h.tick(30, 20); // 40 MB a minute: over 3x the budget
	expect(h.pressure.factor()).toBeGreaterThanOrEqual(5);
	for (let i = 0; i < 8; i++) await h.tick(30, 60); // 120 MB a minute: far over
	expect(h.pressure.factor()).toBe(15);
	for (let i = 0; i < 10; i++) await h.tick(30, 0.5); // quiet again
	expect(h.pressure.factor()).toBe(1);
});

it("never lets a failed reading fail the write, and distrusts a reading older than five minutes", async () => {
	const h = harness(12);
	await h.tick(0, 0);
	for (let i = 0; i < 4; i++) await h.tick(30, 30);
	expect(h.pressure.factor()).toBeGreaterThan(1);
	// The database stops answering: every reading fails, none of them throws.
	h.reads.mockRejectedValue(new Error("database down"));
	await expect(h.tick(30, 30)).resolves.toBeUndefined();
	expect(h.pressure.factor()).toBeGreaterThan(1); // still a recent reading
	for (let i = 0; i < 11; i++) await h.tick(30, 30);
	expect(h.pressure.factor()).toBe(1); // over five minutes old: no longer believed
});

it("tells the owner once an hour when the pressure lasts, and logs each change of step", async () => {
	const h = harness(12);
	await h.tick(0, 0);
	for (let i = 0; i < 12; i++) await h.tick(30, 30); // 60 MB a minute for six minutes
	expect(h.alerts).toHaveLength(1);
	expect(h.alerts[0]).toMatchObject({ kind: "write-pressure" });
	expect(h.logs.some(([message]) => message === "db.write_pressure")).toBe(
		true,
	);
});
