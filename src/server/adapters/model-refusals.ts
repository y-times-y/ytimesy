import { MODEL_REFUSAL_MS } from "#/domain/model-refusals";
import { database } from "./database";

/** `plan_usage` holds at most 2048 bytes (a check on the column). */
const MAX_PLAN_USAGE_BYTES = 2048;
const MAX_REFUSALS = 4;
const MAX_MODEL_ID = 200;

/**
 * The refusals in `plan_usage` that still stand, as an object to merge into
 * it: `{"modelRefusals":{…}}`, or `{}` when none do.
 */
export const STANDING_REFUSALS_SQL = `jsonb_strip_nulls(jsonb_build_object('modelRefusals',
	(select jsonb_object_agg(key,value) from jsonb_each(coalesce(plan_usage->'modelRefusals','{}'::jsonb))
	 where value::text::numeric > extract(epoch from now())*1000)))`;

/**
 * `expression` when it fits the column, else without the account's model
 * list, the one large part: xAI is asked for it again.
 */
export const fittingPlanUsageSql = (expression: string) =>
	`(select case when pg_column_size(next) <= ${MAX_PLAN_USAGE_BYTES} then next else next - 'grokModels' end
	  from (select ${expression} as next) fitting)`;

/**
 * Remembers that the account behind a connection may not use a model now. The
 * revision keeps a late answer off a connection signed in again or given a
 * new key meanwhile. xAI's own model list becomes due to be read again. Never
 * throws: without the memory the next turn is refused once more.
 */
export async function rememberModelRefusal(
	userId: string,
	route: {
		readonly connectionId: string;
		readonly connectionRevision: string;
		readonly modelId: string;
	},
): Promise<void> {
	if (!route.modelId || route.modelId.length > MAX_MODEL_ID) return;
	try {
		await database().query(
			`update model_connection set plan_usage=${fittingPlanUsageSql(`
			 coalesce(plan_usage,'{}'::jsonb)
			 || case when jsonb_typeof(plan_usage->'grokModels')='object'
			    then jsonb_build_object('grokModels',plan_usage->'grokModels' || '{"checkedAt":0}'::jsonb)
			    else '{}'::jsonb end
			 || jsonb_build_object('modelRefusals',
			    jsonb_build_object($4::text,floor(extract(epoch from now())*1000)::bigint+$5::bigint)
			    || coalesce((select jsonb_object_agg(key,value) from (
			       select key,value from jsonb_each(coalesce(plan_usage->'modelRefusals','{}'::jsonb))
			       where key<>$4::text and value::text::numeric > extract(epoch from now())*1000
			       order by value::text::numeric desc limit ${MAX_REFUSALS - 1}) kept),'{}'::jsonb))`)}
			 where user_id=$1 and id=$2 and revision=$3`,
			[
				userId,
				route.connectionId,
				route.connectionRevision,
				route.modelId,
				MODEL_REFUSAL_MS,
			],
		);
	} catch (error) {
		console.warn("A model refusal could not be remembered.", {
			reason: error instanceof Error ? error.name : "unknown",
		});
	}
}

/** The model answered, so its refusal is over. Never throws. */
export async function forgetModelRefusal(
	userId: string,
	connectionId: string,
	modelId: string,
): Promise<void> {
	try {
		await database().query(
			`update model_connection set plan_usage=plan_usage #- array['modelRefusals',$3::text]
			 where user_id=$1 and id=$2 and jsonb_exists(plan_usage->'modelRefusals',$3::text)`,
			[userId, connectionId, modelId],
		);
	} catch (error) {
		console.warn("A model refusal could not be cleared.", {
			reason: error instanceof Error ? error.name : "unknown",
		});
	}
}

/**
 * The fetch of a request for `modelId`: when the model was remembered as
 * refused, the first answer that works clears it. Any other model's fetch is
 * returned as it is.
 */
export function forgettingModelRefusal(
	userId: string,
	connection: {
		readonly id: string;
		readonly refusedModels?: readonly string[];
	},
	modelId: string,
	send: typeof globalThis.fetch,
): typeof globalThis.fetch {
	if (!connection.refusedModels?.includes(modelId)) return send;
	let cleared = false;
	return async (input, init) => {
		const response = await send(input, init);
		if (response.ok && !cleared) {
			cleared = true;
			await forgetModelRefusal(userId, connection.id, modelId);
		}
		return response;
	};
}
