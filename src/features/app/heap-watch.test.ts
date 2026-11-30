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
	expect(lostRunReport(record, 1_000_000 + 5 * HEAP_SAMPLE_MS)).toMatchObject({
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

import { isLostRun } from "./heap-watch";

it("reports the forensic numbers of a lost run and nothing else", () => {
	const record = {
		...nextHeapRecord(null, { heapMB: 700, at: 10 }),
		limitMB: 4096,
		route: "/chat/:id",
		domNodes: 90_000,
		rows: 1200,
		sockets: 2,
		secret: "no",
	};
	const report = lostRunReport(record, 40);
	expect(report).toMatchObject({
		kind: "renderer-lost",
		limitMB: 4096,
		domNodes: 90_000,
		rows: 1200,
		sockets: 2,
		route: "/chat/:id",
		lastSeenMsAgo: 30,
	});
	expect(JSON.stringify(report)).not.toContain("secret");
});

it("another tab's record counts only when stale and visible", () => {
	const live = nextHeapRecord(null, { heapMB: 5, at: 1_000 });
	expect(isLostRun(live, false, 1_000 + 10_000)).toBe(false);
	expect(isLostRun(live, false, 1_000 + 200_000)).toBe(true);
	expect(isLostRun({ ...live, hidden: true }, false, 1_000 + 9e8)).toBe(false);
	expect(isLostRun(live, true, 1_001)).toBe(true);
	expect(isLostRun({ ...live, clean: true }, true, 1_001)).toBe(false);
});

it("a tab that was hidden within its first seconds is not a lost run", () => {
	const brief = {
		...nextHeapRecord(null, { heapMB: 10, at: 1 }),
		hidden: true,
		uptimeS: 0,
	};
	expect(isLostRun(brief, true, 2)).toBe(false);
	expect(isLostRun({ ...brief, uptimeS: 600 }, true, 2)).toBe(true);
});

it("reports running animations and device memory", () => {
	const record = {
		...nextHeapRecord(null, { heapMB: 10, at: 1 }),
		animations: 227,
		deviceMemoryGB: 8,
	};
	expect(lostRunReport(record, 2)).toMatchObject({
		animations: 227,
		deviceMemoryGB: 8,
	});
});

it("reports the machine class and the last actions, as numbers, short text and flags", () => {
	const record = {
		...nextHeapRecord(null, { heapMB: 10, at: 1 }),
		dpr: 2,
		windowW: 1440,
		cores: 8,
		gpu: "ANGLE (Apple, Apple M2)",
		chrome: "131",
		platform: "MacIntel",
		recent: "pointerdown:button:3s route:/thread/:id:2s",
		foreground: true,
		lite: false,
	};
	expect(lostRunReport(record, 2)).toMatchObject({
		dpr: 2,
		windowW: 1440,
		cores: 8,
		gpu: "ANGLE (Apple, Apple M2)",
		chrome: "131",
		recent: "pointerdown:button:3s route:/thread/:id:2s",
		foreground: true,
		lite: false,
	});
});

import { openSocketCounter } from "./heap-watch";

it("counts sockets without changing what a socket is (noVNC reads its prototype)", () => {
	class FakeSocket {
		listeners: (() => void)[] = [];
		send() {}
		addEventListener(_: string, listener: () => void) {
			this.listeners.push(listener);
		}
	}
	const target = { WebSocket: FakeSocket as unknown as typeof WebSocket };
	const count = openSocketCounter(target);
	const socket = new target.WebSocket("wss://x");
	expect(Object.getPrototypeOf(socket)).toBe(FakeSocket.prototype);
	expect(Object.getOwnPropertyNames(Object.getPrototypeOf(socket))).toContain(
		"send",
	);
	expect(count()).toBe(1);
	(socket as unknown as FakeSocket).listeners[0]?.();
	expect(count()).toBe(0);
});
