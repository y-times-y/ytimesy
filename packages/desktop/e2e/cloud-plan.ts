/**
 * Cloud chats on the journeys' stack: no cloud machine runs a turn there, so
 * a cloud chat is put on the person's ChatGPT plan, whose send is accepted and
 * queued by the server (what a send writes is written when it is queued).
 */
import pg from "pg";
import { PINNED_CODEX_CLI_VERSION } from "../../../src/domain/guest-cli-pin";
import type { E2eContext } from "./harness";

/**
 * The person's ChatGPT plan, as the server holds it once they signed in: a
 * connected account and the plan's model list (its shared copy, so no request
 * reaches ChatGPT). The cloud chat runs on that plan's model and already has
 * its branch (nothing to ask GitHub). No turn runs here: what a send writes is
 * written when it is queued.
 */
export async function onChatGptPlan(
	context: E2eContext,
	chatId: string,
	modelId: string,
) {
	const client = new pg.Client({ connectionString: context.databaseUrl });
	await client.connect();
	try {
		const { rows } = await client.query<{ user_id: string }>(
			"select user_id from agent_session where id=$1",
			[chatId],
		);
		const userId = rows[0]?.user_id;
		if (!userId) throw new Error(`No chat ${chatId}`);
		await client.query(
			"delete from agent_account where user_id=$1 and provider='codex'",
			[userId],
		);
		await client.query(
			`insert into agent_account(user_id,provider,status,encrypted_codex_auth,plan_type,email)
			 values($1,'codex','connected','e2e-not-a-real-login','plus','e2e@ytimesy-eval.invalid')`,
			[userId],
		);
		await client.query(
			`insert into codex_catalog_cache(user_id,catalog,fetched_at) values($1,$2::jsonb,now())
			 on conflict(user_id) do update set catalog=excluded.catalog,fetched_at=now()`,
			[
				userId,
				JSON.stringify({
					clientVersion: PINNED_CODEX_CLI_VERSION,
					catalog: {
						models: [
							{
								slug: modelId,
								display_name: "GPT-6.1-Terra",
								visibility: "list",
								priority: 1,
								context_window: 272000,
								supported_reasoning_levels: [{ effort: "medium" }],
								default_reasoning_level: "medium",
							},
						],
					},
				}),
			],
		);
		await client.query(
			`update agent_session set harness='codex',listed_model_id=$2,working_branch='ytimesy/long-thread',
			 selected_branch='ytimesy/long-thread' where id=$1`,
			[chatId, modelId],
		);
	} finally {
		await client.end();
	}
}

/** The chat's owner has answered the desktop's cloud question (a closed "Help improve" card): a cloud send from the app asks nothing. */
export async function cloudQuestionAnswered(
	context: E2eContext,
	chatId: string,
) {
	const client = new pg.Client({ connectionString: context.databaseUrl });
	await client.connect();
	try {
		await client.query(
			`insert into training_prompt_dismissal(user_id)
			 select user_id from agent_session where id=$1 on conflict do nothing`,
			[chatId],
		);
	} finally {
		await client.end();
	}
}
