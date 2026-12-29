import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

let db: PGlite;
vi.mock("../src/server/adapters/database", () => ({
	database: () => ({
		query: async (sql: string, values: unknown[] = []) => {
			const result = await db.query(sql, values);
			return { ...result, rowCount: result.affectedRows ?? result.rows.length };
		},
	}),
}));

import {
	claimAgentTaskEvent,
	claimWaitingAgentTaskEvents,
} from "../src/server/adapters/agent-task-events";

const lead = randomUUID();
const otherLead = randomUUID();
const user = randomUUID();

/** One report; `at` orders them, `held` puts its next try in the future. */
async function report(
	at: number,
	fields: { parent?: string; status?: string; held?: boolean } = {},
) {
	const id = randomUUID();
	const child = randomUUID();
	await db.query(
		"insert into agent_session(id,user_id) values($1,$2) on conflict do nothing",
		[child, user],
	);
	await db.query(
		`insert into agent_task_event(id,user_id,parent_session_id,child_session_id,event_type,dedupe_key,payload,status,available_at,created_at)
		 values($1,$2,$3,$4,'completed',gen_random_uuid()::text,$5::jsonb,$6,now()+make_interval(secs=>$7),now()+make_interval(secs=>$8))`,
		[
			id,
			user,
			fields.parent ?? lead,
			child,
			JSON.stringify({ message: `report ${at}` }),
			fields.status ?? "pending",
			fields.held ? 15 : -60,
			at - 100,
		],
	);
	return id;
}

beforeAll(async () => {
	db = new PGlite();
	await db.exec(`
		create role anon; create role authenticated;
		create table auth_user(id text primary key);
		create table agent_session(id uuid primary key, user_id text);
	`);
	await db.exec(
		await readFile(
			"supabase/migrations/20260921231000_agent_task_events.sql",
			"utf8",
		),
	);
	await db.query("insert into auth_user(id) values($1)", [user]);
	await db.query(
		"insert into agent_session(id,user_id) values($1,$3),($2,$3)",
		[lead, otherLead, user],
	);
});
afterAll(() => db.close());
beforeEach(() => db.exec("delete from agent_task_event"));

it("claims the chat's other waiting reports, held ones too, oldest first", async () => {
	const second = await report(2, { held: true });
	const first = await report(1);
	const third = await report(3);
	await report(4, { parent: otherLead });
	await report(5, { status: "delivered" });
	await report(6, { status: "delivering", held: true });
	const claimed = await claimWaitingAgentTaskEvents(lead, first, 7);
	expect(claimed.map((event) => event.id)).toEqual([second, third]);
	expect(claimed[0]?.payload.message).toBe("report 2");
	// Claimed: no other delivery takes them meanwhile.
	expect(await claimWaitingAgentTaskEvents(lead, first, 7)).toEqual([]);
	expect(await claimAgentTaskEvent(second)).toBeNull();
});

it("leaves the rest for the next wake past the limit", async () => {
	const ids = [await report(1), await report(2), await report(3)];
	const claimed = await claimWaitingAgentTaskEvents(lead, randomUUID(), 2);
	expect(claimed.map((event) => event.id)).toEqual(ids.slice(0, 2));
	expect((await claimAgentTaskEvent(ids[2]))?.id).toBe(ids[2]);
});
