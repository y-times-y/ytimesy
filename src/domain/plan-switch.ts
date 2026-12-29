import type { ModelMessage } from "ai";
import { listedOpenRouterId } from "./api-model-list";
import {
	CLAUDE_CODE_LABEL,
	CLAUDE_CODE_MODEL_EQUIVALENTS,
} from "./claude-code-route";
import { type LocalProvider, parseLocalRouteId } from "./local-route";
import {
	closestModels,
	SUBSCRIPTION_LABEL,
	SUBSCRIPTION_MODEL_EQUIVALENTS,
} from "./model-failover";
import { lastIndexWhere } from "./paid-model";
import { providerNeutralHistory } from "./runtime-handoff";
import type { SessionItem } from "./session-item";
import { XAI_SUBSCRIPTION_LABEL } from "./xai-subscription";
import { canonicalReasoning, type ThreadModel } from "./y-squared-models";

/**
 * A chat on this computer whose subscription ran out goes on, in the same
 * turn, on the next subscription signed in here (Claude Code, the ChatGPT plan
 * or the Grok plan). Never on a paid API key: that is the person's to choose.
 */

/** The subscriptions a computer holds, as the chat names them. */
const PLAN_LABELS: Partial<Record<LocalProvider, string>> = {
	"claude-code": CLAUDE_CODE_LABEL,
	codex: SUBSCRIPTION_LABEL,
	// An xAI key has the same provider: only a model billed to the plan counts.
	xai: XAI_SUBSCRIPTION_LABEL,
};

export const planLabel = (provider: LocalProvider) => PLAN_LABELS[provider];

/** A route's model as the id the same-class table compares. */
const canonicalOf = (routeId: string) => {
	const bare = parseLocalRouteId(routeId)?.modelId ?? "";
	return (
		CLAUDE_CODE_MODEL_EQUIVALENTS[bare] ??
		SUBSCRIPTION_MODEL_EQUIVALENTS[bare] ??
		listedOpenRouterId(bare) ??
		""
	);
};

export type NextPlanModel = {
	readonly model: ThreadModel;
	readonly reasoning?: string;
};

/** The model to go on with once `from`'s subscription is used up; null when no other one can take it. */
export function nextPlanModel(input: {
	readonly models: readonly ThreadModel[];
	readonly from: string;
	readonly reasoning?: string;
	/** Subscriptions this turn already found used up. */
	readonly tried?: readonly LocalProvider[];
}): NextPlanModel | null {
	const spent = parseLocalRouteId(input.from)?.provider as
		| LocalProvider
		| undefined;
	if (!spent || !planLabel(spent)) return null;
	const current = input.models.find((model) => model.id === input.from);
	// Grok with an xAI key is no subscription, though its provider is the plan's.
	if (spent === "xai" && current?.billing !== "plan") return null;
	const offered = input.models.filter((model) => {
		const provider = parseLocalRouteId(model.id)?.provider as
			| LocalProvider
			| undefined;
		return (
			provider !== undefined &&
			provider !== spent &&
			planLabel(provider) !== undefined &&
			model.billing === "plan" &&
			model.usable &&
			!input.tried?.includes(provider)
		);
	});
	const tier = current?.tier;
	const closest = closestModels(canonicalOf(input.from));
	const model =
		closest
			.map((id) => offered.find((one) => canonicalOf(one.id) === id))
			.find((one) => one !== undefined) ??
		(tier ? offered.find((one) => one.tier === tier) : undefined) ??
		offered[0];
	if (!model) return null;
	const reasoning =
		(input.reasoning && canonicalReasoning(model, input.reasoning)) ||
		model.defaultReasoning;
	return { model, ...(reasoning ? { reasoning } : {}) };
}

const WORK_CHARACTERS = 12_000;

/** What the turn said and ran, as the chat shows it: Claude Code keeps its own steps to itself. */
function workDone(items: readonly SessionItem[]): string {
	const since = lastIndexWhere(items, (item) => item.kind === "userMessage");
	const lines = items.slice(since + 1).flatMap((item) => {
		if (item.kind === "agentMessage") return item.text ? [item.text] : [];
		if (item.kind === "commandExecution") return [`Ran: ${item.command}`];
		if (item.kind === "fileChange")
			return [
				`Edited: ${item.changes.map((change) => change.path).join(", ")}`,
			];
		if (item.kind === "dynamicToolCall" || item.kind === "mcpToolCall")
			return [`Used: ${item.tool}`];
		return [];
	});
	return lines.join("\n").slice(-WORK_CHARACTERS);
}

/**
 * The history the next model goes on from. A request nothing was done for yet
 * goes over as it is; otherwise what was done comes along, with a note that
 * the same request goes on.
 */
export function switchedPlanHistory(input: {
	readonly messages: readonly ModelMessage[];
	readonly items: readonly SessionItem[];
	readonly from: string;
	readonly to: string;
}): ModelMessage[] {
	const messages = providerNeutralHistory(input.messages);
	const asked = lastIndexWhere(messages, (message) => message.role === "user");
	const held = messages
		.slice(asked + 1)
		.some((message) => message.role === "assistant");
	const work = held ? "" : workDone(input.items);
	if (!held && !work) return messages;
	return [
		...messages,
		...(work ? [{ role: "assistant" as const, content: work }] : []),
		{
			role: "user",
			content: `Runtime status, not a new request: the subscription behind ${input.from} is used up, so you, ${input.to}, take over in the middle of this turn. Carry on with the person's latest request above from where it stopped. The last step may have been cut off: check the working tree before you repeat a change.`,
		},
	];
}
