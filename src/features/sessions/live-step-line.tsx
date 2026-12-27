import { useEffect, useState } from "react";
import { type LiveStep, liveStepLabel } from "#/domain/live-step";

/**
 * The working line while the agent thinks or writes a call. The seconds come
 * from the page's own clock, so the server's render and the first client
 * render are the same text. `quiet` is what stands there for the first moment.
 */
export function LiveStepLine({
	step,
	quiet,
}: {
	step: LiveStep;
	quiet?: string;
}) {
	const [now, setNow] = useState<number | null>(null);
	useEffect(() => {
		setNow(Date.now());
		const timer = window.setInterval(() => setNow(Date.now()), 1000);
		return () => window.clearInterval(timer);
	}, []);
	const label = liveStepLabel(step, now);
	return (
		<p className="session-working session-shimmer tabular-nums">
			{quiet && label === "Thinking" ? quiet : label}
		</p>
	);
}
