import { Clock } from "lucide-react";
import { useState } from "react";
import { type WakeView, wakeLine } from "#/domain/chat-wake";

export type ChatWait = Pick<WakeView, "id" | "reason" | "problem">;

const SHOWN = 2;

/** What the chat waits to be woken for, one short line each, above the composer. */
export function WakeLines({
	waits,
	onCancel,
}: {
	waits: readonly ChatWait[];
	onCancel: (id: string) => void;
}) {
	const [open, setOpen] = useState(false);
	const shown = open ? waits : waits.slice(0, SHOWN);
	const folded = waits.length - shown.length;
	return (
		<>
			{shown.map((wait) => {
				const line = wait.problem
					? `${wait.reason}: ${wait.problem}`
					: wakeLine(wait);
				return (
					<div key={wait.id} className="composer-goal" data-kind="wake">
						<Clock size={13} aria-hidden="true" />
						<span className="composer-goal-objective" title={line}>
							{line}
						</span>
						<button
							type="button"
							className="session-inline-action"
							aria-label={`Cancel waiting for ${wait.reason}`}
							onClick={() => onCancel(wait.id)}
						>
							Cancel
						</button>
					</div>
				);
			})}
			{folded > 0 ? (
				<div className="composer-goal">
					<button
						type="button"
						className="session-inline-action"
						onClick={() => setOpen(true)}
					>
						{folded} more
					</button>
				</div>
			) : null}
		</>
	);
}
