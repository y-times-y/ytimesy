import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { boxTurnBlock } from "#/domain/turn-executor";

let db: PGlite;
vi.mock("./database", () => ({
	database: () => ({
		query: (sql: string, values?: unknown[]) => db.query(sql, values),
	}),
}));

const chat = "00000000-0000-4000-8000-000000000001";
const helper = "00000000-0000-4000-8000-000000000002";
const superAgent = "00000000-0000-4000-8000-000000000003";

beforeAll(async () => {
	db = new PGlite();
	await db.exec(`create table agent_session(id uuid primary key,user_id text,
		parent_session_id uuid,agent_role text,chat_role text,
		machine_provider text not null default 'freestyle');
		insert into agent_session(id,user_id,parent_session_id,agent_role,chat_role) values
		('${chat}','alice',null,null,null),
		('${helper}','alice','${chat}','writer',null),
		('${superAgent}','alice',null,null,'y2')`);
});
afterAll(() => db.close());

// Production, week to 2026-12-29: 298 turns started on a box, sent their first
// model request, were handed back ("no-identity") and started again.
it("keeps a chat on an EC2 machine, and its helpers, off the boxes", async () => {
	const { boxRoutingFacts } = await import("./turn-runner-boxes");
	const block = async (id: string) =>
		boxTurnBlock({
			...(await boxRoutingFacts("alice", id)),
			evaluation: false,
		});
	expect(await block(chat)).toBeNull();
	expect(await block(helper)).toBeNull();
	await db.exec("update agent_session set machine_provider='ec2'");
	expect(await block(chat)).toBe("ec2-machine");
	expect(await block(helper)).toBe("ec2-machine");
	// The Super agent has no machine.
	expect(await block(superAgent)).toBeNull();
});
