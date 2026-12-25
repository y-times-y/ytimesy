import { parseLocalRouteId } from "./local-route";
import type { ComposerSendBlock } from "./send-blocked";

/** How long an Enter waits: two reads of the computers list (use-computers.ts). */
export const HELD_ENTER_MS = 60_000;

/** An Enter that met a block which may clear by itself, and what it was for. */
export type HeldEnter = {
	readonly text: string;
	readonly modelId: string;
	/** The box it was pressed in (the composer's draft key). */
	readonly box: string;
	readonly at: number;
};

/**
 * Whether a refused Enter may be waited for: a computer's model missing from
 * one read of the computers list is back in the next. Its line then went by
 * itself and the message stayed in the box, looking ready and never sent.
 * Every other block needs the person.
 */
export function enterMayWait(
	block: ComposerSendBlock | null,
	modelId: string,
): boolean {
	return (
		(block?.kind === "model_unavailable" || block?.kind === "no_model") &&
		parseLocalRouteId(modelId) !== null
	);
}

/**
 * What becomes of a waiting Enter now. It is dropped once the person did
 * anything else (edited the text, chose a model, opened another chat) or
 * after HELD_ENTER_MS: a message never goes by itself long after its Enter.
 */
export function heldEnterStep(
	held: HeldEnter,
	now: {
		readonly text: string;
		readonly modelId: string;
		readonly box: string;
		readonly at: number;
		readonly blocked: boolean;
	},
): "wait" | "send" | "drop" {
	if (
		held.text !== now.text ||
		held.modelId !== now.modelId ||
		held.box !== now.box ||
		now.at - held.at > HELD_ENTER_MS
	)
		return "drop";
	return now.blocked ? "wait" : "send";
}
