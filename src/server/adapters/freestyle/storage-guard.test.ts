import { describe, expect, it } from "vitest";
import { PLATFORM_LIMITS } from "#/domain/platform-limits";
import { isMachineRefusalThatPasses } from "#/domain/turn-interruption";
import { machineFailureKind } from "./machine-failure";
import {
	assertStorageHasRoom,
	assertUserMayGrow,
	assertUserMayStart,
	STORAGE_FULL_MESSAGE,
	WORKSPACES_BUSY_MESSAGE,
} from "./storage-guard";

const now = new Date("2026-11-26T12:00:00Z");
const at = (minutesAgo: number) =>
	new Date(now.getTime() - minutesAgo * 60_000);

describe("assertStorageHasRoom", () => {
	it("refuses above 95% with the calm message, classified as a quota wait", async () => {
		const error = await assertStorageHasRoom(
			async () => ({ at: at(1), fraction: 0.96 }),
			now,
		).catch((e) => e);
		expect(error.message).toBe(STORAGE_FULL_MESSAGE);
		expect(machineFailureKind(error)).toBe("quota");
	});
	it("allows at 94%", async () => {
		await expect(
			assertStorageHasRoom(async () => ({ at: at(1), fraction: 0.94 }), now),
		).resolves.toBeUndefined();
	});
	it("allows when the reading is stale, missing or unreadable", async () => {
		await expect(
			assertStorageHasRoom(async () => ({ at: at(120), fraction: 0.99 }), now),
		).resolves.toBeUndefined();
		await expect(
			assertStorageHasRoom(async () => null, now),
		).resolves.toBeUndefined();
		await expect(
			assertStorageHasRoom(async () => {
				throw new Error("db");
			}, now),
		).resolves.toBeUndefined();
	});
});

describe("assertUserMayStart", () => {
	const reading =
		(userRunning: number, platformRunning: number, ageMin = 1) =>
		async () => ({
			at: at(ageMin),
			platformRunning,
			runningByUser: {
				u1: {
					machines: userRunning,
					vcpu: userRunning * 4,
					memoryGiB: userRunning * 8,
				},
			},
		});
	it("holds a user at the flat 20, or any user when the platform is at its cap less the reserve, with the calm queued message", async () => {
		const error = await assertUserMayStart("u1", reading(20, 5), now).catch(
			(e) => e,
		);
		expect(error.message).toBe(WORKSPACES_BUSY_MESSAGE);
		expect(machineFailureKind(error)).toBe("quota");
		await expect(assertUserMayStart("u1", reading(8, 36), now)).rejects.toThrow(
			WORKSPACES_BUSY_MESSAGE,
		);
	});
	it("lets a user under 20 through at any platform load below the reserve", async () => {
		await expect(
			assertUserMayStart("u1", reading(3, 30), now),
		).resolves.toBeUndefined();
		await expect(
			assertUserMayStart("u1", reading(8, 33), now),
		).resolves.toBeUndefined();
	});
	it("allows when the reading is stale, missing or unreadable", async () => {
		await expect(
			assertUserMayStart("u1", reading(20, 40, 120), now),
		).resolves.toBeUndefined();
		await expect(
			assertUserMayStart("u1", async () => null, now),
		).resolves.toBeUndefined();
		await expect(
			assertUserMayStart(
				"u1",
				async () => {
					throw new Error("db");
				},
				now,
			),
		).resolves.toBeUndefined();
	});
});

describe("our own holds are a calm, retried status for the turn, not a failure", () => {
	it.each([STORAGE_FULL_MESSAGE, WORKSPACES_BUSY_MESSAGE])("%s", (message) => {
		const cause = Object.assign(new Error(message), {
			name: "WorkspaceProvisionError",
			detail: message,
		});
		expect(isMachineRefusalThatPasses(cause)).toBe(true);
	});
});

describe("assertUserMayStart counts vCPU and memory", () => {
	it("holds a user whose running machines already use their vCPU budget", async () => {
		const read = async () => ({
			at: at(1),
			platformRunning: 5,
			runningByUser: { u1: { machines: 3, vcpu: 46, memoryGiB: 24 } },
		});
		await expect(assertUserMayStart("u1", read, now)).rejects.toThrow(
			WORKSPACES_BUSY_MESSAGE,
		);
	});
});

describe("assertStorageHasRoom and least recently used eviction", () => {
	it("still allows between the eviction threshold and the 95% refusal: eviction makes room, it never holds a user back", async () => {
		await expect(
			assertStorageHasRoom(
				async () => ({
					at: at(1),
					fraction: PLATFORM_LIMITS.lruEvictAtStorageFraction,
				}),
				now,
			),
		).resolves.toBeUndefined();
	});
});

describe("assertUserMayGrow", () => {
	const medium = { cpu: 4, memory: 8192 };
	const large = { cpu: 4, memory: 16384 };
	const reading =
		(memoryGiB: number, ageMin = 1) =>
		async () => ({
			at: at(ageMin),
			runningByUser: { u1: { machines: 1, vcpu: 4, memoryGiB } },
		});
	const cap = PLATFORM_LIMITS.userRunningMemoryGiBHard;
	it("counts only what the machine adds to the person's running memory", async () => {
		await expect(
			assertUserMayGrow("u1", medium, large, reading(cap - 8), now),
		).resolves.toBeUndefined();
		await expect(
			assertUserMayGrow("u1", medium, large, reading(cap - 7), now),
		).rejects.toThrow("memory or CPU");
	});
	it("allows when the reading is stale", async () => {
		await expect(
			assertUserMayGrow("u1", medium, large, reading(cap, 600), now),
		).resolves.toBeUndefined();
	});
});
