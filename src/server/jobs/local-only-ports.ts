import { randomUUID } from "node:crypto";
import type { ReplyRenderer } from "#/domain/mod-reply-blocks";
import type { SessionTurnStatus } from "#/domain/session-item";
import { sideChatBudget } from "#/domain/side-chat";
import type { ThreadPeerMode } from "#/domain/thread-peer";
import type {
	BoxPortOp,
	DeviceMoveAnswer,
	DeviceMoveRequest,
} from "#/domain/turn-box-protocol";
import type { ThreadModel } from "#/domain/y-squared-models";
import { abortLiveTurn } from "../services/live-turn-abort";
import type { PeerModels, PeerSendAnswer } from "../services/thread-peer-paid";
import {
	type LocalYSquaredSource,
	localProjectYMode,
	localYSquaredPort,
} from "./local-y-squared";
import type { StandalonePorts } from "./turn-box-client";
import { TurnPortUnavailable } from "./turn-ports";

/**
 * The ports of a local-only turn (docs/design/local-only-chats.md, 2.2 and
 * 4.2): what a box asks the edge, answered on the computer from the app's own
 * store and from what a computer already knows. Nothing here reaches the
 * server, so a question the edge would have answered from its database gets
 * the answer "there is nothing" (no project secrets, no imported-session
 * list, no peer messages) or "not available here" (an op that only a cloud
 * chat has). That is what a content-free chat's turn already got from the
 * edge for most of them (turn-box-edge-content-free.test.ts); the rest are
 * listed with the reason.
 *
 * What a local-only turn does NOT have yet, and why:
 * - Project secrets: they live in the account (the cloud's database). A local
 *   chat's commands run with this computer's own environment; the tools that
 *   save a secret are unavailable until secrets have a home on the computer.
 * - (Push approval requests are kept on the computer: local-push-requests.ts.)
 * - Move to cloud: it needs the server (phase 5 of the design); the tool says so.
 */

/** What a local-only chat knows about itself (from the app's store). */
export type LocalOnlyChatFacts = {
	/** The folder this chat works in, on this computer. */
	readonly folder: string | null;
	/** The cloud project the page noted the chat under, if any. */
	readonly projectId: string | null;
	/** The chat's title, if it has one. */
	readonly title: string | null;
	/**
	 * Set when the chat is the computer Y² of a project of this computer: what
	 * its tools read (the project's threads in the store).
	 */
	readonly y2?: LocalYSquaredSource | null;
	/** Set when the chat is a side chat: the chat beside it (Main), as it is now. */
	readonly side?: {
		readonly parentId: string;
		readonly parentTurnStatus: SessionTurnStatus;
	} | null;
};

/** Ops answered with nothing: what the edge answers for a chat with none of the thing. */
const EMPTY: Readonly<Partial<Record<BoxPortOp, unknown>>> = {
	importedSessions: [],
	lifecycleContinuations: [],
	pluginSkillIndex: [],
	pluginSkillBody: null,
	isDevEvalUser: false,
	replyRenderers: [],
	peerInboxRead: [],
	peerInboxAccept: null,
	projectSecretNames: { names: [] },
	deviceProjectSecrets: { secrets: [], names: [] },
	deviceAdopted: {},
	deviceCommitAuthor: { author: null },
	projectYMode: null,
	conversationPointCodeRef: null,
	verificationBaseline: null,
	preparedCheckoutDirectory: null,
	projectDerivedValue: null,
	sessionDerivedValue: null,
	harnessVariant: null,
	savePreparedCheckoutDirectory: null,
	saveSessionDerivedValue: null,
	archiveContext: null,
	releaseHeldTaskEvents: null,
	enqueueTaskEvent: null,
	saveTaskResult: null,
	analytics: null,
	userHubNote: null,
	crewWaiting: null,
	memory: null,
	canvasRevision: 0,
	sessionAncestors: [],
	// MCP servers carry credentials the account holds: a local-only turn lists none.
	mcpListing: { catalog: [], purposes: {}, unavailable: [] },
};

/**
 * Stop for a local-only turn, from the app's own window: the session is told
 * (its heartbeat and queue see it) and the turn's model stream and commands
 * are aborted on the spot, as a Stop reaching a turn in its own process is.
 */
