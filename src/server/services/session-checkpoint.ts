import { createHash, randomUUID } from "node:crypto";
import { failureCause } from "#/domain/api-turn-failure";
import {
	checkpointForProvider,
	checkpointRepositoryPaths,
} from "#/domain/checkpoint-paths";
import { WorkspaceId } from "#/domain/ids";
import {
	DEFAULT_MACHINE_PROVIDER,
	type MachineProviderKind,
} from "#/domain/machine-provider";
import { posixShellQuoted } from "#/domain/posix-command";
import { repositoriesForProject } from "#/domain/projects";
import { sharesParentMachine } from "#/domain/subagent";
import {
	agentSessionItemsFingerprint,
	agentSessionMetadataForOwner,
} from "../adapters/agent-sessions";
import { otherRunningTurnOnMachine } from "../adapters/api-turns";
import { markMachineReleased } from "../adapters/archive";
import {
	exportGuestCheckpoint,
	restoreGuestCheckpoint,
} from "../adapters/checkpoints/guest";
import {
	type CheckpointRunClaim,
	type CheckpointStage,
	checkpointForSession,
	clearCheckpointFailure,
	confirmUnchangedCheckpoint,
	recordCheckpointFailure,
	saveSessionCheckpoint,
} from "../adapters/checkpoints/records";
import {
	downloadCheckpoint,
	removeCheckpoint,
	uploadCheckpoint,
} from "../adapters/checkpoints/storage";
import { projectForOwner } from "../adapters/projects";
import { machinesForAgentSession } from "./session-workspace-machines";
import { pauseVmAtWorkEnd } from "./thinking-pause";
import type { WorkspaceMachines } from "./workspace-machines";

/** Freestyle says the machine no longer exists. */
export function machineGone(error: unknown) {
	const text = String(failureCause(error) ?? "");
	return /404/.test(text) && /not found: vm /i.test(text);
}

function host(machines: WorkspaceMachines, id: string) {
	const workspaceId = WorkspaceId(id);
	return {
		exec: (command: string, timeout: number) =>
			machines.exec(workspaceId, command, timeout),
		writeTextFile: (path: string, text: string) =>
			machines.writeTextFile(workspaceId, path, text),
		readTextFile: (path: string) => machines.readTextFile(workspaceId, path),
	};
}

export type CaptureOptions = {
	/**
	 * Pauses a VM the capture had to wake once it is done, so a VM paused at
	 * its turn's end is not left running until the idle timeout. Never throws
	 * into the capture (pauseVmAtWorkEnd).
	 */
	readonly pauseAgain?: (vm: WorkspaceId) => Promise<unknown>;
};

/** No turn of the capture's own: every running turn on the VM keeps it running. */
const NO_TURN = "00000000-0000-0000-0000-000000000000";

/** The capture's pauseAgain: the turn-end pause, guards and switch included. */
export function pausingAgainAfterCapture(
	machines: WorkspaceMachines,
	userId: string,
): CaptureOptions {
	return {
		pauseAgain: (vm) =>
			pauseVmAtWorkEnd({
				vm,
				machines,
				otherTurnOnMachine: (target) =>
					otherRunningTurnOnMachine(userId, NO_TURN, target),
				trigger: "checkpoint",
			}),
	};
}

/**
 * Queue-owned capture only after a turn settles. Never wake machines on ordinary UI reads.
 * A failure is recorded with its stage and backs off the per-minute backstop.
 */
export async function captureSessionCheckpoint(
	machines: WorkspaceMachines,
	userId: string,
	sessionId: string,
	/** The caller reads the stage a capture reached when it gives up waiting on it. */
	progress: { stage: CheckpointStage } = { stage: "wake" },
	options: CaptureOptions = {},
) {
	try {
		await captureSessionCheckpointStages(
			machines,
			userId,
			sessionId,
			progress,
			options,
		);
	} catch (error) {
		// Only the stage is stored; the redacted cause goes to the logs.
		console.warn("Session checkpoint failed", {
			stage: progress.stage,
			sessionId,
			cause: failureCause(error),
		});
		// The machine was deleted: nothing to capture until a turn gives the
		// chat a new one (each try woke nothing but failed again, for days).
		if (progress.stage === "wake" && machineGone(error)) {
			await markMachineReleased(userId, sessionId).catch(() => undefined);
			return;
		}
		await recordCheckpointFailure(
			sessionId,
			progress.stage,
			error instanceof Error && error.name === "CheckpointTooLarge",
		).catch(() => undefined);
		throw error;
	}
	await clearCheckpointFailure(sessionId);
}

