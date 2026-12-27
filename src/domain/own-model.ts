import type { AgentProviderId } from "./agent-provider";
import { isPersonsMessage, OWN_MODEL_OPENING } from "./child-task-activity";
import { lastIndexWhere, paidModelVerdict } from "./paid-model";
import type { ResolvedChildModel } from "./role-models";
import type { SessionItem } from "./session-item";
import {
	pickSubagentModel,
	pickSubagentReasoning,
	subagentModelPool,
	withheldPaidModels,
} from "./subagent-model-choice";
import { canonicalReasoning, type ThreadModel } from "./y-squared-models";

/**
 * An agent changes the model or reasoning it runs on itself (change_model),
 * from the same list it picks a helper's from (agent_models). It counts from
 * the next turn: a model's private reasoning and its prompt cache belong to
 * that model, and the turn's tools and instructions are made for it, so a
 * switch in the middle would lose all of them.
 */

export const CHANGE_MODEL_TOOL = "change_model";

/** What it is for, wherever an agent learns of the tool beside its own list of tools. */
export const OWN_MODEL_GAIN =
	"moves you to another model or reasoning level from your next turn: worth it when the work turns out harder, or simpler, than what you run on.";

/** Enough to try a model, go back and settle; a loop of turns that switch each other ends here. */
export const OWN_MODEL_CHANGES_PER_REQUEST = 3;

export type OwnModelRequest = {
	readonly model?: string;
	readonly reasoning?: string;
	/** End this turn and go on at once on the new model. */
	readonly continue?: boolean;
};

/** A change as the chat's items keep it: the quiet line is drawn from it and the composer follows it. */
export type OwnModelChange = {
	readonly modelId: string;
	readonly harness: AgentProviderId;
	/** The model's name, without its level. */
	readonly label: string;
	readonly reasoning?: string;
	/** Epoch ms: a pick of the person's made later wins. */
	readonly at: number;
};

export type OwnModelDecision =
	| { readonly kind: "change"; readonly model: ResolvedChildModel }
	| { readonly kind: "ask"; readonly model: ThreadModel }
	| { readonly kind: "refused"; readonly error: string };

const refused = (error: string): OwnModelDecision => ({
	kind: "refused",
	error,
});

function modelChangeOf(item: SessionItem) {
	return item.kind === "notice" || item.kind === "modelSwitch"
		? item.modelChange
		: undefined;
}

function changesSinceLastRequest(
	items: readonly SessionItem[],
	helper: boolean,
) {
	const request = lastIndexWhere(items, (item) =>
		helper ? item.kind === "userMessage" : isPersonsMessage(item),
	);
	return items.slice(request + 1).filter(modelChangeOf).length;
}

export function decideOwnModel(input: {
	readonly request: OwnModelRequest;
	readonly now: { readonly modelId: string; readonly reasoning?: string };
	readonly models: readonly ThreadModel[];
	/** "Ask before using a paid key"; true whenever it could not be read. */
	readonly askBeforePaid: boolean;
	/** The items of the chat the person reads. */
	readonly approvalItems: readonly SessionItem[];
	/** This agent's own items (the same ones, for a main agent). */
	readonly ownItems: readonly SessionItem[];
	readonly helper: boolean;
}): OwnModelDecision {
	const { request, now, helper } = input;
	if (request.model === undefined && request.reasoning === undefined)
		return refused("Name a model, a reasoning level, or both.");
	if (
		changesSinceLastRequest(input.ownItems, helper) >=
		OWN_MODEL_CHANGES_PER_REQUEST
	)
		return refused(
			`Your model already changed ${OWN_MODEL_CHANGES_PER_REQUEST} times since ${helper ? "your last message" : "the person's last message"}; it stays as it is until the next one.`,
		);
	const pool = subagentModelPool(
		withheldPaidModels(input.models, now.modelId, input.askBeforePaid),
		now.modelId,
	);
	const current = pool.find((model) => model.id === now.modelId);
	const picked =
		request.model === undefined
			? pickSubagentReasoning({
					model: {
						harness: current?.harness ?? "api",
						listedModelId: now.modelId,
						label: current?.label ?? now.modelId,
					},
					reasoning: request.reasoning as string,
					pool,
				})
			: pickSubagentModel({
					request: request.model,
					...(request.reasoning !== undefined
						? { reasoning: request.reasoning }
						: {}),
					pool,
					...(now.reasoning ? { parentEffort: now.reasoning } : {}),
				});
	if (!picked.ok) {
		if (!picked.asksFirst) return refused(picked.error);
		const verdict = paidModelVerdict({
			model: picked.asksFirst.model,
			items: input.approvalItems,
			canAsk: !helper,
		});
		if (verdict.kind === "refused") return refused(verdict.error);
		return verdict.kind === "ask"
			? { kind: "ask", model: picked.asksFirst.model }
			: { kind: "change", model: picked.asksFirst.picked };
	}
	const level =
		current &&
		(now.reasoning
			? canonicalReasoning(current, now.reasoning)
			: current.defaultReasoning);
	return picked.model.listedModelId === now.modelId &&
		picked.model.reasoning === level
		? refused(`You already run on ${picked.model.label}.`)
		: { kind: "change", model: picked.model };
}

