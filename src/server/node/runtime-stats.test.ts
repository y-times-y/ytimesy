import { describe, expect, it, vi } from "vitest";
import {
	runtimeLabel,
	cpuPercent,
	cpuSnapshot,
	poolStats,
	runtimeStatsTick,
	SLOW_REQUEST_MS,
	slowRequest,
} from "./runtime-stats";

const pool = (
	over: Partial<{
		totalCount: number;
		idleCount: number;
		waitingCount: number;
		max: number;
	}> = {},
) => ({
	totalCount: 2,
	idleCount: 0,
	waitingCount: 0,
	options: { max: 2 },
	...over,
});

describe("runtime stats", () => {
	it("reports what a pool is using and who is waiting for it", () => {
		expect(
			poolStats(pool({ totalCount: 2, idleCount: 0, waitingCount: 7 })),
		).toEqual({
			max: 2,
			total: 2,
			idle: 0,
			inUse: 2,
			waiting: 7,
		});
		expect(
			poolStats(pool({ totalCount: 3, idleCount: 3, max: 6 } as never)).inUse,
		).toBe(0);
	});

	it("speaks up when callers wait, the pool is full, or the event loop lags, and otherwise only now and then", () => {
		const quiet = {
			pool: poolStats(pool({ totalCount: 1, idleCount: 1 })),
			loopP99Ms: 3,
			loopMaxMs: 9,
			cpuPct: 10,
			loopUtilPct: 12,
		};
		const log = vi.fn();
		runtimeStatsTick("web", quiet, 1, log);
		expect(log).not.toHaveBeenCalled();
		// A heartbeat every 12th tick so a silent process is still visibly alive.
		runtimeStatsTick("web", quiet, 12, log);
		expect(log).toHaveBeenCalledTimes(1);
		const waiting = { ...quiet, pool: poolStats(pool({ waitingCount: 4 })) };
		runtimeStatsTick("web", waiting, 2, log);
		const full = {
			...quiet,
			pool: poolStats(pool({ totalCount: 2, idleCount: 0 })),
		};
		runtimeStatsTick("edge", full, 3, log);
		const lag = { ...quiet, loopP99Ms: 250 };
		runtimeStatsTick("web", lag, 4, log);
		expect(log).toHaveBeenCalledTimes(4);
		expect(log.mock.calls[1]?.[0]).toBe("runtime stats");
		expect(log.mock.calls[1]?.[1]).toMatchObject({
			label: "web",
			waiting: 4,
			max: 2,
			loopP99Ms: 3,
		});
	});

	it("flags only a response that took long to start, with the path but never the query", () => {
		expect(slowRequest("GET", "/api/x", 200, SLOW_REQUEST_MS - 1)).toBeNull();
		expect(slowRequest("GET", "/api/x", 200, SLOW_REQUEST_MS)).toEqual({
			method: "GET",
			path: "/api/x",
			status: 200,
			ms: SLOW_REQUEST_MS,
		});
	});
});

describe("runtime stats: a busy process says so", () => {
	it("speaks up when the process uses most of a core or its event loop is mostly busy", () => {
		const base = {
			pool: poolStats({
				totalCount: 1,
				idleCount: 1,
				waitingCount: 0,
				options: { max: 2 },
			}),
			loopP99Ms: 3,
			loopMaxMs: 9,
		};
		const log = vi.fn();
		runtimeStatsTick("web", { ...base, cpuPct: 20, loopUtilPct: 30 }, 1, log);
		expect(log).not.toHaveBeenCalled();
		runtimeStatsTick("web", { ...base, cpuPct: 85, loopUtilPct: 30 }, 2, log);
		runtimeStatsTick("web", { ...base, cpuPct: 20, loopUtilPct: 90 }, 3, log);
		expect(log).toHaveBeenCalledTimes(2);
		expect(log.mock.calls[0]?.[1]).toMatchObject({
			label: "web",
			cpuPct: 85,
			loopUtilPct: 30,
		});
	});

	it("labels a worker's stats with its slot so lines say which process spoke", () => {
		expect(runtimeLabel("/opt/x/index.mjs")).toBe("index.mjs");
		expect(runtimeLabel("/opt/x/index.mjs", "")).toBe("index.mjs");
		expect(runtimeLabel("/opt/x/index.mjs", "2")).toBe("index.mjs#w2");
	});

	it("measures cpu and loop utilization between two ticks", () => {
		const first = cpuSnapshot(0, { user: 0, system: 0 });
		// 2 s of wall time, 1.5 s of cpu: 75 percent of one core.
		const next = cpuSnapshot(2000, { user: 1_000_000, system: 500_000 });
		expect(cpuPercent(first, next)).toBe(75);
		expect(cpuPercent(first, first)).toBe(0);
	});
});
