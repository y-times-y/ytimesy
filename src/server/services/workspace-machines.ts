import type { AuthSnapshotId, WorkspaceId } from "#/domain/ids";
import type { LocalBrowserPort } from "#/domain/local-browser";
import type { LocalComputerPort } from "#/domain/local-computer";
import type { MachineChange, MachineSizeId } from "#/domain/machine-size";
import type { VmEdgeRoute, VmEdgeRouteKind } from "#/domain/vm-edge-routes";
import type { VmNetworkPolicy } from "#/domain/vm-network-policy";

export interface CommandOutput {
	readonly exitCode: number;
	readonly stdout: string;
	readonly stderr: string;
}

export interface ProofWorkspace {
	readonly workspaceId: WorkspaceId;
	readonly state: string;
	readonly slug: string;
	readonly bootedFromSnapshotId: string | null;
}

export interface CreateProofWorkspaceOptions {
	readonly ttlSeconds?: number;
	readonly idleTimeoutSeconds?: number;
	readonly snapshotId?: string;
}

export interface WorkspaceMachines {
	/**
	 * Keeps a VM that is starting a background command from pausing between
	 * the watcher's looks (the longer idle timeout). Providers without it
	 * never pause on their own.
	 */
	readonly keepAwakeForBackground?: (workspaceId: WorkspaceId) => Promise<void>;
	/**
	 * Gives a VM back the short idle timeout once no background command runs
	 * on it any more (background-idle-timeout.ts checks that first). Providers
	 * without it never pause on their own.
	 */
	readonly settleIdleTimeout?: (workspaceId: WorkspaceId) => Promise<void>;
	/**
	 * Freezes a running VM now, keeping memory and disk; the next
	 * ensureRunning resumes it in place. Used to stop billing while a turn's
	 * model thinks (thinking-pause.ts). Providers without it never pause early.
	 */
	readonly pause?: (workspaceId: WorkspaceId) => Promise<void>;
	/**
	 * This computer's built-in browser (the desktop app, docs/local-execution.md),
	 * for the chat's turn: the browser tools drive it instead of a cloud
	 * machine's shared desktop. Only a local chat's machines have it.
	 */
	readonly browser?: LocalBrowserPort;
	/**
	 * This Mac's other apps (opt-in computer use in the desktop app, docs/computer-use-review.md),
	 * for the chat's turn. Only a local chat's machines have it.
	 */
	readonly computer?: LocalComputerPort;
	/**
	 * This Mac has computer use but the person's switch is off: the turn is
	 * offered request_computer_use (a Turn on computer use button) instead.
	 */
	readonly computerOff?: boolean;
	readonly runCapability?: (
		workspaceId: WorkspaceId,
		request: {
			capability: "language" | "debugger" | "browser";
			source: string;
			arguments: unknown;
			onlyInstalled?: boolean;
		},
		signal: AbortSignal,
	) => Promise<CommandOutput>;
	/**
	 * Makes a VM's internet access match the project's policy (firewall grant
	 * and Outbound TLS rules), idempotently. Providers without it stay open.
	 */
	readonly applyNetworkPolicy?: (
		workspaceId: WorkspaceId,
		policy: VmNetworkPolicy,
	) => Promise<void>;
	readonly restoreRetainedSession?: (
		userId: string,
		sessionId: string,
		oldVmId: string,
	) => Promise<string | null>;
	/** Moves the chat's recovery binding from its lost VM to the replacement copy. */
	readonly rebindRetainedSession?: (
		sessionId: string,
		fromVmId: string,
		toVmId: string,
	) => Promise<void>;
	/**
	 * The slug for a chat's replacement VM: one generation past the slug of
	 * the VM it replaces (nextAgentSessionMachineSlug), so provisionSession
	 * cannot adopt the unstartable one. Providers without it use generation 2.
	 */
	readonly replacementSessionSlug?: (
		sessionId: string,
		oldVmId: string,
	) => Promise<string>;
	readonly createProofWorkspace: (
		options?: CreateProofWorkspaceOptions,
	) => Promise<ProofWorkspace>;
	/** Retired with the VM logins; kept optional only for the evaluation harness's machine fake. */
	readonly snapshotAuthenticatedWorkspace?: () => Promise<unknown>;
	/** Deletes a VM snapshot (evaluations remove their environment snapshots with this). */
	readonly destroySnapshot: (snapshotId: AuthSnapshotId) => Promise<void>;
	readonly exec: (
		workspaceId: WorkspaceId,
		command: string,
		timeoutMs?: number,
	) => Promise<CommandOutput>;
	readonly writeTextFile: (
		workspaceId: WorkspaceId,
		path: string,
		contents: string,
	) => Promise<void>;
	readonly readTextFile: (
		workspaceId: WorkspaceId,
		path: string,
	) => Promise<string | null>;
	/** A file's bytes; like readTextFile, it reads a paused machine's disk without starting it. */
	readonly readFile?: (
		workspaceId: WorkspaceId,
		path: string,
	) => Promise<Uint8Array | null>;
	readonly destroy: (workspaceId: WorkspaceId) => Promise<void>;
	readonly ensureRunning: (workspaceId: WorkspaceId) => Promise<WorkspaceId>;
	readonly isRunning: (workspaceId: WorkspaceId) => Promise<boolean>;
	/**
	 * Gives the machine at least this size in place: its files and what runs on
	 * it stay. A paused one stays paused. Providers without it make a machine
	 * at one size for good.
	 */
	readonly growMachine?: (
		workspaceId: WorkspaceId,
		size: MachineSizeId,
		userId: string,
	) => Promise<MachineChange>;
	/** Seconds the machine has run in its whole life; null when its provider does not say. */
	readonly runSeconds?: (workspaceId: WorkspaceId) => Promise<number | null>;
	readonly exposeHttp: (
		workspaceId: WorkspaceId,
		port: number,
		hostname: string,
	) => Promise<string>;
	/** Like exposeHttp, optionally behind a forward-auth check, and replacing superseded routes. */
	readonly publishHttpRoute?: (
		workspaceId: WorkspaceId,
		route: { hostname: string; port: number; forwardAuthId?: string },
	) => Promise<{ origin: string; ruleId: string }>;
	readonly listHttpRoutes?: (
		workspaceId: WorkspaceId,
	) => Promise<readonly VmEdgeRoute[]>;
	/** Deletes this app's routes of these kinds (optionally one port's); returns how many. */
	readonly withdrawHttpRoutes?: (
		workspaceId: WorkspaceId,
		kinds: readonly VmEdgeRouteKind[],
		port?: number,
	) => Promise<number>;
	/** Id of the account's forward-auth config at this URL, created on first use. */
	readonly ensureEdgeAuthorizer?: (config: {
		url: string;
		headers: Record<string, string>;
		protectedCookies: string[];
	}) => Promise<string>;
	readonly destroyOrphans: (slugPrefix: string) => Promise<readonly string[]>;
	readonly snapshotEnvironment: (
		workspaceId: WorkspaceId,
		slug: string,
		/** The project's size: the template's disk is grown to it first, so copies need no disk grow. */
		sizeId?: MachineSizeId,
	) => Promise<string>;
	readonly provisionSession: (
		slug: string,
		snapshotId: string,
		machineSize?: MachineSizeId,
		options?: {
			/** The caller can place the chat elsewhere: a create refused at the provider's running cap fails at once. */
			readonly giveUpAtRunningCap?: boolean;
		},
	) => Promise<WorkspaceId>;
	/**
	 * Forks a running VM (memory and disk) into a new VM with this slug, for
	 * a writer subagent; secrets are kept (fork-vm.ts). Providers without
	 * live snapshots leave it out and writers are refused.
	 */
	readonly forkWorkspace?: (
		source: WorkspaceId,
		slug: string,
		machineSize?: MachineSizeId,
	) => Promise<{ vm: WorkspaceId; forkMs: number }>;
	/**
	 * Identities that may only run commands on one VM as one Linux user, for
	 * the Claude runner box's workspace tools (claude-box-tool-grant.ts).
	 * `mint` has `record` store the identity's id before it gets any
	 * permission or token (false: grant nothing, null). Providers without it
	 * leave those tools on the edge.
	 */
	readonly boxToolIdentities?: {
		readonly mint: (
			workspaceId: WorkspaceId,
			linuxUser: string,
			record: (identityId: string) => Promise<boolean>,
		) => Promise<{ identityId: string; token: string } | null>;
		readonly revoke: (identityId: string) => Promise<void>;
	};
}
