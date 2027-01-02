import { Effect } from "effect";
import { copiedAgentMachineRef } from "#/domain/agent-session";
import { WorkspaceId } from "#/domain/ids";
import type { ProjectRepository } from "#/domain/projects";
import {
	ec2WorkspacePtyCommand,
	terminalConnectBlockedReason,
	terminalSessionBlockedReason,
} from "#/domain/workspace-terminal";
import type { WorkspacePty } from "../adapters/ec2-workspace/client";
import { ec2WorkspaceMachinesFromEnv } from "../adapters/ec2-workspace/live";
import { readFreestyleApiKey } from "../adapters/freestyle/api-key";
import {
	openWorkspacePty,
	workspaceVmExec,
} from "../adapters/freestyle/workspace-pty";
import { readyWorkspaceForOwner } from "../adapters/workspaces";
import { peekAgentSessionMachine } from "./agent-session-machine";
import { firstCheckoutDirectory } from "./chat-checkouts";
import { startTerminalMachineGit } from "./terminal-machine-git";

type TerminalRequest = {
	readonly userId: string;
	readonly projectId: string;
	readonly sessionId?: string;
	/** The project's first repository, where the shell opens. */
	readonly repository: Pick<ProjectRepository, "fullName" | "folder">;
	readonly cols: number;
	readonly rows: number;
	readonly onData: (data: Uint8Array) => void;
	readonly onError: (cause: unknown) => void;
};

type ConnectedTerminal = { pty: WorkspacePty; release(): Promise<void> };

export async function connectWorkspaceTerminal(
	input: TerminalRequest,
): Promise<ConnectedTerminal> {
	// Independent reads: opening the terminal waits on all of them.
	const [workspace, peeked] = await Promise.all([
		readyWorkspaceForOwner(input.userId, input.projectId),
		peekAgentSessionMachine({
			userId: input.userId,
			projectId: input.projectId,
			sessionId: input.sessionId,
		}),
	]);
	if (input.sessionId && peeked.session?.projectId !== input.projectId)
		throw new Error("The terminal session is not in this project.");
	if (peeked.session?.machineProvider === "ec2")
		return connectEc2WorkspaceTerminal(input, {
			sessionId: peeked.session.id,
			sessionProjectId: peeked.session.projectId,
			providerRef: peeked.providerRef,
		});
	const blocked = terminalConnectBlockedReason(workspace, peeked.providerRef);
	if (blocked || !workspace) {
		throw new Error(
			blocked ?? "Prepare a workspace before opening the terminal.",
		);
	}
	const providerRef = copiedAgentMachineRef({
		sessionProviderRef: peeked.providerRef,
		templateProviderRef: workspace.providerRef,
	});
	const sessionBlocked = terminalSessionBlockedReason(providerRef);
	if (sessionBlocked || !providerRef) {
		throw new Error(
			sessionBlocked ?? "Connect an agent before opening the terminal.",
		);
	}
	const apiKey = await Effect.runPromise(
		readFreestyleApiKey().pipe(
			Effect.mapError(
				() =>
					new Error(
						"Workspace hosting is not connected. Retry after the workspace host is available.",
					),
			),
		),
	);
	const pty = await openWorkspacePty({
		apiKey,
		providerRef,
		directory: firstCheckoutDirectory(null, input.repository, "freestyle"),
		cols: input.cols,
		rows: input.rows,
		events: {
			onData: input.onData,
			onError: input.onError,
		},
	});
	// Plain git in the terminal works when it is the chat's own machine (not
	// the project template), and only while the terminal stays open. The
	// terminal does not wait for it.
	const chat = peeked.session;
	const git =
		chat &&
		chat.projectId === input.projectId &&
		peeked.providerRef === providerRef
			? startTerminalMachineGit({
					userId: input.userId,
					sessionId: chat.id,
					exec: workspaceVmExec(apiKey, providerRef),
				}).catch(() => null)
			: Promise.resolve(null);
	return { pty, release: async () => (await git)?.stop() };
}

/**
 * The chat's own EC2 workspace through its host's PTY. Never the project's
 * template: that one is a Freestyle machine, and an EC2 chat has its own
 * container from its first turn.
 */
async function connectEc2WorkspaceTerminal(
	input: TerminalRequest,
	chat: {
		readonly sessionId: string;
		readonly sessionProjectId: string;
		readonly providerRef: string | null;
	},
): Promise<ConnectedTerminal> {
	if (!chat.providerRef)
		throw new Error("Connect an agent before opening the terminal.");
	const machines = ec2WorkspaceMachinesFromEnv();
	if (!machines)
		throw new Error(
			"Workspace hosting is not connected. Retry after the workspace host is available.",
		);
	const id = WorkspaceId(chat.providerRef);
	const pty = await machines.openPty(
		id,
		{
			cols: input.cols,
			rows: input.rows,
			command: ec2WorkspacePtyCommand(
				firstCheckoutDirectory(null, input.repository, "ec2"),
			),
		},
		{ onData: input.onData, onError: input.onError },
	);
	const git =
		chat.sessionProjectId === input.projectId
			? startTerminalMachineGit({
					userId: input.userId,
					sessionId: chat.sessionId,
					exec: async (command, timeoutMs) => ({
						exitCode: (await machines.exec(id, command, timeoutMs)).exitCode,
					}),
				}).catch(() => null)
			: Promise.resolve(null);
	return { pty, release: async () => (await git)?.stop() };
}
