import {
	AlarmClock,
	ChevronRight,
	CircleCheck,
	CircleSlash,
	CircleStop,
	CircleX,
} from "lucide-react";
import type { ChatEvent, EndedCommand } from "#/domain/chat-event";
import { LazyDetails } from "./lazy-details";
import "./chat-event.css";

const OUTCOMES = {
	finished: { icon: CircleCheck, label: "Finished" },
	failed: { icon: CircleX, label: "Failed" },
	stopped: { icon: CircleStop, label: "Stopped" },
	interrupted: { icon: CircleSlash, label: "Interrupted" },
} as const;

/** The last thing a failed command printed: most often why it failed. */
const lastLine = (output: string | undefined) =>
	output
		?.split("\n")
		.filter((line) => line.trim())
		.at(-1)
		?.trim();

/**
 * A background command that ended: a card like a finished helper's, whose
 * mark and colour say at a glance how it went. A failure shows its last line;
 * opening the card shows the command and its output.
 */
function EndedCommandCard({ ended }: { ended: EndedCommand }) {
	const { icon: Icon, label } = OUTCOMES[ended.outcome];
	const why = ended.outcome === "failed" ? lastLine(ended.output) : undefined;
	return (
		<LazyDetails
			className="helper-card chat-event-card"
			data-event="command"
			data-outcome={ended.outcome}
		>
			<summary>
				<span className="helper-card-head">
					<Icon
						className="chat-event-mark"
						size={16}
						strokeWidth={2}
						aria-hidden="true"
					/>
					<span className="helper-card-name">{ended.name}</span>
					<span className="chat-event-outcome">{label}</span>
					<code className="helper-card-task">{ended.command}</code>
					<span className="helper-card-time">{ended.took}</span>
					<ChevronRight
						size={14}
						strokeWidth={1.5}
						className="session-activity-chevron"
						aria-hidden="true"
					/>
				</span>
				{why ? <span className="helper-card-line">{why}</span> : null}
			</summary>
			<div className="chat-event-body">
				<pre>{ended.command}</pre>
				{ended.output ? <pre>{ended.output}</pre> : null}
				<span>
					{ended.output ? ended.result : `${ended.result}, no output`}
				</span>
			</div>
		</LazyDetails>
	);
}

/** Something that happened while nobody typed (src/domain/chat-event.ts). */
export function ChatEventLine({ event }: { event: ChatEvent }) {
	if (event.kind === "command")
		return (
			<div className="chat-events">
				{event.commands.map((ended, index) => (
					// biome-ignore lint/suspicious/noArrayIndexKey: a stored notice never reorders
					<EndedCommandCard key={index} ended={ended} />
				))}
			</div>
		);
	return (
		<p className="helper-line chat-event" data-event="wake" title={event.text}>
			<AlarmClock size={14} strokeWidth={1.5} aria-hidden="true" />
			<span className="helper-line-text">{event.title}</span>
		</p>
	);
}
