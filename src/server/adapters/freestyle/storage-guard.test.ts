import { describe, expect, it } from "vitest";
import { isMachineRefusalThatPasses } from "#/domain/turn-interruption";
import { machineFailureKind } from "./machine-failure";
import {
	assertStorageHasRoom,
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
			runningByUser: { u1: userRunning },
		});
	it("holds a user at the hard cap or past the burst on a busy platform, with the calm queued message", async () => {
		const error = await assertUserMayStart("u1", reading(20, 5), now).catch(
			(e) => e,
		);
		expect(error.message).toBe(WORKSPACES_BUSY_MESSAGE);
		expect(machineFailureKind(error)).toBe("quota");
		await expect(assertUserMayStart("u1", reading(8, 33), now)).rejects.toThrow(
			WORKSPACES_BUSY_MESSAGE,
		);
	});
	it("lets a user under their base through, and a burst while the platform has room", async () => {
		await expect(
			assertUserMayStart("u1", reading(3, 30), now),
		).resolves.toBeUndefined();
		await expect(
			assertUserMayStart("u1", reading(8, 20), now),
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
