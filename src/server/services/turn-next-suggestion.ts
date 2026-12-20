/**
 * A finished turn's next message suggestion, made beside the turn: the request
 * starts once the answer is final, the turn never waits for it, and its answer
 * is saved after the turn has settled.
 */
import type { ApiTokenUsage } from "#/domain/api-token-usage";
import type { SessionItem, UserMessageItem } from "#/domain/session-item";
import { runAfterTurn } from "../adapters/after-turn";

/** A suggestion slower than this is no longer what the person is waiting for. */
export const NEXT_SUGGESTION_BOUND_MS = 20_000;

export function startNextSuggestion(input: {
	/** Must not throw synchronously; a rejection means no suggestion. */
	readonly request: (signal: AbortSignal) => Promise<{
		readonly text: string | null;
		readonly usage: ApiTokenUsage | null;
	}>;
	readonly deliver: (answer: {
		readonly item: UserMessageItem;
		readonly text: string | null;
		readonly usage: ApiTokenUsage | null;
	}) => Promise<unknown>;
	/** A box keeps its connection to the edge open until the request answered. */
	readonly hold?: ((request: Promise<unknown>) => void) | undefined;
}) {
	let settle: (
		turn: { items: readonly SessionItem[]; completed: boolean } | null,
	) => void = () => {};
	const settled = new Promise<{
		items: readonly SessionItem[];
		completed: boolean;
	} | null>((resolve) => {
		settle = resolve;
	});
	runAfterTurn(async () => {
		const bound = AbortSignal.timeout(NEXT_SUGGESTION_BOUND_MS);
		const request = input.request(bound);
		// The turn's answer must not depend on it.
		const answered = Promise.race([
			request,
			new Promise<never>((_resolve, reject) =>
				bound.addEventListener("abort", () => reject(bound.reason), {
					once: true,
				}),
			),
		]).catch(() => null);
		input.hold?.(answered);
		const answer = await answered;
		const turn = await settled;
		if (!answer || !turn) return;
		const item = [...turn.items]
			.reverse()
			.find(
				(entry): entry is UserMessageItem =>
					entry.kind === "userMessage" && !entry.queued,
			);
		if (!item) return;
		// A turn that did not complete suggests nothing; its tokens still count.
		await input.deliver({
			item,
			text: turn.completed ? answer.text : null,
			usage: answer.usage,
		});
	});
	/** Call once, when the turn has settled (or will not). */
	return (turn: Parameters<typeof settle>[0]) => settle(turn);
}
