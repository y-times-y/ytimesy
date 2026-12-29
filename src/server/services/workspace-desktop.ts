import { Effect } from "effect";
import { copiedAgentMachineRef } from "#/domain/agent-session";
import { failureMessage } from "#/domain/failure-message";
import { WorkspaceId } from "#/domain/ids";
import type { MachineProviderKind } from "#/domain/machine-provider";
import { workspaceEnvironmentIsReady } from "#/domain/project-workspace";
import {
	desktopClientViewerUrl,
	desktopPortIsListening,
	desktopRemoteOrigin,
	desktopStartFailureReason,
	START_HARNESS_BEFORE_DESKTOP,
	type WorkspaceDesktop,
} from "#/domain/workspace-desktop";
import {
	DESKTOP_WALLPAPER_B64_PATH,
	desktopWallpaperBase64,
} from "#/server/adapters/freestyle/desktop-wallpaper";
import {
	DESKTOP_CREDENTIAL_DROP_SETUP,
	DESKTOP_PRIVATE_READY,
	DESKTOP_VIEWER_CREDENTIAL_PATH,
	DESKTOP_VNC_PASSWORD_PATH,
	ENSURE_WORKSPACE_DESKTOP,
	probeWorkspaceDesktop,
	START_WORKSPACE_DESKTOP,
} from "#/server/adapters/freestyle/start-desktop";
import { readyWorkspaceForOwner } from "#/server/adapters/workspaces";
import type { RemoteSocket } from "#/server/sockets/client-socket";
import { ec2WorkspaceMachinesFromEnv } from "../adapters/ec2-workspace/live";
import { readPreparedCheckoutDirectory } from "../adapters/prepared-checkout";
import {
	bindAgentSessionMachine,
	peekAgentSessionMachine,
} from "./agent-session-machine";
import { detachedFromTurn } from "./machine-call-signal";
import {
	desktopEdgeHostname,
	desktopViewerAuthorization,
	desktopViewerCredential,
	desktopViewerCredentialDigest,
	desktopVncPassword,
} from "./vm-edge-keys";
import type { WorkspaceMachines } from "./workspace-machines";

export type DesktopScope = {
	readonly userId: string;
	readonly projectId?: string;
	readonly sessionId?: string;
};

/**
 * Recovers a running desktop on the prepared project VM, or returns the
 * last in-memory status for this owner and project.
 */
export function readWorkspaceDesktop(
	machines: WorkspaceMachines,
	scope: DesktopScope,
): Effect.Effect<WorkspaceDesktop> {
	return Effect.gen(function* () {
		const key = scopeKey(scope);
		const cached = clientFacingDesktop(desktopFor(key), scope);
		if (cached.status === "running" && cached.viewerUrl) return cached;
		const recovered = yield* recoverRunningDesktop(machines, scope);
		if (recovered) {
			desktops.set(key, recovered);
			return clientFacingDesktop(recovered, scope);
		}
		return cached;
	});
}

/**
 * Writes the ytimesy wallpaper, starts the shared X desktop, and maps the
 * display through a same-origin viewer. Chrome install continues in the
 * background so Connect is not blocked.
 */
/**
 * Makes sure this chat has its own machine and that it is running: a new or
 * forked chat gets a copy of the project's machine on first use (a minute or
 * two), and an asleep one is started. Null when the project isn't ready yet.
 */
export function ensureSessionMachine(
	machines: WorkspaceMachines,
	scope: DesktopScope,
): Effect.Effect<string | null, unknown> {
	return Effect.gen(function* () {
		if (!scope.projectId) return null;
		const projectId = scope.projectId;
		const [workspace, peeked] = yield* Effect.tryPromise(() =>
			Promise.all([
				readyWorkspaceForOwner(scope.userId, projectId),
				peekAgentSessionMachine({
					userId: scope.userId,
					projectId,
					sessionId: scope.sessionId,
				}),
			]),
		);
		// A chat started during setup has its own machine before the template.
		if (
			!workspace ||
			(!workspaceEnvironmentIsReady(workspace) && !peeked.providerRef)
		)
			return null;
		const existing = peeked.session;
		if (!existing) return null;
		let providerRef = chatMachineRef(existing.machineProvider, {
			sessionProviderRef: peeked.providerRef,
			templateProviderRef: workspace.providerRef,
		});
		if (!providerRef && !peeked.providerRef) {
			const bound = yield* Effect.tryPromise(() =>
				bindAgentSessionMachine(machines, {
					userId: scope.userId,
					projectId: scope.projectId as string,
					harness: existing.harness,
					sessionId: existing.id,
				}),
			);
			providerRef = chatMachineRef(existing.machineProvider, {
				sessionProviderRef: bound.providerRef,
				templateProviderRef: workspace.providerRef,
			});
		}
		if (!providerRef) return null;
		const ref = providerRef;
		yield* Effect.tryPromise(() => machines.ensureRunning(WorkspaceId(ref)));
		return ref;
	});
}

