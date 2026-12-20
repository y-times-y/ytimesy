import { randomUUID } from "node:crypto";
import { claudeRunnerFor } from "#/domain/claude-runner";
import { isProjectYSquared, type ProjectYMode } from "#/domain/project-y-mode";
import { Y_SQUARED_WELCOME } from "#/domain/y-default";
import { Y_SQUARED_TITLE } from "#/domain/y-squared";
import { database } from "./database";
import { noteProjectsChanged, noteSessionsChanged } from "./list-change-notes";
import { enableNeverChosenProjects } from "./y-backfill";

/**
 * A project's Y mode (project.y_enabled) and its Y² chat
 * (agent_session.chat_role = 'y2'). Read apart from the session columns, so
 * a database without the column fails only these reads, never every chat.
 */
export type { ProjectYMode };
export { isProjectYSquared };

/**
 * Keeps a project's Y² chats out of its thread lists unless the project has Y²
 * on (`s` is the agent_session alias). A Y² chat is only ever drawn as a
 * Super agent row, which pins it by id for a Y project; with Y² off nothing
 * pins it, and without this it showed in Threads as a plain thread titled
 * "Y²" (2026-11-27).
 */
export const NOT_UNPINNED_Y_SQUARED_CHAT = `(s.chat_role is distinct from 'y2'
	or exists(select 1 from project yp where yp.id=s.project_id and yp.y_enabled))`;

/** Null when the project is not this user's. */
export async function projectYMode(
	userId: string,
	projectId: string,
): Promise<ProjectYMode | null> {
	const result = await database().query<{
		y_enabled: boolean;
		y_squared_id: string | null;
		computers: { id: string; deviceId: string }[] | null;
		added: string[] | null;
	}>(
		`select p.y_enabled,
		  (select s.id::text from agent_session s
		   where s.user_id=p.user_id and s.project_id=p.id and s.chat_role='y2'
		     and s.archived_at is null and s.execution_place='cloud' and s.super_agent_rank=0 limit 1) as y_squared_id,
		  (select json_agg(json_build_object('id',s.id::text,'deviceId',s.device_id::text) order by s.created_at)
		   from agent_session s
		   where s.user_id=p.user_id and s.project_id=p.id and s.chat_role='y2'
		     and s.archived_at is null and s.execution_place='device'
		     and s.device_id is not null) as computers,
		  (select json_agg(s.id::text order by s.super_agent_rank, s.created_at)
		   from agent_session s
		   where s.user_id=p.user_id and s.project_id=p.id and s.chat_role='y2'
		     and s.archived_at is null and s.execution_place='cloud'
		     and s.super_agent_rank>0) as added
		 from project p where p.id=$1 and p.user_id=$2`,
		[projectId, userId],
	);
	const row = result.rows[0];
	return row
		? {
				enabled: row.y_enabled,
				ySquaredId: row.y_squared_id,
				computers: row.computers ?? [],
				...(row.added?.length ? { added: row.added } : {}),
			}
		: null;
}

/**
 * Whether this chat is its project's Y² now (Y on, the pinned chat). Y²
 * reads only the database: it gets no machine and no branch. A failed read
 * says no, so the chat is treated as before.
 */
export async function isActiveYSquaredChat(
	userId: string,
	projectId: string,
	session: { readonly id: string; readonly parentSessionId?: string | null },
): Promise<boolean> {
	if (session.parentSessionId) return false;
	const yMode = await projectYMode(userId, projectId).catch(() => null);
	return isProjectYSquared(yMode, session.id);
}

/**
 * Whether this session is its project's live Y² chat. Strict: a failed read
 * throws, so a send that must never reach a Y² turn on the wrong route fails
 * rather than guessing.
 */
export async function isYSquaredSession(
	userId: string,
	sessionId: string,
): Promise<boolean> {
	const result = await database().query(
		`select 1 from agent_session s
		 join project p on p.id=s.project_id and p.user_id=s.user_id
		 where s.id=$1 and s.user_id=$2 and s.chat_role='y2'
		   and s.archived_at is null and p.y_enabled`,
		[sessionId, userId],
	);
	return result.rows.length > 0;
}

