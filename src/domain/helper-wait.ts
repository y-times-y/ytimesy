import { runningBackgroundCommands } from "./background-command";
import { bareReason } from "./chat-wake";
import {
	INTERNAL_EVENT_NAME,
	isWakeTurnStart,
	turnStartTiming,
} from "./child-task-activity";
import type { SessionItem } from "./session-item";
import type { SubagentBudget, SubagentRole } from "./subagent";

/**
 * A helper that waits to be woken (wake_me, chat-wake.ts). Its turn ended but
 * its work did not: its lead gets no report until it waits for nothing more.
 */

/**
 * Which helpers may wake themselves. A checker answers pass or fail in the
 * turn its lead waits for, with the readers it starts for that; a writer kept
 * in its lead's checkout works in rounds that hold the lead's own edits back.
 */
export function helperMayWake(helper: {
	readonly agentRole?: SubagentRole | null;
	readonly agentBudget?: SubagentBudget | null;
}) {
	return (
		!!helper.agentRole &&
		helper.agentRole !== "checker" &&
		!helper.agentBudget?.checkerPair &&
		!helper.agentBudget?.sidekick
	);
}

export type HelperWake = {
	readonly id: string;
	readonly reason: string;
	readonly repeats: boolean;
	/** Still to come; false once it fired for the last time. */
	readonly active: boolean;
	/** Fires that were sent. */
	readonly fires: number;
	/** A message of it still waits in the helper's queue, for its next turn. */
	readonly unread: boolean;
};

/** How a wake's messages are recognized, in a transcript and in a queue (chatWakeQueueText). */
export const wakeMarker = (id: string) => `${INTERNAL_EVENT_NAME}wake:${id}:`;

/** This turn was the wake's: it can end before the delivery wrote down that the message was sent. */
const wasTold = (items: readonly SessionItem[], id: string, fire: number) =>
	items.some(
		(item) =>
			item.kind === "userMessage" &&
			!item.queued &&
			item.text.includes(`${wakeMarker(id)}${fire}\n`),
	);

const stillToCome = (wake: HelperWake, items: readonly SessionItem[]) =>
	wake.unread ||
	(wake.active && (wake.repeats || !wasTold(items, wake.id, wake.fires + 1)));

/** What a helper whose turn ended still waits for, by reason; none: it is finished. */
export function helperWaitsFor(input: {
	readonly wakes: readonly HelperWake[];
	readonly items: readonly SessionItem[];
	readonly toldToStop: boolean;
	readonly now: number;
	readonly commandMaxSeconds: number;
}): string[] {
	if (input.toldToStop) return [];
	const commands = runningBackgroundCommands(
		input.items,
		input.now,
		input.commandMaxSeconds,
	).filter((command) => command.wake);
	return [
		...input.wakes
			.filter((wake) => stillToCome(wake, input.items))
			.map((wake) => wake.reason),
		...commands.map((command) => command.label),
	];
}

/** "Waiting for the CI run and the deploy" */
export function helperWaitingText(reasons: readonly string[]) {
	const named = reasons.map(bareReason);
	const last = named.at(-1) ?? "something";
	return `Waiting for ${named.length > 1 ? `${named.slice(0, -1).join(", ")} and ${last}` : last}`;
}

/** What a lead that waits for this helper's report is told at once. */
export const helperWaitingNote = (waitingText: string) =>
	`${waitingText}. It wakes up by itself and goes on; its report comes as a message when it is done. Do not wait for it or ask how it goes.`;

/** The turn of a helper whose waits ended without waking it: its lead still has no report. */
export const HELPER_WAIT_ENDED =
	"What you waited for was cancelled or can no longer wake you. This is a runtime notice, not a message from the person. Finish with what you have and write your full report now; say what you could not wait for.";

/** Time a helper spent between its turns: waiting is not work, so no budget counts it. */
export function restedMs(items: readonly SessionItem[]) {
	let rested = 0;
	let startedAt: number | null = null;
	let endedAt: number | null = null;
	for (const item of items) {
		// Nobody saw this turn end (its machine was lost): the time after it is no work.
		if (item.kind === "error" && item.id.endsWith(":lost")) endedAt = startedAt;
		if (item.kind !== "userMessage" && !isWakeTurnStart(item)) continue;
		if (item.kind === "userMessage" && item.queued) continue;
		const timing =
			item.kind === "userMessage" ? item.timing : turnStartTiming(item);
		if (!timing) continue;
		if (endedAt !== null) rested += Math.max(0, timing.startedAt - endedAt);
		startedAt = timing.startedAt;
		endedAt = timing.completedAt ?? null;
	}
	return rested;
}

/** The person or its lead stopped it: nothing wakes it by itself. */
export const helperWasStopped = (helper: {
	readonly agentRole?: string | null;
	readonly agentBudget?: { readonly stopAtStep?: number } | null;
	readonly taskState?: string | null;
}) =>
	!!helper.agentRole &&
	(helper.taskState === "idle" || helper.agentBudget?.stopAtStep !== undefined);