export function stopLocalOnlyTurn(session: {
	readonly turn: { readonly id: string };
	cancelNow(): void;
}) {
	session.cancelNow();
	abortLiveTurn(session.turn.id);
}

/** One step to the server for a move (this computer's own identity); the answer says what happened. */
export type LocalOnlyMove = (
	request: DeviceMoveRequest,
) => Promise<DeviceMoveAnswer>;

/** A refused step is the person's own line: the tool reports it and the move stops. */
function movedOrThrow(answer: DeviceMoveAnswer) {
	if (!answer.ok) throw new Error(answer.message);
	return answer;
}

/** A Super agent's request to another of its project's (agent-replies.ts in the app); returns what the tool says. */
export type LocalAgentMessenger = (
	fromId: string,
	message: {
		readonly toId: string;
		readonly text: string;
		readonly exchangeId: string;
		readonly hop: number;
	},
) => Promise<string>;

/** read_thread and message_thread between the threads of a project here (thread-peers.ts in the app); each returns what the tool says. */
export type LocalThreadPeers = {
	/** Without `ref`: the project's other threads. */
	readonly read: (selfId: string, ref?: string) => string;
	readonly send: (
		selfId: string,
		message: {
			readonly id: string;
			readonly text: string;
			readonly mode: ThreadPeerMode;
			readonly exchangeId?: string;
			readonly hop?: number;
		},
	) => Promise<PeerSendAnswer>;
};

/** Asks before a message starts a turn on a paid key (thread-peer-paid.ts); null: nothing to ask. */
export type LocalPeerPaid = (
	selfId: string,
	at: PeerModels,
) => Promise<PeerSendAnswer | null>;

