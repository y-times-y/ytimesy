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
 *
 * The journeys of one run share one stack and one signed-in person, so the
 * change is undone by the returned call (a journey calls it in `finally`): a
 * plan left connected changes what the next journey's composer offers
 * (model-per-chat failed on the Linux run of #390 for it: its "Alpha third"
 * was refused, "This project is a folder on this computer", right after the
 * plan journey in the same shard).
 */
export function onChatGptPlan(
	context: E2eContext,
	chatId: string,
	modelId: string,
) {
	return connect(context, chatId, modelId);
}

/** The same plan with no chat put on it: for a page that should offer its model from the start. */
export function connectChatGptPlan(context: E2eContext, modelId: string) {
	return connect(context, null, modelId);
}

async function connect(
	context: E2eContext,
	chatId: string | null,
	modelId: string,
) {
	const client = new pg.Client({ connectionString: context.databaseUrl });
	await client.connect();
	try {
		const { rows } = chatId
			? await client.query<{ user_id: string }>(
					"select user_id from agent_session where id=$1",
					[chatId],
				)
			: await client.query<{ user_id: string }>(
					// The signed-in person is the one with the stack's threads (E2eContext).
					"select user_id from agent_session order by created_at limit 1",
				);
		const userId = rows[0]?.user_id;
		if (!userId) throw new Error(`No person for ${chatId ?? "the plan"}`);
		const before = {
			account: (
				await client.query<{ row: unknown }>(
					"select to_jsonb(a) as row from agent_account a where user_id=$1 and provider='codex'",
					[userId],
				)
			).rows[0]?.row,
			catalog: (
				await client.query<{ row: unknown }>(
					"select to_jsonb(c) as row from codex_catalog_cache c where user_id=$1",
					[userId],
				)
			).rows[0]?.row,
			chat: (
				await client.query<{
					harness: string;
					listed_model_id: string | null;
					working_branch: string | null;
					selected_branch: string | null;
					status: string;
					turn_status: string;
					items: unknown;
				}>(
					"select harness,listed_model_id,working_branch,selected_branch,status,turn_status,items from agent_session where id=$1",
					[chatId],
				)
			).rows[0],
			turns: (
				await client.query<{ id: string }>(
					"select id from api_turn where session_id=$1",
					[chatId],
				)
			).rows.map((turn) => turn.id),
		};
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
		return async () => restore(context, userId, chatId, before);
	} finally {
		await client.end();
	}
}

type Before = {
	account: unknown;
	catalog: unknown;
	chat:
		| {
				harness: string;
				listed_model_id: string | null;
				working_branch: string | null;
				selected_branch: string | null;
				status: string;
				turn_status: string;
				items: unknown;
		  }
		| undefined;
	turns: readonly string[];
};

/** What `onChatGptPlan` found, put back: the plan, its model list and the chat's own harness and model. */
async function restore(
	context: E2eContext,
	userId: string,
	chatId: string | null,
	before: Before,
) {
	const client = new pg.Client({ connectionString: context.databaseUrl });
	await client.connect();
	try {
		await client.query(
			"delete from agent_account where user_id=$1 and provider='codex'",
			[userId],
		);
		if (before.account)
			await client.query(
				"insert into agent_account select * from jsonb_populate_record(null::agent_account, $1::jsonb)",
				[JSON.stringify(before.account)],
			);
		await client.query("delete from codex_catalog_cache where user_id=$1", [
			userId,
		]);
		if (before.catalog)
			await client.query(
				"insert into codex_catalog_cache select * from jsonb_populate_record(null::codex_catalog_cache, $1::jsonb)",
				[JSON.stringify(before.catalog)],
			);
		if (chatId && before.chat) {
			// The queued turn never runs here, and a chat takes one turn at a time:
			// left behind, it refused the next journey's send in the same chat.
			await client.query(
				"delete from api_turn where session_id=$1 and not (id = any($2::uuid[]))",
				[chatId, before.turns],
			);
			await client.query(
				// The chat as it was, its transcript and turn state too: the send of the
				// journey queued a message and left the chat Working in every list.
				`update agent_session set harness=$2,listed_model_id=$3,working_branch=$4,selected_branch=$5,
				 status=$6,turn_status=$7,items=$8::jsonb where id=$1`,
				[
					chatId,
					before.chat.harness,
					before.chat.listed_model_id,
					before.chat.working_branch,
					before.chat.selected_branch,
					before.chat.status,
					before.chat.turn_status,
					JSON.stringify(before.chat.items),
				],
			);
		}
	} finally {
		await client.end();
	}
}

/** Opens the model picker if needed and picks the plan's model; true once the composer shows it. */
export const PICK_TERRA = `(() => {
	const select = document.querySelector('#session-harness-select');
	if (/terra/i.test(select?.textContent || '')) return true;
	const option = [...document.querySelectorAll('[data-model-option]')].find((e) => /terra/i.test(e.title || e.textContent));
	if (option) option.click();
	else {
		// The picker opens on a source: the plan's is the one asked for.
		const plan = document.querySelector('button[title$="ChatGPT subscription"]');
		if (!document.querySelector('.model-picker-catalog')) select?.click();
		else if (plan && plan.getAttribute('aria-pressed') !== 'true') plan.click();
	}
	return false;
})()`;
