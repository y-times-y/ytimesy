import { expect, it } from "vitest";
import {
	HEAP_SAMPLE_MS,
	heapMegabytes,
	lostRunReport,
	nextHeapRecord,
} from "./heap-watch";

it("reads Chrome's heap size in megabytes, nothing elsewhere", () => {
	expect(heapMegabytes({ memory: { usedJSHeapSize: 52_428_800 } })).toBe(50);
	expect(heapMegabytes({})).toBeNull();
	expect(heapMegabytes({ memory: { usedJSHeapSize: Number.NaN } })).toBeNull();
});

it("a run that never exited cleanly is reported with its last heap and age", () => {
	const record = nextHeapRecord(null, { heapMB: 812, at: 1_000_000 });
	expect(lostRunReport(record, 1_000_000 + 5 * HEAP_SAMPLE_MS)).toEqual({
		kind: "renderer-lost",
		heapMB: 812,
		lastSeenMsAgo: 5 * HEAP_SAMPLE_MS,
	});
});

it("a clean exit, or no earlier run, reports nothing", () => {
	const clean = { ...nextHeapRecord(null, { heapMB: 30, at: 1 }), clean: true };
	expect(lostRunReport(clean, 99)).toBeNull();
	expect(lostRunReport(null, 99)).toBeNull();
	expect(lostRunReport("garbage", 99)).toBeNull();
});

it("keeps the largest heap this run reached", () => {
	const first = nextHeapRecord(null, { heapMB: 100, at: 1 });
	const second = nextHeapRecord(first, { heapMB: 60, at: 2 });
	expect(second.peakMB).toBe(100);
	expect(second.heapMB).toBe(60);
});
