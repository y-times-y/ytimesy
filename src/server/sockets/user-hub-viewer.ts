import {
	LIVE_SOCKET_CLOSE,
	LIVE_SOCKET_PING,
	LIVE_SOCKET_PONG,
} from "#/domain/live-progress-socket";
import { type Here, parseHere, phonesFrame } from "#/domain/person-presence";
import type { NoticeSettings } from "#/domain/thread-notices";
import {
	hubStateMessage,
	USER_HUB_AUTHORIZATION_MS,
	USER_HUB_HIDDEN,
	USER_HUB_VISIBLE,
} from "#/domain/user-hub";
import type { HubRead } from "../adapters/user-hub-store";
import type { ClientSocket } from "./client-socket";

/**
 * How often a tab's socket reads the user's hub version (one tiny row): fast
 * while any chat runs (the tab shows turn status), slow while all are idle
 * (only change signals can arrive). Every poll is a little Worker CPU, and the
 * budget is 300 CPU seconds per user per month.
 */
export const USER_HUB_POLL_MS = 3_000;
export const USER_HUB_IDLE_POLL_MS = 15_000;
/** A page says where the person is at most this often; one that says more is not heard. */
const HERE_GAP_MS = 1_000;
/** Most hub sockets one user holds in one Worker isolate; the oldest is replaced. */
export const MAX_HUB_VIEWERS = 64;

export type HubViewerEnd = {
	/** "reauthorize", "unavailable" (a read or send failed) or "client-closed". */
	reason: string;
	code?: number;
	detail?: string;
	livedMs: number;
};

export type HubViewerReads = {
	/** The user's current event version. */
	seq(): Promise<number>;
	/** The whole map (`after` omitted) or what changed after `after`. */
	read(after?: number): Promise<HubRead>;
	/** The person is at this page; what their phones ring for, null without one. */
	here?(here: Here): Promise<NoticeSettings | null>;
};

/**
 * One tab's hub socket, served from Postgres: the whole map now (with this
 * deploy's build id), then a poll of the user's version that sends only what
 * changed. The messages carry no `seq`: a poll cannot lose a push, so a tab
 * has no gap to detect (the whole map's `seq` on connect is kept). Closes with
 * 4002 when the authorization window ends and 1011 when a read failed (the
 * tab reconnects and reads the whole map). Resolves once the socket is closed
 * and the timer cleared.
 */
export function runHubViewer(
	socket: ClientSocket,
	reads: HubViewerReads,
	build: string,
	authorizationMs = USER_HUB_AUTHORIZATION_MS,
	random: () => number = Math.random,
	/** Told once why the socket ended and how long it lived (the log line). */
	onEnded: (info: HubViewerEnd) => void = () => {},
	/**
	 * Asks to be called when the user's hub changes (a Postgres notification on
	 * the origin), so a change is read at once instead of at the next poll.
	 * Returns how to stop. The poll still runs: a missed wake costs only time.
	 */
	subscribe?: (wake: () => void) => () => void,
): Promise<void> {
	return new Promise<void>((finished) => {
		const startedAt = Date.now();
		// 80-100% of the window: tabs opened together (a reload, a restored
		// browser) do not all sign in again, and fail, in the same instant.
		const authorizedUntil =
			startedAt + Math.round(authorizationMs * (0.8 + random() * 0.2));
		let seen = 0;
		let ended = false;
		// The tab said its page is hidden: no reads until it says visible.
		let hidden = false;
		const running = new Set<string>();
		const track = (chats: HubRead["chats"]) => {
			for (const [id, chat] of Object.entries(chats))
				if (chat.turnStatus === "running") running.add(id);
				else running.delete(id);
		};
		let timer: ReturnType<typeof setTimeout> | undefined;
		let unsubscribe: (() => void) | undefined;
		const end = (code?: number, reason?: string, detail?: string) => {
			if (ended) return;
			ended = true;
			clearTimeout(timer);
			unsubscribe?.();
			if (code !== undefined) socket.close(code, reason);
			try {
				onEnded({
					reason: reason ?? "client-closed",
					code,
					detail,
					livedMs: Date.now() - startedAt,
				});
			} catch {}
			finished();
		};
		const failed = (error: unknown) =>
			end(
				1011,
				"unavailable",
				error instanceof Error ? error.message : String(error),
			);
		const send = (text: string) => {
			if (socket.open) socket.send(text);
		};
		let polling = false;
		let ready = false;
		// A wake that came during a read: read again right after it.
		let wakeAgain = false;
		const poll = async () => {
			const current = await reads.seq();
			if (ended || current <= seen) return;
			const change = await reads.read(seen);
			if (ended) return;
			seen = Math.max(seen, change.seq);
			track(change.chats);
			if (
				!Object.keys(change.chats).length &&
				!Object.keys(change.signals).length
			)
				return;
			send(hubStateMessage(change.chats, false, { signals: change.signals }));
		};
		const tick = () => {
			timer = undefined;
			if (ended) return;
			if (Date.now() >= authorizedUntil)
				return end(LIVE_SOCKET_CLOSE.reauthorize, "reauthorize");
			polling = true;
			wakeAgain = false;
			poll().then(
				() => {
					polling = false;
					if (wakeAgain && !ended && !hidden) {
						tick();
						return;
					}
					schedule();
				},
				(error) => {
					polling = false;
					failed(error);
				},
			);
		};
		let heardHereAt = Number.NEGATIVE_INFINITY;
		const noteHere = (here: Here) => {
			if (ended || !reads.here || Date.now() - heardHereAt < HERE_GAP_MS)
				return;
			heardHereAt = Date.now();
			// Best effort: the next one comes within a minute.
			reads.here(here).then(
				(phones) =>
					send(phonesFrame(phones ?? { needsYou: false, finished: false })),
				() => {},
			);
		};
		const schedule = () => {
			if (!ended && !hidden)
				timer = setTimeout(
					tick,
					running.size ? USER_HUB_POLL_MS : USER_HUB_IDLE_POLL_MS,
				);
		};
		socket.onMessage((data) => {
			if (data === LIVE_SOCKET_PING) send(LIVE_SOCKET_PONG);
			else if (data === USER_HUB_HIDDEN) {
				hidden = true;
				clearTimeout(timer);
				timer = undefined;
			} else if (data === USER_HUB_VISIBLE && hidden) {
				hidden = false;
				// Read now (a read in flight is not doubled), from the last version seen.
				if (!ended && ready && timer === undefined && !polling) tick();
			} else {
				const here = typeof data === "string" ? parseHere(data) : null;
				if (here) noteHere(here);
			}
		});
		socket.onClose(() => end());
		unsubscribe = subscribe?.(() => {
			if (ended || hidden || !ready) return;
			if (polling) {
				wakeAgain = true;
				return;
			}
			clearTimeout(timer);
			timer = undefined;
			tick();
		});
		reads
			.read()
			.then((whole) => {
				if (ended) return;
				seen = whole.seq;
				ready = true;
				track(whole.chats);
				send(
					hubStateMessage(whole.chats, true, {
						signals: whole.signals,
						build,
						seq: whole.seq,
					}),
				);
				schedule();
			})
			.catch(failed);
	});
}
