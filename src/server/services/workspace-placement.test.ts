import { describe, expect, it, vi } from "vitest";
import { ec2TemplateName } from "#/domain/ec2-template";
import { WorkspaceId } from "#/domain/ids";
import type { Placement } from "#/domain/workspace-placement";
import {
	assertUserMayStart,
	STORAGE_FULL_MESSAGE,
	WORKSPACES_BUSY_MESSAGE,
} from "../adapters/freestyle/storage-guard";
import {
	decideEnvironmentBuildProvider,
	decideNewMachinePlacement,
	ec2CheckoutOf,
	type PlacementReads,
	placementQueueMessage,
	placeNewSessionMachine,
	predictFreestyleSkipped,
} from "./workspace-placement";

const NOW = new Date("2026-11-29T12:00:00Z");
const FRESH = new Date("2026-11-29T11:50:00Z");
const STALE = new Date("2026-11-29T11:00:00Z");

const healthyHost = [
	{
		host: "http://host-a",
		health: {
			ok: true as const,
			version: "1",
			workspaces: 2,
			capacity: 16,
			freeSlots: 14,
			runtime: "runsc" as const,
		},
	},
];

function reads(overrides: Partial<PlacementReads> = {}): PlacementReads {
	return {
		running: async () => ({
			at: FRESH,
			platformRunning: 10,
			runningByUser: { user: { machines: 1, vcpu: 2, memoryGiB: 4 } },
		}),
		storage: async () => ({ at: FRESH, fraction: 0.3 }),
		ec2RunningOfUser: async () => 0,
		ec2SlotHoursToday: async () => 0,
		ec2HostHealth: async () => healthyHost,
		...overrides,
	};
}

const ec2On = {
	enabled: true,
	userAllowed: true,
	preferred: false,
	hostHourlyUsd: 0.32,
	dailyBudgetUsd: 10,
	slotsPerHost: 16,
};

function decide(
	overrides: Partial<PlacementReads> = {},
	ec2: Partial<typeof ec2On> & { freestyleDailyAllowanceUsd?: number } = {},
) {
	return decideNewMachinePlacement({
		userId: "user",
		ec2: { ...ec2On, ...ec2 },
		reads: reads(overrides),
		now: NOW,
	});
}

