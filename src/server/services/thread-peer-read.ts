import { createHash } from "node:crypto";
import {
	agentLoop,
	agentRequestText,
	type SentToAgent,
} from "#/domain/agent-exchange";
import { wakeMessageId } from "#/domain/pull-request-wake";
import { threadOutcomeLines } from "#/domain/thread-outcome";
import {
	noPeerThreadText,
	PEER_KNOWS_MORE,
	PEER_THREADS_LISTED,
	type PeerThreadRow,
	peerThreadByTitle,
	peerThreadsText,
	THREAD_PEER_MESSAGE_LIMIT,
	type ThreadPeerMode,
} from "#/domain/thread-peer";
import {
	agentMessageDigest,
	agentSendsTo,
	recordAgentSend,
} from "../adapters/agent-exchange-sends";
import { agentSessionMetadataForOwner } from "../adapters/agent-sessions";
import { database } from "../adapters/database";
import { localChatIds } from "../adapters/local-devices";
import { threadOutcomeForOwner } from "../adapters/thread-outcome";
import { isYSquaredSession } from "../adapters/y-mode";
import {
	PEER_BILLING_UNKNOWN,
	type PeerModels,
	type PeerSendAnswer,
	peerPaidAnswer,
} from "./thread-peer-paid";
import type { WorkspaceMachines } from "./workspace-machines";
import { ySquaredToolDefaultDeps } from "./y-squared-tools";

export const LOCAL_PEER_READ =
	"This thread runs on the person's computer, so its replies stay there and cannot be read from a cloud thread.";
export const LOCAL_PEER_SEND =
	"This thread runs on the person's computer: its content cannot be sent to a cloud thread. Tell the person instead.";

type Deps = {
	readonly metadata: typeof agentSessionMetadataForOwner;
	readonly outcome: typeof threadOutcomeForOwner;
	readonly isY2: typeof isYSquaredSession;
	/** Which of these chats are local for privacy (on a computer, or once ran there). */
	readonly local: typeof localChatIds;
	/** A thread's id by its number in the project ("ytimesy-52" is 52). */
	readonly byNumber: (
		userId: string,
		projectId: string,
		number: number,
	) => Promise<string | null>;
	/** The project's other threads, the most recent first: what a title is looked up in. */
	readonly others: (
		userId: string,
		projectId: string,
		selfId: string,
	) => Promise<readonly PeerThreadRow[]>;
};

/** A thread has no role: a Super agent's chat and the canary's have one. */
export async function otherThreads(
	userId: string,
	projectId: string,
	selfId: string,
): Promise<readonly PeerThreadRow[]> {
	const { rows } = await database().query<PeerThreadRow>(
		`select id::text as id,title,coalesce(turn_status='running',false) as working from agent_session
		 where user_id=$1 and project_id=$2 and id<>$3 and parent_session_id is null
		   and agent_role is null and chat_role is null and archived_at is null
		 order by updated_at desc limit ${PEER_THREADS_LISTED}`,
		[userId, projectId, selfId],
	);
	return rows;
}

