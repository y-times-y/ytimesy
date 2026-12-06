import { TRAINING_POLICY_VERSION } from "#/content/legal/versions";
import {
	CLOUD_CONSENT_REFUSAL,
	CLOUD_CONSENT_REQUIRED,
	cloudConsentRefused,
} from "#/domain/cloud-use-consent";
import {
	TRAINING_CONSENT_OFF,
	type TrainingConsent,
} from "#/domain/training-consent";
import { database } from "./database";

/**
 * SQL for api_turn.training_eligible at the moment a turn is queued:
 * turnTrainingEligible() over the owner's consent row (none = off) and the
 * chat's project exclusion. `user` and `session` are parameter placeholders.
 *
 * A chat that runs on the user's computer (docs/local-execution.md) is never
 * eligible, and neither is one that ever did (moved to the cloud later): its
 * history holds output and files from that computer
 * (src/content/legal/training-opt-in.md).
 */
export function trainingEligibleAtTurnStart(user: string, session: string) {
	return `coalesce((select c.enabled and not p.training_excluded
			and s.execution_place='cloud'
			and not exists (select 1 from api_turn d where d.session_id=s.id and d.executor='device')
			and not exists (select 1 from agent_session ps where ps.id=s.parent_session_id
				and (ps.execution_place='device'
					or exists (select 1 from api_turn pd where pd.session_id=ps.id and pd.executor='device')))
		from training_consent c
		join agent_session s on s.user_id=c.user_id join project p on p.id=s.project_id
		where c.user_id=${user} and s.id=${session}), false)`;
}

/**
 * Withdraws the eligibility of every turn a chat already stored (made while
 * it was in the cloud) when it is placed on a computer: from then on its
 * history is local and private.
 */
export async function withdrawTrainingForChat(sessionId: string) {
	await database().query(
		"update api_turn set training_eligible=false where session_id=$1 and training_eligible",
		[sessionId],
	);
}

export async function trainingConsentFor(
	userId: string,
): Promise<TrainingConsent> {
	const row = (
		await database().query<{
			enabled: boolean;
			policy_version: string;
			changed_at: Date;
		}>(
			"select enabled,policy_version,changed_at from training_consent where user_id=$1",
			[userId],
		)
	).rows[0];
	return row
		? {
				enabled: row.enabled,
				policyVersion: row.policy_version,
				changedAt: new Date(row.changed_at).toISOString(),
			}
		: TRAINING_CONSENT_OFF;
}

/**
 * Sets the account consent and appends the audit event in one transaction.
 * Turning it off also withdraws every earlier turn's eligibility at once.
 */
export async function setTrainingConsent(
	userId: string,
	enabled: boolean,
	source: "settings" | "onboarding" | "cloud-first-use",
) {
	const client = await database().connect();
	try {
		await client.query("begin");
		await client.query(
			`insert into training_consent(user_id,enabled,policy_version,source) values($1,$2,$3,$4)
			 on conflict(user_id) do update set enabled=excluded.enabled,policy_version=excluded.policy_version,
			 source=excluded.source,changed_at=now()`,
			[userId, enabled, TRAINING_POLICY_VERSION, source],
		);
		await client.query(
			"insert into training_consent_event(user_id,enabled,policy_version,source) values($1,$2,$3,$4)",
			[userId, enabled, TRAINING_POLICY_VERSION, source],
		);
		if (!enabled)
			await client.query(
				"update api_turn set training_eligible=false where user_id=$1 and training_eligible",
				[userId],
			);
		await client.query("commit");
	} catch (error) {
		await client.query("rollback");
		throw error;
	} finally {
		client.release();
	}
}

/**
 * Whether to show the "Help improve ytimesy" card: the account never set
 * consent (no row, so it is off) and never closed the card unanswered.
 */
export async function trainingPromptDue(userId: string) {
	const row = (
		await database().query<{ due: boolean }>(
			`select not exists(select 1 from training_consent where user_id=$1)
			 and not exists(select 1 from training_prompt_dismissal where user_id=$1) as due`,
			[userId],
		)
	).rows[0];
	return row?.due ?? false;
}

/** Closing the card without continuing: nothing about consent is recorded. */
export async function dismissTrainingPrompt(userId: string) {
	await database().query(
		"insert into training_prompt_dismissal(user_id) values($1) on conflict(user_id) do nothing",
		[userId],
	);
}

/** Null when the project is not the user's. */
export async function projectTrainingExcluded(
	userId: string,
	projectId: string,
) {
	const row = (
		await database().query<{ training_excluded: boolean }>(
			"select training_excluded from project where id=$1 and user_id=$2",
			[projectId, userId],
		)
	).rows[0];
	return row ? row.training_excluded : null;
}

/**
 * Whether the account has answered the cloud question: a saved training
 * choice (on or off, from the web, Settings or the desktop dialog), or a
 * "Help improve ytimesy" card it closed on the web. No row at all is unanswered.
 */
export async function cloudConsentAnswered(userId: string) {
	const row = (
		await database().query<{ answered: boolean }>(
			`select exists(select 1 from training_consent where user_id=$1)
			 or exists(select 1 from training_prompt_dismissal where user_id=$1) as answered`,
			[userId],
		)
	).rows[0];
	return row?.answered === true;
}

/**
 * The desktop app's first cloud use: records the answer (training off unless
 * the person switched it on). An account that already answered keeps its
 * answer; a second tab or an old page changes nothing.
 */
export async function answerCloudConsent(userId: string, enabled: boolean) {
	if (!(await cloudConsentAnswered(userId)))
		await setTrainingConsent(userId, enabled, "cloud-first-use");
	return trainingConsentFor(userId);
}

/**
 * Refuses a cloud send from the desktop app until the account has answered
 * (src/domain/cloud-use-consent.ts), so an old page cannot skip the dialog.
 */
export async function assertCloudConsent(input: {
	readonly userId: string;
	readonly desktop: boolean;
	readonly toCloud: boolean;
}) {
	if (!input.desktop || !input.toCloud) return;
	const answered = await cloudConsentAnswered(input.userId);
	if (cloudConsentRefused({ ...input, answered }))
		throw new Response(CLOUD_CONSENT_REFUSAL, {
			status: 403,
			headers: { "x-ytimesy-reason": CLOUD_CONSENT_REQUIRED },
		});
}

/** Excluding a project also withdraws the eligibility of its chats' earlier turns. */
export async function setProjectTrainingExcluded(
	userId: string,
	projectId: string,
	excluded: boolean,
) {
	const client = await database().connect();
	try {
		await client.query("begin");
		const updated = await client.query(
			"update project set training_excluded=$3 where id=$1 and user_id=$2 returning id",
			[projectId, userId, excluded],
		);
		if (!updated.rows.length)
			throw new Response("Project is not available.", { status: 404 });
		if (excluded)
			await client.query(
				`update api_turn t set training_eligible=false from agent_session s
				 where s.id=t.session_id and s.project_id=$1 and t.user_id=$2 and t.training_eligible`,
				[projectId, userId],
			);
		await client.query("commit");
	} catch (error) {
		await client.query("rollback");
		throw error;
	} finally {
		client.release();
	}
}
