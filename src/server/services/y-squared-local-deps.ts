import type { ThreadCanvas, ThreadOutcomeItem } from "#/domain/thread-outcome";
import type { CrewRow } from "#/domain/y-squared-crew";
import type { CanvasRead } from "../adapters/canvas-read";
import type { YSquaredCrewClient } from "../adapters/y-squared-crew-client";
import type { YSquaredToolDeps } from "./y-squared-tools";

/**
 * Local-first phase 3 (docs/design/local-first-chats.md, 3.7): a computer's Y²
 * reads its threads from the computer's own store, not from server rows. For a
 * chat whose content stays on its computer the server holds a neutral label and
 * a state and nothing else, so the title, the last request and reply, the
 * outcome and the canvases come from here. The source is the desktop app's
 * store (packages/desktop/.../y-squared-source.ts); this file is the overlay
 * and has no database.
 */

export type LocalThread = {
	readonly id: string;
	/** The title the computer made (first line of the first message). */
	readonly title: string;
	readonly createdAt: number;
	readonly updatedAt: number;
	readonly lastRequest: string | null;
	readonly lastReply: string | null;
};

export type LocalThreadSource = {
	/** The thread this computer holds in full; null when it holds none by this id (the server's row stands). */
	thread(id: string): LocalThread | null;
	outcome(
		id: string,
	): { items: ThreadOutcomeItem[]; canvases: ThreadCanvas[] } | null;
	canvas(id: string, title: string): CanvasRead | null;
};

/** The server's row for the thread with what the computer knows laid over it. */
export function overlayRow(row: CrewRow, local: LocalThread | null): CrewRow {
	if (!local) return row;
	return {
		...row,
		title: local.title,
		// The state stays the server's: the computer reports it live.
		lastRequest: local.lastRequest,
		lastReply: local.lastReply,
		updatedAt: Math.max(row.updatedAt, local.updatedAt),
		createdAt: row.createdAt || local.createdAt,
		lastActiveAt: row.lastActiveAt || local.updatedAt,
	};
}

/** A computer's Y² deps with its threads read from the local store. */
export function withLocalThreads(
	deps: Partial<YSquaredToolDeps>,
	source: LocalThreadSource,
): Partial<YSquaredToolDeps> {
	const crew = deps.crew;
	return {
		...deps,
		...(crew
			? {
					crew: (key: string) => {
						const client = crew(key);
						if (!client) return client;
						const wrapped: YSquaredCrewClient = {
							...client,
							list: async () => {
								const listed = await client.list();
								// The edge holds no crew store: nothing to overlay.
								if (!listed) return listed;
								return {
									...listed,
									rows: listed.rows.map((row) =>
										overlayRow(row, source.thread(row.sessionId)),
									),
								};
							},
							thread: async (id) => {
								const row = await client.thread(id);
								return row ? overlayRow(row, source.thread(id)) : row;
							},
						};
						return wrapped;
					},
				}
			: {}),
		outcome: async (userId, id) =>
			source.outcome(id) ?? (await deps.outcome?.(userId, id)) ?? null,
		canvas: async (userId, id, title) =>
			source.canvas(id, title) ??
			(await deps.canvas?.(userId, id, title)) ??
			null,
	};
}
