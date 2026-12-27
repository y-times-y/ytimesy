import { type ToolSet, tool } from "ai";
import { z } from "zod";
import { helperMayWake, helperWaitingText } from "#/domain/helper-wait";
import type { SessionItem } from "#/domain/session-item";
import {
	SUBAGENT_MODELS_TOOL,
	subagentModelListText,
	subagentModelPool,
	withheldPaidModels,
} from "#/domain/subagent-model-choice";
import type { ThreadModel } from "#/domain/y-squared-models";
import type { AgentSessionRecord } from "../adapters/agent-sessions";
import type { OwnModelAnswer } from "../services/own-model";
import { changeModelTools } from "../services/own-model-tool";
import { subagentReport } from "../services/subagent-runtime";
import { subagentTools } from "../services/subagent-tools";
import { deviceSubagentToolDeps } from "./device-subagent-deps";
import {
	localWorkspaceId,
	localWorkspaceMachines,
} from "./local-workspace-machines";
import type { TurnBoxTurnSession } from "./turn-box-client";
import { boxSubagentToolDeps } from "./turn-box-ports";

/**
 * Delegation for a local chat on the Claude Code route (docs/local-helpers.md):
 * ytimesy's `agent`, `agent_send` and `agent_models`, the same tools the cloud's Claude Code
 * turn serves in place of Claude's own Task tool, served on the loopback MCP
 * server for this turn. A helper is a chat the edge opens and starts (its
 * database stays there); a writer gets its own worktree here, made from the
 * chat's own (deviceSubagentToolDeps), and its report comes back to the chat
 * as a message, as on the harness route.
 *
 * Nothing is served for a chat whose content stays on this computer (the
 * local-only mode): it has no helper store yet, so Claude keeps its own tool.
 */

/** Whether this app keeps the wakes of the helper this turn is of. */
export const canWakeHelper = (
	session: Pick<TurnBoxTurnSession, "hasLocalHelpers" | "localWakes">,
) => session.hasLocalHelpers() && session.localWakes?.waitsFor !== undefined;

/**
 * A helper's completed turn on either route: when it still waits to be woken,
 * its host is told so in place of a report, and this answers true.
 */
export function parkWaitingHelper(
	session: Pick<
		TurnBoxTurnSession,
		"hasLocalHelpers" | "localWakes" | "waitingFor"
	>,
	helper: Pick<AgentSessionRecord, "agentRole" | "agentBudget">,
	items: readonly SessionItem[],
): boolean {
	if (!helperMayWake(helper) || !canWakeHelper(session)) return false;
	const waits = session.localWakes?.waitsFor?.(items) ?? [];
	if (!waits.length) return false;
	session.waitingFor = helperWaitingText(waits);
	return true;
}

/**
 * A helper on the Claude Code route files its report with finalize, as a helper
 * on the harness route does (device-turn-ports.ts): without it the lead never
 * gets one (its wait times out and no message arrives). Only a chat that has a
 * parent files one; a lead's own turn files nothing.
 */
export async function fileHelperReport(
	session: TurnBoxTurnSession,
	eventType: "completed" | "failed",
	text: string,
	/** A writer: its files reach its lead's checkout with the report. */
	writer?: WriterReport,
): Promise<void> {
	try {
		if (session.contentStaysHereNow() && !session.hasLocalHelpers()) return;
		const ancestors = (await (
			session.port as unknown as (op: string, args: unknown) => Promise<unknown>
		)("subagent", {
			dep: "ancestors",
			args: [session.turn.user_id, session.turn.session_id],
		})) as readonly unknown[];
		if (!Array.isArray(ancestors) || ancestors.length === 0) return;
	} catch {
		// Not asked, so not a helper as far as this turn can tell: no report.
		return;
	}
	const words =
		text.trim().slice(0, 200_000) ||
		(eventType === "failed"
			? "The helper failed without saying why."
			: "The helper finished without a written report.");
	const summary = writer
		? await writerSummary(session, eventType, words, writer).catch(
				(error: unknown) =>
					`${words}\n\nIts files could not be brought to your checkout (${error instanceof Error ? error.message.slice(0, 200) : "unknown error"}); they are in ${writer.directory}.`,
			)
		: words;
	session.reportAtFinalize = { summary, eventType };
}

export type WriterReport = {
	readonly owner: AgentSessionRecord;
	readonly items: readonly SessionItem[];
	readonly env: NodeJS.ProcessEnv;
	/** The writer's own worktree. */
	readonly directory: string;
};