/**
 * Whether a Y² chat of this user may run on a Claude subscription: only on a
 * Claude runner box (claude-runner.ts; no machine hosts the CLI for Y²), so
 * this is true exactly when runners are configured. Y² needs no rollout list:
 * it has no repository and no shell, only ytimesy's tools, so the per-user and
 * per-chat lists that guard builders do not apply to it. The one place that
 * decides it: the send gates, the failover plan and the picker's capability flag.
 */
export async function claudeCodeYSquaredAvailable(
	userId: string,
	sessionId?: string,
): Promise<boolean> {
	return (
		claudeRunnerFor({
			env: process.env,
			userId,
			sessionId: sessionId ?? "00000000-0000-4000-8000-000000000000",
			reader: false,
			ySquared: true,
		}) !== null
	);
}

export async function setProjectYMode(
	userId: string,
	projectId: string,
	enabled: boolean,
) {
	// The choice is recorded: a backfill never overrides a project the person set.
	const result = await database().query<{ was_enabled: boolean }>(
		`update project p set y_enabled=$3, y_choice=case when $3 then 'on' else 'off' end
		 from (select y_enabled from project where id=$1 and user_id=$2) before
		 where p.id=$1 and p.user_id=$2 returning before.y_enabled as was_enabled`,
		[projectId, userId, enabled],
	);
	if (!result.rowCount) throw new Error("Project is not available.");
	// Turned on again: the Super agent the person archived comes back with it.
	if (enabled && !result.rows[0]?.was_enabled)
		await restoreArchivedPrimaries(userId, [projectId]);
	noteProjectsChanged(userId);
	noteSessionsChanged(userId);
}

/**
 * Brings back each project's newest archived cloud primary, for the projects
 * that have no live one (Y turned on again). Never makes a second.
 */
async function restoreArchivedPrimaries(
	userId: string,
	projectIds: readonly string[] | null,
) {
	await database().query(
		`update agent_session s set archived_at=null
		 where s.id in (
		   select distinct on (a.project_id) a.id from agent_session a
		   where a.user_id=$1 and a.chat_role='y2' and a.execution_place='cloud'
		     and a.super_agent_rank=0 and a.archived_at is not null
		     and ($2::uuid[] is null or a.project_id=any($2::uuid[]))
		     and not exists(select 1 from agent_session l where l.user_id=a.user_id
		       and l.project_id=a.project_id and l.chat_role='y2' and l.execution_place='cloud'
		       and l.super_agent_rank=0 and l.archived_at is null)
		   order by a.project_id, a.archived_at desc
		 )`,
		[userId, projectIds],
	);
}

/** The user-level switch (default on): false means Y² is off for their projects and new ones. */
export async function readUserYDefault(userId: string): Promise<boolean> {
	const result = await database().query<{ enabled: boolean }>(
		"select enabled from user_y_setting where user_id=$1",
		[userId],
	);
	return result.rows[0]?.enabled ?? true;
}

/** Sets the user-level switch and moves every live project of the user with it, recording the choice. */
export async function setUserYDefault(userId: string, enabled: boolean) {
	await database().query(
		`insert into user_y_setting(user_id,enabled) values($1,$2)
		 on conflict(user_id) do update set enabled=excluded.enabled, updated_at=now()`,
		[userId, enabled],
	);
	const wasOff = enabled
		? (
				await database().query<{ id: string }>(
					"select id from project where user_id=$1 and archived_at is null and not y_enabled",
					[userId],
				)
			).rows.map((row) => row.id)
		: [];
	await database().query(
		`update project set y_enabled=$2, y_choice=case when $2 then 'on' else 'off' end
		 where user_id=$1 and archived_at is null`,
		[userId, enabled],
	);
	// Only projects that were off: a Super agent archived while Y stayed on stays archived.
	if (wasOff.length) await restoreArchivedPrimaries(userId, wasOff);
	noteProjectsChanged(userId);
	noteSessionsChanged(userId);
}

