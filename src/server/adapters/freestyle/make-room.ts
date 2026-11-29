import type { Freestyle } from "freestyle";
import { WorkspaceId } from "#/domain/ids";
import { PLATFORM_LIMITS } from "#/domain/platform-limits";
import { attemptThinkingPause } from "#/server/services/thinking-pause";
import type { WorkspaceMachines } from "#/server/services/workspace-machines";
import { otherRunningTurnOnMachine } from "../api-turns";
import { NOT_CANARY_CHAT } from "../canary-chat";
import { database } from "../database";
import {
	type MakeRoom,
	makeRoomAtMostEvery,
	type RunningCapEvidence,
} from "./machine-failure";
import { WORKSPACE_METADATA_PURPOSE } from "./product-vm";

export type RunningProductMachine = {
	readonly id: string;
	readonly lastNetworkActivity?: string | null;
};

/** A running chat machine with no turn that may be paused to make room. */
export type MakeRoomCandidate = {
	readonly vm: WorkspaceId;
	readonly userId: string;
	/** Its last network activity (ms); 0 when the provider did not say. */
	readonly quietSince: number;
};

/**
 * Chat machines, among `$1`, every chat of which is not canary and has no
 * running or queued turn, with their owner. Never a template, build or
 * retention (snapshot/restore) machine.
 */
export const IDLE_SESSION_MACHINES_SQL = `select s.provider_ref, min(s.user_id) user_id from agent_session s
 where s.provider_ref = any($1::text[])
   and not exists (select 1 from workspace w where w.provider_ref=s.provider_ref)
   and not exists (select 1 from environment_build b where b.provider_ref=s.provider_ref)
   and not exists (select 1 from workspace_retention r where r.vm_id=s.provider_ref and r.phase<>'active')
 group by s.provider_ref
 having bool_and(${NOT_CANARY_CHAT} and s.turn_status not in ('running','queued') and s.status not in ('running','queued'))
 order by s.provider_ref`;

/** Running machines whose chats have no turn, longest idle first. */
export function makeRoomCandidates(
	running: readonly RunningProductMachine[],
	idleOwners: ReadonlyMap<string, string>,
): MakeRoomCandidate[] {
	return running
		.flatMap((machine) => {
			const userId = idleOwners.get(machine.id);
			if (userId === undefined) return [];
			const at = machine.lastNetworkActivity
				? Date.parse(machine.lastNetworkActivity)
				: 0;
			return [
				{
					vm: WorkspaceId(machine.id),
					userId,
					quietSince: Number.isFinite(at) ? at : 0,
				},
			];
		})
		.sort((a, b) => a.quietSince - b.quietSince);
}

/**
 * Tries the candidates in order until `max` paused or the deadline passed;
 * `tryPause` applies the thinking pause's guards, so a machine with a
 * background command, a terminal or a desktop viewer is skipped.
 */
export async function pauseIdleMachinesForRoom(deps: {
	readonly listRunning: () => Promise<readonly RunningProductMachine[]>;
	/** VM id to owner, for the given running VMs whose chats have no turn. */
	readonly idleSessionMachines: (
		vms: readonly string[],
	) => Promise<ReadonlyMap<string, string>>;
	readonly tryPause: (
		candidate: MakeRoomCandidate,
		current: () => boolean,
	) => Promise<"paused" | "skipped" | "overtaken">;
	readonly max: number;
	readonly deadline: () => boolean;
}): Promise<number> {
	const running = await deps.listRunning();
	if (!running.length) return 0;
	const candidates = makeRoomCandidates(
		running,
		await deps.idleSessionMachines(running.map((machine) => machine.id)),
	);
	let paused = 0;
	for (const candidate of candidates) {
		if (paused >= deps.max || deps.deadline()) break;
		const current = () => !deps.deadline();
		if ((await deps.tryPause(candidate, current)) === "paused") paused++;
	}
	return paused;
}

async function idleSessionMachineOwners(vms: readonly string[]) {
	const result = await database().query<{
		provider_ref: string;
		user_id: string;
	}>(IDLE_SESSION_MACHINES_SQL, [vms]);
	return new Map(result.rows.map((row) => [row.provider_ref, row.user_id]));
}

