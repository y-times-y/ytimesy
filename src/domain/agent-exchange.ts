/**
 * Request and reply between agents: a project's Super agents, and ordinary
 * threads (`message_thread`). One agent sends another a message; the turn it
 * starts answers in its final reply, and that reply is delivered back into
 * the sender's chat and wakes it. Nothing has to message back by hand.
 *
 * Loop protection is per exchange, not per turn: every message carries its
 * exchange id and hop number. A turn started by a message may send on (one
 * hop further) until AGENT_HOP_LIMIT; a turn started by a reply answers no
 * one. Beside that, each agent sends at most AGENT_SENDS_PER_HOUR an hour and
 * AGENT_SENDS_PER_TURN in one turn. An agent with "Ask me first" on sends only
 * in a turn the person started.
 */

/** Requests in one exchange: A asks B (1), A asks again after the reply (2), once more (3), then no further. */
export const AGENT_HOP_LIMIT = 3;
/** Messages one agent may send to other agents in an hour. */
export const AGENT_SENDS_PER_HOUR = 20;
/** Messages one turn may send. */
export const AGENT_SENDS_PER_TURN = 3;
/** Longest request quoted back in a reply. */
export const AGENT_REQUEST_QUOTE_LIMIT = 600;
/** Longest reply delivered back. */
export const AGENT_REPLY_LIMIT = 8_000;

/**
 * An exchange between threads a computer keeps: its app delivers the reply.
 * The mark stops the server from delivering it too, for a chat both hold.
 */
export const LOCAL_EXCHANGE = "here-";
export const isLocalExchange = (exchangeId: string) =>
	exchangeId.startsWith(LOCAL_EXCHANGE);

export type AgentParty = {
	readonly kind: "agent" | "thread";
	readonly title: string;
	readonly id: string;
};

const LABEL = { agent: "Super agent", thread: "thread" } as const;