describe("decideNewMachinePlacement", () => {
	it("starts on Freestyle while it has room", async () => {
		expect(await decide()).toEqual({
			provider: "freestyle",
			reason: "freestyle-has-room",
		});
	});

	it("sends a new workspace to EC2 once today's Freestyle spend reaches the allowance, and not before", async () => {
		const allowance = { freestyleDailyAllowanceUsd: 93 };
		expect(
			await decide({ freestyleSpentTodayUsd: async () => 92.99 }, allowance),
		).toEqual({ provider: "freestyle", reason: "freestyle-has-room" });
		expect(
			await decide({ freestyleSpentTodayUsd: async () => 93 }, allowance),
		).toEqual({ provider: "ec2", reason: "freestyle-allowance" });
		// No allowance set: today's spend is never asked.
		const asked = vi.fn(async () => 1000);
		expect(await decide({ freestyleSpentTodayUsd: asked })).toEqual({
			provider: "freestyle",
			reason: "freestyle-has-room",
		});
		expect(asked).not.toHaveBeenCalled();
		// An unreadable spend is unknown: Freestyle, as with every other missing reading.
		expect(
			await decide(
				{
					freestyleSpentTodayUsd: async () => {
						throw new Error("db timeout");
					},
				},
				allowance,
			),
		).toEqual({ provider: "freestyle", reason: "freestyle-has-room" });
	});

	it("starts an owner-trial user's new workspace on EC2 with Freestyle idle, and falls back when EC2 is down", async () => {
		expect(await decide({}, { preferred: true })).toEqual({
			provider: "ec2",
			reason: "owner-trial",
		});
		expect(
			await decide({ ec2HostHealth: async () => [] }, { preferred: true }),
		).toEqual({ provider: "freestyle", reason: "ec2-unhealthy" });
		expect(
			await decide(
				{
					ec2HostHealth: async () => {
						throw new Error("hosts unreachable");
					},
				},
				{ preferred: true },
			),
		).toEqual({ provider: "freestyle", reason: "ec2-unhealthy" });
		// An unreadable spend keeps the trial off EC2, and says so.
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		expect(
			await decide(
				{
					ec2SlotHoursToday: async () => {
						throw new Error("database down");
					},
				},
				{ preferred: true },
			),
		).toEqual({ provider: "freestyle", reason: "ec2-over-budget" });
		warn.mockRestore();
		// Not preferred: unchanged, Freestyle while it has room.
		expect(await decide()).toEqual({
			provider: "freestyle",
			reason: "freestyle-has-room",
		});
	});

	it("overflows to EC2 at the Freestyle soft cap", async () => {
		// At 36 the per-user rule already holds a new machine back (cap 40 less
		// a reserve of 4), so the reason is the user's, as the guard says today.
		expect(
			await decide({
				running: async () => ({
					at: FRESH,
					platformRunning: 36,
					runningByUser: {},
				}),
			}),
		).toEqual({ provider: "ec2", reason: "user-burst" });
	});

	it("overflows to EC2 when Freestyle storage is full", async () => {
		expect(
			await decide({ storage: async () => ({ at: FRESH, fraction: 0.96 }) }),
		).toEqual({ provider: "ec2", reason: "freestyle-storage" });
	});

	it("overflows to EC2 when the user is at their Freestyle running limit", async () => {
		expect(
			await decide({
				running: async () => ({
					at: FRESH,
					platformRunning: 10,
					runningByUser: { user: { machines: 20, vcpu: 40, memoryGiB: 80 } },
				}),
			}),
		).toEqual({ provider: "ec2", reason: "user-burst" });
	});

	it("queues at the user ceiling across both providers", async () => {
		expect(
			await decide({
				running: async () => ({
					at: FRESH,
					platformRunning: 10,
					runningByUser: { user: { machines: 30, vcpu: 2, memoryGiB: 4 } },
				}),
				ec2RunningOfUser: async () => 10,
			}),
		).toEqual({ provider: "queue", reason: "user-ceiling" });
	});

	it("ignores a stale observation: Freestyle, as the guards would", async () => {
		expect(
			await decide({
				running: async () => ({
					at: STALE,
					platformRunning: 39,
					runningByUser: {},
				}),
				storage: async () => ({ at: STALE, fraction: 0.99 }),
			}),
		).toEqual({ provider: "freestyle", reason: "freestyle-has-room" });
	});

	describe("count age near the cap", () => {
		const at = (secondsAgo: number) =>
			new Date(NOW.getTime() - secondsAgo * 1000);
		const counted = (platformRunning: number, secondsAgo: number) => ({
			running: async () => ({
				at: FRESH,
				platformRunning,
				platformRunningAt: at(secondsAgo),
				runningByUser: {},
			}),
		});
		const place = (
			count: number,
			secondsAgo: number,
			log: (line: string) => void = () => {},
		) =>
			decideNewMachinePlacement({
				userId: "user",
				ec2: ec2On,
				reads: reads(counted(count, secondsAgo)),
				now: NOW,
				log,
			});

		it("trusts a fresh count, even at 35", async () => {
			const log = vi.fn();
			expect(await place(35, 20, log)).toMatchObject({ provider: "freestyle" });
			expect(log).not.toHaveBeenCalled();
		});

		it("treats a stale count at or above 30 as at the soft cap, and logs one line", async () => {
			const log = vi.fn();
			expect(await place(31, 120, log)).toMatchObject({ provider: "ec2" });
			expect(log).toHaveBeenCalledTimes(1);
			expect(JSON.parse(log.mock.calls[0][0])).toEqual({
				event: "machine.placement.stale-count",
				count: 31,
				ageSeconds: 120,
				usedAs: 36,
			});
		});

		it("leaves Freestyle alone when a stale count is far from the cap", async () => {
			const log = vi.fn();
			expect(await place(12, 300, log)).toMatchObject({
				provider: "freestyle",
				reason: "freestyle-has-room",
			});
			expect(log).not.toHaveBeenCalled();
		});

		it("keeps the 30-minute rule: a very old reading is unknown, Freestyle", async () => {
			expect(
				await decide({
					running: async () => ({
						at: STALE,
						platformRunning: 39,
						platformRunningAt: STALE,
						runningByUser: {},
					}),
				}),
			).toEqual({ provider: "freestyle", reason: "freestyle-has-room" });
		});

		it("keeps Freestyle with no reading at all", async () => {
			expect(await decide({ running: async () => null })).toEqual({
				provider: "freestyle",
				reason: "freestyle-has-room",
			});
		});
	});

	it("counts every failed read as unknown and never throws", async () => {
		const fail = async () => {
			throw new Error("database down");
		};
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		expect(
			await decide({
				running: fail,
				storage: fail,
				ec2RunningOfUser: fail,
				ec2SlotHoursToday: fail,
				ec2HostHealth: fail,
			}),
		).toEqual({ provider: "freestyle", reason: "freestyle-has-room" });
		warn.mockRestore();
	});

	it("keeps today's behaviour when the EC2 spend is unknown", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		expect(
			await decide({
				running: async () => ({
					at: FRESH,
					platformRunning: 36,
					runningByUser: {},
				}),
				ec2SlotHoursToday: async () => {
					throw new Error("no ledger");
				},
			}),
		).toEqual({ provider: "queue", reason: "user-burst" });
		warn.mockRestore();
	});

	it("keeps today's behaviour once the daily EC2 budget is spent", async () => {
		// 16 slots x 32 h at $0.32 / 16 slots = $10.24 > $10.
		const spent = { ec2SlotHoursToday: async () => 16 * 32 };
		expect(
			await decide({
				...spent,
				running: async () => ({
					at: FRESH,
					platformRunning: 36,
					runningByUser: {},
				}),
			}),
		).toEqual({ provider: "queue", reason: "user-burst" });
		expect(
			await decide({
				...spent,
				storage: async () => ({ at: FRESH, fraction: 0.97 }),
			}),
		).toEqual({ provider: "queue", reason: "freestyle-storage" });
	});

	it("queues without EC2 exactly where today's guards refuse", async () => {
		const atCap = {
			at: FRESH,
			platformRunning: 36,
			runningByUser: {},
		};
		const spent = await decide({
			running: async () => atCap,
			ec2SlotHoursToday: async () => 1_000,
		});
		expect(spent.provider).toBe("queue");
		if (spent.provider !== "queue") return;
		await expect(
			assertUserMayStart("user", async () => atCap, NOW),
		).rejects.toThrow(placementQueueMessage(spent.reason));
		// Below the cap neither holds anyone back.
		const roomy = { ...atCap, platformRunning: 10 };
		expect(await decide({ running: async () => roomy })).toEqual({
			provider: "freestyle",
			reason: "freestyle-has-room",
		});
		await expect(
			assertUserMayStart("user", async () => roomy, NOW),
		).resolves.toBeUndefined();
	});

	it("needs a host with a free slot", async () => {
		const running = async () => ({
			at: FRESH,
			platformRunning: 36,
			runningByUser: {},
		});
		expect(
			await decide({
				running,
				ec2HostHealth: async () => [
					{
						host: "http://host-a",
						health: { ...healthyHost[0].health, freeSlots: 0 },
					},
					{ host: "http://host-b", health: null },
				],
			}),
		).toEqual({ provider: "queue", reason: "user-burst" });
	});

	it("with EC2 off reads nothing and leaves today's guards to decide", async () => {
		const touched = vi.fn(async () => {
			throw new Error("must not be read");
		});
		const everyRead = {
			running: touched,
			storage: touched,
			ec2RunningOfUser: touched,
			ec2SlotHoursToday: touched,
			ec2HostHealth: touched,
		};
		expect(await decide(everyRead, { enabled: false })).toEqual({
			provider: "freestyle",
			reason: "ec2-off",
		});
		// 2026-11-30: the owner trial named the owner's development user id, so
		// production placed the owner on Freestyle with no visible reason.
		expect(
			await decide(everyRead, { userAllowed: false, preferred: true }),
		).toEqual({ provider: "freestyle", reason: "user-not-in-rollout" });
		expect(touched).not.toHaveBeenCalled();
	});
});

