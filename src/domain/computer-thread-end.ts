import { z } from "zod";
import { type SessionItem, wokeItself } from "./session-item";
import { type ChatWaitingOn, chatWaitingOn } from "./sidebar-chats";
import { turnGoesUnsaid } from "./turn-finish-alerts";

const WAITS = [
	"question",
	"secret",
	"push",
	"plan",
	"paused",
	"computer",
	"failed",
] as const satisfies readonly ChatWaitingOn[];

/** How a thread that lives on a computer alone ended: finished, or what it waits on. */
export const computerThreadEnd = z.enum(["finished", ...WAITS]);
export type ComputerThreadEnd = z.infer<typeof computerThreadEnd>;

/**
 * What the computer tells the server about a thread's end, or null for
 * nothing: the rules of phoneNotice (phone-notifications.ts), kept here
 * because the server never sees such a thread.
 */
export function computerThreadEndOf(input: {
	readonly items: readonly SessionItem[];
	readonly settled: "completed" | "failed" | "cancelled";
	readonly superAgent: boolean;
	/** A message waits behind the turn and starts now. */
	readonly goesOn: boolean;
}): ComputerThreadEnd | null {
	// A stop is the person's own doing.
	if (input.settled === "cancelled") return null;
	const waitingOn = chatWaitingOn(input.items, input.settled);
	const request = input.items.findLast((item) => item.kind === "userMessage");
	if (
		turnGoesUnsaid({
			turnStatus: input.settled,
			waitingOn,
			goesOn: input.goesOn,
			superAgent: input.superAgent,
			asked: !(request?.kind === "userMessage" && wokeItself(request.sentBy)),
		})
	)
		return null;
	return waitingOn ?? "finished";
}
