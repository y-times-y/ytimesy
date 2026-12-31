import { describe, expect, it } from "vitest";
import {
	dailyInterruptionReport,
	interruptionDigestText,
	interruptionRateLimited,
	splitInterruptionRows,
} from "./interruption-report";

const row = (
	at: string,
	kind: string,
	cause: string,
	user_visible = false,
	recovered = false,
) => ({ at, kind, cause, user_visible, recovered });

const rows = [
	row("2026-11-23T10:00:00Z", "turn.interrupted", "reset", false, true),
	row("2026-11-24T01:00:00Z", "turn.interrupted", "reset", false, true),
	row("2026-11-24T02:00:00Z", "turn.interrupted", "connection", false, true),
	row("2026-11-24T23:59:00Z", "turn-abandoned", "lease-expired", true),
];

it("counts by kind, cause and user-visible per UTC day", () => {
	const days = dailyInterruptionReport(rows);
	expect(days.map((d) => d.day)).toEqual(["2026-11-23", "2026-11-24"]);
	expect(days[1]).toMatchObject({
		total: 3,
		userVisible: 1,
		recovered: 2,
		byKind: { "turn.interrupted": 2, "turn-abandoned": 1 },
		byCause: {
			"turn.interrupted/reset": 1,
			"turn.interrupted/connection": 1,
			"turn-abandoned/lease-expired": 1,
		},
	});
});

it("returns nothing for no rows and renders a zero day", () => {
	expect(dailyInterruptionReport([])).toEqual([]);
	expect(interruptionDigestText([], "2026-11-24")).toContain(
		"2026-11-24 (UTC): 0, user-visible: 0",
	);
});

it("renders the digest with earlier days and canary", () => {
	const text = interruptionDigestText(
		dailyInterruptionReport(rows),
		"2026-11-24",
		{ runs: 48, failures: 1 },
	);
	expect(text).toContain("3, user-visible: 1, recovered: 2");
	expect(text).toContain("1  turn-abandoned/lease-expired");
	expect(text).toContain("2026-11-23  1 / 0");
	expect(text).toContain("Canary: 48 runs, 1 failed.");
});

it("counts real people and keeps our own tests to one line", () => {
	const at = "2026-12-30T10:00:00Z";
	const { people, tests } = splitInterruptionRows([
		{ ...row(at, "turn-failed", "model", true), person: "aaaa1111" },
		{ ...row(at, "turn-failed", "model", true), person: "aaaa1111" },
		{ ...row(at, "lease-takeover", "box", false, true), person: "bbbb2222" },
		{ ...row(at, "turn-failed", "gone", true), person: null },
		{ ...row(at, "turn-failed", "load", true), person: "cccc3333", test: true },
		{ ...row(at, "delayed-start", "load"), person: "cccc3333", test: true },
	]);
	const text = interruptionDigestText(
		dailyInterruptionReport(people),
		"2026-12-30",
		undefined,
		people,
		undefined,
		tests,
	);
	expect(text).toContain(
		"Interruptions for real people on 2026-12-30 (UTC): 4, user-visible: 3, recovered: 1.",
	);
	expect(text).toContain(
		"By person (hashed, total / user-visible):\n  aaaa1111  2 / 2\n  unknown (chat deleted)  1 / 1\n  bbbb2222  1 / 0",
	);
	expect(text).toContain(
		"Our own test accounts (not counted above): 2 interruptions, 1 user-visible.",
	);
	expect(text).not.toContain("cccc3333");
	expect(text).not.toContain("turn-failed/load");
});

it("rate limits inside the window only", () => {
	expect(interruptionRateLimited(undefined, 1000)).toBe(false);
	expect(interruptionRateLimited(1000, 2000)).toBe(true);
	expect(interruptionRateLimited(1000, 1000 + 11 * 60_000)).toBe(false);
});

