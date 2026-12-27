import {
	decideOwnModel,
	type OwnModelChange,
	type OwnModelRequest,
	ownModelLabel,
} from "#/domain/own-model";
import type { ResolvedChildModel } from "#/domain/role-models";
import type { SessionItem } from "#/domain/session-item";
import type { ThreadModel } from "#/domain/y-squared-models";
import { askAboutPaidModel } from "./paid-model-ask";

/** What the agent runs on now, as its running turn or a change it already made says. */
export type OwnModelState = {
	readonly modelId: string;
	readonly reasoning?: string;
	readonly helper: boolean;
};

/**
 * Where the chat is kept: the account (own-model-cloud.ts), or the app of the
 * computer it runs on (local-own-model.ts). The rules are here, once.
 */
export type OwnModelHost = {
	/** Null for a chat whose model is not its agent's to change. */
	readonly state: () => Promise<OwnModelState | null>;
	readonly models: () => Promise<{
		readonly models: readonly ThreadModel[];
		/** Absent when it could not be read: the person is asked. */
		readonly askBeforePaid?: boolean;
	}>;
	/** `person`: the chat the person reads. `own`: this agent's, the same one unless it is a helper. */
	readonly items: (whose: "person" | "own") => Promise<readonly SessionItem[]>;
	/** Records it for the next turn; false when the chat is gone. */
	readonly apply: (
		change: OwnModelChange,
		model: ResolvedChildModel,
		before: OwnModelState,
	) => Promise<boolean>;
	/** Queues the message that starts the next turn at once; false when it cannot be. */
	readonly carryOn: (
		change: OwnModelChange,
		model: ResolvedChildModel,
	) => Promise<boolean>;
};

export type OwnModelAnswer =
	| {
			readonly changed: true;
			readonly modelChange: OwnModelChange;
			readonly endsTurn?: true;
			readonly next: string;
	  }
	| ReturnType<typeof askAboutPaidModel>
	| { readonly changed: false; readonly error: string };

function changeOf(model: ResolvedChildModel, at: number): OwnModelChange {
	const level = model.reasoning ? ` · ${model.reasoning}` : "";
	return {
		modelId: model.listedModelId,
		harness: model.harness,
		label:
			level && model.label.endsWith(level)
				? model.label.slice(0, -level.length)
				: model.label,
		...(model.reasoning ? { reasoning: model.reasoning } : {}),
		at,
	};
}

export async function answerOwnModel(
	request: OwnModelRequest,
	host: OwnModelHost,
	now: () => number = Date.now,
): Promise<OwnModelAnswer> {
	const state = await host.state();
	if (!state)
		return {
			changed: false,
			error: "This chat's model is not its agent's to change.",
		};
	const { models, askBeforePaid } = await host.models();
	const approvalItems = await host.items("person");
	const decision = decideOwnModel({
		request,
		now: state,
		models,
		askBeforePaid: askBeforePaid ?? true,
		approvalItems,
		ownItems: state.helper ? await host.items("own") : approvalItems,
		helper: state.helper,
	});
	if (decision.kind === "refused")
		return { changed: false, error: decision.error };
	if (decision.kind === "ask") return askAboutPaidModel(decision.model);
	const modelChange = changeOf(decision.model, now());
	if (!(await host.apply(modelChange, decision.model, state)))
		return { changed: false, error: "This chat is no longer available." };
	const name = ownModelLabel(modelChange);
	if (state.helper)
		return {
			changed: true,
			modelChange,
			next: `${name} from your next round, when your lead messages you again. This round finishes as it is.`,
		};
	if (request.continue && (await host.carryOn(modelChange, decision.model)))
		return {
			changed: true,
			modelChange,
			endsTurn: true,
			next: `Stop here: a new turn on ${name} starts by itself and carries on.`,
		};
	return {
		changed: true,
		modelChange,
		next: `${name} from your next turn${request.continue ? ", which starts with the person's next message (it cannot start by itself here)" : ""}. This turn finishes as it is.`,
	};
}
