import { describe, expect, it, vi } from "vitest";
import type { OwnerAlert } from "#/domain/owner-alerts";
import { hostScalingConfig } from "#/domain/workspace-host-scaling";
import {
	CHECKPOINTS_PER_PASS,
	createWorkspaceHostScaler,
	type HostScalingDeps,
	type UnsavedEc2Chat,
} from "./workspace-host-scaling";

const NOW = Date.UTC(2026, 11, 4, 12, 0, 0);
const MIN = 60_000;

function chat(n: number): UnsavedEc2Chat {
	return {
		id: `chat-${n}`,
		userId: "u",
		projectId: "p",
		providerRef: `ws-${n}`,
	};
}

function harness(
	over: {
		desired?: number;
		running?: number | null;
		lowSince?: number | null;
		lastWakeAt?: number | null;
		enabled?: boolean;
		ownerActive?: boolean;
		turns?: number[];
		unsaved?: UnsavedEc2Chat[][];
		resident?: number;
		unreachable?: number;
		claim?: boolean;
		describe?: () => Promise<{ desired: number; inService: number } | null>;
		checkpoint?: HostScalingDeps["checkpoint"];
		alert?: HostScalingDeps["alert"];
		burst?: Partial<
			NonNullable<Awaited<ReturnType<NonNullable<HostScalingDeps["burst"]>>>>
		> | null;
		burstRead?: () => never;
		newChats?: number | null;
		storageFull?: boolean | "throws";
		max?: number;
		fleet?:
			| { hosts: number; capacity: number; freeSlots: number }
			| null
			| "throws";
	} = {},
) {
	const turns = [...(over.turns ?? [0])];
	const unsaved = [...(over.unsaved ?? [[]])];
	const lines: string[] = [];
	const setDesired = vi.fn(async (_desired: number) => {});
	const setLowSince = vi.fn(async (_at: number | null) => {});
	const claim = vi.fn(async () => over.claim ?? true);
	const checkpoint = vi.fn(over.checkpoint ?? (async () => "saved" as const));
	const burstRead = vi.fn(async () =>
		over.burst === null
			? null
			: {
					fleet: { freeSlots: 22, capacity: 82, hosts: 1 },
					placementsInWindow: 60,
					spentTodayUsd: 5,
					dailyBudgetUsd: 80,
					hostHourlyUsd: 0.56,
					...over.burst,
				},
	);
	const newChatsRead = vi.fn(async () => over.newChats ?? 0);
	const fleetRead = vi.fn(async () => {
		if (over.fleet === "throws") throw new Error("unreachable");
		return over.fleet ?? null;
	});
	const deps: HostScalingDeps = {
		config: hostScalingConfig({
			YTIMESY_EC2_HOST_SCALING: over.enabled === false ? "off" : "on",
		}),
		ec2Configured: true,
		now: () => NOW,
		readRunning: async () =>
			over.running === null
				? null
				: { at: new Date(NOW - MIN), platformRunning: over.running ?? 5 },
		aws: {
			describeGroup:
				over.describe ??
				(async () => ({
					desired: over.desired ?? 1,
					inService: over.desired ?? 1,
					max: over.max ?? 8,
				})),
			setDesired,
		},
		state: {
			read: async () => ({
				lowSince: over.lowSince === undefined ? NOW - 40 * MIN : over.lowSince,
				lastWakeAt: over.lastWakeAt ?? null,
				lastScaleDownAt: null,
			}),
			setLowSince,
			claim,
		},
		ownerActive: async () => over.ownerActive ?? false,
		chats: {
			runningTurns: async () =>
				turns.length > 1 ? (turns.shift() as number) : (turns[0] as number),
			unsaved: async () =>
				unsaved.length > 1
					? (unsaved.shift() as UnsavedEc2Chat[])
					: (unsaved[0] as UnsavedEc2Chat[]),
		},
		checkpoint,
		alert: over.alert,
		hosts: async () => ({
			reachable: 1,
			unreachable: over.unreachable ?? 0,
			resident: over.resident ?? 0,
		}),
		burst: burstRead,
		newChats: newChatsRead,
		...(over.storageFull === undefined
			? {}
			: {
					storageFull: async () => {
						if (over.storageFull === "throws") throw new Error("db");
						return over.storageFull === true;
					},
				}),
		...(over.fleet === undefined ? {} : { fleet: fleetRead }),
		log: (line) => lines.push(line),
	};
	return {
		pass: createWorkspaceHostScaler(deps),
		setDesired,
		setLowSince,
		claim,
		checkpoint,
		burstRead,
		newChatsRead,
		fleetRead,
		lines,
	};
}

