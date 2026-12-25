import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

export const WAKE_USER = "user-1";
export const WAKE_CHAT = "00000000-0000-4000-8000-000000000001";
export const OTHER_CHAT = "00000000-0000-4000-8000-000000000002";
export const STRANGER_CHAT = "00000000-0000-4000-8000-000000000003";
export const WAKE_PROJECT = "00000000-0000-4000-8000-0000000000aa";

/** The real migration over the few columns it stands on (tests only). */
export async function chatWakeDb() {
	const db = new PGlite();
	await db.exec(`create role anon; create role authenticated;
		create table auth_user(id text primary key);
		create table project(id uuid primary key, user_id text not null, archived_at timestamptz);
		create table project_repository(project_id uuid not null, repository_id bigint not null, installation_id bigint not null, full_name text not null, position integer not null);
		create table agent_session(id uuid primary key, user_id text not null, project_id uuid, archived_at timestamptz, parent_session_id uuid);
		create table ysq_wake_state(project_id text primary key, user_id text, timezone text, last_wake_at double precision not null default 0);
		insert into auth_user values('${WAKE_USER}'),('stranger');
		insert into project values('${WAKE_PROJECT}','${WAKE_USER}');
		insert into project_repository values('${WAKE_PROJECT}',7,9,'acme/shop',0);
		insert into agent_session values('${WAKE_CHAT}','${WAKE_USER}','${WAKE_PROJECT}'),('${OTHER_CHAT}','${WAKE_USER}','${WAKE_PROJECT}'),('${STRANGER_CHAT}','stranger',null);`);
	await db.exec(
		readFileSync("supabase/migrations/20261226000000_chat_wakes.sql", "utf8"),
	);
	return db;
}