describe("placementQueueMessage", () => {
	it("is the guards' own calm message for each reason", () => {
		expect(placementQueueMessage("freestyle-storage")).toBe(
			STORAGE_FULL_MESSAGE,
		);
		expect(placementQueueMessage("user-burst")).toBe(WORKSPACES_BUSY_MESSAGE);
		expect(placementQueueMessage("user-ceiling")).toBe(WORKSPACES_BUSY_MESSAGE);
		expect(placementQueueMessage("freestyle-running")).toBe(
			WORKSPACES_BUSY_MESSAGE,
		);
	});
});

describe("ec2CheckoutOf", () => {
	it("clones the session's branch over https with the read token", () => {
		expect(
			ec2CheckoutOf(
				{ fullName: "acme/app", branch: "ytimesy/fix-login" },
				"ghs_token",
			),
		).toEqual({
			url: "https://github.com/acme/app.git",
			ref: "ytimesy/fix-login",
			token: "ghs_token",
		});
	});
});

describe("placeNewSessionMachine", () => {
	const session = {
		id: "11111111-2222-3333-4444-555555555555",
		userId: "user",
		projectId: "project",
	};

	function deps(placement: Placement) {
		const created: unknown[] = [];
		const saved: Array<[string, string]> = [];
		const lines: string[] = [];
		return {
			created,
			saved,
			lines,
			value: {
				decide: async () => placement,
				ec2: {
					createWorkspace: async (request: { id: string }) => {
						created.push(request);
						return WorkspaceId(request.id);
					},
				},
				checkout: async () => ({
					url: "https://github.com/acme/app.git",
					ref: "main",
					token: "ghs_token",
				}),
				saveEc2Machine: async (sessionId: string, ref: string) => {
					saved.push([sessionId, ref]);
				},
				log: (line: string) => lines.push(line),
			},
		};
	}

	it("leaves a Freestyle placement to today's path", async () => {
		const run = deps({ provider: "freestyle", reason: "user-not-in-rollout" });
		expect(await placeNewSessionMachine(session, run.value)).toBeNull();
		expect(run.created).toEqual([]);
		expect(JSON.parse(run.lines[0] ?? "")).toEqual({
			event: "machine.placement",
			session: session.id,
			provider: "freestyle",
			reason: "user-not-in-rollout",
		});
	});

	it("places a large machine on EC2 too: a workspace's memory is a ceiling, not a reservation", async () => {
		const run = deps({ provider: "ec2", reason: "owner-trial" });
		expect(
			await placeNewSessionMachine(
				{ ...session, machineSize: "large" },
				run.value,
			),
		).not.toBeNull();
		expect(run.created).toHaveLength(1);
		expect(JSON.parse(run.lines[0] ?? "")).toMatchObject({
			provider: "ec2",
			reason: "owner-trial",
		});
	});

	it("places the largest machine size on EC2 as well", async () => {
		const run = deps({ provider: "ec2", reason: "owner-trial" });
		await placeNewSessionMachine(
			{ ...session, machineSize: "extra-large" },
			run.value,
		);
		expect(run.created).toHaveLength(1);
	});

	it("creates an EC2 workspace with the checkout and names it on the chat", async () => {
		const run = deps({ provider: "ec2", reason: "freestyle-running" });
		expect(
			await placeNewSessionMachine(
				{ ...session, machineSize: "medium" },
				run.value,
			),
		).toEqual({ providerRef: "ytimesy-ag-1111111122223333" });
		expect(run.created).toEqual([
			{
				id: "ytimesy-ag-1111111122223333",
				cpu: 4,
				memoryMiB: 8192,
				diskMiB: expect.any(Number),
				checkout: {
					url: "https://github.com/acme/app.git",
					ref: "main",
					token: "ghs_token",
				},
			},
		]);
		expect(run.saved).toEqual([[session.id, "ytimesy-ag-1111111122223333"]]);
		expect(JSON.parse(run.lines[0] ?? "")).toEqual({
			event: "machine.placement",
			session: session.id,
			provider: "ec2",
			reason: "freestyle-running",
		});
		// The token is never logged.
		expect(run.lines.join("\n")).not.toContain("ghs_token");
	});

	it("throws the calm queue message for a queue placement", async () => {
		await expect(
			placeNewSessionMachine(
				session,
				deps({ provider: "queue", reason: "freestyle-storage" }).value,
			),
		).rejects.toThrow(STORAGE_FULL_MESSAGE);
		await expect(
			placeNewSessionMachine(
				session,
				deps({ provider: "queue", reason: "user-ceiling" }).value,
			),
		).rejects.toThrow(WORKSPACES_BUSY_MESSAGE);
	});

	it("falls back to Freestyle when the EC2 create fails", async () => {
		const run = deps({ provider: "ec2", reason: "freestyle-running" });
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		expect(
			await placeNewSessionMachine(session, {
				...run.value,
				ec2: {
					createWorkspace: async () => {
						throw new Error("No EC2 workspace host has a free slot.");
					},
				},
			}),
		).toBeNull();
		expect(run.saved).toEqual([]);
		warn.mockRestore();
	});

	it("falls back to Freestyle when the checkout cannot be prepared", async () => {
		const run = deps({ provider: "ec2", reason: "freestyle-running" });
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		expect(
			await placeNewSessionMachine(session, {
				...run.value,
				checkout: async () => {
					throw new Error("GitHub refused the token");
				},
			}),
		).toBeNull();
		expect(run.created).toEqual([]);
		warn.mockRestore();
	});

	describe("project templates", () => {
		const mine = ec2TemplateName("project", new Date("2026-12-03T10:00:00Z"));
		const theirs = ec2TemplateName("other", new Date("2026-12-03T10:00:00Z"));

		it("starts from the project's template when one exists", async () => {
			const run = deps({ provider: "ec2", reason: "owner-trial" });
			await placeNewSessionMachine(session, {
				...run.value,
				template: async () => mine,
			});
			expect(run.created[0]).toMatchObject({ template: mine });
		});

		it("asks for no template when none exists or the lookup fails", async () => {
			const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
			for (const template of [
				async () => null,
				async () => {
					throw new Error("database down");
				},
			]) {
				const run = deps({ provider: "ec2", reason: "owner-trial" });
				await placeNewSessionMachine(session, { ...run.value, template });
				expect(run.created[0]).not.toHaveProperty("template");
				expect(run.saved).toHaveLength(1);
			}
			warn.mockRestore();
		});

		it("never asks for a template that belongs to another project", async () => {
			const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
			const run = deps({ provider: "ec2", reason: "owner-trial" });
			await placeNewSessionMachine(session, {
				...run.value,
				template: async () => theirs,
			});
			expect(run.created[0]).not.toHaveProperty("template");
			warn.mockRestore();
		});

		it("starts from an old template and asks for a refresh, never failing the chat", async () => {
			const old = ec2TemplateName("project", new Date("2026-11-01T00:00:00Z"));
			const run = deps({ provider: "ec2", reason: "owner-trial" });
			const refresh = vi.fn(async () => {
				throw new Error("queue down");
			});
			const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
			expect(
				await placeNewSessionMachine(session, {
					...run.value,
					template: async () => old,
					refreshTemplate: refresh,
					now: () => new Date("2026-12-03T00:00:00Z"),
				}),
			).not.toBeNull();
			expect(run.created[0]).toMatchObject({ template: old });
			expect(refresh).toHaveBeenCalledTimes(1);
			warn.mockRestore();
		});

		it("asks for no refresh while the template is fresh", async () => {
			const run = deps({ provider: "ec2", reason: "owner-trial" });
			const refresh = vi.fn(async () => {});
			await placeNewSessionMachine(session, {
				...run.value,
				template: async () => mine,
				refreshTemplate: refresh,
				now: () => new Date("2026-12-04T00:00:00Z"),
			});
			expect(refresh).not.toHaveBeenCalled();
		});

		it("retries on the base image with a normal checkout when the template cannot start", async () => {
			const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
			const requests: Array<Record<string, unknown>> = [];
			const run = deps({ provider: "ec2", reason: "owner-trial" });
			const placed = await placeNewSessionMachine(session, {
				...run.value,
				template: async () => mine,
				ec2: {
					createWorkspace: async (request) => {
						requests.push(request);
						if (request.template) throw new Error("No such image");
						return WorkspaceId(request.id);
					},
				},
			});
			expect(placed).not.toBeNull();
			expect(requests).toHaveLength(2);
			expect(requests[0]).toHaveProperty("template", mine);
			expect(requests[1]).not.toHaveProperty("template");
			expect(requests[1]).toHaveProperty("checkout");
			warn.mockRestore();
		});

		it("does not look up a template for a chat that stays on Freestyle", async () => {
			const run = deps({ provider: "freestyle", reason: "ec2-off" });
			const template = vi.fn(async () => mine);
			await placeNewSessionMachine(session, { ...run.value, template });
			expect(template).not.toHaveBeenCalled();
		});
	});
});

