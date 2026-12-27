import { createHash } from "node:crypto";
import {
	agentLoop,
	agentReplyText,
	isLocalExchange,
	replyToDeliver,
	type SentToAgent,
} from "#/domain/agent-exchange";
import { wakeMessageId } from "#/domain/pull-request-wake";
import { type SuperAgent, superAgentLabel } from "#/domain/super-agents";
import {
	agentMessageDigest,
	type agentSendsTo,
	type recordAgentSend,
} from "../adapters/agent-exchange-sends";

/**
 * Request and reply between agents on the server (src/domain/agent-exchange.ts):
 * a Super agent's request into another Super agent's chat, and, when a turn a
 * request started settles, its final reply into the asker's chat. Both go
 * through the person's own send path: an idle chat starts a turn (the asker
 * is woken), a working one takes it after its turn. Nothing reaches a chat of
 * another user or project.
 */

export const NO_SUCH_AGENT =
	"No such Super agent in this project. Call `agents` for their ids.";

type ChatRow = {
	readonly id: string;
	readonly projectId: string | null;
	readonly title: string;
	readonly harness: string;
	readonly listedModelId: string | null;
	readonly parentSessionId?: string | null;
};

export type AgentMessageDeps = {
	readonly metadata: (userId: string, id: string) => Promise<ChatRow | null>;
	/** The Super agent this chat is (null for a thread). */
	readonly superAgent: (
		userId: string,
		id: string,
	) => Promise<SuperAgent | null>;
	/** What this agent sent the other lately (agentLoop). */
	readonly sentTo: typeof agentSendsTo;
	readonly recordSend: typeof recordAgentSend;
	/** The person's send path into one chat. */
	readonly send: (
		scope: {
			readonly userId: string;
			readonly projectId: string;
			readonly sessionId: string;
			readonly harnessId: string;
		},
		message: {
			readonly text: string;
			readonly modelId: string;
			readonly idempotencyKey: string;
		},
	) => Promise<{ readonly turnStatus: string; readonly failed?: string }>;
};

/** A request from one Super agent to another of the same project; returns what the tool tells the asker. */
export async function sendAgentRequest(
	input: {
		readonly userId: string;
		readonly projectId: string;
		readonly fromId: string;
		readonly toId: string;
		/** Already wrapped (agentRequestText). */
		readonly text: string;
		readonly exchangeId: string;
		readonly hop: number;
		readonly idempotencyKey: string;
	},
	deps: AgentMessageDeps,
): Promise<string> {
	if (input.toId === input.fromId) return NO_SUCH_AGENT;
	const target = await deps.superAgent(input.userId, input.toId);
	const chat = target ? await deps.metadata(input.userId, input.toId) : null;
	if (!target || !chat || target.projectId !== input.projectId)
		return NO_SUCH_AGENT;
	// Bookkeeping never blocks the user: a failed read reads as none, a failed
	// record is only logged.
	const loop = agentLoop(
		await deps
			.sentTo(input.userId, input.fromId, input.toId)
			.catch((): readonly SentToAgent[] => []),
		agentMessageDigest(input.text),
		Date.now(),
	);
	if (loop) return loop;
	const result = await deps.send(
		{
			userId: input.userId,
			projectId: input.projectId,
			sessionId: chat.id,
			harnessId: chat.harness,
		},
		{
			text: input.text,
			modelId: chat.listedModelId ?? "",
			idempotencyKey: input.idempotencyKey,
		},
	);
	if (result.failed) return `Not sent: ${result.failed}`;
	await deps
		.recordSend({
			userId: input.userId,
			senderId: input.fromId,
			toId: input.toId,
			text: input.text,
			exchangeId: input.exchangeId,
			hop: input.hop,
		})
		.catch((error: unknown) =>
			console.warn("agent_exchange.record_failed", String(error).slice(0, 200)),
		);
	const name = target.name ?? "the project's Super agent";
	return `Sent to "${name}" (exchange ${input.exchangeId}). Its answer comes back into this chat by itself and wakes you: end your turn now.`;
}

/**
 * A settled turn that a request started: its final reply goes back into the
 * asker's chat (a Super agent or a thread of the same project). Keyed by the
 * exchange and the reply, so a retried settle sends it once.
 */
export async function deliverAgentReply(
	input: {
		readonly userId: string;
		/** The chat whose turn settled (the one that was asked). */
		readonly fromId: string;
		readonly items: readonly {
			readonly kind: string;
			readonly text?: string;
		}[];
	},
	deps: AgentMessageDeps,
): Promise<void> {
	const reply = replyToDeliver(input.items);
	if (!reply || reply.to === input.fromId || isLocalExchange(reply.exchangeId))
		return;
	const [self, asker] = await Promise.all([
		deps.metadata(input.userId, input.fromId),
		deps.metadata(input.userId, reply.to),
	]);
	if (
		!self?.projectId ||
		!asker ||
		asker.projectId !== self.projectId ||
		asker.parentSessionId
	)
		return;
	const agent = await deps.superAgent(input.userId, input.fromId);
	const text = agentReplyText(
		agent
			? {
					kind: "agent",
					title: superAgentLabel(agent, "the project's Super agent"),
					id: self.id,
				}
			: { kind: "thread", title: self.title, id: self.id },
		reply,
	);
	await deps.send(
		{
			userId: input.userId,
			projectId: self.projectId,
			sessionId: asker.id,
			harnessId: asker.harness,
		},
		{
			text,
			modelId: asker.listedModelId ?? self.listedModelId ?? "",
			idempotencyKey: wakeMessageId(
				`agent-reply:${reply.exchangeId}:${createHash("sha256")
					.update([asker.id, reply.hop, reply.reply].join("\u0000"))
					.digest("hex")}`,
			),
		},
	);
}
