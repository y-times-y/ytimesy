// What a Firecracker host may promise in memory, in one place (2026-12-06).
//
// Why: the first 100-user test admitted 82 to 97 workspaces per 64 GiB host (768 MiB each, against the host's
// MemAvailable at the moment of admission). A burst admits every one of them before any has grown, and a machine
// that has run a checkout and a few tool calls holds about 1 GiB (62 busy machines reached 61 GB and the kernel
// OOM-killed the host's cgroup). Measured: an idle machine 242-253 MiB RSS; a busy small one 1.7 to 2.7 GiB (its guest
// page cache counts, and Firecracker v1.10 cannot report free pages back: its balloon has only amount_mib,
// deflate_on_oom and stats_polling_interval_s, see swagger firecracker.yaml at v1.10.1).
//
// So admission counts a reservation for every resident machine, not the memory it holds right now, and stops
// altogether when the host's real MemAvailable gets low. Pure functions, tested without a host.

/**
 * Memory a busy machine is expected to hold (MiB). Measured in the 2026-12-06 100-user run (8 hosts, 45-48 resident
 * each, real turns with the idle trim on): the VMM held a median 585, p95 659, max 684 MiB per resident machine
 * (and the hosts never fell under 29.8 GiB free). 900 is that p95 plus about a third of margin for a heavier turn;
 * it was 1280 before those numbers existed (a ~1 GiB figure read at 62 machines with no trim).
 */
export const VM_RESERVE_MIB = 900;
/** What Firecracker itself, the tap and the vsock add around the guest's RAM (MiB). */
export const VM_OVERHEAD_MIB = 256;
/** The OS, the agent, cloudflared and the page cache the host itself needs: the larger of 4 GiB and 8% of RAM. */
export const HOST_RESERVE_MIN_MIB = 4096;
export const HOST_RESERVE_FRACTION = 0.08;
/**
 * Below this much real MemAvailable no machine is admitted (free_slots reads 0, placement goes to another host): the
 * larger of 10 GiB and 6% of the host's RAM, so a 384 GiB metal host keeps ~23 GiB (a 64 GiB host keeps 10).
 */
export const REFUSE_BELOW_MIB = 10_240;
export const REFUSE_FRACTION = 0.06;
/** Below this the idle reaper starts shedding: machines idle 60 s are stopped, a little before admission refuses (1.2 times it). */
export const SHED_BELOW_MIB = 12_288;
export const SHED_FACTOR = 1.2;
/** An idle machine is trimmed (guest caches dropped, balloon inflated) after this long without a call. */
export const IDLE_TRIM_AFTER_MS = 60_000;
/** Memory the guest keeps free after a balloon inflation, and its floor (MiB): the balloon never squeezes below these. */
export const BALLOON_KEEP_FREE_MIB = 256;
export const BALLOON_GUEST_FLOOR_MIB = 768;

/** The most host memory one machine of `guestMiB` may use: its RAM plus the VMM's overhead (the per-machine hard cap). */
export const vmMemoryCapMiB = (guestMiB) => guestMiB + VM_OVERHEAD_MIB;

/** Memory the host keeps for itself. */
export const hostReserveMiB = (totalMiB) => Math.max(HOST_RESERVE_MIN_MIB, Math.round(totalMiB * HOST_RESERVE_FRACTION));

/** The real MemAvailable under which nothing is admitted on a host with `totalMiB` of RAM (the fixed floor when unknown). */
export const refuseBelowMiB = (totalMiB) => (Number.isFinite(totalMiB) && totalMiB > 0 ? Math.max(REFUSE_BELOW_MIB, Math.round(totalMiB * REFUSE_FRACTION)) : REFUSE_BELOW_MIB);

/** The real MemAvailable under which the idle reaper starts stopping idle machines early. */
export const shedBelowMiB = (totalMiB) => Math.max(SHED_BELOW_MIB, Math.round(refuseBelowMiB(totalMiB) * SHED_FACTOR));

/** "ok", "shed" (stop idle machines early) or "refuse" (admit nothing), from the host's real MemAvailable. */
export function memoryPressure(availableMiB, totalMiB) {
	if (availableMiB === null || availableMiB === undefined) return "ok";
	if (availableMiB < refuseBelowMiB(totalMiB)) return "refuse";
	if (availableMiB < shedBelowMiB(totalMiB)) return "shed";
	return "ok";
}

/** What the machines already admitted are counted at: the reservation, or what they really hold when that is more. */
export function committedMiB(rssMibs, reserveMiB = VM_RESERVE_MIB) {
	let sum = 0;
	for (const rss of rssMibs) sum += Math.max(reserveMiB, Number.isFinite(rss) ? rss : 0);
	return sum;
}

/**
 * The view admission reads: `availableMiB` is the budget left for new machines (RAM minus the host reserve minus what
 * the resident ones are counted at), 0 while the host is under real memory pressure; `perWorkspaceMiB` is the
 * reservation one more machine takes. free slots = floor(availableMiB / perWorkspaceMiB).
 */
export function admissionView({ totalMiB, hostAvailableMiB, rssMibs, reserveMiB = VM_RESERVE_MIB }) {
	const budget = Math.max(0, totalMiB - hostReserveMiB(totalMiB) - committedMiB(rssMibs, reserveMiB));
	const pressure = memoryPressure(hostAvailableMiB, totalMiB);
	const refuse = pressure === "refuse";
	return {
		availableMiB: refuse ? 0 : budget,
		perWorkspaceMiB: reserveMiB,
		/**
		 * The most machines the memory allows at all (RAM minus the host reserve, at the reservation each). The resident
		 * cap in density.mjs (250) was written for 64 GiB hosts; with memory governing admission it must not clip a
		 * 384 GiB host, so workspaces.mjs takes this as the cap.
		 */
		maxResident: Math.max(1, Math.floor(Math.max(0, totalMiB - hostReserveMiB(totalMiB)) / reserveMiB)),
		/** The real MemAvailable the idle reaper compares with `shedBelowMiB`: the same signal admission refuses on. */
		hostAvailableMiB,
		shedBelowMiB: shedBelowMiB(totalMiB),
		pressure,
	};
}

/**
 * How big the balloon should be for an idle guest that reports `memFreeMiB` free after its caches were dropped:
 * everything free except what it keeps, never below the guest's floor of RAM it keeps for itself.
 */
export function balloonTargetMiB({ guestMiB, memFreeMiB }) {
	const takeable = memFreeMiB - BALLOON_KEEP_FREE_MIB;
	const ceiling = guestMiB - BALLOON_GUEST_FLOOR_MIB;
	return Math.max(0, Math.floor(Math.min(takeable, ceiling)));
}

/** MemTotal of /proc/meminfo text, in MiB (null when not found). */
export function parseMemTotalMiB(meminfo) {
	const match = /^MemTotal:\s+(\d+)\s+kB/m.exec(meminfo);
	return match ? Math.floor(Number(match[1]) / 1024) : null;
}

/** MemAvailable of /proc/meminfo text, in MiB (null when not found). */
export function parseMemAvailableMiB(meminfo) {
	const match = /^MemAvailable:\s+(\d+)\s+kB/m.exec(meminfo);
	return match ? Math.floor(Number(match[1]) / 1024) : null;
}
