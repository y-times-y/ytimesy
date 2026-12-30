import { z } from "zod";

/**
 * What a running turn is waiting on, when the server knows. "workspace": the
 * chat has no machine yet (the turn is making or placing one), or its machine
 * was asleep and is not usable yet (flagged only when that takes more than a
 * moment). Absent: the server knows nothing more (it never guesses).
 *
 * Pages opened before a deploy refuse a value they do not know, so a sleeping
 * machine travels as this value plus `waking`, which they ignore.
 */
export const turnPhaseSchema = z.enum(["workspace"]);

/** The same, as the page uses it: a sleeping machine is its own phase. */
export type TurnPhase = z.infer<typeof turnPhaseSchema> | "waking";

/** The phase a delivered progress names. */
export function turnPhaseOf(progress: {
	readonly phase?: z.infer<typeof turnPhaseSchema>;
	readonly waking?: boolean;
}): TurnPhase | undefined {
	return progress.phase && progress.waking ? "waking" : progress.phase;
}

export const WAKING_MACHINE_TEXT = "Waking this chat's machine…";

/** The first line of a turn, before any reply. */
export function startingTurnLabel(phase: TurnPhase | undefined): string {
	if (phase === "waking") return WAKING_MACHINE_TEXT;
	return phase === "workspace" ? "Preparing your workspace…" : "Working on it…";
}