describe("decideEnvironmentBuildProvider", () => {
	const choose = (
		overrides: Partial<PlacementReads> = {},
		ec2: Partial<typeof ec2On> = {},
	) =>
		decideEnvironmentBuildProvider({
			userId: "user",
			ec2: { ...ec2On, ...ec2 },
			reads: reads(overrides),
			now: NOW,
		});

	it("builds on EC2 where a chat would be placed there, else on Freestyle", async () => {
		expect(await choose({}, { preferred: true })).toBe("ec2");
		expect(await choose()).toBe("freestyle");
		expect(await choose({}, { enabled: false, preferred: true })).toBe(
			"freestyle",
		);
		expect(
			await choose({ ec2HostHealth: async () => [] }, { preferred: true }),
		).toBe("freestyle");
	});

	it("never queues a build: a busy platform still builds on Freestyle as before", async () => {
		expect(
			await choose({
				running: async () => ({
					at: FRESH,
					platformRunning: 39,
					runningByUser: {},
				}),
				ec2HostHealth: async () => [],
			}),
		).toBe("freestyle");
	});
});

describe("Freestyle placement reservations", () => {
	/** An atomic counter like the database row: each reserve returns its own position. */
	function counter() {
		let reserved = 0;
		return {
			reserve: async () => ++reserved,
			release: async () => {
				reserved -= 1;
			},
			held: () => reserved,
		};
	}
	const at35 = {
		running: async () => ({
			at: new Date(NOW.getTime() - 20_000),
			platformRunning: 35,
			runningByUser: {},
		}),
	};

	it("lets at most one of many concurrent placements at count 35 stay on Freestyle", async () => {
		const c = counter();
		const placements = await Promise.all(
			Array.from({ length: 30 }, () =>
				decide({
					...at35,
					reserveFreestyle: c.reserve,
					releaseFreestyle: c.release,
				}),
			),
		);
		expect(placements.filter((p) => p.provider === "freestyle")).toHaveLength(
			1,
		);
		expect(placements.filter((p) => p.provider === "ec2")).toHaveLength(29);
		// Only the placement that stayed on Freestyle keeps its reservation.
		expect(c.held()).toBe(1);
	});

	it("counts earlier reservations against the observed count", async () => {
		const placement = await decide({
			...at35,
			reserveFreestyle: async () => 3,
			releaseFreestyle: async () => {},
		});
		expect(placement.provider).toBe("ec2");
	});

	it("places on Freestyle as before when the reservation cannot be made", async () => {
		const placement = await decide({
			reserveFreestyle: async () => {
				throw new Error("db down");
			},
		});
		expect(placement.provider).toBe("freestyle");
	});

	it("treats a Freestyle that just refused a create as full, so EC2 takes the chat", async () => {
		const placement = await decideNewMachinePlacement({
			userId: "user",
			ec2: ec2On,
			reads: reads(),
			now: NOW,
			freestyleFull: true,
		});
		expect(placement).toEqual({ provider: "ec2", reason: "freestyle-running" });
	});
});

