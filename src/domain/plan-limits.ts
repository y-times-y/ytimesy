import type { PlanUsageBar } from "./plan-usage-bars";

/** What an agent is told about a plan's allowance: its windows as read at one moment. */
export type PlanLimits = {
	readonly windows: readonly PlanLimitWindow[];
	/** When the provider reported it (epoch ms). */
	readonly readAt: number;
};

export type PlanLimitWindow = {
	readonly label: string;
	/** 0 to 100. */
	readonly leftPercent: number;
	/** Epoch ms; null when the provider gave none, or it passed since the reading. */
	readonly resetsAt: number | null;
};

/** A plan window this full is "nearly used up". */
export const NEARLY_SPENT_PERCENT = 90;

/** Readings are refreshed after five minutes, so one this old means the refresh failed. */
export const PLAN_READING_STALE_MS = 15 * 60_000;

export function planLimits(
	bars: readonly PlanUsageBar[],
	readAt: number,
): PlanLimits | undefined {
	if (!bars.length) return undefined;
	return {
		windows: bars.map((bar) => ({
			label: bar.label,
			leftPercent: Math.max(0, Math.min(100, 100 - bar.usedPercent)),
			resetsAt: bar.resetsAt,
		})),
		readAt,
	};
}

export function planNearlySpent(limits: PlanLimits | undefined) {
	return !!limits?.windows.some(
		(window) => window.leftPercent <= 100 - NEARLY_SPENT_PERCENT,
	);
}

export const utcClock = (at: number) =>
	`${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC`;

function readingAge(ms: number) {
	const minutes = Math.floor(ms / 60_000);
	if (minutes < 1) return "just now";
	if (minutes < 120) return `${minutes} min ago`;
	const hours = Math.floor(minutes / 60);
	return hours < 48 ? `${hours} h ago` : `${Math.floor(hours / 24)} days ago`;
}

export function planLimitsText(limits: PlanLimits, now: number) {
	const age = now - limits.readAt;
	return [
		...limits.windows.map(
			(window) =>
				`${window.label} ${window.leftPercent}% left${window.resetsAt === null ? "" : `, resets ${utcClock(window.resetsAt)}`}`,
		),
		`read ${readingAge(age)}${age > PLAN_READING_STALE_MS ? " (STALE: less may be left now)" : ""}`,
	].join("; ");
}

type LimitedRoute = {
	readonly route: string;
	readonly billing?: "plan" | "key";
	readonly limits?: PlanLimits;
};

function routeLimitsText(model: LimitedRoute, now: number) {
	if (model.limits) return planLimitsText(model.limits, now);
	if (model.billing === "key") return "no balance known";
	return model.billing === "plan"
		? "plan limits not known"
		: "limits not known";
}

/** One line per route, since every model on a plan shares its windows. */
export function routeLimitLines(models: readonly LimitedRoute[], now: number) {
	return [
		`Left on each route (it is ${utcClock(now)}):`,
		...new Set(
			models.map((model) => `- ${model.route}: ${routeLimitsText(model, now)}`),
		),
	];
}
