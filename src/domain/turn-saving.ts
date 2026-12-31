import { CANVAS_TOOL } from "./canvas";
import { leanToolNames } from "./harness-model-profile";
import { HTML_PREVIEW_TOOL, HTML_RENDER_TOOL } from "./html-render";
import { SessionItemId } from "./ids";
import type {
	NoticeSessionItem,
	SessionItem,
	SessionTurnStatus,
} from "./session-item";
import {
	Y_SQUARED_ARCHIVE_SETTLED_TOOL,
	Y_SQUARED_ARCHIVE_THREAD_TOOL,
	Y_SQUARED_LIST_MODELS_TOOL,
	Y_SQUARED_MESSAGE_THREAD_TOOL,
	Y_SQUARED_READ_CANVAS_TOOL,
	Y_SQUARED_RETRY_THREAD_TOOL,
	Y_SQUARED_REUSE_CANDIDATES_TOOL,
	Y_SQUARED_SET_THREAD_MODEL_TOOL,
	Y_SQUARED_SETTLED_THREADS_TOOL,
	Y_SQUARED_SHOW_CANVAS_TOOL,
	Y_SQUARED_START_THREAD_TOOL,
	Y_SQUARED_STOP_THREAD_TOOL,
	Y_SQUARED_THREAD_TOOL,
	Y_SQUARED_THREADS_TOOL,
} from "./y-squared";
import { Y_SQUARED_SCHEDULE_TOOL } from "./y-squared-proactive";

/** Lean tools that only read the checkout (or an image in it), and the display-only canvas. */
const READ_ONLY_TOOLS = new Set<string>([
	...leanToolNames(["read", "glob", "grep", "image"]),
	CANVAS_TOOL,
	HTML_PREVIEW_TOOL,
	HTML_RENDER_TOOL,
	// Tool discovery only lists tool declarations; it touches no machine.
	"search_tools",
	// Y²'s tools never touch a workspace (src/domain/y-squared.ts): they read
	// the crew and start, message or stop other chats. Y² has no machine, so
	// counting the write tools here would make its turn wait for a checkout
	// it cannot have (the turn would fail with "Y² has no workspace").
	Y_SQUARED_THREADS_TOOL,
	Y_SQUARED_THREAD_TOOL,
	Y_SQUARED_START_THREAD_TOOL,
	Y_SQUARED_MESSAGE_THREAD_TOOL,
	Y_SQUARED_STOP_THREAD_TOOL,
	Y_SQUARED_RETRY_THREAD_TOOL,
	Y_SQUARED_ARCHIVE_THREAD_TOOL,
	Y_SQUARED_ARCHIVE_SETTLED_TOOL,
	Y_SQUARED_SETTLED_THREADS_TOOL,
	Y_SQUARED_REUSE_CANDIDATES_TOOL,
	Y_SQUARED_LIST_MODELS_TOOL,
	Y_SQUARED_SET_THREAD_MODEL_TOOL,
	Y_SQUARED_READ_CANVAS_TOOL,
	Y_SQUARED_SHOW_CANVAS_TOOL,
	Y_SQUARED_SCHEDULE_TOOL,
]);

/**
 * Whether this turn ran a tool that could have changed the workspace, read
 * from its own cards (ids `<turnId>:…`). Conservative: any command, file
 * change, MCP call or tool call counts, except the lean read-only tools. A
 * turn that only answered (plan proposals, questions and web searches
 * included) has nothing to commit.
 */
export function turnMayHaveChangedWorkspace(
	items: readonly SessionItem[],
	turnId: string,
): boolean {
	const own = `${turnId}:`;
	return items.some((item) => {
		if (!item.id.startsWith(own)) return false;
		switch (item.kind) {
			case "commandExecution":
			case "fileChange":
			case "mcpToolCall":
				return true;
			case "dynamicToolCall":
				return !READ_ONLY_TOOLS.has(item.tool);
			default:
				return false;
		}
	});
}

const SAVING_CHANGES_SUFFIX = ":saving-changes";

export const SAVING_CHANGES_TEXT = "Saving changes";

/**
 * Shown after the final answer while the turn commits its changes: a quiet,
 * static line (no spinner; it appears only if the commit takes a moment). The
 * answer is done, so the chat reads as settled and a follow-up is sent like
 * any other (the server starts it right after the commit). Removed before
 * the turn is marked done.
 */
export function savingChangesItem(turnId: string): NoticeSessionItem {
	return {
		kind: "notice",
		id: SessionItemId(`${turnId}${SAVING_CHANGES_SUFFIX}`),
		message: SAVING_CHANGES_TEXT,
		savingChanges: true,
	};
}

export function withoutSavingChanges(
	items: readonly SessionItem[],
): SessionItem[] {
	return items.filter(
		(item) => !(item.kind === "notice" && item.savingChanges),
	);
}

/** The running turn has answered and only saves its changes now. */
export function turnSavingChanges(
	items: readonly SessionItem[],
	turnStatus: SessionTurnStatus,
): boolean {
	if (turnStatus !== "running") return false;
	for (let index = items.length - 1; index >= 0; index--) {
		const item = items[index];
		if (item.kind === "notice" && item.savingChanges) return true;
		// Messages sent meanwhile wait after it.
		if (item.kind === "userMessage" && item.queued) continue;
		return false;
	}
	return false;
}

/**
 * The status the chat shows. While only the commit remains the answer is
 * done, so the chat reads as settled (no working spinner, clock or Stop)
 * even though the turn is still `running` in the database. Not once the
 * person has sent the next message: that one is being worked on, and a chat
 * that still read as settled seemed to ignore it (11 s seen, 2026-12-30).
 */
export function displayTurnStatus(
	items: readonly SessionItem[],
	turnStatus: SessionTurnStatus,
): SessionTurnStatus {
	if (!turnSavingChanges(items, turnStatus)) return turnStatus;
	const last = items.at(-1);
	return last?.kind === "userMessage" && !last.heldForSetup
		? turnStatus
		: "completed";
}

/**
 * While the commit runs, a message sent meanwhile is shown like any sent
 * message: the server holds it for the instant between the commit and the
 * next turn, which the person need not see as a queue. Messages held for
 * setup keep their own note.
 */
export function queuedMessagesShownAsSent(
	items: readonly SessionItem[],
): SessionItem[] {
	return items.map((item) => {
		if (item.kind !== "userMessage" || !item.queued || item.heldForSetup)
			return item;
		const { queued: _queued, ...sent } = item;
		return sent;
	});
}
