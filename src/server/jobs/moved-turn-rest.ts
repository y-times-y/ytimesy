import { withCommandLeftBehind } from "#/domain/background-command";
import type {
	DeviceMoveAnswer,
	DeviceMoveRequest,
} from "#/domain/turn-box-protocol";
import type { MoveHistorySource } from "./device-move-to-cloud";

/**
 * The end of a turn that moved its own chat to the cloud: the move's result
 * and the closing message are written on this computer after the chat already
 * left. They are kept as unsent with the chat (the store's note `movedRest`)
 * and sent once the turn has ended: at once, on the runner's timer after a
 * sleep or a lost network, and at the next launch after a quit (where the
 * store has settled the cut-off turn). Only that turn of that chat; the
 * server puts it in its place and a repeat changes nothing.
 */

/** Items and bytes one request carries at most. */
const REST_ITEMS = 100;
const REST_BYTES = 1_500_000;

function* pieces(items: readonly Record<string, unknown>[]) {
	let piece: Record<string, unknown>[] = [];
	let bytes = 0;
	for (const item of items) {
		const size = JSON.stringify(item).length;
		if (
			piece.length >= REST_ITEMS ||
			(piece.length && bytes + size > REST_BYTES)
		) {
			yield piece;
			piece = [];
			bytes = 0;
		}
		piece.push(item);
		bytes += size;
	}
	if (piece.length) yield piece;
}

export function createMovedTurnRest(input: {
	readonly history: Pick<MoveHistorySource, "unsentRest" | "restSent">;
	readonly move: (request: DeviceMoveRequest) => Promise<DeviceMoveAnswer>;
}) {
	let sending: Promise<void> | null = null;
	let again = false;
	async function sendOne(rest: {
		chatId: string;
		after: string | null;
		items: readonly unknown[];
	}) {
		let after = rest.after;
		for (const items of pieces(
			(rest.items as readonly Record<string, unknown>[]).map((item) =>
				withCommandLeftBehind(item, Date.now()),
			),
		)) {
			const answer = await input.move({
				op: "finish",
				chatId: rest.chatId,
				after,
				items,
			});
			if (!answer.ok) {
				// The chat, or the place this belongs, is gone from the cloud: nothing to add to.
				if (answer.code === "not-found") break;
				return;
			}
			after = String(items.at(-1)?.id);
		}
		input.history.restSent?.(rest.chatId);
	}
	/** Sends what waits; never throws (what could not go stays unsent). */
	return function send(): Promise<void> {
		again = true;
		sending ??= (async () => {
			while (again) {
				again = false;
				for (const rest of input.history.unsentRest?.() ?? [])
					await sendOne(rest).catch(() => undefined);
			}
		})().finally(() => {
			sending = null;
		});
		return sending;
	};
}
