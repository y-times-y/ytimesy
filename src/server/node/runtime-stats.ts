import { basename } from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";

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
};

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
		tick % HEARTBEAT_EVERY_TICKS === 0;
	if (!interesting) return;
	log("runtime stats", { label, ...pool, ...sample, pool: undefined });
}

export function slowRequest(
	method: string,
	path: string,
	status: number,
	ms: number,
) {
	return ms >= SLOW_REQUEST_MS ? { method, path, status, ms } : null;
}

let started = false;

/** Starts the five-second sampler for this process once; its timer never keeps the process alive. */
export function startRuntimeStats(pool: PoolLike) {
	if (started) return;
	started = true;
	const label = basename(process.argv[1] ?? "node");
	const loop = monitorEventLoopDelay({ resolution: 10 });
	loop.enable();
	let tick = 0;
	setInterval(() => {
		tick++;
		runtimeStatsTick(
			label,
			{
				pool: poolStats(pool),
				loopP99Ms: Math.round(loop.percentile(99) / 1e6),
				loopMaxMs: Math.round(loop.max / 1e6),
			},
			tick,
			(message, detail) => console.warn(message, detail),
		);
		loop.reset();
	}, TICK_MS).unref();
}