describe("capacity overflow in a burst", () => {
	/** A full observation at 60 percent of the disk, a minute old (80 machines now, 100 when the disk was last read). */
	const observed = {
		running: async () => ({
			at: new Date(NOW.getTime() - 60_000),
			platformRunning: 0,
			totalMachines: 60,
			runningByUser: {},
		}),
		storage: async () => ({
			at: new Date(NOW.getTime() - 60_000),
			fraction: 0.4,
			vmCount: 100,
		}),
	};
	function counter() {
		let reserved = 0;
		return {
			reserve: async () => ++reserved,
			release: async () => {
				reserved -= 1;
			},
		};
	}

	it("sends a 60 placement burst to EC2 once reserved machines pass 55 percent", async () => {
		const c = counter();
		const placements = [];
		// 40 percent is 1250 GiB; 55 percent is 1718.75 GiB: the 31st placement crosses it (each placement counts one default disk).
		for (let i = 0; i < 60; i++)
			placements.push(
				await decide({
					...observed,
					reserveFreestyle: c.reserve,
					releaseFreestyle: c.release,
				}),
			);
		const onFreestyle = placements.filter((p) => p.provider === "freestyle");
		expect(onFreestyle).toHaveLength(30);
		expect(placements.slice(30).every((p) => p.provider === "ec2")).toBe(true);
		expect(placements[30]).toEqual({
			provider: "ec2",
			reason: "freestyle-storage-high",
		});
	});

	it("sends new workspaces to EC2 once reserved placements bring the total to 100", async () => {
		const placement = await decide({
			running: async () => ({
				at: new Date(NOW.getTime() - 60_000),
				platformRunning: 10,
				totalMachines: 90,
				runningByUser: {},
			}),
			storage: async () => ({
				at: new Date(NOW.getTime() - 60_000),
				fraction: 0.1,
				vmCount: 90,
			}),
			reserveFreestyle: async () => 11,
			releaseFreestyle: async () => {},
		});
		expect(placement).toEqual({
			provider: "ec2",
			reason: "freestyle-machines",
		});
	});

	it("uses machines made since the full observation (the minute count) for storage", async () => {
		const placement = await decide({
			running: async () => ({
				at: new Date(NOW.getTime() - 240_000),
				platformRunning: 10,
				totalMachines: 98,
				runningByUser: {},
			}),
			// 80 machines at 50 percent when observed, 18 made since: 50% + 9.2% is over 55.
			storage: async () => ({
				at: new Date(NOW.getTime() - 240_000),
				fraction: 0.5,
				vmCount: 80,
			}),
		});
		expect(placement).toEqual({
			provider: "ec2",
			reason: "freestyle-storage-high",
		});
	});

	it("keeps Freestyle when EC2 cannot take the overflow", async () => {
		const placement = await decide(
			{
				...observed,
				storage: async () => ({ at: FRESH, fraction: 0.8, vmCount: 100 }),
			},
			{ enabled: true },
		);
		expect(placement.provider).toBe("ec2");
		const down = await decide({
			...observed,
			storage: async () => ({ at: FRESH, fraction: 0.8, vmCount: 100 }),
			ec2HostHealth: async () => [],
		});
		expect(down).toEqual({ provider: "freestyle", reason: "ec2-unavailable" });
	});
});

