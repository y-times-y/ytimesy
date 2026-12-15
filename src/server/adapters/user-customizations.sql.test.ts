import fs from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** The customizations store on PGlite with the migration as written. */
const holder = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("./database", () => ({ database: () => holder.db }));

const { readUserCustomizations, saveUserCustomizations, saveUserPartChoices } =
	await import("./user-customizations");

let db: PGlite;
beforeEach(async () => {
	db = new PGlite();
	holder.db = db;
	await db.exec(`create table public.auth_user(id text primary key);
	insert into auth_user values ('alice'),('bob');
	create role anon; create role authenticated;`);
	await db.exec(
		fs.readFileSync(
			"supabase/migrations/20261212000000_user_customizations.sql",
			"utf8",
		),
	);
});
afterEach(() => db.close());

describe("user customizations", () => {
	it("is empty for an account that saved none", async () => {
		expect(await readUserCustomizations("alice")).toEqual({ styles: [] });
	});

	it("keeps each account's bundle apart and replaces it on save", async () => {
		await saveUserCustomizations("alice", {
			styles: [{ path: "styles/a.css", css: "a{}" }],
		});
		await saveUserCustomizations("alice", {
			styles: [{ path: "styles/b.css", css: "b{}" }],
		});
		expect(await readUserCustomizations("alice")).toEqual({
			styles: [{ path: "styles/b.css", css: "b{}" }],
		});
		expect(await readUserCustomizations("bob")).toEqual({ styles: [] });
	});

	it("keeps the part choices apart: a bundle upload without them leaves them as they are", async () => {
		await saveUserPartChoices("alice", { "thread-list": "tidy:list" });
		expect(await readUserCustomizations("alice")).toEqual({
			styles: [],
			parts: { "thread-list": "tidy:list" },
		});
		await saveUserCustomizations("alice", {
			styles: [{ path: "styles/a.css", css: "a{}" }],
		});
		expect(await readUserCustomizations("alice")).toEqual({
			styles: [{ path: "styles/a.css", css: "a{}" }],
			parts: { "thread-list": "tidy:list" },
		});
		await saveUserPartChoices("alice", { "thread-list": "builtin" });
		expect((await readUserCustomizations("alice")).parts).toEqual({
			"thread-list": "builtin",
		});
		expect((await readUserCustomizations("alice")).styles).toHaveLength(1);
		await db.query(
			"insert into user_customizations(user_id,bundle) values('bob','[1,2]')",
		);
		await saveUserPartChoices("bob", { diff: "x:y" });
		expect(await readUserCustomizations("bob")).toEqual({
			styles: [],
			parts: { diff: "x:y" },
		});
	});

	it("an unreadable stored row reads as empty, never as code to apply", async () => {
		await db.query(
			"insert into user_customizations(user_id,bundle) values('bob','[1,2]')",
		);
		expect(await readUserCustomizations("bob")).toEqual({ styles: [] });
	});

	it("is closed to the Data API roles, with row level security on", async () => {
		const rls = await db.query<{ relrowsecurity: boolean }>(
			"select relrowsecurity from pg_class where relname='user_customizations'",
		);
		expect(rls.rows[0]?.relrowsecurity).toBe(true);
		const anon = await db.query<{ allowed: boolean }>(
			"select has_table_privilege('anon','user_customizations','select') as allowed",
		);
		expect(anon.rows[0]?.allowed).toBe(false);
	});
});
