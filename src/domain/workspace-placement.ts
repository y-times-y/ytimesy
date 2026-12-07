/**
 * Where the next workspace starts: Freestyle while it has room, our own EC2
 * spot hosts past that, so a user never meets a machine limit
 * (docs/workspace-capacity-design.md). Pure: callers pass the last fleet
 * observation and the EC2 fleet state.
 */
import { PLATFORM_LIMITS } from "./platform-limits";

export const WORKSPACE_OVERFLOW = {
	/** Freestyle Hobby runs 40 at once; overflow from 36 so a start is never refused. */
	freestyleSoftCap: 36,
	/**
	 * A daily ceiling on EC2 workspace spend; past it starts wait, as before. One metal host awake all day is about
	 * $120 (ec2HostHourlyUsd below), so the ceiling sits just above that; a lower one blocks EC2 once a host has been
	 * up about 16 hours (YTIMESY_EC2_DAILY_BUDGET_USD overrides it).
	 */
	ec2DailyBudgetUsd: 130,
	/** The EC2 host: on-demand m7i.metal-24xl (bare metal, 96 vCPU, 384 GiB) with its disks (infra/alchemy/src/workspace-host-fleet.ts). */
	ec2HostHourlyUsd: 5.02,
	/**
	 * Its slots: what admission gives a 384 GiB host (infra/workspace-host/firecracker-memory.mjs: RAM minus an 8% host
	 * reserve, 900 MiB reserved per workspace, about 394), counted a little lower for the spend estimate.
	 */
	ec2SlotsPerHost: 390,
	/** The most memory one EC2 workspace may be given (the largest machine size): a ceiling, not a reservation; admission follows real memory. */
	ec2SlotMemoryMiB: 16_384,
	/** One user's machines on both providers together; far above the measured peak of 19. */
	userRunningCeiling: 40,
} as const;

export type Ec2State = {
	/** The deployment has EC2 workspaces switched on. */
	readonly enabled: boolean;
	/** The user is in the rollout list. */
	readonly userAllowed: boolean;
	/** A host answered recently. */
	readonly healthy: boolean;
	readonly spentTodayUsd: number;
	/** The day's EC2 spend ceiling (default WORKSPACE_OVERFLOW.ec2DailyBudgetUsd). */
	readonly dailyBudgetUsd?: number;
	/**
	 * An owner trial: this user's new workspaces start on EC2 whenever it can
	 * take them, not only when Freestyle is full. Freestyle is the fallback.
	 */
	readonly preferred?: boolean;
};

export type PlacementInput = {
	/** Freestyle machines running now; null when the reading is missing or stale. */
	readonly platformRunning: number | null;
	readonly storage: "ok" | "high" | "full" | null;
	/**
	 * Freestyle disk use as a fraction of the quota, with this burst's placements
	 * added (estimateFreestyleLoad); null when unknown. At or above
	 * PLATFORM_LIMITS.storageOverflowFraction new workspaces overflow to EC2.
	 */
	readonly storageFraction?: number | null;
	/**
	 * Freestyle machines in total (running plus paused), with this burst's
	 * placements added; null when unknown. At or above
	 * PLATFORM_LIMITS.machineOverflowFrom new workspaces overflow to EC2.
	 */
	readonly totalMachines?: number | null;
	/** The per-user decision from platform-limits.ts. */
	readonly userDecision: "start" | "queue";
	/** The user's running machines on both providers. */
	readonly userRunningTotal: number;
	/**
	 * Today's Freestyle spend has reached the daily allowance (YTIMESY_FREESTYLE_DAILY_ALLOWANCE_USD), so new
	 * workspaces go to the cheaper EC2 for the rest of the UTC day. False or absent: no allowance, or not spent.
	 */
	readonly freestyleAllowanceSpent?: boolean;
	/** Overrides WORKSPACE_OVERFLOW.userRunningCeiling (YTIMESY_USER_RUNNING_CEILING). */
	readonly userRunningCeiling?: number;
	readonly ec2: Ec2State;
};

