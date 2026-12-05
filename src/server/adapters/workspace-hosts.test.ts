import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it, vi } from "vitest";

let db: PGlite;
vi.mock("./database", () => ({
	database: () => ({
		query: async (sql: string, params: unknown[]) => db.query(sql, params),
	}),
}));

import {
	claimWorkspaceHostSlot,
	consumeWorkspaceHostEnrollment,
	liveWorkspaceHostUrls,
	recordWorkspaceHostHeartbeat,
	workspaceHostActive,
} from "./workspace-hosts";

const migration = readFileSync(
	join(
		import.meta.dirname,
		"../../../supabase/migrations/20261129200000_workspace_host.sql",
	),
	"utf8",
);
const slots = Array.from({ length: 10 }, (_, at) => ({
	slot: at + 1,
	hostname: `host-${at + 1}.ws.example.test`,
}));
const instance = (n: number) =>
	`i-${n.toString(16).padStart(17, "0")}` as const;

beforeEach(async () => {
	db = new PGlite();
	// The migration runs in Supabase's transaction (set local needs one).
	await db.exec(`create role anon; create role authenticated;
		begin; ${migration}; commit;`);
});

async function silence(hostId: string, seconds: number) {
	await db.query(
		`update workspace_host set last_seen_at=now() - make_interval(secs => $2) where id=$1`,
		[hostId, seconds],
	);
}

describe("workspace host slots", () => {
	it("gives a new instance the lowest free slot, and the same one when it enrolls again", async () => {
		const first = await claimWorkspaceHostSlot(instance(1), slots);
		const second = await claimWorkspaceHostSlot(instance(2), slots);
		expect(first).toMatchObject({ kind: "claimed", slot: 1 });
		expect(second).toMatchObject({ kind: "claimed", slot: 2 });
		const again = await claimWorkspaceHostSlot(instance(1), slots);
		expect(again).toEqual(first);
		expect(first.kind === "claimed" && first.hostname).toBe(
			"host-1.ws.example.test",
		);
	});

	it("answers full when all 10 slots are held, and reuses a slot silent for 2 minutes", async () => {
		const held = [];
		for (let n = 1; n <= 10; n++)
			held.push(await claimWorkspaceHostSlot(instance(n), slots));
		expect(await claimWorkspaceHostSlot(instance(11), slots)).toEqual({
			kind: "full",
		});
		const fourth = held[3];
		if (fourth?.kind !== "claimed") throw new Error("not claimed");
		// 90 s of silence is not enough.
		await silence(fourth.hostId, 90);
		expect(await claimWorkspaceHostSlot(instance(11), slots)).toEqual({
			kind: "full",
		});
		await silence(fourth.hostId, 121);
		const reused = await claimWorkspaceHostSlot(instance(11), slots);
		expect(reused).toMatchObject({ kind: "claimed", slot: 4 });
		// The silent host lost its slot: its heartbeat is refused, it must enroll again.
		expect(
			await recordWorkspaceHostHeartbeat(fourth.hostId, {
				capacity: 16,
				freeSlots: 16,
				version: "v",
			}),
		).toBe(false);
		expect(await workspaceHostActive(fourth.hostId)).toBe(false);
	});

	it("refuses a revoked instance for good", async () => {
		const claimed = await claimWorkspaceHostSlot(instance(1), slots);
		if (claimed.kind !== "claimed") throw new Error("not claimed");
		await db.query("update workspace_host set revoked_at=now() where id=$1", [
			claimed.hostId,
		]);
		expect(await claimWorkspaceHostSlot(instance(1), slots)).toEqual({
			kind: "revoked",
		});
		expect(await workspaceHostActive(claimed.hostId)).toBe(false);
	});

	it("a heartbeat carries the slot's current hostname, so a host enrolled under an old name is reached at the new one", async () => {
		const a = await claimWorkspaceHostSlot(instance(1), slots);
		if (a.kind !== "claimed") throw new Error("not claimed");
		await recordWorkspaceHostHeartbeat(
			a.hostId,
			{ capacity: 16, freeSlots: 16, version: "workspace-host-v1/1.0.0" },
			"host-1-ws.example.test",
		);
		expect(await liveWorkspaceHostUrls()).toEqual([
			"https://host-1-ws.example.test",
		]);
	});

	it("records heartbeats and lists only hosts seen in the last 2 minutes", async () => {
		const a = await claimWorkspaceHostSlot(instance(1), slots);
		const b = await claimWorkspaceHostSlot(instance(2), slots);
		if (a.kind !== "claimed" || b.kind !== "claimed")
			throw new Error("not claimed");
		expect(
			await recordWorkspaceHostHeartbeat(a.hostId, {
				capacity: 16,
				freeSlots: 12,
				version: "workspace-host-v1/1.0.0",
			}),
		).toEqual({ hosts: 1, capacity: 16, freeSlots: 12 });
		const row = await db.query<{ free_slots: number; version: string }>(
			"select free_slots, version from workspace_host where id=$1",
			[a.hostId],
		);
		expect(row.rows[0]).toEqual({
			free_slots: 12,
			version: "workspace-host-v1/1.0.0",
		});
		await silence(b.hostId, 150);
		expect(await liveWorkspaceHostUrls()).toEqual([
			"https://host-1.ws.example.test",
		]);
	});
});

describe("the fleet totals a heartbeat answers with", () => {
	it("sums hosts heard in the last 2 minutes and leaves out a silent one", async () => {
		const hosts = [];
		for (const n of [1, 2, 3]) {
			const claimed = await claimWorkspaceHostSlot(instance(n), slots);
			if (claimed.kind !== "claimed") throw new Error("not claimed");
			hosts.push(claimed);
		}
		const beat = (id: string, capacity: number, freeSlots: number) =>
			recordWorkspaceHostHeartbeat(id, {
				capacity,
				freeSlots,
				version: "v",
			});
		await beat((hosts[0] as { hostId: string }).hostId, 40, 30);
		await beat((hosts[1] as { hostId: string }).hostId, 50, 5);
		await silence((hosts[1] as { hostId: string }).hostId, 150);
		const third = await beat((hosts[2] as { hostId: string }).hostId, 60, 20);
		expect(third).toEqual({ hosts: 2, capacity: 100, freeSlots: 50 });
	});
});

describe("workspace host enrollment replay", () => {
	it("accepts a signature once", async () => {
		const expires = new Date(Date.now() + 20 * 60_000);
		expect(await consumeWorkspaceHostEnrollment("a".repeat(64), expires)).toBe(
			true,
		);
		expect(await consumeWorkspaceHostEnrollment("a".repeat(64), expires)).toBe(
			false,
		);
		expect(await consumeWorkspaceHostEnrollment("b".repeat(64), expires)).toBe(
			true,
		);
	});
});
