import fs from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/**
 * The per-release health (docs/quiet-failures.md, "Per release") on a real
 * Postgres engine (PGlite): the desktop's errors per active user, by version
 * and kind, from quiet_failure_event and the paired computers (local_device).
 */
const holder = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("./database", () => ({ database: () => holder.db }));

const { summarizeDesktopReleases } = await import("./quiet-failures");

let db: PGlite;

beforeEach(async () => {
	db = new PGlite();
	holder.db = db;
	await db.exec(`create table public.auth_user(id text primary key);
	create table public.agent_session(id uuid primary key,user_id text,project_id text,turn_status text,updated_at timestamptz,selected_branch text,working_branch text,parent_session_id uuid);
	create table public.api_turn(id uuid primary key,session_id uuid,user_id text,state text,
	 executor text not null default 'node' check (executor in ('node','durable-object')),created_at timestamptz default now());
	insert into auth_user values ('a'),('b'),('c'),('d'),('e');
	create role anon; create role authenticated;`);
	for (const file of [
		"20261121200000_local_devices.sql",
		"20261212140000_quiet_failure_event.sql",
	])
		await db.exec(fs.readFileSync(`supabase/migrations/${file}`, "utf8"));
});
afterEach(() => db.close());

const device = (
	user: string,
	version: string | null,
	seen: string,
	revoked = false,
) =>
	db.query(
		`insert into local_device(id,user_id,name,version,last_seen_at,revoked_at)
		 values (gen_random_uuid(),$1,'Mac',$2,now() - $3::interval,$4)`,
		[user, version, seen, revoked ? new Date() : null],
	);
const failure = (
	kind: string,
	version: string | null,
	options: {
		field?: string;
		at?: string;
		client?: string;
		reporter?: string;
	} = {},
) =>
	db.query(
		`insert into quiet_failure_event(reporter,kind,control,field,build,client,client_version,route_kind,at)
		 values ($1,$2,'none',$3,'b1',$4,$5,'desktop:main',now() - $6::interval)`,
		[
			options.reporter ?? "r1",
			kind,
			options.field ?? null,
			options.client ?? "desktop",
			version,
			options.at ?? "1 hour",
		],
	);

it("errors per active user, by version and kind, in the window", async () => {
	// 0.3.0: three people active (one with two computers), 0.2.0: two.
	await device("a", "0.3.0", "1 hour");
	await device("b", "0.3.0", "2 hours");
	await device("b", "0.3.0", "3 hours");
	await device("c", "desktop-0.3.0", "5 hours");
	await device("d", "0.2.0", "1 hour");
	await device("e", "0.2.0", "1 hour");
	// Not counted: revoked, seen before the window, no version.
	await device("e", "0.3.0", "1 hour", true);
	await device("d", "0.3.0", "4 days");
	await device("e", null, "1 hour");

	await failure("tool-failed", "0.3.0", { field: "invalid-input" });
	await failure("tool-failed", "0.3.0", { field: "invalid-input" });
	await failure("main-error", "0.3.0", { field: "uncaught-exception" });
	await failure("page-error", "0.2.0");
	// Not counted: a command that exited non-zero, the web, before the window.
	await failure("tool-failed", "0.3.0", { field: "exit-nonzero" });
	await failure("page-error", null, { client: "web" });
	await failure("page-error", "0.2.0", { at: "4 days" });

	expect(await summarizeDesktopReleases(24)).toEqual([
		{
			version: "0.3.0",
			activeUsers: 3,
			errors: 3,
			kinds: { "main-error": 1, "tool-failed": 2 },
		},
		{
			version: "0.2.0",
			activeUsers: 2,
			errors: 1,
			kinds: { "page-error": 1 },
		},
	]);
});

it("a version with errors but no paired computer seen still shows (0 active users)", async () => {
	await failure("main-error", "0.1.0");
	expect(await summarizeDesktopReleases(24)).toEqual([
		{
			version: "0.1.0",
			activeUsers: 0,
			errors: 1,
			kinds: { "main-error": 1 },
		},
	]);
});