describe("Freestyle 429 fallback", () => {
	const session = { id: "s1", userId: "user", projectId: "p" };
	const deps = (
		decide: (u: string, avoid?: boolean) => Promise<Placement>,
	) => ({
		decide,
		ec2: { createWorkspace: async () => WorkspaceId("ec2-1") },
		checkout: async () => null,
		saveEc2Machine: async () => {},
		log: () => {},
	});

	it("asks for a placement that avoids Freestyle and starts the chat on EC2", async () => {
		const seen: (boolean | undefined)[] = [];
		const placed = await placeNewSessionMachine(
			{ ...session, avoidFreestyle: true },
			deps(async (_user, avoid) => {
				seen.push(avoid);
				return { provider: "ec2", reason: "freestyle-running" };
			}),
		);
		expect(seen).toEqual([true]);
		expect(placed).toEqual({ providerRef: "ec2-1" });
	});
});

describe("predictFreestyleSkipped", () => {
	const predict = (
		overrides: Partial<PlacementReads> = {},
		ec2: Partial<typeof ec2On> = {},
	) =>
		predictFreestyleSkipped({
			userId: "user",
			ec2: { ...ec2On, ...ec2 },
			reads: reads(overrides),
			now: NOW,
		});
	const running =
		(over: Record<string, unknown> = {}) =>
		async () => ({
			at: FRESH,
			platformRunning: 10,
			runningByUser: { user: { machines: 1, vcpu: 2, memoryGiB: 4 } },
			...over,
		});

	it("says no while Freestyle has room", async () => {
		expect(await predict()).toBe(false);
	});

	it("says yes at the running soft cap when EC2 can take it", async () => {
		expect(await predict({ running: running({ platformRunning: 36 }) })).toBe(
			true,
		);
		// Prewarm stops earlier than placement overflows: the count is up to a minute old and a burst
		// fills Freestyle within one (2026-12-05: 68 orphan copies of EC2-placed chats in one run).
		expect(await predict({ running: running({ platformRunning: 15 }) })).toBe(
			false,
		);
		expect(await predict({ running: running({ platformRunning: 16 }) })).toBe(
			true,
		);
		// Where the first turn runs is decided at placement's own cap.
		const exact = (platformRunning: number) =>
			predictFreestyleSkipped({
				userId: "user",
				ec2: ec2On,
				reads: reads({ running: running({ platformRunning }) }),
				now: NOW,
				exact: true,
			});
		expect(await exact(24)).toBe(false);
		expect(await exact(36)).toBe(true);
	});

	it("says yes at the estimated storage overflow line", async () => {
		expect(
			await predict({ storage: async () => ({ at: FRESH, fraction: 0.45 }) }),
		).toBe(true);
		expect(
			await predict({ storage: async () => ({ at: FRESH, fraction: 0.44 }) }),
		).toBe(false);
	});

	it("says yes when storage is full", async () => {
		expect(
			await predict({ storage: async () => ({ at: FRESH, fraction: 0.99 }) }),
		).toBe(true);
	});

	it("says yes at the total machine overflow line", async () => {
		expect(await predict({ running: running({ totalMachines: 80 }) })).toBe(
			true,
		);
		expect(await predict({ running: running({ totalMachines: 79 }) })).toBe(
			false,
		);
	});

	it("says yes when the user is at the per-user queue decision", async () => {
		expect(
			await predict({
				running: running({
					runningByUser: { user: { machines: 30, vcpu: 60, memoryGiB: 200 } },
				}),
			}),
		).toBe(true);
	});

	it("says no when EC2 cannot take it", async () => {
		const full = { running: running({ platformRunning: 36 }) };
		expect(await predict(full, { enabled: false })).toBe(false);
		expect(await predict(full, { userAllowed: false })).toBe(false);
		expect(await predict({ ...full, ec2HostHealth: async () => [] })).toBe(
			false,
		);
		expect(await predict({ ...full, ec2SlotHoursToday: async () => 1e9 })).toBe(
			false,
		);
		expect(
			await predict({
				...full,
				ec2HostHealth: async () => {
					throw new Error("down");
				},
			}),
		).toBe(false);
	});

	it("says no with a missing, failed or stale observation", async () => {
		expect(
			await predict({ running: async () => null, storage: async () => null }),
		).toBe(false);
		expect(
			await predict({
				running: async () => {
					throw new Error("db");
				},
				storage: async () => {
					throw new Error("db");
				},
			}),
		).toBe(false);
		expect(
			await predict({
				running: running({
					at: STALE,
					platformRunning: 40,
					totalMachines: 400,
				}),
				storage: async () => ({ at: STALE, fraction: 0.95 }),
			}),
		).toBe(false);
	});

	it("reserves nothing and creates nothing", async () => {
		const reserveFreestyle = vi.fn(async () => 1);
		const releaseFreestyle = vi.fn(async () => undefined);
		await predict({
			running: running({ platformRunning: 36 }),
			reserveFreestyle,
			releaseFreestyle,
		});
		expect(reserveFreestyle).not.toHaveBeenCalled();
		expect(releaseFreestyle).not.toHaveBeenCalled();
	});

	it("agrees with decideNewMachinePlacement on the same reads", async () => {
		for (const platformRunning of [10, 36, 40]) {
			const r = { running: running({ platformRunning }) };
			const placed = await decide(r);
			expect(await predict(r)).toBe(placed.provider === "ec2");
		}
	});
});
