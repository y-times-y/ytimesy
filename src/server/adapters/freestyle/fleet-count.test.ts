import { describe, expect, it, vi } from "vitest";
import {
	backgroundJob,
	EVERY_MINUTE_MAINTENANCE,
} from "#/domain/background-job";
import { countActiveVms, observeFleetRunningCount } from "./fleet-costs";
import { freshestCount } from "./storage-guard";

function client(byState: Record<string, number>) {
	const list = vi.fn(async ({ state }: { state: string }) => ({
		vms: Array.from({ length: byState[state] ?? 0 }, (_, i) => ({
			id: `${state}-${i}`,
		})),
		totalCount: 500,
	}));
	return { list, freestyle: { vms: { list } } as never };
}

describe("fleet-count job", () => {
	it("counts starting, running and pausing with three light lists", async () => {
		const { list, freestyle } = client({
			starting: 2,
			running: 30,
			pausing: 1,
		});
		expect(await countActiveVms(freestyle)).toBe(33);
		expect(list).toHaveBeenCalledTimes(3);
	});

	it("is a fresh read every time: never an increment, never negative", async () => {
		const writes: number[] = [];
		const write = async (n: number) => void writes.push(n);
		await observeFleetRunningCount(client({ running: 38 }).freestyle, write);
		// Freestyle suspended idle machines on its own: the next read is lower.
		await observeFleetRunningCount(client({ running: 12 }).freestyle, write);
		await observeFleetRunningCount(client({}).freestyle, write);
		expect(writes).toEqual([38, 12, 0]);
	});

	it("writes nothing when the provider read fails or is cut short", async () => {
		const write = vi.fn(async () => {});
		const failing = {
			vms: {
				list: async () => {
					throw new Error("429");
				},
			},
		} as never;
		await expect(observeFleetRunningCount(failing, write)).rejects.toThrow();
		await expect(
			observeFleetRunningCount(client({ running: 100 }).freestyle, write),
		).rejects.toThrow("could not be completed");
		expect(write).not.toHaveBeenCalled();
	});
});

describe("fleet-count cadence", () => {
	it("is scheduled on every minute tick; the heavy job is not", () => {
		expect(EVERY_MINUTE_MAINTENANCE).toContain("fleet-count");
		expect(EVERY_MINUTE_MAINTENANCE).not.toContain("infrastructure");
	});
	it("is a valid maintenance job", () => {
		expect(
			backgroundJob.parse({
				id: crypto.randomUUID(),
				kind: "maintenance",
				action: "fleet-count",
			}),
		).toMatchObject({ action: "fleet-count" });
	});
});

describe("freshestCount", () => {
	const full = new Date("2026-12-04T12:00:00Z");
	const later = new Date("2026-12-04T12:02:00Z");
	it("uses the light count when it is newer than the full observation", () => {
		expect(
			freshestCount({ at: full, running: "20", light: "35", light_at: later }),
		).toEqual({ platformRunning: 35, platformRunningAt: later });
	});
	it("reconciles drift: a newer full observation wins over an older light count", () => {
		expect(
			freshestCount({ at: later, running: "22", light: "35", light_at: full }),
		).toEqual({ platformRunning: 22, platformRunningAt: later });
	});
	it("uses the full count when there is no light count", () => {
		expect(freshestCount({ at: full, running: "20" })).toEqual({
			platformRunning: 20,
			platformRunningAt: full,
		});
	});
});
