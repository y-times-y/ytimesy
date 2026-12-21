import { randomUUID } from "node:crypto";
import {
	moveSuperAgent,
	SUPER_AGENTS_PER_PROJECT,
	type SuperAgent,
} from "#/domain/super-agents";
import { Y_SQUARED_WELCOME } from "#/domain/y-default";
import { Y_SQUARED_TITLE } from "#/domain/y-squared";
import { database } from "./database";
import { noteProjectsChanged, noteSessionsChanged } from "./list-change-notes";

/**
 * A project's cloud Super agents (src/domain/super-agents.ts): chats with
 * chat_role 'y2', ordered by super_agent_rank (0 is the primary). Only the
 * owner's rows are read or changed.
 */

type Row = {
	id: string;
	project_id: string;
	super_agent_name: string | null;
	super_agent_role: string | null;
	super_agent_rank: number;
	super_agent_ask_first: boolean;
};

const toAgent = (row: Row): SuperAgent => ({
	id: row.id,
	projectId: row.project_id,
	name: row.super_agent_name,
	role: row.super_agent_role,
	rank: row.super_agent_rank,
	askFirst: row.super_agent_ask_first,
});

const COLUMNS =
	"id::text as id,project_id::text as project_id,super_agent_name,super_agent_role,super_agent_rank,super_agent_ask_first";

export async function listSuperAgents(
	userId: string,
	projectId: string,
): Promise<SuperAgent[]> {
	const result = await database().query<Row>(
		`select ${COLUMNS} from agent_session
		 where user_id=$1 and project_id=$2 and chat_role='y2' and archived_at is null
		   and execution_place='cloud'
		 order by super_agent_rank, created_at`,
		[userId, projectId],
	);
	return result.rows.map(toAgent);
}

/** The Super agent this chat is, with its project; null for any other chat. */
export async function superAgentById(
	userId: string,
	id: string,
): Promise<SuperAgent | null> {
	const result = await database().query<Row>(
		`select ${COLUMNS} from agent_session
		 where user_id=$1 and id::text=$2 and chat_role='y2' and archived_at is null`,
		[userId, id],
	);
	return result.rows[0] ? toAgent(result.rows[0]) : null;
}

/**
 * A new Super agent beside the primary: its own chat, on the primary's
 * workspace, harness and model. Refused when the project has no primary yet
 * or already holds SUPER_AGENTS_PER_PROJECT.
 */
export async function addSuperAgent(
	userId: string,
	projectId: string,
	input: { readonly name: string; readonly role?: string },
): Promise<SuperAgent> {
	const welcome = [
		{
			kind: "agentMessage",
			id: `welcome-${randomUUID()}`,
			text: Y_SQUARED_WELCOME,
			phase: "final_answer",
		},
	];
	const result = await database().query<Row>(
		`with live as (
		   select workspace_id,harness,listed_model_id,super_agent_rank from agent_session
		   where user_id=$2 and project_id=$3 and chat_role='y2' and archived_at is null
		     and execution_place='cloud'
		 ), primary_row as (
		   select workspace_id,harness,listed_model_id from live where super_agent_rank=0 limit 1
		 )
		 insert into agent_session(id,user_id,project_id,workspace_id,harness,title,listed_model_id,status,
		   chat_role,items,super_agent_name,super_agent_role,super_agent_rank)
		 select $1,$2,$3,p.workspace_id,p.harness,$4,p.listed_model_id,'starting','y2',$5::jsonb,$6,$7,
		   (select coalesce(max(super_agent_rank),0)+1 from live)
		 from primary_row p
		 where (select count(*) from live) < $8
		 returning ${COLUMNS}`,
		[
			randomUUID(),
			userId,
			projectId,
			Y_SQUARED_TITLE,
			JSON.stringify(welcome),
			input.name,
			input.role || null,
			SUPER_AGENTS_PER_PROJECT,
		],
	);
	const row = result.rows[0];
	if (!row)
		throw new Error(
			`This project cannot take another Super agent (it has none yet, or already ${SUPER_AGENTS_PER_PROJECT}).`,
		);
	noteSessionsChanged(userId, projectId);
	noteProjectsChanged(userId);
	return toAgent(row);
}

