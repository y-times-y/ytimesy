/**
 * A few reader processes kept alive for a run of reads: starting a process per
 * session costs more than reading most sessions, so the bulk import reuses
 * them. Each reads one session at a time and is replaced after a number of
 * jobs (so what a big session left in its memory goes back to the system), a
 * job over its budget ends its process, and when nothing has been asked for a
 * moment every process is ended. Electron-free: how a process starts is the
 * caller's.
 */
import type { JobProcess, SessionsJob } from "./agent-sessions-run.ts";

export type ReaderPoolOptions = {
	readonly launch: () => JobProcess;
	/** Reads at once. */
	readonly size: number;
	/** A process is ended after this many reads. */
	readonly maxJobsPerProcess: number;
	/** One read's time budget. */
	readonly budgetMs: number;
	/** Every process is ended after this long with nothing to read. */
	readonly idleMs: number;
};

export type ReaderPool = {
	/**
	 * `heavy`: a read that may hold gigabytes (a huge or compressed transcript).
	 * One runs at a time, in a process of its own that is ended after it, so the
	 * memory goes back to the system and two never add up.
	 */
	run<T>(job: SessionsJob, options?: { readonly heavy?: boolean }): Promise<T>;
	/** Ends every process and rejects the reads that wait or run. */
	close(): void;
};

type Slot = {
	process: JobProcess;
	jobs: number;
	current: {
		readonly id: number;
		readonly heavy: boolean;
		readonly resolve: (value: never) => void;
		readonly reject: (error: Error) => void;
		readonly timer: ReturnType<typeof setTimeout>;
	} | null;
};

type Request = {
	job: SessionsJob;
	heavy: boolean;
	resolve: (value: never) => void;
	reject: (error: Error) => void;
};

export function createReaderPool(options: ReaderPoolOptions): ReaderPool {
	const slots = new Set<Slot>();
	const waiting: Request[] = [];
	let nextId = 1;
	let idleTimer: ReturnType<typeof setTimeout> | undefined;

	function endSlot(slot: Slot) {
		slots.delete(slot);
		try {
			slot.process.kill();
		} catch {
			// Already gone.
		}
	}

	function settle(
		slot: Slot,
		run: (current: NonNullable<Slot["current"]>) => void,
	) {
		const current = slot.current;
		if (!current) return;
		clearTimeout(current.timer);
		slot.current = null;
		run(current);
	}

	function start(slot: Slot, request: Request) {
		const id = nextId++;
		slot.jobs++;
		slot.current = {
			id,
			heavy: request.heavy,
			resolve: request.resolve,
			reject: request.reject,
			timer: setTimeout(() => {
				settle(slot, (current) => current.reject(new Error("timeout")));
				endSlot(slot);
				pump();
			}, options.budgetMs),
		};
		try {
			slot.process.send({ ...request.job, jobId: id });
		} catch (error) {
			settle(slot, (current) =>
				current.reject(error instanceof Error ? error : new Error("send")),
			);
			endSlot(slot);
		}
	}

	function newSlot(): Slot {
		const process = options.launch();
		const slot: Slot = { process, jobs: 0, current: null };
		slots.add(slot);
		process.onMessage((value) => {
			const message = (value ?? {}) as {
				jobId?: number;
				value?: unknown;
				failed?: unknown;
			};
			if (!slot.current || message.jobId !== slot.current.id) return;
			const heavy = slot.current.heavy;
			settle(slot, (current) =>
				"failed" in message
					? current.reject(new Error(String(message.failed)))
					: current.resolve(message.value as never),
			);
			if (heavy || slot.jobs >= options.maxJobsPerProcess) endSlot(slot);
			pump();
		});
		process.onError((error) => {
			settle(slot, (current) => current.reject(error));
			endSlot(slot);
			pump();
		});
		process.onExit((code) => {
			settle(slot, (current) =>
				current.reject(new Error(`reader stopped (exit ${code})`)),
			);
			endSlot(slot);
			pump();
		});
		return slot;
	}

	function pump() {
		clearTimeout(idleTimer);
		while (waiting.length > 0) {
			// The first request that may run now: a heavy one waits while another is running.
			const heavyRunning = [...slots].some((one) => one.current?.heavy);
			const at = waiting.findIndex((one) => !(one.heavy && heavyRunning));
			const request = waiting[at];
			if (!request) break;
			let slot = [...slots].find((one) => one.current === null);
			// A heavy read gets a process of its own, never one that has been used.
			if (request.heavy && slot && slot.jobs > 0) {
				endSlot(slot);
				slot = undefined;
			}
			if (!slot && slots.size < options.size) {
				try {
					slot = newSlot();
				} catch (error) {
					waiting.splice(at, 1);
					request.reject(
						error instanceof Error ? error : new Error("could not start"),
					);
					continue;
				}
			}
			if (!slot) break;
			waiting.splice(at, 1);
			start(slot, request);
		}
		if (waiting.length === 0 && [...slots].every((one) => one.current === null))
			idleTimer = setTimeout(() => {
				for (const slot of [...slots]) endSlot(slot);
			}, options.idleMs);
	}

	return {
		run<T>(job: SessionsJob, runOptions: { readonly heavy?: boolean } = {}) {
			return new Promise<T>((resolve, reject) => {
				waiting.push({
					job,
					heavy: runOptions.heavy === true,
					resolve: resolve as (value: never) => void,
					reject,
				});
				pump();
			});
		},
		close() {
			clearTimeout(idleTimer);
			for (const request of waiting.splice(0))
				request.reject(new Error("closed"));
			for (const slot of [...slots]) {
				settle(slot, (current) => current.reject(new Error("closed")));
				endSlot(slot);
			}
		},
	};
}
