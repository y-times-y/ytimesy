import type { SessionTurnStatus } from "./session-item";
import type { ChatWaitingOn } from "./sidebar-chats";
import type { ThreadOutcome } from "./thread-notices";
import { SUPER_AGENT_NAME } from "./y-squared";

/** A chat as the finish alerts watch it. */
export type WatchedChat = {
	readonly id: string;
	readonly title: string;
	readonly running: boolean;
	/** A message the person sent from this page is on its way. */
	readonly sending?: boolean;
	/** How many messages the person sent to it from this page. */
	readonly sends?: number;
	/** The open chat: its state is read live, not from the list. */
	readonly open?: boolean;
	readonly role?: "y2" | undefined;
	readonly updatedAt?: string | null | undefined;
	readonly turnStatus?: SessionTurnStatus;
	readonly waitingOn?: ChatWaitingOn | null;
	/** Its end never reaches the phone, so this computer always rings. */
	readonly onlyHere?: boolean;
};

export type FinishedChat = {
	readonly id: string;
	readonly title: string;
	readonly outcome: ThreadOutcome;
	readonly waitingOn?: ChatWaitingOn | null | undefined;
};

/** What the last look at a chat left behind. */
export type SeenChat = {
	readonly running: boolean;
	/** The person's own message started the running turn. */
	readonly asked: boolean;
	/** The page's sends to it by then. */
	readonly sends: number;
	/** The row's `updatedAt` when its last turn was seen to end. */
	readonly endedAt: string | null;
	/** It waits on the person, and was seen to since it last ran. */
	readonly waiting: boolean;
};

/**
 * Chats that were running at the last look and no longer are, and what to
 * remember for the next look.
 *
 * - A Super agent wakes by itself whenever a thread changes. Such a wake is not
 *   work the person asked for: it alerts only when it needs them.
 * - A chat that ended while open can still be running in the list, which was
 *   read before the end. The same row again (`updatedAt`) is not a new turn.
 * - A quick answer can start and end between two looks: a send counted since
 *   the last look, with nothing running now, is a turn that ended.
 * - A chat that starts to wait on the person is told whenever that is seen: a
 *   list can say a turn ended before it says what the chat waits on.
 */
export function finishedChats(
	seen: ReadonlyMap<string, SeenChat>,
	chats: readonly WatchedChat[],
): { finished: FinishedChat[]; seen: Map<string, SeenChat> } {
	const finished: FinishedChat[] = [];
	const next = new Map<string, SeenChat>();
	for (const chat of chats) {
		const last = seen.get(chat.id);
		const oldRow =
			!chat.open &&
			!chat.sending &&
			Boolean(chat.updatedAt) &&
			last?.endedAt === chat.updatedAt;
		const running = chat.running && !oldRow;
		const sends = chat.sends ?? 0;
		const missed = last !== undefined && !last.running && sends > last.sends;
		const ended = !running && (Boolean(last?.running) || missed);
		const waits = Boolean(chat.waitingOn && chat.waitingOn !== "failed");
		const asks = !running && waits && last !== undefined && !last.waiting;
		next.set(chat.id, {
			waiting: !running && (waits || Boolean(last?.waiting)),
			running,
			asked: running && Boolean(chat.sending || (last?.running && last.asked)),
			sends,
			endedAt: ended ? (chat.updatedAt ?? null) : (last?.endedAt ?? null),
		});
		if (!ended && !asks) continue;
		const outcome = endedTurnOutcome(chat);
		const superAgent = chat.role === "y2";
		if (superAgent && !last?.asked && !missed && outcome !== "needs-you")
			continue;
		finished.push({
			id: chat.id,
			// Its own title can be the text of the wake that started it.
			title: superAgent ? SUPER_AGENT_NAME : chat.title,
			outcome,
			...(waits ? { waitingOn: chat.waitingOn } : {}),
		});
	}
	return { finished, seen: next };
}

/** How a chat's last turn ended, for the person. */
export function endedTurnOutcome(
	chat: Pick<WatchedChat, "turnStatus" | "waitingOn">,
): ThreadOutcome {
	if (chat.waitingOn && chat.waitingOn !== "failed") return "needs-you";
	return chat.turnStatus === "failed" || chat.waitingOn === "failed"
		? "failed"
		: "finished";
}

/**
 * Whether a turn's end is nobody's news: more follows at once, or a Super
 * agent woke by itself. What needs the person is always said.
 */
export function turnGoesUnsaid(
	ended: Pick<WatchedChat, "turnStatus" | "waitingOn"> & {
		readonly goesOn: boolean;
		readonly superAgent: boolean;
		readonly asked: boolean;
	},
): boolean {
	return (
		endedTurnOutcome(ended) !== "needs-you" &&
		(ended.goesOn || (ended.superAgent && !ended.asked))
	);
}

const UNSEEN_MARK = "● ";

/** The tab's title with a dot while a finish went unseen, without one after. */
export function tabTitle(title: string, unseen: boolean): string {
	const plain = title.startsWith(UNSEEN_MARK)
		? title.slice(UNSEEN_MARK.length)
		: title;
	return unseen ? `${UNSEEN_MARK}${plain}` : plain;
}
