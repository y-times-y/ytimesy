import { PGlite } from "@electric-sql/pglite";
import { beforeEach, expect, it } from "vitest";
import { TEST_ACCOUNT_ID } from "#/domain/test-account";
import { FAIL_UNSTARTED_HELPERS_SQL } from "./agent-sessions";
import { OWNER_TRIAL_ACTIVE_SQL } from "./ec2-workspace/host-scaling-live";

let db: PGlite;
beforeEach(async () => {
	db = new PGlite();
	await db.exec(`create table agent_session(id text primary key,user_id text default 'alice',agent_role text,
		execution_place text,task_state text,turn_status text,updated_at timestamptz);
		create table api_turn(session_id text,state text)`);
});
const helper = (
	id: string,
	task: string,
	turn: string,
	minutes: number,
	place = "cloud",
) =>
	db.query(
		"insert into agent_session(id,agent_role,execution_place,task_state,turn_status,updated_at) values($1,'writer',$5,$2,$3,now()-make_interval(mins => $4))",
		[id, task, turn, minutes, place],
	);
const states = async () =>
	Object.fromEntries(
		(
			await db.query<{ id: string; s: string }>(
				"select id,task_state||'/'||turn_status as s from agent_session",
			)
		).rows.map((row) => [row.id, row.s]),
	);

it("settles a helper that was marked working and never got its turn", async () => {
	await helper("stopped-while-starting", "working", "running", 16);
	await helper("never-started", "draft", "idle", 16);
	await helper("just-starting", "working", "running", 2);
	await helper("on-a-computer", "working", "running", 60, "device");
	await helper("really-working", "working", "running", 60);
	await db.exec("insert into api_turn values('really-working','running')");
	await db.exec(FAIL_UNSTARTED_HELPERS_SQL);
	expect(await states()).toEqual({
		"stopped-while-starting": "failed/idle",
		"never-started": "failed/idle",
		"just-starting": "working/running",
		"on-a-computer": "working/running",
		"really-working": "working/running",
	});
});

it("never counts the test account's chats as an owner trial's activity", async () => {
	await helper("check", "working", "running", 0);
	await db.query("update agent_session set user_id=$1", [TEST_ACCOUNT_ID]);
	const active = async () =>
		(await db.query<{ user_id: string }>(OWNER_TRIAL_ACTIVE_SQL, [1800])).rows;
	expect(await active()).toEqual([]);
	await helper("owner", "working", "running", 0);
	expect(await active()).toEqual([{ user_id: "alice" }]);
});
