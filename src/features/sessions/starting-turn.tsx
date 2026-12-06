import { startingTurnLabel, type TurnPhase } from "#/domain/turn-phase";

/**
 * A turn's first moments: one calm line. It says what the server knows (the
 * workspace is being prepared) and otherwise the default; no timer and no
 * escalating wording, and the server render and the first client render are
 * the same text.
 */
export function StartingTurn({
	phase,
}: {
	startedAt?: number;
	phase?: TurnPhase;
}) {
	return (
		<p className="session-working session-shimmer" role="status">
			{startingTurnLabel(phase)}
		</p>
	);
}
