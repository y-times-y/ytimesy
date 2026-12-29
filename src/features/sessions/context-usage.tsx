import { useState } from "react";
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

const PARTS = [
	["instructions", "Instructions and tools"],
	["messages", "Messages"],
	["work", "Commands and files"],
] as const;
/** This close to the line, the next steps will compact. */
const NEAR = 0.9;

export function ContextUsage({
	context,
	compacting = false,
	selectedCapacity,
	modelChanged = false,
	onCompact,
}: {
	context?: CodexUsage["context"];
	compacting?: boolean;
	selectedCapacity?: number;
	modelChanged?: boolean;
	/** Compacts now; absent while that is not possible. */
	onCompact?: () => void;
}) {
	const [open, setOpen] = useState(false);
	const capacity =
		selectedCapacity ??
		(modelChanged ? undefined : context?.modelContextWindow);
	const used = context?.last.totalTokens;
	const percent =
		capacity && used !== undefined
			? Math.min(100, (used / capacity) * 100)
			: null;
	// The line belongs to the model that was measured, not to one only picked.
	const compactAt =
		!modelChanged && capacity && capacity === context?.modelContextWindow
			? context.compactAtTokens
			: undefined;
	const near =
		compactAt !== undefined && used !== undefined && used >= compactAt * NEAR;
	// Every context holds instructions: a split without them is a miscount an
	// older app wrote down (a chat's pictures read as text), so only the total shows.
	const parts = context?.parts?.instructions ? context.parts : undefined;
	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger
				className="context-usage-trigger"
				data-compacting={compacting}
				data-near={near && !compacting}
				aria-label={
					compacting
						? "Compacting context…"
						: percent === null
							? "No usage reported yet"
							: `Context: ${Math.round(percent)}% used`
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
				<div className="context-usage-head">
					<strong>
						{compacting
							? "Compacting context…"
							: percent === null
								? "Context"
								: `Context ${modelChanged ? "about " : ""}${Math.round(percent)}% full`}
					</strong>
					{percent !== null && capacity && used !== undefined ? (
						<span>
							{tokens.format(used)} of {tokens.format(capacity)} tokens
						</span>
					) : null}
				</div>
				{percent === null && !compacting && !modelChanged ? (
					<p>No usage reported yet</p>
				) : null}
				{percent !== null && capacity && used !== undefined ? (
					<div
						className="context-usage-meter"
						data-line={compactAt !== undefined}
					>
						<div className="context-usage-bar" aria-hidden="true">
							{parts ? (
								PARTS.map(([id]) => (
									<i
										key={id}
										data-part={id}
										style={{ width: `${(parts[id] / capacity) * 100}%` }}
									/>
								))
							) : (
								<i data-part="messages" style={{ width: `${percent}%` }} />
							)}
							<i data-part="free" />
						</div>
						{compactAt !== undefined ? (
							<>
								<span
									className="context-usage-mark"
									style={{ left: `${(compactAt / capacity) * 100}%` }}
								/>
								<span
									className="context-usage-mark-label"
									// Shifted by its own share, so it ends inside the card.
									style={{
										left: `${(compactAt / capacity) * 100}%`,
										transform: `translateX(-${(compactAt / capacity) * 100}%)`,
									}}
								>
									Compacts here
								</span>
							</>
						) : null}
					</div>
				) : null}
				{parts && percent !== null && capacity && used !== undefined ? (
					<ul className="context-usage-parts">
						{PARTS.map(([id, label]) => (
							<li key={id} data-part={id}>
								{label}
								<span>about {tokens.format(parts[id])}</span>
							</li>
						))}
						<li data-part="free">
							Free
							<span>{tokens.format(Math.max(0, capacity - used))}</span>
						</li>
					</ul>
				) : null}
				{modelChanged ? (
					<p>
						{capacity
							? "An estimate until the new model's next turn."
							: "Context capacity is unavailable for the selected model until its next turn."}
					</p>
				) : null}
				{onCompact && !compacting && percent !== null ? (
					<div className="context-usage-actions">
						<button
							type="button"
							data-near={near}
							onClick={() => {
								setOpen(false);
								onCompact();
							}}
						>
							Compact now
						</button>
						{near ? <span>Compacts itself soon</span> : null}
					</div>
				) : null}
			</PopoverContent>
		</Popover>
	);
}
