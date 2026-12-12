/**
 * The decisions of keeping this computer's coding sessions up to date by
 * themselves, as pure functions: whether a check may run now, what changed
 * between two looks at the session files, and which listed sessions are new,
 * grown or left alone. Nothing here touches a file, the store or the network.
 */
import crypto from "node:crypto";
import type { SessionCopies } from "./session-copies-core.ts";

/** Chats the automatic sync may bring in over the life of this computer's store. */
export const AUTO_IMPORT_CAP = 1000;
/** While the window is visible, how often it looks. */
export const CHECK_EVERY_MS = 3 * 60_000;
/** The same on battery power. */
export const BATTERY_CHECK_EVERY_MS = 15 * 60_000;
/** Opening the app or returning to the window never checks twice within this. */
export const MIN_GAP_MS = 20_000;
/** A timer that fires a little early still counts as due. */
const TIMER_SLACK_MS = 5_000;

export type CheckTrigger = "start" | "focus" | "tick" | "manual";

export type CheckGate = {
	/** `null`: the person has not been asked yet (no first import finished). */
	readonly enabled: boolean | null;
	/** Local storage is on (the same gate as the import). */
	readonly localActive: boolean;
	/** The window is showing: not hidden, not minimized. */
	readonly visible: boolean;
	readonly onBattery: boolean;
	/** The system reports serious heat or a low-power state. */
	readonly constrained: boolean;
	readonly trigger: CheckTrigger;
	readonly lastCheckedAt: number | null;
	readonly now: number;
};

export type CheckDecision =
	| { readonly run: true }
	| {
			readonly run: false;
			readonly why:
				| "off"
				| "storage"
				| "hidden"
				| "constrained"
				| "recent"
				| "not-due";
	  };

/** Whether a check may run now. A person's own "check now" skips only the timing rules. */
export function shouldCheck(gate: CheckGate): CheckDecision {
	if (gate.enabled !== true) return { run: false, why: "off" };
	if (!gate.localActive) return { run: false, why: "storage" };
	if (!gate.visible) return { run: false, why: "hidden" };
	if (gate.trigger === "manual") return { run: true };
	if (gate.constrained) return { run: false, why: "constrained" };
	const since =
		gate.lastCheckedAt === null
			? Number.POSITIVE_INFINITY
			: gate.now - gate.lastCheckedAt;
	if (gate.trigger === "tick") {
		const every = gate.onBattery ? BATTERY_CHECK_EVERY_MS : CHECK_EVERY_MS;
		return since + TIMER_SLACK_MS >= every
			? { run: true }
			: { run: false, why: "not-due" };
	}
	return since >= MIN_GAP_MS ? { run: true } : { run: false, why: "recent" };
}

/** A file's modified time (ms) and size. */
export type FileSig = readonly [number, number];
/** Files by a short hash of their path (the index never holds a path in the clear). */
export type FileIndex = Readonly<Record<string, FileSig>>;

export function pathKey(file: string): string {
	return crypto.createHash("sha1").update(file).digest("hex").slice(0, 16);
}

export type IndexDiff = {
	readonly added: number;
	readonly changed: number;
	readonly removed: number;
	readonly same: boolean;
};

/** What changed between two looks at the files. */
export function diffIndex(prev: FileIndex, next: FileIndex): IndexDiff {
	let added = 0;
	let changed = 0;
	let removed = 0;
	for (const [key, sig] of Object.entries(next)) {
		const before = prev[key];
		if (!before) added++;
		else if (before[0] !== sig[0] || before[1] !== sig[1]) changed++;
	}
	for (const key of Object.keys(prev)) if (!(key in next)) removed++;
	return { added, changed, removed, same: !added && !changed && !removed };
}

/** The sync's own memory (one small file in the app's data folder). */
export type SyncState = {
	readonly v: 1;
	/** `null` until the first bulk import finishes; then on, unless the person turns it off. */
	readonly enabled: boolean | null;
	readonly index: FileIndex;
	/** Sessions that have been chats here (by session key): one that is gone from the store later is never brought back. */
	readonly seen: readonly string[];
	readonly tombstones: readonly string[];
	/** Chats the automatic sync brought in (counted toward the cap). */
	readonly autoImported: number;
	readonly lastCheckedAt: number | null;
	/** New chats the last check brought in. */
	readonly lastNew: number;
	/** Chats refreshed from their original in the last check. */
	readonly lastRefreshed: number;
	/** Sessions skipped as unreadable in the last check. */
	readonly lastSkipped: number;
};

export const EMPTY_SYNC_STATE: SyncState = {
	v: 1,
	enabled: null,
	index: {},
	seen: [],
	tombstones: [],
	autoImported: 0,
	lastCheckedAt: null,
	lastNew: 0,
	lastRefreshed: 0,
	lastSkipped: 0,
};

