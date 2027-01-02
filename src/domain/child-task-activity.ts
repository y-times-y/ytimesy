import type { AgentTask } from "./agent-task";
import { WAKE_OPENING_CHAT, wakeEvent } from "./chat-event";
import type { CodexUsage } from "./codex-usage";
import type {
	AgentMessageItem,
	SessionItem,
	SessionTurnStatus,
} from "./session-item";
import type { SubagentTaskView } from "./subagent-tree";
import {
	isCutYSquaredQuietReply,
	isYSquaredQuietReply,
	mayBecomeYSquaredQuietReply,
} from "./y-squared-proactive";

export type AgentTaskActivity = AgentTask & {
	readonly items: readonly SessionItem[];
	readonly turnStatus: SessionTurnStatus;
	/** Its own context window's use, from its latest turn (its task message
	 *  is hidden from `items`, so it travels here). */
	readonly contextUsage?: Pick<CodexUsage, "context" | "compacting">;
	/** Set for children started through the agent tool (subagents=on). */
	readonly subagent?: SubagentTaskView;
	/** Steering (agent_send, or the user from the agents list) its next step has not taken yet. */
	readonly queuedSteering?: readonly {
		readonly id: string;
		readonly from: "parent" | "user";
		readonly text: string;
	}[];
	/** Its transcript's write count: the browser sends it back as `known`. */
	readonly itemsRev?: string;
	/**
	 * Each shown item's stored position (a few shown items are dropped, so
	 * the list index is not the position): what lets `itemsDelta` rows land
	 * on the items the browser holds.
	 */
	readonly itemPositions?: readonly number[];
	/**
	 * The stored position the items held start at: a helper is read as its
	 * last page (HELPER_PAGE), not whole; above 0 its older items load on
	 * demand (helperHasOlderItems). Absent: the items start at 0.
	 */
	readonly itemsFrom?: number;
	/**
	 * A helper still working: only what changed in its transcript since the
	 * `itemsRev` the browser sent (`base`), instead of the whole transcript
	 * and its spend (the browser keeps its own `subagent` and `contextUsage`
	 * until the next full read).
	 */
	readonly itemsDelta?: ItemsDelta;
	/** A helper of a chat that stays on this computer: read from the app's own store, stopped by the app. */
	readonly local?: true;
	/**
	 * The transcript did not change since the `itemsRev` the browser sent:
	 * `items`, `contextUsage` and `subagent` are left out (the browser keeps
	 * its own), so a finished helper's transcript is not read on every poll.
	 */
	readonly unchanged?: true;
};

/**
 * While helpers work, the page reads only what changed in their transcripts
 * (spend and context use come with each delta, from the turns' starts);
 * every this often it reads them whole anyway, as a safety net.
 */
export const HELPER_FULL_READ_MS = 10 * 60_000;

/**
 * How much of a helper's transcript a read sends: its last turns, bounded
 * (the agents list reads only the latest reply, prompt and turn end; the
 * helper's own view loads older pages as the reader scrolls up). Whole
 * transcripts of every helper were megabytes per page load.
 */
export const HELPER_PAGE = { turns: 2, bytes: 32 * 1024, items: 40 } as const;

/** An older page of a helper, read as the reader scrolls up its view. */
export const HELPER_OLDER_PAGE = {
	turns: 5,
	bytes: 192 * 1024,
	items: 150,
} as const;

/** The helper's transcript holds items before the ones the browser has. */
export function helperHasOlderItems(
	task: Pick<AgentTaskActivity, "itemsFrom">,
) {
	return (task.itemsFrom ?? 0) > 0;
}

/** A transcript's rows written after `base` (their positions), and its length now. */
export type ItemsDelta = {
	readonly base: string;
	readonly count: number;
	/** `item` null: the view drops that row. */
	readonly rows: readonly {
		readonly position: number;
		readonly item: SessionItem | null;
	}[];
};

/**
 * A stored transcript (or the page of it that starts at stored position
 * `first`) as the view shows it, each item with its stored position.
 */
export function publicItemsWithPositions(
	stored: readonly SessionItem[],
	first = 0,
) {
	const items: SessionItem[] = [];
	const positions: number[] = [];
	stored.forEach((item, index) => {
		const shown = childTaskPublicItems([item])[0];
		if (shown) {
			items.push(shown);
			positions.push(first + index);
		}
	});
	return { items, positions };
}

