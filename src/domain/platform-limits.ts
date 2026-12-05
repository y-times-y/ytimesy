/**
 * Every per-user and platform machine limit, in one place (Freestyle Hobby:
 * 40 running, 200 saved, 3,125 GiB). Change a number here, not at its use.
 * Proposed 2026-11-29 from a week of production data (heavy user: median 2,
 * p95 5, max 19 concurrent machines with a turn running). Per-user limits are
 * the same for everyone; over a limit work waits in line, it does not fail.
 */
export const PLATFORM_LIMITS = {
	/** Disk of a new machine, MiB; existing 32 GiB machines cannot shrink, only be replaced. */
	defaultDiskMib: 16_384,
	/** Provider caps (Hobby). */
	platformRunningCap: 40,
	savedMachinesCap: 200,
	diskGiB: 3_125,
	/**
	 * New workspaces overflow to EC2 well before Freestyle is full. A burst of
	 * 10 users made about 120 machines of 16 GiB and took storage from 20 to
	 * 75 percent in 2 minutes; eviction needs a saved checkpoint first, so it
	 * cannot clear that in time, and 100 users would pass 95 percent and the
	 * 200 machine cap. So placement overflows at 70 percent of the disk or 100
	 * machines (running plus paused). At 65 new chats a minute the fleet count is a minute and a half behind, and 120 machines / 70 percent
	 * overshot to 176 machines and 99.8 percent of the disk (2026-12-05, stage R), and counts each Freestyle placement as
	 * one machine of defaultDiskMib until the next observation. The 95 percent
	 * refusal (storage-retention.ts) stays.
	 */
	storageOverflowFraction: 0.55,
	machineOverflowFrom: 100,
	/** Running slots kept for builds, the canary and retention. */
	platformReserve: 4,
	/**
	 * Running machines per user, forks included: one flat number for everyone,
	 * whatever the platform load. Over it a start waits in line (never fails).
	 */
	userRunningHard: 20,
	/** Running vCPU and memory per user (a large machine weighs more than a small one). */
	userRunningVcpuHard: 48,
	userRunningMemoryGiBHard: 96,
	/**
	 * A new chat's prewarm copy stops earlier than placement overflows to EC2. The fleet count a prewarm reads is up
	 * to a minute old and a burst fills Freestyle (0 to 40 running) inside one, so a copy made at "plenty of room"
	 * was often for a chat that placement then sent to EC2 (2026-12-05: up to 68 orphan copies in one run, storage to
	 * 99 percent). A skipped prewarm only costs a few seconds on a first tool call.
	 */
	prewarmSkipRunning: 16,
	prewarmSkipMachines: 80,
	prewarmSkipStorageFraction: 0.45,
	/** Saved machines shared by all users (disk and slots, with room for templates). */
	savedPool: 190,
	/**
	 * A generous fixed ceiling per user. It does not shrink as users join: the
	 * pool is held by least recently used eviction (storage 90 percent or the
	 * saved pool), not by dividing it among users.
	 */
	savedPerUserMax: 100,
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
	 * Least recently used eviction (storage retention). The account's hard caps
	 * never reset: 200 machines in all and 3,125 GiB of disk. A burst (10 users
	 * x 57 chats in 2.5 minutes, 2026-12-05) made about 130 machines of 16 GiB
	 * and took storage from 20 to 75 percent in two minutes, and 100 power users
	 * make about 2,000 chats a day. Eviction therefore starts early, so the
	 * burst lands on free room, and clears a lot per pass. The oldest paused,
	 * checkpointed chat machines go until under the lower share and the lower
	 * count. Stays under the 90 percent alert and the 95 percent refusal, so
	 * users rarely see it, and far under the 200 machine cap (savedPool 190).
	 */
	lruEvictAtStorageFraction: 0.7,
	lruEvictToStorageFraction: 0.6,
	/** Saved machines that start eviction (140 x 16 GiB is 72 percent of the disk, the same point), and the count it clears down to. */
	lruEvictAtSavedMachines: 140,
	lruEvictToSavedMachines: 120,
	/**
	 * Machines one eviction run wakes to checkpoint: about 10 a pass, 5 minutes
	 * apart, is about 2,900 a day, above the 2,000 chats a day of 100 power
	 * users. (Each capture holds a machine awake; waves of 3 at a time.)
	 */
	lruEvictCapturesPerRun: 10,
	/**
	 * Machines one run deletes, so a pass stays short and one provider outage
	 * or bad candidate list cannot empty the fleet. The delete-only pass runs
	 * every minute, so this is 40 a minute at most.
	 */
	lruEvictDeletesPerRun: 40,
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
	/** A user at the running limit (userRunningHard) waits this much longer. */
	startRetryBusyUserFactor: 1.5,
} as const;

const GIB_PER_MACHINE = PLATFORM_LIMITS.defaultDiskMib / 1024;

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
	return platformRunning < limits.platformRunningCap - limits.platformReserve
		? "start"
		: "queue";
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

/** Which machines to delete so a user is back at the ceiling (PLATFORM_LIMITS.savedPerUserMax): the oldest settled, pushed ones first. */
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

/** Worst-case storage when users sit at the per-user ceiling, held by the saved pool (eviction), on Hobby. */
export function storageEstimate(activeUsers: number) {
	const machines = Math.min(
		activeUsers * PLATFORM_LIMITS.savedPerUserMax,
		PLATFORM_LIMITS.savedPool,
	);
	const gib = machines * GIB_PER_MACHINE;
	return {
		activeUsers,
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
	return `user ${user}: running ${usage.running} (cap ${PLATFORM_LIMITS.userRunningHard})${resources}${sizes}, saved ${usage.saved} (cap ${PLATFORM_LIMITS.savedPerUserMax}), ${usage.gib} GiB`;
}
