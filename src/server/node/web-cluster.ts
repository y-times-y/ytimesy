import cluster, { type Worker } from "node:cluster";

/** The most web processes one instance may run. */
export const MAX_WEB_PROCESSES = 16;

/**
 * `YTIMESY_WEB_PROCESSES`: how many web processes share the port. Unset or
 * empty is 1, which is the single process the origin always ran. Anything
 * else must be a whole number from 1 to 16; a typo fails the start (the
 * release's health check then rolls it back) instead of running a surprise.
 */
export function parseWebProcesses(raw: string | undefined): number {
	const text = raw?.trim() ?? "";
	if (text === "") return 1;
	const count = Number(text);
	if (!Number.isInteger(count) || count < 1 || count > MAX_WEB_PROCESSES)
		throw new Error(
			`YTIMESY_WEB_PROCESSES must be a whole number from 1 to ${MAX_WEB_PROCESSES}, got "${text}".`,
		);
	return count;
}

/** Worst-case database connections of the web tier, for the startup budget check. */
export type ConnectionPlan = {
	/** Web processes per instance (YTIMESY_WEB_PROCESSES). */
	processes: number;
	/** DATABASE_POOL_MAX: each web process, and the edge process, has a pool this big. */
	poolPerProcess: number;
	/** Instances running at once (YTIMESY_ORIGIN_INSTANCES). */
	instances: number;
	/**
	 * Connections beyond the pools: the user hub's one LISTEN connection per
	 * instance (the primary holds it, not every worker). 1 where the hub is on.
	 */
	listenersPerInstance?: number;
	/** Pools of other processes on the instance: the origin edge process (1). */
	otherPoolsPerInstance?: number;
};

export function worstCaseConnections(plan: ConnectionPlan) {
	const perInstance =
		plan.processes * plan.poolPerProcess +
		(plan.listenersPerInstance ?? 1) +
		(plan.otherPoolsPerInstance ?? 1) * plan.poolPerProcess;
	return { perInstance, total: perInstance * plan.instances };
}

export const DEFAULT_CONNECTION_BUDGET = 40;

/** A warning line when the plan can use more connections than the budget, else null. */
export function connectionBudgetWarning(
	plan: ConnectionPlan,
	budget = DEFAULT_CONNECTION_BUDGET,
): string | null {
	const { perInstance, total } = worstCaseConnections(plan);
	if (total <= budget) return null;
	return `Database connection budget exceeded: ${plan.processes} web processes x pool ${plan.poolPerProcess} plus the listener and the edge pool is ${perInstance} per instance, ${total} across ${plan.instances} instances, over the budget of ${budget}. Lower DATABASE_POOL_MAX or YTIMESY_WEB_PROCESSES.`;
}

const HUB_WAKE = "ytimesy:user-hub-wake";

/** What the primary sends a worker when the hub's Postgres notification names a user. */
export const hubWakeMessage = (userId: string) => ({
	type: HUB_WAKE,
	userId,
});

/** Starts calling `wake` for each hub wake the primary relays to this worker. */
export function listenForHubWakes(wake: (userId: string) => void) {
	process.on("message", (message) => {
		const m = message as { type?: unknown; userId?: unknown } | null;
		if (m?.type === HUB_WAKE && typeof m.userId === "string") wake(m.userId);
	});
}

export type WebClusterOptions = {
	workers: number;
	/** The script each worker runs (default: this process's own entry). */
	exec?: string;
	execArgv?: string[];
	/** Extra environment for every worker; each also gets YTIMESY_WEB_WORKER, its slot number from 0. */
	env?: Record<string, string | undefined>;
	/** Pauses before restarting a worker that died young, the last one repeating. */
	backoffMs?: readonly number[];
	/** A worker that lived this long starts its backoff over. */
	stableMs?: number;
	/** More deaths than this within `crashWindowMs` is a crash loop: the primary gives up. */
	maxCrashes?: number;
	crashWindowMs?: number;
	/** After a drain asks workers to stop, how long before the rest are killed. */
	killAfterMs?: number;
	log?: (message: string, detail?: Record<string, unknown>) => void;
	/** Called once if the workers keep dying (the caller should exit nonzero). */
	onCrashLoop?: () => void;
};

