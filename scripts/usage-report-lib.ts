/**
 * Pure helpers for scripts/usage-report.ts: the Cloudflare GraphQL query, the
 * budget maths and the verdicts. No network, no clock, so tests use fixtures.
 */

/** Per user per month, sized for 100 users (docs/scale-100-power-users.md). */
export const PER_USER_MONTHLY = {
	doGbSeconds: 4_000,
	doRequests: 10_000,
	workerRequests: 100_000,
	cpuSeconds: 300,
} as const;

/** What Workers Paid includes per month for the whole account. */
export const INCLUDED_MONTHLY = {
	doGbSeconds: 400_000,
	doRequests: 1_000_000,
	workerRequests: 10_000_000,
	cpuSeconds: 30_000, // 30M CPU ms
} as const;

export type Resource = keyof typeof PER_USER_MONTHLY;
export const RESOURCES: readonly Resource[] = [
	"doGbSeconds",
	"doRequests",
	"workerRequests",
	"cpuSeconds",
];
export const RESOURCE_LABEL: Record<Resource, string> = {
	doGbSeconds: "DO duration (GB-s)",
	doRequests: "DO requests",
	workerRequests: "Worker requests",
	cpuSeconds: "Worker CPU (s)",
};

export type DayUsage = {
	date: string;
	doGbSecondsByClass: Record<string, number>;
	doRequestsByClass: Record<string, number>;
	workerRequestsByScript: Record<string, number>;
	cpuSecondsByScript: Record<string, number>;
};

const sum = (record: Record<string, number>) =>
	Object.values(record).reduce((a, b) => a + b, 0);

export function dayTotals(day: DayUsage): Record<Resource, number> {
	return {
		doGbSeconds: sum(day.doGbSecondsByClass),
		doRequests: sum(day.doRequestsByClass),
		workerRequests: sum(day.workerRequestsByScript),
		cpuSeconds: sum(day.cpuSecondsByScript),
	};
}

export function daysInUtcMonth(date: string): number {
	const [year, month] = date.split("-").map(Number);
	return new Date(Date.UTC(year as number, month as number, 0)).getUTCDate();
}

/** Daily budget at `users` users for a month of `days` days. */
export function dailyBudget(
	users: number,
	days = 30,
): Record<Resource, number> {
	const out = {} as Record<Resource, number>;
	for (const r of RESOURCES) out[r] = (PER_USER_MONTHLY[r] * users) / days;
	return out;
}

export function overBudgetRatio(used: number, budget: number): number {
	return budget > 0 ? used / budget : Number.POSITIVE_INFINITY;
}

export function verdict(ratio: number): string {
	if (!Number.isFinite(ratio)) return "no budget";
	if (ratio <= 0.7) return "within budget";
	if (ratio <= 1) return "close to budget";
	return `${ratio.toFixed(1)}x over budget`;
}

export function utcDay(date: Date): string {
	return date.toISOString().slice(0, 10);
}

/** First and last UTC day covering the last `days` days, today included. */
export function dayRange(now: Date, days: number) {
	const start = new Date(now.getTime() - (days - 1) * 86_400_000);
	return { from: utcDay(start), to: utcDay(now) };
}

export function monthRange(now: Date) {
	return { from: `${utcDay(now).slice(0, 7)}-01`, to: utcDay(now) };
}

/** One GraphQL document with the three datasets, filtered by UTC dates. */
export function buildQuery(accountTag: string, from: string, to: string) {
	const query = `query Usage($accountTag: string!, $from: Date!, $to: Date!, $fromTime: Time!, $toTime: Time!) {
  viewer {
    accounts(filter: { accountTag: $accountTag }) {
      duration: durableObjectsPeriodicGroups(
        limit: 10000
        filter: { date_geq: $from, date_leq: $to }
      ) {
        dimensions { date namespaceId }
        sum { duration }
      }
      doRequests: durableObjectsInvocationsAdaptiveGroups(
        limit: 10000
        filter: { date_geq: $from, date_leq: $to }
      ) {
        dimensions { date namespaceId }
        sum { requests }
      }
      workers: workersInvocationsAdaptive(
        limit: 10000
        filter: { datetime_geq: $fromTime, datetime_leq: $toTime }
      ) {
        dimensions { date scriptName }
        sum { requests cpuTimeUs }
      }
    }
  }
}`;
	return {
		query,
		variables: {
			accountTag,
			from,
			to,
			fromTime: `${from}T00:00:00Z`,
			toTime: `${to}T23:59:59Z`,
		},
	};
}

type Row = {
	dimensions: { date: string; namespaceId?: string; scriptName?: string };
	sum: { duration?: number; requests?: number; cpuTimeUs?: number };
};
export type GraphqlResponse = {
	errors?: { message: string }[] | null;
	data?: {
		viewer?: {
			accounts?: {
				duration?: Row[];
				doRequests?: Row[];
				workers?: Row[];
			}[];
		};
	} | null;
};

