import {
	GROK_PLAN_USAGE_URL,
	type GrokPlanUsage,
	grokPlanUsageFromBilling,
	grokPlanUsageFromJson,
} from "#/domain/grok-plan-usage";
import type { ConnectedModel } from "#/domain/model-connection";
import {
	grokPlanModelsFromJson,
	namesGrokModel,
	XAI_API_BASE_URL,
} from "#/domain/xai-subscription";
import { database } from "../adapters/database";
import { discoverConnectionModels } from "../adapters/model-catalog";
import {
	fittingPlanUsageSql,
	STANDING_REFUSALS_SQL,
} from "../adapters/model-refusals";
import { xaiOAuthJson } from "./xai-oauth";
import { xaiSubscriptionAccessToken } from "./xai-subscription";

/** How old the reading may get before opening the picker or Settings reads it again. */
export const GROK_PLAN_USAGE_REFRESH_SECONDS = 5 * 60;
/** How often the account's model list is read again. */
const GROK_PLAN_MODELS_REFRESH_MS = 24 * 60 * 60_000;
const READ_TIMEOUT_MS = 4_000;
/** One read per user at a time in this isolate; the database claim covers the rest. */
const reads = new Map<string, Promise<GrokPlanUsage | null>>();

/**
 * The Grok plan's reading for the picker and Settings. When it is missing or
 * older than five minutes, one GET to the Grok CLI's billing endpoint reads
 * it afresh (it costs nothing from the plan). Claiming the read moves
 * plan_usage_at forward first, so every isolate waits five minutes after an
 * attempt, failed or not. On failure the last reading (or null) comes back;
 * a refusal there never marks the connection, since chats use api.x.ai.
 */
export function grokPlanUsageForPicker(
	userId: string,
	options: { fetch?: typeof fetch; timeoutMs?: number } = {},
): Promise<GrokPlanUsage | null> {
	const running = reads.get(userId);
	if (running) return running;
	const read = readFresh(userId, options).finally(() => reads.delete(userId));
	reads.set(userId, read);
	return read;
}

async function readFresh(
	userId: string,
	options: { fetch?: typeof fetch; timeoutMs?: number },
): Promise<GrokPlanUsage | null> {
	const claimed = (
		await database().query<ClaimedPlan>(
			`update model_connection set plan_usage_at=now()
			 where user_id=$1 and kind='xai-subscription' and status='ready'
			 and (plan_usage_at is null or plan_usage_at < now() - make_interval(secs => $2))
			 returning id,account_id::text as "accountId",models,plan_usage as "planUsage"`,
			[userId, GROK_PLAN_USAGE_REFRESH_SECONDS],
		)
	).rows[0];
	if (!claimed) return readGrokPlanUsage(userId);
	let usage: GrokPlanUsage | null = null;
	let models: Promise<void> | undefined;
	try {
		const { token } = await xaiSubscriptionAccessToken(userId, claimed.id);
		models = refreshGrokPlanModels(userId, claimed, token, options);
		const response = await (options.fetch ?? fetch)(GROK_PLAN_USAGE_URL, {
			headers: {
				authorization: `Bearer ${token}`,
				accept: "application/json",
				"user-agent": "ytimesy",
			},
			redirect: "manual",
			signal: AbortSignal.timeout(options.timeoutMs ?? READ_TIMEOUT_MS),
		});
		if (response.ok)
			usage = grokPlanUsageFromBilling(
				await xaiOAuthJson(response),
				Date.now(),
			);
		else {
			await response.body?.cancel().catch(() => undefined);
			console.warn("Grok plan usage read was refused.", {
				status: response.status,
			});
		}
	} catch (error) {
		console.warn("Grok plan usage could not be read from xAI.", {
			reason: error instanceof Error ? error.name : "unknown",
		});
	}
	await models;
	if (!usage) return readGrokPlanUsage(userId);
	// The account's own model list and its refused models are kept beside the reading.
	await database().query(
		`update model_connection set plan_usage_at=now(),plan_usage=${fittingPlanUsageSql(`$3::jsonb
		 || jsonb_strip_nulls(jsonb_build_object('grokModels',plan_usage->'grokModels'))
		 || ${STANDING_REFUSALS_SQL}`)}
		 where user_id=$1 and id=$2 and kind='xai-subscription'`,
		[userId, claimed.id, JSON.stringify(usage)],
	);
	return usage;
}

type ClaimedPlan = {
	id: string;
	accountId: string;
	models: ConnectedModel[] | null;
	planUsage: unknown;
};

/**
 * The account's own model list, asked of xAI again once a day so a model xAI
 * opens to it (Grok 5 Beta) appears without a new sign-in. It runs only where
 * the usage reading does: opening the picker or Settings, never a send. On a
 * failure or an answer with no Grok model the old list stays, and the
 * connection's status is never touched. The write is skipped when another
 * account took the connection meanwhile. Never throws.
 */
async function refreshGrokPlanModels(
	userId: string,
	plan: ClaimedPlan,
	token: string,
	options: { fetch?: typeof fetch; timeoutMs?: number },
): Promise<void> {
	const last = grokPlanModelsFromJson(plan.planUsage);
	const now = Date.now();
	if (now - last.checkedAt < GROK_PLAN_MODELS_REFRESH_MS) return;
	try {
		const listed = await readGrokModels(token, options);
		const verified = new Set(
			(plan.models ?? []).flatMap((model) =>
				model.toolStreamingVerified ? [model.id] : [],
			),
		);
		const models = listed?.map((model) => ({
			...model,
			toolStreamingVerified: verified.has(model.id),
		}));
		await database().query(
			`update model_connection set models=coalesce($4::jsonb,models),
			 plan_usage=${fittingPlanUsageSql("coalesce(plan_usage,'{}'::jsonb) || jsonb_build_object('grokModels',$5::jsonb)")}
			 where user_id=$1 and id=$2 and kind='xai-subscription' and account_id=$3::uuid`,
			[
				userId,
				plan.id,
				plan.accountId,
				models ? JSON.stringify(models) : null,
				JSON.stringify({
					...last,
					checkedAt: now,
					...(models ? { models } : {}),
				}),
			],
		);
	} catch (error) {
		console.warn("The Grok plan's model list could not be saved.", {
			reason: error instanceof Error ? error.name : "unknown",
		});
	}
}

/** xAI's model list for this token, or null when it could not be read or names no Grok model. */
async function readGrokModels(
	token: string,
	options: { fetch?: typeof fetch; timeoutMs?: number },
): Promise<ConnectedModel[] | null> {
	const read = options.fetch ?? fetch;
	try {
		const models = await discoverConnectionModels(
			{ provider: "compatible", baseUrl: XAI_API_BASE_URL, apiKey: token },
			(url, init) =>
				read(url, {
					...init,
					redirect: "manual",
					signal: AbortSignal.timeout(options.timeoutMs ?? READ_TIMEOUT_MS),
				}),
		);
		return namesGrokModel(models) ? models : null;
	} catch (error) {
		console.warn("The Grok plan's model list could not be read from xAI.", {
			reason: error instanceof Error ? error.name : "unknown",
		});
		return null;
	}
}

/** The latest reading while the plan is connected, or null when there is none. */
export async function readGrokPlanUsage(
	userId: string,
): Promise<GrokPlanUsage | null> {
	const row = (
		await database().query<{ plan_usage: unknown }>(
			`select plan_usage from model_connection
			 where user_id=$1 and kind='xai-subscription' and status='ready'`,
			[userId],
		)
	).rows[0];
	return grokPlanUsageFromJson(row?.plan_usage);
}