const decisions = (lines: string[]) =>
	lines.map((l) => JSON.parse(l) as { decision: string; reason: string });

describe("wake on new chats", () => {
	it("wakes at 0 on a burst of new chats while the running count is low, and logs why", async () => {
		const h = harness({ desired: 0, running: 5, lowSince: null, newChats: 15 });
		expect(await h.pass()).toBe("woke");
		expect(h.setDesired).toHaveBeenCalledWith(1);
		expect(decisions(h.lines)[0]).toMatchObject({
			decision: "wake",
			reason: "new-chat-rate",
		});
	});

	it("does not wake below the rate, reads the count only with the group at 0, and a failed read changes nothing", async () => {
		const calm = harness({
			desired: 0,
			running: 5,
			lowSince: null,
			newChats: 14,
		});
		expect(await calm.pass()).toBe("held");
		expect(calm.setDesired).not.toHaveBeenCalled();
		const up = harness({
			desired: 1,
			running: 5,
			lowSince: null,
			newChats: 99,
		});
		await up.pass();
		expect(up.newChatsRead).not.toHaveBeenCalled();
		const broken = harness({
			desired: 0,
			running: 5,
			lowSince: null,
			newChats: null,
		});
		expect(await broken.pass()).toBe("held");
	});
});

describe("wake", () => {
	it("sets desired to 1 once, logging the decision", async () => {
		const h = harness({ desired: 0, running: 29, lowSince: null });
		expect(await h.pass()).toBe("woke");
		expect(h.setDesired).toHaveBeenCalledExactlyOnceWith(1);
		expect(decisions(h.lines)).toEqual([
			expect.objectContaining({ decision: "wake", reason: "freestyle-count" }),
		]);
	});

	it("is rate limited when another node already made the call", async () => {
		const h = harness({
			desired: 0,
			running: 30,
			lowSince: null,
			claim: false,
		});
		expect(await h.pass()).toBe("skipped");
		expect(h.setDesired).not.toHaveBeenCalled();
	});

	it("does nothing to a group that is already up", async () => {
		// No recent placements: the burst rule has nothing to add.
		const h = harness({
			desired: 1,
			running: 40,
			lowSince: null,
			burst: { placementsInWindow: 0 },
		});
		await h.pass();
		expect(h.setDesired).not.toHaveBeenCalled();
	});

	it("does nothing when switched off", async () => {
		const h = harness({ enabled: false, desired: 0, running: 40 });
		expect(await h.pass()).toBe("skipped");
		expect(h.setDesired).not.toHaveBeenCalled();
		expect(h.lines).toEqual([]);
	});

	it("never throws when AWS fails", async () => {
		const h = harness({
			describe: async () => {
				throw new Error("denied");
			},
		});
		expect(await h.pass()).toBe("failed");
		expect(decisions(h.lines)[0]).toMatchObject({ decision: "failed" });
	});
});

