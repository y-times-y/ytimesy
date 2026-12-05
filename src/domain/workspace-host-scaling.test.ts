import { describe, expect, it } from "vitest";
import {
	decideHostScaling,
	hostScalingConfig,
	nextLowSince,
	type ScalingInput,
} from "./workspace-host-scaling";

const NOW = Date.UTC(2026, 11, 4, 12, 0, 0);
const MIN = 60_000;
const config = hostScalingConfig({ YTIMESY_EC2_HOST_SCALING: "on" });

const input = (over: Partial<ScalingInput> = {}): ScalingInput => ({
	now: NOW,
	config,
	ec2Configured: true,
	running: { at: NOW - MIN, platformRunning: 10 },
	group: { desired: 1, inService: 1 },
	lowSince: null,
	lastWakeAt: null,
	lastScaleDownAt: null,
	ownerActive: false,
	...over,
});

describe("hostScalingConfig", () => {
	it("is off unless YTIMESY_EC2_HOST_SCALING is on, with the documented defaults", () => {
		expect(hostScalingConfig({}).enabled).toBe(false);
		expect(hostScalingConfig({ YTIMESY_EC2_HOST_SCALING: "off" }).enabled).toBe(
			false,
		);
		expect(hostScalingConfig({ YTIMESY_EC2_HOST_SCALING: "1" }).enabled).toBe(
			false,
		);
		expect(config).toMatchObject({
			enabled: true,
			wakeAt: 28,
			lowBelow: 20,
			graceMs: 30 * MIN,
			minGapMs: 5 * MIN,
			group: "ytimesy-workspace-host",
		});
	});

	it("keeps the wake mark under the soft cap and the low mark under the wake mark", () => {
		const bad = hostScalingConfig({
			YTIMESY_EC2_HOST_SCALING: "on",
			YTIMESY_EC2_WAKE_AT: "99",
			YTIMESY_EC2_LOW_BELOW: "50",
		});
		expect(bad.wakeAt).toBe(35);
		expect(bad.lowBelow).toBe(34);
		expect(hostScalingConfig({ YTIMESY_EC2_WAKE_AT: "nope" }).wakeAt).toBe(28);
	});
});

describe("wake", () => {
	const asleep = { desired: 0, inService: 0 };

	it("sets desired to 1 when the count reaches the wake mark and the group is at 0", () => {
		expect(
			decideHostScaling(
				input({ group: asleep, running: { at: NOW, platformRunning: 28 } }),
			),
		).toEqual({ action: "wake", reason: "freestyle-count" });
	});

	it("holds below the wake mark", () => {
		expect(
			decideHostScaling(
				input({ group: asleep, running: { at: NOW, platformRunning: 27 } }),
			),
		).toEqual({ action: "hold", reason: "below-wake-mark" });
	});

	it("does not wake on a stale count", () => {
		const stale = input({
			group: asleep,
			running: { at: NOW - 16 * MIN, platformRunning: 36 },
		});
		expect(decideHostScaling(stale)).toEqual({
			action: "hold",
			reason: "count-stale",
		});
		expect(decideHostScaling(input({ group: asleep, running: null }))).toEqual({
			action: "hold",
			reason: "count-stale",
		});
	});

	it("never raises a group that is already up: the host's own scaler does the rest", () => {
		for (const desired of [1, 2, 8])
			expect(
				decideHostScaling(
					input({
						group: { desired, inService: 1 },
						running: { at: NOW, platformRunning: 40 },
					}),
				).action,
			).not.toBe("wake");
	});

	it("is rate limited after any recent wake or scale-down", () => {
		const hot = { group: asleep, running: { at: NOW, platformRunning: 30 } };
		expect(
			decideHostScaling(input({ ...hot, lastWakeAt: NOW - 4 * MIN })),
		).toEqual({ action: "skip", reason: "rate-limited" });
		expect(
			decideHostScaling(input({ ...hot, lastScaleDownAt: NOW - 4 * MIN }))
				.action,
		).toBe("skip");
		expect(
			decideHostScaling(input({ ...hot, lastWakeAt: NOW - 6 * MIN })).action,
		).toBe("wake");
	});

	it("wakes for an active owner-trial user whatever the count", () => {
		expect(
			decideHostScaling(
				input({ group: asleep, ownerActive: true, running: null }),
			),
		).toEqual({ action: "wake", reason: "owner-trial" });
	});

	it("wakes for EC2-first deployments", () => {
		const first = hostScalingConfig({
			YTIMESY_EC2_HOST_SCALING: "on",
			YTIMESY_EC2_FIRST: "1",
		});
		expect(
			decideHostScaling(input({ config: first, group: asleep })).action,
		).toBe("wake");
	});
});

