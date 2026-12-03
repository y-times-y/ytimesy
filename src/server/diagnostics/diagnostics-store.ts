import {
	type DiagnosticEvent,
	fingerprintOf,
} from "../../domain/diagnostics-event";

/** The parts of a D1 statement the store uses (the real binding, or miniflare's). */
export interface DiagnosticsStatement {
	bind(...values: unknown[]): DiagnosticsStatement;
	first<T = unknown>(): Promise<T | null>;
	all<T = unknown>(): Promise<{ results: T[] }>;
	run(): Promise<unknown>;
}
/** What the diagnostics store needs of a D1 database. */
export interface DiagnosticsDb {
	prepare(sql: string): DiagnosticsStatement;
	batch(
		statements: DiagnosticsStatement[],
	): Promise<{ results?: unknown[] }[]>;
}
/** What the minidump and source map code needs of an R2 bucket. */
export interface DiagnosticsBucket {
	put(
		key: string,
		value: Uint8Array,
		options?: {
			httpMetadata?: { contentType?: string };
			customMetadata?: Record<string, string>;
		},
	): Promise<unknown>;
	get(key: string): Promise<{ json(): Promise<unknown> } | null>;
}

const HOUR_MS = 3_600_000;
/** The window of every rate limit here. */
export const LIMIT_WINDOW_MS = HOUR_MS;
const DAY_MS = 86_400_000;

export const hourKey = (ms: number) => new Date(ms).toISOString().slice(0, 13);
export const dayKey = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export type Recorded = {
	readonly fingerprint: string;
	readonly isNew: boolean;
	/** Events of this fingerprint in the current hour, after this one. */
	readonly hourCount: number;
	/** New issues first seen in the last hour (this one included when new). */
	readonly newIssuesLastHour: number;
};

const frameLabel = (event: DiagnosticEvent) => {
	const top = event.frames[0];
	return top ? `${top.file}:${top.fn ?? top.line ?? 0}` : "";
};

/** Writes one scrubbed event: the issue, its day and hour counters and the install. */
export async function recordDiagnosticEvent(
	db: DiagnosticsDb,
	event: DiagnosticEvent,
	now = Date.now(),
): Promise<Recorded> {
	const fingerprint = await fingerprintOf(event);
	const existing = await db
		.prepare("select count from issues where fingerprint = ?")
		.bind(fingerprint)
		.first<{ count: number }>();
	const os = `${event.os.family}${event.os.version ? ` ${event.os.version}` : ""} ${event.arch}`;
	const hour = hourKey(now);
	const results = await db.batch([
		db
			.prepare(
				`insert into issues(fingerprint,surface,type,error_class,top_frame,first_seen,last_seen,count,last_version,last_os,sample)
				 values(?,?,?,?,?,?,?,?,?,?,?)
				 on conflict(fingerprint) do update set last_seen=excluded.last_seen,
					count=issues.count+excluded.count, last_version=excluded.last_version,
					last_os=excluded.last_os, sample=excluded.sample`,
			)
			.bind(
				fingerprint,
				event.surface,
				event.type,
				event.errorClass,
				frameLabel(event),
				now,
				now,
				event.count,
				event.appVersion,
				os,
				JSON.stringify(event),
			),
		db
			.prepare(
				`insert into issue_daily(fingerprint,day,version,count) values(?,?,?,?)
				 on conflict(fingerprint,day,version) do update set count=count+excluded.count`,
			)
			.bind(fingerprint, dayKey(now), event.appVersion, event.count),
		db
			.prepare(
				`insert into issue_hourly(fingerprint,hour,count) values(?,?,?)
				 on conflict(fingerprint,hour) do update set count=count+excluded.count
				 returning count`,
			)
			.bind(fingerprint, hour, event.count),
		db
			.prepare(
				`insert into installs(install_id,first_seen,last_seen,last_version) values(?,?,?,?)
				 on conflict(install_id) do update set last_seen=excluded.last_seen,last_version=excluded.last_version`,
			)
			.bind(event.installId, now, now, event.appVersion),
		db
			.prepare("select count(*) as n from issues where first_seen >= ?")
			.bind(now - HOUR_MS),
	]);
	const hourly = results[2]?.results?.[0] as { count?: number } | undefined;
	const recent = results[4]?.results?.[0] as { n?: number } | undefined;
	return {
		fingerprint,
		isNew: !existing,
		hourCount: Number(hourly?.count ?? event.count),
		newIssuesLastHour: Number(recent?.n ?? 0),
	};
}