describe("scale to zero", () => {
	it("sets desired to 0 when quiet long enough and everything is saved", async () => {
		const h = harness();
		expect(await h.pass()).toBe("scaled-to-zero");
		expect(h.setDesired).toHaveBeenCalledExactlyOnceWith(0);
		expect(decisions(h.lines).at(-1)).toMatchObject({
			decision: "scale-to-zero",
		});
	});

	it("remembers when the count first dropped, and forgets when it rises", async () => {
		const fresh = harness({ lowSince: null, running: 10 });
		await fresh.pass();
		expect(fresh.setLowSince).toHaveBeenCalledWith(NOW);
		const risen = harness({ running: 25, burst: { placementsInWindow: 0 } });
		await risen.pass();
		expect(risen.setLowSince).toHaveBeenCalledWith(null);
		expect(risen.setDesired).not.toHaveBeenCalled();
	});

	it("holds while an owner-trial user is active", async () => {
		const h = harness({
			ownerActive: true,
			burst: { placementsInWindow: 0 },
		});
		expect(await h.pass()).toBe("held");
		expect(h.setDesired).not.toHaveBeenCalled();
		expect(decisions(h.lines)[0]).toMatchObject({
			reason: "burst-no-demand",
			underlying: "owner-trial-active",
		});
	});

	it("never scales down while a turn is running on EC2", async () => {
		const h = harness({ turns: [2] });
		expect(await h.pass()).toBe("held");
		expect(h.setDesired).not.toHaveBeenCalled();
		expect(h.checkpoint).not.toHaveBeenCalled();
		expect(decisions(h.lines)[0]).toMatchObject({ reason: "turn-running" });
	});

	it("saves unsaved chats first and holds that minute, then scales down once none are left", async () => {
		const first = harness({ unsaved: [[chat(1), chat(2)]] });
		expect(await first.pass()).toBe("held");
		expect(first.checkpoint).toHaveBeenCalledTimes(2);
		expect(first.setDesired).not.toHaveBeenCalled();
		expect(decisions(first.lines)[0]).toMatchObject({
			reason: "checkpointing",
		});
		const next = harness({ unsaved: [[]] });
		expect(await next.pass()).toBe("scaled-to-zero");
	});

	it("a failed or repository-less save keeps the host up", async () => {
		for (const outcome of ["failed", "no-repository"] as const) {
			const h = harness({
				unsaved: [[chat(1)]],
				checkpoint: async () => outcome,
			});
			expect(await h.pass()).toBe("held");
			expect(h.setDesired).not.toHaveBeenCalled();
		}
	});

	it("emails the owner once the host is blocked for two hours by a save that keeps failing, and still holds", async () => {
		const alert = vi.fn(async (_alert: OwnerAlert) => {});
		const h = harness({
			lowSince: NOW - 3 * 60 * MIN,
			unsaved: [[chat(1), chat(2), chat(3)]],
			checkpoint: async (c) =>
				c.id === "chat-1"
					? "failed"
					: c.id === "chat-2"
						? "no-repository"
						: "saved",
			alert,
		});
		expect(await h.pass()).toBe("held");
		expect(h.setDesired).not.toHaveBeenCalled();
		expect(alert).toHaveBeenCalledTimes(1);
		const sent = alert.mock.calls[0]?.[0] as OwnerAlert;
		expect(sent).toMatchObject({
			kind: "host-scale-down-blocked",
			key: "2026-12-04",
		});
		expect(sent.text).toContain("2 chats");
		// Counts only: no chat, user or project is named.
		expect(sent.text + sent.subject).not.toMatch(/chat-\d/);
	});

	it("does not email before two hours, or when every save works", async () => {
		const soon = vi.fn(async (_alert: OwnerAlert) => {});
		await harness({
			lowSince: NOW - 90 * MIN,
			unsaved: [[chat(1)]],
			checkpoint: async () => "failed",
			alert: soon,
		}).pass();
		expect(soon).not.toHaveBeenCalled();
		const fine = vi.fn(async (_alert: OwnerAlert) => {});
		await harness({
			lowSince: NOW - 5 * 60 * MIN,
			unsaved: [[chat(1)]],
			alert: fine,
		}).pass();
		expect(fine).not.toHaveBeenCalled();
	});

	it("an alert that throws never fails the pass", async () => {
		const h = harness({
			lowSince: NOW - 5 * 60 * MIN,
			unsaved: [[chat(1)]],
			checkpoint: async () => "failed",
			alert: async () => {
				throw new Error("email down");
			},
		});
		expect(await h.pass()).toBe("held");
	});

	it("saves a bounded number per pass and says there are more", async () => {
		const many = Array.from({ length: CHECKPOINTS_PER_PASS + 1 }, (_, i) =>
			chat(i),
		);
		const h = harness({ unsaved: [many] });
		await h.pass();
		expect(h.checkpoint).toHaveBeenCalledTimes(CHECKPOINTS_PER_PASS);
		expect(JSON.parse(h.lines[0] as string)).toMatchObject({
			moreThanThisPass: true,
		});
	});

	it("holds while workspaces are resident or a host does not answer", async () => {
		const resident = harness({ resident: 1 });
		expect(await resident.pass()).toBe("held");
		expect(decisions(resident.lines)[0]).toMatchObject({
			reason: "workspaces-resident",
		});
		const silent = harness({ unreachable: 1 });
		expect(await silent.pass()).toBe("held");
		expect(decisions(silent.lines)[0]).toMatchObject({
			reason: "host-unreachable",
		});
		expect(resident.setDesired).not.toHaveBeenCalled();
		expect(silent.setDesired).not.toHaveBeenCalled();
	});

	it("looks again right before the call: a turn that started meanwhile stops it", async () => {
		const h = harness({ turns: [0, 1] });
		expect(await h.pass()).toBe("held");
		expect(h.setDesired).not.toHaveBeenCalled();
	});

	it("a chat written to meanwhile stops it too", async () => {
		const h = harness({ unsaved: [[], [chat(9)]] });
		expect(await h.pass()).toBe("held");
		expect(h.setDesired).not.toHaveBeenCalled();
	});

	it("does not repeat the same hold line every minute", async () => {
		const h = harness({ resident: 3 });
		await h.pass();
		await h.pass();
		expect(h.lines).toHaveLength(1);
	});
});

