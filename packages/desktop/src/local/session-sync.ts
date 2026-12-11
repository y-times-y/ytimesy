/**
 * Keeps this computer's coding sessions up to date by themselves, so the
 * person never has to go back and press Import. A check is cheap: the session
 * files are listed and their sizes and times compared with the last look; only
 * when something changed is the session list read again, and only the new
 * sessions and the grown, never-continued chats are read and written, through
 * the importer's one job queue. Electron-free and testable with fakes: host.ts
 * supplies the clock, the file walk, the store reads and the window state.
 *
 * Local only: nothing here is written to or sent to the server. The state
 * (a short file in the app's data folder) holds hashed file paths, session
 * keys and counts, never a title or any content.
 */
import type { AgentSessionsAnswer } from "../../../../src/domain/agent-sessions-view.ts";
import type { SessionSyncStatus } from "../../../../src/domain/session-sync-view.ts";
import type { SyncRunResult } from "./agent-session-import.ts";
import type { SessionCopies } from "./session-copies-core.ts";
import {
	type CheckTrigger,
	diffIndex,
	type FileIndex,
	parseSyncState,
	planSync,
	type SyncChatInfo,
	type SyncState,
	shouldCheck,
} from "./session-sync-core.ts";

export type SessionSyncDeps = {
	readonly loadState: () => string | null;
	readonly saveState: (text: string) => void;
	/** The cheap look at the session files. */
	readonly snapshot: () => Promise<FileIndex>;
	/** The sessions list read again (the app's brief cache skipped). */
	readonly listFresh: () => Promise<AgentSessionsAnswer>;
	readonly chatIdOf: (sessionKey: string) => string;
	/** Where each of these chats stands (a chat the store does not hold is left out). */
	readonly syncInfo: (
		chatIds: readonly string[],
	) => Promise<Map<string, SyncChatInfo>>;
	/** The second chats of each session that has any ("Import as new chat"), by session key. Absent: there are none. */
	readonly copies?: () => Promise<ReadonlyMap<string, SessionCopies>>;
	readonly run: (scope: {
		readonly add: readonly string[];
		readonly refresh: readonly string[];
		/** Untouched second chats whose original grew (left out when there are none). */
		readonly refreshCopies?: readonly {
			readonly session: string;
			readonly chatId: string;
		}[];
	}) => Promise<SyncRunResult>;
	readonly now: () => number;
	/** Local storage is on, the battery and heat state of the computer. */
	readonly conditions: () => {
		readonly localActive: boolean;
		readonly onBattery: boolean;
		readonly constrained: boolean;
	};
	readonly onStatus?: (status: SessionSyncStatus) => void;
};

export type SessionSync = {
	status(): SessionSyncStatus;
	/** The person's choice in Settings. Turning it on looks at once. */
	setEnabled(enabled: boolean): Promise<SessionSyncStatus>;
	/** The first bulk import finished (not cancelled): from here on it keeps up by itself. */
	firstImportFinished(): Promise<void>;
	/** A moment to look (app start, focus, the timer). Cheap when nothing changed. */
	check(
		trigger: CheckTrigger,
		visible: boolean,
	): Promise<{ readonly ran: boolean; readonly why?: string }>;
	/** Whether the person removed this session's chat: it is never listed again. */
	removed(sessionKey: string): boolean;
	whenIdle(): Promise<void>;
};

