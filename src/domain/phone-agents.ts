import type { SessionTurnStatus } from "./session-item";
import type { ChatWaitingOn } from "./sidebar-chats";
import { endedTurnOutcome } from "./turn-finish-alerts";

/**
 * The one notification that shows what every agent is doing. The phone replaces
 * it in place (the same tag), on a channel that makes no sound: what needs the
 * person still rings by itself (phone-notifications.ts).
 */
export const PHONE_AGENTS_TAG = "agents";
/** The Android channel without a sound that the app makes and the server names. */
export const PHONE_AGENTS_CHANNEL = "agents";
/** A Lock Screen has room for this many threads. */
const MOST_ROWS = 4;

/** A thread the box may show, as the server reads it. */
export type BoxThread = {
	readonly title: string;
	readonly running: boolean;
	/** Its last turn was stopped by the person. */
	readonly stopped: boolean;
	readonly turnStatus: SessionTurnStatus;
	readonly waitingOn: ChatWaitingOn | null;
	readonly pullNumber: number | null;
};

const STATES = ["needs you", "working", "done", "stopped"] as const;
type BoxState = (typeof STATES)[number];

function boxState(thread: BoxThread): BoxState {
	const outcome = endedTurnOutcome(thread);
	// A question can wait while the turn still runs.
	if (outcome === "needs-you") return "needs you";
	if (thread.running) return "working";
	return thread.stopped || outcome === "failed" ? "stopped" : "done";
}

/** What the box says, or null when there is nothing to show. */
export function agentsBox(threads: readonly BoxThread[]) {
	const rows = STATES.flatMap((state) =>
		threads
			.filter((thread) => boxState(thread) === state)
			.map((thread) => ({ state, thread })),
	);
	if (!rows.length) return null;
	const count = (state: BoxState) =>
		rows.filter((row) => row.state === state).length;
	const needs = count("needs you");
	const working = count("working");
	const parts =
		working || needs
			? [
					working && `${working} working`,
					needs && `${needs} ${needs === 1 ? "needs" : "need"} you`,
				]
			: [
					count("done") && `${count("done")} done`,
					count("stopped") && `${count("stopped")} stopped`,
				];
	const shown = rows.length > MOST_ROWS ? MOST_ROWS - 1 : MOST_ROWS;
	const lines = rows
		.slice(0, shown)
		.map(({ state, thread }) =>
			state === "done" && thread.pullNumber
				? `${thread.title}: done, #${thread.pullNumber}`
				: `${thread.title}: ${state}`,
		);
	if (rows.length > shown) lines.push(`${rows.length - shown} more`);
	return { title: parts.filter(Boolean).join(", "), body: lines.join("\n") };
}