async function captureSessionCheckpointStages(
	machines: WorkspaceMachines,
	userId: string,
	sessionId: string,
	progress: { stage: CheckpointStage },
	options: CaptureOptions,
) {
	const session = await agentSessionMetadataForOwner(userId, sessionId);
	if (!session?.providerRef || session.turnStatus === "running") return;
	const fingerprint = await agentSessionItemsFingerprint(userId, sessionId);
	const previous = await checkpointForSession(userId, sessionId);
	const project = await projectForOwner(userId, session.projectId);
	if (!project) return;
	const selected = machinesForAgentSession(machines, session);
	const vm = WorkspaceId(session.providerRef);
	const wokePausedVm =
		options.pauseAgain !== undefined &&
		!(await selected.isRunning(vm).catch(() => true));
	await selected.ensureRunning(vm);
	try {
		// Where the repositories live on this chat's machine (/workspace on EC2).
		const paths = sharesParentMachine(session)
			? []
			: checkpointRepositoryPaths(
					repositoriesForProject(project),
					project.fullName,
					session.machineProvider ?? DEFAULT_MACHINE_PROVIDER,
				);
		const transfer = `/tmp/ytimesy-checkpoint-${randomUUID()}`;
		progress.stage = "export";
		let workspace: string | null = await exportGuestCheckpoint(
			host(selected, session.providerRef),
			paths,
			null,
			transfer,
		);
		const workspaceSha256 = createHash("sha256")
			.update(workspace)
			.digest("hex");
		// Only legacy checkpoints carry runner state worth retaining, so only they
		// are downloaded; the workspace comparison uses the stored hash.
		const native = previous?.runner_id
			? ((
					JSON.parse(
						await downloadCheckpoint(userId, sessionId, previous.object_path),
					) as { native?: unknown }
				).native ?? null)
			: null;
		const latest = await agentSessionMetadataForOwner(userId, sessionId);
		if (
			!latest ||
			latest.turnStatus === "running" ||
			latest.providerRef !== session.providerRef ||
			(await agentSessionItemsFingerprint(userId, sessionId)) !== fingerprint
		) {
			progress.stage = "advanced";
			throw new Error(
				"Conversation advanced while capturing its checkpoint; retrying.",
			);
		}
		// Transcript equality says nothing about terminal edits. Deduplicate only a fresh file capture.
		if (
			previous?.executor_id === session.providerRef &&
			previous.turn_fingerprint === fingerprint &&
			previous.workspace_sha256 === workspaceSha256
		) {
			await confirmUnchangedCheckpoint(userId, sessionId, fingerprint);
			return;
		}
		progress.stage = "upload";
		const payload = JSON.stringify({ workspace, native });
		// The guest's payload can be 20 MB; only its wrapped copy is needed from here.
		workspace = null;
		const path = await uploadCheckpoint(
			userId,
			sessionId,
			randomUUID(),
			payload,
		);
		progress.stage = "save";
		try {
			await saveSessionCheckpoint({
				userId,
				sessionId,
				path,
				fingerprint,
				executorId: session.providerRef,
				runnerId: previous?.runner_id ?? null,
				workspaceSha256,
			});
		} catch (error) {
			await removeCheckpoint(path).catch(() => undefined);
			throw error;
		}
		if (previous) await removeCheckpoint(previous.object_path);
	} finally {
		if (wokePausedVm) await options.pauseAgain?.(vm).catch(() => undefined);
	}
}

/**
 * Restores a chat's saved work onto a new machine of `target` (a lost EC2
 * workspace is restored onto a Freestyle copy): each repository goes where it
 * lives on that machine, whichever provider captured it.
 */
export async function restoreSessionWorkspace(
	machines: WorkspaceMachines,
	userId: string,
	sessionId: string,
	newId: string,
	target: MachineProviderKind = DEFAULT_MACHINE_PROVIDER,
) {
	const checkpoint = await checkpointForSession(userId, sessionId);
	const session = await agentSessionMetadataForOwner(userId, sessionId);
	if (!checkpoint || !session || sharesParentMachine(session))
		throw new Error(
			"No recoverable workspace checkpoint exists for this conversation.",
		);
	const project = await projectForOwner(userId, session.projectId);
	if (!project) throw new Error("Project unavailable.");
	const payload = JSON.parse(
		await downloadCheckpoint(userId, sessionId, checkpoint.object_path),
	);
	const repositories = repositoriesForProject(project);
	const paths = checkpointRepositoryPaths(
		repositories,
		project.fullName,
		target,
	);
	await restoreGuestCheckpoint(
		host(machines, newId),
		checkpointForProvider(
			payload.workspace,
			repositories,
			project.fullName,
			target,
		),
		paths,
		null,
		`/tmp/ytimesy-restore-${randomUUID()}`,
	);
	for (const [index, repo] of repositories.entries()) {
		const result = await machines.exec(
			WorkspaceId(newId),
			`git -C ${posixShellQuoted(paths[index] ?? "")} remote add origin ${posixShellQuoted(`https://github.com/${repo.fullName}.git`)}`,
			15_000,
		);
		if (result.exitCode !== 0)
			throw new Error("Could not restore the repository remote.");
	}
}

