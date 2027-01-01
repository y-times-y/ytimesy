import type { LanguageModel, ModelMessage } from "ai";
import {
	anthropicThinkingOption,
	thinkingBindingApplies,
} from "#/domain/anthropic-thinking-binding";
import type { ApiModelSpeedId } from "#/domain/api-model-list";
import { defaultMaxOutputTokens } from "#/domain/api-output-limit";
import { ApiModelPreparationFailure } from "#/domain/api-turn-failure";
import {
	apiContextWindowOption,
	apiModelReasoning,
	type ModelProvider,
	modelRouteId,
	type PublicModelConnection,
} from "#/domain/model-connection";
import { connectedLanguageModel } from "#/server/adapters/api-model";
import { apiPromptCacheSettings } from "#/server/adapters/api-prompt-cache";
import {
	EFFORT_LEVELS,
	type ReasoningEffort,
} from "#/server/adapters/api-reasoning-effort";
import {
	nativeModelCompactor,
	responsesEndpointCompactor,
} from "#/server/adapters/model-compaction";
import {
	loadModelConnection,
	type StoredModelConnection,
} from "#/server/adapters/model-connections";
import { readModelContext } from "#/server/adapters/model-context";
import { modelEndpointTransport } from "#/server/adapters/model-endpoint";
import {
	apiReasoningEffort,
	withReasoningEffort,
} from "../adapters/api-reasoning-effort";
import type { CodexSelection } from "../adapters/codex-subscription-runtime";
import {
	type ModelAgentInput,
	type ModelAgentRuntime,
	runModelAgent,
	runModelAgentStep,
} from "./model-agent-loop";
import {
	availableApiModelRoutes,
	connectionModelAccess,
} from "./model-connections";

export type { ApiAgentEvent, ModelAgentInput } from "./model-agent-loop";
export { runModelAgent } from "./model-agent-loop";

export async function runApiAgent(
	input: ModelAgentInput & {
		connectionId: string;
		modelAccess?: ApiModelAccess;
	},
): Promise<ModelMessage[]> {
	return withApiModel(input, (runtime) => runModelAgent(input, runtime));
}

export function runApiAgentStep(
	input: ModelAgentInput & {
		connectionId: string;
		modelAccess?: ApiModelAccess;
	},
) {
	return withApiModel(input, (runtime) => runModelAgentStep(input, runtime));
}

/**
 * How a turn runner box reaches its model (docs/turn-runner-boxes.md): the
 * connection comes from the edge WITHOUT its sealed credential, and requests
 * go to the edge's model proxy through `fetch`, which injects the turn's
 * CURRENT grant (it rotates). The box holds no provider key, so `apiKey` is
 * only a placeholder the SDK needs to build a request.
 */
export type ApiModelAccess = {
	loadConnection(
		userId: string,
		connectionId: string,
	): Promise<PublicModelConnection | null>;
	/** The proxy's base URL, in place of the provider's. */
	readonly baseUrl: string;
	readonly apiKey: string;
	readonly fetch: typeof globalThis.fetch;
	/**
	 * A Codex subscription turn's model choice, made at the edge with the
	 * account's token (which the box never holds); see
	 * services/codex-subscription-agent.ts.
	 */
	codexSelection?(input: {
		readonly modelId: string;
		readonly reasoning?: string;
		readonly fast: boolean;
		readonly alternateContext: boolean;
		readonly cacheScopeId: string;
	}): Promise<CodexSelection>;
};

/** What preparing an API connection's model reads from a run's input. */
type ApiModelInput = Pick<
	ModelAgentInput,
	| "userId"
	| "connectionRevision"
	| "modelId"
	| "speed"
	| "alternateContext"
	| "cacheScopeId"
	| "reasoning"
	| "maxOutputTokens"
	| "signal"
> & { connectionId: string; modelAccess?: ApiModelAccess };

/** Runs `run` with an API connection's model prepared (also for one-off calls such as the sidekick classifier). */
export async function withApiModel<T>(
	input: ApiModelInput,
	run: (runtime: ModelAgentRuntime) => Promise<T>,
): Promise<T> {
	let stage: string = "connection";
	try {
		return await prepareApiModel(input, run, (next) => {
			stage = next;
		});
	} catch (error) {
		if (stage === "inference" || !(error instanceof TypeError)) throw error;
		throw new ApiModelPreparationFailure(stage);
	}
}