/**
 * The items the browser holds (at the delta's `base` revision) with the
 * delta's rows applied. Null when they do not fit (positions missing, a row
 * past the transcript's length): the caller reads the whole transcript.
 * Rows before `held.from` (an older page the browser has not loaded, such
 * as a background command's card closing) are left out: they load with it.
 */
export function applyItemsDelta(
	held: {
		readonly items: readonly SessionItem[];
		readonly positions: readonly number[];
		readonly from?: number;
	},
	delta: ItemsDelta,
): { items: SessionItem[]; positions: number[] } | null {
	if (held.items.length !== held.positions.length) return null;
	if (!Number.isInteger(delta.count) || delta.count < 0) return null;
	const byPosition = new Map<number, SessionItem>();
	held.positions.forEach((position, index) => {
		const item = held.items[index];
		if (item && position < delta.count) byPosition.set(position, item);
	});
	for (const row of delta.rows) {
		if (
			!Number.isInteger(row.position) ||
			row.position < 0 ||
			row.position >= delta.count
		)
			return null;
		if (row.position < (held.from ?? 0)) continue;
		if (row.item) byPosition.set(row.position, row.item);
		else byPosition.delete(row.position);
	}
	const positions = [...byPosition.keys()].sort((a, b) => a - b);
	return {
		items: positions.map((position) => byPosition.get(position) as SessionItem),
		positions,
	};
}

type HelperShape = {
	readonly id: string;
	readonly parentSessionId: string | null;
	readonly live: boolean;
};

/**
 * The helpers whose transcripts need not be read again: every helper of a
 * subtree under the root is reused only when none of them is working and
 * each one's transcript is still at the revision the browser holds (a
 * helper's spend sums its descendants', so a subtree is read whole or not
 * at all).
 */
export function reusableHelperIds(
	rootId: string,
	helpers: readonly HelperShape[],
	revisions: ReadonlyMap<string, string>,
	known: Readonly<Record<string, string>>,
): Set<string> {
	const byId = new Map(helpers.map((helper) => [helper.id, helper]));
	const topOf = (helper: HelperShape) => {
		let current = helper;
		const seen = new Set<string>();
		while (current.parentSessionId && current.parentSessionId !== rootId) {
			if (seen.has(current.id)) return null;
			seen.add(current.id);
			const parent = byId.get(current.parentSessionId);
			if (!parent) return null;
			current = parent;
		}
		return current.parentSessionId === rootId ? current.id : null;
	};
	const subtrees = new Map<string, string[]>();
	const stale = new Set<string>();
	for (const helper of helpers) {
		const top = topOf(helper);
		if (!top) continue;
		subtrees.set(top, [...(subtrees.get(top) ?? []), helper.id]);
		const revision = revisions.get(helper.id);
		if (helper.live || revision === undefined || known[helper.id] !== revision)
			stale.add(top);
	}
	const reusable = new Set<string>();
	for (const [top, ids] of subtrees)
		if (!stale.has(top)) for (const id of ids) reusable.add(id);
	return reusable;
}

/**
 * The tasks a poll returned, with the transcripts it left out (`unchanged`)
 * taken from the copy the browser holds. Null when one is missing there:
 * the caller reads again without `known`.
 */
export function mergeAgentTaskActivity(
	previous: readonly AgentTaskActivity[] | undefined,
	next: readonly AgentTaskActivity[],
): AgentTaskActivity[] | null {
	const held = new Map((previous ?? []).map((task) => [task.id, task]));
	const merged: AgentTaskActivity[] = [];
	for (const task of next) {
		if (!task.unchanged && !task.itemsDelta) {
			merged.push(withHeldOlderItems(held.get(task.id), task));
			continue;
		}
		const before = held.get(task.id);
		if (!before || before.unchanged || before.itemsDelta) return null;
		const { unchanged: _unchanged, itemsDelta, ...rest } = task;
		let items = before.items;
		let itemPositions = before.itemPositions;
		if (itemsDelta) {
			// Only on top of exactly the revision the delta was made from.
			if (before.itemsRev !== itemsDelta.base || !before.itemPositions)
				return null;
			const applied = applyItemsDelta(
				{
					items: before.items,
					positions: before.itemPositions,
					from: before.itemsFrom,
				},
				itemsDelta,
			);
			if (!applied) return null;
			items = applied.items;
			itemPositions = applied.positions;
		}
		merged.push({
			...rest,
			items,
			...(itemPositions ? { itemPositions } : {}),
			...(before.itemsFrom ? { itemsFrom: before.itemsFrom } : {}),
			// A delta carries them read from the turns' starts; else the held ones.
			...((rest.contextUsage ?? before.contextUsage)
				? { contextUsage: rest.contextUsage ?? before.contextUsage }
				: {}),
			...((rest.subagent ?? before.subagent)
				? { subagent: rest.subagent ?? before.subagent }
				: {}),
		});
	}
	return merged;
}