const count = (value: unknown) =>
	typeof value === "number" && Number.isFinite(value) && value >= 0
		? Math.floor(value)
		: 0;
const strings = (value: unknown) =>
	Array.isArray(value)
		? value.filter((one): one is string => typeof one === "string")
		: [];

/** The saved state, each unknown or damaged part at its default. */
export function parseSyncState(text: string | null): SyncState {
	if (!text) return EMPTY_SYNC_STATE;
	let raw: Record<string, unknown>;
	try {
		const parsed = JSON.parse(text) as unknown;
		if (!parsed || typeof parsed !== "object") return EMPTY_SYNC_STATE;
		raw = parsed as Record<string, unknown>;
	} catch {
		return EMPTY_SYNC_STATE;
	}
	const index: Record<string, FileSig> = {};
	if (raw.index && typeof raw.index === "object")
		for (const [key, sig] of Object.entries(raw.index)) {
			if (
				Array.isArray(sig) &&
				typeof sig[0] === "number" &&
				typeof sig[1] === "number"
			)
				index[key] = [sig[0], sig[1]];
		}
	return {
		v: 1,
		enabled: typeof raw.enabled === "boolean" ? raw.enabled : null,
		index,
		seen: strings(raw.seen),
		tombstones: strings(raw.tombstones),
		autoImported: count(raw.autoImported),
		lastCheckedAt:
			typeof raw.lastCheckedAt === "number" ? raw.lastCheckedAt : null,
		lastNew: count(raw.lastNew),
		lastRefreshed: count(raw.lastRefreshed),
		lastSkipped: count(raw.lastSkipped),
	};
}

/** A listed session, newest first, and the store's view of its chat (if the chat is there). */
export type SyncSession = {
	readonly id: string;
	readonly updatedAt: number;
};
export type SyncChatInfo = {
	readonly state: "pending" | "missing" | "ready";
	/** When the original was last active, as of the last copy. */
	readonly originalUpdatedAt: number;
	/** Nothing was said to this chat here: its copy is still only the original's. */
	readonly untouched: boolean;
};

export type SyncPlan = {
	/** New sessions to bring in, newest first, within the cap. */
	readonly add: readonly string[];
	/** Sessions whose chat is untouched and whose original grew. */
	readonly refresh: readonly string[];
	/**
	 * Second chats ("Import as new chat") that are untouched and whose original
	 * grew: read again in place, like any imported chat.
	 */
	readonly refreshCopies: readonly {
		readonly session: string;
		readonly chatId: string;
	}[];
	/** Sessions whose chat is gone from the store: never brought back. */
	readonly newTombstones: readonly string[];
	/** Sessions seen as chats now (to remember). */
	readonly nowSeen: readonly string[];
	/** New sessions left out because the cap is reached. */
	readonly overCap: number;
};

/** Which listed sessions are new, grown, or to be left alone. */
export function planSync(input: {
	readonly sessions: readonly SyncSession[];
	readonly chatIdOf: (sessionKey: string) => string;
	readonly info: ReadonlyMap<string, SyncChatInfo>;
	/**
	 * The second chats of each session that has any, by session key. They never
	 * decide whether a session is new, seen or removed: only the session's own
	 * chat does.
	 */
	readonly copies?: ReadonlyMap<string, SessionCopies>;
	readonly seen: ReadonlySet<string>;
	readonly tombstones: ReadonlySet<string>;
	readonly autoImported: number;
	readonly cap?: number;
}): SyncPlan {
	const room = Math.max(0, (input.cap ?? AUTO_IMPORT_CAP) - input.autoImported);
	const add: string[] = [];
	const refresh: string[] = [];
	const refreshCopies: { session: string; chatId: string }[] = [];
	const newTombstones: string[] = [];
	const nowSeen: string[] = [];
	let overCap = 0;
	for (const session of input.sessions) {
		if (input.tombstones.has(session.id)) continue;
		const info = input.info.get(input.chatIdOf(session.id));
		if (!info) {
			// Brought in before and gone now: the person's choice, kept.
			if (input.seen.has(session.id)) newTombstones.push(session.id);
			else if (add.length < room) add.push(session.id);
			else overCap++;
			continue;
		}
		nowSeen.push(session.id);
		if (
			info.state === "ready" &&
			info.untouched &&
			session.updatedAt > info.originalUpdatedAt
		)
			refresh.push(session.id);
		const copy = input.copies?.get(session.id)?.made;
		if (
			copy &&
			// Put away by the person: never read again.
			!copy.hidden &&
			copy.originalUpdatedAt >= info.originalUpdatedAt &&
			copy.state === "ready" &&
			copy.untouched &&
			session.updatedAt > copy.originalUpdatedAt
		)
			refreshCopies.push({ session: session.id, chatId: copy.chatId });
	}
	return { add, refresh, refreshCopies, newTombstones, nowSeen, overCap };
}