/** Turns the GraphQL response into per-day usage. `classes` maps namespace id to class name. */
export function parseUsage(
	response: GraphqlResponse,
	classes: ReadonlyMap<string, string>,
	workerPrefix = "ytimesy",
): DayUsage[] {
	if (response.errors?.length)
		throw new Error(
			`Cloudflare GraphQL: ${response.errors.map((e) => e.message).join("; ")}`,
		);
	const account = response.data?.viewer?.accounts?.[0];
	if (!account) throw new Error("Cloudflare GraphQL returned no account.");
	const days = new Map<string, DayUsage>();
	const day = (date: string) => {
		let d = days.get(date);
		if (!d) {
			d = {
				date,
				doGbSecondsByClass: {},
				doRequestsByClass: {},
				workerRequestsByScript: {},
				cpuSecondsByScript: {},
			};
			days.set(date, d);
		}
		return d;
	};
	const add = (target: Record<string, number>, key: string, n: number) => {
		target[key] = (target[key] ?? 0) + n;
	};
	const className = (id = "") => classes.get(id) ?? `unknown-${id.slice(0, 8)}`;
	for (const r of account.duration ?? [])
		add(
			day(r.dimensions.date).doGbSecondsByClass,
			className(r.dimensions.namespaceId),
			r.sum.duration ?? 0,
		);
	for (const r of account.doRequests ?? [])
		add(
			day(r.dimensions.date).doRequestsByClass,
			className(r.dimensions.namespaceId),
			r.sum.requests ?? 0,
		);
	for (const r of account.workers ?? []) {
		const script = r.dimensions.scriptName ?? "";
		if (!script.startsWith(workerPrefix)) continue;
		const d = day(r.dimensions.date);
		add(d.workerRequestsByScript, script, r.sum.requests ?? 0);
		add(d.cpuSecondsByScript, script, (r.sum.cpuTimeUs ?? 0) / 1_000_000);
	}
	return [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** Namespace list from /accounts/{id}/workers/durable_objects/namespaces. */
export function parseNamespaces(body: {
	result?: { id: string; class?: string; name?: string }[];
}): Map<string, string> {
	return new Map(
		(body.result ?? []).map((n) => [n.id, n.class ?? n.name ?? n.id]),
	);
}

export type MonthProjection = {
	resource: Resource;
	allowance: number;
	monthToDate: number;
	dailyAverage: number;
	projected: number;
	/** UTC date the allowance is (or was) crossed, or null if not this month. */
	exceededOn: string | null;
};

/** Projects the month from month-to-date days (first of the month up to today). */
export function projectMonth(
	days: readonly DayUsage[],
	monthStart: string,
): MonthProjection[] {
	const inMonth = days.filter((d) => d.date.startsWith(monthStart.slice(0, 7)));
	const total = daysInUtcMonth(monthStart);
	const elapsed = inMonth.length
		? Number(inMonth[inMonth.length - 1]?.date.slice(8, 10))
		: 0;
	return RESOURCES.map((resource) => {
		const allowance = INCLUDED_MONTHLY[resource];
		let cumulative = 0;
		let exceededOn: string | null = null;
		for (const d of inMonth) {
			cumulative += dayTotals(d)[resource];
			if (exceededOn === null && cumulative > allowance) exceededOn = d.date;
		}
		const dailyAverage = elapsed > 0 ? cumulative / elapsed : 0;
		const projected = dailyAverage * total;
		if (exceededOn === null && dailyAverage > 0 && projected > allowance) {
			const dayNumber = Math.min(
				total,
				Math.max(elapsed + 1, Math.ceil(allowance / dailyAverage)),
			);
			exceededOn = `${monthStart.slice(0, 7)}-${String(dayNumber).padStart(2, "0")}`;
		}
		return {
			resource,
			allowance,
			monthToDate: cumulative,
			dailyAverage,
			projected,
			exceededOn,
		};
	});
}

const n = (x: number) =>
	x >= 100 ? Math.round(x).toLocaleString("en-US") : x.toFixed(1);

/** The day table: used, budget, ratio per resource, plus the verdict lines. */
export function formatDays(days: readonly DayUsage[], users: number): string {
	const budget = dailyBudget(users);
	const lines: string[] = [
		`Daily budget at ${users} users: ${RESOURCES.map((r) => `${RESOURCE_LABEL[r]} ${n(budget[r])}`).join(", ")}`,
		"",
	];
	for (const d of days) {
		const t = dayTotals(d);
		lines.push(d.date);
		for (const r of RESOURCES) {
			const ratio = overBudgetRatio(t[r], budget[r]);
			lines.push(
				`  ${RESOURCE_LABEL[r].padEnd(20)} ${n(t[r]).padStart(12)}  budget ${n(budget[r]).padStart(10)}  ${ratio.toFixed(1).padStart(6)}x  ${verdict(ratio)}`,
			);
		}
		for (const [label, record] of [
			["DO GB-s by class", d.doGbSecondsByClass],
			["DO requests by class", d.doRequestsByClass],
			["Worker requests by script", d.workerRequestsByScript],
			["CPU s by script", d.cpuSecondsByScript],
		] as const) {
			const parts = Object.entries(record)
				.sort((a, b) => b[1] - a[1])
				.map(([k, v]) => `${k} ${n(v)}`);
			if (parts.length) lines.push(`    ${label}: ${parts.join(", ")}`);
		}
	}
	if (days.length) {
		lines.push("", "Verdict (worst day per resource):");
		for (const r of RESOURCES) {
			const worst = Math.max(
				...days.map((d) => overBudgetRatio(dayTotals(d)[r], budget[r])),
			);
			lines.push(`  ${RESOURCE_LABEL[r]}: ${verdict(worst)}`);
		}
	}
	return lines.join("\n");
}

export function formatProjection(rows: readonly MonthProjection[]): string {
	const lines = ["Month projection against the included allowances:"];
	for (const p of rows)
		lines.push(
			`  ${RESOURCE_LABEL[p.resource].padEnd(20)} month-to-date ${n(p.monthToDate)}, ${n(p.dailyAverage)}/day, projected ${n(p.projected)} of ${n(p.allowance)} (${(p.projected / p.allowance).toFixed(2)}x)  ${p.exceededOn ? `exceeded on ${p.exceededOn}` : "not exceeded this month"}`,
		);
	return lines.join("\n");
}
