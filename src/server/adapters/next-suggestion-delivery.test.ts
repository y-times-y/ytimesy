import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deliverNextSuggestion } from "./next-suggestion-delivery";
import { ensureTranscriptSchema } from "./transcript-test-schema";

const holder = vi.hoisted(() => ({ query: vi.fn(), wake: vi.fn() }));
vi.mock("./database", () => ({ database: () => holder }));
vi.mock("./conversation-progress-wake", () => ({
	wakeConversationProgress: holder.wake,
}));

let db: PGlite;
const session = randomUUID();
const done = randomUUID();
beforeEach(async () => {
	db = new PGlite();
	await db.exec(`create table agent_session(id uuid primary key,user_id text,items jsonb not null default '[]',updated_at timestamptz default now());
	 create table api_turn(id uuid primary key,session_id uuid,user_id text,state text,items jsonb not null default '[]',updated_at timestamptz default now());`);
	await ensureTranscriptSchema(db);
	holder.query.mockImplementation(async (sql: string, values: unknown[]) => {
		const result = await db.query(sql, values);
		return { ...result, rowCount: result.affectedRows || result.rows.length };
	});
});
afterEach(() => db.close());

it("adds the text and the request's tokens to the turn's message, keeping its other fields", async () => {
	const usage = {
		inputTokens: 100,
		outputTokens: 10,
		cacheReadTokens: 0,
		requests: 1,
	};
	const item = {
		kind: "userMessage" as const,
		id: "u1" as never,
		text: "Fix",
		apiUsage: usage as never,
	};
	const stored = [
		{ ...item, timing: { startedAt: 1, completedAt: 2 } },
		{ kind: "agentMessage", id: "a", text: "Done." },
	];
	await db.query(
		"insert into agent_session(id,user_id,items) values($1,'alice',$2)",
		[session, JSON.stringify(stored)],
	);
	await db.query(
		"insert into api_turn(id,session_id,user_id,state,items) values($1,$2,'alice','completed',$3)",
		[done, session, JSON.stringify(stored)],
	);
	await deliverNextSuggestion(
		{ id: done, session_id: session, user_id: "alice", model_id: "gpt-x" },
		{ item, text: "Add a test", usage: usage as never },
	);
	for (const table of ["agent_session", "api_turn"]) {
		const [row] = (
			await db.query<{ items: Record<string, unknown>[] }>(
				`select items from ${table}`,
			)
		).rows;
		expect(row.items[0]).toMatchObject({
			timing: { completedAt: 2 },
			nextSuggestion: { chatId: session, text: "Add a test" },
			apiUsage: { inputTokens: 200, outputTokens: 20, requests: 2 },
		});
		expect(row.items[1]).toEqual(stored[1]);
	}
});