/**
 * Starts this chat's machine when it has one and it is asleep, so a terminal
 * or desktop opened next connects without that wait. Never creates one.
 *
 * `readFiles`: the machine slept for long, so its disk reads slowly the first
 * time (a start took 1 s, the checkout's git reads after it 16 s and `id` 9 s
 * on 2026-12-28). What a turn reads first is read once now, changing nothing.
 */
export function resumeSessionMachine(
	machines: Pick<WorkspaceMachines, "ensureRunning" | "exec">,
	scope: DesktopScope,
	options: { readonly readFiles?: boolean } = {},
): Effect.Effect<boolean, unknown> {
	return Effect.gen(function* () {
		const ref = yield* Effect.tryPromise(() => peekSessionMachineRef(scope));
		if (!ref) return false;
		const vm = yield* Effect.tryPromise(() =>
			machines.ensureRunning(WorkspaceId(ref)),
		);
		const { sessionId } = scope;
		if (options.readFiles && sessionId)
			yield* Effect.tryPromise(async () => {
				const directory = await readPreparedCheckoutDirectory(
					scope.userId,
					sessionId,
					scope.projectId ?? null,
				);
				if (directory)
					await machines.exec(vm, readAheadCommand(directory), 60_000);
			}).pipe(Effect.catch(() => Effect.void));
		return true;
	});
}

/** Reads what a turn reads first; takes no git lock and writes nothing. */
function readAheadCommand(directory: string) {
	const path = `'${directory.replaceAll("'", "'\\''")}'`;
	return `id -un >/dev/null; cd -- ${path} && GIT_OPTIONAL_LOCKS=0 git status --porcelain >/dev/null 2>&1; true`;
}

export function startWorkspaceDesktop(
	machines: WorkspaceMachines,
	scope: DesktopScope,
): Effect.Effect<WorkspaceDesktop> {
	return Effect.gen(function* () {
		const key = scopeKey(scope);
		const providerRef = yield* ensureSessionMachine(machines, scope);
		if (!providerRef || !scope.projectId) {
			return {
				status: "failed" as const,
				reason: START_HARNESS_BEFORE_DESKTOP,
			};
		}
		desktops.set(key, { status: "starting" });
		// The route does not depend on the processes; publishing it alongside
		// saves a round trip. A failed start leaves a route nothing answers.
		const published = Effect.runPromise(
			Effect.result(
				Effect.tryPromise(() => publishDesktopViewer(machines, providerRef)),
			),
		);
		const started = yield* Effect.tryPromise(() =>
			ensureDesktopProcesses(machines, providerRef),
		);
		if (started.exitCode !== 0) {
			const failed: WorkspaceDesktop = {
				status: "failed",
				reason: desktopStartFailureReason(
					new Error(
						(started.stderr || started.stdout).trim() ||
							"Desktop failed to start.",
					),
				),
			};
			desktops.set(key, failed);
			return failed;
		}
		yield* Effect.promise(() => published);
		remotes.set(key, providerRef);
		const running = clientFacingDesktop(
			{
				status: "running",
				viewerUrl: desktopClientViewerUrl({
					projectId: scope.projectId as string,
					sessionId: scope.sessionId,
				}),
				display: ":0",
				message: "You and the agent share this desktop.",
			},
			scope,
		);
		desktops.set(key, running);
		return running;
	}).pipe(
		Effect.catch((cause) => {
			console.error("desktop start failed", failureMessage(cause));
			const failed: WorkspaceDesktop = {
				status: "failed",
				reason: desktopStartFailureReason(cause),
			};
			desktops.set(scopeKey(scope), failed);
			return Effect.succeed(failed);
		}),
	);
}

