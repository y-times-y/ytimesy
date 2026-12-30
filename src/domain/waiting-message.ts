import { parseAgentMessage } from "./agent-exchange";
import { parseSteering } from "./agent-steering";
import type { MessageSender, UserMessageItem } from "./session-item";
import { parsePeerMessage } from "./thread-peer";

/** Who wrote a message into a chat, when it was not the person. */
export const MESSAGE_SENDERS: Partial<Record<MessageSender, string>> = {
	"super-agent": "Super agent",
	helper: "Helper",
	lead: "Main",
	wake: "ytimesy",
	app: "ytimesy",
};

/**
 * A waiting message as its row shows it: who sent it (null: the person) and
 * its words, without the lines an agent's message carries for the agent that
 * reads it. Only the person's own words are theirs to edit.
 */
export function waitingWords(item: Pick<UserMessageItem, "text" | "sentBy">): {
	readonly from: string | null;
	readonly text: string;
} {
	const exchange = parseAgentMessage(item.text);
	if (exchange)
		return {
			from: exchange.from.title || "Another agent",
			text: exchange.body || "(no answer)",
		};
	const peer = parsePeerMessage(item.text);
	if (peer) return { from: peer.from, text: peer.body };
	const steering = parseSteering(item.text);
	if (steering)
		return {
			from: steering.from === "user" ? null : "Main",
			text: steering.text,
		};
	return {
		from: (item.sentBy && MESSAGE_SENDERS[item.sentBy]) ?? null,
		text: item.text,
	};
}
