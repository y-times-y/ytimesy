import { describe, expect, it, vi } from "vitest";
import { cronTickId, startMinuteCron } from "./cron";

describe("separate minute ticks", () => {
	it("keeps the original tick id for the origin's cron and gives a named tick its own", () => {
		// The default must not move: the main cron's claim rows are keyed by it.
		expect(cronTickId(29_000_000)).toBe(cronTickId(29_000_000, "cron-tick"));
		const named = cronTickId(29_000_000, "host-scaling");
		expect(named).not.toBe(cronTickId(29_000_000));
		expect(named).toBe(cronTickId(29_000_000, "host-scaling"));
		expect(cronTickId(29_000_001, "host-scaling")).not.toBe(named);
		expect(named).toMatch(
			/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/,
		);
	});

	it("runs its own work once per minute on the node that wins its own claim, whatever the other cron did", async () => {
		const claimed = new Set<string>();
		const claim = (name: string) => async (minute: number) => {
			const key = `${name}:${minute}`;
			if (claimed.has(key)) return false;
			claimed.add(key);
			return true;
		};
		const mainRun = vi.fn(async () => {});
		const scalingRun = vi.fn(async () => {});
		let at = 100 * 60_000;
		const main = startMinuteCron({
			run: mainRun,
			claim: claim("main"),
			now: () => at,
			intervalMs: 3_600_000,
		});
		const scaling = startMinuteCron({
			run: scalingRun,
			claim: claim("host-scaling"),
			now: () => at,
			intervalMs: 3_600_000,
		});
		await main.tick();
		await scaling.tick();
		// Another node's loop for the same minute loses both claims.
		const otherScaling = startMinuteCron({
			run: vi.fn(async () => {}),
			claim: claim("host-scaling"),
			now: () => at,
			intervalMs: 3_600_000,
		});
		await otherScaling.tick();
		expect(mainRun).toHaveBeenCalledTimes(1);
		expect(scalingRun).toHaveBeenCalledTimes(1);
		at += 60_000;
		await scaling.tick();
		expect(scalingRun).toHaveBeenCalledTimes(2);
		await Promise.all([main.stop(), scaling.stop(), otherScaling.stop()]);
	});
});
