import { isReaderRole, sharesParentMachine } from "#/domain/subagent";
import type { AgentSessionRecord } from "#/server/adapters/agent-sessions";
import { PROJECT_CWD_PATH } from "../adapters/freestyle/clone-project";
import { readerWorkspaceMachines } from "./reader-workspace-machines";
import type { WorkspaceMachines } from "./workspace-machines";

const SESSION_LOCAL_PATHS = [
	"/tmp/ytimesy-codex-external-tokens.json",
	"/tmp/ytimesy-codex-refresh-request.json",
	"/tmp/ytimesy-codex-refresh-response.json",
] as const;

const unscopedMachines = new WeakMap<WorkspaceMachines, WorkspaceMachines>();

export function baseWorkspaceMachines(
	machines: WorkspaceMachines,
): WorkspaceMachines {
	return unscopedMachines.get(machines) ?? machines;
}

export function sessionRuntimeRoot(sessionId: string) {
	const safeId = sessionId.replaceAll(/[^a-zA-Z0-9-]/g, "").slice(0, 64);
	return `/tmp/ytimesy-sessions/${safeId || "session"}`;
}

export function scopeSessionRuntimeText(
	text: string,
	sessionId: string,
	root = sessionRuntimeRoot(sessionId),
) {
	let scoped = text;
	for (const path of SESSION_LOCAL_PATHS) {
		scoped = scoped.replaceAll(path, `${root}/${path.slice("/tmp/".length)}`);
	}
	return scoped;
}

/**
 * Gives two agent conversations independent runtime state while their tool
 * calls intentionally target the same machine and checkout.
 */
export function sessionScopedWorkspaceMachines(
	machines: WorkspaceMachines,
	sessionId: string,
	/** The session's own worktree, which it sees as the repository. */
	worktree?: string,
): WorkspaceMachines {
	const base = baseWorkspaceMachines(machines);
	const root = sessionRuntimeRoot(sessionId);
	const prepare = (command: string) =>
		`mkdir -p '${root}'\n${scopeSessionRuntimeText(command, sessionId)}`;
	const invokeCapability = base.runCapability;
	const readBytes = base.readFile;
	const scoped: WorkspaceMachines = {
		...base,
		...(invokeCapability
			? {
					runCapability: (workspaceId, request, signal) =>
						invokeCapability(
							workspaceId,
							{
								...request,
								source: scopeSessionRuntimeText(request.source, sessionId),
								arguments:
									request.arguments === undefined
										? undefined
										: JSON.parse(
												scopeSessionRuntimeText(
													JSON.stringify(request.arguments),
													sessionId,
												),
											),
							},
							signal,
						),
				}
			: {}),
		exec: (workspaceId, command, timeoutMs) =>
			base.exec(workspaceId, prepare(command), timeoutMs),
		writeTextFile: async (workspaceId, path, contents) => {
			await base.exec(workspaceId, `mkdir -p '${root}'`, 15_000);
			await base.writeTextFile(
				workspaceId,
				scopeSessionRuntimeText(path, sessionId),
				scopeSessionRuntimeText(contents, sessionId),
			);
		},
		readTextFile: async (workspaceId, path) =>
			worktree && path === PROJECT_CWD_PATH
				? `${worktree}\n`
				: base.readTextFile(
						workspaceId,
						scopeSessionRuntimeText(path, sessionId),
					),
		readFile: readBytes
			? (workspaceId, path) =>
					readBytes(workspaceId, scopeSessionRuntimeText(path, sessionId))
			: undefined,
	};
	unscopedMachines.set(scoped, base);
	return scoped;
}

/**
 * A session's machines: a reader subagent gets its own runtime state on the
 * parent's VM and runs as the reader Linux user (reader-workspace-machines.ts).
 * A writer in a worktree, and a reader it started, see that worktree as the
 * repository; the machine's own path note stays the root chat's.
 */
export function machinesForAgentSession(
	machines: WorkspaceMachines,
	session: Pick<AgentSessionRecord, "id" | "taskPlacement"> &
		Partial<Pick<AgentSessionRecord, "agentRole" | "agentFork">>,
) {
	const base = baseWorkspaceMachines(machines);
	if (!sharesParentMachine(session)) return base;
	const worktree = session.agentFork?.worktree;
	// A shared writer keeps its own runtime state but runs as the builder's user.
	if (!isReaderRole(session.agentRole))
		return sessionScopedWorkspaceMachines(machines, session.id, worktree);
	const reader = readerWorkspaceMachines(base, {
		sessionId: session.id,
		sessionRoot: sessionRuntimeRoot(session.id),
		scope: (text) => scopeSessionRuntimeText(text, session.id),
		...(worktree ? { worktree } : {}),
	});
	unscopedMachines.set(reader, base);
	return reader;
}
