import { describe, expect, it } from "vitest";
import {
	asksBeforeStartingHere,
	LOW_MEMORY_QUIET_MS,
	type MemoryLoad,
	memoryParts,
	memorySize,
} from "./low-memory";

const GB = 1024 ** 3;
const load: MemoryLoad = {
	level: "warning",
	totalBytes: 16 * GB,
	usedBytes: 14.6 * GB,
	agents: { count: 4, bytes: 2 * GB },
	servers: { bytes: 3 * GB },
};

describe("a new chat on a computer low on memory", () => {
	it("asks only when the system says memory is low", () => {
		expect(asksBeforeStartingHere({ load: null, answered: null, now: 0 })).toBe(
			false,
		);
		expect(asksBeforeStartingHere({ load, answered: null, now: 0 })).toBe(true);
	});

	it("rests after Run here anyway, unless it gets worse", () => {
		const answered = { at: 0, level: "warning" } as const;
		expect(asksBeforeStartingHere({ load, answered, now: 1 })).toBe(false);
		expect(
			asksBeforeStartingHere({ load, answered, now: LOW_MEMORY_QUIET_MS }),
		).toBe(true);
		const worse = { ...load, level: "critical" } as const;
		expect(asksBeforeStartingHere({ load: worse, answered, now: 1 })).toBe(
			true,
		);
		expect(
			asksBeforeStartingHere({
				load: worse,
				answered: { at: 0, level: "critical" },
				now: 1,
			}),
		).toBe(false);
	});

	it("shares the used memory out, and sizes this chat like the agents running", () => {
		const parts = memoryParts(load);
		expect(parts.map((part) => [part.label, memorySize(part.bytes)])).toEqual([
			["Apps", "9.6 GB"],
			["4 agents", "2 GB"],
			["Dev servers", "3 GB"],
			["This chat", "510 MB"],
		]);
	});

	it("leaves out what is not there", () => {
		const parts = memoryParts({
			...load,
			agents: { count: 0, bytes: 0 },
			servers: { bytes: 0 },
		});
		expect(parts.map((part) => part.id)).toEqual(["other", "chat"]);
		expect(memorySize(parts[1]?.bytes ?? 0)).toBe("400 MB");
	});
});
