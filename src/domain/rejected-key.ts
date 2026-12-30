import { REFUSED_BY_PROVIDER_MESSAGE } from "./api-turn-failure";
import type { SessionItem } from "./session-item";

/** A plan's model a chat can go on with, and the composer it is picked in. */
export type PlanModel = {
	readonly harnessId: "api" | "codex";
	readonly modelId: string;
	readonly label: string;
};

/**
 * The row of a chat that stopped because the person's own key was refused, or
 * null: the last failure, with nothing sent after it. Read from the message
 * itself, so a chat that failed before the row had buttons gets them too.
 */
export function rejectedKeyItemId(
	items: readonly SessionItem[],
): string | null {
	for (let index = items.length - 1; index >= 0; index--) {
		const item = items[index];
		if (item?.kind === "userMessage") return null;
		if (item?.kind === "error")
			return item.message.startsWith(REFUSED_BY_PROVIDER_MESSAGE)
				? item.id
				: null;
	}
	return null;
}

/**
 * The model to offer instead: only one a signed-in plan pays for, never
 * another key. The model last used on one of the plans comes first, else the
 * first plan's own first choice. Not the closest model to the failed one: a
 * person's own endpoint has names nothing can be compared with.
 */
export function planModelToContinueOn(
	plans: readonly (readonly PlanModel[])[],
	lastUsed: readonly (string | undefined)[],
): PlanModel | null {
	const all = plans.flat();
	for (const id of lastUsed) {
		const used = id ? all.find((model) => model.modelId === id) : undefined;
		if (used) return used;
	}
	return all[0] ?? null;
}

/** How long a "Continue on …" waits for the composer to hold the plan's model. */
export const CONTINUE_WAIT_MS = 15_000;

/** What becomes of a pressed "Continue on …" now; it never goes on a model the person did not press. */
export function continueOnStep(
	asked: PlanModel & { readonly chat: string | null; readonly at: number },
	now: {
		readonly chat: string | null;
		readonly harnessId: string;
		readonly modelId: string;
		readonly blocked: boolean;
		readonly at: number;
	},
): "wait" | "send" | "drop" {
	if (asked.chat !== now.chat || now.at - asked.at > CONTINUE_WAIT_MS)
		return "drop";
	return asked.harnessId === now.harnessId &&
		asked.modelId === now.modelId &&
		!now.blocked
		? "send"
		: "wait";
}
