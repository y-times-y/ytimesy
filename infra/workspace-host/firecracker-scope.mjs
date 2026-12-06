// Each VMM runs in its own transient systemd scope, under one slice, instead of in the agent's service cgroup.
//
// Why (2026-12-06, 100-user load test, real r8i.2xlarge hosts): the agent service was OOM-killed ("Failed with result
// 'oom-kill', 61.0G memory peak") and systemd then killed all 168 Firecracker processes in its cgroup. Two defaults
// caused it: OOMPolicy=stop (one OOM kill anywhere in a unit stops the whole unit) and a service cgroup holding every
// VMM (every agent stop or restart killed the machines).
//
// `systemd-run --scope` moves the process it starts into a new scope unit and then execs the command in place, so the
// process id is the VMM's own: pid tracking, /proc/<pid>/stat and the cmdline check keep working unchanged. The scope
// has its own memory cap (a runaway guest is OOM-killed alone, and OOMPolicy=continue keeps the unit's other
// processes running), no swap, and survives the agent: the next agent adopts the VMs from meta.json and their pids.

export const VM_SLICE = "ytimesy-vms.slice";
/** Memory a VMM needs beyond the guest's RAM (page tables, the VMM's own heap, device buffers): at least this, or 5 percent. */
export const SCOPE_OVERHEAD_MIB = 256;
const SCOPE_OVERHEAD_FRACTION = 0.05;
/** How long systemd waits for a scope's processes after SIGTERM before SIGKILL (the backend kills them itself first). */
const STOP_TIMEOUT = "5s";

export const vmScopeUnit = (id) => `ytimesy-vm-${id}.scope`;

export function vmMemoryMaxMiB(guestMiB) {
	return Math.ceil(guestMiB + Math.max(SCOPE_OVERHEAD_MIB, guestMiB * SCOPE_OVERHEAD_FRACTION));
}

/**
 * The command that starts `command args` inside the machine's scope.
 * @param {{id: string, memoryMiB: number}} machine
 * @param {string} command
 * @param {string[]} args
 * @param {{slice?: string}} scope
 * @returns {[string, string[]]}
 */
export function scopedCommand(machine, command, args, scope = {}) {
	const properties = [`OOMPolicy=continue`, `MemoryMax=${vmMemoryMaxMiB(machine.memoryMiB)}M`, `MemorySwapMax=0`, `TimeoutStopSec=${STOP_TIMEOUT}`];
	return [
		"systemd-run",
		["--scope", "--quiet", "--collect", `--slice=${scope.slice ?? VM_SLICE}`, `--unit=${vmScopeUnit(machine.id).replace(/\.scope$/, "")}`, ...properties.flatMap((property) => ["-p", property]), "--", command, ...args],
	];
}

/** The command that kills every process left in the machine's scope. */
export const scopeKillCommand = (id) => ["systemctl", ["kill", "--kill-whom=all", "--signal=SIGKILL", vmScopeUnit(id)]];