const cleanTitle = (title: string) =>
	title
		.replace(/["\n\r]/g, " ")
		.replace(/ +/g, " ")
		.trim()
		.slice(0, 80);

const oneLine = (text: string, limit: number) => {
	const flat = text.replace(/\s+/g, " ").trim();
	return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat;
};

const head = (verb: "Message" | "Reply", from: AgentParty) =>
	`[${verb} from ${LABEL[from.kind]} "${cleanTitle(from.title)}" (id ${from.id})`;

/** What the receiver reads: who asked, that it is not the person, and that its final reply goes back by itself. */
export function agentRequestText(
	from: AgentParty,
	body: string,
	at: { readonly exchangeId: string; readonly hop: number },
): string {
	return `${head("Message", from)}, not the person. Exchange ${at.exchangeId}, hop ${at.hop} of ${AGENT_HOP_LIMIT}. Your final reply this turn goes back to it by itself: answer there, do not message back.]\n\n${body}`;
}

/** What the asker reads when the answer comes back: the request it answers, then the reply. */
export function agentReplyText(
	from: AgentParty,
	input: {
		readonly exchangeId: string;
		readonly hop: number;
		readonly request: string;
		readonly reply: string;
	},
): string {
	return `${head("Reply", from)} to your message, not the person. Exchange ${input.exchangeId}, hop ${input.hop} of ${AGENT_HOP_LIMIT}.]\n\nYou asked: ${oneLine(input.request, AGENT_REQUEST_QUOTE_LIMIT)}\n\n${input.reply.slice(0, AGENT_REPLY_LIMIT)}`;
}

export type AgentMessage = {
	readonly kind: "request" | "reply";
	readonly from: AgentParty;
	readonly exchangeId: string;
	readonly hop: number;
	readonly body: string;
	/** For a reply: the request it answers (one line). */
	readonly request: string | null;
};

const ENVELOPE =
	/^\[(Message|Reply) from (Super agent|thread) "([^"]*)" \(id ([^)]+)\)[^\]]*?Exchange ([\w-]+), hop (\d+) of \d+\.[^\]]*\]\n\n/;

/** A request or reply between agents, split; null for anything else (the person's words, an older peer message). */
export function parseAgentMessage(text: string): AgentMessage | null {
	const match = ENVELOPE.exec(text);
	if (!match) return null;
	const [whole, verb, label, title, id, exchangeId, hop] = match;
	const rest = text.slice(whole.length);
	const kind = verb === "Reply" ? "reply" : "request";
	let body = rest;
	let request: string | null = null;
	if (kind === "reply" && rest.startsWith("You asked: ")) {
		const split = rest.indexOf("\n\n");
		request = (split < 0 ? rest : rest.slice(0, split)).slice(11);
		body = split < 0 ? "" : rest.slice(split + 2);
	}
	return {
		kind,
		from: {
			kind: label === "Super agent" ? "agent" : "thread",
			title: title as string,
			id: id as string,
		},
		exchangeId: exchangeId as string,
		hop: Number(hop),
		body,
		request,
	};
}

type Item = { readonly kind: string; readonly text?: string };

/** The exchange the current turn belongs to: from the last message sent into the chat. Null for the person's own turn. */
export function exchangeOfTurn(
	items: readonly Item[],
): Pick<AgentMessage, "kind" | "exchangeId" | "hop"> | null {
	for (let i = items.length - 1; i >= 0; i--) {
		const item = items[i];
		if (item?.kind !== "userMessage") continue;
		const parsed = parseAgentMessage(item.text ?? "");
		return parsed
			? { kind: parsed.kind, exchangeId: parsed.exchangeId, hop: parsed.hop }
			: null;
	}
	return null;
}

export type AgentSendDecision =
	| {
			readonly ok: true;
			readonly hop: number;
			/** The exchange to continue; null: open a new one. */
			readonly exchangeId: string | null;
	  }
	| { readonly ok: false; readonly reason: string };

/** Whether this turn may send one more message to another agent, and at which hop. */
export function decideAgentSend(input: {
	readonly exchange: Pick<AgentMessage, "kind" | "exchangeId" | "hop"> | null;
	readonly askFirst: boolean;
	/** The turn was started by a wake (the crew's, a schedule's), not by a message. */
	readonly startedByWake?: boolean;
	readonly sentThisTurn: number;
	readonly sentLastHour: number;
}): AgentSendDecision {
	if (input.askFirst && (input.exchange || input.startedByWake))
		return {
			ok: false,
			reason:
				'Not sent: "Ask me first" is on for this agent, so it messages other agents only when the person asks. Tell the person what you would send.',
		};
	if (input.sentThisTurn >= AGENT_SENDS_PER_TURN)
		return {
			ok: false,
			reason: `Not sent: at most ${AGENT_SENDS_PER_TURN} messages to other agents per turn.`,
		};
	if (input.sentLastHour >= AGENT_SENDS_PER_HOUR)
		return {
			ok: false,
			reason: `Not sent: at most ${AGENT_SENDS_PER_HOUR} messages to other agents an hour. Tell the person instead.`,
		};
	const hop = (input.exchange?.hop ?? 0) + 1;
	if (hop > AGENT_HOP_LIMIT)
		return {
			ok: false,
			reason: `Not sent: this exchange already went ${AGENT_HOP_LIMIT} hops between agents. Answer from what you have, or tell the person.`,
		};
	return { ok: true, hop, exchangeId: input.exchange?.exchangeId ?? null };
}

export type ReplyDelivery = {
	/** The asker's chat. */
	readonly to: string;
	readonly toKind: AgentParty["kind"];
	readonly exchangeId: string;
	readonly hop: number;
	readonly request: string;
	readonly reply: string;
};

/**
 * What a settled turn sends back: its final reply, to the agent whose
 * request started it. Null for a turn the person or a reply started.
 */
export function replyToDeliver(items: readonly Item[]): ReplyDelivery | null {
	let last = "";
	for (let i = items.length - 1; i >= 0; i--) {
		const item = items[i];
		if (item?.kind === "agentMessage" && !last && item.text?.trim())
			last = item.text.trim();
		if (item?.kind !== "userMessage") continue;
		const parsed = parseAgentMessage(item.text ?? "");
		if (parsed?.kind !== "request") return null;
		return {
			to: parsed.from.id,
			toKind: parsed.from.kind,
			exchangeId: parsed.exchangeId,
			hop: parsed.hop,
			request: parsed.body,
			reply: last || "(It finished with no answer.)",
		};
	}
	return null;
}
