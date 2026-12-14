/**
 * Request and reply between the Super agents of a project of this computer
 * (src/domain/agent-exchange.ts), with nothing leaving the computer: a
 * request is a message into the other agent's chat through the app's own
 * queue, and when a turn a request started ends, its final reply goes back
 * into the asker's chat the same way, which wakes it.
 */
import {
	AGENT_SENDS_PER_HOUR,
	agentReplyText,
	replyToDeliver,
} from "../../../../../src/domain/agent-exchange.ts";
import {
	localRouteId,
	parseLocalRevision,
} from "../../../../../src/domain/local-route.ts";
import { superAgentLabel } from "../../../../../src/domain/super-agents.ts";
import { readPage } from "./chat-reads.ts";
import type { ChatStore } from "./store.ts";

/** Most turns read back to find what started the one that ended. */
const TURNS_READ = 2;

const FIRST_AGENT = "the project's first Super agent";

/**
 * The route id a send takes (`local/<provider>/<model>`) from what the store
 * keeps of a chat's last turn: its bare model and the local revision naming
 * the provider (local-send.ts identityFor). Null for a route of no local provider.
 */
export function localRouteOf(
	route: { readonly modelId: string; readonly revision?: string } | undefined,
): string | null {
	const provider = parseLocalRevision(route?.revision)?.provider;
	return route?.modelId && provider
		? localRouteId(provider, route.modelId)
		: null;
}

/** The route id of a chat's last turn on this computer, if it ran one. */
const keptRoute = (store: ChatStore, chatId: string) =>
	localRouteOf(store.chatInfo(chatId)?.meta?.route);

function projectOfAgent(store: ChatStore, chatId: string) {
	const project = store.localY2Project(chatId);
	const agent = project?.superAgents.find((entry) => entry.id === chatId);
	return project && agent ? { project, agent } : null;
}

/**
 * What the ended turn of `chatId` sends back, if a request from another
 * Super agent of the same project started it: the asker's chat, the reply
 * and the model to run it on (the asker's own last route). Null otherwise.
 */
export function localAgentReply(
	store: ChatStore,
	chatId: string,
): { chatId: string; text: string; modelId: string } | null {
	const self = projectOfAgent(store, chatId);
	if (!self) return null;
	const page = readPage(store, { chatId, turns: TURNS_READ });
	if (!("items" in page) || !page.items) return null;
	const reply = replyToDeliver(
		page.items as readonly { kind: string; text?: string }[],
	);
	if (!reply || reply.to === chatId) return null;
	const asker = projectOfAgent(store, reply.to);
	if (asker?.project.id !== self.project.id) return null;
	const modelId = keptRoute(store, reply.to) ?? keptRoute(store, chatId);
	if (!modelId) return null;
	return {
		chatId: reply.to,
		modelId,
		text: agentReplyText(
			{
				kind: "agent",
				title: superAgentLabel(self.agent, self.project.name),
				id: chatId,
			},
			reply,
		),
	};
}

/**
 * The `messageAgent` step of a Super agent of this computer: the target must
 * be another Super agent of its project; each sender sends at most
 * AGENT_SENDS_PER_HOUR an hour (counted here, in this process).
 */
export function localAgentMessenger(
	store: ChatStore,
	input: {
		readonly submit: (request: {
			chatId: string;
			text: string;
			modelId: string;
			/** A chat with no copy here yet (a Super agent that never ran): opened in its project's folder. */
			newChat?: { projectId: string; folder: string };
		}) => Promise<"started" | "queued" | string>;
		/** The route id (`local/<provider>/<model>`) of the sender's own running turn (the target's kept route wins). */
		readonly ownModel: (chatId: string) => string | null;
		readonly now?: () => number;
	},
) {
	const sent = new Map<string, number[]>();
	const now = input.now ?? Date.now;
	return async (
		fromId: string,
		message: {
			readonly toId: string;
			readonly text: string;
			readonly exchangeId: string;
			readonly hop: number;
		},
	): Promise<string> => {
		const self = projectOfAgent(store, fromId);
		const target =
			message.toId === fromId ? null : projectOfAgent(store, message.toId);
		if (!self || target?.project.id !== self.project.id)
			return "No such Super agent in this project. Call `agents` for their ids.";
		const recent = (sent.get(fromId) ?? []).filter(
			(at) => now() - at < 3_600_000,
		);
		if (recent.length >= AGENT_SENDS_PER_HOUR)
			return `Not sent: at most ${AGENT_SENDS_PER_HOUR} messages to other agents an hour. Tell the person instead.`;
		const modelId = keptRoute(store, message.toId) ?? input.ownModel(fromId);
		if (!modelId)
			return "Not sent: that Super agent has never run here, and your own model is not one of this computer's to start it on. Ask the person to open it and send it a first message.";
		const outcome = await input.submit({
			chatId: message.toId,
			text: message.text,
			modelId,
			// Its first message, as the page sends a chat's first message.
			...(store.chatInfo(message.toId)
				? {}
				: {
						newChat: {
							projectId: target.project.id,
							folder: target.project.folder,
						},
					}),
		});
		if (outcome !== "started" && outcome !== "queued")
			return `Not sent: ${outcome}`;
		sent.set(fromId, [...recent, now()]);
		const name = superAgentLabel(target.agent, FIRST_AGENT);
		return `Sent to "${name}" (exchange ${message.exchangeId}, hop ${message.hop}). Its answer comes back into this chat by itself and wakes you: end your turn now.`;
	};
}