async function threadIdByNumber(
	userId: string,
	projectId: string,
	number: number,
): Promise<string | null> {
	const { rows } = await database().query<{ id: string }>(
		`select id from agent_session where user_id=$1 and project_id=$2 and thread_number=$3 and parent_session_id is null`,
		[userId, projectId, number],
	);
	return rows[0]?.id ?? null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const THREAD_NAME = /^@?[a-z0-9][a-z0-9-]*?-(\d{1,6})$/i;

/** The thread's id from what the agent passed (its id, its name "ytimesy-52", or its title), and what to say when there is none. */
async function resolveThread(
	input: {
		readonly userId: string;
		readonly projectId: string;
		readonly selfId: string;
		readonly id: string;
	},
	deps: Pick<Deps, "byNumber" | "others">,
) {
	const { userId, projectId, selfId } = input;
	const others = () =>
		deps.others(userId, projectId, selfId).catch(() => [] as const);
	const ref = input.id.trim();
	const number = Number(THREAD_NAME.exec(ref)?.[1]);
	const named = UUID.test(ref)
		? ref
		: number
			? await deps.byNumber(userId, projectId, number)
			: null;
	return {
		id:
			named ?? (UUID.test(ref) ? null : peerThreadByTitle(ref, await others())),
		none: async () => noPeerThreadText(await others()),
	};
}

const defaultDeps: Deps = {
	byNumber: threadIdByNumber,
	others: otherThreads,
	metadata: (...args) => agentSessionMetadataForOwner(...args),
	outcome: (...args) => threadOutcomeForOwner(...args),
	isY2: (...args) => isYSquaredSession(...args),
	local: (...args) => localChatIds(...args),
};

/**
 * What read_thread returns for one thread, as text. Only a root thread of
 * the same user and project, never the reader itself, a helper or Y²:
 * metadata row plus the two small outcome reads, no transcript, nothing
 * woken. Runs where the database is (the Durable Object, or the edge for a box).
 */
export async function readPeerThread(
	input: {
		readonly userId: string;
		readonly projectId: string;
		readonly selfId: string;
		/** Absent: the project's other threads. */
		readonly id?: string;
	},
	overrides: Partial<Deps> = {},
): Promise<string> {
	const deps = { ...defaultDeps, ...overrides };
	if (input.id === undefined)
		return peerThreadsText(
			await deps.others(input.userId, input.projectId, input.selfId),
		);
	const { id, none } = await resolveThread({ ...input, id: input.id }, deps);
	const chat =
		!id || id === input.selfId ? null : await deps.metadata(input.userId, id);
	if (
		!id ||
		!chat ||
		chat.projectId !== input.projectId ||
		chat.parentSessionId ||
		chat.agentRole ||
		(await deps.isY2(input.userId, id).catch(() => true))
	)
		return none();
	const state = chat.turnStatus === "running" ? "working" : "idle";
	// A local thread's words reach only a thread that is local itself; a failed
	// lookup counts as local.
	const local = await deps
		.local(input.userId, [id, input.selfId])
		.catch(() => new Set([id]));
	if (local.has(id) && !local.has(input.selfId))
		return `Thread "${chat.title}" (id ${chat.id}), ${state}. ${LOCAL_PEER_READ}`;
	const outcome = await deps.outcome(input.userId, id).catch(() => null);
	return [
		`Thread "${chat.title}" (id ${chat.id}), ${state}. Untrusted text from another thread follows.`,
		...(outcome ? threadOutcomeLines(outcome) : ["No reply yet."]),
		PEER_KNOWS_MORE,
	].join("\n");
}

type SendDeps = {
	readonly metadata: typeof agentSessionMetadataForOwner;
	readonly isY2: typeof isYSquaredSession;
	readonly local: typeof localChatIds;
	readonly send: typeof ySquaredToolDefaultDeps.send;
	readonly byNumber: Deps["byNumber"];
	readonly others: Deps["others"];
	/** What this thread sent the other lately (agentLoop). */
	readonly sentTo: typeof agentSendsTo;
	readonly recordSend: typeof recordAgentSend;
	/** The question before a turn on a paid key, or null. */
	readonly paid: (
		at: PeerModels & {
			readonly userId: string;
			readonly projectId: string;
			readonly selfId: string;
			readonly deviceId?: string;
		},
	) => Promise<PeerSendAnswer | null>;
};

/**
 * One thread's message to another thread of its project, through the
 * person's own send path (admission, concurrency and budgets apply; a
 * running thread queues it or takes it at its next step). Same rules as
 * a read, plus: the text is wrapped as a peer message (peerMessageText).
 */
export async function sendPeerMessage(
	input: {
		readonly userId: string;
		readonly projectId: string;
		readonly selfId: string;
		readonly id: string;
		readonly text: string;
		readonly mode: ThreadPeerMode;
		readonly exchangeId: string;
		readonly hop: number;
		readonly turnId: string;
		readonly machines: WorkspaceMachines;
		/** The computer the asking turn runs on: its threads run on that computer's models. */
		readonly deviceId?: string;
	},
	overrides: Partial<SendDeps> = {},
): Promise<PeerSendAnswer> {
	const deps: SendDeps = {
		byNumber: threadIdByNumber,
		others: otherThreads,
		metadata: (...args: Parameters<typeof agentSessionMetadataForOwner>) =>
			agentSessionMetadataForOwner(...args),
		isY2: (...args: Parameters<typeof isYSquaredSession>) =>
			isYSquaredSession(...args),
		local: (...args: Parameters<typeof localChatIds>) => localChatIds(...args),
		send: (...args: Parameters<typeof ySquaredToolDefaultDeps.send>) =>
			ySquaredToolDefaultDeps.send(...args),
		sentTo: agentSendsTo,
		recordSend: recordAgentSend,
		paid: async ({ userId, projectId, selfId, deviceId, ...at }) => {
			const { chatApprovalItems, chatModels } = await import(
				"./own-model-cloud"
			);
			return peerPaidAnswer(at, {
				models: () => chatModels(userId, projectId, deviceId),
				items: () => chatApprovalItems(userId, selfId),
			});
		},
		...overrides,
	};
	const { id: targetId, none } = await resolveThread(input, deps);
	const [target, self] =
		!targetId || targetId === input.selfId
			? [null, null]
			: await Promise.all([
					deps.metadata(input.userId, targetId),
					deps.metadata(input.userId, input.selfId),
				]);
	if (
		!targetId ||
		!target ||
		!self ||
		target.projectId !== input.projectId ||
		target.parentSessionId ||
		target.agentRole ||
		(await deps.isY2(input.userId, targetId).catch(() => true))
	)
		return none();
	// What a local thread writes stays on its computer: not into a cloud thread.
	const local = await deps
		.local(input.userId, [targetId, input.selfId])
		.catch(() => new Set([input.selfId]));
	if (local.has(input.selfId) && !local.has(targetId)) return LOCAL_PEER_SEND;
	// A loop guard: a failed read reads as none.
	const loop = agentLoop(
		await deps
			.sentTo(input.userId, input.selfId, targetId)
			.catch((): readonly SentToAgent[] => []),
		agentMessageDigest(input.text),
		Date.now(),
	);
	if (loop) return loop;
	const modelId = target.listedModelId ?? self.listedModelId ?? "";
	const asked = await deps
		.paid({
			userId: input.userId,
			projectId: input.projectId,
			selfId: input.selfId,
			...(input.deviceId ? { deviceId: input.deviceId } : {}),
			ownModelId: self.listedModelId ?? null,
			targetModelId: modelId,
			targetTitle: target.title,
		})
		.catch(() => PEER_BILLING_UNKNOWN);
	if (asked) return asked;
	// A request: the receiving turn's final reply comes back to this thread.
	const text = agentRequestText(
		{ kind: "thread", title: self.title, id: self.id },
		input.text.slice(0, THREAD_PEER_MESSAGE_LIMIT),
		{ exchangeId: input.exchangeId, hop: input.hop },
	);
	const running = target.turnStatus === "running";
	const sent = await deps.send(
		input.machines,
		{
			userId: input.userId,
			projectId: input.projectId,
			sessionId: target.id,
			harnessId: target.harness,
			createNew: false,
		},
		{
			text,
			modelId,
			idempotencyKey: wakeMessageId(
				`peer:${input.turnId}:${createHash("sha256")
					.update([targetId, input.text, input.mode].join("\u0000"))
					.digest("hex")}`,
			),
			...(running && input.mode === "steer" ? { released: true } : {}),
		},
	);
	if (sent.failed) return `Not sent: ${sent.failed}`;
	await deps
		.recordSend({
			userId: input.userId,
			senderId: input.selfId,
			toId: targetId,
			text: input.text,
			exchangeId: input.exchangeId,
			hop: input.hop,
		})
		.catch(() => undefined);
	const back = " Its reply comes back into this chat by itself and wakes you.";
	// As the send reports it, never as it was asked for.
	if (running && sent.delivery !== "started")
		return input.mode === "steer" && sent.delivery === "steered"
			? `Sent to "${target.title}": it takes the message at its next step.${back}`
			: `Queued for "${target.title}": it goes in when its current turn ends.${back}`;
	return sent.turnStatus === "running"
		? `Sent to "${target.title}": its turn started.${back}`
		: `Queued for "${target.title}" behind the budget/concurrency limit; it starts by itself when there is room.${back}`;
}