async function prepareApiModel<T>(
	input: ApiModelInput,
	run: (runtime: ModelAgentRuntime) => Promise<T>,
	onStage: (stage: string) => void,
): Promise<T> {
	input.signal.throwIfAborted();
	const boxAccess = input.modelAccess;
	const connection = boxAccess
		? await boxAccess.loadConnection(input.userId, input.connectionId)
		: await loadModelConnection(input.userId, input.connectionId);
	onStage("catalog");
	if (
		input.connectionRevision &&
		connection?.revision !== input.connectionRevision
	)
		throw new Error(
			"The selected API connection changed. Select it again before retrying.",
		);
	if (
		!connection ||
		!(
			await availableApiModelRoutes([connection], { includeRetired: true })
		).some((model) => model.id === modelRouteId(connection.id, input.modelId))
	)
		throw new Error(
			"The selected model is no longer available on this connection.",
		);
	onStage("transport");
	// A box has no transport of its own: its requests go to the edge's proxy.
	const transport = boxAccess
		? null
		: modelEndpointTransport(connection.baseUrl, input.userId);
	try {
		onStage("credential");
		const access = boxAccess
			? { apiKey: boxAccess.apiKey, fetch: boxAccess.fetch }
			: await connectionModelAccess(
					input.userId,
					connection as StoredModelConnection,
					(transport as NonNullable<typeof transport>).fetch,
					input.modelId,
				);
		return await run(
			await apiModelRuntime(
				{
					provider: connection.provider,
					baseUrl: connection.baseUrl,
					apiKey: access.apiKey,
					modelId: input.modelId,
					speed: input.speed,
					alternateContext: input.alternateContext === true,
					...(connection.subscription
						? { subscription: connection.subscription }
						: {}),
					userId: input.userId,
					connectionId: input.connectionId,
					cacheScopeId: input.cacheScopeId ?? "default",
					contextCacheKey: JSON.stringify([
						input.userId,
						connection.id,
						connection.revision,
						input.modelId,
					]),
					contextWindow: connection.models.find(
						(row) => row.id === input.modelId,
					)?.contextWindow,
					reasoning: input.reasoning,
					maxOutputTokens: input.maxOutputTokens,
					fetch: access.fetch,
					...(boxAccess ? { transportBaseUrl: boxAccess.baseUrl } : {}),
				},
				onStage,
			),
		);
	} finally {
		await transport?.close();
	}
}

/**
 * The window an API turn budgets against: the reported window, exactly as
 * before the option existed, unless the route's cheaper tier was chosen;
 * then the tier, never above what the provider reports.
 */
export function apiTurnContextWindow(
	input: {
		provider: ModelProvider;
		baseUrl: string;
		modelId: string;
		alternateContext?: boolean;
		subscription?: unknown;
	},
	reported: number | undefined,
): number | undefined {
	if (!input.alternateContext) return reported;
	const option = apiContextWindowOption(input, input.modelId);
	if (!option) return reported;
	return reported ? Math.min(option.alternate, reported) : option.alternate;
}

/**
 * The effort as a level this Grok model takes: the one chosen, else the
 * nearest below it (max is xhigh on Grok 4.7; xhigh is high on Grok 5 Beta).
 */
function grokEffort(
	levels: readonly { readonly id: string }[],
	effort: ReasoningEffort | null,
) {
	if (!effort) return null;
	return (
		EFFORT_LEVELS.slice(0, EFFORT_LEVELS.indexOf(effort) + 1).findLast(
			(level) => levels.some((own) => own.id === level),
		) ?? null
	);
}

/**
 * The SDK knows only OpenAI's own ids as reasoning models and drops the
 * effort for any other; this makes it send the effort and nothing else (no
 * summary request, no "developer" role).
 */
function sentGrokEffort<T extends { providerOptions?: unknown }>(settings: T) {
	const options = (settings.providerOptions ?? {}) as Record<
		string,
		Record<string, unknown>
	>;
	return {
		...settings,
		providerOptions: {
			...options,
			openai: {
				...options.openai,
				forceReasoning: true,
				reasoningSummary: null,
				systemMessageMode: "system",
			},
		},
	};
}

/**
 * The model runtime of an API route, from the route's endpoint and key: the
 * request settings, prompt-cache routing, reasoning effort, context window
 * and native compaction every API-harness turn uses. prepareApiModel calls
 * it for a stored connection; the Harbor bridge (evals/harbor_v2) calls it
 * with a key file, so both run the same runtime.
 */
