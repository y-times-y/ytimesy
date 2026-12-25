import fs from "node:fs";
import path from "node:path";
import { withheldPaidModels } from "#/domain/subagent-model-choice";
import type { ThreadModel } from "#/domain/y-squared-models";
import type { SubagentToolDeps } from "../services/subagent-tools";
import { forkWriterWorkspace } from "../services/subagent-writer";
import { withLocalParentVms } from "./device-workspace";
import { noteHelperForkReported } from "./local-helper-forks";
import { localWorkspaceDirectory } from "./local-workspace-machines";
import type { TurnBoxTurnSession } from "./turn-box-client";

/**
 * What a helper (subagent) needs on a computer, over the edge's `subagent`
 * port (the database stays there): a writer's fork is a worktree here, no role
 * models (a helper runs on its lead's model, with this computer's key), the
 * helper's model choice from this computer's own models, a report that
 * reached the lead frees the writer's worktree after a grace period, and a
 * local parent's VM is its worktree. Shared by the harness route's turn
 * (device-turn-ports.ts) and the Claude Code route's delegation tools
 * (local-delegation.ts), so both start helpers the same way.
 */
export function deviceSubagentToolDeps(input: {
	readonly session: TurnBoxTurnSession;
	/** The edge's own helper operations (boxSubagentToolDeps). */
	readonly base: Partial<SubagentToolDeps> | undefined;
	readonly env?: NodeJS.ProcessEnv;
	/** The VM id of this turn's workspace (the chat's worktree), once prepared. */
	readonly vm: () => string | undefined;
}): Partial<SubagentToolDeps> {
	const { session, base } = input;
	const missing = (name: string) => () => {
		throw new Error(`subagent.${name} is unavailable`);
	};
	return {
		...base,
		fork: (fork) => {
			// A chat worked in place (no git) has no worktree to fork.
			const parent = localWorkspaceDirectory(fork.parentVm);
			if (parent && !fs.existsSync(path.join(parent, ".git")))
				throw new Error(
					"This folder has no git, so writer helpers are unavailable. Do this work yourself.",
				);
			return forkWriterWorkspace(fork);
		},
		routes: async () => [],
		modelChoices: async (_userId, _projectId, leadModelId) => {
			const { models, askBeforePaid } = (await session.port(
				"deviceModels",
				{},
			)) as { models: ThreadModel[]; askBeforePaid?: boolean };
			// Only the account knows the person's setting: without its word, they are asked.
			return withheldPaidModels(models, leadModelId, askBeforePaid ?? true);
		},
		mergeFork: async (sessionId, fields) => {
			await (base?.mergeFork ?? missing("mergeFork"))(sessionId, fields);
			const directory = localWorkspaceDirectory(input.vm());
			if (
				sessionId === session.turn.session_id &&
				directory &&
				fields.patch &&
				!fields.patchError &&
				fields.reportedAt
			)
				try {
					noteHelperForkReported(directory, input.env);
				} catch {
					// Not recorded: the worktree stays (nothing is lost).
				}
		},
		ancestors: async (userId, sessionId) => {
			const list = await (base?.ancestors ?? missing("ancestors"))(
				userId,
				sessionId,
			);
			const { folder } = (await session.port("devicePlacement", {})) as {
				folder: string | null;
			};
			return withLocalParentVms(folder, list);
		},
	};
}
