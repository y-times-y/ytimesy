import { LOAD_USER_PREFIX, TEST_ACCOUNT_ID } from "#/domain/test-account";
import {
	STUCK_MINUTES,
	TRAFFIC_WINDOW_MINUTES,
	type TrafficSnapshot,
} from "#/domain/traffic-alerts";
import { NOT_CANARY_CHAT } from "./canary-chat";
import { database } from "./database";

/**
 * One aggregate over real users' turns, read-only. Real: not the test
 * account, not a ytimesy-load-NNN user, not a canary chat, not a child
 * (subagent) chat. Family is the model id's first word (a "maker/model" id
 * gives the maker), grouped with the overall row by grouping sets.
 * Reads api_turn(state, created_at) (index api_turn_worker), heartbeat_at,
 * updated_at, model_id, user_id, session_id, and agent_session(id,
 * chat_role, parent_session_id) by primary key.
 * Window rows: created in the last 15 minutes. Stuck rows: queued or running
 * and created within the last day (an older orphan is the lease sweep's).
 */
export const TRAFFIC_SNAPSHOT_SQL = `
select family,
  count(*) filter (where in_window) as turns,
  count(*) filter (where in_window and state in ('completed','failed')) as finished,
  count(*) filter (where in_window and state = 'failed') as failed,
  coalesce(percentile_cont(0.9) within group (order by wait) filter (where in_window), 0) as p90_wait,
  count(*) filter (where stuck) as stuck
from (
  select lower(regexp_replace(t.model_id, '[/-].*$', '')) as family, t.state,
    t.created_at > now() - interval '${TRAFFIC_WINDOW_MINUTES} minutes' as in_window,
    case when t.state = 'queued' then extract(epoch from now() - t.created_at) else 0 end as wait,
    (t.state = 'queued' and t.created_at < now() - interval '${STUCK_MINUTES} minutes')
      or (t.state = 'running' and coalesce(t.heartbeat_at, t.updated_at) < now() - interval '${STUCK_MINUTES} minutes') as stuck
  from api_turn t
  join agent_session s on s.id = t.session_id
  where (t.created_at > now() - interval '${TRAFFIC_WINDOW_MINUTES} minutes'
      or (t.state in ('queued','running') and t.created_at > now() - interval '1 day'))
    and t.user_id <> $1 and t.user_id !~ $2
    and ${NOT_CANARY_CHAT} and s.parent_session_id is null
) x
group by grouping sets ((family), ())`;

type Row = {
	family: string | null;
	turns: string | number;
	finished: string | number;
	failed: string | number;
	p90_wait: string | number;
	stuck: string | number;
};

export async function trafficSnapshot(
	query: (sql: string, values: unknown[]) => Promise<{ rows: Row[] }> = (
		sql,
		values,
	) => database().query<Row>(sql, values),
): Promise<TrafficSnapshot> {
	const { rows } = await query(TRAFFIC_SNAPSHOT_SQL, [
		TEST_ACCOUNT_ID,
		`^${LOAD_USER_PREFIX}[0-9]{3}$`,
	]);
	const overall = rows.find((row) => row.family === null);
	return {
		turns: Number(overall?.turns ?? 0),
		finished: Number(overall?.finished ?? 0),
		failed: Number(overall?.failed ?? 0),
		p90QueueWaitSeconds: Number(overall?.p90_wait ?? 0),
		stuck: Number(overall?.stuck ?? 0),
		families: rows
			.filter((row) => row.family !== null)
			.map((row) => ({
				family: String(row.family),
				finished: Number(row.finished),
				failed: Number(row.failed),
			})),
	};
}
