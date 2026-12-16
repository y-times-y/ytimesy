import type { SurfaceCall, ThreadBadgeTone } from "#/domain/mod-surface-calls";
import { keyedStore } from "./mod-surfaces-store";

/**
 * What the API 2 surfaces' calls reach on the page (mod-runtime.ts runs a
 * call here only after the manifest check passed): the count on a page's
 * sidebar entry, badges on thread rows, overlays shown or hidden, and the
 * thread list the sidebar registers.
 */

/** A page's badge count by slot key (`<mod>:<slot>`); 0 shows none. */
export const pageBadges = keyedStore<number>(0);

/**
 * The counts are kept in this browser too, so an entry shows its count after
 * a reload before its page runs again (a page runs only when it is opened).
 */
const BADGES_KEY = "ytimesy.mod-page-badges";
function loadBadges() {
	try {
		const saved = JSON.parse(window.localStorage.getItem(BADGES_KEY) ?? "{}");
		for (const [key, count] of Object.entries(saved ?? {}))
			if (typeof count === "number" && count > 0) pageBadges.set(key, count);
	} catch {
		// no storage: counts come back when the pages run
	}
}
function saveBadge(key: string, count: number) {
	try {
		const saved = JSON.parse(window.localStorage.getItem(BADGES_KEY) ?? "{}");
		if (count) saved[key] = count;
		else delete saved[key];
		window.localStorage.setItem(BADGES_KEY, JSON.stringify(saved));
	} catch {
		// this load only
	}
}
if (typeof window !== "undefined") loadBadges();

export type ThreadBadge = {
	readonly text: string;
	readonly tone: ThreadBadgeTone;
};
/** Thread row badges by `<slot key>\n<thread id>`. */
export const threadBadges = keyedStore<ThreadBadge | null>(null);
export const threadBadgeKey = (slotKey: string, threadId: string) =>
	`${slotKey}\n${threadId}`;

/** An overlay the person closed, or its mod hid; shown otherwise. */
export const overlaysHidden = keyedStore<boolean>(false);

/** One thread as a mod with "threads.read" sees it. */
export type ModThread = {
	readonly id: string;
	readonly title: string;
	readonly project: string | null;
	readonly status: "working" | "needs-you" | "idle";
	/** Milliseconds since 1970. */
	readonly updatedAt: number;
};

let threadsReader: (() => readonly ModThread[]) | null = null;
export const modThreads = {
	/** The sidebar's chats; returns its removal (only its own). */
	setReader(reader: () => readonly ModThread[]) {
		threadsReader = reader;
		return () => {
			if (threadsReader === reader) threadsReader = null;
		};
	},
	list: (): readonly ModThread[] => threadsReader?.() ?? [],
};

const MAX_THREADS = 500;

export function surfaceCall(folder: string, call: SurfaceCall): unknown {
	switch (call.method) {
		case "badge.set":
			pageBadges.set(`${folder}:${call.slot}`, call.count);
			saveBadge(`${folder}:${call.slot}`, call.count);
			return true;
		case "threads.list":
			return modThreads.list().slice(0, MAX_THREADS);
		case "threads.badge":
			threadBadges.set(
				threadBadgeKey(`${folder}:${call.slot}`, call.thread),
				call.text ? { text: call.text, tone: call.tone } : null,
			);
			return true;
		case "overlay.show":
		case "overlay.hide":
			overlaysHidden.set(
				`${folder}:${call.slot}`,
				call.method === "overlay.hide",
			);
			return true;
	}
}
