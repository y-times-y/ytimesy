import { randomUUID } from "node:crypto";
import pg from "pg";
import { expect, inject, test } from "vitest";
import { journey } from "../harness";

const context = inject("e2e");
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const seconds = (status: string) =>
	Number(/^Working · (\d+)s$/.exec(status)?.[1] ?? Number.NaN);

// The owner's report of 2026-12-31: hovering a thread that had worked for a
// while said "Working · 0s". The card read the sidebar's clock, which moves
// once a minute. It also named the project's machine, not the thread's own.
test("hovering a working thread shows its real working time, counting on, and its own machine", () =>
	journey(context, "hover-working-time", async (app) => {
		const chatId = await app.threadByTitle("Long thread");
		const db = new pg.Client({ connectionString: context.databaseUrl });
		await db.connect();
		const turnId = randomUUID();
		try {
			await db.query(
				"update agent_session set machine_size='extra-large' where id=$1",
				[chatId],
			);
			await db.query(
				`insert into api_turn(id,session_id,user_id,model_id,connection_revision,state,messages,items,heartbeat_at,created_at)
				 select $1,id,user_id,'gpt-6.1-terra',gen_random_uuid(),'running','[]'::jsonb,'[]'::jsonb,now()+interval '10 minutes',now()
				 from agent_session where id=$2`,
				[turnId, chatId],
			);
			await db.query(
				"update agent_session set turn_status='running' where id=$1",
				[chatId],
			);
			await app.reload();
			await sleep(8_000);
			const card = await app.hoverThreadCard(chatId);
			expect(seconds(card.status), card.status).toBeGreaterThanOrEqual(8);
			expect(card.facts.Machine).toContain("Ultra");
			await sleep(2_500);
			const later = await app.openCardStatus();
			expect(seconds(later), later).toBeGreaterThan(seconds(card.status));
		} finally {
			await db.query("delete from api_turn where id=$1", [turnId]);
			await db.query(
				"update agent_session set turn_status='completed',machine_size=null where id=$1",
				[chatId],
			);
			await db.end();
		}
	}));