/**
 * Counts one proactive wake against the user's daily cap across all their
 * projects. False once the cap is reached (the wake is skipped); a failed
 * write lets the wake through, as bookkeeping never blocks the user.
 */
export async function consumeUserWake(
	userId: string,
	cap: number,
): Promise<boolean> {
	try {
		const result = await database().query<{ wakes: number }>(
			`insert into y_wake_day(user_id,day,wakes) values($1,(now() at time zone 'utc')::date,1)
			 on conflict(user_id,day) do update set wakes=y_wake_day.wakes+1
			 returning wakes`,
			[userId],
		);
		return (result.rows[0]?.wakes ?? 1) <= cap;
	} catch (error) {
		console.error("y_squared.user_wake_count_failed", error);
		return true;
	}
}

/** SQL: the project (`$2` user, `$3` project) holds an archived cloud primary . */
const ARCHIVED_PRIMARY = `select 1 from agent_session a
	 where a.user_id=$2 and a.project_id=$3 and a.chat_role='y2' and a.execution_place='cloud'
	   and a.super_agent_rank=0 and a.archived_at is not null`;

/**
 * The project's cloud Y² chat, created on first need, never twice: the partial
 * unique index decides a race. It stands beside the project's newest thread
 * (same workspace, harness and model) or, when the project has none yet (it
 * was just added), beside the project's workspace row with the connected
 * `route` (none: the chat is dormant until a model is connected). A new chat
 * starts with the welcome line. Null when the project has no workspace row,
 * or when its Super agent is archived (it comes back by restoring it).
 */
export async function ensureYSquaredChat(
	userId: string,
	projectId: string,
	route?: { readonly harnessId: string; readonly modelId: string } | null,
): Promise<string | null> {
	const welcome = [
		{
			kind: "agentMessage",
			id: `welcome-${randomUUID()}`,
			text: Y_SQUARED_WELCOME,
			phase: "final_answer",
		},
	];
	const result = await database().query<{ id: string }>(
		`with reference as (
		   select workspace_id, harness, listed_model_id from agent_session
		   where user_id=$2 and project_id=$3 and parent_session_id is null
		     and chat_role is null and archived_at is null
		     and coalesce(listed_model_id,'') not like 'local/%'
		   order by updated_at desc limit 1
		 ), standing_beside as (
		   select * from reference
		   union all
		   select w.id, coalesce($5::text,'api'), $6::text from workspace w
		   where w.project_id=$3 and w.user_id=$2 and not exists(select 1 from reference)
		 ), inserted as (
		   insert into agent_session(id,user_id,project_id,workspace_id,harness,title,listed_model_id,status,chat_role,items)
		   select $1,$2,$3,workspace_id,harness,$4,listed_model_id,'starting','y2',$7::jsonb from standing_beside
		   -- A primary the person archived stays archived: never made again behind their back.
		   where not exists(${ARCHIVED_PRIMARY})
		   on conflict (user_id, project_id) where chat_role='y2' and archived_at is null and execution_place='cloud' and super_agent_rank=0 do nothing
		   returning id
		 )
		 select id from inserted
		 union all
		 select id from agent_session
		 where user_id=$2 and project_id=$3 and chat_role='y2' and archived_at is null
		   and execution_place='cloud' and super_agent_rank=0
		 limit 1`,
		[
			randomUUID(),
			userId,
			projectId,
			Y_SQUARED_TITLE,
			route?.harnessId ?? null,
			route?.modelId ?? null,
			JSON.stringify(welcome),
		],
	);
	// The Super agent row of a new project appears in every open tab.
	if (result.rows[0]) noteSessionsChanged(userId, projectId);
	return result.rows[0]?.id ?? null;
}

