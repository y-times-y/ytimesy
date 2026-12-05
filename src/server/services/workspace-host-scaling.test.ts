import { describe, expect, it, vi } from "vitest";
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
	} = {},
) {
	const turns = [...(over.turns ?? [0])];
	const unsaved = [...(over.unsaved ?? [[]])];
	const lines: string[] = [];
	const setDesired = vi.fn(async (_desired: number) => {});
	const setLowSince = vi.fn(async (_at: number | null) => {});
	const claim = vi.fn(async () => over.claim ?? true);
	const checkpoint = vi.fn(over.checkpoint ?? (async () => "saved" as const));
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
		hosts: async () => ({
			reachable: 1,
			unreachable: over.unreachable ?? 0,
			resident: over.resident ?? 0,
		}),
		log: (line) => lines.push(line),
	};
	return {
		pass: createWorkspaceHostScaler(deps),
		setDesired,
		setLowSince,
		claim,
		checkpoint,
		lines,
	};
}

const decisions = (lines: string[]) =>
	lines.map((l) => JSON.parse(l) as { decision: string; reason: string });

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
		const h = harness({ desired: 1, running: 40, lowSince: null });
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
		const risen = harness({ running: 25 });
		await risen.pass();
		expect(risen.setLowSince).toHaveBeenCalledWith(null);
		expect(risen.setDesired).not.toHaveBeenCalled();
	});

	it("holds while an owner-trial user is active", async () => {
		const h = harness({ ownerActive: true });
		expect(await h.pass()).toBe("held");
		expect(h.setDesired).not.toHaveBeenCalled();
		expect(decisions(h.lines)[0]).toMatchObject({
			reason: "owner-trial-active",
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