export async function ensureDesktopProcesses(
	machines: Pick<WorkspaceMachines, "exec" | "writeTextFile">,
	providerRef: string,
) {
	const id = WorkspaceId(providerRef);
	const probe = await machines.exec(
		id,
		probeWorkspaceDesktop(desktopViewerCredentialDigest(providerRef)),
		15_000,
	);
	if (probe.exitCode === 0 && desktopPortIsListening(probe.stdout))
		return probe;
	// Independent provider calls run together: each is a 0.4-1 s round trip.
	// The credential goes only into the builder's verified 0700 directory;
	// one another user created or linked first is refused.
	const [, drop] = await Promise.all([
		machines.writeTextFile(
			id,
			DESKTOP_WALLPAPER_B64_PATH,
			desktopWallpaperBase64(),
		),
		machines.exec(id, DESKTOP_CREDENTIAL_DROP_SETUP, 15_000),
	]);
	if (drop.exitCode !== 0 || !drop.stdout.includes(DESKTOP_PRIVATE_READY))
		throw new Error(
			`The desktop's private directory could not be secured: ${drop.stderr.slice(-300)}`,
		);
	await Promise.all([
		machines.writeTextFile(
			id,
			DESKTOP_VIEWER_CREDENTIAL_PATH,
			desktopViewerCredential(providerRef),
		),
		machines.writeTextFile(
			id,
			DESKTOP_VNC_PASSWORD_PATH,
			desktopVncPassword(providerRef),
		),
	]);
	return machines.exec(id, START_WORKSPACE_DESKTOP, 300_000);
}

/** Publishes the VM's viewer port under its keyed name, replacing any older desktop route. */
export function publishDesktopViewer(
	machines: Pick<WorkspaceMachines, "exposeHttp">,
	providerRef: string,
) {
	return machines.exposeHttp(
		WorkspaceId(providerRef),
		6080,
		desktopEdgeHostname(providerRef),
	);
}

export async function withdrawDesktopViewer(
	machines: Pick<WorkspaceMachines, "withdrawHttpRoutes">,
	providerRef: string,
) {
	return (
		(await machines.withdrawHttpRoutes?.(WorkspaceId(providerRef), ["desk"])) ??
		0
	);
}

export type DesktopRemote = {
	readonly origin: string;
	/** websockify's BasicHTTPAuth header; only the server relay holds it. */
	readonly authorization: string;
	/**
	 * Opens the viewer at `path` itself, for a machine whose viewer is not on
	 * an edge route (an EC2 workspace's is reached through its host). Absent,
	 * the relay connects to `origin`.
	 */
	readonly open?: (path: string) => Promise<RemoteSocket>;
};

const DESKTOP_VIEWER_PORT = 6080;

function desktopRemoteFor(
	providerRef: string,
	provider: MachineProviderKind,
): DesktopRemote {
	const authorization = desktopViewerAuthorization(providerRef);
	const ec2 = provider === "ec2" ? ec2WorkspaceMachinesFromEnv() : null;
	return {
		origin: desktopRemoteOrigin(desktopEdgeHostname(providerRef)),
		authorization,
		...(ec2
			? {
					open: (path: string) =>
						ec2.openPortSocket(
							WorkspaceId(providerRef),
							DESKTOP_VIEWER_PORT,
							path || "/",
							{ headers: { authorization }, protocols: ["binary"] },
						),
				}
			: {}),
	};
}

/**
 * Probe a guest that is already running. Do not start a paused VM just to
 * learn that Desktop is stopped — that burns vCPU-hours on chat switch.
 */
export async function desktopFromRunningGuest(
	machines: Pick<WorkspaceMachines, "isRunning" | "exec">,
	providerRef: string,
): Promise<WorkspaceDesktop | null> {
	const running = await machines.isRunning(WorkspaceId(providerRef));
	if (!running) return null;
	return desktopServing(machines, providerRef);
}

/** The desktop on a guest known to be running, or null when it is not serving. */
async function desktopServing(
	machines: Pick<WorkspaceMachines, "exec">,
	providerRef: string,
): Promise<WorkspaceDesktop | null> {
	const probe = await machines.exec(
		WorkspaceId(providerRef),
		probeWorkspaceDesktop(desktopViewerCredentialDigest(providerRef)),
		15_000,
	);
	if (!desktopPortIsListening(`${probe.stdout}\n${probe.stderr}`)) return null;
	return {
		status: "running",
		viewerUrl: null,
		display: ":0",
		message: "You and the agent share this desktop.",
	};
}

export async function resolveDesktopRemote(
	scope: DesktopScope,
	/**
	 * Wakes the machine first. An idle chat machine pauses (its desktop
	 * keeps running inside) and its viewer route stops answering until then.
	 */
	machines?: Pick<WorkspaceMachines, "ensureRunning">,
): Promise<DesktopRemote | null> {
	const { providerRef, provider } = await peekSessionMachine(scope);
	if (!providerRef) return null;
	remotes.set(scopeKey(scope), providerRef);
	await machines?.ensureRunning(WorkspaceId(providerRef));
	return desktopRemoteFor(providerRef, provider);
}

/**
 * The machine a chat's desktop, terminal and previews use: its own, or (on
 * Freestyle) the project's template until it has one. An EC2 chat never
 * falls back to the template, which is a Freestyle machine.
 */