describe("burst scale-out", () => {
	it("orders the hosts a burst needs in one call and logs why", async () => {
		const h = harness({ running: 36, lowSince: null });
		expect(await h.pass()).toBe("scaled-out");
		expect(h.setDesired).toHaveBeenCalledExactlyOnceWith(2);
		expect(h.claim).toHaveBeenCalledWith("wake", MIN);
		expect(JSON.parse(h.lines.at(-1) as string)).toMatchObject({
			event: "ec2.host_scaling",
			decision: "scale-out",
			reason: "placement-burst",
			from: 1,
			to: 2,
			add: 1,
			perMinute: 20,
			needed: 96,
			available: 22,
			freestyleRunning: 36,
		});
	});

	it("reads nothing with the group at 0, and reads whenever a host is up whatever Freestyle's running count", async () => {
		const asleep = harness({ desired: 0, running: 20, lowSince: null });
		await asleep.pass();
		expect(asleep.burstRead).not.toHaveBeenCalled();
		const quiet = harness({ running: 20, lowSince: null });
		await quiet.pass();
		expect(quiet.burstRead).toHaveBeenCalledTimes(1);
	});

	it("holds with the reason when covered, over budget or at the maximum", async () => {
		const covered = harness({
			running: 36,
			lowSince: null,
			burst: { placementsInWindow: 3 },
		});
		expect(await covered.pass()).toBe("held");
		expect(decisions(covered.lines)[0]).toMatchObject({
			reason: "burst-covered",
		});
		const broke = harness({
			running: 36,
			lowSince: null,
			burst: { spentTodayUsd: 80 },
		});
		await broke.pass();
		expect(decisions(broke.lines)[0]).toMatchObject({
			reason: "burst-over-budget",
		});
		const full = harness({ running: 36, lowSince: null, max: 1 });
		await full.pass();
		expect(decisions(full.lines)[0]).toMatchObject({ reason: "burst-at-max" });
		for (const h of [covered, broke, full])
			expect(h.setDesired).not.toHaveBeenCalled();
	});

	it("does not order when another node just did", async () => {
		const h = harness({ running: 36, lowSince: null, claim: false });
		expect(await h.pass()).toBe("skipped");
		expect(h.setDesired).not.toHaveBeenCalled();
	});

	it("holds when the demand could not be read, and never throws", async () => {
		const h = harness({ running: 36, lowSince: null, burst: null });
		expect(await h.pass()).toBe("held");
		expect(decisions(h.lines)[0]).toMatchObject({
			reason: "burst-demand-unknown",
		});
		expect(h.setDesired).not.toHaveBeenCalled();
	});

	it("leaves scale-down alone: a quiet fleet still checkpoints first", async () => {
		const h = harness({ running: 5, unsaved: [[chat(1)]] });
		expect(await h.pass()).toBe("held");
		expect(h.burstRead).not.toHaveBeenCalled();
		expect(h.checkpoint).toHaveBeenCalled();
		expect(h.setDesired).not.toHaveBeenCalled();
	});
});

