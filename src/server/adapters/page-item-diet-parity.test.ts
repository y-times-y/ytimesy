import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { pageItem } from "#/domain/page-item-diet";
import { agentSessionPageForOwner } from "./agent-sessions";

const holder = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("./database", () => ({ database: () => holder }));

let db: PGlite;
beforeEach(async () => {
	db = new PGlite();
	await db.exec(`create role anon; create role authenticated;
	 create table agent_session(id uuid primary key,user_id text,project_id uuid,workspace_id uuid,harness text,provider_ref text,parent_session_id uuid,title text,briefing text,items jsonb not null default '[]',listed_model_id text,turn_status text default 'idle',status text default 'ready',task_prompt text,task_state text,task_placement text,task_access text,task_summary text,task_review_state text,task_branch text,selected_branch text,base_branch text,working_branch text,agent_role text,agent_budget jsonb,agent_fork jsonb,agent_steps int not null default 0,machine_provider text not null default 'freestyle',thread_number int,archived_at timestamptz,created_at timestamptz default now(),updated_at timestamptz default now());
	 create table api_turn(id uuid primary key,session_id uuid,state text,created_at timestamptz default now());
	 create table agent_peer_inbox(id text primary key,recipient_id uuid,message text,queued_send jsonb,accepted boolean not null default false,created_at timestamptz default now());`);
	for (const file of [
		"20261026100000_agent_session_item",
		"20261026110000_agent_session_waiting_on",
		"20261105100000_agent_session_items_rev",
	])
		await db.exec(readFileSync(`supabase/migrations/${file}.sql`, "utf8"));
	holder.query.mockImplementation(async (sql: string, values: unknown[]) => {
		const result = await db.query(sql, values);
		return { ...result, rowCount: result.affectedRows || result.rows.length };
	});
});
afterEach(() => db.close());

const HUGE_HTML = `<html>${"<p>canvas</p>".repeat(1500)}</html>`;
const BIG_TEXT = `${"line of command output\n".repeat(500)}exit 0`;
const REPLY = `${"a long reply sentence. ".repeat(100)}THE END`;

const items = [
	{ kind: "userMessage", id: "u1", text: "run it" },
	{
		kind: "dynamicToolCall",
		id: "plain",
		tool: "execute_command",
		input: JSON.stringify({ command: "pnpm test" }),
		output: BIG_TEXT,
		status: "completed",
	},
	{
		kind: "dynamicToolCall",
		id: "lean",
		tool: "execute_command",
		input: JSON.stringify({ command: "pnpm build" }),
		output: JSON.stringify({
			status: 0,
			outputPath: "/tmp/o",
			output: BIG_TEXT,
		}),
		status: "completed",
	},
	{
		kind: "dynamicToolCall",
		id: "write",
		tool: "write_file",
		// content stays whole: the collapsed card counts its lines.
		input: JSON.stringify({ path: "a.ts", content: BIG_TEXT, note: BIG_TEXT }),
		output: "ok",
		status: "completed",
	},
	{
		kind: "dynamicToolCall",
		id: "program",
		tool: "run_code",
		input: JSON.stringify({ code: BIG_TEXT }),
		output: JSON.stringify({ calls: [], note: BIG_TEXT }),
		status: "completed",
	},
	{
		kind: "dynamicToolCall",
		id: "small",
		tool: "read",
		input: "{}",
		output: "short",
		status: "completed",
	},
	{ kind: "canvas", id: "c1", title: "Mock", revision: 1, html: HUGE_HTML },
	{ kind: "agentMessage", id: "a1", text: REPLY },
];

async function chat(rows: readonly unknown[] = items) {
	const id = randomUUID();
	await db.query(
		"insert into agent_session(id,user_id,project_id,harness,title,items) values($1,'alice',$2,'codex','chat',$3::jsonb)",
		[id, randomUUID(), JSON.stringify(rows)],
	);
	return id;
}

it("the local page diet cuts every item exactly as the SQL page read does", async () => {
	const id = await chat([
		...items,
		{
			kind: "dynamicToolCall",
			id: "objectInput",
			tool: "write_file",
			input: { path: "a.ts", content: BIG_TEXT, note: BIG_TEXT },
			output: "ok",
			status: "completed",
		},
		{
			kind: "dynamicToolCall",
			id: "scalar",
			tool: "execute_command",
			input: JSON.stringify({ command: "x" }),
			output: JSON.stringify(12345).padEnd(3000, " "),
			status: "completed",
		},
		{
			kind: "dynamicToolCall",
			id: "shortOutLongInput",
			tool: "edit",
			input: JSON.stringify({ path: "a", reason: BIG_TEXT }),
			output: "ok",
			status: "completed",
		},
		{ kind: "userMessage", id: "u2", text: "second" },
	]);
	const read = await agentSessionPageForOwner("alice", id, { turns: 6 });
	const sql = read?.items as Array<{ id: string }>;
	const stored = (
		await db.query<{ item: { id: string } }>(
			"select item from agent_session_item where session_id=$1 order by position",
			[id],
		)
	).rows.map((row) => row.item);
	const local = stored.map((item) => pageItem(item as never, id));
	expect(local.length).toBe(sql.length);
	// jsonb prints JSON text with its own spacing and key order; a card parses
	// it, so JSON text fields are compared as values.
	const normal = (item: unknown) => {
		const copy = { ...(item as Record<string, unknown>) };
		for (const key of ["output", "input"]) {
			const value = copy[key];
			if (typeof value !== "string") continue;
			try {
				copy[key] = JSON.parse(value);
			} catch {
				// Plain text stays as it is.
			}
		}
		return copy;
	};
	for (const [index, item] of local.entries())
		expect(normal(item), `item ${(item as { id: string }).id}`).toEqual(
			normal(sql[index]),
		);
});
