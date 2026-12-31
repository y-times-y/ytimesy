import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";

const context = inject("e2e");

// The owner, 2026-12-31: the card should say how long a thread has really been
// working. Each wake started it from 0 again.
const seconds = (status: string) => {
	const said = /^Working · (?:(\d+)m )?(\d+)s$/.exec(status);
	return said ? Number(said[1] ?? 0) * 60 + Number(said[2]) : Number.NaN;
};
const hovered = async (app: Desktop, chatId: string) => {
	const { status } = await app.hoverThreadCard(chatId);
	return { status, seconds: seconds(status) };
};

test("a chat on this computer woken twice by its commands keeps counting, and a new question starts again", () =>
	journey(
		context,
		"work-stretch-here",
		async (app) => {
			await app.addProjectFromFolder();
			const ask = "Run both checks in the background";
			const commands = ["sleep 9; echo one", "sleep 22; echo two"];
			let wakes = 0;
			let slow = false;
			app.model.script = (request) => {
				if (request.lastUser.includes(ask) && commands[request.toolsSince])
					return {
						tool: {
							name: "bash",
							input: {
								command: commands[request.toolsSince],
								background: true,
							},
						},
					};
				const woken = request.lastUser.includes("Runtime notice");
				if (woken && !request.toolsSince) wakes++;
				// Long enough to hover the card while it works.
				if ((woken || slow) && !request.toolsSince)
					return { tool: { name: "bash", input: { command: "sleep 6" } } };
				return undefined;
			};
			const began = Date.now();
			const { chatId } = await app.startChat(ask);
			await app.waitForReply(chatId, ask);
			const since = () => (Date.now() - began) / 1000;
			for (const wake of [1, 2]) {
				const end = Date.now() + 60_000;
				while (wakes < wake) {
					if (Date.now() > end) throw new Error(`Wake ${wake} never came`);
					await delay(100);
				}
				const card = await hovered(app, chatId);
				expect(card.seconds, `wake ${wake}: ${card.status}`).toBeGreaterThan(
					since() - 8,
				);
				await app.waitForState(chatId, "idle", 30_000);
			}
			await delay(1_000);
			slow = true;
			await app.send("Something new");
			await delay(1_500);
			const next = await hovered(app, chatId);
			expect(next.seconds, next.status).toBeLessThan(10);
			await app.waitForReply(chatId, "Something new");
		},
		{ repos: ["stretch-app"] },
	));

test("a cloud thread woken twice by a subagent's report keeps counting", () =>
	journey(context, "work-stretch-cloud", async (app) => {
		const chatId = await app.threadByTitle("Long thread");
		const db = new pg.Client({ connectionString: context.databaseUrl });
		await db.connect();
		const child = randomUUID();
		// No cloud machine runs here: the writes a turn, a subagent and its report make.
		const begin = async (session: string) => {
			const id = randomUUID();
			await db.query(
				`insert into api_turn(id,session_id,user_id,connection_revision,model_id,state,messages,items,heartbeat_at)
				 select $1,id,user_id,gen_random_uuid(),'gpt-6.1-terra','running','[]','[]',now()+interval '10 minutes' from agent_session where id=$2`,
				[id, session],
			);
			await db.query(
				"update agent_session set turn_status='running' where id=$1",
				[session],
			);
			return async () => {
				await db.query("update api_turn set state='completed' where id=$1", [
					id,
				]);
				await db.query(
					"update agent_session set turn_status='completed' where id=$1",
					[session],
				);
			};
		};
		try {
			await db.query(
				`insert into agent_session(id,user_id,project_id,workspace_id,harness,title,parent_session_id,agent_role,status)
				 select $1,user_id,project_id,workspace_id,'api','Helper',id,'writer','ready' from agent_session where id=$2`,
				[child, chatId],
			);
			let end = await begin(chatId);
			await db.query(
				"update agent_session set work_started_at=now()-interval '20 minutes' where id=$1",
				[chatId],
			);
			for (const wake of [1, 2]) {
				const childEnds = await begin(child);
				await end();
				await delay(1_500);
				await childEnds();
				const event = randomUUID();
				await db.query(
					`insert into agent_task_event(id,user_id,parent_session_id,child_session_id,event_type,dedupe_key,payload,available_at)
					 select $1,user_id,$2,$3,'completed',gen_random_uuid()::text,'{}',now()+interval '1 hour' from agent_session where id=$2`,
					[event, chatId, child],
				);
				end = await begin(chatId);
				await db.query("delete from agent_task_event where id=$1", [event]);
				await app.reload();
				const card = await hovered(app, chatId);
				expect(card.seconds, `wake ${wake}: ${card.status}`).toBeGreaterThan(
					20 * 60,
				);
			}
			await end();
			await delay(1_000);
			end = await begin(chatId);
			await app.reload();
			const next = await hovered(app, chatId);
			expect(next.seconds, next.status).toBeLessThan(60);
			await end();
		} finally {
			await db.query("delete from agent_session where id=$1", [child]);
			await db.query(
				"delete from api_turn where session_id=$1 and state='running'",
				[chatId],
			);
			await db.query(
				"update agent_session set turn_status='completed' where id=$1",
				[chatId],
			);
			await db.end();
		}
	}));