/**
 * A helper read again as its last page keeps the older items the browser
 * already loaded above it (the reader scrolled up), when the two meet: the
 * page's first shown item is one the browser holds at the same position.
 * Otherwise the page stands alone and older items load again on demand.
 */
function withHeldOlderItems(
	before: AgentTaskActivity | undefined,
	task: AgentTaskActivity,
): AgentTaskActivity {
	const from = task.itemsFrom ?? 0;
	if (
		!before ||
		before.unchanged ||
		before.itemsDelta ||
		!before.itemPositions ||
		!task.itemPositions ||
		from === 0 ||
		(before.itemsFrom ?? 0) >= from
	)
		return task;
	const anchor = task.itemPositions[0];
	const at = anchor === undefined ? -1 : before.itemPositions.indexOf(anchor);
	if (at < 0 || before.items[at]?.id !== task.items[0]?.id) return task;
	const older = before.itemPositions
		.slice(0, at)
		.flatMap((position, index) =>
			position < from ? [{ position, item: before.items[index] }] : [],
		)
		.filter((entry): entry is { position: number; item: SessionItem } =>
			Boolean(entry.item),
		);
	return {
		...task,
		items: [...older.map((entry) => entry.item), ...task.items],
		itemPositions: [
			...older.map((entry) => entry.position),
			...task.itemPositions,
		],
		itemsFrom: before.itemsFrom ?? 0,
	};
}

/**
 * A helper's older page (read as the reader scrolls up its view) put above
 * the items the browser holds. Unchanged when the browser's copy no longer
 * starts where the page ends (a newer read replaced it meanwhile).
 */
export function withOlderHelperPage(
	task: AgentTaskActivity,
	page: {
		readonly before: number;
		readonly itemsFrom: number;
		readonly items: readonly SessionItem[];
		readonly itemPositions: readonly number[];
	},
): AgentTaskActivity {
	if ((task.itemsFrom ?? 0) !== page.before || !task.itemPositions) return task;
	return {
		...task,
		items: [...page.items, ...task.items],
		itemPositions: [...page.itemPositions, ...task.itemPositions],
		itemsFrom: page.itemsFrom,
	};
}

/** The transcript revisions a poll sends back (`known`). */
export function knownHelperRevisions(
	tasks: readonly AgentTaskActivity[] | undefined,
): Record<string, string> {
	return Object.fromEntries(
		(tasks ?? []).flatMap((task) =>
			task.itemsRev && !task.unchanged ? [[task.id, task.itemsRev]] : [],
		),
	);
}

export const INTERNAL_EVENT_PREFIX = "\u2063ytimesy-child-event:";
/** The id prefix of a helper's report read in the middle of its lead's turn (peer-inbox-injection.ts). */
export const HELPER_REPORT_ITEM = "helper-report:";
export function childTaskEventQueueText(eventId: string) {
	return `${INTERNAL_EVENT_PREFIX}${eventId}`;
}

/**
 * The openings of the notes ytimesy itself writes into the Super agent's
 * chat as input (the crew's wake, its proactive check-in, a wake that arrives
 * in the middle of a turn). They are never the person's words: whatever
 * happens to the invisible marker in front of them, they are not a message.
 */
export const WAKE_OPENING_CHANGED =
	"Something changed in this project's threads.";
export const WAKE_OPENING_PROACTIVE = "Proactive check-in: no thread changed.";
export const WAKE_OPENING_STEERED =
	"This arrived while you were working on your current reply.";
/** An agent changed its own model and goes on at once (own-model.ts). */
export const OWN_MODEL_OPENING = "Your model change took effect:";
export const INTERNAL_INPUT_OPENINGS = [
	WAKE_OPENING_CHAT,
	OWN_MODEL_OPENING,
	WAKE_OPENING_CHANGED,
	WAKE_OPENING_PROACTIVE,
	WAKE_OPENING_STEERED,
] as const;
/** The marker's name, with or without the invisible character in front of it. */
export const INTERNAL_EVENT_NAME = INTERNAL_EVENT_PREFIX.slice(1);

