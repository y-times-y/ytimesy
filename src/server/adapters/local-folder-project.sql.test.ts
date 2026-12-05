import fs from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, expect, it } from "vitest";

/** Migration 20261205000000: the folder project's shape, on the table as it was (PGlite). */
let db: PGlite;
beforeEach(async () => {
	db = new PGlite();
	await db.exec(`create schema if not exists public;
	create table public.project (
	 id uuid primary key, user_id text not null,
	 repository_id bigint not null check (repository_id > 0),
	 installation_id bigint not null check (installation_id > 0),
	 full_name text not null, branch text not null,
	 repository_set_key text not null default '',
	 unique(user_id,repository_id,repository_set_key));
	create table public.project_repository(project_id uuid, repository_id bigint not null);
	create function public.sync_primary_project_repository() returns trigger language plpgsql as $$
	begin
	  if new.repository_set_key='' then
	    insert into project_repository(project_id,repository_id) values(new.id,new.repository_id);
	  end if;
	  return new;
	end; $$;
	create trigger project_primary_repository after insert on public.project
	 for each row execute function public.sync_primary_project_repository();
	insert into public.project(id,user_id,repository_id,installation_id,full_name,branch)
	 values('00000000-0000-0000-0000-000000000001','u',5,6,'me/web','main');`);
	await db.exec(
		fs.readFileSync(
			"supabase/migrations/20261205000000_local_folder_project.sql",
			"utf8",
		),
	);
});
afterEach(() => db.close());

it("leaves every existing project a repository project", async () => {
	const row = (await db.query("select kind,local_folder_id from project"))
		.rows[0];
	expect(row).toEqual({ kind: "repository", local_folder_id: null });
});

it("takes a folder row without a repository, and the primary-repository trigger skips it", async () => {
	await db.query(
		`insert into project(id,user_id,full_name,branch,kind,local_folder_id,repository_set_key)
		 values('00000000-0000-0000-0000-000000000002','u','shop-app','','folder','folder:aa','folder:x')`,
	);
	const repos = await db.query("select project_id from project_repository");
	expect(repos.rows).toHaveLength(1);
});

it("still requires a repository on a repository row, and a handle on a folder row", async () => {
	await expect(
		db.query(
			"insert into project(id,user_id,full_name,branch) values('00000000-0000-0000-0000-000000000003','u','x','main')",
		),
	).rejects.toThrow();
	await expect(
		db.query(
			`insert into project(id,user_id,full_name,branch,kind,repository_set_key)
			 values('00000000-0000-0000-0000-000000000004','u','x','','folder','folder:y')`,
		),
	).rejects.toThrow();
});

it("allows one project per opaque handle for a user", async () => {
	const insert = (id: string, set: string) =>
		db.query(
			`insert into project(id,user_id,full_name,branch,kind,local_folder_id,repository_set_key)
			 values($1,'u','a','','folder','folder:same',$2)`,
			[id, set],
		);
	await insert("00000000-0000-0000-0000-000000000005", "folder:1");
	await expect(
		insert("00000000-0000-0000-0000-000000000006", "folder:2"),
	).rejects.toThrow();
});
