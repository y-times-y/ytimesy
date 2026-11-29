import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PLATFORM_LIMITS } from "#/domain/platform-limits";
import {
	fleetAtRunningCap,
	IDLE_SESSION_MACHINES_SQL,
	makeRoomCandidates,
	makeRoomForRefusal,
	pauseIdleMachinesForRoom,
} from "./make-room";

const running = (id: string, lastNetworkActivity: string | null) => ({
	id,
	lastNetworkActivity,
});

describe("which running machines make room", () => {
	it("takes only machines without a turn, the longest idle first", () => {
		expect(
			makeRoomCandidates(
				[
					running("vm-busy", "2026-11-29T09:00:00Z"),
					running("vm-recent", "2026-11-29T11:00:00Z"),
					running("vm-oldest", "2026-11-29T08:00:00Z"),
					running("vm-unknown", null),
				],
				new Map([
					["vm-recent", "u1"],
					["vm-oldest", "u2"],
					["vm-unknown", "u3"],
				]),
			).map((machine) => machine.vm),
		).toEqual(["vm-unknown", "vm-oldest", "vm-recent"]);
	});
});

describe("a make-room pass", () => {
	const machines = [
		running("vm-a", "2026-11-29T08:00:00Z"),
		running("vm-b", "2026-11-29T09:00:00Z"),
		running("vm-c", "2026-11-29T10:00:00Z"),
	];
	const idle = new Map([
		["vm-a", "u"],
		["vm-b", "u"],
		["vm-c", "u"],
	]);

	it("pauses at most the limit, skipping machines the pause guards keep running", async () => {
		const tried: string[] = [];
		const paused = await pauseIdleMachinesForRoom({
			listRunning: async () => machines,
			idleSessionMachines: async () => idle,
			tryPause: async (vm) => {
				tried.push(vm.vm);
				return vm.vm === "vm-a" ? "skipped" : "paused";
			},
			max: 2,
			deadline: () => false,
		});
		expect(paused).toBe(2);
		expect(tried).toEqual(["vm-a", "vm-b", "vm-c"]);
	});

	it("stops trying once its time is up", async () => {
		let expired = false;
		const tryPause = vi.fn(async () => {
			expired = true;
			return "skipped" as const;
		});
		expect(
			await pauseIdleMachinesForRoom({
				listRunning: async () => machines,
				idleSessionMachines: async () => idle,
				tryPause,
				max: 2,
				deadline: () => expired,
			}),
		).toBe(0);
		expect(tryPause).toHaveBeenCalledTimes(1);
	});

	it("asks the database only about running machines, and not at all when none run", async () => {
		const idleSessionMachines = vi.fn(async () => idle);
		expect(
			await pauseIdleMachinesForRoom({
				listRunning: async () => [],
				idleSessionMachines,
				tryPause: async () => "paused",
				max: 2,
				deadline: () => false,
			}),
		).toBe(0);
		expect(idleSessionMachines).not.toHaveBeenCalled();
	});
});

describe("the idle-machine query", () => {
	let db: PGlite;
	beforeEach(async () => {
		db = new PGlite();
		await db.exec(`create table agent_session(id uuid primary key, user_id text,
		   provider_ref text, chat_role text, status text, turn_status text not null default 'idle');
		 create table workspace(provider_ref text);
		 create table environment_build(provider_ref text);
		 create table workspace_retention(vm_id text, phase text);
		 insert into agent_session(id,user_id,provider_ref,chat_role,status,turn_status) values
		  ('10000000-0000-4000-8000-000000000001','u1','vm-idle',null,'idle','idle'),
		  ('10000000-0000-4000-8000-000000000002','u1','vm-running',null,'idle','running'),
		  ('10000000-0000-4000-8000-000000000003','u1','vm-queued',null,'queued','idle'),
		  ('10000000-0000-4000-8000-000000000004','u1','vm-canary','canary','idle','idle'),
		  ('10000000-0000-4000-8000-000000000005','u1','vm-template',null,'idle','idle'),
		  ('10000000-0000-4000-8000-000000000006','u1','vm-build',null,'idle','idle'),
		  ('10000000-0000-4000-8000-000000000007','u2','vm-shared',null,'idle','idle'),
		  ('10000000-0000-4000-8000-000000000008','u2','vm-shared',null,'idle','running'),
		  ('10000000-0000-4000-8000-000000000009','u1','vm-retiring',null,'idle','idle');
		 insert into workspace values ('vm-template');
		 insert into environment_build values ('vm-build');
		 insert into workspace_retention values ('vm-retiring','snapshotting');`);
	});
	afterEach(() => db.close());

	it("names only chat machines with no running or queued turn: no canary, template, build or retiring machine", async () => {
		const all = [
			"vm-idle",
			"vm-running",
			"vm-queued",
			"vm-canary",
			"vm-template",
			"vm-build",
			"vm-shared",
			"vm-retiring",
			"vm-not-in-db",
		];
		const result = await db.query<{ provider_ref: string; user_id: string }>(
			IDLE_SESSION_MACHINES_SQL,
			[all],
		);
		expect(result.rows).toEqual([{ provider_ref: "vm-idle", user_id: "u1" }]);
	});
});

describe("when a refusal is the running cap", () => {
	const now = new Date("2026-11-29T12:00:00Z");
	const minutesAgo = (minutes: number) =>
		new Date(now.getTime() - minutes * 60_000);
	const atCap =
		PLATFORM_LIMITS.platformRunningCap - PLATFORM_LIMITS.platformReserve;

	it("trusts a fresh fleet reading at the cap less the reserve, never a stale or missing one", () => {
		expect(
			fleetAtRunningCap({ at: minutesAgo(5), platformRunning: atCap }, now),
		).toBe(true);
		expect(
			fleetAtRunningCap({ at: minutesAgo(5), platformRunning: atCap - 1 }, now),
		).toBe(false);
		expect(
			fleetAtRunningCap({ at: minutesAgo(31), platformRunning: 40 }, now),
		).toBe(false);
		expect(fleetAtRunningCap(null, now)).toBe(false);
	});

	it("makes room for a refusal the provider named the running cap without reading the fleet", async () => {
		const fleetReading = vi.fn(async () => null);
		const pass = vi.fn(async () => 2);
		expect(
			await makeRoomForRefusal("provider-named", {
				fleetReading,
				pass,
				now: () => now,
			}),
		).toBe(2);
		expect(fleetReading).not.toHaveBeenCalled();
	});

	it("makes room for an unnamed account limit only while the fleet reads at the cap", async () => {
		const pass = vi.fn(async () => 1);
		const at = (platformRunning: number) =>
			makeRoomForRefusal("account-limit", {
				fleetReading: async () => ({ at: minutesAgo(2), platformRunning }),
				pass,
				now: () => now,
			});
		expect(await at(38)).toBe(1);
		expect(pass).toHaveBeenCalledTimes(1);
		// The disk cap answers with the same LIMIT_EXCEEDED: pausing frees no disk.
		expect(await at(12)).toBe(0);
		expect(pass).toHaveBeenCalledTimes(1);
	});
});
