/**
 * The bulk import of coding-agent sessions: every session the list shows
 * (the newest 300 at most) becomes an ordinary chat in this computer's local
 * store, newest first, one session at a time, in the background. Electron-free
 * and testable with fakes; host.ts supplies the real reader (a utility process
 * per read, so its memory goes back to the system) and the store writes (in the
 * runner worker, in small transactions).
 *
 * Idempotent by the session's opaque key: the chat id is derived from it, so a
 * retry, a resume after a quit or a second import never duplicates a session.
 * A session that cannot be read or written is skipped and counted. Between
 * sessions the job yields, so typing stays smooth. Nothing here touches the
 * network; no content or count leaves this process except to the app's page.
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

/** What one session brings into the store (the store method's input). */
export type ImportWrite = {
	readonly chatId: string;
	readonly turnId: string;
	readonly sessionKey: string;
	readonly items: readonly unknown[];
	readonly messages: readonly unknown[];
	readonly title: string | null;
	readonly source: string;
	readonly folder: string;
	readonly originalUpdatedAt: number;
};

export type SessionImporterDeps = {
	/** The sessions list (newest first, capped), as the page sees it. */
	readonly list: () => Promise<AgentSessionsAnswer>;
	readonly ref: (id: string) => SessionRef | undefined;
	readonly read: (ref: SessionRef) => Promise<ImportedHistory>;
	/** Which of these chat ids the store already holds. */
	readonly existing: (ids: readonly string[]) => Promise<Set<string>>;
	readonly write: (input: ImportWrite) => Promise<"written" | "exists">;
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
	/** Starts a run over the sessions not yet in the store; joins one already running. */
	start(): Promise<SessionImportStatus>;
	/** Stops after the session being read; what is imported stays. */
	cancel(): Promise<SessionImportStatus>;
	/** At app start: finishes a run that was cut off by a quit. */
	resume(): Promise<void>;
	/** Tests, and the app's quit: remembers that a run was cut off. */
	markInterrupted(): void;
	whenIdle(): Promise<void>;
};

export function createSessionImporter(
	deps: SessionImporterDeps,
): SessionImporter {
	let run: { promise: Promise<void>; cancelled: boolean } | null = null;
	let interrupted = deps.persist.load();
	let progress = { done: 0, runTotal: 0, failed: 0 };

	async function counts(): Promise<
		Pick<SessionImportStatus, "total" | "imported" | "pending"> & {
			queue: AgentSessionsAnswer["sessions"];
		}
	> {
		const answer = await deps.list();
		const ids = answer.sessions.map((session) => importedChatId(session.id));
		const have = await deps.existing(ids);
		const queue = answer.sessions.filter(
			(session) => !have.has(importedChatId(session.id)),
		);
		return {
			total: answer.sessions.length,
			imported: answer.sessions.length - queue.length,
			pending: queue.length,
			queue,
		};
	}

	function view(
		base: Pick<SessionImportStatus, "total" | "imported" | "pending">,
	): SessionImportStatus {
		return {
			phase: run ? "running" : "idle",
			...base,
			done: progress.done,
			runTotal: progress.runTotal,
			failed: progress.failed,
		};
	}

	async function work(
		queue: AgentSessionsAnswer["sessions"],
		self: { cancelled: boolean },
		base: Pick<SessionImportStatus, "total" | "imported" | "pending">,
	) {
		let imported = base.imported;
		let pending = base.pending;
		for (const session of queue) {
			if (self.cancelled) break;
			try {
				const ref = deps.ref(session.id);
				if (!ref) throw new Error("gone");
				const history = await deps.read(ref);
				if (history.messageCount > 0) {
					const answer = await deps.write({
						chatId: importedChatId(session.id),
						turnId: crypto.randomUUID(),
						sessionKey: session.id,
						items: history.items,
						messages: history.messages,
						title: history.title ?? session.title,
						source: LOCAL_AGENT_NAMES[session.agent as LocalAgent],
						folder: session.folder,
						originalUpdatedAt: session.updatedAt,
					});
					void answer;
					imported++;
					pending--;
				}
			} catch {
				progress = { ...progress, failed: progress.failed + 1 };
			}
			progress = { ...progress, done: progress.done + 1 };
			deps.onStatus?.(view({ total: base.total, imported, pending }));
			await deps.yieldNow();
		}
	}

	async function start() {
		if (run) return view(await counts());
		const base = await counts();
		progress = { done: 0, runTotal: base.queue.length, failed: 0 };
		if (base.queue.length === 0) return view(base);
		deps.persist.save(true);
		interrupted = false;
		const self = { promise: Promise.resolve(), cancelled: false };
		self.promise = work(base.queue, self, base)
			.catch(() => undefined)
			.finally(() => {
				// A quit mid-run leaves the marker set; ending here clears it.
				deps.persist.save(false);
				run = null;
				void counts()
					.then((end) => deps.onStatus?.(view(end)))
					.catch(() => undefined);
			});
		run = self;
		deps.onStatus?.(view(base));
		return view(base);
	}

	return {
		async status() {
			return view(await counts());
		},
		start,
		async cancel() {
			if (run) run.cancelled = true;
			await run?.promise;
			return view(await counts());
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
	};
}
