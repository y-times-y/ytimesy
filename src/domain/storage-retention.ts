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
