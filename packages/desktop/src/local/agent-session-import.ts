/**
 * The bulk import of coding-agent sessions, in two steps. First every session
 * the list shows (the newest 300 at most) becomes a chat in this computer's
 * local store, newest first, in batches: its title, folder and last-active
 * time, so the sidebar fills within a moment. Then each chat's history is read
 * from the original session file in the background, newest first, a few
 * readers at a time; opening a chat whose history is not in yet reads that one
 * first. Electron-free and testable with fakes; host.ts supplies the real
 * reader (a pool of utility processes, so their memory goes back to the
 * system) and the store writes (in the runner worker).
 *
 * Idempotent by the session's opaque key: the chat id is derived from it, so a
 * retry, a resume after a quit or a second import never duplicates a session.
 * A session whose original cannot be read stays listed, says so, is counted,
 * and is tried again by a later run. Between sessions each reader yields, so
 * typing stays smooth. Nothing here touches the network; no content or count
 * leaves this process except to the app's page.
 */
import crypto from "node:crypto";
import type { AgentSessionsAnswer } from "../../../../src/domain/agent-sessions-view.ts";
import {
	LOCAL_AGENT_NAMES,
	type LocalAgent,
} from "../../../../src/domain/local-import-view.ts";
import type { SessionImportStatus } from "../../../../src/domain/session-import-view.ts";
import type { ImportedHistory } from "../../../../src/local-sessions/import-items.ts";
import type { SessionRef } from "../../../../src/local-sessions/types.ts";

/** Sessions listed as chats per store write: small enough that the first rows show at once. */
export const STUB_BATCH = 25;

