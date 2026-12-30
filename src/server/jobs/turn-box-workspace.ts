import { WorkspaceId } from "#/domain/ids";
import type { VmPlanResponse } from "../../domain/turn-box-vm-protocol";
import type { AgentSessionRecord } from "../adapters/agent-sessions";
import type { AgentToolWorkspace } from "../services/agent-tool-workspace";
import type { deferredApiTurnWorkspace } from "../services/api-turn-workspace";
import { untilAborted } from "../services/machine-call-signal";
import { machinesForAgentSession } from "../services/session-workspace-machines";
import type { WorkspaceMachines } from "../services/workspace-machines";

/**
 * Where the repository path note lives on the VM (the edge's `vm/ensure`
 * preparation writes it; same value as freestyle/clone-project's
 * PROJECT_CWD_PATH, repeated here so a box does not load that adapter).
 */
export const BOX_PROJECT_CWD_PATH = "/tmp/ytimesy-project-cwd";

type CheckoutNoteTiming = {
	elapsedMs: number;
	outcome: "ready" | "failed";
};

async function readPreparedDirectory(
	machines: WorkspaceMachines,
	vm: WorkspaceId,
	report: (timing: CheckoutNoteTiming) => void,
): Promise<string> {
	const startedAt = performance.now();
	let outcome: CheckoutNoteTiming["outcome"] = "failed";
	try {
		const cwd = (await machines.readTextFile(vm, BOX_PROJECT_CWD_PATH))?.trim();
		if (!cwd?.startsWith("/"))
			throw new Error("Prepared repository path is unavailable.");
		outcome = "ready";
		return cwd;
	} finally {
		try {
			report({ elapsedMs: performance.now() - startedAt, outcome });
		} catch {
			// Timing must not change the result of workspace preparation.
		}
	}
}

/**
 * A turn runner box's `deferredApiTurnWorkspace`: it prepares nothing. The
 * chat's VM was bound, started, checked out and its guest metadata blocked
 * by the edge (`vm/ensure` runs the same `deferredApiTurnWorkspace` there,
 * with the account key), so the box only asks `machines.ensureRunning()`
 * (one `vm/ensure` per turn, then free) and reads the repository path the
 * preparation left on the VM through the scoped guest identity.
 *
 * What the edge's preparation does that this does not report back: the
 * pinned new-chat
 * base for an early first request (`pinnedBase`, null), and the verification
 * baselines' timing. Subagents never run on a box (they are routed away),
 * so there is no shared-parent attach.
 *
 * Built per box run, with a warm-up: `warm` sends the edge's
 * `vm/ensure` as soon as the turn knows its chat (its lease is renewed),
 * instead of after the step's settings, routes and tools are read (2.8 s
 * at the median on a box, 10.5 s at p95, in the week to 2026-11-28). The
 * step's workspace then takes that request's answer instead of sending
 * another. A chat without a machine is not warmed (Y² has none; a new
 * chat's machine is made by its workspace as before), and a failed warm-up
 * is asked again by the workspace, so it never fails a turn by itself.
 */
export function boxTurnWorkspace(
	machines: WorkspaceMachines,
	reportCheckoutNote: (timing: CheckoutNoteTiming) => void = () => {},
) {
	let warming: Promise<WorkspaceId> | undefined;
	const take = async () => {
		const pending = warming;
		warming = undefined;
		return pending?.catch(() => undefined);
	};
	return {
		warm(owner: Pick<AgentSessionRecord, "providerRef">) {
			if (warming || !owner.providerRef) return;
			warming = machines.ensureRunning(WorkspaceId(owner.providerRef));
			warming.catch(() => {});
		},
		workspace: boxWorkspaceFrom(take, reportCheckoutNote),
	};
}

/** What a box asks of its machines beyond the interface: the edge's plan for a new chat. */
type PlanningMachines = WorkspaceMachines & {
	readonly plan?: () => Promise<VmPlanResponse>;
};

function boxWorkspaceFrom(
	warmed: () => Promise<WorkspaceId | undefined> | undefined,
	reportCheckoutNote: (timing: CheckoutNoteTiming) => void,
): typeof deferredApiTurnWorkspace {
	return (machines, owner, signal) => {
		// A new chat (no machine yet) learns its checkout's commit, path and hook file from the edge
		// while the VM is still starting, so its first request need not wait for the workspace. Any
		// failure is the old behaviour: no plan, the request waits.
		const planFor = () =>
			owner.providerRef || owner.parentSessionId
				? Promise.resolve(null)
				: (
						(machines as PlanningMachines).plan?.() ?? Promise.resolve(null)
					).catch(() => null);
		let prepared: Promise<AgentToolWorkspace> | undefined;
		const prepare = async (): Promise<AgentToolWorkspace> => {
			signal.throwIfAborted();
			// A machine can take a minute to wake: Stop does not wait for it.
			const running = async () =>
				(await warmed()) ??
				(await machines.ensureRunning(
					WorkspaceId(owner.providerRef ?? "pending"),
				));
			let vm = await untilAborted(running(), signal);
			signal.throwIfAborted();
			const scoped = machinesForAgentSession(machines, owner);
			const directory = () =>
				readPreparedDirectory(scoped, vm, reportCheckoutNote);
			// The machine may be gone since an earlier step: the refused read has
			// asked the edge for its replacement, which this takes.
			const cwd = await directory().catch(async (error: unknown) => {
				signal.throwIfAborted();
				const current = await untilAborted(running(), signal);
				if (current === vm) throw error;
				vm = current;
				return directory();
			});
			return {
				machines: scoped,
				vm,
				cwd,
				// The edge gave the chat another machine: the agent is told.
				...(owner.providerRef && vm !== owner.providerRef
					? { replacedFrom: owner.providerRef }
					: {}),
			};
		};
		const workspace = () => {
			signal.throwIfAborted();
			prepared ??= prepare();
			return prepared;
		};
		return Object.assign(workspace, {
			checkedOut: workspace,
			pinnedBase: async () => (await planFor())?.pinnedBase ?? null,
			plannedDirectory: async () => (await planFor())?.plannedDirectory ?? null,
			pinnedBaseFile: async (revision: string) => {
				const plan = await planFor();
				return plan?.pinnedBase === revision ? plan.hooksFile : null;
			},
		});
	};
}
