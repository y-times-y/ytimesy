import { machineSize } from "#/domain/machine-size";
import { runningDecision } from "#/domain/platform-limits";
import { storageLevel } from "#/domain/storage-retention";
import { database } from "../database";

/** What the user sees while storage is nearly full; matches the provider-quota failure kind (calm, retried). */
export const STORAGE_FULL_MESSAGE =
	"Workspace storage is nearly full; your chat is queued and starts when space frees up.";

/** Observations older than this are ignored: a stale reading must never hold users back. */
export const FLEET_OBSERVATION_FRESH_MS = 30 * 60_000;
const FRESH_MS = FLEET_OBSERVATION_FRESH_MS;

export type FleetStorageObservation = { at: Date; fraction: number };

export type FleetRunningObservation = {
	/** When the whole observation (storage, per-user usage) was taken. */
	at: Date;
	platformRunning: number;
	/** When platformRunning was counted: the light fleet-count job's time when newer than at. */
	platformRunningAt?: Date;
	runningByUser: Record<
		string,
		{ machines: number; vcpu: number; memoryGiB: number }
	>;
};

/**
 * Refuses a new machine above 95% of the storage quota, from the last fleet
 * observation (no provider call). Bookkeeping never blocks: a missing, stale
 * or unreadable observation lets the create through.
 */
export async function assertStorageHasRoom(
	read: () => Promise<{
		at: Date;
		fraction: number;
	} | null> = latestStorageObservation,
	now = new Date(),
) {
	let observation: { at: Date; fraction: number } | null = null;
	try {
		observation = await read();
	} catch {
		console.warn(
			"Storage guard could not read the fleet observation; allowing.",
		);
		return;
	}
	if (!observation || now.getTime() - observation.at.getTime() > FRESH_MS)
		return;
	if (storageLevel(observation.fraction) === "full")
		throw new Error(STORAGE_FULL_MESSAGE);
}

export async function latestStorageObservation() {
	const result = await database().query<{ at: Date; fraction: string | null }>(
		"select observed_at at, projection->>'storageFraction' fraction from infrastructure_fleet_observation where singleton",
	);
	const row = result.rows[0];
	if (!row || row.fraction === null) return null;
	return { at: row.at, fraction: Number(row.fraction) };
}

/** The size a new machine is assumed to be when the request does not say (the default size). */
const DEFAULT_START = machineSize();

/** What the user sees while their machines are at the running limit; a calm, retried queue. */
export const WORKSPACES_BUSY_MESSAGE =
	"Your workspaces are busy; your chat is queued and starts when one frees up.";

/**
 * Holds a new machine while the user is at their running limit (base 4, burst
 * 12 under 32 platform running, hard 20: platform-limits.ts), from the last
 * fleet observation (no provider call). Bookkeeping never blocks: a missing,
 * stale or unreadable reading allows.
 */
export async function assertUserMayStart(
	userId: string,
	read: () => Promise<{
		at: Date;
		platformRunning: number;
		runningByUser: Record<
			string,
			{ machines: number; vcpu: number; memoryGiB: number }
		>;
	} | null> = latestRunningObservation,
	now = new Date(),
) {
	let observation: Awaited<ReturnType<typeof read>>;
	try {
		observation = await read();
	} catch {
		console.warn(
			"Running-limit guard could not read the observation; allowing.",
		);
		return;
	}
	if (!observation || now.getTime() - observation.at.getTime() > FRESH_MS)
		return;
	if (userRunningDecision(observation, userId) === "queue")
		throw new Error(WORKSPACES_BUSY_MESSAGE);
}

/** runningDecision for one more default-sized machine of this user, from a fleet observation. */
export function userRunningDecision(
	observation: Pick<
		FleetRunningObservation,
		"platformRunning" | "runningByUser"
	>,
	userId: string,
) {
	const mine = observation.runningByUser[userId] ?? {
		machines: 0,
		vcpu: 0,
		memoryGiB: 0,
	};
	return runningDecision({
		userRunning: mine.machines,
		userVcpu: mine.vcpu,
		userMemoryGiB: mine.memoryGiB,
		candidate: {
			cpu: DEFAULT_START.cpu,
			memoryGiB: DEFAULT_START.memory / 1024,
		},
		platformRunning: observation.platformRunning,
	});
}

export async function latestRunningObservation(): Promise<FleetRunningObservation | null> {
	const result = await database().query<{
		at: Date;
		running: string | null;
		by_user: Record<
			string,
			{ machines: number; vcpu: number; memoryGiB: number }
		> | null;
		light: string | null;
		light_at: Date | null;
	}>(
		"select observed_at at, projection->>'activeVms' running, projection->'runningByUser' by_user, projection->>'runningCount' light, (projection->>'runningCountAt')::timestamptz light_at from infrastructure_fleet_observation where singleton",
	);
	const row = result.rows[0];
	if (!row || row.running === null || !row.by_user) return null;
	return {
		at: row.at,
		...freshestCount(row),
		runningByUser: row.by_user,
	};
}

/**
 * The newer of the full observation's count and the light fleet-count job's.
 * A full observation replaces the whole projection, so the light fields only
 * survive when the light job ran after it.
 */
export function freshestCount(row: {
	at: Date;
	running: string | null;
	light?: string | null;
	light_at?: Date | null;
}): { platformRunning: number; platformRunningAt: Date } {
	const light = row.light == null ? Number.NaN : Number(row.light);
	if (row.light_at && Number.isFinite(light) && row.light_at > row.at)
		return { platformRunning: light, platformRunningAt: row.light_at };
	return { platformRunning: Number(row.running), platformRunningAt: row.at };
}
