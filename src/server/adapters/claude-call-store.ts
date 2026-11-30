import type { McpCallResult } from "../../domain/claude-code-mcp";
import { database } from "./database";

/**
 * The Postgres side of a Claude Code turn's tool relay (claude-relay.ts):
 * the calls the edge holds for a box, and the tool list the box published.
 * Every call is one row, found by its id.
 */

/** A stored call older than this is dropped (its edge request gave up long ago). */
export const CLAUDE_CALL_RETENTION_MS = 3 * 60 * 60_000;
export const CLAUDE_TOOLS_RETENTION_MS = 24 * 60 * 60_000;

export type ClaudeCallFrame = { t: "claude-call"; id: string } & Record<
	string,
	unknown
>;

const UUID = /^[0-9a-f-]{36}$/;

type Ids = { turnId: string; sessionId: string };

/** Stores a call once (idempotent by id) and drops rows long past their use. */
export async function insertClaudeCall(
	ids: Ids,
	id: string,
	frame: ClaudeCallFrame,
	now: Date = new Date(),
) {
	await database().query(
		`insert into claude_call (id, session_id, turn_id, call, created_at)
		 values ($1, $2, $3, $4::jsonb, $5)
		 on conflict (id) do nothing`,
		[id, ids.sessionId, ids.turnId, JSON.stringify(frame), now],
	);
	await database().query("delete from claude_call where created_at < $1", [
		new Date(now.getTime() - CLAUDE_CALL_RETENTION_MS),
	]);
}

/** The box's answer to a call, or null while there is none. The call's own turn only. */
export async function claudeCallReply(
	ids: Ids,
	id: string,
): Promise<McpCallResult | null> {
	const result = await database().query<{ reply: McpCallResult | null }>(
		"select reply from claude_call where id = $1 and turn_id = $2 and session_id = $3",
		[id, ids.turnId, ids.sessionId],
	);
	return result.rows[0]?.reply ?? null;
}

/** The edge request gave up: a call the box has not taken is dropped. */
export async function abandonClaudeCall(ids: Ids, id: string) {
	await database().query(
		"delete from claude_call where id = $1 and turn_id = $2 and session_id = $3 and acked_at is null",
		[id, ids.turnId, ids.sessionId],
	);
}

/** The edge request has its answer: the row is done. */
export async function finishClaudeCall(ids: Ids, id: string) {
	await database().query(
		"delete from claude_call where id = $1 and turn_id = $2 and session_id = $3",
		[id, ids.turnId, ids.sessionId],
	);
}

/**
 * The turn's unacked calls to send to its box, oldest first, each marked
 * sent. `force` (a new socket) sends all of them; otherwise only those not
 * sent in the last `resendMs`. One statement, so two sockets never share a row.
 */
export async function takeUnsentClaudeCalls(
	ids: Ids,
	options: { force: boolean; resendMs: number; now?: Date },
): Promise<ClaudeCallFrame[]> {
	const now = options.now ?? new Date();
	const before = new Date(
		now.getTime() - (options.force ? 0 : options.resendMs),
	);
	const result = await database().query<{
		call: ClaudeCallFrame;
		created_at: Date;
	}>(
		`with due as (
		   select id from claude_call
		   where turn_id = $1 and session_id = $2 and acked_at is null
		     and reply is null
		     and (sent_at is null or sent_at <= $3)
		   order by created_at
		   for update skip locked
		 )
		 update claude_call c set sent_at = $4
		 from due where c.id = due.id
		 returning c.call, c.created_at`,
		[ids.turnId, ids.sessionId, before, now],
	);
	return result.rows
		.sort((a, b) => Number(a.created_at) - Number(b.created_at))
		.map((row) => row.call);
}

/** The box took these calls (it runs each id once). */
export async function ackClaudeCalls(
	ids: Ids,
	callIds: readonly string[],
	now: Date = new Date(),
) {
	const valid = callIds.filter((id) => UUID.test(id));
	if (!valid.length) return;
	await database().query(
		`update claude_call set acked_at = coalesce(acked_at, $4)
		 where id = any($1::uuid[]) and turn_id = $2 and session_id = $3`,
		[valid, ids.turnId, ids.sessionId, now],
	);
}

/** The box's answer; the first one wins (a resent frame changes nothing). */
export async function storeClaudeReply(
	ids: Ids,
	id: string,
	reply: McpCallResult,
	now: Date = new Date(),
) {
	await database().query(
		`update claude_call
		 set reply = $4::jsonb, replied_at = $5, acked_at = coalesce(acked_at, $5)
		 where id = $1 and turn_id = $2 and session_id = $3 and reply is null`,
		[id, ids.turnId, ids.sessionId, JSON.stringify(reply), now],
	);
}

export async function storeClaudeTools(
	ids: Ids,
	definitions: readonly unknown[],
	now: Date = new Date(),
) {
	await database().query(
		`insert into claude_call_tools (turn_id, session_id, definitions, updated_at)
		 values ($1, $2, $3::jsonb, $4)
		 on conflict (turn_id) do update
		   set definitions = excluded.definitions, updated_at = excluded.updated_at
		   where claude_call_tools.session_id = excluded.session_id`,
		[ids.turnId, ids.sessionId, JSON.stringify(definitions), now],
	);
	await database().query(
		"delete from claude_call_tools where updated_at < $1",
		[new Date(now.getTime() - CLAUDE_TOOLS_RETENTION_MS)],
	);
}

export async function claudeTools(ids: Ids): Promise<unknown[] | null> {
	const result = await database().query<{ definitions: unknown[] }>(
		"select definitions from claude_call_tools where turn_id = $1 and session_id = $2",
		[ids.turnId, ids.sessionId],
	);
	return result.rows[0]?.definitions ?? null;
}