/** Adds a stored minidump to the crash counts: a `crash` issue per surface and version. */
export async function recordMinidump(
	db: DiagnosticsDb,
	dump: {
		objectKey: string;
		installId: string;
		version: string;
		surface: string;
		bytes: number;
	},
	now = Date.now(),
) {
	await db
		.prepare(
			"insert or ignore into minidumps(object_key,uploaded_at,install_id,version,surface,bytes) values(?,?,?,?,?,?)",
		)
		.bind(
			dump.objectKey,
			now,
			dump.installId,
			dump.version,
			dump.surface,
			dump.bytes,
		)
		.run();
}

/**
 * Counts `cost` against a fixed window and says whether it still fits.
 * One statement, so concurrent requests serialise on the row.
 */
export async function consumeLimit(
	db: DiagnosticsDb,
	key: string,
	input: { windowMs: number; limit: number; cost?: number; now?: number },
): Promise<boolean> {
	const cost = input.cost ?? 1;
	const window = Math.floor((input.now ?? Date.now()) / input.windowMs);
	const row = await db
		.prepare(
			`insert into rate_limits(key,window,count) values(?,?,?)
			 on conflict(key,window) do update set count=count+excluded.count
			 returning count`,
		)
		.bind(key, window, cost)
		.first<{ count: number }>();
	return Number(row?.count ?? cost) <= input.limit;
}

/** Drops counters that no longer matter (a small share of requests call this). */
export async function pruneDiagnostics(db: DiagnosticsDb, now = Date.now()) {
	await db.batch([
		db
			.prepare("delete from rate_limits where window < ?")
			// Every limit uses an hour window (LIMIT_WINDOW_MS).
			.bind(Math.floor((now - 2 * HOUR_MS) / HOUR_MS)),
		db
			.prepare("delete from issue_hourly where hour < ?")
			.bind(hourKey(now - 2 * DAY_MS)),
		db
			.prepare("delete from issue_daily where day < ?")
			.bind(dayKey(now - 90 * DAY_MS)),
		db
			.prepare("delete from minidumps where uploaded_at < ?")
			.bind(now - 30 * DAY_MS),
	]);
}

export type IssueRow = {
	fingerprint: string;
	surface: string;
	type: string;
	error_class: string;
	top_frame: string;
	first_seen: number;
	last_seen: number;
	count: number;
	last_version: string;
	last_os: string;
};

export async function listIssues(db: DiagnosticsDb, limit = 200) {
	const result = await db
		.prepare(
			`select fingerprint,surface,type,error_class,top_frame,first_seen,last_seen,count,last_version,last_os
			 from issues order by last_seen desc limit ?`,
		)
		.bind(limit)
		.all<IssueRow>();
	return result.results;
}

export async function readIssue(db: DiagnosticsDb, fingerprint: string) {
	const issue = await db
		.prepare("select * from issues where fingerprint = ?")
		.bind(fingerprint)
		.first<IssueRow & { sample: string }>();
	if (!issue) return null;
	const daily = await db
		.prepare(
			"select day,version,count from issue_daily where fingerprint = ? order by day desc, version limit 60",
		)
		.bind(fingerprint)
		.all<{ day: string; version: string; count: number }>();
	return { issue, daily: daily.results };
}

export async function diagnosticsTotals(db: DiagnosticsDb, now = Date.now()) {
	const row = await db
		.prepare(
			`select (select count(*) from installs) as installs,
			 (select count(*) from installs where last_seen >= ?) as active_week,
			 (select count(*) from minidumps) as minidumps`,
		)
		.bind(now - 7 * DAY_MS)
		.first<{ installs: number; active_week: number; minidumps: number }>();
	return row ?? { installs: 0, active_week: 0, minidumps: 0 };
}
