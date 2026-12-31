import { z } from "zod";
import { listedOpenRouterId } from "./api-model-list";
import {
	capabilityModels,
	type DeviceCapabilities,
} from "./local-capabilities";
import { parseLocalRouteId } from "./local-route";
import { modelTier, SUBSCRIPTION_MODEL_EQUIVALENTS } from "./model-failover";
import { routeLimitLines } from "./plan-limits";
import type { ResolvedChildModel } from "./role-models";
import type { SubagentBudget } from "./subagent";
import {
	canonicalReasoning,
	resolveThreadModel,
	type ThreadModel,
} from "./y-squared-models";

/**
 * The lead picks a subagent's model and reasoning (harness variant
 * subagentModel=on; docs/subagents.md, "Choosing a model"). `agent` takes an
 * optional `model` and `reasoning`; `agent_models` lists what can be chosen,
 * so the choices cost no context until the lead asks. This file is the pure
 * part: the pool a lead may choose from, the list text and the pick.
 */

export const SUBAGENT_MODELS_TOOL = "agent_models";

export const SUBAGENT_MODELS_DESCRIPTION =
	"The models an agent can run on right now, each with its id, cost class and reasoning levels, and your usage limits: how much of each plan is left and when it resets. What to pick from when a helper's work suits a quicker, a stronger or simply a different model than the default.";

/** What choosing gains: said wherever an agent learns of the two fields. */
export const SUBAGENT_MODEL_GAIN =
	"model and reasoning set what it runs on: a cheap, quick model finishes a search or a simple edit sooner and for less, a stronger one or higher reasoning gets further on a hard bug, and one from another family gives a second opinion that does not share your blind spots";

/** Appended to the agent tool's description when the choice is on. */
export const SUBAGENT_MODEL_TOOL_NOTE = ` ${SUBAGENT_MODEL_GAIN} (ids from agent_models). Either works alone; with neither it runs on the default.`;

export const subagentModelFields = {
	model: z
		.string()
		.trim()
		.min(1)
		.max(300)
		.optional()
		.describe(
			"A model id from agent_models; the default when omitted. One that cannot run is refused with the reason, never swapped.",
		),
	reasoning: z
		.string()
		.trim()
		.min(1)
		.max(40)
		.optional()
		.describe(
			"How hard it thinks: one of the model's levels in agent_models. Without model it applies to the default model.",
		),
};

/**
 * The models one lead may choose from, whatever the list it was given holds:
 * a chat on a computer only that computer's (`local/` routes), a cloud chat
 * never one of them. The privacy rule of docs/local-execution.md.
 */
export function subagentModelPool(
	models: readonly ThreadModel[],
	/** The lead's own model id: a local one means the chat runs on a computer. */
	leadModelId: string,
): readonly ThreadModel[] {
	const onComputer = parseLocalRouteId(leadModelId) !== null;
	return models.filter(
		(model) => (parseLocalRouteId(model.id) !== null) === onComputer,
	);
}

/**
 * "Ask before using a paid key" for a model an agent picks: every model that
 * bills an API key, or may, is held back until the person agreed to it in the
 * chat (paid-model.ts). Only the model the agent runs on already needs no
 * question, so one yes never opens the rest of that key.
 */
export function withheldPaidModels(
	models: readonly ThreadModel[],
	leadModelId: string,
	askBeforePaid: boolean,
): readonly ThreadModel[] {
	if (!askBeforePaid) return models;
	return models.map((model) =>
		!model.usable || model.billing === "plan" || model.id === leadModelId
			? model
			: {
					...model,
					usable: false,
					unavailable: `it ${model.billing === "key" ? "bills" : "may bill"} an API key, and this person is asked before one is used`,
					asksFirst: true as const,
				},
	);
}

/** The model as it is once the person agreed to it. */
function agreedTo(model: ThreadModel): ThreadModel {
	const { unavailable: _held, asksFirst: _asks, ...rest } = model;
	return { ...rest, usable: true };
}

const COST: Record<NonNullable<ThreadModel["tier"]>, string> = {
	frontier: "costly",
	balanced: "moderate",
	fast: "cheap",
};

/** `agent_models` result: what is left of each plan (a used-up one too), then one line per usable model. */
export function subagentModelListText(
	pool: readonly ThreadModel[],
	onComputer: boolean,
	leadModelId?: string,
	now = Date.now(),
) {
	const usable = pool.filter((model) => model.usable || model.asksFirst);
	if (!usable.length) return "No other model is usable right now.";
	return [
		onComputer
			? "This computer's models only. Same limits as your own."
			: "Same limits as your own.",
		...routeLimitLines(pool, now),
		"Models:",
		...usable.map((model) =>
			[
				model.id,
				model.label,
				model.tier ? COST[model.tier] : "unrated",
				model.reasoning.length
					? `reasoning ${model.reasoning.join("/")}${model.defaultReasoning ? ` (default ${model.defaultReasoning})` : ""}`
					: "no reasoning setting",
				onComputer ? "" : `on ${model.route}`,
				model.nearlySpent ? "plan nearly used up" : "",
				model.asksFirst ? "paid key: the person is asked first" : "",
				model.id === leadModelId ? "your own model" : "",
			]
				.filter(Boolean)
				.join(" | "),
		),
	].join("\n");
}