function chatMachineRef(
	provider: MachineProviderKind | undefined,
	refs: {
		sessionProviderRef: string | null;
		templateProviderRef: string | null;
	},
) {
	return provider === "ec2"
		? refs.sessionProviderRef
		: copiedAgentMachineRef(refs);
}

/** The owner's chat machine for this scope and its provider, without creating or starting it. */
async function peekSessionMachine(scope: DesktopScope): Promise<{
	providerRef: string | null;
	provider: MachineProviderKind;
}> {
	if (!scope.projectId) return { providerRef: null, provider: "freestyle" };
	const [workspace, peeked] = await Promise.all([
		readyWorkspaceForOwner(scope.userId, scope.projectId),
		peekAgentSessionMachine({
			userId: scope.userId,
			projectId: scope.projectId,
			sessionId: scope.sessionId,
		}),
	]);
	if (scope.sessionId && peeked.session?.projectId !== scope.projectId)
		return { providerRef: null, provider: "freestyle" };
	const provider = peeked.session?.machineProvider ?? "freestyle";
	return {
		provider,
		providerRef: chatMachineRef(provider, {
			sessionProviderRef: peeked.providerRef,
			templateProviderRef: workspace?.providerRef ?? null,
		}),
	};
}

/** The owner's chat machine for this scope, without creating or starting it. */
export async function peekSessionMachineRef(scope: DesktopScope) {
	return (await peekSessionMachine(scope)).providerRef;
}

function recoverRunningDesktop(
	machines: WorkspaceMachines,
	scope: DesktopScope,
): Effect.Effect<WorkspaceDesktop | null> {
	return Effect.gen(function* () {
		if (!scope.projectId) return null;
		const projectId = scope.projectId;
		const [workspace, peeked] = yield* Effect.tryPromise(() =>
			Promise.all([
				readyWorkspaceForOwner(scope.userId, projectId),
				peekAgentSessionMachine({
					userId: scope.userId,
					projectId,
					sessionId: scope.sessionId,
				}),
			]),
		);
		const providerRef = chatMachineRef(peeked.session?.machineProvider, {
			sessionProviderRef: peeked.providerRef,
			templateProviderRef: workspace?.providerRef ?? null,
		});
		if (!providerRef) return null;
		const running = yield* Effect.tryPromise(() =>
			machines.isRunning(WorkspaceId(providerRef)),
		);
		if (!running) {
			// Asleep: take the viewer route down so no request to it wakes the
			// machine; a start republishes it. A running machine keeps its route
			// even when nothing serves yet: a start publishes it while the
			// desktop comes up, and withdrawing then raced that start.
			remotes.delete(scopeKey(scope));
			yield* Effect.tryPromise(() =>
				withdrawDesktopViewer(machines, providerRef),
			).pipe(Effect.catch(() => Effect.void));
			return null;
		}
		const recovered = yield* Effect.tryPromise(() =>
			desktopServing(machines, providerRef),
		);
		if (!recovered) return null;
		remotes.set(scopeKey(scope), providerRef);
		// Not awaited: plain machine calls, so a turn's Stop never cuts them off.
		void detachedFromTurn(() =>
			machines.exec(
				WorkspaceId(providerRef),
				ENSURE_WORKSPACE_DESKTOP,
				120_000,
			),
		).catch(() => undefined);
		void detachedFromTurn(() =>
			publishDesktopViewer(machines, providerRef),
		).catch(() => undefined);
		return clientFacingDesktop(recovered, scope);
	}).pipe(Effect.catch(() => Effect.succeed(null)));
}

const desktops = new Map<string, WorkspaceDesktop>();
/** Scope → the VM whose desktop the relay connects to. */
const remotes = new Map<string, string>();

function scopeKey(scope: DesktopScope) {
	return `${scope.userId}:${scope.projectId ?? ""}:${scope.sessionId ?? ""}`;
}

function desktopFor(key: string): WorkspaceDesktop {
	return desktops.get(key) ?? { status: "stopped" };
}

function clientFacingDesktop(
	desktop: WorkspaceDesktop,
	scope: DesktopScope,
): WorkspaceDesktop {
	if (desktop.status !== "running") return desktop;
	const providerRef = remotes.get(scopeKey(scope));
	return {
		...desktop,
		// Only the owner's viewer gets the VNC password (this scope is theirs).
		...(providerRef ? { viewerPassword: desktopVncPassword(providerRef) } : {}),
		viewerUrl: scope.projectId
			? desktopClientViewerUrl({
					projectId: scope.projectId,
					sessionId: scope.sessionId,
				})
			: null,
		message: "You and the agent share this desktop.",
	};
}
