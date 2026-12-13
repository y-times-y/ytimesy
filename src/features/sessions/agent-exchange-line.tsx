import { ArrowLeftRight, ChevronRight } from "lucide-react";
import type { AgentMessage } from "#/domain/agent-exchange";
import { LazyDetails } from "./lazy-details";
import "./agent-exchange.css";

const clip = (text: string, limit = 80) => {
	const flat = text.replace(/\s+/g, " ").trim();
	return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat;
};

/**
 * One exchange between agents (src/domain/agent-exchange.ts) as a single
 * folded line in the chat: "Scout asked …" in the chat that was asked,
 * "Scout answered …" in the chat that asked. Opening it shows the whole
 * exchange: the request, and for an answer the reply under it.
 */
export function AgentExchangeLine({ message }: { message: AgentMessage }) {
	const who = message.from.title || "Another agent";
	const reply = message.kind === "reply";
	return (
		<LazyDetails
			className="session-work agent-exchange"
			data-role="user"
			data-exchange={message.kind}
			data-exchange-id={message.exchangeId}
			data-exchange-from={message.from.id}
		>
			<summary title={`Exchange ${message.exchangeId}, hop ${message.hop}`}>
				<ArrowLeftRight size={14} strokeWidth={1.5} aria-hidden="true" />
				<span className="agent-exchange-line">
					{reply ? `${who} answered: ` : `${who} asked: `}
					{clip(message.body || "(no answer)")}
				</span>
				<ChevronRight
					size={14}
					strokeWidth={1.5}
					className="session-activity-chevron"
				/>
			</summary>
			<div className="session-work-items agent-exchange-body">
				{reply && message.request ? (
					<p>
						<span className="agent-exchange-label">You asked</span>
						{message.request}
					</p>
				) : null}
				<p>
					<span className="agent-exchange-label">
						{reply ? `${who} answered` : `${who} asked`}
					</span>
					{message.body}
				</p>
			</div>
		</LazyDetails>
	);
}
