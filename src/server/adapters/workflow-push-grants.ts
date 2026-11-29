import type { WorkflowPushRecord } from "#/domain/workflow-push";
import { database } from "./database";

/** A refused workspace push lets the same chat's retry of that branch ask for the permission this long. */
const REFUSAL_RETRY_MINUTES = 60;

/**
 * Rows in workflow_push_grant: each `workflows: write` request (the daily
 * digest counts them) and each workspace push GitHub refused for lacking
 * it. No content, only the chat, repository, branch and path count.
 */
export const workflowPushGrants = {
	async record(row: WorkflowPushRecord) {
		await database().query(
			`with expired as (
			   delete from workflow_push_grant where created_at < now() - interval '30 days'
			 )
			 insert into workflow_push_grant(user_id,project_id,session_id,owner,name,branch,path_count,outcome)
			 values($1,$2,$3,$4,$5,$6,$7,$8)`,
			[
				row.userId,
				row.projectId,
				row.sessionId,
				row.owner,
				row.name,
				row.branch,
				row.pathCount,
				row.outcome,
			],
		);
	},

	/** Workflow paths GitHub named when it last refused this chat's push of this branch (recently); 0 when it did not. */
	async recentlyRefused(input: {
		sessionId: string;
		owner: string;
		name: string;
		branch: string;
	}) {
		const result = await database().query<{ pathCount: number }>(
			`select path_count as "pathCount" from workflow_push_grant
			 where outcome='refused' and session_id=$1 and lower(owner)=lower($2) and lower(name)=lower($3) and branch=$4
			   and created_at > now() - make_interval(mins => $5)
			 order by created_at desc limit 1`,
			[
				input.sessionId,
				input.owner,
				input.name,
				input.branch,
				REFUSAL_RETRY_MINUTES,
			],
		);
		return result.rows[0]?.pathCount ?? 0;
	},

	/** Requests on one UTC day (YYYY-MM-DD), for the daily digest. */
	async requestedOnDay(day: string) {
		const result = await database().query<{ count: number }>(
			`select count(*)::int as count from workflow_push_grant
			 where outcome='requested' and created_at >= $1::date and created_at < $1::date + 1`,
			[day],
		);
		return result.rows[0]?.count ?? 0;
	},
};

/** project.allow_workflow_push; false for a project the user does not own. */
export async function projectAllowsWorkflowPush(
	userId: string,
	projectId: string,
) {
	const row = (
		await database().query<{ allow_workflow_push: boolean }>(
			"select allow_workflow_push from project where id=$1 and user_id=$2",
			[projectId, userId],
		)
	).rows[0];
	return row?.allow_workflow_push === true;
}
