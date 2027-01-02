import type { SessionTurnStatus } from "./session-item";
import type { ChatWaitingOn } from "./sidebar-chats";
import { threadColor } from "./thread-color";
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
	readonly id: string;
	readonly threadNumber: number | null;
	/** When its turn started; only while it runs. */
	readonly since: string | null;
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

function boxRows(threads: readonly BoxThread[]) {
	const rows = STATES.flatMap((state) =>
		threads
			.filter((thread) => boxState(thread) === state)
			.map((thread) => ({ state, thread })),
	);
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
	return {
		title: parts.filter(Boolean).join(", "),
		working,
		needs,
		shown: rows.slice(0, shown),
		more: rows.length > shown ? rows.length - shown : 0,
	};
}

/** What the box says, or null when there is nothing to show. */
export function agentsBox(threads: readonly BoxThread[]) {
	if (!threads.length) return null;
	const { title, shown, more } = boxRows(threads);
	const lines = shown.map(({ state, thread }) =>
		state === "done" && thread.pullNumber
			? `${thread.title}: done, #${thread.pullNumber}`
			: `${thread.title}: ${state}`,
	);
	if (more) lines.push(`${more} more`);
	return { title, body: lines.join("\n") };
}

/** The iPhone box's name, which the app and the server both use. */
export const LIVE_BOX = "Agents";
/** How long the box stays once all the work is over. */
export const LIVE_BOX_STAYS_MS = 15 * 60_000;
/** Apple carries 4 KB in all; a Lock Screen row shows far less than this. */
const MOST_TITLE = 60;

/** The same box drawn on an iPhone: names in their colours, clocks running. */
export type LiveBox = {
	readonly title: string;
	readonly working: number;
	readonly needs: number;
	readonly rows: readonly {
		readonly title: string;
		readonly state: BoxState;
		readonly color: string;
		/** When it started, in milliseconds; only while it works. */
		readonly since?: number;
		readonly pull?: number;
	}[];
	readonly more: number;
};

/** Null when there is nothing to show. Over when nothing works or waits. */
export function liveBox(threads: readonly BoxThread[]): LiveBox | null {
	if (!threads.length) return null;
	const { title, working, needs, shown, more } = boxRows(threads);
	return {
		title,
		working,
		needs,
		more,
		rows: shown.map(({ state, thread }) => ({
			title:
				thread.title.length > MOST_TITLE
					? `${thread.title.slice(0, MOST_TITLE - 1)}…`
					: thread.title,
			state,
			color: threadColor(thread),
			...(state === "working" &&
				thread.since && { since: Date.parse(thread.since) }),
			...(state === "done" && thread.pullNumber && { pull: thread.pullNumber }),
		})),
	};
}

export const liveBoxIsOver = (box: LiveBox) => !box.working && !box.needs;
