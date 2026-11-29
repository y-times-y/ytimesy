/**
 * Every per-user and platform machine limit, in one place (Freestyle Hobby:
 * 40 running, 200 saved, 3,125 GiB). Change a number here, not at its use.
 * Proposed 2026-11-29 from a week of production data (heavy user: median 2,
 * p95 5, max 19 concurrent machines with a turn running).
 */
export const PLATFORM_LIMITS = {
	/** Disk of a new machine, MiB; existing 32 GiB machines cannot shrink, only be replaced. */
	defaultDiskMib: 16_384,
	/** Provider caps (Hobby). */
	platformRunningCap: 40,
	savedMachinesCap: 200,
	diskGiB: 3_125,
	/** Running slots kept for builds, the canary and retention. */
	platformReserve: 4,
	/** Running machines per user, forks included. */
	userRunningBase: 4,
	userRunningBurst: 12,
	userRunningHard: 20,
	/** Running vCPU and memory per user (a large machine weighs more than a small one). */
	userRunningVcpuHard: 48,
	userRunningMemoryGiBHard: 96,
	/** Burst to 12 only while the platform runs fewer than this. */
	burstPlatformCeiling: 32,
	/** The last 8 machines (12 to 20) only while the platform runs fewer than this. */
	hardPlatformCeiling: 24,
	/** Saved machines shared by all users (disk and slots, with room for templates). */
	savedPool: 190,
	savedPerUserMax: 40,
	/** Writer forks. */
	forksAtOnce: 4,
	forksPerTurn: 8,
	/** Idle pause (no network activity). */
	chatIdlePauseSeconds: 60,
	forkIdlePauseSeconds: 30,
	/** A settled thread's machine goes after this, once its work is safe. */
	settledIdleDeleteHours: 24,
	/** A fork goes this long after a complete export. */
	forkReleaseAfterExportMinutes: 0,
	/** A failed fork that never exported goes after this; one whose export failed never goes. */
	failedForkReleaseHours: 24,
	/**
	 * Pause a chat's machine as soon as its turn ends (with YTIMESY_PAUSE_VM_WHILE_THINKING
	 * on), instead of after the idle pause, which stays the fallback.
	 */
	pauseAtTurnEnd: true,
	/**
	 * Least recently used eviction (storage retention): at this share of the
	 * disk, or at the saved pool, the oldest paused, checkpointed chat machines
	 * go until under the lower share and this many under the saved pool.
	 * Between the alert at 90% and the 95% refusal, so users rarely see it.
	 */
	lruEvictAtStorageFraction: 0.9,
	lruEvictToStorageFraction: 0.85,
	lruEvictSavedMargin: 10,
	/** Machines one eviction run wakes to checkpoint (as many as a checkpoint tick starts). */
	lruEvictCapturesPerRun: 2,
	/**
	 * When the provider refuses a start at its running cap, pause at most this
	 * many running chat machines with no turn (the thinking pause's guards
	 * decide), longest idle first, and retry the start at once.
	 */
	makeRoomPauseMax: 2,
	/** At most one make-room pass per isolate in this many seconds. */
	makeRoomIntervalSeconds: 20,
	/** A pass that takes longer is left behind; the start backs off as before. */
	makeRoomTimeoutSeconds: 15,
	/**
	 * Step retry after a refused machine start, doubling from base to cap: who
	 * goes first is who retries soonest (no queue). Unwatched chats and
	 * background work keep the general step backoff.
	 */
	startRetryWatchedChat: { baseSeconds: 3, capSeconds: 20 },
	startRetryChat: { baseSeconds: 5, capSeconds: 60 },
	startRetryWriterFork: { baseSeconds: 10, capSeconds: 90 },
	/** A user running more than userRunningBase machines waits this much longer. */
	startRetryBusyUserFactor: 1.5,
} as const;

const GIB_PER_MACHINE = PLATFORM_LIMITS.defaultDiskMib / 1024;

/** Saved machines each user may keep, by active users: 40 at 1 to 4, 19 at 10, 6 at 30. */
export function savedMachineCap(activeUsers: number) {
	return Math.min(
		PLATFORM_LIMITS.savedPerUserMax,
		Math.floor(PLATFORM_LIMITS.savedPool / Math.max(1, activeUsers)),
	);
}

