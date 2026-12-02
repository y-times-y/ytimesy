import { z } from "zod";
import { listedOpenRouterId } from "./api-model-list";
import {
	capabilityModels,
	type DeviceCapabilities,
} from "./local-capabilities";
import { parseLocalRouteId } from "./local-route";
import { modelTier, SUBSCRIPTION_MODEL_EQUIVALENTS } from "./model-failover";
import type { ResolvedChildModel } from "./role-models";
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
	"The models an agent can run on right now: id, cost class, reasoning levels. Pass an id as `model` to agent. Only when a task is worth a different model than yours.";

/** Appended to the agent tool's description when the choice is on. */
export const SUBAGENT_MODEL_TOOL_NOTE =
	" Optional model and reasoning run it on another model (ids from agent_models); omit both for the default.";

export const subagentModelFields = {
	model: z
		.string()
		.trim()
		.min(1)
		.max(300)
		.optional()
		.describe(
			"A model id from agent_models. Omit for the default. Unknown or unusable ids are refused.",
		),
	reasoning: z
		.string()
		.trim()
		.min(1)
		.max(40)
		.optional()
		.describe("One of that model's reasoning levels; needs model."),
};

/**
 * The models one lead may choose from, whatever the list it was given holds:
 * a chat on a computer only that computer's (`local/` routes), a cloud chat
 * never one of them, and never the Claude plan's (its children are not started
 * from here). The privacy rule of docs/local-execution.md.
 */
export function subagentModelPool(
	models: readonly ThreadModel[],
	/** The lead's own model id: a local one means the chat runs on a computer. */
	leadModelId: string,
): readonly ThreadModel[] {
	const onComputer = parseLocalRouteId(leadModelId) !== null;
	return models.filter((model) =>
		onComputer
			? parseLocalRouteId(model.id) !== null
			: parseLocalRouteId(model.id) === null &&
				!model.id.startsWith("claude-code/"),
	);
}

const COST: Record<NonNullable<ThreadModel["tier"]>, string> = {
	frontier: "costly",
	balanced: "moderate",
	fast: "cheap",
};

/** `agent_models` result: one line per usable model. */
export function subagentModelListText(
	pool: readonly ThreadModel[],
	onComputer: boolean,
) {
	const usable = pool.filter((model) => model.usable);
	if (!usable.length) return "No other model is usable right now.";
	return [
		onComputer
			? "This computer's models only. Same limits as your own."
			: "Same limits as your own.",
		...usable.map((model) =>
			[
				model.id,
				model.label,
				model.tier ? COST[model.tier] : "unrated",
				model.reasoning.length
					? `reasoning ${model.reasoning.join("/")}${model.defaultReasoning ? ` (default ${model.defaultReasoning})` : ""}`
					: "no reasoning setting",
				model.nearlySpent ? "plan nearly used up" : "",
			]
				.filter(Boolean)
				.join(" | "),
		),
	].join("\n");
}

export type SubagentModelPick =
	| {
			readonly ok: true;
			readonly model: ResolvedChildModel;
			/** Set when the reasoning asked for was not offered and the default is used. */
			readonly notice?: string;
	  }
	| { readonly ok: false; readonly error: string };

/**
 * The child's model and reasoning from the lead's request, checked against
 * the pool. An unknown or unusable model is refused in one line (never
 * replaced by another); a reasoning level the model lacks falls back to its
 * default, with a notice.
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
		const reason = picked.error.startsWith("Unknown model")
			? `Unknown model "${input.request.slice(0, 80)}".`
			: `${picked.error.split(". ")[0]}.`;
		return { ok: false, error: `${reason} See agent_models.` };
	}
	const { model } = picked;
	let reasoning: string | undefined;
	let notice: string | undefined;
	if (input.reasoning !== undefined) {
		reasoning = canonicalReasoning(model, input.reasoning);
		if (!reasoning) {
			notice = `reasoning "${input.reasoning.slice(0, 40)}" is not offered by ${model.label} (offered: ${model.reasoning.join(", ") || "none"}); using its default.`;
			reasoning = model.defaultReasoning;
		}
	} else {
		reasoning =
			(input.parentEffort
				? canonicalReasoning(model, input.parentEffort)
				: undefined) ?? model.defaultReasoning;
	}
	return {
		ok: true,
		model: {
			harness: model.harness,
			listedModelId: model.id,
			...(reasoning ? { reasoning } : {}),
			label: reasoning ? `${model.label} · ${reasoning}` : model.label,
		},
		...(notice ? { notice } : {}),
	};
}

/**
 * A computer's own models as choices for a lead running on it: the
 * capabilities the computer reported, nothing from the cloud. A cost class
 * only where the model is a listed one.
 */
export function localSubagentModels(
	caps: DeviceCapabilities | null,
): ThreadModel[] {
	if (!caps) return [];
	return capabilityModels(caps).map((model) => {
		const bare = parseLocalRouteId(model.id)?.modelId ?? model.id;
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
		};
	});
}