/**
 * The primary of a multi-process web server. Forks `workers` processes that
 * all run the same entry and share the port through Node's cluster (the
 * primary owns the listening socket and hands each accepted connection to a
 * worker, round robin). A worker that exits other than on purpose is
 * restarted in the same slot after a short backoff (also after a clean exit,
 * for example a worker that got SIGTERM by itself before the primary drains). `drain()` asks every
 * worker to stop the way the launcher stops on SIGTERM (stop accepting, /healthz
 * turns 503, finish requests, exit 0) and resolves when all are gone.
 */
export function startWebCluster(options: WebClusterOptions) {
	const log =
		options.log ?? ((message, detail) => console.warn(message, detail));
	const backoff = options.backoffMs ?? [500, 1_000, 2_000, 5_000];
	const stableMs = options.stableMs ?? 30_000;
	const maxCrashes = options.maxCrashes ?? 10;
	const crashWindowMs = options.crashWindowMs ?? 60_000;
	const killAfterMs = options.killAfterMs ?? 30_000;

	cluster.setupPrimary({
		...(options.exec ? { exec: options.exec } : {}),
		...(options.execArgv ? { execArgv: options.execArgv } : {}),
	});

	const slots = new Map<number, Worker>();
	const failures = new Map<number, number>();
	const timers = new Set<ReturnType<typeof setTimeout>>();
	const crashes: number[] = [];
	let draining = false;
	let gaveUp = false;

	const fork = (slot: number) => {
		const startedAt = Date.now();
		const worker = cluster.fork({
			...options.env,
			YTIMESY_WEB_WORKER: String(slot),
		});
		slots.set(slot, worker);
		worker.once("exit", (code, signal) => {
			if (slots.get(slot) === worker) slots.delete(slot);
			// A worker that exits while the primary drains was told to stop.
			if (draining) return;
			const now = Date.now();
			const lived = now - startedAt;
			crashes.push(now);
			while (crashes.length && now - (crashes[0] ?? 0) > crashWindowMs)
				crashes.shift();
			if (crashes.length > maxCrashes) {
				if (!gaveUp) {
					gaveUp = true;
					log("web workers keep dying; giving up", {
						crashes: crashes.length,
						windowMs: crashWindowMs,
					});
					options.onCrashLoop?.();
				}
				return;
			}
			const count = lived >= stableMs ? 0 : (failures.get(slot) ?? 0);
			failures.set(slot, count + 1);
			const pause = backoff[Math.min(count, backoff.length - 1)] ?? 1_000;
			log("web worker died; restarting", {
				slot,
				pid: worker.process.pid,
				code,
				signal,
				lived,
				pauseMs: pause,
			});
			const timer = setTimeout(() => {
				timers.delete(timer);
				if (!draining && !gaveUp) fork(slot);
			}, pause);
			timers.add(timer);
		});
	};
	for (let slot = 0; slot < options.workers; slot++) fork(slot);

	let drained: Promise<void> | null = null;
	return {
		/** Pids of the workers running now, by slot. */
		pids: () =>
			[...slots.entries()]
				.sort(([a], [b]) => a - b)
				.map(([, worker]) => worker.process.pid as number),
		/** Sends a message to every worker (the hub wake relay). */
		broadcast(message: unknown) {
			for (const worker of slots.values())
				if (worker.isConnected()) worker.send(message as never);
		},
		drain(): Promise<void> {
			drained ??= new Promise<void>((resolve) => {
				draining = true;
				for (const timer of timers) clearTimeout(timer);
				timers.clear();
				const live = [...slots.values()];
				if (!live.length) return resolve();
				let left = live.length;
				const done = () => {
					if (--left === 0) {
						clearTimeout(killer);
						resolve();
					}
				};
				const killer = setTimeout(() => {
					for (const worker of live) worker.process.kill("SIGKILL");
				}, killAfterMs);
				killer.unref();
				for (const worker of live) {
					if (worker.process.exitCode !== null || worker.process.signalCode) {
						done();
						continue;
					}
					worker.once("exit", done);
					worker.process.kill("SIGTERM");
				}
			});
			return drained;
		},
	};
}
