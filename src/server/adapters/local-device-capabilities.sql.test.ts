import fs from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * What a computer reports (supabase/migrations/20261130110000_local_device_capabilities.sql)
 * on a real Postgres engine (PGlite): the column over the pairing migration,
 * the heartbeat that stores it, and what the owner's list reads back.
 */
const holder = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("./database", () => ({ database: () => holder.db }));

const devices = await import("./local-devices");
const { localRouteId } = await import("#/domain/local-route");

let db: PGlite;
const caps = {
	providers: ["openai" as const],
	folders: [{ name: "app", path: "/Users/a/app" }],
};

beforeEach(async () => {
	db = new PGlite();
	holder.db = db;
	await db.exec(`create table public.auth_user(id text primary key);
	create table public.agent_session(id uuid primary key,user_id text,project_id text,turn_status text,updated_at timestamptz,selected_branch text,working_branch text,parent_session_id uuid);
	create table public.api_turn(id uuid primary key,session_id uuid,user_id text,state text,
	 executor text not null default 'node' check (executor in ('node','durable-object')),created_at timestamptz default now());
	insert into auth_user values ('alice'),('bob');
	create role anon; create role authenticated;`);
	for (const file of [
		"20261121200000_local_devices.sql",
		"20261130110000_local_device_capabilities.sql",
		"20261202130000_local_device_remote_starts.sql",
		"20261202140000_local_first_hub.sql",
	])
		await db.exec(fs.readFileSync(`supabase/migrations/${file}`, "utf8"));
});
afterEach(() => db.close());

it("adds a nullable capabilities column and keeps rows that never reported", async () => {
	const id = await devices.createLocalDevice({ userId: "alice", name: "Mac" });
	const [row] = await devices.listLocalDevices("alice");
	expect(row?.id).toBe(id);
	expect(row?.capabilities).toBeNull();
});

it("a heartbeat stores what the computer offers, and one without it keeps the last", async () => {
	const id = await devices.createLocalDevice({ userId: "alice", name: "Mac" });
	await devices.touchLocalDevice("alice", id, {
		running: 0,
		capabilities: caps,
	});
	expect((await devices.listLocalDevices("alice"))[0]?.capabilities).toEqual(
		caps,
	);
	// An older app's heartbeat does not wipe it.
	await devices.touchLocalDevice("alice", id, { running: 1 });
	expect((await devices.listLocalDevices("alice"))[0]?.capabilities).toEqual(
		caps,
	);
	const next = { providers: [], folders: [] };
	await devices.touchLocalDevice("alice", id, {
		running: 0,
		capabilities: next,
	});
	expect((await devices.listLocalDevices("alice"))[0]?.capabilities).toEqual(
		next,
	);
});

it("only the owner's heartbeat writes it, and a revoked device cannot", async () => {
	const id = await devices.createLocalDevice({ userId: "alice", name: "Mac" });
	expect(
		await devices.touchLocalDevice("bob", id, {
			running: 0,
			capabilities: caps,
		}),
	).toBe(false);
	await devices.revokeLocalDevice("alice", id);
	expect(
		await devices.touchLocalDevice("alice", id, {
			running: 0,
			capabilities: caps,
		}),
	).toBe(false);
});

it("reads one device's offer for its owner only, with when it was last seen", async () => {
	const id = await devices.createLocalDevice({ userId: "alice", name: "Mac" });
	await devices.touchLocalDevice("alice", id, {
		running: 0,
		capabilities: caps,
	});
	const mine = await devices.localDeviceOffer("alice", id);
	expect(mine?.capabilities).toEqual(caps);
	expect(mine?.last_seen_at).toBeInstanceOf(Date);
	expect(await devices.localDeviceOffer("bob", id)).toBeNull();
	await devices.revokeLocalDevice("alice", id);
	expect(await devices.localDeviceOffer("alice", id)).toBeNull();
});

it("refuses a capabilities value that is not an object", async () => {
	const id = await devices.createLocalDevice({ userId: "alice", name: "Mac" });
	await expect(
		db.query("update local_device set capabilities='[1]'::jsonb where id=$1", [
			id,
		]),
	).rejects.toThrow();
});

describe("starting a chat on a computer (server check)", () => {
	const place = { deviceId: "", folder: "/Users/a/app" };
	const model = localRouteId("openai", "gpt-6.2-sol");
	async function device(seenAgoMs: number, offer: object | null = caps) {
		const id = await devices.createLocalDevice({
			userId: "alice",
			name: "Mac",
		});
		await db.query(
			"update local_device set last_seen_at=now()-($2::int*interval '1 millisecond'),capabilities=$3::jsonb where id=$1",
			[id, seenAgoMs, offer ? JSON.stringify(offer) : null],
		);
		return { ...place, deviceId: id };
	}
	it("accepts an online computer's reported folder and model", async () => {
		await expect(
			devices.assertLocalPlaceAllowed("alice", await device(5_000), model),
		).resolves.toBeUndefined();
	});
	it("refuses another user's computer", async () => {
		await expect(
			devices.assertLocalPlaceAllowed("bob", await device(5_000), model),
		).rejects.toThrow(/not paired/);
	});
	it("refuses an offline computer", async () => {
		await expect(
			devices.assertLocalPlaceAllowed("alice", await device(300_000), model),
		).rejects.toThrow(/offline/);
	});
	it("refuses a folder or a model the computer did not report", async () => {
		const there = await device(5_000);
		await expect(
			devices.assertLocalPlaceAllowed(
				"alice",
				{ ...there, folder: "/etc" },
				model,
			),
		).rejects.toThrow(/folder/);
		await expect(
			devices.assertLocalPlaceAllowed(
				"alice",
				there,
				localRouteId("anthropic", "claude-x"),
			),
		).rejects.toThrow(/model/);
	});
	it("trusts an online computer on an older app that reported nothing", async () => {
		await expect(
			devices.assertLocalPlaceAllowed(
				"alice",
				await device(5_000, null),
				model,
			),
		).resolves.toBeUndefined();
	});
});