it("lists the day's top causes with a hash of each chat and whether the cause is fixed", () => {
	const events = [
		{
			...row("2026-11-25T19:37:00Z", "turn-abandoned", "lease-expired", true),
			chat: "a1b2c3d4",
		},
		{
			...row("2026-11-25T19:37:01Z", "turn-abandoned", "lease-expired", true),
			chat: "a1b2c3d4",
		},
		{
			...row(
				"2026-11-25T23:30:00Z",
				"lease-takeover",
				"box-heartbeat-lost",
				false,
				true,
			),
			chat: "ffff0000",
		},
		{
			...row("2026-11-25T23:31:00Z", "lease-takeover", "mystery", false, true),
			chat: "11112222",
		},
	];
	const text = interruptionDigestText(
		dailyInterruptionReport(events),
		"2026-11-25",
		undefined,
		events,
	);
	expect(text).toContain("Top causes:");
	expect(text).toMatch(
		/2 {2}turn-abandoned\/lease-expired .*chats a1b2c3d4 .*fixed/,
	);
	expect(text).toMatch(
		/1 {2}lease-takeover\/box-heartbeat-lost .*chats ffff0000/,
	);
	expect(text).toMatch(
		/1 {2}lease-takeover\/mystery .*chats 11112222 .*not fixed/,
	);
	expect(text).not.toContain("Top causes:\n  0");
});

describe("user-visible machine failure rate", () => {
	it("is per 1,000 turns, alerts above the target and says so in the digest", async () => {
		const r = await import("./interruption-report");
		expect(r.MACHINE_FAILURE_TARGET_PER_1000).toBe(1);
		expect(r.machineFailureRatePer1000(2, 1000)).toBe(2);
		expect(r.machineFailureRatePer1000(0, 0)).toBe(0);
		expect(r.machineFailureRateExceeded(1, 1000)).toBe(false);
		expect(r.machineFailureRateExceeded(2, 1000)).toBe(true);
		const text = r.interruptionDigestText([], "2026-11-25", undefined, [], {
			turns: 500,
			machineFailures: 2,
		});
		expect(text).toContain(
			"Machine start failures seen by users: 2 of 500 turns",
		);
		expect(text).toContain("ABOVE target");
	});
});

describe("canary watchdog", () => {
	const now = new Date("2026-11-26T12:00:00Z");
	const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
	it("is quiet while the canary ran within 90 minutes", async () => {
		const { canaryWatchdogProblem } = await import("./interruption-report");
		expect(
			canaryWatchdogProblem({ configured: true, lastRunAt: ago(35), now }),
		).toBeNull();
	});
	it("names a configured canary that ran and then went silent for 90 minutes", async () => {
		const { canaryWatchdogProblem } = await import("./interruption-report");
		expect(
			canaryWatchdogProblem({ configured: true, lastRunAt: ago(91), now }),
		).toMatch(/90 minutes/);
	});
	it("stays silent for a canary that was never configured", async () => {
		const { canaryWatchdogProblem } = await import("./interruption-report");
		expect(
			canaryWatchdogProblem({ configured: false, lastRunAt: null, now }),
		).toBeNull();
	});
	it("stays silent for a canary configured but not run yet", async () => {
		const { canaryWatchdogProblem } = await import("./interruption-report");
		expect(
			canaryWatchdogProblem({ configured: true, lastRunAt: null, now }),
		).toBeNull();
	});
	it("stays silent once the canary is switched off, even right after it ran", async () => {
		const { canaryWatchdogProblem } = await import("./interruption-report");
		for (const minutes of [40, 24 * 60, 5 * 24 * 60])
			expect(
				canaryWatchdogProblem({
					configured: false,
					lastRunAt: ago(minutes),
					now,
				}),
			).toBeNull();
	});
	it("counts silence from when the canary was configured again, not from its old runs", async () => {
		const { canaryWatchdogProblem } = await import("./interruption-report");
		// Last ran 3 days ago, switched back on 10 minutes ago: not silent yet.
		expect(
			canaryWatchdogProblem({
				configured: true,
				lastRunAt: ago(3 * 24 * 60),
				configuredSince: ago(10),
				now,
			}),
		).toBeNull();
		// Switched on 2 hours ago and still no run: stale.
		expect(
			canaryWatchdogProblem({
				configured: true,
				lastRunAt: ago(3 * 24 * 60),
				configuredSince: ago(120),
				now,
			}),
		).toMatch(/90 minutes/);
	});
	it("leaves the digest's canary line out when the canary did not run", async () => {
		const { interruptionDigestText } = await import("./interruption-report");
		const off = interruptionDigestText([], "2026-11-25", {
			runs: 0,
			failures: 0,
		});
		expect(off).not.toMatch(/Canary/);
		expect(
			interruptionDigestText([], "2026-11-25", { runs: 48, failures: 1 }),
		).toMatch(/Canary: 48 runs, 1 failed/);
	});
});
