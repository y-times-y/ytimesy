import type { AgentProviderId } from "#/domain/agent-provider";
import { SessionItemId } from "#/domain/ids";
import { jsonbText } from "#/domain/jsonb";
import type { SessionItem } from "#/domain/session-item";
import { wakeConversationProgress } from "./conversation-progress-wake";
import { database } from "./database";
import { forgetPeerInboxObservation } from "./peer-inbox-observation";
import { sessionItemsSql } from "./session-items-sql";
import { transcriptTailEnabled } from "./turn-items-storage";

/**
 * The `set` of the chat's items for the model-change line: appended to the
 * effective chat (with the tail understood) only while the chat is idle and
 * lacks the line, and the tail cleared in the same condition; otherwise the
 * row's columns stay as they are.
 */
function lineItemsSql() {
	const effective = sessionItemsSql("s");
	const adds = `t.turn_status <> 'running'
		       and not coalesce(${effective},'[]'::jsonb) @> jsonb_build_array(jsonb_build_object('id',$7::text))`;
	return `items=case when ${adds}
		       then coalesce(${effective},'[]'::jsonb)||$5::jsonb else s.items end${
							transcriptTailEnabled()
								? `,
		     items_tail=case when ${adds} then null else s.items_tail end,
		     items_tail_from=case when ${adds} then null else s.items_tail_from end`
								: ""
}`;
}

export type ThreadModelChange = {
	readonly userId: string;
	readonly projectId: string;
	readonly sessionId: string;
	/** The route id the send path takes. */
	readonly modelId: string;
	readonly harness: AgentProviderId;
	readonly variant?: string;
	readonly speed?: "fast" | "ultrafast";
	/** The quiet line for the thread's transcript. */
	readonly line: string;
	/** Makes the line's id stable: a replayed change adds it once. */
	readonly changeId: string;
	/** Refuse a change if the turn started before the row lock. */
	readonly requireIdle?: boolean;
};

/** A selection is pending until a new turn records its own settings. */
export async function threadModelSettings(
	userId: string,
	sessionId: string,
	modelId: string,
): Promise<{
	variant?: string;
	speed?: "fast" | "ultrafast";
	fast?: boolean;
} | null> {
	const result = await database().query<{
		settings: {
			variant?: string;
			speed?: "fast" | "ultrafast";
			fast?: boolean;
		};
	}>(
		`select s.model_selection->'settings' as settings from agent_session s
		 where s.id=$1 and s.user_id=$2 and s.listed_model_id=$3
		   and s.model_selection->>'modelId'=$3
		   and (s.model_selection->>'turnCount')::bigint =
		     (select count(*) from api_turn t where t.session_id=s.id)`,
		[sessionId, userId, modelId],
	);
	return result.rows[0]?.settings ?? null;
}

/**
 * Points a root thread at a model without changing the running turn's harness.
 * Waiting sends move too; only an idle transcript gets the quiet notice.
 */
export async function setThreadModel(
	change: ThreadModelChange,
): Promise<{ found: boolean; lineWritten: boolean; running?: boolean }> {
	const line: SessionItem = {
		kind: "notice",
		id: SessionItemId(`${change.sessionId}:model-change:${change.changeId}`),
		message: change.line,
	};
	const queued = {
		harnessId: change.harness,
		modelId: change.modelId,
		...(change.variant ? { variant: change.variant } : {}),
		...(change.speed
			? change.harness === "codex"
				? { fast: true }
				: { speed: change.speed }
			: {}),
	};
	const result = await database().query<{
		found: number;
		line: boolean | null;
		running: boolean;
	}>(
		`/* setThreadModel */ with target as (
		   select id, turn_status from agent_session
		   where id=$1 and user_id=$2 and project_id=$3 and parent_session_id is null
		     and agent_role is null and chat_role is distinct from 'y2'
		   for update),
		 changed as (
		   update agent_session s set listed_model_id=$4, updated_at=now(),
		     model_selection=jsonb_build_object('modelId',$4::text,'settings',$6::jsonb - 'harnessId' - 'modelId',
		       'turnCount',(select count(*) from api_turn where session_id=s.id)),
		     ${lineItemsSql()}
		   from target t where s.id=t.id and (not $8::boolean or t.turn_status <> 'running') returning t.id, t.turn_status as before),
		 waiting as (
		   update agent_peer_inbox q
		   set queued_send=(q.queued_send - 'variant' - 'speed' - 'fast' - 'alternateContext')||$6::jsonb
		   where q.recipient_id in (select id from changed) and not q.accepted and q.queued_send is not null
		   returning q.id)
		 select (select count(*) from target)::int as found,
		        (select bool_or(before <> 'running') from changed) as line,
		        ($8::boolean and exists(select 1 from target where turn_status='running')) as running`,
		[
			change.sessionId,
			change.userId,
			change.projectId,
			change.modelId,
			jsonbText([line]),
			jsonbText(queued),
			line.id,
			change.requireIdle ?? false,
		],
	);
	const row = result.rows[0];
	if (!row?.found) return { found: false, lineWritten: false };
	if (row.running) return { found: true, lineWritten: false, running: true };
	forgetPeerInboxObservation(change.sessionId);
	await wakeConversationProgress().catch(() => undefined);
	return { found: true, lineWritten: row.line === true };
}