/** "Claude Opus · high" */
export const ownModelLabel = (
	change: Pick<OwnModelChange, "label" | "reasoning">,
) =>
	change.reasoning ? `${change.label} · ${change.reasoning}` : change.label;

/** The quiet line, worded like the Super agent's (THREAD_MODEL_LINE). */
export const ownModelLine = (
	change: Pick<OwnModelChange, "label" | "reasoning">,
) => `Model changed to ${ownModelLabel(change)} by the agent`;

/** The change a change_model result reports; null for any other result. */
export function reportedModelChange(
	output: unknown,
	failed: boolean | undefined,
): OwnModelChange | null {
	const result = output as {
		changed?: unknown;
		modelChange?: Partial<OwnModelChange>;
	} | null;
	const change = result?.modelChange;
	if (
		failed ||
		result?.changed !== true ||
		typeof change?.modelId !== "string" ||
		(change.harness !== "api" && change.harness !== "codex") ||
		typeof change.label !== "string" ||
		typeof change.at !== "number"
	)
		return null;
	return {
		modelId: change.modelId,
		harness: change.harness,
		label: change.label.slice(0, 200),
		...(typeof change.reasoning === "string"
			? { reasoning: change.reasoning.slice(0, 40) }
			: {}),
		at: change.at,
	};
}

/** What starts the next turn when the agent asked to go on at once. Hidden: ytimesy's words, not the person's. */
export const ownModelContinuationText = (label: string) =>
	`${OWN_MODEL_OPENING} you now run on ${label}. Carry on with the request where you left off.`;

/** Message ids of those starts: Stop removes a waiting one, since nobody is asking for more. */
export const OWN_MODEL_CONTINUATION_PREFIX = "own-model:";

export function latestOwnModelChange(
	items: readonly SessionItem[],
): OwnModelChange | null {
	const at = lastIndexWhere(items, modelChangeOf);
	return at < 0 ? null : (modelChangeOf(items[at] as SessionItem) ?? null);
}

/**
 * The agent's change the composer should show: only until the person sends a
 * message or picks a model themselves, which both count over it. A message
 * still waiting moved to the new model with the chat.
 */
export function ownModelToFollow(
	items: readonly SessionItem[],
	pickedAt: number | undefined,
): OwnModelChange | null {
	const at = lastIndexWhere(items, modelChangeOf);
	const change = at < 0 ? undefined : modelChangeOf(items[at] as SessionItem);
	if (!change || (pickedAt !== undefined && pickedAt > change.at)) return null;
	return items
		.slice(at + 1)
		.some(
			(item) =>
				isPersonsMessage(item) &&
				(item as { queued?: boolean }).queued !== true,
		)
		? null
		: change;
}