export async function apiModelRuntime(
	input: {
		provider: ModelProvider;
		baseUrl: string;
		apiKey: string;
		modelId: string;
		speed?: ApiModelSpeedId;
		/**
		 * On a route with a long-context price tier (apiContextWindowOption),
		 * true budgets within that tier; otherwise the full window, as always.
		 */
		alternateContext?: boolean;
		/** Set on a plan sign-in (the Grok plan), which has no such tier. */
		subscription?: unknown;
		userId: string;
		connectionId: string;
		cacheScopeId: string;
		/** Caches the model's catalog limits; a stored connection adds its revision. */
		contextCacheKey: string;
		/** The connection's own catalog row, when it lists one. */
		contextWindow?: number;
		reasoning?: string;
		maxOutputTokens?: number;
		fetch: typeof globalThis.fetch;
		/**
		 * Where requests are sent when that is not `baseUrl` (a turn runner box's
		 * edge proxy); `baseUrl` still decides provider-specific behaviour.
		 */
		transportBaseUrl?: string;
		/**
		 * Wraps the model before anything uses it (an evaluation's spending
		 * guard), so native compaction's requests go through the wrapper too.
		 */
		wrapModel?: (model: LanguageModel) => LanguageModel;
	},
	onStage: (stage: string) => void = () => {},
): Promise<ModelAgentRuntime> {
	onStage("model");
	const transportInput = input.transportBaseUrl
		? { ...input, baseUrl: input.transportBaseUrl }
		: input;
	const connected = connectedLanguageModel(transportInput, input.fetch);
	const model = input.wrapModel ? input.wrapModel(connected) : connected;
	const cacheSettings = apiPromptCacheSettings({
		provider: input.provider,
		baseUrl: input.baseUrl,
		userId: input.userId,
		connectionId: input.connectionId,
		scopeId: input.cacheScopeId,
	});
	const origin = new URL(input.baseUrl).origin;
	const responsesRoute =
		input.provider === "openai" ||
		(input.provider === "compatible" &&
			["https://api.x.ai", "https://api.meta.ai"].includes(origin));
	const boundPrefix =
		input.provider === "anthropic" ||
		input.provider === "google" ||
		(input.provider === "openrouter" &&
			/^(anthropic|google)\//.test(input.modelId));
	onStage("context");
	const context = await readModelContext(
		{
			provider: input.provider,
			baseUrl: input.baseUrl,
			apiKey: input.apiKey,
			modelId: input.modelId,
			contextWindow: input.contextWindow,
			cacheKey: input.contextCacheKey,
		},
		input.fetch,
	);
	const effort = apiReasoningEffort(input.reasoning);
	const baseRequestSettings = (instructions: string) =>
		responsesRoute
			? {
					...cacheSettings,
					providerOptions: {
						...cacheSettings.providerOptions,
						openai: {
							...cacheSettings.providerOptions?.openai,
							instructions,
							store: false,
							include: ["reasoning.encrypted_content"],
						},
					},
				}
			: {
					...cacheSettings,
					system: instructions,
					...(thinkingBindingApplies({ provider: input.provider, origin })
						? {
								providerOptions: {
									...cacheSettings.providerOptions,
									anthropic: {
										...cacheSettings.providerOptions?.anthropic,
										thinking: anthropicThinkingOption(input.modelId),
									},
								},
							}
						: {}),
				};
	// xAI's own endpoint is reached as an OpenAI-compatible connection on the
	// Responses route, where the effort is the `openai` reasoning effort.
	const grokReasoning =
		input.provider === "compatible" && origin === "https://api.x.ai"
			? apiModelReasoning(input.provider, input.modelId, input.baseUrl)
			: null;
	const xaiEffort = grokReasoning
		? grokEffort(grokReasoning.levels, effort)
		: null;
	const requestSettings = (instructions: string) => {
		const settings = withReasoningEffort(
			baseRequestSettings(instructions),
			input.provider,
			xaiEffort ?? effort,
			xaiEffort ? "openai" : undefined,
		);
		return xaiEffort ? sentGrokEffort(settings) : settings;
	};
	onStage("inference");
	return {
		model,
		cacheSettings,
		maxOutputTokens:
			input.maxOutputTokens ??
			defaultMaxOutputTokens(input.provider, input.modelId),
		contextWindow: apiTurnContextWindow(input, context.contextWindow),
		imageInput: context.imageInput,
		fallbackContextPolicy: boundPrefix ? "bound-prefix" : "whole-turns",
		backgroundCompaction: input.provider === "openai",
		requestSettings,
		compact:
			context.nativeCompaction === "xai" ||
			context.nativeCompaction === "openai-endpoint"
				? responsesEndpointCompactor(transportInput)
				: context.nativeCompaction
					? nativeModelCompactor(
							model,
							context.nativeCompaction,
							requestSettings,
						)
					: undefined,
	};
}
