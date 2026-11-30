/** A turn's first moments: one calm line, the same however long it lasts (no timer, no escalating wording). */
export function StartingTurn(_props: { startedAt?: number }) {
	return (
		<p className="session-working session-shimmer" role="status">
			Starting…
		</p>
	);
}
