import type { BoxPortOp } from "#/domain/turn-box-protocol";
import { abortLiveTurn } from "../services/live-turn-abort";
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
 * - Push approval requests: they are rows in the account's database; the
 *   local git guard still refuses a push to the default branch.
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
};

/** Ops answered with nothing: what the edge answers for a chat with none of the thing. */
const EMPTY: Readonly<Partial<Record<BoxPortOp, unknown>>> = {
	importedSessions: [],
	lifecycleContinuations: [],
	pluginSkillIndex: [],
	pluginSkillBody: null,
	isDevEvalUser: false,
	peerInboxRead: [],
	peerInboxAccept: null,
	projectSecretNames: { names: [] },
	deviceProjectSecrets: { secrets: [], names: [] },
	deviceMarkPushRequested: false,
	deviceRefusedPush: null,
	deviceAdopted: {},
	deviceModels: { models: [] },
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

/** The ports of one chat's local-only turn. */
export function localOnlyPorts(input: {
	readonly userId: string;
	readonly chatId: string;
	/** The chat's facts, read when asked (the folder can be learned after the turn starts). */
	readonly facts: () => LocalOnlyChatFacts;
}): StandalonePorts {
	return async (op, args) => {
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
			return localYSquaredPort(y2, input.userId)(call.dep, call.args);
		}
		if (op === "sessionMetadata") {
			const facts = input.facts();
			// The shape the turn reads from a server chat row; a local-only chat is a root chat on a computer.
			return {
				id: input.chatId,
				userId: input.userId,
				projectId: facts.y2?.projectId ?? facts.projectId,
				workspaceId: null,
				harness: "api",
				providerRef: null,
				parentSessionId: null,
				title: facts.y2?.projectName ?? facts.title ?? "ytimesy local chat",
				briefing: null,
				items: [],
				listedModelId: null,
				turnStatus: "running",
				status: "ready",
				executionPlace: "device",
				taskPrompt: null,
				taskState: null,
				taskPlacement: null,
				taskAccess: null,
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
