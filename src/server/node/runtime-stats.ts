import { basename } from "node:path";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";

/**
 * What a Node process says about itself while it is busy: its database pool
 * (how many connections are in use and how many callers wait for one), how
 * long its event loop was blocked, and which requests took long to start
 * answering. Written to the log (CloudWatch on the origin) only when
 * something is queuing or lagging, plus a heartbeat, so it stays quiet when
 * the process is idle.
 */
export const SLOW_REQUEST_MS = 1500;
const TICK_MS = 5000;
const HEARTBEAT_EVERY_TICKS = 12;
const LOOP_LAG_MS = 100;
/** A process using this share of one core, or an event loop this busy, is saturated. */
const BUSY_PERCENT = 80;

type PoolLike = {
	readonly totalCount: number;
	readonly idleCount: number;
	readonly waitingCount: number;
	readonly options: { readonly max?: number };
};

export function poolStats(pool: PoolLike) {
	return {
		max: pool.options.max ?? 0,
		total: pool.totalCount,
		idle: pool.idleCount,
		inUse: pool.totalCount - pool.idleCount,
		waiting: pool.waitingCount,
	};
}

type Sample = {
	readonly pool: ReturnType<typeof poolStats>;
	readonly loopP99Ms: number;
	readonly loopMaxMs: number;
	/** The process's cpu time as a share of one core over the tick (above 100 means several cores). */
	readonly cpuPct: number;
	/** The share of the tick the event loop spent running code rather than waiting. */
	readonly loopUtilPct: number;
};

export type CpuSnapshot = {
	readonly atMs: number;
	readonly user: number;
	readonly system: number;
};

export const cpuSnapshot = (
	atMs: number,
	usage: { user: number; system: number },
): CpuSnapshot => ({ atMs, user: usage.user, system: usage.system });

/** Cpu seconds per wall second between two snapshots, in percent of one core. */
export function cpuPercent(from: CpuSnapshot, to: CpuSnapshot) {
	const wallMs = to.atMs - from.atMs;
	if (wallMs <= 0) return 0;
	const cpuMs = (to.user - from.user + (to.system - from.system)) / 1000;
	return Math.round((cpuMs / wallMs) * 100);
}

export function runtimeStatsTick(
	label: string,
	sample: Sample,
	tick: number,
	log: (message: string, detail: Record<string, unknown>) => void,
) {
	const { pool } = sample;
	const interesting =
		pool.waiting > 0 ||
		(pool.max > 0 && pool.inUse >= pool.max) ||
		sample.loopP99Ms >= LOOP_LAG_MS ||
		sample.cpuPct >= BUSY_PERCENT ||
		sample.loopUtilPct >= BUSY_PERCENT ||
		tick % HEARTBEAT_EVERY_TICKS === 0;
	if (!interesting) return;
	log("runtime stats", {
		label,
		pid: process.pid,
		...pool,
		...sample,
		pool: undefined,
	});
}

export function slowRequest(
	method: string,
	path: string,
	status: number,
	ms: number,
) {
	return ms >= SLOW_REQUEST_MS ? { method, path, status, ms } : null;
}

/** The stats label: the entry's name, plus the worker slot when several web processes share a port. */
export function runtimeLabel(entry: string | undefined, worker?: string) {
	const name = basename(entry ?? "node");
	return worker === undefined || worker === "" ? name : `${name}#w${worker}`;
}

let started = false;

/** Starts the five-second sampler for this process once; its timer never keeps the process alive. */
export function startRuntimeStats(pool: PoolLike) {
	if (started) return;
	started = true;
	const label = runtimeLabel(process.argv[1], process.env.YTIMESY_WEB_WORKER);
	const loop = monitorEventLoopDelay({ resolution: 10 });
	loop.enable();
	let tick = 0;
	let lastCpu = cpuSnapshot(Date.now(), process.cpuUsage());
	let lastLoop = performance.eventLoopUtilization();
	setInterval(() => {
		tick++;
		const cpu = cpuSnapshot(Date.now(), process.cpuUsage());
		const loopNow = performance.eventLoopUtilization();
		const loopUtil = performance.eventLoopUtilization(loopNow, lastLoop);
		runtimeStatsTick(
			label,
			{
				pool: poolStats(pool),
				loopP99Ms: Math.round(loop.percentile(99) / 1e6),
				loopMaxMs: Math.round(loop.max / 1e6),
				cpuPct: cpuPercent(lastCpu, cpu),
				loopUtilPct: Math.round(loopUtil.utilization * 100),
			},
			tick,
			(message, detail) => console.warn(message, detail),
		);
		lastCpu = cpu;
		lastLoop = loopNow;
		loop.reset();
	}, TICK_MS).unref();
}