/** The report a writer on our own agent files here (api-turn.ts): its patch, applied to the lead's checkout. */
async function writerSummary(
	session: TurnBoxTurnSession,
	eventType: "completed" | "failed",
	words: string,
	writer: WriterReport,
) {
	const { ancestors, tree, mergeFork } = helperDeps(
		session,
		writer.env,
		writer.directory,
	);
	return await subagentReport({
		machines: localWorkspaceMachines({ env: writer.env }),
		session: writer.owner,
		items: writer.items,
		outcome: eventType === "completed" ? "finished" : "failed",
		text: words.slice(-9000),
		applyToLead: true,
		deps: { ancestors, tree, mergeFork },
	});
}

function helperDeps(
	session: TurnBoxTurnSession,
	env: NodeJS.ProcessEnv,
	directory: string,
) {
	const call = <T>(op: string, args: unknown) =>
		(
			session.port as unknown as (op: string, args: unknown) => Promise<unknown>
		)(op, args) as Promise<T>;
	return deviceSubagentToolDeps({
		session,
		base: boxSubagentToolDeps(call as never),
		env,
		vm: () => localWorkspaceId(directory),
	});
}

/** The ytimesy tools this module serves, by their unprefixed names. */
export const LOCAL_DELEGATION_TOOLS = [
	"agent",
	"agent_send",
	SUBAGENT_MODELS_TOOL,
] as const;

/**
 * change_model for a Claude Code turn on this computer, with the list to
 * choose from: `agent_models` is among the delegation tools; a folder without
 * git has none of those, so there it is served alone.
 */
export function localOwnModelTools(input: {
	readonly session: TurnBoxTurnSession;
	readonly delegation: ToolSet;
	readonly helper: boolean;
	/** The route id this turn runs on. */
	readonly modelId: string;
	readonly reasoning?: string;
}): ToolSet {
	const { session, reasoning } = input;
	const models = async () => {
		const { models, askBeforePaid } = (await session.port(
			"deviceModels",
			{},
		)) as { models: ThreadModel[]; askBeforePaid?: boolean };
		return subagentModelPool(
			withheldPaidModels(models, input.modelId, askBeforePaid ?? true),
			input.modelId,
		);
	};
	return {
		...(SUBAGENT_MODELS_TOOL in input.delegation
			? {}
			: {
					[SUBAGENT_MODELS_TOOL]: tool({
						description:
							"The models this chat can run on right now, each with its id, cost class and reasoning levels.",
						inputSchema: z.object({}),
						execute: async () =>
							subagentModelListText(await models(), true, input.modelId),
					}),
				}),
		...changeModelTools({
			helper: input.helper,
			answer: async (request) =>
				(await session.port("ownModel", {
					request,
					running: reasoning ? { reasoning } : {},
				})) as OwnModelAnswer,
		}),
	};
}

export async function localDelegationTools(input: {
	readonly session: TurnBoxTurnSession;
	readonly env: NodeJS.ProcessEnv;
	/** The chat's worktree on this computer. */
	readonly worktree: { readonly directory: string; readonly branch: string };
	/** The chat's transcript so far (the tools read the latest request from it). */
	readonly items: () => readonly unknown[];
	readonly signal: AbortSignal;
	/** The turn's reasoning effort, passed to a helper on another model. */
	readonly reasoning?: string;
}): Promise<ToolSet> {
	const { session } = input;
	if (session.contentStaysHereNow() && !session.hasLocalHelpers()) return {};
	const deps = helperDeps(session, input.env, input.worktree.directory);
	if (!deps.tree) return {};
	const userId = session.turn.user_id;
	const sessionId = session.turn.session_id;
	let found: AgentSessionRecord | undefined;
	try {
		found = (await deps.tree(userId, sessionId)).find(
			(entry) => entry.id === sessionId,
		);
	} catch {
		// The edge would not name this chat's tree: no delegation this turn.
		return {};
	}
	if (!found) return {};
	// The transcript changes during the turn: the tools read it when called.
	const parent = Object.defineProperty({ ...found }, "items", {
		get: () => input.items(),
		enumerable: true,
	}) as AgentSessionRecord;
	const machines = localWorkspaceMachines({ env: input.env });
	const all = subagentTools({
		machines,
		parent,
		workspace: async () => ({
			machines,
			vm: localWorkspaceId(input.worktree.directory),
			cwd: input.worktree.directory,
			branch: input.worktree.branch,
			chatId: sessionId,
		}),
		signal: input.signal,
		deps,
		modelChoice: true,
		personCanAnswer: !parent.parentSessionId,
		...(input.reasoning ? { parentReasoning: input.reasoning } : {}),
	});
	const served: ToolSet = {};
	for (const name of LOCAL_DELEGATION_TOOLS)
		if (all[name]) served[name] = all[name];
	// All or none: a helper that cannot be messaged or stopped is worse
	// than Claude's own tool.
	return Object.keys(served).length === LOCAL_DELEGATION_TOOLS.length
		? served
		: {};
}