export async function updateSuperAgent(
	userId: string,
	input: {
		readonly id: string;
		readonly name?: string;
		readonly role?: string;
		readonly askFirst?: boolean;
	},
): Promise<void> {
	const result = await database().query<{ project_id: string }>(
		`update agent_session set
		   super_agent_name=case when $3::boolean then $4 else super_agent_name end,
		   super_agent_role=case when $5::boolean then nullif($6,'') else super_agent_role end,
		   super_agent_ask_first=coalesce($7::boolean,super_agent_ask_first)
		 where user_id=$1 and id::text=$2 and chat_role='y2' and archived_at is null
		 returning project_id::text as project_id`,
		[
			userId,
			input.id,
			input.name !== undefined,
			input.name ?? null,
			input.role !== undefined,
			input.role ?? null,
			input.askFirst ?? null,
		],
	);
	const row = result.rows[0];
	if (!row) throw new Error("That Super agent is not available.");
	noteSessionsChanged(userId, row.project_id);
	noteProjectsChanged(userId);
}

/** Moves an added agent up or down among the added ones; false when it cannot move. */
export async function moveSuperAgentRank(
	userId: string,
	input: { readonly id: string; readonly direction: "up" | "down" },
): Promise<boolean> {
	const self = await superAgentById(userId, input.id);
	if (!self) return false;
	const changes = moveSuperAgent(
		await listSuperAgents(userId, self.projectId),
		input.id,
		input.direction,
	);
	if (!changes.length) return false;
	await database().query(
		`update agent_session s set super_agent_rank=c.rank
		 from jsonb_to_recordset($2::jsonb) as c(id text, rank integer)
		 where s.user_id=$1 and s.id::text=c.id and s.chat_role='y2' and s.super_agent_rank>0`,
		[userId, JSON.stringify(changes)],
	);
	noteSessionsChanged(userId, self.projectId);
	noteProjectsChanged(userId);
	return true;
}

/** Removes an added Super agent: its chat is archived (Settings > Archived keeps it). Never the primary. */
export async function removeSuperAgent(
	userId: string,
	id: string,
): Promise<boolean> {
	const result = await database().query<{ project_id: string }>(
		`update agent_session set archived_at=now()
		 where user_id=$1 and id::text=$2 and chat_role='y2' and archived_at is null
		   and super_agent_rank>0
		 returning project_id::text as project_id`,
		[userId, id],
	);
	const row = result.rows[0];
	if (!row) return false;
	noteSessionsChanged(userId, row.project_id);
	noteProjectsChanged(userId);
	return true;
}

/**
 * Brings an archived Super agent back (primary or added) into the project's
 * list, with its history. Throws when it is not this user's Super agent, is
 * not archived, a live one already holds the primary's place, or the project
 * is full.
 */
export async function restoreSuperAgent(
	userId: string,
	id: string,
): Promise<SuperAgent> {
	const found = await database().query<Row>(
		`select ${COLUMNS} from agent_session
		 where user_id=$1 and id::text=$2 and chat_role='y2' and archived_at is not null
		   and execution_place='cloud'`,
		[userId, id],
	);
	const row = found.rows[0];
	if (!row) throw new Error("That Super agent is not archived.");
	const live = await listSuperAgents(userId, row.project_id);
	if (live.length >= SUPER_AGENTS_PER_PROJECT)
		throw new Error(
			`This project already has ${SUPER_AGENTS_PER_PROJECT} Super agents.`,
		);
	if (row.super_agent_rank <= 0 && live.some((agent) => agent.rank <= 0))
		throw new Error("This project already has its first Super agent.");
	const restored = await database().query<Row>(
		`update agent_session set archived_at=null
		 where user_id=$1 and id::text=$2 and chat_role='y2' and archived_at is not null
		 returning ${COLUMNS}`,
		[userId, id],
	);
	noteSessionsChanged(userId, row.project_id);
	noteProjectsChanged(userId);
	return toAgent(restored.rows[0] as Row);
}

/** Records which Super agent started a thread (its wakes go to that agent). */
export async function setThreadSuperAgent(
	userId: string,
	threadId: string,
	agentId: string,
): Promise<void> {
	await database().query(
		`update agent_session set super_agent_id=$3::uuid
		 where user_id=$1 and id::text=$2 and chat_role is null and parent_session_id is null`,
		[userId, threadId, agentId],
	);
}

/**
 * Where a thread's crew notes go besides the project's crew: the ADDED Super
 * agent that started it, while that agent is live in the thread's project.
 * Null routes them to the project's crew alone (the primary), as before.
 */
export async function superAgentWakeTarget(
	userId: string,
	threadId: string,
): Promise<string | null> {
	const result = await database().query<{ id: string }>(
		`select y.id::text as id from agent_session s
		 join agent_session y on y.id=s.super_agent_id and y.user_id=s.user_id
		   and y.project_id=s.project_id and y.chat_role='y2' and y.archived_at is null
		   and y.execution_place='cloud' and y.super_agent_rank>0
		 where s.user_id=$1 and s.id::text=$2`,
		[userId, threadId],
	);
	return result.rows[0]?.id ?? null;
}
