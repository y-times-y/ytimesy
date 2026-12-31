import { machineSize } from "#/domain/machine-size";
import { PLATFORM_LIMITS, runningDecision } from "#/domain/platform-limits";
import { storageLevel } from "#/domain/storage-retention";
import { database } from "../database";

/** What the user sees while storage is nearly full; matches the provider-quota failure kind (calm, retried). */
export const STORAGE_FULL_MESSAGE =
	"Workspace storage is nearly full; your chat is queued and starts when space frees up.";

/**
 * Whether a failure is the storage guard's refusal of a new machine at the disk's full line. Works on a wrapped
 * error too (its `detail` carries the original message). Such a chat has no machine yet and may start on EC2.
 */
export function freestyleStorageRefusal(error: unknown): boolean {
	const text =
		error && typeof error === "object"
			? `${(error as { message?: unknown }).message ?? ""} ${(error as { detail?: unknown }).detail ?? ""}`
			: String(error ?? "");
	return text.includes(STORAGE_FULL_MESSAGE);
}

/** Observations older than this are ignored: a stale reading must never hold users back. */
export const FLEET_OBSERVATION_FRESH_MS = 30 * 60_000;
const FRESH_MS = FLEET_OBSERVATION_FRESH_MS;

export type FleetStorageObservation = {
	at: Date;
	fraction: number;
	/** Machines on the account when the fraction was measured (vmCount), when known. */
	vmCount?: number;
};

export type FleetRunningObservation = {
	/** When the whole observation (storage, per-user usage) was taken. */
	at: Date;
	platformRunning: number;
	/** When platformRunning was counted: the light fleet-count job's time when newer than at. */
	platformRunningAt?: Date;
	/** Machines in total (running plus paused): the minute count's when newer, else the full observation's. */
	totalMachines?: number;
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
	const result = await database().query<{
		at: Date;
		fraction: string | null;
		vm_count: string | null;
	}>(
		"select observed_at at, projection->>'storageFraction' fraction, projection->>'vmCount' vm_count from infrastructure_fleet_observation where singleton",
	);
	const row = result.rows[0];
	if (!row || row.fraction === null) return null;
	const vmCount = row.vm_count === null ? Number.NaN : Number(row.vm_count);
	return {
		at: row.at,
		fraction: Number(row.fraction),
		...(Number.isFinite(vmCount) ? { vmCount } : {}),
	};
}

/** The size a new machine is assumed to be when the request does not say (the default size). */
const DEFAULT_START = machineSize();

/** What the user sees while their machines are at the running limit; a calm, retried queue. */
export const WORKSPACES_BUSY_MESSAGE =
	"Your workspaces are busy; your chat is queued and starts when one frees up.";

/**
 * Holds a new machine while the user is at their running limit (a flat 20 for
 * everyone, and the platform cap less its reserve: platform-limits.ts), from the last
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

/** Whether the user's running machines leave room for one of them (or one about to start) to grow. */
export async function assertUserMayGrow(
	userId: string,
	/** What the machine counts for now: nothing while it is paused. */
	now: { readonly cpu: number; readonly memory: number },
	target: { readonly cpu: number; readonly memory: number },
	read: () => Promise<Pick<
		FleetRunningObservation,
		"at" | "runningByUser"
	> | null> = latestRunningObservation,
	clock = new Date(),
) {
	const observation = await read().catch(() => null);
	if (!observation || clock.getTime() - observation.at.getTime() > FRESH_MS)
		return;
	const mine = observation.runningByUser[userId];
	if (!mine) return;
	if (
		mine.vcpu - now.cpu + target.cpu > PLATFORM_LIMITS.userRunningVcpuHard ||
		mine.memoryGiB + (target.memory - now.memory) / 1024 >
			PLATFORM_LIMITS.userRunningMemoryGiBHard
	)
		throw new MachineGrowthOverLimit();
}

export class MachineGrowthOverLimit extends Error {
	constructor() {
		super(
			"the person's running machines already use all the memory or CPU one person may have at once",
		);
		this.name = "MachineGrowthOverLimit";
	}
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
		vm_count: string | null;
		light_total: string | null;
	}>(
		"select observed_at at, projection->>'activeVms' running, projection->'runningByUser' by_user, projection->>'runningCount' light, (projection->>'runningCountAt')::timestamptz light_at, projection->>'vmCount' vm_count, projection->>'totalCount' light_total from infrastructure_fleet_observation where singleton",
	);
	const row = result.rows[0];
	if (!row || row.running === null || !row.by_user) return null;
	return {
		at: row.at,
		...freshestCount(row),
		...freshestTotal(row),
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

/**
 * Total machines (running plus paused): the light job's total when it ran
 * after the full observation, else the full observation's vmCount. Absent
 * when neither is known (an observation from before the count existed).
 */
export function freshestTotal(row: {
	at: Date;
	vm_count?: string | null;
	light_total?: string | null;
	light_at?: Date | null;
}): { totalMachines?: number } {
	const light = row.light_total == null ? Number.NaN : Number(row.light_total);
	if (row.light_at && Number.isFinite(light) && row.light_at > row.at)
		return { totalMachines: light };
	const full = row.vm_count == null ? Number.NaN : Number(row.vm_count);
	return Number.isFinite(full) ? { totalMachines: full } : {};
}

/**
 * Reservations of Freestyle placements, so a burst cannot overshoot the cap
 * before the minute count moves (freestyle_placement_reservation: one row).
 * Counts placements since the observation `$1`; a newer observation restarts
 * it at 1, and so does a row not touched for RESERVATION_TTL (a lost release
 * never holds a count forever). One upsert takes the row's lock, so
 * concurrent callers get different numbers, also through a transaction pooler.
 */
export const RESERVATION_TTL_SECONDS = 300;

export async function reserveFreestylePlacement(observedAt: Date) {
	const result = await database().query<{ reserved: number }>(
		`/* reserveFreestylePlacement */ insert into freestyle_placement_reservation as r (singleton, observed_at, reserved, updated_at)
		 values (true, $1, 1, now())
		 on conflict (singleton) do update set
		   reserved = case when r.observed_at = excluded.observed_at
		     and r.updated_at > now() - make_interval(secs => $2) then r.reserved + 1 else 1 end,
		   observed_at = excluded.observed_at,
		   updated_at = now()
		 returning reserved`,
		[observedAt, RESERVATION_TTL_SECONDS],
	);
	return Number(result.rows[0]?.reserved ?? 1);
}

export async function releaseFreestylePlacement(observedAt: Date) {
	await database().query(
		`/* releaseFreestylePlacement */ update freestyle_placement_reservation
		 set reserved = greatest(0, reserved - 1) where observed_at = $1`,
		[observedAt],
	);
}