/**
 * Why a workspace stays on Freestyle, logged on every machine.placement line
 * so a Freestyle placement is never a mystery:
 * - ec2-off: YTIMESY_EC2_WORKSPACES is not on;
 * - user-not-in-rollout: the user's id is not in YTIMESY_EC2_WORKSPACE_USERS
 *   (production and development user ids differ);
 * - ec2-unhealthy: no host answered with a free slot;
 * - ec2-over-budget: today's EC2 spend reached the budget, or is unknown;
 * - freestyle-has-room: EC2 could take it, but Freestyle has room and the
 *   user is not in an owner trial;
 * - ec2-unavailable: Freestyle is near its cap (running, estimated storage or
 *   total machines) and EC2 cannot take it;
 * - machine-size-over-ec2-slot: the chat's machine size needs more memory
 *   than one EC2 slot holds.
 */
export type FreestyleReason =
	| "machine-size-over-ec2-slot"
	| "ec2-off"
	| "user-not-in-rollout"
	| "ec2-unhealthy"
	| "ec2-over-budget"
	| "freestyle-has-room"
	| "ec2-unavailable";

export type Placement =
	| { readonly provider: "freestyle"; readonly reason: FreestyleReason }
	| {
			readonly provider: "ec2";
			readonly reason: OverflowReason;
	  }
	| {
			readonly provider: "queue";
			readonly reason: OverflowReason | "user-ceiling";
	  };

type OverflowReason =
	| "freestyle-running"
	| "freestyle-storage"
	| "freestyle-storage-high"
	| "freestyle-machines"
	| "freestyle-allowance"
	| "user-burst"
	| "owner-trial";

/** Why EC2 cannot take this workspace, or null when it can. */
export function ec2Blocker(
	ec2: Ec2State,
): Exclude<FreestyleReason, "freestyle-has-room" | "ec2-unavailable"> | null {
	if (!ec2.enabled) return "ec2-off";
	if (!ec2.userAllowed) return "user-not-in-rollout";
	if (!ec2.healthy) return "ec2-unhealthy";
	if (
		!(
			ec2.spentTodayUsd <
			(ec2.dailyBudgetUsd ?? WORKSPACE_OVERFLOW.ec2DailyBudgetUsd)
		)
	)
		return "ec2-over-budget";
	return null;
}

function ec2CanTake(ec2: Ec2State) {
	return ec2Blocker(ec2) === null;
}

function overflowReason(input: PlacementInput): OverflowReason | null {
	if (input.storage === "full") return "freestyle-storage";
	if (input.userDecision === "queue") return "user-burst";
	if (input.freestyleAllowanceSpent) return "freestyle-allowance";
	if (
		input.platformRunning !== null &&
		input.platformRunning >= WORKSPACE_OVERFLOW.freestyleSoftCap
	)
		return "freestyle-running";
	if (
		input.totalMachines != null &&
		input.totalMachines >= PLATFORM_LIMITS.machineOverflowFrom
	)
		return "freestyle-machines";
	if (
		input.storageFraction != null &&
		input.storageFraction >= PLATFORM_LIMITS.storageOverflowFraction
	)
		return "freestyle-storage-high";
	return null;
}

/**
 * Freestyle's storage and machine count as placement should see them now: the
 * last observation plus what was placed since. Each placement adds one
 * machine of the default disk (PLATFORM_LIMITS.defaultDiskMib) until the next
 * observation, so a burst cannot all see "storage ok". Machines already made
 * since the full observation (the minute count's total over the full
 * observation's) count too, never negatively (a delete is not credited, to
 * stay safe). Unknown stays unknown. Pure.
 */