/**
 * A computer's Y² for a project, created on first need, never twice (the
 * partial unique index on project and device decides a race). It runs on that
 * computer, in the given folder, on the given local model: never a cloud
 * route, so it has no dormant "no model" state. Stands on the project's
 * workspace row like the cloud Y². Null when the project has no workspace row
 * or the computer is not the user's.
 */
export async function ensureComputerYSquaredChat(input: {
	readonly userId: string;
	readonly projectId: string;
	readonly deviceId: string;
	readonly folder: string;
	readonly modelId: string;
}): Promise<string | null> {
	const welcome = [
		{
			kind: "agentMessage",
			id: `welcome-${randomUUID()}`,
			text: Y_SQUARED_WELCOME,
			phase: "final_answer",
		},
	];
	const result = await database().query<{ id: string; created: boolean }>(
		`with inserted as (
		   insert into agent_session(id,user_id,project_id,workspace_id,harness,title,listed_model_id,status,chat_role,items,
		     execution_place,device_id,device_folder)
		   select $1,$2,$3,w.id,'api',$4,$5,'starting','y2',$6::jsonb,'device',d.id,$7
		   from workspace w, local_device d
		   where w.project_id=$3 and w.user_id=$2 and d.id=$8 and d.user_id=$2 and d.revoked_at is null
		   on conflict (user_id, project_id, device_id)
		     where chat_role='y2' and archived_at is null and device_id is not null do nothing
		   returning id
		 )
		 select id::text as id, true as created from inserted
		 union all
		 select id::text, false from agent_session
		 where user_id=$2 and project_id=$3 and chat_role='y2' and archived_at is null
		   and execution_place='device' and device_id=$8
		 limit 1`,
		[
			randomUUID(),
			input.userId,
			input.projectId,
			Y_SQUARED_TITLE,
			input.modelId,
			JSON.stringify(welcome),
			input.folder,
			input.deviceId,
		],
	);
	const row = result.rows[0];
	if (!row) return null;
	// A device chat's turns are never training data (trainingEligibleAtTurnStart).
	if (row.created) noteSessionsChanged(input.userId, input.projectId);
	return row.id;
}

/** Whether the project has a cloud thread that has run (or queued) a turn: what makes its cloud Y² worth listing next to a computer's. */
export async function projectHasCloudThread(
	userId: string,
	projectId: string,
): Promise<boolean> {
	const result = await database().query(
		`select 1 from agent_session s
		 where s.user_id=$1 and s.project_id::text=$2 and s.chat_role is null
		   and s.parent_session_id is null and s.archived_at is null
		   and s.execution_place='cloud'
		   and exists(select 1 from api_turn t where t.session_id=s.id)
		 limit 1`,
		[userId, projectId],
	);
	return result.rows.length > 0;
}

/** Turns Y² on for this user's live projects that never chose (see enableNeverChosenProjects). */
export async function enableDefaultYProjects(
	userId: string,
): Promise<string[]> {
	return enableNeverChosenProjects(database(), userId);
}

/**
 * The user's live Y projects that have a workspace but no live Y² chat: the
 * state that draws a project with no Super agent. Ids only.
 */
export async function projectsMissingYSquared(
	userId: string,
): Promise<string[]> {
	const result = await database().query<{ id: string }>(
		`select p.id from project p
		 where p.user_id=$1 and p.archived_at is null and p.y_enabled
		   and exists(select 1 from workspace w where w.project_id=p.id and w.user_id=p.user_id)
		   and not exists(select 1 from agent_session s
		     where s.project_id=p.id and s.user_id=p.user_id and s.chat_role='y2' and s.archived_at is null
		       and s.execution_place='cloud')
		   and not exists(select 1 from agent_session a
		     where a.project_id=p.id and a.user_id=p.user_id and a.chat_role='y2'
		       and a.execution_place='cloud' and a.super_agent_rank=0 and a.archived_at is not null)
		 limit 50`,
		[userId],
	);
	return result.rows.map((row) => row.id);
}
