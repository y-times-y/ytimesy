import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadUserId, TEST_ACCOUNT_ID } from "#/domain/test-account";

/** Which rows are a real person's, and which our own test accounts', on a real Postgres. */
const holder = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("./database", () => ({ database: () => holder.db }));

import {
	interruptionRowsSince,
	turnsCreatedOnDay,
} from "./interruption-events";

let db: PGlite;
const id = (n: number) =>
	`10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const USERS = ["person", TEST_ACCOUNT_ID, loadUserId(7), "canary-user"];

beforeEach(async () => {
	db = new PGlite();
	holder.db = db;
	await db.exec(`create table agent_session(id uuid primary key, user_id text not null);
	 create table api_turn(user_id text not null, created_at timestamptz not null);
	 create table canary_config(singleton boolean primary key default true, user_id text not null);
	 create table interruption_event(at timestamptz not null default now(), kind text, session_id text,
	  cause text default 'x', recovered boolean default false, user_visible boolean default true);
	 insert into canary_config(user_id) values ('canary-user');`);
	for (const [n, user] of USERS.entries()) {
		await db.query("insert into agent_session values ($1,$2)", [id(n), user]);
		await db.query(
			"insert into interruption_event(kind,session_id) values ($1,$2)",
			[user, id(n)],
		);
		await db.query("insert into api_turn values ($1,'2026-12-30T10:00:00Z')", [
			user,
		]);
	}
	// A chat that is gone, and a row that is about no chat (a machine's slug).
	await db.query(
		"insert into interruption_event(kind,session_id) values ('gone',$1),('slug','vm-1'),('none',null)",
		[id(99)],
	);
});
afterEach(() => db.close());

it("marks our test accounts, and counts what it cannot place as a person's", async () => {
	const rows = await interruptionRowsSince(8);
	expect(Object.fromEntries(rows.map((row) => [row.kind, row.test]))).toEqual({
		person: false,
		[TEST_ACCOUNT_ID]: true,
		[loadUserId(7)]: true,
		"canary-user": true,
		gone: false,
		slug: false,
		none: false,
	});
	const person = rows.find((row) => row.kind === "person");
	expect(person?.person).toMatch(/^[0-9a-f]{8}$/);
	expect(rows.find((row) => row.kind === "gone")?.person).toBeNull();
	expect(JSON.stringify(rows)).not.toContain(id(0));
});

it("counts only real people's turns, with or without a canary", async () => {
	expect(await turnsCreatedOnDay("2026-12-30")).toBe(1);
	await db.exec("delete from canary_config");
	expect(await turnsCreatedOnDay("2026-12-30")).toBe(2);
});
