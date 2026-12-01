import type { ModelMessage } from "ai";
import type { SessionItem } from "#/domain/session-item";
import { database } from "./database";

export type SavedModelHistory = {
	readonly turnId: string;
	readonly version: string;
	readonly settled: boolean;
	readonly messages: ModelMessage[];
};

/**
 * A modern turn's working transcript, starting at its own user message. Older
 * visible turns stay in Postgres and are never returned by this query. Model
 * history is independent: a matching local predecessor supplies its prefix.
 * A missing marker or a stale lease returns null, never the whole transcript.
 */
export async function activeTurnHistory(
	turnId: string,
	leaseId: string,
	from: string,
	copy: SavedModelHistory | null = null,
): Promise<{
	messages: ModelMessage[];
	items: SessionItem[];
	items_rev: string;
} | null> {
	const row = (
		await database().query<{
			messages: ModelMessage[];
			messages_after: number | null;
			items: SessionItem[];
			items_rev: string;
		}>(
			`with base as (select t.base_count as after from api_turn t
			 where t.id=$1 and t.base_turn_id::text=$4 and t.base_count=$7::int
			 and (t.base_version=$5 or $6::boolean))
			 select case when exists(select 1 from base)
			 then (select coalesce(jsonb_agg(e order by n),'[]'::jsonb)
			  from jsonb_array_elements(api_turn_effective_messages(t)) with ordinality x(e,n)
			  where n > (select after from base)) else api_turn_effective_messages(t) end as messages,
			 (select after from base) as messages_after,
			 (select coalesce(jsonb_agg(i.item order by i.position),'[]'::jsonb)
			  from agent_session_item i where i.session_id=s.id and i.position>=anchor.position) as items,
			 s.items_rev::text as items_rev
			 from api_turn t join agent_session s on s.id=t.session_id
			 cross join lateral (select i.position from agent_session_item i
			  where i.session_id=s.id and i.item_id=$3 order by i.position desc limit 1) anchor
			 where t.id=$1 and t.lease_id=$2 and t.items->>'from'=$3`,
			[
				turnId,
				leaseId,
				from,
				copy?.turnId ?? null,
				copy?.version ?? null,
				copy?.settled ?? false,
				copy?.messages.length ?? null,
			],
		)
	).rows[0];
	if (!row) return null;
	return {
		messages:
			row.messages_after !== null && copy
				? [...copy.messages, ...row.messages]
				: row.messages,
		items: row.items,
		items_rev: row.items_rev,
	};
}

/**
 * What a turn runner box is sent to run a turn (turn-box-routes.ts `history`):
 * the turn's own items (from its first item, `from`, to the end of the chat:
 * the chat's older items never leave the database) and its model messages.
 * With `messageTail` only the last that many messages are returned, and
 * `messagesFrom` says how many came before them: the box writes its messages
 * back relative to that offset (checkpointApiTurn `messagesFrom`), so the
 * earlier ones stay in the row untouched. A Claude Code turn needs no more
 * than the tail: its `claude` process keeps its own session on the VM and its
 * prompt is the user messages since the last answer plus bounded context.
 * Null when the row no longer names `from` or the lease moved; `version` is
 * the row's `updated_at`, for the box's not-modified check.
 */
export async function boxTurnHistory(
	turnId: string,
	leaseId: string,
	from: string,
	options: { messageTail?: number; knownVersion?: string } = {},
): Promise<
	| { notModified: true; version: string }
	| {
			notModified: false;
			version: string;
			messages: ModelMessage[];
			messagesFrom: number;
			items: SessionItem[];
	  }
	| null
> {
	const tail = options.messageTail ?? null;
	if (tail !== null && (!Number.isSafeInteger(tail) || tail < 1))
		throw new Error("Invalid message tail.");
	const row = (
		await database().query<{
			version: string;
			unchanged: boolean;
			messages: ModelMessage[];
			messages_from: number;
			items: SessionItem[];
		}>(
			`select t.updated_at::text as version,t.updated_at::text=$5::text as unchanged,
			 case when t.updated_at::text=$5::text then '[]'::jsonb when $4::int is null then api_turn_effective_messages(t)
			  else (select coalesce(jsonb_agg(e order by n),'[]'::jsonb)
			   from jsonb_array_elements(api_turn_effective_messages(t)) with ordinality x(e,n)
			   where n > api_turn_message_count(t)-$4::int) end as messages,
			 case when $4::int is null then 0
			  else greatest(api_turn_message_count(t)-$4::int,0) end as messages_from,
			 case when t.updated_at::text=$5::text then '[]'::jsonb else (select coalesce(jsonb_agg(i.item order by i.position),'[]'::jsonb)
			  from agent_session_item i where i.session_id=t.session_id and i.position>=anchor.position) end as items
			 from api_turn t
			 cross join lateral (select i.position from agent_session_item i
			  where i.session_id=t.session_id and i.item_id=$3 order by i.position desc limit 1) anchor
			 where t.id=$1 and t.lease_id=$2 and t.items->>'from'=$3`,
			[turnId, leaseId, from, tail, options.knownVersion ?? null],
		)
	).rows[0];
	if (!row) return null;
	if (row.unchanged) return { notModified: true, version: row.version };
	return {
		notModified: false,
		version: row.version,
		messages: row.messages,
		messagesFrom: Number(row.messages_from),
		items: row.items,
	};
}