/** The ports of one chat's local-only turn. */
export function localOnlyPorts(input: {
	readonly userId: string;
	readonly chatId: string;
	/** The chat's facts, read when asked (the folder can be learned after the turn starts). */
	readonly facts: () => LocalOnlyChatFacts;
	/**
	 * Moving the chat to the cloud (docs/design/local-only-chats.md, 4.6): the
	 * move tool's server ports become this computer's own steps. Absent, they
	 * stay unavailable.
	 */
	readonly move?: LocalOnlyMove;
	/** Requests to the project's other Super agents on this computer; absent, they are refused. */
	readonly messageAgent?: LocalAgentMessenger;
	/** The reply-block renderers of this computer's running mods; absent, none. */
	readonly replyRenderers?: () => readonly ReplyRenderer[];
	/** This computer's own models, which a helper may run on; absent, none are offered. */
	readonly models?: () => readonly ThreadModel[];
	/** The person's "Ask before using a paid key"; absent or failed, they are asked. */
	readonly askBeforePaid?: () => Promise<boolean>;
}): StandalonePorts {
	// The attempt now under way: its id, and how many history items it staged.
	let attempt: { id: string; staged: number } | null = null;
	const current = () => {
		attempt ??= { id: randomUUID(), staged: 0 };
		return attempt;
	};
	return async (op, args) => {
		if (op === "replyRenderers") return input.replyRenderers?.() ?? [];
		if (op === "deviceModels")
			return {
				models: input.models?.() ?? [],
				...(input.askBeforePaid
					? { askBeforePaid: await input.askBeforePaid().catch(() => true) }
					: {}),
			};
		if (input.move && op === "deviceMoveState")
			// The server holds nothing of this chat: every item goes up, and a failed move drops its stage.
			return { ids: [], contentHome: "device" };
		if (input.move && op === "deviceMoveHistory") {
			const call = args as { from: number; items: unknown[] };
			const step = current();
			movedOrThrow(
				await input.move({
					op: "stage",
					moveId: step.id,
					chatId: input.chatId,
					from: call.from,
					items: call.items as Record<string, unknown>[],
				}),
			);
			step.staged = Math.max(step.staged, call.from + call.items.length);
			return { written: call.items.length };
		}
		if (input.move && op === "deviceMoveCommit") {
			const call = args as { branch: string; repository?: string };
			if (!call.repository)
				throw new Error(
					"The move needs the repository the branch was pushed to.",
				);
			const step = current();
			// The attempt is over whatever the answer: a next one starts fresh.
			attempt = null;
			return movedOrThrow(
				await input.move({
					op: "commit",
					moveId: step.id,
					chatId: input.chatId,
					count: step.staged,
					branch: call.branch,
					repository: call.repository,
					...(input.facts().title
						? { title: input.facts().title as string }
						: {}),
				}),
			);
		}
		if (input.move && op === "deviceMoveAbort") {
			const step = attempt;
			attempt = null;
			if (step) await input.move({ op: "abort", moveId: step.id });
			return { restored: true };
		}
		if (input.move && op === "deviceSaveSecret") {
			const call = args as {
				scope: "project" | "account";
				name: string;
				kind: string;
				value: string;
			};
			movedOrThrow(
				await input.move({
					op: "secret",
					chatId: input.chatId,
					scope: call.scope,
					name: call.name,
					kind: call.kind,
					value: call.value,
				}),
			);
			return { saved: true };
		}
		if (op === "deviceRefusedPush") {
			// The refused push becomes a card's request kept beside the worktree
			// (local-push-requests.ts): it only needs an id here.
			const call = args as Record<string, string>;
			return {
				id: randomUUID(),
				owner: call.owner,
				name: call.name,
				branch: call.branch,
				oldId: call.oldId,
				newId: call.newId,
			};
		}
		if (op === "deviceMarkPushRequested") return true;
		if (op === "projectYMode") {
			// The computer Y² of a project of this computer knows it is one; any other chat reads no mode.
			const y2 = input.facts().y2;
			return y2 ? localProjectYMode(y2) : null;
		}
		if (op === "ySquared") {
			const y2 = input.facts().y2;
			if (!y2) throw new TurnPortUnavailable(op);
			const call = args as {
				dep: Parameters<ReturnType<typeof localYSquaredPort>>[0];
				args: readonly unknown[];
			};
			if (call.dep === "messageAgent") {
				const message = call.args[0] as Record<string, unknown> | undefined;
				if (!input.messageAgent || !message)
					return "Other Super agents cannot be reached from here.";
				// Always from this chat, whatever the tool names.
				return input.messageAgent(input.chatId, {
					toId: String(message.toId ?? ""),
					text: String(message.text ?? ""),
					exchangeId: String(message.exchangeId ?? ""),
					hop: Number(message.hop ?? 1),
				});
			}
			return localYSquaredPort(y2, input.userId)(call.dep, call.args);
		}
		if (op === "sessionMetadata") {
			const facts = input.facts();
			// Main as its side chat's turn asks for it: only whether a turn runs there matters.
			const main =
				facts.side &&
				(args as { sessionId?: string } | undefined)?.sessionId ===
					facts.side.parentId
					? facts.side
					: null;
			// A side chat is a child of Main on Main's checkout (side-chat.ts).
			const side = main ? null : facts.side;
			// The shape the turn reads from a server chat row; a local-only chat is a root chat on a computer.
			return {
				id: main?.parentId ?? input.chatId,
				userId: input.userId,
				projectId: facts.y2?.projectId ?? facts.projectId,
				workspaceId: null,
				harness: "api",
				providerRef: null,
				parentSessionId: side?.parentId ?? null,
				...(side ? { agentRole: "writer", agentBudget: sideChatBudget() } : {}),
				title: facts.y2?.projectName ?? facts.title ?? "ytimesy local chat",
				briefing: null,
				items: [],
				// A Y²'s own route: what a thread it starts runs on by default.
				listedModelId: facts.y2?.ownModelId?.() ?? null,
				turnStatus: main?.parentTurnStatus ?? "running",
				status: "ready",
				executionPlace: "device",
				taskPrompt: null,
				taskState: null,
				taskPlacement: side ? "shared" : null,
				taskAccess: side ? "read_write" : null,
				taskSummary: null,
				taskReviewState: null,
				taskBranch: null,
				createdAt: "",
				updatedAt: "",
			};
		}
		if (op === "devicePlacement") {
			// The chat's own folder, on this computer (never an id a server holds).
			return { folder: input.facts().folder, adoptBranch: null };
		}
		if (Object.hasOwn(EMPTY, op)) return EMPTY[op];
		// The rest are cloud things: the turn is told so (a TurnPortUnavailable is
		// the answer an edge gives for an op it does not serve).
		throw new TurnPortUnavailable(op);
	};
}