describe("the quiet window", () => {
	it("starts when the count drops below the low mark, and restarts when it rises or is unknown", () => {
		expect(
			nextLowSince(input({ running: { at: NOW, platformRunning: 19 } })),
		).toBe(NOW);
		expect(
			nextLowSince(
				input({
					running: { at: NOW, platformRunning: 19 },
					lowSince: NOW - 10 * MIN,
				}),
			),
		).toBe(NOW - 10 * MIN);
		expect(
			nextLowSince(
				input({
					running: { at: NOW, platformRunning: 20 },
					lowSince: NOW - 10 * MIN,
				}),
			),
		).toBeNull();
		expect(
			nextLowSince(
				input({
					running: { at: NOW - 20 * MIN, platformRunning: 3 },
					lowSince: NOW - 10 * MIN,
				}),
			),
		).toBeNull();
		expect(
			nextLowSince(input({ running: null, lowSince: NOW - 10 * MIN })),
		).toBeNull();
	});
});

describe("scale to zero", () => {
	const quiet = (over: Partial<ScalingInput> = {}) =>
		input({
			running: { at: NOW, platformRunning: 5 },
			lowSince: NOW - 31 * MIN,
			...over,
		});

	it("asks for the safety check once the count stayed low for the grace period", () => {
		expect(decideHostScaling(quiet())).toEqual({
			action: "scale-down-check",
			reason: "freestyle-quiet",
		});
	});

	it("holds inside the grace period and when the count is not low", () => {
		expect(decideHostScaling(quiet({ lowSince: NOW - 29 * MIN }))).toEqual({
			action: "hold",
			reason: "low-grace",
		});
		expect(decideHostScaling(quiet({ lowSince: null }))).toEqual({
			action: "hold",
			reason: "low-grace",
		});
		expect(
			decideHostScaling(quiet({ running: { at: NOW, platformRunning: 25 } })),
		).toEqual({ action: "hold", reason: "freestyle-above-low" });
		expect(decideHostScaling(quiet({ running: null }))).toEqual({
			action: "hold",
			reason: "count-stale",
		});
	});

	it("keeps the host up while an owner-trial user is active, or EC2 is first", () => {
		expect(decideHostScaling(quiet({ ownerActive: true }))).toEqual({
			action: "hold",
			reason: "owner-trial-active",
		});
		const first = hostScalingConfig({
			YTIMESY_EC2_HOST_SCALING: "on",
			YTIMESY_EC2_FIRST: "true",
		});
		expect(decideHostScaling(quiet({ config: first }))).toEqual({
			action: "hold",
			reason: "ec2-first",
		});
	});

	it("waits out the rate limit after a recent wake", () => {
		expect(decideHostScaling(quiet({ lastWakeAt: NOW - 2 * MIN })).action).toBe(
			"skip",
		);
	});
});

describe("the kill switch and missing pieces", () => {
	it("does nothing when off, without EC2, or when AWS did not answer", () => {
		const off = hostScalingConfig({});
		expect(
			decideHostScaling(
				input({
					config: off,
					group: { desired: 0, inService: 0 },
					running: { at: NOW, platformRunning: 40 },
				}),
			),
		).toEqual({ action: "skip", reason: "disabled" });
		expect(decideHostScaling(input({ ec2Configured: false })).reason).toBe(
			"ec2-off",
		);
		expect(decideHostScaling(input({ group: null })).reason).toBe(
			"group-unreadable",
		);
	});
});
