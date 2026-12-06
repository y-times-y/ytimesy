import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "#/components/ui/popover";
import type { CodexUsage } from "#/domain/codex-usage";

const tokens = new Intl.NumberFormat("en", {
	notation: "compact",
	maximumFractionDigits: 1,
});

export function ContextUsage({
	context,
	compacting = false,
	selectedCapacity,
	modelChanged = false,
	estimated = false,
	empty = false,
}: {
	context?: CodexUsage["context"];
	compacting?: boolean;
	selectedCapacity?: number;
	modelChanged?: boolean;
	/** Counted by us from what is sent, not reported by the runner. */
	estimated?: boolean;
	/** A chat with nothing sent yet: the only time there is no reading. */
	empty?: boolean;
}) {
	const capacity =
		selectedCapacity ??
		(modelChanged ? undefined : context?.modelContextWindow);
	const used = context?.last.totalTokens;
	const percent =
		capacity && used !== undefined
			? Math.min(100, (used / capacity) * 100)
			: null;
	if (percent === null && !compacting && !modelChanged && !empty) return null;
	return (
		<Popover>
			<PopoverTrigger
				className="context-usage-trigger"
				data-compacting={compacting}
				aria-label={
					compacting
						? "Compacting context…"
						: percent === null
							? "Nothing sent yet"
							: `Context: ${estimated ? "about " : ""}${Math.round(percent)}% used`
				}
			>
				<svg
					className={compacting ? "context-compacting-ring" : undefined}
					data-unknown={percent === null && !compacting && !modelChanged}
					width="19"
					height="19"
					viewBox="0 0 24 24"
					aria-hidden="true"
				>
					<circle
						cx="12"
						cy="12"
						r="9"
						fill="none"
						stroke="currentColor"
						strokeOpacity="0.2"
						strokeWidth="2"
						strokeDasharray={
							percent === null && !compacting && !modelChanged
								? "3 3"
								: undefined
						}
					/>
					{percent !== null ? (
						<circle
							cx="12"
							cy="12"
							r="9"
							fill="none"
							stroke="currentColor"
							strokeWidth="2"
							pathLength="100"
							strokeDasharray={`${percent} 100`}
							transform="rotate(-90 12 12)"
						/>
					) : null}
				</svg>
				{compacting ? <span role="status">Compacting context…</span> : null}
			</PopoverTrigger>
			<PopoverContent
				side="top"
				align="end"
				collisionPadding={12}
				className="context-usage-popover"
			>
				<div className="context-usage-title">
					{compacting ? "Compacting context…" : "Context window:"}
				</div>
				{percent === null && !compacting && !modelChanged ? (
					<p>Nothing sent yet</p>
				) : null}
				{modelChanged ? (
					<p>
						{capacity
							? "Estimated from the last measured conversation. The selected model will report its actual token usage on the next turn."
							: "Context capacity is unavailable for the selected model until its next turn."}
					</p>
				) : null}
				{percent !== null && capacity && used !== undefined ? (
					<>
						<div className="context-usage-percent">
							{modelChanged || estimated ? "About " : ""}
							{Math.round(percent)}% full
						</div>
						<div className="context-usage-tokens">
							{estimated
								? `about ${tokens.format(used)} tokens of ${tokens.format(capacity)} (estimated)`
								: `${tokens.format(used)} of ${tokens.format(capacity)} tokens`}
						</div>
					</>
				) : null}
			</PopoverContent>
		</Popover>
	);
}
