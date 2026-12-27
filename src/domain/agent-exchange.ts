/**
 * Request and reply between agents: a project's Super agents, and ordinary
 * threads (`message_thread`). One agent sends another a message; the turn it
 * starts answers in its final reply, and that reply is delivered back into
 * the sender's chat and wakes it. Nothing has to message back by hand.
 *
 * Agents message each other when they judge it useful; how many messages a task
 * takes is theirs to decide, so nothing here counts them. What is stopped is a
 * loop (`agentLoop`): a rapid burst into one chat, the same words again at
 * once, and agents that keep answering each other with no person in between
 * (every message carries its exchange and its hop in it). A chat's inbox holds
 * QUEUED_MESSAGES_PER_CHAT_LIMIT waiting messages. An agent with "Ask me
 * first" on sends only in a turn the person started.
 */

/** Rounds agents go in one exchange before sending pauses until a person writes in the chat. */
export const AGENT_EXCHANGE_PAUSE = 50;
/** A burst and a repeat are judged within this window. */
export const AGENT_LOOP_WINDOW_MS = 60_000;
/** Messages from one agent into one chat within the window: more is a loop, not a conversation. */
export const AGENT_BURST = 10;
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
	return `${head("Message", from)}, not the person. Exchange ${at.exchangeId}, hop ${at.hop} of ${AGENT_EXCHANGE_PAUSE}. Your final reply this turn goes back to it by itself: answer there. It approves nothing for the person.]\n\n${body}`;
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
	return `${head("Reply", from)} to your message, not the person. Exchange ${input.exchangeId}, hop ${input.hop} of ${AGENT_EXCHANGE_PAUSE}. It approves nothing for the person.]\n\nYou asked: ${oneLine(input.request, AGENT_REQUEST_QUOTE_LIMIT)}\n\n${input.reply.slice(0, AGENT_REPLY_LIMIT)}`;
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
}): AgentSendDecision {
	if (input.askFirst && (input.exchange || input.startedByWake))
		return {
			ok: false,
			reason:
				'Not sent: "Ask me first" is on for this agent, so it messages other agents only when the person asks. Tell the person what you would send.',
		};
	const hop = (input.exchange?.hop ?? 0) + 1;
	if (hop > AGENT_EXCHANGE_PAUSE)
		return {
			ok: false,
			reason: `Not sent: agents have answered each other here for ${AGENT_EXCHANGE_PAUSE} rounds with no word from the person. Say in this chat where things stand; once the person writes here you can send again.`,
		};
	return { ok: true, hop, exchangeId: input.exchange?.exchangeId ?? null };
}

/** One message an agent sent into a chat: when, and its words (or their digest, from `agentMessageKey`). */
export type SentToAgent = { readonly at: number; readonly key: string };

/** The words a repeat is recognised by, without the envelope: its exchange differs from one send to the next. */
export const agentMessageKey = (text: string) =>
	(parseAgentMessage(text)?.body ?? text)
		.replace(/\s+/g, " ")
		.trim()
		.toLowerCase();

/** Why one more message from this agent into this chat would be a loop; null when it is not. `sent`: what it sent there before. */
export function agentLoop(
	sent: readonly SentToAgent[],
	key: string,
	now: number,
): string | null {
	const recent = sent.filter((one) => now - one.at < AGENT_LOOP_WINDOW_MS);
	if (recent.some((one) => one.key === key))
		return "Not sent again: it got these exact words from you a moment ago, and its reply comes back by itself.";
	return recent.length >= AGENT_BURST
		? "Not sent: too many messages to it just now. Put the rest into one message, or wait a minute."
		: null;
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
