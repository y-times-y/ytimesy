import { SessionItemId } from "./ids";
import type { NoticeSessionItem, SessionItem } from "./session-item";

export const STARTING_MACHINE_TEXT = "Starting your workspace…";

/** A Claude turn in line for room on its runner (ClaudeRunnerBusy). */
export const WAITING_FOR_CLAUDE_TEXT =
	"Waiting for other Claude threads to finish…";

/**
 * Shown while a turn waits out a machine refusal that passes (the provider's
 * account limit, our hourly count): the turn is retried by its executor, so
 * the person sees a calm status, never the refusal.
 */
export function startingMachineItem(
	turnId: string,
	message: string = STARTING_MACHINE_TEXT,
): NoticeSessionItem {
	return {
		kind: "notice",
		id: SessionItemId(`${turnId}:starting-machine`),
		message,
		startingMachine: true,
	};
}

export function withoutStartingMachine(
	items: readonly SessionItem[],
): SessionItem[] {
	return items.filter(
		(item) => !(item.kind === "notice" && item.startingMachine),
	);
}