export type SubagentModelPick =
	| { readonly ok: true; readonly model: ResolvedChildModel }
	| {
			readonly ok: false;
			readonly error: string;
			/** It would run, once the person agreed to its cost (paid-model.ts). */
			readonly asksFirst?: {
				readonly model: ThreadModel;
				readonly picked: ResolvedChildModel;
			};
	  };

function missingLevel(model: ThreadModel, requested: string) {
	return model.reasoning.length
		? `${model.label} has no reasoning level "${requested.slice(0, 40)}" (it has ${model.reasoning.join(", ")}).`
		: `${model.label} has no reasoning setting.`;
}

function childModelOn(
	model: ThreadModel,
	reasoning: string | undefined,
): ResolvedChildModel {
	return {
		harness: model.harness,
		listedModelId: model.id,
		...(reasoning ? { reasoning } : {}),
		label: reasoning ? `${model.label} · ${reasoning}` : model.label,
	};
}

/**
 * The child's model and reasoning from the lead's request, checked against
 * the pool. An unknown or unusable model, or a level the model lacks, is
 * refused in one line and never replaced.
 */
export function pickSubagentModel(input: {
	readonly request: string;
	readonly reasoning?: string;
	readonly pool: readonly ThreadModel[];
	/** The lead turn's effort: used when no reasoning is asked for and the model offers it. */
	readonly parentEffort?: string;
}): SubagentModelPick {
	const picked = resolveThreadModel(input.request, input.pool);
	if (!picked.ok) {
		const held = resolveThreadModel(
			input.request,
			input.pool.map((model) => (model.asksFirst ? agreedTo(model) : model)),
		);
		const model =
			held.ok &&
			input.pool.find((entry) => entry.asksFirst && entry.id === held.model.id);
		if (model) {
			const agreed = pickSubagentModel({
				...input,
				request: model.id,
				pool: [agreedTo(model)],
			});
			if (!agreed.ok) return agreed;
			return {
				ok: false,
				error: `${model.label} is not usable now: ${model.unavailable}. See agent_models.`,
				asksFirst: { model, picked: agreed.model },
			};
		}
		const reason = picked.error.startsWith("Unknown model")
			? `Unknown model "${input.request.slice(0, 80)}".`
			: `${picked.error.split(". ")[0]}.`;
		return { ok: false, error: `${reason} See agent_models.` };
	}
	const { model } = picked;
	if (input.reasoning !== undefined) {
		const level = canonicalReasoning(model, input.reasoning);
		return level
			? { ok: true, model: childModelOn(model, level) }
			: { ok: false, error: missingLevel(model, input.reasoning) };
	}
	const inherited = input.parentEffort
		? canonicalReasoning(model, input.parentEffort)
		: undefined;
	return {
		ok: true,
		model: childModelOn(model, inherited ?? model.defaultReasoning),
	};
}

/**
 * A level without a model: the default model at that level. The default is
 * what would run anyway, so whether the list calls it usable does not matter.
 */
export function pickSubagentReasoning(input: {
	readonly model: ResolvedChildModel;
	readonly reasoning: string;
	readonly pool: readonly ThreadModel[];
}): SubagentModelPick {
	const listed = input.pool.find(
		(model) => model.id === input.model.listedModelId,
	);
	if (!listed)
		return {
			ok: false,
			error:
				"The default model's reasoning levels cannot be read right now; pass a model from agent_models with it, or omit reasoning.",
		};
	const level = canonicalReasoning(listed, input.reasoning);
	return level
		? { ok: true, model: childModelOn(listed, level) }
		: { ok: false, error: missingLevel(listed, input.reasoning) };
}

/** The level a helper was started at: what a message that resumes it, on the same model, runs at too. */
export function helperReasoning(
	helper: {
		readonly listedModelId?: string | null;
		readonly agentBudget?: SubagentBudget | null;
	},
	modelId: string,
) {
	return helper.listedModelId === modelId
		? helper.agentBudget?.reasoning
		: undefined;
}

/**
 * How a computer's login is billed, by its provider. Grok can be on a plan or
 * a key, and the computer reports only the provider: only the computer itself
 * can say which (`grokPlan`).
 */
function localBilling(
	modelId: string,
	grokPlan?: boolean,
): ThreadModel["billing"] {
	const provider = parseLocalRouteId(modelId)?.provider;
	if (!provider) return undefined;
	if (provider === "xai")
		return grokPlan === undefined ? undefined : grokPlan ? "plan" : "key";
	return provider === "codex" || provider === "claude-code" ? "plan" : "key";
}

/**
 * A computer's own models as choices for a lead running on it: the
 * capabilities the computer reported, nothing from the cloud. A cost class
 * only where the model is a listed one.
 */
export function localSubagentModels(
	caps: DeviceCapabilities | null,
	grokPlan?: boolean,
): ThreadModel[] {
	if (!caps) return [];
	return capabilityModels(caps).map((model) => {
		const bare = parseLocalRouteId(model.id)?.modelId ?? model.id;
		const billing = localBilling(model.id, grokPlan);
		return {
			id: model.id,
			label: model.label,
			harness: "api",
			route: "This computer",
			tier: modelTier(
				SUBSCRIPTION_MODEL_EQUIVALENTS[bare] ?? listedOpenRouterId(bare) ?? "",
			),
			reasoning: model.reasoning?.levels.map((level) => level.id) ?? [],
			...(model.reasoning
				? { defaultReasoning: model.reasoning.defaultLevelId }
				: {}),
			speeds: [],
			usable: true,
			...(billing ? { billing } : {}),
		};
	});
}
