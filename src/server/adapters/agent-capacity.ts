import { hubTopic } from "#/domain/user-hub";
import { database } from "./database";
import { noteSessionsChanged } from "./list-change-notes";
import { noteUserHub } from "./user-hub-notes";

export function modelConcurrencyLimits() {
	const worker = Number(process.env.YTIMESY_MODEL_CONCURRENCY ?? "4");
	// One owner decision for every user (docs/limits.md); the old setting name still works.
	const perUser = Number(
		process.env.YTIMESY_USER_RUNNING_TURNS ??
			process.env.YTIMESY_USER_TURN_CONCURRENCY ??
			"25",
	);
	// Each edge chat runs in its own Durable Object, so the fleet is not one worker's slots.
	const fleet = Number(process.env.YTIMESY_FLEET_TURN_CONCURRENCY ?? "256");
	if (!Number.isInteger(worker) || worker < 2 || worker > 32)
		throw new Error("Model concurrency must be between 2 and 32.");
	if (!Number.isInteger(perUser) || perUser < 2 || perUser > 64)
		throw new Error("Per-user concurrency must be between 2 and 64.");
	if (!Number.isInteger(fleet) || fleet < 2 || fleet > 10_000)
		throw new Error("Fleet concurrency must be between 2 and 10000.");
	return { worker, fleet, perUser };
}

/** Never shown to the person: they pressed Stop. */
export const HELPER_LEAD_STOPPED =
	"The agent starting this helper was stopped, so it did not start.";

/**
 * The turn of the lead that opened helper `$n`, share-locked: whether it was
 * stopped. Stop marks that turn first and reads the lead's helpers second, so
 * a start that locks it either ends before Stop looks (and is stopped with the
 * others) or sees the mark. A later turn of the lead does not count.
 */
export const stoppedLeadSql = (helper: string) =>
	`select t.cancel_requested as stopped from agent_session h join api_turn t on t.session_id=h.parent_session_id
	 where h.id=${helper} and t.created_at<=h.created_at order by t.created_at desc limit 1 for share of t`;

/**
 * Helpers of `parentIds` whose opening turn was stopped before their own first
 * turn was queued: at rest, not "Starting" for good.
 */
export async function restUnstartedHelpers(
	userId: string,
	parentIds: readonly string[],
) {
	const result = await database().query<{
		parent_session_id: string;
		project_id: string | null;
	}>(
		`update agent_session h set task_state='idle',turn_status='idle',updated_at=now()
		where h.user_id=$1 and h.parent_session_id=any($2::uuid[]) and h.task_state in ('draft','working')
		and not exists(select 1 from api_turn t where t.session_id=h.id and t.state in ('queued','running'))
		and (select t.cancel_requested from api_turn t where t.session_id=h.parent_session_id
		 and t.created_at<=h.created_at order by t.created_at desc limit 1)
		returning h.parent_session_id,h.project_id`,
		[userId, parentIds],
	);
	for (const row of result.rows) {
		noteUserHub(userId, [hubTopic.agents(row.parent_session_id)]);
		if (row.project_id) noteSessionsChanged(userId, row.project_id);
	}
}

/**
 * Marks an opened subagent working before its first send, so a second start
 * of the same row fails. How many subagents run is admitted earlier, by
 * subagentAdmission (depth, live children, tree size, budget); turns still
 * queue behind the per-user and fleet limits at dispatch.
 */
export async function reserveAgentTaskStart(
	userId: string,
	projectId: string,
	taskId: string,
) {
	const result = await database().query(
		`with lead as (${stoppedLeadSql("$3")})
		update agent_session set task_state='working',turn_status='running',updated_at=now()
		where id=$3 and user_id=$1 and project_id=$2 and parent_session_id is not null
		and not exists(select 1 from lead where stopped)
		and task_state in ('draft','idle') and turn_status <> 'running'
		and not exists(select 1 from api_turn t where t.session_id=$3 and t.state in ('queued','running'))
		returning id,parent_session_id`,
		[userId, projectId, taskId],
	);
	if (!result.rowCount) {
		const lead = await database().query<{ stopped: boolean; parent: string }>(
			`select t.stopped,h.parent_session_id as parent from (${stoppedLeadSql("$1")}) t, agent_session h where h.id=$1 and h.user_id=$2`,
			[taskId, userId],
		);
		const [turn] = lead.rows;
		if (turn?.stopped) {
			await restUnstartedHelpers(userId, [turn.parent]);
			throw new Error(HELPER_LEAD_STOPPED);
		}
		throw new Error("The subagent is already running or no longer available.");
	}
	const parent = (result.rows[0] as { parent_session_id?: string } | undefined)
		?.parent_session_id;
	if (parent) noteUserHub(userId, [hubTopic.agents(parent)]);
	noteSessionsChanged(userId, projectId);
}

/**
 * Undoes reserveAgentTaskStart after a failed first send, so a retry can
 * reserve the same row again (one row, one reservation). Returns false when
 * the row is not reserved or a turn is already queued or running for it: the
 * send got through, and the start must not be repeated.
 */
export async function releaseAgentTaskStart(
	userId: string,
	projectId: string,
	taskId: string,
): Promise<boolean> {
	const result = await database().query(
		`update agent_session set task_state='draft',turn_status='idle',updated_at=now()
		where id=$3 and user_id=$1 and project_id=$2 and parent_session_id is not null
		and task_state='working'
		and not exists(select 1 from api_turn t where t.session_id=$3 and t.state in ('queued','running'))
		returning id,parent_session_id`,
		[userId, projectId, taskId],
	);
	const parent = (result.rows[0] as { parent_session_id?: string } | undefined)
		?.parent_session_id;
	if (parent) noteUserHub(userId, [hubTopic.agents(parent)]);
	if (result.rowCount) noteSessionsChanged(userId, projectId);
	return !!result.rowCount;
}
