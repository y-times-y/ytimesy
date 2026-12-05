import type { OwnerAlert } from "#/domain/owner-alerts";
import { PLATFORM_LIMITS } from "./platform-limits";

/** Freestyle Hobby plan storage, in GiB (override with YTIMESY_STORAGE_QUOTA_GIB). */
export const FREESTYLE_STORAGE_QUOTA_GIB = 3125;
/**
 * Snapshot size is not exposed by the Freestyle API (list or get), so it
 * cannot be measured. Counted as 0 GiB toward the quota: on 2026-11-25 the
 * account held 98 machines (about 3,120 GiB) and 22 snapshots and was at
 * 99.8%, so snapshots at 32 GiB each (a 3,824 GiB total) were not counted
 * against the 3,125 GiB cap. Raise this only with a measurement.
 */
export const SNAPSHOT_ASSUMED_GIB = 0;
/** A settled chat's machine nobody used for this long goes (its checkpoint or pushed branch is the recovery). */
export const IDLE_WORKSPACE_HOURS = PLATFORM_LIMITS.settledIdleDeleteHours;
/** An unreferenced snapshot older than this goes. */
export const ORPHAN_SNAPSHOT_DAYS = 7;

export type StorageLevel = "ok" | "warn-80" | "warn-90" | "full";

export function storageUsage(
	vms: readonly { resources: { storage: number } }[],
	snapshotCount: number,
	quotaGiB = FREESTYLE_STORAGE_QUOTA_GIB,
) {
	const usedGiB =
		vms.reduce((sum, vm) => sum + vm.resources.storage / 1024, 0) +
		snapshotCount * SNAPSHOT_ASSUMED_GIB;
	return {
		usedGiB,
		quotaGiB,
		fraction: usedGiB / quotaGiB,
		snapshotCount,
		basis: `${Math.round(usedGiB)} GiB of machine disks (measured) plus ${snapshotCount} snapshots counted at ${SNAPSHOT_ASSUMED_GIB} GiB each (the API does not expose snapshot size)`,
	};
}

/** A chat the sweep asks to checkpoint before its machine may go. */
export type CheckpointSession = {
	readonly user_id: string;
	readonly id: string;
};

/** A settled chat machine the database allows to go under storage pressure. */
export type EvictionCandidate =
	| { readonly vmId: string; readonly checkpointed: true }
	| {
			readonly vmId: string;
			readonly checkpointed: false;
			/** Its chats without a current checkpoint here and not backing off a failed one. */
			readonly sessionsToCapture: readonly CheckpointSession[];
	  };

type ProviderMachine = {
	readonly id: string;
	readonly state: string;
	readonly resources: { readonly storage: number };
	readonly lastNetworkActivity?: string | null;
};

function lastActivityMs(machine: ProviderMachine) {
	return machine.lastNetworkActivity
		? new Date(machine.lastNetworkActivity).getTime()
		: 0;
}

type FleetStorage = {
	readonly vms: readonly ProviderMachine[];
	readonly snapshotCount: number;
	readonly quotaGiB: number;
};

export function needsLeastRecentlyUsedEviction(fleet: FleetStorage) {
	return (
		storageUsage(fleet.vms, fleet.snapshotCount, fleet.quotaGiB).fraction >=
			PLATFORM_LIMITS.lruEvictAtStorageFraction ||
		fleet.vms.length >= PLATFORM_LIMITS.lruEvictAtSavedMachines
	);
}

/**
 * Which machines to delete and which chats to checkpoint first, least
 * recently used first (provider network activity; unknown counts as oldest),
 * from the provider's paused machines the database named. Starts at
 * lruEvictAtStorageFraction or lruEvictAtSavedMachines and stops once under
 * lruEvictToStorageFraction and lruEvictToSavedMachines. A capture counts
 * toward that target: its machine goes on a later run, so a newer machine is
 * not deleted in its place. Past lruEvictCapturesPerRun captures,
 * uncheckpointed machines are passed over for the next checkpointed ones;
 * past lruEvictDeletesPerRun deletes the run only keeps capturing. Only a
 * candidate marked checkpointed is ever named in `evict`. `deleteOnly` (the
 * minute pass) names no captures, since a capture wakes a machine.
 */
export function leastRecentlyUsedEviction(
	input: FleetStorage & {
		readonly candidates: readonly EvictionCandidate[];
		readonly deleteOnly?: boolean;
	},
) {
	const limits = PLATFORM_LIMITS;
	const plan = { evict: [] as string[], capture: [] as CheckpointSession[] };
	if (!needsLeastRecentlyUsedEviction(input)) return plan;
	let fraction = storageUsage(
		input.vms,
		input.snapshotCount,
		input.quotaGiB,
	).fraction;
	let saved = input.vms.length;
	let machinesToCapture = 0;
	const byId = new Map(input.candidates.map((c) => [c.vmId, c]));
	const oldestFirst = input.vms
		.filter((vm) => vm.state === "paused" && byId.has(vm.id))
		.sort((a, b) => lastActivityMs(a) - lastActivityMs(b));
	for (const vm of oldestFirst) {
		if (
			fraction < limits.lruEvictToStorageFraction &&
			saved < limits.lruEvictToSavedMachines
		)
			break;
		const candidate = byId.get(vm.id);
		if (!candidate) continue;
		if (candidate.checkpointed) {
			if (plan.evict.length >= limits.lruEvictDeletesPerRun) continue;
			plan.evict.push(vm.id);
		} else if (
			!input.deleteOnly &&
			candidate.sessionsToCapture.length &&
			machinesToCapture < limits.lruEvictCapturesPerRun
		) {
			plan.capture.push(...candidate.sessionsToCapture);
			machinesToCapture += 1;
		} else continue;
		fraction -= vm.resources.storage / 1024 / input.quotaGiB;
		saved -= 1;
	}
	return plan;
}

export function storageLevel(fraction: number): StorageLevel {
	if (fraction >= 0.95) return "full";
	if (fraction >= 0.9) return "warn-90";
	if (fraction >= 0.8) return "warn-80";
	return "ok";
}

/** One owner email per level and UTC day. */
export function storageAlert(
	level: StorageLevel,
	usedGiB: number,
	quotaGiB: number,
	now = new Date(),
	basis?: string,
): OwnerAlert | null {
	if (level === "ok") return null;
	const percent = { "warn-80": 80, "warn-90": 90, full: 95 }[level];
	return {
		kind: "storage-quota",
		key: `${level}:${now.toISOString().slice(0, 10)}`,
		subject: `ytimesy: Freestyle storage at ${percent}%`,
		text: `Freestyle storage is above ${percent}%: about ${Math.round(usedGiB)} of ${quotaGiB} GiB allocated${basis ? ` (${basis})` : " (machines plus snapshots)"}.${level === "full" ? " New machines are held back (chats show a calm queued status) until retention frees space." : ""} The scheduled retention job deletes archived and idle chat machines, stale builds and orphaned snapshots; check it if this repeats.`,
	};
}
