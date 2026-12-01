import {
	childTaskPublicItems,
	withoutWakeTurnStarts,
} from "#/domain/child-task-activity";
import {
	compactTimelineItems,
	fileChangeSources,
	fileChangesFromSources,
	isQueuedUserMessage,
	type SessionItem,
	type SessionTurnStatus,
} from "#/domain/session-item";
import { settledTurnsEnd } from "#/domain/settled-turns";
import {
	groupTimelineRows,
	type TimelineRow,
} from "#/domain/timeline-activity";
import { type RowKeyMemory, timelineRowKeys } from "#/domain/timeline-row-keys";
import {
	reuseUnchangedItems,
	reuseUnchangedRows,
	sameJsonValue,
} from "#/domain/unchanged-items";

/** What the timeline draws from some transcript items. */
export function timelineRows(
	allItems: readonly SessionItem[],
	turnStatus: SessionTurnStatus,
	settle: (presented: readonly SessionItem[]) => readonly SessionItem[] = (
		presented,
	) => presented,
) {
	// Waiting messages are not part of the turn yet; they sit below its activity.
	const queued = allItems.filter(isQueuedUserMessage);
	const items = queued.length
		? allItems.filter((item) => !isQueuedUserMessage(item))
		: allItems;
	// Wake-up turn starts stay in for grouping: they end the turn before them.
	const presented = settle(childTaskPublicItems(compactTimelineItems(items)));
	return {
		queued,
		items,
		presented,
		visible: withoutWakeTurnStarts(presented),
		rows: groupTimelineRows(presented, turnStatus),
		fileSources: fileChangeSources(items),
	};
}

type Derived = ReturnType<typeof timelineRows>;

/** One part of the transcript, derived, its rows keyed. */
type Part = Derived & {
	readonly keys: ReadonlyMap<TimelineRow, string>;
	readonly memory: ReadonlyMap<SessionItem["id"], string>;
	readonly taken: ReadonlySet<string>;
};

/** The settled turns: derived once, until one of them changes. */
type Settled = Part & {
	/** The input whose first `end` items these are. */
	readonly input: readonly SessionItem[];
	readonly end: number;
};

export type TimelineRows = {
	readonly [K in Exclude<keyof Derived, "fileSources">]: Readonly<Derived[K]>;
} & {
	readonly fileChanges: ReturnType<typeof fileChangesFromSources>;
	readonly input: readonly SessionItem[];
	readonly turnStatus: SessionTurnStatus;
	/** Each row's key in the list: a group keeps its key as older items join it. */
	readonly rowKeys: { get(row: TimelineRow): string | undefined };
	readonly keyMemory: RowKeyMemory;
	readonly settled: Settled;
	readonly tail: Part;
};

const NO_KEYS = new Map<never, string>();
const NOTHING_SETTLED: Settled = {
	queued: [],
	items: [],
	presented: [],
	visible: [],
	rows: [],
	fileSources: fileChangeSources([]),
	keys: NO_KEYS,
	memory: NO_KEYS,
	taken: new Set(),
	input: [],
	end: 0,
};

/**
 * timelineRows of `allItems`, keeping the previous objects for everything
 * that holds the same data, so only the rows that changed are drawn again.
 *
 * A progress update changes only the transcript's last turn, and a long chat
 * holds tens of thousands of items: the turns before the last (to
 * settledTurnsEnd) are derived once and kept while their items stay the same
 * objects, and an update derives, compares and keys only the rest. Deriving
 * every item on every update took most of the main thread while a turn
 * streamed into a long chat.
 */
export function stableTimelineRows(
	previous: TimelineRows | null,
	allItems: readonly SessionItem[],
	turnStatus: SessionTurnStatus,
): TimelineRows {
	const input = previous
		? reuseUnchangedItems(previous.input, allItems)
		: allItems;
	if (
		previous &&
		input === previous.input &&
		turnStatus === previous.turnStatus
	)
		return previous;
	const end = settledTurnsEnd(input);
	const kept = previous?.settled;
	const settled =
		kept && kept.end === end && samePrefix(kept.input, input, end)
			? kept
			: settle(previous, input, end);
	// The parts the previous update drew the rest from: its own rest while the
	// settled turns held, else everything (once a turn, as one settles).
	const before = previous && settled === kept ? previous.tail : previous;
	const derived = timelineRows(input.slice(end), turnStatus, (presented) =>
		before ? reuseUnchangedItems(before.presented, presented) : presented,
	);
	const rows = before
		? reuseUnchangedRows(before.rows, derived.rows)
		: derived.rows;
	const keyed = timelineRowKeys(rows, previous?.keyMemory, settled.taken);
	const tail: Part = { ...derived, rows, ...keyed };
	const fileChanges = fileChangesFromSources([
		settled.fileSources,
		tail.fileSources,
	]);
	return {
		queued: joined(settled.queued, tail.queued),
		items: joined(settled.items, tail.items),
		presented: joined(settled.presented, tail.presented),
		visible: joined(settled.visible, tail.visible),
		rows: joined(settled.rows, tail.rows),
		fileChanges:
			previous && sameJsonValue(previous.fileChanges, fileChanges)
				? previous.fileChanges
				: fileChanges,
		input,
		turnStatus,
		rowKeys: {
			get: (row) => tail.keys.get(row) ?? settled.keys.get(row),
		},
		keyMemory: {
			get: (id) => tail.memory.get(id) ?? settled.memory.get(id),
		},
		settled,
		tail,
	};
}

/** The settled turns (`input` to `end`) derived as a finished transcript, reusing what the previous update drew. */
function settle(
	previous: TimelineRows | null,
	input: readonly SessionItem[],
	end: number,
): Settled {
	if (end === 0) return NOTHING_SETTLED;
	const derived = timelineRows(input.slice(0, end), "completed", (presented) =>
		previous ? reuseUnchangedItems(previous.presented, presented) : presented,
	);
	const rows = previous
		? reuseUnchangedRows(previous.rows, derived.rows)
		: derived.rows;
	return {
		...derived,
		rows,
		...timelineRowKeys(rows, previous?.keyMemory),
		input,
		end,
	};
}

function samePrefix(
	a: readonly SessionItem[],
	b: readonly SessionItem[],
	end: number,
) {
	if (a === b) return true;
	if (a.length < end || b.length < end) return false;
	for (let index = 0; index < end; index++)
		if (a[index] !== b[index]) return false;
	return true;
}

function joined<T>(a: readonly T[], b: readonly T[]): readonly T[] {
	if (a.length === 0) return b;
	if (b.length === 0) return a;
	return a.concat(b);
}
