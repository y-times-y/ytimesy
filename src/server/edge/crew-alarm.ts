import type { ThreadProgress } from "../adapters/crew-facts";
import type { YSquaredCrewStore } from "./y-squared-crew-pg";

/**
 * The crew's alarm: sends Y² its one debounced wake, and keeps the wake alive
 * when sending fails (a database hiccup, Y²'s chat not readable yet): the
 * changes stay pending and the alarm is set again, so a thread's turn end is
 * never dropped until the next note happens to come. The one alarm slot also
 * serves scheduled check-ins and stall signals (the store picks the earliest);
 * a wake that carries them is sent through the same path. Separate from the
 * Worker code that calls it so it runs under test with a real store.
 *
 * The alarm slot is the `alarm_at` of the project's wake row (Postgres); the
 * edge's minute cron, and the request that set it, run the crew when it is due.
 */
export async function runCrewAlarm(input: {
	/**
	 * Runs `run` as one write of the project's crew (its lock held; see
	 * crewTransaction). Each step below is its own write, so a note arriving
	 * while a wake is being sent is not blocked for the send.
	 */
	tx: <T>(run: (store: YSquaredCrewStore) => Promise<T>) => Promise<T>;
	/** True: only a run that finds the alarm set and due takes the wake (concurrent runs). */
	requireDue?: boolean;
	now: number;
	/**
	 * Resolves true when the wake was enqueued into Y²'s chat (idle: it starts;
	 * busy: it queues behind the running turn), or \`{ skipped }\` when Y² is
	 * dormant for this person (no connected model, a nearly full plan, the
	 * daily cap): no model turn, no error, the wake's changes are dropped.
	 */
	enqueue: (
		target: { userId: string; sessionId: string },
		at: number,
		body: string,
		options?: { readonly queueBehind?: boolean },
	) => Promise<
		boolean | { readonly skipped: string } | { readonly held: "busy" }
	>;
	/** The next time the crew needs to run (already stored in its wake row). */
	setAlarm: (at: number) => Promise<void>;
	log: (line: string) => void;
	/**
	 * The real progress of threads whose stall clock ran out (one Postgres
	 * read, only then). Absent (local development) or failing: the signal
	 * keeps the crew's own clock, as before.
	 */
	progress?: (
		userId: string,
		sessionIds: readonly string[],
	) => Promise<readonly ThreadProgress[]>;
}) {
	const { tx, now } = input;
	const checks = input.progress
		? await tx((store) => store.progressChecks(now))
		: [];
	const owner = (await tx((store) => store.target()))?.userId;
	if (checks.length && owner && input.progress)
		try {
			const facts = await input.progress(owner, checks);
			await tx((store) => store.applyProgress(checks, facts, now));
		} catch (error) {
			input.log(
				`crew.progress ${JSON.stringify({
					checked: checks.length,
					error: error instanceof Error ? error.message.slice(0, 200) : "error",
				})}`,
			);
		}
	const decided = await tx(async (store) =>
		input.requireDue && !(await store.alarmDue(now))
			? null
			: store.takeWake(now),
	);
	// Another run took the wake, or the alarm moved later: nothing to do here.
	if (!decided) return;
	const log = (extra: Record<string, unknown>) =>
		input.log(
			`crew.wake ${JSON.stringify({
				action: decided.action,
				reason:
					decided.action === "send"
						? "due"
						: decided.action === "capped"
							? "hourly-cap"
							: "nothing-due",
				events: "eventsUpTo" in decided ? decided.eventsUpTo : null,
				...extra,
			})}`,
		);
	if (decided.action === "capped") {
		log({ enqueued: false });
		if (decided.retryAt !== undefined) await input.setAlarm(decided.retryAt);
		return;
	}
	if (decided.action === "none") {
		log({ enqueued: false });
		if (decided.rearmAt !== null) await input.setAlarm(decided.rearmAt);
		return;
	}
	// The next heartbeat, if a thread is still working.
	if (decided.rearmAt !== null) await input.setAlarm(decided.rearmAt);
	const target = await tx((store) => store.target());
	if (!target) {
		log({ enqueued: false, skipped: "no-y2-target" });
		return;
	}
	let failure: string | null = null;
	try {
		let sent = await input.enqueue(
			target,
			decided.next.lastWakeAt,
			decided.body,
		);
		if (typeof sent === "object" && "held" in sent) {
			// Y² is mid-turn and cannot take a steer: keep the changes and look
			// again shortly (one batched wake once it is idle).
			const held = await tx((store) => store.holdWake(now));
			if (held.retryAt !== null) {
				log({ enqueued: false, held: "busy", retryAt: held.retryAt });
				await input.setAlarm(held.retryAt);
				return;
			}
			// Held long enough: queue behind the running turn.
			sent = await input.enqueue(
				target,
				decided.next.lastWakeAt,
				decided.body,
				{ queueBehind: true },
			);
		}
		if (typeof sent === "object" && "skipped" in sent) {
			await tx((store) =>
				store.wakeSent(decided.eventsUpTo, decided.delivered, now),
			);
			log({ enqueued: false, skipped: sent.skipped });
			const next = await tx((store) => store.rearmAfterSend(now));
			if (next !== null) await input.setAlarm(next);
			return;
		}
		if (sent === true) {
			await tx((store) =>
				store.wakeSent(decided.eventsUpTo, decided.delivered, now),
			);
			log({
				enqueued: true,
				proactive:
					decided.delivered.scheduleIds.length +
					decided.delivered.signals.length,
			});
			// What the wake carried moved on: the alarm may need the next one.
			const next = await tx((store) => store.rearmAfterSend(now));
			if (next !== null) await input.setAlarm(next);
			return;
		}
		failure = "y2-chat-not-sendable";
	} catch (error) {
		failure = error instanceof Error ? error.message.slice(0, 200) : "error";
	}
	const retry = await tx((store) => store.returnWake(now, decided.counted));
	log({ enqueued: false, error: failure, retryAt: retry.retryAt });
	if (retry.retryAt !== null) await input.setAlarm(retry.retryAt);
}