/** Whether one more machine may start for a user now; "queue" is the calm 'Starting your workspace…'. */
export function runningDecision(input: {
	readonly userRunning: number;
	readonly platformRunning: number;
	/** The user's running vCPU and memory, and the machine about to start. */
	readonly userVcpu?: number;
	readonly userMemoryGiB?: number;
	readonly candidate?: { readonly cpu: number; readonly memoryGiB: number };
}): "start" | "queue" {
	const { userRunning, platformRunning } = input;
	const limits = PLATFORM_LIMITS;
	if (input.candidate) {
		if (
			(input.userVcpu ?? 0) + input.candidate.cpu >
			limits.userRunningVcpuHard
		)
			return "queue";
		if (
			(input.userMemoryGiB ?? 0) + input.candidate.memoryGiB >
			limits.userRunningMemoryGiBHard
		)
			return "queue";
	}
	if (userRunning >= limits.userRunningHard) return "queue";
	if (userRunning < limits.userRunningBase)
		return platformRunning < limits.platformRunningCap - limits.platformReserve
			? "start"
			: "queue";
	if (userRunning < limits.userRunningBurst)
		return platformRunning < limits.burstPlatformCeiling ? "start" : "queue";
	return platformRunning < limits.hardPlatformCeiling ? "start" : "queue";
}

/** A writer fork: start it, wait in the calm queue, or use a reader on the parent's machine. */
export function forkDecision(input: {
	readonly forksRunning: number;
	readonly forksThisTurn: number;
}): "start" | "queue" | "reader" {
	if (input.forksThisTurn >= PLATFORM_LIMITS.forksPerTurn) return "reader";
	if (input.forksRunning >= PLATFORM_LIMITS.forksAtOnce) return "queue";
	return "start";
}

export type SavedMachine = {
	readonly id: string;
	/** No running or queued turn, and its work is on a pushed branch (or checkpointed). */
	readonly settledAndPushed: boolean;
	readonly lastActiveHoursAgo: number;
};

/** Which machines to delete so a user is back at the cap: the oldest settled, pushed ones first. */
export function machinesOverSavedCap(
	machines: readonly SavedMachine[],
	cap: number,
): string[] {
	const excess = machines.length - cap;
	if (excess <= 0) return [];
	return machines
		.filter((machine) => machine.settledAndPushed)
		.sort((a, b) => b.lastActiveHoursAgo - a.lastActiveHoursAgo)
		.slice(0, excess)
		.map((machine) => machine.id);
}

/** Worst-case storage when every user sits at the saved cap, on Hobby. */
export function storageEstimate(activeUsers: number) {
	const savedPerUser = savedMachineCap(activeUsers);
	const machines = activeUsers * savedPerUser;
	const gib = machines * GIB_PER_MACHINE;
	return {
		activeUsers,
		savedPerUser,
		machines,
		gib,
		fitsDisk: gib <= PLATFORM_LIMITS.diskGiB,
		fitsSavedSlots: machines <= PLATFORM_LIMITS.savedMachinesCap,
	};
}

/** One line of the daily digest; `user` is already hashed. */
export function userUsageLine(
	user: string,
	usage: {
		running: number;
		saved: number;
		gib: number;
		vcpu?: number;
		memoryGiB?: number;
		sizes?: Record<string, number>;
	},
	activeUsers = 1,
) {
	const resources =
		usage.vcpu === undefined
			? ""
			: ` (${usage.vcpu}/${PLATFORM_LIMITS.userRunningVcpuHard} vCPU, ${usage.memoryGiB ?? 0}/${PLATFORM_LIMITS.userRunningMemoryGiBHard} GiB RAM)`;
	const sizes = usage.sizes
		? `, sizes ${Object.entries(usage.sizes)
				.map(([name, n]) => `${name} ${n}`)
				.join(" ")}`
		: "";
	return `user ${user}: running ${usage.running} (cap ${PLATFORM_LIMITS.userRunningHard})${resources}${sizes}, saved ${usage.saved} (cap ${savedMachineCap(activeUsers)} at ${activeUsers} active user${activeUsers === 1 ? "" : "s"}), ${usage.gib} GiB`;
}
