import type { WorkspaceId } from "#/domain/ids";
import type { WorkspaceMachines } from "./workspace-machines";

export type AgentToolWorkspace = {
	machines: WorkspaceMachines;
	vm: WorkspaceId;
	cwd: string;
	/** Set when this chat's machine was replaced (the VM it replaced): the agent is told once. */
	replacedFrom?: string;
	/** Set for a machine on EC2 (its work-in-progress is saved at the turn's end). */
	provider?: "ec2";
	/**
	 * A chat on this computer whose folder was not a git repository: the one
	 * line saying git was set up there (device-workspace.ts). The turn says it
	 * once, in the transcript, whether or not it changed a file.
	 */
	gitSetupNotice?: string;
	/** A chat on this computer whose folder has no git: it works there in place, and nothing is committed. */
	inPlace?: true;
	/** A chat on this computer: its recorded branch and id (the commit step compares the worktree with it). */
	branch?: string;
	chatId?: string;
	/** The one line the agent is told at this turn's start when its branch changed (src/domain/chat-branch.ts). */
	branchNote?: string;
};

/**
 * Whether a turn goes through the commit step (api-turn.ts). A turn that set
 * git up in the person's folder does too, so what was done to their folder is
 * said even when the turn changed no file; a subagent never commits.
 */
export function turnCommitsWorkspace(input: {
	readonly agentRole: boolean;
	readonly changedWorkspace: boolean;
	readonly yAgent: boolean;
	readonly startedHelpers: boolean;
	readonly gitSetupNotice?: string | undefined;
}) {
	return (
		!input.agentRole &&
		(input.changedWorkspace ||
			input.yAgent ||
			input.startedHelpers ||
			Boolean(input.gitSetupNotice))
	);
}
export type AgentToolWorkspaceInput =
	| AgentToolWorkspace
	| { workspace: () => Promise<AgentToolWorkspace> };
export function resolveToolWorkspace(
	input: AgentToolWorkspaceInput,
): Promise<AgentToolWorkspace> {
	return "workspace" in input ? input.workspace() : Promise.resolve(input);
}
