// Admission and idle stopping by what a host really has, not by fixed 8 GiB slots (2026-12-02).
// A workspace's limit (8 GiB) is a ceiling, not a reservation: a measured ordinary turn uses under
// 0.1 GiB, an install 0.6, a type-check 3. Reserving the ceiling made a 32 GiB host carry 3 workspaces.

/** The numbers admission uses. Memory in MiB. */
export const DENSITY = {
	/** The OS, Docker, the agent, cloudflared and gVisor's per-sandbox overhead. */
	hostReservedMiB: 3072,
	/**
	 * Expected footprint of a workspace being admitted (a shell, git, the Claude process). Firecracker hosts keep 768:
	 * an idle machine measured 253 MiB (2026-12-06), a busy small one 1.7 to 2.7 GiB peak, and admission also reads
	 * the host's real available memory, so a few busy machines cut admissions without a larger per-machine guess.
	 */
	newWorkspaceMiB: 768,
	/** Refuse new work when available memory (after the reserve) is below this. */
	minHeadroomMiB: 4096,
	/** Disk a new workspace is assumed to add (its unique layer: checkout, node_modules diffs). */
	newWorkspaceDiskMiB: 3072,
	/** Refuse new work when free disk is below this. */
	minFreeDiskMiB: 10240,
	/** Memory-resident (running or paused) workspaces at most; the rest is bounded by memory. */
	maxResident: 250,
	/** Containers on the host at all, stopped ones included (disk-bound). */
	maxTotal: 1200,
	/** A workspace nobody touched for this long is stopped (its disk stays; the next call starts it). */
	idleStopMs: 10 * 60_000,
	/** Under memory pressure, one idle this long is stopped at once. */
	pressureIdleStopMs: 60_000,
	/** Memory pressure: available memory below reserve plus this. */
	pressureHeadroomMiB: 6144,
	/** A machine idle this long gives back what it can (guest caches dropped, balloon inflated): backends that can (Firecracker). */
	idleTrimMs: 60_000,
	/** Machines trimmed per reaper pass. */
	trimsPerPass: 8,
	/** Containers stopped per reaper pass under pressure. */
	pressureStopsPerPass: 6,
	/** A container using more CPU than this (percent of one core) is working, whatever its last call. */
	busyCpuPercent: 3,
};

/** MemAvailable of /proc/meminfo text, in MiB (null when not found). */
export function parseMemAvailableMiB(meminfo) {
	const match = /^MemAvailable:\s+(\d+)\s+kB/m.exec(meminfo);
	return match ? Math.floor(Number(match[1]) / 1024) : null;
}

/** "12.34%" and the like, from `docker stats --format {{.CPUPerc}}`; 0 when unreadable. */
export function parseCpuPercent(text) {
	const value = Number.parseFloat(String(text).replace("%", ""));
	return Number.isFinite(value) ? value : 0;
}

/**
 * How many more workspaces this host may admit now: the least of what the resident cap, available
 * memory and free disk allow (memory and disk after their reserves).
 */
export function freeSlotsFor({ density = DENSITY, resident, total, memoryAvailableMiB, diskFreeMiB }) {
	const byCap = density.maxResident - resident;
	const byTotal = density.maxTotal - total;
	const byMemory =
		memoryAvailableMiB === null || memoryAvailableMiB === undefined
			? byCap
			: Math.floor((memoryAvailableMiB - density.minHeadroomMiB) / density.newWorkspaceMiB);
	const byDisk =
		diskFreeMiB === null || diskFreeMiB === undefined
			? byCap
			: Math.floor((diskFreeMiB - density.minFreeDiskMiB) / density.newWorkspaceDiskMiB);
	return Math.max(0, Math.min(byCap, byTotal, byMemory, byDisk));
}

/**
 * Which resident workspaces to stop: those idle past the stop age, and under memory pressure the
 * idlest ones past the shorter age, never a busy one. `activity` maps id to last-touched epoch ms,
 * `cpu` id to percent of one core.
 */
export function idleToStop({ density = DENSITY, ids, activity, cpu, now, memoryAvailableMiB }) {
	const pressured = memoryAvailableMiB !== null && memoryAvailableMiB !== undefined && memoryAvailableMiB < density.pressureHeadroomMiB;
	const idleFor = (id) => now - (activity.get(id) ?? now);
	const stoppable = ids.filter((id) => (cpu.get(id) ?? 0) < density.busyCpuPercent);
	const past = (limit) => stoppable.filter((id) => idleFor(id) >= limit).sort((a, b) => idleFor(b) - idleFor(a));
	const normal = past(density.idleStopMs);
	if (!pressured) return normal;
	const urgent = past(density.pressureIdleStopMs).slice(0, density.pressureStopsPerPass);
	return [...new Set([...normal, ...urgent])];
}

/**
 * Which resident workspaces to trim now: idle past the trim age, not working (CPU), not stopped by this pass and
 * not already trimmed since they were last touched. At most `trimsPerPass`, the idlest first.
 */
export function idleToTrim({ density = DENSITY, ids, activity, cpu, now, trimmed, stopping = [] }) {
	const skip = new Set(stopping);
	return ids
		.filter((id) => !skip.has(id) && !trimmed.has(id) && (cpu.get(id) ?? 0) < density.busyCpuPercent && now - (activity.get(id) ?? now) >= density.idleTrimMs)
		.sort((a, b) => (activity.get(a) ?? now) - (activity.get(b) ?? now))
		.slice(0, density.trimsPerPass);
}
