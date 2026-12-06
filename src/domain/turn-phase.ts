import { z } from "zod";

/**
 * What a running turn is waiting on, when the server knows. "workspace": the
 * chat has no machine yet, so the turn is making or placing one. Absent: the
 * server knows nothing more (it never guesses a phase, so a machine that is
 * only waking shows the default line).
 */
export const turnPhaseSchema = z.enum(["workspace"]);
export type TurnPhase = z.infer<typeof turnPhaseSchema>;

/** The first line of a turn, before any reply. */
export function startingTurnLabel(phase: TurnPhase | undefined): string {
	return phase === "workspace"
		? "Preparing your workspace…"
		: "Reading your message…";
}