export function createSessionSync(deps: SessionSyncDeps): SessionSync {
	let state: SyncState = parseSyncState(deps.loadState());
	let busy: Promise<unknown> | null = null;
	let persistedAt = 0;
	const save = () => {
		try {
			deps.saveState(JSON.stringify(state));
		} catch {
			// Without the file the next start looks again from scratch: nothing is lost.
		}
		persistedAt = deps.now();
	};

	let removedKeys = new Set(state.tombstones);
	const view = (): SessionSyncStatus => ({
		enabled: state.enabled,
		lastCheckedAt: state.lastCheckedAt,
		lastNew: state.lastNew,
		lastRefreshed: state.lastRefreshed,
		lastSkipped: state.lastSkipped,
		checking: busy !== null,
	});
	const emit = () => deps.onStatus?.(view());

	/** Sessions of the list whose chat is in the store (remembered, so a chat that goes is never brought back). */
	async function seedSeen(answer: AgentSessionsAnswer) {
		const info = await deps.syncInfo(
			answer.sessions.map((session) => deps.chatIdOf(session.id)),
		);
		const seen = new Set(state.seen);
		for (const session of answer.sessions)
			if (info.has(deps.chatIdOf(session.id))) seen.add(session.id);
		state = { ...state, seen: [...seen] };
	}

	async function pass(trigger: CheckTrigger) {
		const snapshot = await deps.snapshot();
		const diff = diffIndex(state.index, snapshot);
		if (diff.same && trigger !== "manual") {
			state = { ...state, lastCheckedAt: deps.now() };
			// A no-change look is remembered in memory; the file is rewritten at most every half hour.
			if (deps.now() - persistedAt > 30 * 60_000) save();
			return;
		}
		const answer = await deps.listFresh();
		const info = await deps.syncInfo(
			answer.sessions.map((session) => deps.chatIdOf(session.id)),
		);
		const copies = await deps.copies?.();
		const plan = planSync({
			sessions: answer.sessions,
			chatIdOf: deps.chatIdOf,
			info,
			...(copies ? { copies } : {}),
			seen: new Set(state.seen),
			tombstones: new Set(state.tombstones),
			autoImported: state.autoImported,
		});
		state = {
			...state,
			seen: [...new Set([...state.seen, ...plan.nowSeen])],
			tombstones: [...new Set([...state.tombstones, ...plan.newTombstones])],
		};
		removedKeys = new Set(state.tombstones);
		const result =
			plan.add.length + plan.refresh.length + plan.refreshCopies.length > 0
				? await deps.run({
						add: plan.add,
						refresh: plan.refresh,
						...(plan.refreshCopies.length > 0
							? { refreshCopies: plan.refreshCopies }
							: {}),
					})
				: { added: 0, refreshed: 0, skipped: 0 };
		// What was brought in is remembered as seen, so removing it later sticks.
		const nowSeen = new Set(state.seen);
		for (const key of plan.add) nowSeen.add(key);
		state = {
			...state,
			seen: [...nowSeen],
			// The files are marked looked-at only after the pass completed: a quit mid-pass looks again.
			index: snapshot,
			autoImported: state.autoImported + result.added,
			lastCheckedAt: deps.now(),
			lastNew: result.added,
			lastRefreshed: result.refreshed,
			lastSkipped: result.skipped,
		};
		save();
	}

	async function check(trigger: CheckTrigger, visible: boolean) {
		const conditions = deps.conditions();
		const decision = shouldCheck({
			enabled: state.enabled,
			...conditions,
			visible,
			trigger,
			lastCheckedAt: state.lastCheckedAt,
			now: deps.now(),
		});
		if (!decision.run) return { ran: false, why: decision.why };
		if (busy) return { ran: false, why: "busy" };
		const mine = pass(trigger)
			.catch(() => undefined)
			.finally(() => {
				busy = null;
				emit();
			});
		busy = mine;
		emit();
		await mine;
		return { ran: true };
	}

	return {
		status: view,
		async setEnabled(enabled) {
			if (enabled === (state.enabled === true)) return view();
			state = { ...state, enabled };
			// Turned on by hand: what is here counts as new (the first look has no earlier one to compare with).
			if (enabled) state = { ...state, index: {} };
			save();
			emit();
			if (enabled) void check("manual", true).catch(() => undefined);
			return view();
		},
		async firstImportFinished() {
			if (state.enabled !== null) return;
			const [answer, snapshot] = await Promise.all([
				deps.listFresh(),
				deps.snapshot(),
			]);
			state = { ...state, enabled: true, index: snapshot };
			await seedSeen(answer);
			state = { ...state, lastCheckedAt: deps.now() };
			save();
			emit();
		},
		check,
		removed(sessionKey) {
			return removedKeys.has(sessionKey);
		},
		async whenIdle() {
			await busy;
		},
	};
}