describe("wake with two host groups (Docker and Firecracker)", () => {
	const serving = { hosts: 1, capacity: 75, freeSlots: 74 };

	it("does not wake the empty group while an enrolled host of another group has free slots", async () => {
		const h = harness({ desired: 0, ownerActive: true, fleet: serving });
		expect(await h.pass()).toBe("held");
		expect(h.setDesired).not.toHaveBeenCalled();
		expect(h.claim).not.toHaveBeenCalled();
		expect(decisions(h.lines)).toEqual([
			expect.objectContaining({
				decision: "hold",
				reason: "host-up-elsewhere",
			}),
		]);
	});

	it("holds the same way for a Freestyle-count and a new-chat-rate wake", async () => {
		const count = harness({
			desired: 0,
			running: 30,
			lowSince: null,
			fleet: serving,
		});
		expect(await count.pass()).toBe("held");
		const rate = harness({ desired: 0, newChats: 20, fleet: serving });
		expect(await rate.pass()).toBe("held");
		expect(count.setDesired).not.toHaveBeenCalled();
		expect(rate.setDesired).not.toHaveBeenCalled();
	});

	it("still wakes when no host answers, the fleet is full, or the reading fails", async () => {
		for (const fleet of [
			null,
			{ hosts: 0, capacity: 0, freeSlots: 0 },
			{ hosts: 1, capacity: 75, freeSlots: 0 },
			"throws" as const,
		]) {
			const h = harness({ desired: 0, ownerActive: true, fleet });
			expect(await h.pass()).toBe("woke");
			expect(h.setDesired).toHaveBeenCalledExactlyOnceWith(1);
		}
	});

	it("reads the fleet only when a wake is about to happen", async () => {
		const up = harness({ desired: 1, ownerActive: true, fleet: serving });
		await up.pass();
		expect(up.fleetRead).not.toHaveBeenCalled();
		const quiet = harness({
			desired: 0,
			running: 5,
			lowSince: null,
			fleet: serving,
		});
		await quiet.pass();
		expect(quiet.fleetRead).not.toHaveBeenCalled();
	});
});

describe("wake on a full Freestyle disk", () => {
	it("wakes a host when the disk is full and Freestyle runs almost nothing", async () => {
		const h = harness({
			desired: 0,
			running: 1,
			lowSince: null,
			storageFull: true,
		});
		expect(await h.pass()).toBe("woke");
		expect(h.setDesired).toHaveBeenCalledExactlyOnceWith(1);
		expect(decisions(h.lines)).toEqual([
			expect.objectContaining({
				decision: "wake",
				reason: "freestyle-storage-full",
			}),
		]);
	});

	it("does not wake when the disk is not full, or the read fails", async () => {
		for (const storageFull of [false, "throws"] as const) {
			const h = harness({
				desired: 0,
				running: 1,
				lowSince: null,
				storageFull,
			});
			expect(await h.pass()).toBe("held");
			expect(h.setDesired).not.toHaveBeenCalled();
		}
	});

	it("holds instead of waking when today's EC2 budget is spent (placement would refuse the chat anyway)", async () => {
		const h = harness({
			desired: 0,
			running: 1,
			lowSince: null,
			storageFull: true,
			burst: { spentTodayUsd: 80, dailyBudgetUsd: 80 },
		});
		expect(await h.pass()).toBe("held");
		expect(h.setDesired).not.toHaveBeenCalled();
		expect(decisions(h.lines)).toEqual([
			expect.objectContaining({ decision: "hold", reason: "ec2-over-budget" }),
		]);
	});

	it("does not wake while a host elsewhere has room", async () => {
		const h = harness({
			desired: 0,
			running: 1,
			lowSince: null,
			storageFull: true,
			fleet: { hosts: 1, capacity: 197, freeSlots: 100 },
		});
		expect(await h.pass()).toBe("held");
		expect(h.setDesired).not.toHaveBeenCalled();
	});

	it("does not scale a host down while the disk is full", async () => {
		const h = harness({
			desired: 1,
			running: 1,
			storageFull: true,
			burst: { placementsInWindow: 0 },
		});
		expect(await h.pass()).toBe("held");
		expect(h.setDesired).not.toHaveBeenCalled();
		expect(decisions(h.lines)).toEqual([
			expect.objectContaining({
				decision: "hold",
				underlying: "freestyle-storage-full",
			}),
		]);
	});
});
