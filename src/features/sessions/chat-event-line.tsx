import { AlarmClock, ChevronRight, SquareTerminal } from "lucide-react";
import type { ChatEvent } from "#/domain/chat-event";
import { LazyDetails } from "./lazy-details";
import "./agent-exchange.css";

/**
 * Something that happened while nobody typed (src/domain/chat-event.ts): one
 * quiet line, "Test suite finished after 4m". Opening it shows the command,
 * how it ended and the last lines of its output.
 */
export function ChatEventLine({ event }: { event: ChatEvent }) {
	const Icon = event.kind === "wake" ? AlarmClock : SquareTerminal;
	const line = (
		<>
			<Icon size={14} strokeWidth={1.5} aria-hidden="true" />
			<span className="agent-exchange-line">{event.title}</span>
		</>
	);
	if (!event.details.length)
		return (
			<p className="chat-event" data-event={event.kind}>
				{line}
			</p>
		);
	return (
		<LazyDetails
			className="session-work agent-exchange"
			data-event={event.kind}
			data-failed={event.failed ? "true" : undefined}
		>
			<summary>
				{line}
				<ChevronRight
					size={14}
					strokeWidth={1.5}
					className="session-activity-chevron"
				/>
			</summary>
			<div className="session-work-items chat-event-body">
				{event.details.map((detail, index) => (
					// biome-ignore lint/suspicious/noArrayIndexKey: a stored notice never reorders
					<div key={index}>
						{detail.command ? <code>{detail.command}</code> : null}
						{detail.result ? <span>{detail.result}</span> : null}
						{detail.output ? <pre>{detail.output}</pre> : null}
					</div>
				))}
			</div>
		</LazyDetails>
	);
}
