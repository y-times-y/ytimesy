import { describe, expect, it } from "vitest";
import {
	type BurstInput,
	burstWanted,
	decideBurstScaleOut,
	decideHostScaling,
	HOST_SCALING,
	hostScalingConfig,
	hostUpElsewhere,
	nextLowSince,
	type ScalingInput,
} from "./workspace-host-scaling";
import { WORKSPACE_OVERFLOW } from "./workspace-placement";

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
			wakeAtNewChats: 15,
			lowBelow: 20,
			graceMs: 30 * MIN,
			minGapMs: 5 * MIN,
			group: "ytimesy-workspace-host",
		});
	});

	it("the idle window before scale-to-zero is a setting: 30 minutes by default, shorter for a $5 an hour metal host", () => {
		expect(config.graceMs).toBe(30 * MIN);
		const metal = hostScalingConfig({
			YTIMESY_EC2_HOST_SCALING: "on",
			YTIMESY_EC2_SCALE_DOWN_GRACE_MINUTES: "15",
		});
		expect(metal.graceMs).toBe(15 * MIN);
		// A shorter window scales down sooner: quiet for 20 minutes is enough at 15 and not at 30.
		const quiet = {
			lowSince: NOW - 20 * MIN,
			running: { at: NOW - MIN, platformRunning: 5 },
		};
		expect(decideHostScaling(input({ ...quiet, config: metal }))).toMatchObject(
			{
				action: "scale-down-check",
			},
		);
		expect(decideHostScaling(input(quiet))).toMatchObject({
			action: "hold",
			reason: "low-grace",
		});
	});

	it("the boot time the burst rule plans for is a setting (a metal host boots slower than the 4 minute default)", () => {
		expect(config.bootMinutes).toBe(HOST_SCALING.bootMinutes);
		expect(
			hostScalingConfig({ YTIMESY_EC2_BOOT_MINUTES: "9" }).bootMinutes,
		).toBe(9);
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

	it("wakes on a burst of new chats even while Freestyle's running count is low, so the host boots while Freestyle still has room", () => {
		// 2026-12-06 (stage Y): a burst fills Freestyle with paused machines, not running ones, so the running count
		// stayed under the mark, the host woke 4 minutes in and needed 4 more to boot, and Freestyle hit its caps first.
		const calm = { at: NOW, platformRunning: 5 };
		expect(
			decideHostScaling(
				input({ group: asleep, running: calm, newChatsInWindow: 14 }),
			),
		).toEqual({ action: "hold", reason: "below-wake-mark" });
		expect(
			decideHostScaling(
				input({ group: asleep, running: calm, newChatsInWindow: 15 }),
			),
		).toEqual({ action: "wake", reason: "new-chat-rate" });
		// The count being unknown or stale must not hide a burst.
		expect(
			decideHostScaling(
				input({ group: asleep, running: null, newChatsInWindow: 30 }),
			),
		).toEqual({ action: "wake", reason: "new-chat-rate" });
		// Unknown chat count: the old rule alone.
		expect(
			decideHostScaling(
				input({ group: asleep, running: calm, newChatsInWindow: null }),
			),
		).toEqual({ action: "hold", reason: "below-wake-mark" });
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

describe("burst scale-out", () => {
	const burst = (over: Partial<BurstInput> = {}): BurstInput => ({
		now: NOW,
		config,
		running: { at: NOW - MIN, platformRunning: 36 },
		group: { desired: 1, inService: 1, max: 8 },
		fleet: { freeSlots: 22, capacity: 82, hosts: 1 },
		placementsInWindow: 60,
		spentTodayUsd: 5,
		dailyBudgetUsd: 80,
		hostHourlyUsd: 0.56,
		lastActionAt: null,
		...over,
	});

	it("is wanted whenever a host is up, whatever Freestyle's running count reads: a burst fills it with paused machines", () => {
		// 2026-12-05 (stages O and P): 62 chats overflowed to EC2 in 5 minutes with Freestyle at 8 to 29 running, below the
		// wake mark, so the rule said "not wanted", the one host filled, and no host was ever ordered.
		expect(burstWanted(burst())).toBe(true);
		expect(
			burstWanted(burst({ running: { at: NOW - MIN, platformRunning: 5 } })),
		).toBe(true);
		expect(
			burstWanted(
				burst({ running: { at: NOW - 20 * MIN, platformRunning: 36 } }),
			),
		).toBe(true);
		expect(burstWanted(burst({ running: null }))).toBe(true);
		expect(
			burstWanted(burst({ group: { desired: 0, inService: 0, max: 8 } })),
		).toBe(false);
		expect(burstWanted(burst({ group: null }))).toBe(false);
		expect(burstWanted(burst({ config: { ...config, enabled: false } }))).toBe(
			false,
		);
	});

	it("sizes a host by the metal host's ~390 slots until one answers: a 100 chat burst orders no second host", () => {
		// No host has answered yet (the group was just woken, one is starting): the slots it will have are the metal figure,
		// not the 40 of the first trial host, which ordered a third host for a burst one host carries.
		expect(HOST_SCALING.burstFallbackSlotsPerHost).toBe(
			WORKSPACE_OVERFLOW.ec2SlotsPerHost,
		);
		expect(WORKSPACE_OVERFLOW.ec2SlotsPerHost).toBeGreaterThanOrEqual(385);
		const decision = decideBurstScaleOut(
			burst({
				group: { desired: 1, inService: 0, max: 2 },
				fleet: { hosts: 0, freeSlots: 0, capacity: 0 },
				placementsInWindow: 100,
			}),
		);
		expect(decision).toMatchObject({
			action: "hold",
			reason: "burst-covered",
			slotsPerHost: HOST_SCALING.burstFallbackSlotsPerHost,
		});
	});

	it("orders nothing when no chat was placed on EC2 recently, whatever the free slots read", () => {
		// 2026-12-05: with no placements and 0 free slots read, the 16 slot floor alone ordered a host every minute.
		for (const freeSlots of [0, 5, 22]) {
			expect(
				decideBurstScaleOut(
					burst({
						placementsInWindow: 0,
						fleet: { hosts: 4, freeSlots, capacity: 328 },
					}),
				),
			).toMatchObject({ action: "hold", reason: "burst-no-demand" });
		}
	});

	it("orders enough hosts at once: 60 placements in 3 minutes, 4 minute boot", () => {
		// 20 a minute x 4 minutes = 80, plus the 16 slot floor = 96, minus 22 free = 74: one more host of 82.
		expect(decideBurstScaleOut(burst())).toMatchObject({
			action: "scale-out",
			reason: "placement-burst",
			to: 2,
			add: 1,
			perMinute: 20,
			needed: 96,
			available: 22,
		});
		// 120 in 3 minutes: 160 + 16 - 22 = 154, two more hosts, in one call.
		expect(
			decideBurstScaleOut(burst({ placementsInWindow: 120 })),
		).toMatchObject({
			action: "scale-out",
			to: 3,
			add: 2,
		});
	});

	it("counts hosts already starting as capacity", () => {
		const starting = burst({ group: { desired: 2, inService: 1, max: 8 } });
		expect(decideBurstScaleOut(starting)).toMatchObject({
			action: "hold",
			reason: "burst-covered",
		});
		expect(
			decideBurstScaleOut({ ...starting, placementsInWindow: 120 }),
		).toMatchObject({ action: "scale-out", to: 3, add: 1 });
	});

	it("holds when the free slots absorb the demand", () => {
		expect(
			decideBurstScaleOut(
				burst({ fleet: { freeSlots: 150, capacity: 164, hosts: 2 } }),
			),
		).toMatchObject({ action: "hold", reason: "burst-covered" });
		// No placements at all is its own reason now: nothing to cover.
		expect(decideBurstScaleOut(burst({ placementsInWindow: 0 }))).toMatchObject(
			{
				action: "hold",
				reason: "burst-no-demand",
			},
		);
	});

	it("is bounded by the group maximum", () => {
		expect(
			decideBurstScaleOut(
				burst({
					placementsInWindow: 600,
					group: { desired: 7, inService: 7, max: 8 },
				}),
			),
		).toMatchObject({ action: "scale-out", to: 8, add: 1 });
		expect(
			decideBurstScaleOut(
				burst({
					placementsInWindow: 600,
					group: { desired: 8, inService: 8, max: 8 },
				}),
			),
		).toMatchObject({ action: "hold", reason: "burst-at-max" });
	});

	it("is bounded by the daily budget, one host-hour each", () => {
		// 1.12 left buys two host-hours of 0.56.
		expect(
			decideBurstScaleOut(
				burst({ placementsInWindow: 600, spentTodayUsd: 80 - 1.2 }),
			),
		).toMatchObject({ action: "scale-out", to: 3, add: 2 });
		expect(
			decideBurstScaleOut(burst({ spentTodayUsd: 80 - 0.3 })),
		).toMatchObject({ action: "hold", reason: "burst-over-budget" });
		expect(
			decideBurstScaleOut(burst({ spentTodayUsd: Number.POSITIVE_INFINITY })),
		).toMatchObject({ action: "hold", reason: "burst-over-budget" });
	});

	it("waits a minute between orders", () => {
		expect(
			decideBurstScaleOut(burst({ lastActionAt: NOW - 30_000 })),
		).toMatchObject({
			action: "skip",
			reason: "rate-limited",
		});
		expect(
			decideBurstScaleOut(burst({ lastActionAt: NOW - 61_000 })),
		).toMatchObject({
			action: "scale-out",
		});
	});

	it("holds when the fleet or placements could not be read", () => {
		expect(decideBurstScaleOut(burst({ fleet: null }))).toMatchObject({
			action: "hold",
			reason: "burst-demand-unknown",
		});
		expect(
			decideBurstScaleOut(burst({ placementsInWindow: null })),
		).toMatchObject({
			action: "hold",
			reason: "burst-demand-unknown",
		});
	});

	it("reads its settings from the environment", () => {
		const tuned = hostScalingConfig({
			YTIMESY_EC2_HOST_SCALING: "on",
			YTIMESY_EC2_BOOT_MINUTES: "6",
			YTIMESY_EC2_BURST_WINDOW_MINUTES: "2",
		});
		expect(tuned).toMatchObject({ bootMinutes: 6, burstWindowMinutes: 2 });
		expect(config).toMatchObject({ bootMinutes: 4, burstWindowMinutes: 3 });
	});
});

describe("hostUpElsewhere", () => {
	// A group at 0 is not "no host": the other runtime's group may have one enrolled and free (2026-12-06: a test
	// account chat woke an empty Docker host while a Firecracker host with 74 free slots was serving).
	it("is true when a host answered and has a free slot, whichever group it belongs to", () => {
		expect(hostUpElsewhere({ hosts: 1, capacity: 75, freeSlots: 74 })).toBe(
			true,
		);
	});
	it("is false with no reading, no host answering, or a full fleet", () => {
		expect(hostUpElsewhere(null)).toBe(false);
		expect(hostUpElsewhere({ hosts: 0, capacity: 0, freeSlots: 0 })).toBe(
			false,
		);
		expect(hostUpElsewhere({ hosts: 2, capacity: 150, freeSlots: 0 })).toBe(
			false,
		);
	});
});

describe("a draining spot host", () => {
	// fleetFromHealth (host-scaling-live.ts) leaves a draining host out of the totals: a fleet of nothing but draining
	// hosts reads { hosts: 0, capacity: 0, freeSlots: 0 }, and both rules below must treat that as "a replacement is needed".
	const drained = { hosts: 0, capacity: 0, freeSlots: 0 };

	it("does not hold a wake back: an enrolled host that is draining is not a host up elsewhere", () => {
		expect(hostUpElsewhere(drained)).toBe(false);
	});

	it("orders the replacement when chats are still being placed (the host is in service but takes no work)", () => {
		const decision = decideBurstScaleOut({
			now: NOW,
			config,
			running: { at: NOW - MIN, platformRunning: 36 },
			group: { desired: 1, inService: 1, max: 2 },
			fleet: drained,
			placementsInWindow: 60,
			spentTodayUsd: 5,
			dailyBudgetUsd: 80,
			hostHourlyUsd: 0.56,
			lastActionAt: null,
		});
		expect(decision).toMatchObject({ action: "scale-out", to: 2, add: 1 });
	});
});

describe("Freestyle storage full", () => {
	it("wakes a host at 0 when Freestyle's disk is full, whatever the running count", () => {
		expect(
			decideHostScaling(
				input({
					group: { desired: 0, inService: 0 },
					running: { at: NOW - MIN, platformRunning: 1 },
					storageFull: true,
				}),
			),
		).toEqual({ action: "wake", reason: "freestyle-storage-full" });
	});

	it("does not wake when the disk is not full", () => {
		expect(
			decideHostScaling(
				input({ group: { desired: 0, inService: 0 }, storageFull: false }),
			).action,
		).toBe("hold");
	});

	it("keeps a host that is up while the disk is full, even when Freestyle is quiet", () => {
		expect(
			decideHostScaling(
				input({
					running: { at: NOW - MIN, platformRunning: 1 },
					lowSince: NOW - 40 * MIN,
					storageFull: true,
				}),
			),
		).toEqual({ action: "hold", reason: "freestyle-storage-full" });
	});

	it("scales down as before once the disk is no longer full", () => {
		expect(
			decideHostScaling(
				input({
					running: { at: NOW - MIN, platformRunning: 1 },
					lowSince: NOW - 40 * MIN,
					storageFull: false,
				}),
			).action,
		).toBe("scale-down-check");
	});

	it("is still rate limited and still off when disabled or EC2 is off", () => {
		expect(
			decideHostScaling(
				input({
					group: { desired: 0, inService: 0 },
					storageFull: true,
					lastWakeAt: NOW - MIN,
				}),
			),
		).toEqual({ action: "skip", reason: "rate-limited" });
		expect(
			decideHostScaling(
				input({
					group: { desired: 0, inService: 0 },
					storageFull: true,
					ec2Configured: false,
				}),
			).action,
		).toBe("skip");
	});
});
