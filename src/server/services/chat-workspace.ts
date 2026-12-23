import { WorkspaceId } from "#/domain/ids";
import { posixShellCommand } from "#/domain/posix-command";
import type { Project } from "#/domain/projects";
import type { AgentSessionRecord } from "../adapters/agent-sessions";
import { chatCheckouts } from "./chat-checkouts";
import { machinesForAgentSession } from "./session-workspace-machines";
import type { WorkspaceMachines } from "./workspace-machines";

/** The Git steps' way to run on a machine, whichever provider it is on. */
export function gitRuntimeOverMachines(
	machines: Pick<WorkspaceMachines, "exec" | "writeTextFile" | "readTextFile">,
) {
	return {
		exec: (
			providerRef: string,
			argv: string[],
			_env: Record<string, string>,
			timeout?: number,
		) =>
			machines.exec(WorkspaceId(providerRef), posixShellCommand(argv), timeout),
		writeTextFile: (providerRef: string, path: string, contents: string) =>
			machines.writeTextFile(WorkspaceId(providerRef), path, contents),
		readTextFile: (providerRef: string, path: string) =>
			machines.readTextFile(WorkspaceId(providerRef), path),
	};
}

/**
 * One repository of a chat on its running machine: where it is checked out and
 * how to run Git there. Null when the project does not have the repository.
 */
export async function chatRepositoryWorkspace(
	machines: WorkspaceMachines,
	session: Pick<
		AgentSessionRecord,
		"id" | "taskPlacement" | "agentRole" | "machineProvider"
	>,
	providerRef: string,
	project: Project,
	fullName: string,
) {
	const selected = machinesForAgentSession(machines, session);
	await selected.ensureRunning(WorkspaceId(providerRef));
	const runtime = gitRuntimeOverMachines(selected);
	const checkout = (
		await chatCheckouts(runtime, providerRef, project, session.machineProvider)
	).find(({ repo }) => repo.fullName.toLowerCase() === fullName.toLowerCase());
	return checkout ? { runtime, directory: checkout.directory } : null;
}
