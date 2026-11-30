import { type MachineSizeId, machineSize } from "./machine-size";

/**
 * Which machine size a job needs and what it costs. Measured on this repo
 * (541k lines of TypeScript, a 4 vCPU / 16 GiB machine, 2026-11-29):
 * an ordinary turn (read, grep, git) peaks under 0.1 GiB; install 0.6 GiB and
 * 2.6 cores; a targeted test run 0.4 GiB; type-check 3.0 GiB and 3.5 cores in
 * 69 s; a build 2.3 GiB and 2.9 cores before bundling; the full test suite
 * 3.7 GiB, all four cores, and more than ten minutes. So a 4 GiB machine fits
 * reading and small edits only; every heavy step needs 8 GiB, and the full
 * suite is CPU-bound.
 */
export const MACHINE_SIZE_ORDER = [
	"small",
	"medium",
	"large",
	"extra-large",
] as const satisfies readonly MachineSizeId[];

/** Freestyle's rates per hour of allocated resource (docs/limits.md 2a). */
const VCPU_HOUR_USD = 0.04032;
const MEMORY_GIB_HOUR_USD = 0.0129;
const STORAGE_GIB_HOUR_USD = 0.000086;
const HOURS_PER_MONTH = 720;

export function machineHourlyUsd(id: MachineSizeId) {
	const size = machineSize(id);
	return size.cpu * VCPU_HOUR_USD + (size.memory / 1024) * MEMORY_GIB_HOUR_USD;
}

/** A paused machine bills its disk and its saved memory at the storage rate. */
export function machinePausedMonthlyUsd(id: MachineSizeId) {
	const size = machineSize(id);
	return (
		((size.storage + size.memory) / 1024) *
		STORAGE_GIB_HOUR_USD *
		HOURS_PER_MONTH
	);
}

const rank = (id: MachineSizeId) => MACHINE_SIZE_ORDER.indexOf(id);
export const largerSize = (a: MachineSizeId, b: MachineSizeId) =>
	rank(a) >= rank(b) ? a : b;

/** One size up (memory pressure), capped at the largest. */
export function stepUp(id: MachineSizeId): MachineSizeId {
	return MACHINE_SIZE_ORDER[
		Math.min(rank(id) + 1, MACHINE_SIZE_ORDER.length - 1)
	] as MachineSizeId;
}

/** Commands that need more than the 4 GiB of a small machine (measured above). */
const FULL_SUITE =
	/^\s*(?:(?:pnpm|npm|yarn|bun)\s+(?:run\s+)?test(?:\s*$|\s+(?!\S*\.(?:test|spec)\b)(?!\S*\/))|(?:npx\s+)?(?:vitest|jest)(?:\s+run)?\s*$|pytest\s*$|cargo\s+test\s*$|go\s+test\s+\.\/\.\.\.)/;
const HEAVY =
	/\b(?:tsc\b|typecheck|(?:pnpm|npm|yarn)\s+(?:run\s+)?build|vite\s+build|next\s+build|webpack|cargo\s+build|deploy|alchemy|wrangler\s+(?:deploy|publish)|docker\s+build)/;

/** The smallest size a command needs, or null when any size runs it. */
export function sizeNeededForCommand(command: string): MachineSizeId | null {
	return FULL_SUITE.test(command) || HEAVY.test(command) ? "medium" : null;
}

/**
 * The size to run at: what the Super agent chose, raised for a heavy command
 * or a turn that hit memory pressure. After the job, back to the chosen size
 * (a smaller machine needs a replacement from the snapshot; a larger one is
 * grown in place).
 */
export function sizeForJob(input: {
	readonly chosen: MachineSizeId;
	readonly command?: string;
	readonly memoryPressure?: boolean;
}): MachineSizeId {
	const needed = input.command ? sizeNeededForCommand(input.command) : null;
	const raised = needed ? largerSize(input.chosen, needed) : input.chosen;
	return input.memoryPressure ? stepUp(raised) : raised;
}

export function stepDownTarget(chosen: MachineSizeId, current: MachineSizeId) {
	return rank(current) > rank(chosen) ? chosen : null;
}