/**
 * The message a local helper's report wakes its lead with ("Agent 1 (researcher)
 * finished:", src/server/jobs/local-helpers.ts): not something the person typed.
 */
export function isLocalHelperReportMessage(text: string): boolean {
	return /^Agent [^\n(]+ \([a-z_-]+\) (finished|failed):\n\n/.test(text);
}

/**
 * Whether a chat item is a message the person wrote themselves: the one
 * question every approval read from the chat asks. The mark decides (`sentBy`,
 * session-item.ts), never the words; a message with no mark (stored before
 * marks existed, or written by a road that did not say) is not the person's.
 */
export function isPersonsMessage(
	item:
		| {
				readonly kind?: unknown;
				readonly text?: unknown;
				readonly sentBy?: unknown;
		  }
		| undefined,
): boolean {
	return (
		item?.kind === "userMessage" &&
		item.sentBy === "person" &&
		typeof item.text === "string" &&
		!isInternalChildTaskMessage(item.text)
	);
}

/**
 * ytimesy's own input to an agent, never the person's words: a wake's hidden
 * start (a cloud helper's report event, a crew note) or a helper's report on
 * this computer. The page shows none of them as a message: a helper's report
 * is its finish card (helper-finish-placement.ts), on the web and on the
 * desktop alike.
 */
export function isInternalChildTaskMessage(text: string): boolean {
	return (
		text.startsWith(INTERNAL_EVENT_PREFIX) ||
		isLocalHelperReportMessage(text) ||
		text.startsWith(INTERNAL_EVENT_NAME) ||
		INTERNAL_INPUT_OPENINGS.some((opening) => text.startsWith(opening)) ||
		((/^[^\n]+ (finished|failed)\. Its final summary is below:\n\n/.test(
			text,
		) ||
			/^[^\n]+ is blocked and needs your decision:\n\n/.test(text)) &&
			(text.endsWith(
				"Inspect its evidence and diff before accepting or publishing the result.",
			) ||
				text.endsWith(
					"Answer the child, escalate to the user if necessary, or revise the plan.",
				)))
	);
}

/**
 * Where a turn the person can see starts: their own message. The hidden start
 * of a wake-up turn (a helper's report, a crew note) is a turn too, but one a
 * page must not count: a chat that wakes often (the Super agent) would fill
 * its newest pages with wake turns and push the person's messages into older
 * history, leaving only the agent's replies on screen.
 */
export function startsVisibleTurn(item: SessionItem): boolean {
	return item.kind === "userMessage" && !isInternalChildTaskMessage(item.text);
}

/** A wake-up turn's hidden start message (it shows nothing). */
export function isHiddenWakeStart(item: SessionItem): boolean {
	return item.kind === "userMessage" && isInternalChildTaskMessage(item.text);
}

/** The person's latest request in a chat, skipping internal child-event messages. */
export function latestUserRequestText(items: readonly SessionItem[]) {
	for (let index = items.length - 1; index >= 0; index--) {
		const item = items[index];
		if (item.kind === "userMessage" && !isInternalChildTaskMessage(item.text))
			return item.text;
	}
	return "";
}

/** Who started the turn an item is in; unknown when the items read do not hold its start. */
type TurnStarter = "wake" | "person" | "unknown";

/**
 * Whether an agent's message is Y²'s "nothing to report" marker, whole or in
 * part. While it is written it is held back for as long as it can still become
 * the marker. A finished part of it is hidden only in a known wake: read
 * without its turn, it may be an answer to the person.
 */
function isQuietReply(item: AgentMessageItem, starter: TurnStarter) {
	if (starter === "person") return false;
	return (
		isYSquaredQuietReply(item.text) ||
		(item.streaming === true && mayBecomeYSquaredQuietReply(item.text)) ||
		(starter === "wake" && isCutYSquaredQuietReply(item.text))
	);
}

/**
 * The chat as the browser gets it. The hidden message that starts a wake-up
 * turn (a helper's report, a background command's exit) is not user-authored
 * chat, so it becomes a silent wake notice: the timeline still sees where the
 * turn before it ended. Old internal agent notifications are dropped.
 */
export function childTaskPublicItems(
	items: readonly SessionItem[],
): SessionItem[] {
	// A wake's quiet reply shows nothing. A person's message in the turn (one
	// that started it, or reached it mid-turn) makes its reply an answer.
	let starter: TurnStarter = "unknown";
	return items.flatMap((item): SessionItem[] => {
		// A helper's report the lead read in the middle of its turn
		// (peer-inbox-injection.ts): its finish card shows it, and the turn goes on.
		if (item.kind === "userMessage" && item.id.startsWith(HELPER_REPORT_ITEM))
			return [];
		// Items that were read through here before hold a wake's start as its notice.
		if (startsTurn(item)) starter = isWakeTurnStart(item) ? "wake" : "person";
		if (item.kind === "userMessage" && isInternalChildTaskMessage(item.text)) {
			// The chat's own wake says so in one line; the rest stay silent.
			const event = wakeEvent(item.text);
			return [
				{
					kind: "notice",
					id: item.id,
					message: "",
					wake: true,
					...(event ? { event } : {}),
					...(item.timing ? { timing: item.timing } : {}),
				},
			];
		}
		if (item.kind === "agentMessage" && isInternalChildTaskMessage(item.text))
			return [];
		if (item.kind === "agentMessage" && isQuietReply(item, starter)) return [];
		return [item];
	});
}

/** Where a turn starts: the user's message, or the silent start of a wake-up turn. */
export function startsTurn(item: SessionItem): boolean {
	return item.kind === "userMessage" || isWakeTurnStart(item);
}

export function isWakeTurnStart(item: SessionItem): boolean {
	return (
		(item.kind === "notice" && item.wake === true) ||
		(item.kind === "userMessage" && isInternalChildTaskMessage(item.text))
	);
}

/** When a turn started or ended, as its first item records it. */
export function turnStartTiming(item: SessionItem) {
	return item.kind === "userMessage" || item.kind === "notice"
		? item.timing
		: undefined;
}

/** The chat without the silent starts of wake-up turns (none of them shows). */
export function withoutWakeTurnStarts(
	items: readonly SessionItem[],
): SessionItem[] {
	return childTaskPublicItems(items).filter(
		(item) => !(item.kind === "notice" && item.wake),
	);
}

export function childTaskPromptId(
	task: Pick<AgentTask, "createdAt"> & { readonly id?: string },
	items: readonly SessionItem[],
) {
	let promptId: SessionItem["id"] | undefined;
	for (const item of items) {
		if (item.kind === "userMessage") promptId = item.id;
		if (isTaskCreation(item, task.id)) return promptId;
	}
	const prompts = items.filter((item) => item.kind === "userMessage");
	const createdAt = Date.parse(task.createdAt);
	return prompts
		.filter((item) => item.timing && item.timing.startedAt <= createdAt)
		.at(-1)?.id;
}

/** Prefer durable delegation evidence; old prompts may not carry timestamps. */
export function childTaskAnchorId(
	task: Pick<AgentTask, "id" | "createdAt">,
	items: readonly SessionItem[],
) {
	const creation = items.find((item) => isTaskCreation(item, task.id));
	if (creation) return creation.id;
	const promptId = childTaskPromptId(task, items);
	const promptIndex = items.findIndex((item) => item.id === promptId);
	if (promptIndex < 0) return undefined;
	const nextPrompt = items.findIndex(
		(item, index) => index > promptIndex && item.kind === "userMessage",
	);
	const turn = items.slice(
		promptIndex + 1,
		nextPrompt < 0 ? undefined : nextPrompt,
	);
	return (
		turn
			.filter(
				(item) =>
					item.kind === "dynamicToolCall" && isTaskCreationTool(item.tool),
			)
			.at(-1)?.id ?? promptId
	);
}

function isTaskCreationTool(name: string) {
	return (
		name.endsWith("create_task") ||
		name.endsWith("launch_ready_tasks") ||
		name === "agent"
	);
}

function isTaskCreation(item: SessionItem, taskId?: string) {
	if (
		!taskId ||
		item.kind !== "dynamicToolCall" ||
		!isTaskCreationTool(item.tool) ||
		!item.output
	)
		return false;
	return containsTaskId(item.output, taskId, 0);
}

function containsTaskId(
	value: unknown,
	taskId: string,
	depth: number,
): boolean {
	if (depth > 5) return false;
	if (typeof value === "string") {
		try {
			return containsTaskId(JSON.parse(value), taskId, depth + 1);
		} catch {
			return false;
		}
	}
	if (!value || typeof value !== "object") return false;
	if ("taskId" in value && value.taskId === taskId) return true;
	return Object.values(value).some((nested) =>
		containsTaskId(nested, taskId, depth + 1),
	);
}
