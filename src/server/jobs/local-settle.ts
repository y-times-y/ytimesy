import { randomUUID } from "node:crypto";
import type { OutboxEntry } from "../../domain/local-outgoing";
import type { SessionItem } from "../../domain/session-item";
import { type LocalOutbox, registrationOf } from "./local-send";
import type { DeviceEdgeClient } from "./turn-box-client";

/**
 * A turn the app was killed in is settled on the computer at the next launch
 * (the store marks it interrupted), and the server's side of it is settled
 * here: the server still holds it as running under a lease nobody renews. The
 * app registers the same turn id again (the server answers an existing running
 * turn with its grant, exactly as a repeated registration), then finalizes it
 * as cancelled, which is how a turn the person stopped ends: the chat is idle
 * on every device and the usage rules see a stop, not a failure.
 *
 * The intent is kept in the sealed outbox (`interrupted`), so a server that
 * cannot be reached, or a second crash, never loses it.
 */

/** What settling needs from the edge client. */
export type SettleClient = Pick<DeviceEdgeClient, "startSend"> & {
	startedSession(turn: never): {
		grantArrived(grant: string, contentHome?: "device"): void;
		history(): Promise<{
			readonly items: readonly SessionItem[];
			readonly messages: readonly unknown[];
		}>;
		finalize(
			state: "cancelled",
			items: readonly SessionItem[],
			messages?: readonly never[],
		): Promise<unknown>;
	};
};

/**
 * Keeps an interrupted turn for settling. A send the server never answered
 * stays in the outbox with its text, marked: the outbox registers it first.
 * Any other turn was registered (it had its grant): its entry only names it
 * (the server answers a repeated registration with its grant, so no message
 * is needed; the text is a placeholder the server never reads for a turn it
 * holds).
 */
export function keepForSettling(
	outbox: LocalOutbox,
	turn: { readonly chatId: string; readonly turnId: string },
	options: { readonly contentFree?: boolean },
) {
	const existing = outbox
		.outboxList()
		.find((entry) => entry.turnId === turn.turnId);
	if (existing) {
		outbox.outboxPut({ ...existing, interrupted: true });
		return;
	}
	outbox.outboxPut({
		chatId: turn.chatId,
		turnId: turn.turnId,
		leaseId: randomUUID(),
		messageId: randomUUID(),
		startedAt: Date.now(),
		text: "-",
		modelId: "interrupted",
		interrupted: true,
		registered: true,
		...(options.contentFree ? { contentFree: true } : {}),
	});
}

const failedWith = (error: unknown, status: number) =>
	error instanceof Error && error.message.includes(`(${status})`);

/**
 * One pass: every kept interrupted turn that this process does not run
 * (`live`) and the server already holds is finalized as cancelled. A server
 * that no longer runs the turn (finished, requeued, gone) drops the entry
 * (nothing to settle); an unreachable one leaves it for the next pass.
 */
export async function settleInterrupted(deps: {
	readonly client: SettleClient;
	readonly outbox: LocalOutbox;
	readonly live?: ReadonlySet<string>;
}) {
	let settled = 0;
	let dropped = 0;
	let waiting = 0;
	for (const entry of deps.outbox.outboxList()) {
		if (!entry.interrupted || !entry.registered) continue;
		if (deps.live?.has(entry.turnId)) continue;
		try {
			const outcome = await settleOne(deps.client, entry);
			if (outcome === "gone") dropped++;
			else settled++;
			deps.outbox.outboxRemove(entry.turnId);
		} catch {
			waiting++;
		}
	}
	return { settled, dropped, waiting };
}

async function settleOne(
	client: SettleClient,
	entry: OutboxEntry,
): Promise<"settled" | "gone"> {
	// Content-free first when the app runs that way: nothing but the state
	// leaves the computer. A chat stored in the account refuses it (400) and is
	// finalized with the items the server already holds.
	let free = entry.contentFree === true;
	for (;;) {
		const answer = await client.startSend(registrationOf(entry, free));
		if (!answer.ok) {
			if (answer.code === "account-chat" && free) {
				free = false;
				continue;
			}
			return "gone";
		}
		const session = client.startedSession(answer.turn as never);
		session.grantArrived(answer.grant, free ? answer.contentHome : undefined);
		try {
			if (free) await session.finalize("cancelled", []);
			else {
				const saved = await session.history();
				await session.finalize("cancelled", saved.items);
			}
			return "settled";
		} catch (error) {
			// The lease moved (409): the server has handed the turn on or ended it.
			if (failedWith(error, 409)) return "gone";
			if (free && failedWith(error, 400)) {
				free = false;
				continue;
			}
			throw error;
		}
	}
}