export function estimateFreestyleLoad(input: {
	readonly storageFraction: number | null;
	/** The machine count the storage fraction was measured at. */
	readonly observedMachines: number | null;
	/** The freshest total machine count. */
	readonly totalMachines: number | null;
	/** Freestyle placements recorded since that count. */
	readonly reserved: number;
}) {
	const reserved = Math.max(0, input.reserved);
	const sinceStorage =
		input.totalMachines !== null && input.observedMachines !== null
			? Math.max(0, input.totalMachines - input.observedMachines)
			: 0;
	const gibEach = PLATFORM_LIMITS.defaultDiskMib / 1024;
	return {
		storageFraction:
			input.storageFraction === null
				? null
				: input.storageFraction +
					((sinceStorage + reserved) * gibEach) / PLATFORM_LIMITS.diskGiB,
		totalMachines:
			input.totalMachines === null ? null : input.totalMachines + reserved,
	};
}

export function placeWorkspace(input: PlacementInput): Placement {
	if (
		input.userRunningTotal >=
		(input.userRunningCeiling ?? WORKSPACE_OVERFLOW.userRunningCeiling)
	)
		return { provider: "queue", reason: "user-ceiling" };
	if (input.ec2.preferred && ec2CanTake(input.ec2))
		return { provider: "ec2", reason: "owner-trial" };
	const reason = overflowReason(input);
	if (!reason)
		return {
			provider: "freestyle",
			// An owner trial that EC2 could not take says why; otherwise Freestyle simply has room.
			reason:
				(input.ec2.preferred && ec2Blocker(input.ec2)) || "freestyle-has-room",
		};
	if (ec2CanTake(input.ec2)) return { provider: "ec2", reason };
	// Without EC2, behave as before: Freestyle still has 4 slots above the soft
	// cap (and retries its own 429), the storage and user guards keep their queue.
	if (
		reason === "freestyle-running" ||
		reason === "freestyle-machines" ||
		reason === "freestyle-allowance" ||
		reason === "freestyle-storage-high"
	)
		return { provider: "freestyle", reason: "ec2-unavailable" };
	return { provider: "queue", reason };
}

/**
 * Today's EC2 workspace spend: slot-hours priced at the host's hourly price
 * shared by its slots, but never less than the hosts' own running hours.
 */
export function ec2DailySpendUsd(input: {
	readonly slotHours: number;
	readonly hostHourlyUsd: number;
	readonly slotsPerHost: number;
	readonly hostHours?: number;
}) {
	const bySlots =
		(input.slotHours * input.hostHourlyUsd) / Math.max(1, input.slotsPerHost);
	return Math.max(bySlots, (input.hostHours ?? 0) * input.hostHourlyUsd);
}

/**
 * A running count older than staleAfterMs may have missed a surge (the count
 * is refreshed by the minute "fleet-count" job, so it is normally under a
 * minute old; the bound leaves room for one slow tick). When such a count was
 * already at or above nearCapFrom, the platform is treated as at its soft
 * cap, so a surge overflows to EC2 rather than into Freestyle's real limit.
 */
export const RUNNING_COUNT_GUARD = {
	staleAfterMs: 90_000,
	nearCapFrom: 30,
} as const;

export type RunningCountForPlacement = {
	readonly platformRunning: number;
	/** The count is older than the guard's bound and at or above its near-cap line. */
	readonly staleNearCap: boolean;
};

/** The count placement should use, from a reading and its age. Pure. */
export function runningCountForPlacement(
	count: number,
	ageMs: number,
	/** Freestyle placements made since the count was taken (not yet in it). */
	reserved = 0,
): RunningCountForPlacement {
	const staleNearCap =
		ageMs > RUNNING_COUNT_GUARD.staleAfterMs &&
		count >= RUNNING_COUNT_GUARD.nearCapFrom;
	return {
		platformRunning:
			(staleNearCap
				? Math.max(count, WORKSPACE_OVERFLOW.freestyleSoftCap)
				: count) + Math.max(0, reserved),
		staleNearCap,
	};
}
