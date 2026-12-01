import {
	type ConversationSnapshot,
	type ConversationUpdate,
	isConversationDelta,
} from "#/domain/conversation-delivery";
import {
	LIVE_SOCKET_CLOSE,
	LIVE_SOCKET_PING,
	LIVE_SOCKET_PONG,
	liveProgressMessage,
} from "#/domain/live-progress-socket";
import type { ClientSocket } from "./client-socket";

/** Most viewers one chat serves in one Worker isolate. */
export const MAX_LIVE_VIEWERS = 16;
/** How long a socket's authorization holds; the browser reconnects after it. */
export const LIVE_AUTHORIZATION_MS = 60_000;
/** Poll cadence while a turn runs, and while the chat is idle. */
export const LIVE_POLL_RUNNING_MS = 1_500;
export const LIVE_POLL_IDLE_MS = 10_000;

export type LiveViewerReads = {
	/** The chat's delivery revision and turn status (one tiny row); null: gone. */
	state(): Promise<{ revision: string; turnStatus: string } | null>;
	/** The chat's full snapshot. */
	snapshot(): Promise<ConversationSnapshot | null>;
	/** What changed since the viewer's items revision (a snapshot if unusable). */
	updateSince(itemsRev: string): Promise<ConversationUpdate | null>;
};

/**
 * One browser's live socket, served from Postgres: the first snapshot now,
 * then a poll (fast while a turn runs, slow while idle) that sends a delta
 * when the chat's revision moved, or a full snapshot when the viewer's base
 * does not match. Closes with 4002 when the authorization window ends, 4410
 * when the chat is gone, 1011 when a read failed (the browser reconnects with
 * a full snapshot). Resolves once the socket is closed and the timer cleared.
 */
export function runLiveViewer(
	socket: ClientSocket,
	initial: ConversationSnapshot,
	reads: LiveViewerReads,
): Promise<void> {
	return new Promise<void>((finished) => {
		const authorizedUntil = Date.now() + LIVE_AUTHORIZATION_MS;
		let revision = BigInt(initial.revision);
		let itemsRev = initial.window?.itemsRev ?? null;
		let running = initial.progress.turnStatus === "running";
		let ended = false;
		let timer: ReturnType<typeof setTimeout> | undefined;

		const end = (code?: number, reason?: string) => {
			if (ended) return;
			ended = true;
			clearTimeout(timer);
			if (code !== undefined) socket.close(code, reason);
			finished();
		};
		const send = (text: string) => {
			if (socket.open) socket.send(text);
		};
		const adopt = (snapshot: ConversationSnapshot) => {
			revision = BigInt(snapshot.revision);
			itemsRev = snapshot.window?.itemsRev ?? null;
			running = snapshot.progress.turnStatus === "running";
			send(liveProgressMessage(snapshot));
		};

		const poll = async () => {
			const state = await reads.state();
			if (ended) return;
			if (!state) return end(LIVE_SOCKET_CLOSE.gone, "deleted");
			running = state.turnStatus === "running";
			if (BigInt(state.revision) <= revision) return;
			const update = itemsRev
				? await reads.updateSince(itemsRev)
				: await reads.snapshot();
			if (ended) return;
			if (!update) return end(LIVE_SOCKET_CLOSE.gone, "deleted");
			if (BigInt(update.revision) <= revision) return;
			if (!isConversationDelta(update)) return adopt(update);
			if (update.baseItemsRev !== itemsRev) {
				// The delta is against another copy than this viewer holds.
				const full = await reads.snapshot();
				if (ended) return;
				if (!full) return end(LIVE_SOCKET_CLOSE.gone, "deleted");
				return adopt(full);
			}
			revision = BigInt(update.revision);
			itemsRev = update.window.itemsRev;
			running = update.turnStatus === "running";
			send(JSON.stringify({ revision: update.revision, delta: update }));
		};
		const tick = () => {
			timer = undefined;
			if (ended) return;
			if (Date.now() >= authorizedUntil)
				return end(LIVE_SOCKET_CLOSE.reauthorize, "reauthorize");
			poll().then(
				() => schedule(),
				() => end(1011, "unavailable"),
			);
		};
		const schedule = () => {
			if (ended) return;
			timer = setTimeout(
				tick,
				running ? LIVE_POLL_RUNNING_MS : LIVE_POLL_IDLE_MS,
			);
		};

		socket.onMessage((data) => {
			if (data === LIVE_SOCKET_PING) send(LIVE_SOCKET_PONG);
		});
		socket.onClose(() => end());
		send(liveProgressMessage(initial));
		schedule();
	});
}
