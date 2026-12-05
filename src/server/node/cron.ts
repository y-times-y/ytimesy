import { createHash } from "node:crypto";
import { database } from "../adapters/database";

const MINUTE_MS = 60_000;

/**
 * A uuid that is the same on every node for one minute bucket. A named tick
 * (the EC2 host scaling pass) has its own row, so it never competes with the
 * origin's main cron for a minute; the default name is the original id.
 */
export function cronTickId(minute: number, name = "cron-tick") {
	const hex = createHash("sha256")
		.update(`ytimesy-${name}:${minute}`)
		.digest("hex");
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Takes the minute's tick for this node: the first node to insert the row
 * wins, the others see the conflict and skip. The row is written `done`, so
 * the edge cron's claimJobs (which only takes queued or lapsed running rows)
 * never picks it up; the hourly cleanup removes it with the other finished
 * jobs after their retention. Same table and fencing as background jobs
 * (src/server/adapters/background-job-store.ts), no advisory lock, so it
 * works through Supabase's transaction pooler.
 */
export async function claimCronTick(
	minute: number,
	now = new Date(),
	name = "cron-tick",
) {
	const result = await database().query(
		`insert into background_job (id, kind, payload, state, run_at, created_at, updated_at)
		 values ($1, 'cron-tick', $2::jsonb, 'done', $3, $3, $3)
		 on conflict (id) do nothing`,
		[cronTickId(minute, name), JSON.stringify({ minute, name }), now],
	);
	return result.rowCount === 1;
}

export type MinuteCron = { stop(): Promise<void>; tick(): Promise<void> };

/**
 * The minute cron as a leader-locked loop: every node runs the timer, one
 * node per minute wins `claim` and runs `run` (and, once an hour, `hourly`).
 */
export function startMinuteCron(options: {
	run(minute: number): Promise<void>;
	hourly?: () => Promise<void>;
	claim?: (minute: number) => Promise<boolean>;
	now?: () => number;
	intervalMs?: number;
	onError?: (error: unknown) => void;
}): MinuteCron {
	const now = options.now ?? Date.now;
	const claim = options.claim ?? ((minute) => claimCronTick(minute));
	const onError =
		options.onError ??
		((error) => console.warn("Cron tick failed.", { error: String(error) }));
	let running: Promise<void> = Promise.resolve();
	let stopped = false;
	let lastMinute = -1;
	const tick = () => {
		running = running.then(async () => {
			if (stopped) return;
			const minute = Math.floor(now() / MINUTE_MS);
			// One answered claim per minute per node, win or lose; a failed one retries.
			if (minute === lastMinute) return;
			try {
				const won = await claim(minute);
				lastMinute = minute;
				if (!won) return;
				await options.run(minute);
				if (options.hourly && minute % 60 === 0) await options.hourly();
			} catch (error) {
				onError(error);
			}
		});
		return running;
	};
	const timer = setInterval(() => void tick(), options.intervalMs ?? 15_000);
	timer.unref();
	return {
		tick,
		async stop() {
			stopped = true;
			clearInterval(timer);
			await running;
		},
	};
}
