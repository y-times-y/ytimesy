// Memory telemetry for a Firecracker host: what a load test needs to tune the per-VM reserve (firecracker-memory.mjs).
//
// Every WORKSPACE_HOST_FC_TELEMETRY_S seconds (default 30, 0 = off) the agent logs ONE line:
//   {"level":"info","message":"fc-memory", memAvailableMiB, memTotalMiB, residentVms, bootingVms, sumVmmRssMiB,
//    maxVmmRssMiB, p50VmmRssMiB, p95VmmRssMiB, sliceCurrentMiB, slicePeakMiB, balloonInflatedMiB, trimmedVms,
//    reservedMiB, pressure, execs, trims, admissionRefusals, oomKills, capacity, freeSlots}
// - the VMM figures are each VM's VmRSS as the reaper's pass last read it (no extra sampling); reservedMiB is what
//   admission counts the resident machines at (the larger of 1280 MiB and their RSS); the slice figures come from
//   /sys/fs/cgroup/ytimesy-vms.slice (null when absent); pressure is normal | shedding (reaper's mark) | low-watermark
//   (admission refuses); execs, trims, admissionRefusals and oomKills count since the previous line (an oomKill is a
//   VM scope whose cgroup recorded a new oom_kill). capacity and freeSlots are the host's own figures (null if unread).
// A VM whose process disappears without the agent stopping it logs {"level":"warn","message":"fc-vm-exit","id":<8 hex>,
// "reason":"oom-kill"|"process-gone"}. Workspace ids appear only as that short hash.
import { createHash } from "node:crypto";
import { VM_SLICE, vmScopeUnit } from "./firecracker-scope.mjs";

export const TELEMETRY_DEFAULT_S = 30;
export const CGROUP_ROOT = "/sys/fs/cgroup";
const MIB = 1024 * 1024;

/** The interval in seconds from the environment: 0 turns it off, a missing or bad value is the default. */
export function telemetryIntervalS(env = {}) {
	const raw = env.WORKSPACE_HOST_FC_TELEMETRY_S;
	if (raw === undefined || String(raw).trim() === "") return TELEMETRY_DEFAULT_S;
	const seconds = Number(raw);
	return Number.isFinite(seconds) && seconds >= 0 ? seconds : TELEMETRY_DEFAULT_S;
}

/** firecracker-memory.mjs calls its states ok, shed and refuse; the log says what they mean. */
export const pressureName = (state) => ({ ok: "normal", shed: "shedding", refuse: "low-watermark" })[state] ?? "normal";

/** A workspace id as it may appear in a log: eight hex characters of its hash. */
export const shortHash = (id) => createHash("sha256").update(String(id)).digest("hex").slice(0, 8);

/** Nearest-rank percentile of numbers (0 for none). */
export function percentile(values, p) {
	if (!values.length) return 0;
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
}

/** A cgroup byte count (memory.current, memory.peak) in MiB; null for "max" or text that is not a number. */
export function cgroupMiB(text) {
	const bytes = Number(String(text ?? "").trim());
	return Number.isFinite(bytes) && String(text).trim() !== "" ? Math.floor(bytes / MIB) : null;
}

/** The oom_kill counter of a memory.events file (0 when absent). */
export function oomKillCount(text) {
	const match = /^oom_kill\s+(\d+)/m.exec(String(text ?? ""));
	return match ? Number(match[1]) : 0;
}

export const sliceFile = (name) => `${CGROUP_ROOT}/${VM_SLICE}/${name}`;
export const scopeEventsFile = (id) => `${CGROUP_ROOT}/${VM_SLICE}/${vmScopeUnit(id)}/memory.events`;

/** Counters that start again from zero each time they are read (execs, trims, admission refusals). */
export function createCounters(names = ["execs", "trims", "admissionRefusals"]) {
	const counts = Object.fromEntries(names.map((name) => [name, 0]));
	return {
		add: (name, by = 1) => {
			counts[name] = (counts[name] ?? 0) + by;
		},
		take: () => {
			const taken = { ...counts };
			for (const name of Object.keys(counts)) counts[name] = 0;
			return taken;
		},
	};
}

/**
 * Starts the periodic line for a backend that has memoryTelemetry() (Firecracker); nothing for any other backend or
 * with the interval 0. Returns the timer, or null when nothing was started.
 */
export function startMemoryTelemetry({ backend, workspaces, env = process.env, log = (line) => console.log(line), setIntervalFn = setInterval }) {
	const seconds = telemetryIntervalS(env);
	if (seconds <= 0 || typeof backend?.memoryTelemetry !== "function") return null;
	const timer = setIntervalFn(async () => {
		try {
			let health = null;
			try {
				health = await workspaces.health();
			} catch {
				// The line is still worth having without the slot figures.
			}
			log(
				JSON.stringify({
					level: "info",
					message: "fc-memory",
					...backend.memoryTelemetry(),
					capacity: health?.capacity ?? null,
					freeSlots: health?.freeSlots ?? null,
				}),
			);
		} catch {
			// Telemetry never takes the agent down.
		}
	}, seconds * 1000);
	timer?.unref?.();
	return timer;
}
