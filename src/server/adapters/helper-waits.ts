import { INTERNAL_EVENT_NAME } from "#/domain/child-task-activity";
import type { HelperWake } from "#/domain/helper-wait";
import { hubTopic } from "#/domain/user-hub";
import { LIVE_ROOT_SQL, noteWakes } from "./chat-wakes";
import { poolQuery } from "./pg-transaction";
import { noteUserHub } from "./user-hub-notes";

/**
 * Cloud helpers between turns that wait to be woken (src/domain/helper-wait.ts):
 * `task_state` 'waiting' with no turn running, and in `task_summary` what for.
 */

const DAY = 24 * 60 * 60_000;

/** Whether `q`, a row of a helper's mailbox, is a wake's message (chatWakeQueueText). */
const isWakeMessageSql = (marker: string) =>
	`strpos(q.message || coalesce(q.queued_send#>>'{item,text}',''),${marker}) > 0`;
const ANY_WAKE = `'${INTERNAL_EVENT_NAME}wake:'`;

/** What a helper waits for, also what fired and still waits in its mailbox. */
export async function helperWakes(
	userId: string,
	helperId: string,
): Promise<HelperWake[]> {
	const { rows } = await poolQuery(
		`select * from (
		   select w.id,w.reason,w.repeats,w.status='active' as active,w.fires,w.created_at,
		     exists(select 1 from agent_peer_inbox q where q.recipient_id=$2 and not q.accepted
		       and ${isWakeMessageSql(`${ANY_WAKE}||w.id||':'`)}) as unread
		   from chat_wake w where w.user_id=$1 and w.session_id=$2 and w.status<>'cancelled') own
		 where active or unread order by created_at,id`,
		[userId, helperId],
	);
	return rows.map(({ created_at: _at, ...wake }) => wake) as HelperWake[];
}

/** Puts a helper whose turn just completed to waiting; false when it was stopped or works again. */
export async function parkHelper(helperId: string, waitingText: string) {
	const { rows } = await poolQuery(
		`update agent_session set task_state='waiting',task_summary=$2,updated_at=now()
		 where id=$1 and agent_role is not null and turn_status<>'running' and task_state in ('done','waiting')
		 returning user_id,parent_session_id`,
		[helperId, waitingText],
	);
	const [parked] = rows;
	if (parked)
		noteUserHub(String(parked.user_id), [
			hubTopic.agents(String(parked.parent_session_id)),
		]);
	return parked !== undefined;
}

/** What a helper at rest waits for; null: it works, or is finished. */
export async function helperWaitingNow(
	helperId: string,
): Promise<string | null> {
	const { rows } = await poolQuery(
		`select task_summary from agent_session
		 where id=$1 and agent_role is not null and task_state='waiting' and turn_status<>'running'`,
		[helperId],
	);
	return typeof rows[0]?.task_summary === "string"
		? rows[0].task_summary
		: null;
}

/** Helpers were stopped: nothing wakes them again, and none is reported as finished. */
export async function endHelperWaits(
	userId: string,
	helperIds: readonly string[],
	now: number,
) {
	if (!helperIds.length) return;
	const ended = await poolQuery(
		`update chat_wake set status='cancelled',due_at=null,ended_at=$3
		 where user_id=$1 and session_id=any($2::uuid[]) and status in ('active','blocked')
		 returning root_session_id`,
		[userId, [...helperIds], now],
	);
	// One that fired a moment ago may wait in the mailbox for the stopped turn's end.
	await poolQuery(
		`delete from agent_peer_inbox q where q.recipient_id=any($1::uuid[]) and not q.accepted
		   and ${isWakeMessageSql(ANY_WAKE)}`,
		[[...helperIds]],
	);
	const rested = await poolQuery(
		`update agent_session set task_state='idle',task_summary=null,updated_at=now()
		 where user_id=$1 and id=any($2::uuid[]) and task_state='waiting' and turn_status<>'running'
		 returning parent_session_id`,
		[userId, [...helperIds]],
	);
	for (const root of new Set(ended.rows.map((row) => row.root_session_id)))
		noteWakes(userId, String(root));
	const parents = new Set(rested.rows.map((row) => row.parent_session_id));
	if (parents.size)
		noteUserHub(
			userId,
			[...parents].map((parent) => hubTopic.agents(String(parent))),
		);
}

/** A helper was told to report, or did: nothing may wake it to work on and report again. */
export async function endHelperWakes(helperId: string) {
	const { rows } = await poolQuery(
		`update chat_wake set status='cancelled',due_at=null,ended_at=$2
		 where session_id=$1 and status in ('active','blocked')
		 returning user_id,root_session_id`,
		[helperId, Date.now()],
	);
	const [ended] = rows;
	if (ended) noteWakes(String(ended.user_id), String(ended.root_session_id));
}

/** A helper that could not be told its waits ended: its last words go to its lead as its report. */
export async function finishWaitingHelper(helperId: string) {
	await poolQuery(
		`update agent_session set task_state='done',updated_at=now()
		 where id=$1 and task_state='waiting' and turn_status<>'running'`,
		[helperId],
	);
}

/**
 * Waiting helpers that no time, event or command is going to wake: cancelled by
 * the person, blocked, or a command that ended with its machine. One parked just
 * now may have its next turn in the queue still.
 */
export async function strandedHelpers(limit = 20) {
	const { rows } = await poolQuery(
		`select s.id,s.user_id from agent_session s
		 where s.task_state='waiting' and s.agent_role is not null and s.parent_session_id is not null
		   and s.turn_status<>'running' and s.updated_at < now() - interval '30 seconds'
		   and not exists(select 1 from chat_wake w where w.session_id=s.id and w.status='active')
		   and not exists(select 1 from agent_session_item i where i.session_id=s.id
		     and i.kind='dynamicToolCall' and i.item #>> '{background,wake}'='true'
		     and (i.item #> '{background,exitCode}') is null)
		 order by s.updated_at limit $1`,
		[limit],
	);
	return rows.map((row) => ({
		id: String(row.id),
		userId: String(row.user_id),
	}));
}

/** The commands a chat and its helpers asked to be woken by: how many run, and how many were started in a day. */
export async function commandWakesOfTree(input: {
	readonly userId: string;
	readonly sessionId: string;
	readonly now: number;
	readonly maxSeconds: number;
}): Promise<{ running: number; today: number }> {
	const { rows } = await poolQuery(
		`with recursive root as (${LIVE_ROOT_SQL}),
		 tree as (
		   select id from root
		   union all
		   select s.id from agent_session s join tree t on s.parent_session_id=t.id)
		 select count(*) filter (where (i.item #> '{background,exitCode}') is null
		     and (i.item #>> '{background,startedAt}')::float8 > $3)::int as running,
		   count(*) filter (where (i.item #>> '{background,startedAt}')::float8 > $4)::int as today
		 from tree join agent_session_item i on i.session_id=tree.id
		 where i.kind='dynamicToolCall' and i.item #>> '{background,wake}'='true'`,
		[
			input.sessionId,
			input.userId,
			input.now - input.maxSeconds * 1_000,
			input.now - DAY,
		],
	);
	const [counted] = rows;
	return {
		running: Number(counted?.running ?? 0),
		today: Number(counted?.today ?? 0),
	};
}