/** The last fleet observation's count of running Freestyle machines. */
export type FleetRunningReading = {
	readonly at: Date;
	readonly platformRunning: number;
};

/** A fleet reading older than this says nothing about the running cap now. */
const FLEET_READING_FRESH_MS = 30 * 60_000;

/** Whether a fresh fleet reading has the platform at its running cap, less the reserve. */
export function fleetAtRunningCap(
	reading: FleetRunningReading | null,
	now: Date,
): boolean {
	if (!reading || now.getTime() - reading.at.getTime() > FLEET_READING_FRESH_MS)
		return false;
	return (
		reading.platformRunning >=
		PLATFORM_LIMITS.platformRunningCap - PLATFORM_LIMITS.platformReserve
	);
}

/**
 * Runs the pass for a refusal the provider named the running cap; for an
 * account limit that names none (the disk cap answers alike) only while the
 * fleet reading confirms the cap, since pausing frees no disk.
 */
export async function makeRoomForRefusal(
	evidence: RunningCapEvidence,
	deps: {
		readonly fleetReading: () => Promise<FleetRunningReading | null>;
		readonly pass: () => Promise<number>;
		readonly now?: () => Date;
	},
): Promise<number> {
	if (
		evidence === "account-limit" &&
		!fleetAtRunningCap(
			await deps.fleetReading(),
			(deps.now ?? (() => new Date()))(),
		)
	)
		return 0;
	return deps.pass();
}

async function latestFleetRunning(): Promise<FleetRunningReading | null> {
	const result = await database().query<{ at: Date; running: string | null }>(
		"select observed_at at, projection->>'activeVms' running from infrastructure_fleet_observation where singleton",
	);
	const row = result.rows[0];
	if (!row || row.running === null) return null;
	const platformRunning = Number(row.running);
	return Number.isFinite(platformRunning)
		? { at: row.at, platformRunning }
		: null;
}

/** No turn of make-room's own: every running turn on the VM keeps it running. */
const NO_TURN = "00000000-0000-0000-0000-000000000000";

const inThisIsolate = makeRoomAtMostEvery(
	PLATFORM_LIMITS.makeRoomIntervalSeconds * 1_000,
);

/**
 * The product start path's make-room: for an unnamed account limit, the
 * fleet reading first; then one Freestyle list of running workspace VMs, one
 * database read, and the thinking pause's guarded pause on each
 * candidate (probes run as the default user through `machines`). Throws on a
 * failed list or read; resumableMachineStart ignores that.
 */
export function makeRoomByPausingIdleChats(
	freestyle: Freestyle,
	machines: WorkspaceMachines,
): MakeRoom {
	return (evidence) =>
		makeRoomForRefusal(evidence, {
			fleetReading: latestFleetRunning,
			pass: () =>
				inThisIsolate(() => pauseIdleChatMachines(freestyle, machines)),
		});
}

/** Pauses up to makeRoomPauseMax idle running chat machines within makeRoomTimeoutSeconds. */
function pauseIdleChatMachines(
	freestyle: Freestyle,
	machines: WorkspaceMachines,
) {
	const deadline = Date.now() + PLATFORM_LIMITS.makeRoomTimeoutSeconds * 1_000;
	return pauseIdleMachinesForRoom({
		listRunning: async () =>
			(
				await freestyle.vms.list({
					state: "running",
					metadata: `purpose:${WORKSPACE_METADATA_PURPOSE}`,
					limit: 100,
				})
			).vms,
		idleSessionMachines: idleSessionMachineOwners,
		tryPause: (candidate, current) =>
			attemptThinkingPause({
				vm: candidate.vm,
				machines,
				otherTurnOnMachine: (vm) =>
					otherRunningTurnOnMachine(candidate.userId, NO_TURN, vm),
				toolsRunning: () => 0,
				current,
				quietSince: candidate.quietSince || Date.now(),
			}),
		max: PLATFORM_LIMITS.makeRoomPauseMax,
		deadline: () => Date.now() >= deadline,
	});
}
