import type { OwnerAlert, OwnerAlertKind } from "./owner-alerts";

/**
 * Alerts from real traffic (docs/interruption-monitoring.md): the last 15
 * minutes of real users' turns, no synthetic calls. Counts only: never user
 * ids or chat text. Quiet hours (fewer turns than a minimum) alert on nothing,
 * except a stuck turn, which needs no sample size.
 */
export const TRAFFIC_WINDOW_MINUTES = 15;
export const OVERALL_FAILURE_RATE = 0.3;
export const OVERALL_MIN_FINISHED = 8;
export const PROVIDER_FAILURE_RATE = 0.5;
export const PROVIDER_MIN_FINISHED = 5;
export const QUEUE_WAIT_P90_SECONDS = 60;
export const QUEUE_MIN_TURNS = 8;
export const STUCK_MINUTES = 10;

export type TrafficSnapshot = {
	/** Real turns created in the window, any state. */
	readonly turns: number;
	/** Of those, completed or failed (cancelled is the user's choice, not counted). */
	readonly finished: number;
	readonly failed: number;
	/** p90 of seconds a turn has waited queued; a turn that started counts 0 (a lower bound). */
	readonly p90QueueWaitSeconds: number;
	/** Turns queued, or running with no heartbeat, for STUCK_MINUTES or more. */
	readonly stuck: number;
	/** Per model family (the id's maker or first word, e.g. gpt, claude, gemini). */
	readonly families: readonly {
		readonly family: string;
		readonly finished: number;
		readonly failed: number;
	}[];
};

export type TrafficAlertKind = Extract<
	OwnerAlertKind,
	| "traffic-failure-rate"
	| "traffic-provider-failure"
	| "traffic-queue-wait"
	| "traffic-stuck"
>;
export type TrafficAlert = Omit<OwnerAlert, "key" | "kind"> & {
	readonly kind: TrafficAlertKind;
};

const percent = (failed: number, finished: number) =>
	Math.round((failed / finished) * 100);

export function trafficAlerts(snapshot: TrafficSnapshot): TrafficAlert[] {
	const alerts: TrafficAlert[] = [];
	const window = `the last ${TRAFFIC_WINDOW_MINUTES} minutes`;
	if (
		snapshot.finished >= OVERALL_MIN_FINISHED &&
		snapshot.failed / snapshot.finished >= OVERALL_FAILURE_RATE
	)
		alerts.push({
			kind: "traffic-failure-rate",
			subject: `ytimesy: ${percent(snapshot.failed, snapshot.finished)}% of real chat turns are failing`,
			text: `${snapshot.failed} of ${snapshot.finished} finished real turns failed in ${window} (${percent(snapshot.failed, snapshot.finished)}%; alert at ${Math.round(OVERALL_FAILURE_RATE * 100)}% with at least ${OVERALL_MIN_FINISHED} finished). Check the edge and box logs, recent deploys and the provider status pages.`,
		});
	const failing = snapshot.families.filter(
		(row) =>
			row.finished >= PROVIDER_MIN_FINISHED &&
			row.failed / row.finished >= PROVIDER_FAILURE_RATE,
	);
	if (failing.length)
		alerts.push({
			kind: "traffic-provider-failure",
			subject: `ytimesy: real turns failing on ${failing.map((row) => row.family).join(", ")}`,
			text: `In ${window}, finished real turns failed at ${Math.round(PROVIDER_FAILURE_RATE * 100)}% or more (with at least ${PROVIDER_MIN_FINISHED} finished) for: ${failing.map((row) => `${row.family} ${row.failed} of ${row.finished} (${percent(row.failed, row.finished)}%)`).join("; ")}. A provider outage or a revoked or exhausted key shows up like this.`,
		});
	if (
		snapshot.turns >= QUEUE_MIN_TURNS &&
		snapshot.p90QueueWaitSeconds >= QUEUE_WAIT_P90_SECONDS
	)
		alerts.push({
			kind: "traffic-queue-wait",
			subject: `ytimesy: real turns wait ${Math.round(snapshot.p90QueueWaitSeconds)} s in the queue (p90)`,
			text: `The p90 queue wait (turn created to first run, a lower bound: started turns count 0) is ${Math.round(snapshot.p90QueueWaitSeconds)} s over ${snapshot.turns} real turns in ${window}; alert at ${QUEUE_WAIT_P90_SECONDS} s with at least ${QUEUE_MIN_TURNS} turns. Check box capacity and admission limits.`,
		});
	if (snapshot.stuck > 0)
		alerts.push({
			kind: "traffic-stuck",
			subject: `ytimesy: ${snapshot.stuck} real turn${snapshot.stuck === 1 ? " is" : "s are"} stuck`,
			text: `${snapshot.stuck} real turn${snapshot.stuck === 1 ? " has" : "s have"} been queued, or running with no heartbeat, for ${STUCK_MINUTES} minutes or more. Check the lease sweep and the boxes.`,
		});
	return alerts;
}

/** One key per 6 UTC hours: with the alert kind, at most one email per kind per bucket. */
export function trafficAlertKey(now = new Date()) {
	return `${now.toISOString().slice(0, 10)}T${String(Math.floor(now.getUTCHours() / 6) * 6).padStart(2, "0")}`;
}
