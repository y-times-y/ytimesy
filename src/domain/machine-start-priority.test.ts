import { describe, expect, it } from "vitest";
import {
	machineStartRequester,
	machineStartRetryDelayMs,
} from "./machine-start-priority";
import { PLATFORM_LIMITS } from "./platform-limits";
import {
	MAX_TRANSIENT_ATTEMPTS,
	stepRetryDelayMs,
	TRANSIENT_RETRY_WINDOW_MS,
} from "./turn-interruption";

const attempts = [1, 2, 3, 4, 5, 6, 50];
const delays = (
	input: Omit<Parameters<typeof machineStartRetryDelayMs>[0], "attempt">,
) => attempts.map((attempt) => machineStartRetryDelayMs({ ...input, attempt }));

describe("retry delay of a refused machine start (no queue: the right chat goes first)", () => {
	it("retries a watched chat fastest: 3 s doubling to 20 s", () => {
		expect(
			delays({ requester: "chat", watched: true, userRunning: 1 }),
		).toEqual([3_000, 6_000, 12_000, 20_000, 20_000, 20_000, 20_000]);
	});

	it("retries an unwatched chat and background work exactly as before", () => {
		const today = attempts.map(stepRetryDelayMs);
		expect(
			delays({ requester: "chat", watched: false, userRunning: 1 }),
		).toEqual(today);
		expect(
			delays({ requester: "background", watched: true, userRunning: 1 }),
		).toEqual(today);
	});

	it("retries a writer's fork slowest: 10 s doubling to 90 s, watched or not", () => {
		const fork = [10_000, 20_000, 40_000, 80_000, 90_000, 90_000, 90_000];
		expect(
			delays({ requester: "writer", watched: false, userRunning: 1 }),
		).toEqual(fork);
		expect(
			delays({ requester: "writer", watched: true, userRunning: 1 }),
		).toEqual(fork);
	});

	it("makes a user running more than the base wait half as long again", () => {
		const base = PLATFORM_LIMITS.userRunningBase;
		const at = (userRunning: number | null) =>
			machineStartRetryDelayMs({
				attempt: 1,
				requester: "chat",
				watched: true,
				userRunning,
			});
		expect(at(base)).toBe(3_000);
		expect(at(base + 1)).toBe(4_500);
		// An unknown count waits as an ordinary user does.
		expect(at(null)).toBe(3_000);
	});

	it("keeps the 15-minute window: the fastest chat does not run out of attempts first", () => {
		let waited = 0;
		for (let attempt = 1; attempt < MAX_TRANSIENT_ATTEMPTS; attempt++)
			waited += machineStartRetryDelayMs({
				attempt,
				requester: "chat",
				watched: true,
				userRunning: 0,
			});
		expect(waited).toBeGreaterThanOrEqual(TRANSIENT_RETRY_WINDOW_MS);
	});
});

describe("who waits for a machine start", () => {
	const session = { agentRole: null, taskPlacement: null, chatRole: null };
	it("names a writer's own fork, helpers sharing a machine and person chats", () => {
		expect(machineStartRequester(session)).toBe("chat");
		expect(machineStartRequester({ ...session, agentRole: "writer" })).toBe(
			"writer",
		);
		expect(
			machineStartRequester({
				...session,
				agentRole: "writer",
				taskPlacement: "shared",
			}),
		).toBe("background");
		expect(machineStartRequester({ ...session, agentRole: "researcher" })).toBe(
			"background",
		);
		expect(machineStartRequester({ ...session, chatRole: "y2" })).toBe(
			"background",
		);
	});
});