/** The chat id of an imported session: the same session always gets the same id. */
export function importedChatId(sessionKey: string) {
	const hex = crypto
		.createHash("sha256")
		.update(`ytimesy-import\0${sessionKey}`)
		.digest("hex");
	const variant = ((Number.parseInt(hex.slice(16, 17), 16) & 3) | 8).toString(
		16,
	);
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** A listed session, as the store takes it before its history is read. */
export type ImportStubWrite = {
	readonly chatId: string;
	readonly sessionKey: string;
	readonly title: string | null;
	readonly source: string;
	readonly folder: string;
	readonly originalUpdatedAt: number;
};

/** A listed session's history (the store method's input). */
export type ImportHistoryWrite = {
	readonly chatId: string;
	readonly turnId: string;
	readonly items: readonly unknown[];
	readonly messages: readonly unknown[];
	readonly title: string | null;
};

export type ImportChatState = "pending" | "missing" | "ready";

export type SessionImporterDeps = {
	/** The sessions list (newest first, capped), as the page sees it. */
	readonly list: () => Promise<AgentSessionsAnswer>;
	readonly ref: (id: string) => SessionRef | undefined;
	readonly read: (ref: SessionRef) => Promise<ImportedHistory>;
	/** Where each of these chats stands in the store; a chat the store does not hold is left out. */
	readonly states: (
		ids: readonly string[],
	) => Promise<Map<string, ImportChatState>>;
	/** Lists sessions as chats (one that is already there is left alone). */
	readonly stubs: (batch: readonly ImportStubWrite[]) => Promise<void>;
	readonly history: (
		input: ImportHistoryWrite,
	) => Promise<"written" | "exists" | "absent">;
	/** The original could not be read: the chat says so. */
	readonly missing: (chatId: string) => Promise<void>;
	/** Histories read at once in the background (default 3). */
	readonly concurrency?: number;
	/** Lets the app's own work run between two sessions. */
	readonly yieldNow: () => Promise<void>;
	/** Whether a run was in progress when the app last quit. */
	readonly persist: {
		readonly load: () => boolean;
		readonly save: (running: boolean) => void;
	};
	readonly onStatus?: (status: SessionImportStatus) => void;
};

export type SessionImporter = {
	status(): Promise<SessionImportStatus>;
	/** Starts a run over the sessions not yet listed or not yet filled; joins one already running. */
	start(): Promise<SessionImportStatus>;
	/** Stops after the sessions being read; what is listed and filled stays. */
	cancel(): Promise<SessionImportStatus>;
	/** At app start: finishes a run that was cut off by a quit. */
	resume(): Promise<void>;
	/** Tests, and the app's quit: remembers that a run was cut off. */
	markInterrupted(): void;
	whenIdle(): Promise<void>;
	/**
	 * Reads this chat's history now (ahead of the background run) and answers
	 * when it is in: `ready`, `missing` (the original could not be read) or
	 * `unknown` (not a session of the current list).
	 */
	prioritize(chatId: string): Promise<"ready" | "missing" | "unknown">;
	/** Whether this chat is a listed session whose history is not in yet. */
	waitsForHistory(chatId: string): boolean;
};

type Session = AgentSessionsAnswer["sessions"][number];

export function createSessionImporter(
	deps: SessionImporterDeps,
): SessionImporter {
	const concurrency = Math.max(1, deps.concurrency ?? 3);
	let run: { promise: Promise<void>; cancelled: boolean } | null = null;
	let interrupted = deps.persist.load();
	let progress = { done: 0, runTotal: 0, failed: 0 };
	/** The chats of the current list and where each stands; what the status counts. */
	let known = new Map<string, { session: Session; state?: ImportChatState }>();
	const inflight = new Map<string, Promise<"ready" | "missing">>();

	async function load() {
		const answer = await deps.list();
		const byChat = new Map<
			string,
			{ session: Session; state?: ImportChatState }
		>();
		for (const session of answer.sessions)
			byChat.set(importedChatId(session.id), { session });
		const states = await deps.states([...byChat.keys()]);
		for (const [chatId, entry] of byChat) {
			const state = states.get(chatId);
			if (state) entry.state = state;
		}
		known = byChat;
		return { answer, byChat };
	}

	function totals(): Pick<
		SessionImportStatus,
		"total" | "imported" | "pending" | "loading"
	> {
		let imported = 0;
		let loading = 0;
		for (const entry of known.values()) {
			if (entry.state) imported++;
			if (entry.state === "pending") loading++;
		}
		return {
			total: known.size,
			imported,
			pending: known.size - imported,
			loading,
		};
	}

	function view(): SessionImportStatus {
		return {
			phase: run ? "running" : "idle",
			...totals(),
			done: progress.done,
			runTotal: progress.runTotal,
			failed: progress.failed,
		};
	}

	const emit = () => deps.onStatus?.(view());

	function hydrate(chatId: string): Promise<"ready" | "missing"> {
		const held = inflight.get(chatId);
		if (held) return held;
		const entry = known.get(chatId);
		if (!entry) return Promise.resolve("missing");
		const promise = (async (): Promise<"ready" | "missing"> => {
			try {
				const ref = deps.ref(entry.session.id);
				if (!ref) throw new Error("gone");
				// A second try: a store that was busy or a file being written is not a lost session.
				const history = await deps.read(ref).catch(async () => {
					await deps.yieldNow();
					return deps.read(ref);
				});
				const answer = await deps.history({
					chatId,
					turnId: crypto.randomUUID(),
					items: history.items,
					messages: history.messages,
					title: history.title ?? entry.session.title,
				});
				if (answer === "absent") {
					entry.state = undefined;
					return "missing";
				}
				entry.state = "ready";
				return "ready";
			} catch {
				progress = { ...progress, failed: progress.failed + 1 };
				entry.state = "missing";
				await deps.missing(chatId).catch(() => undefined);
				return "missing";
			} finally {
				inflight.delete(chatId);
				emit();
			}
		})();
		inflight.set(chatId, promise);
		return promise;
	}

	async function work(self: { cancelled: boolean }) {
		const sessions = [...known.entries()];
		// Step one: list what is not a chat yet, newest first, in batches.
		const unlisted = sessions.filter(([, entry]) => !entry.state);
		for (let at = 0; at < unlisted.length; at += STUB_BATCH) {
			if (self.cancelled) return;
			const batch = unlisted.slice(at, at + STUB_BATCH);
			await deps.stubs(
				batch.map(([chatId, { session }]) => ({
					chatId,
					sessionKey: session.id,
					title: session.title,
					source: LOCAL_AGENT_NAMES[session.agent as LocalAgent],
					folder: session.folder,
					originalUpdatedAt: session.updatedAt,
				})),
			);
			for (const [, entry] of batch) entry.state = "pending";
			progress = { ...progress, done: progress.done + batch.length };
			emit();
		}
		// Step two: the histories, newest first, a few readers at a time.
		const queue = sessions
			.filter(
				([, entry]) => entry.state === "pending" || entry.state === "missing",
			)
			.map(([chatId]) => chatId);
		const reader = async () => {
			for (let chatId = queue.shift(); chatId; chatId = queue.shift()) {
				if (self.cancelled) return;
				const state = known.get(chatId)?.state;
				if (state === "ready" || state === undefined) continue;
				await hydrate(chatId);
				await deps.yieldNow();
			}
		};
		await Promise.all(Array.from({ length: concurrency }, reader));
	}

	async function start() {
		if (run) return view();
		const { byChat } = await load();
		const toList = [...byChat.values()].filter((entry) => !entry.state).length;
		const toFill = [...byChat.values()].filter(
			(entry) => entry.state === "pending" || entry.state === "missing",
		).length;
		progress = { done: 0, runTotal: toList, failed: 0 };
		if (toList + toFill === 0) return view();
		deps.persist.save(true);
		interrupted = false;
		const self = { promise: Promise.resolve(), cancelled: false };
		self.promise = work(self)
			.catch(() => undefined)
			.finally(() => {
				// A quit mid-run leaves the marker set; ending here clears it.
				deps.persist.save(false);
				run = null;
				void load()
					.then(emit)
					.catch(() => undefined);
			});
		run = self;
		emit();
		return view();
	}

	return {
		async status() {
			if (!run) await load();
			return view();
		},
		start,
		async cancel() {
			if (run) run.cancelled = true;
			await run?.promise;
			await load();
			return view();
		},
		async resume() {
			if (!interrupted) return;
			interrupted = false;
			await start();
		},
		markInterrupted() {
			interrupted = true;
			deps.persist.save(true);
		},
		async whenIdle() {
			await run?.promise;
		},
		async prioritize(chatId) {
			if (!known.has(chatId) && !run) await load();
			const entry = known.get(chatId);
			if (!entry) return "unknown";
			if (entry.state === "ready") return "ready";
			if (entry.state === undefined) return "unknown";
			return hydrate(chatId);
		},
		waitsForHistory(chatId) {
			const state = known.get(chatId)?.state;
			return state === "pending" || state === "missing";
		},
	};
}