/** A capture that outlives this is given up on (its VM and upload are the wait). */
export const CHECKPOINT_RUN_LIMIT_MS = 5 * 60_000;
/** Captures running at once across the whole fleet (each holds a VM awake). */
export const CHECKPOINT_MAX_ACTIVE_RUNS = 3;
/** Captures one cron tick starts, so a backlog drains over ticks, not in one. */
export const CHECKPOINT_STARTS_PER_TICK = 2;
/** Sessions one tick looks at while finding that many free ones. */
const CHECKPOINT_CANDIDATES_PER_TICK = 8;

type CheckpointRunDeps = {
	claim(sessionId: string, leaseId: string): Promise<CheckpointRunClaim>;
	release(sessionId: string, leaseId: string): Promise<void>;
	capture(
		userId: string,
		sessionId: string,
		progress: { stage: CheckpointStage },
	): Promise<void>;
	recordFailure(sessionId: string, stage: CheckpointStage): Promise<void>;
	limitMs?: number;
};

/**
 * Captures the sessions the per-minute backstop found, inside the Worker that
 * runs the cron: a Worker is billed for CPU, not for the minutes it waits on a
 * VM and an upload, and a Durable Object per capture was billed for all of it.
 * One run per session (an in-flight lease) and a fleet-wide cap keep
 * overlapping ticks from piling up; a crashed run's lease expires and the
 * session is found again. Returns the sessions it could not hand to a lease
 * holder ("unavailable": lease table missing), so the caller can fall back.
 */
export async function runSessionCheckpoints(
	sessions: readonly { user_id: string; id: string }[],
	deps: CheckpointRunDeps,
	/** A wave of the eviction pass starts as many as the fleet-wide cap allows. */
	limits: { starts?: number; candidates?: number } = {},
): Promise<{
	started: number;
	unavailable: { user_id: string; id: string }[];
}> {
	const limitMs = deps.limitMs ?? CHECKPOINT_RUN_LIMIT_MS;
	const runs: Promise<void>[] = [];
	const unavailable: { user_id: string; id: string }[] = [];
	const starts = limits.starts ?? CHECKPOINT_STARTS_PER_TICK;
	for (const session of sessions.slice(
		0,
		limits.candidates ?? CHECKPOINT_CANDIDATES_PER_TICK,
	)) {
		if (runs.length >= starts) break;
		const leaseId = randomUUID();
		const claim = await deps.claim(session.id, leaseId);
		if (claim.kind === "unavailable") {
			unavailable.push(session);
			continue;
		}
		if (claim.kind === "busy") continue;
		runs.push(
			(async () => {
				const progress: { stage: CheckpointStage } = { stage: "wake" };
				let timer: ReturnType<typeof setTimeout> | undefined;
				try {
					const outcome = await Promise.race([
						deps
							.capture(session.user_id, session.id, progress)
							.then(() => "done" as const),
						new Promise<"limit">((resolve) => {
							timer = setTimeout(() => resolve("limit"), limitMs);
						}),
					]);
					// The capture cannot be cancelled: stop waiting, back the
					// session off like a failure, and let its lease run out.
					if (outcome === "limit") {
						console.warn("Session checkpoint ran past its limit.", {
							sessionId: session.id,
							stage: progress.stage,
						});
						await deps
							.recordFailure(session.id, progress.stage)
							.catch(() => undefined);
						return;
					}
				} catch {
					// captureSessionCheckpoint recorded the failure and logged its cause.
				} finally {
					clearTimeout(timer);
				}
				await deps.release(session.id, leaseId).catch(() => undefined);
			})(),
		);
	}
	await Promise.all(runs);
	return { started: runs.length, unavailable };
}

/** Time after which the eviction pass starts no new wave of captures. */
export const CHECKPOINT_WAVES_BUDGET_MS = 6 * 60_000;

/**
 * The eviction pass's captures: waves of CHECKPOINT_MAX_ACTIVE_RUNS at a time
 * (the fleet-wide cap), each wave awaited, so about 10 machines are handled
 * in one pass instead of the per-minute backstop's 2. No new wave starts once
 * the budget is spent; the sessions left are found again next pass. Returns
 * the sessions the lease table could not take, for the caller's fallback.
 */
export async function runSessionCheckpointWaves(
	sessions: readonly { user_id: string; id: string }[],
	deps: CheckpointRunDeps,
	options: { budgetMs?: number } = {},
) {
	const budgetMs = options.budgetMs ?? CHECKPOINT_WAVES_BUDGET_MS;
	const startedAt = Date.now();
	const unavailable: { user_id: string; id: string }[] = [];
	let started = 0;
	for (let at = 0; at < sessions.length; at += CHECKPOINT_MAX_ACTIVE_RUNS) {
		if (Date.now() - startedAt >= budgetMs) break;
		const wave = await runSessionCheckpoints(
			sessions.slice(at, at + CHECKPOINT_MAX_ACTIVE_RUNS),
			deps,
			{
				starts: CHECKPOINT_MAX_ACTIVE_RUNS,
				candidates: CHECKPOINT_MAX_ACTIVE_RUNS,
			},
		);
		started += wave.started;
		unavailable.push(...wave.unavailable);
	}
	return { started, unavailable };
}
