import {
	compareDesktopVersions,
	type DesktopReleaseRow,
	normalizeDesktopVersion,
} from "#/domain/desktop-release-health";
import type {
	QuietFailureEvent,
	QuietFailureSummaryRow,
} from "#/domain/quiet-failure";
import { database } from "./database";

/**
 * Quiet failures (docs/quiet-failures.md) in the main database
 * (quiet_failure_event), which every server that serves the app reaches
 * (the Worker through Hyperdrive, the origin through its pool). A person is
 * kept as a hash of their user id, for the hourly limit and the count of
 * people; rows live three days.
 */
export const QUIET_FAILURES_PER_PERSON_HOUR = 30;
export const QUIET_FAILURES_PER_HOUR = 5_000;
/** One write in this many also deletes rows older than three days. */
const PRUNE_EVERY = 50;

export async function quietFailureReporter(userId: string) {
	const digest = new Uint8Array(
		await crypto.subtle.digest(
			"SHA-256",
			new TextEncoder().encode(`quiet-failure:${userId}`),
		),
	);
	return Array.from(digest.slice(0, 16), (byte) =>
		byte.toString(16).padStart(2, "0"),
	).join("");
}

export async function recordQuietFailures(
	userId: string,
	events: readonly QuietFailureEvent[],
	random: () => number = Math.random,
): Promise<"stored" | "limited"> {
	const reporter = await quietFailureReporter(userId);
	const db = database();
	const counts = await db.query<{ mine: number; total: number }>(
		`select count(*) filter (where reporter=$1)::int as mine, count(*)::int as total
		   from quiet_failure_event where at > now() - interval '1 hour'`,
		[reporter],
	);
	const mine = Number(counts.rows[0]?.mine ?? 0);
	const total = Number(counts.rows[0]?.total ?? 0);
	if (
		mine + events.length > QUIET_FAILURES_PER_PERSON_HOUR ||
		total + events.length > QUIET_FAILURES_PER_HOUR
	)
		return "limited";
	await db.query(
		`insert into quiet_failure_event
		   (reporter, kind, control, field, error_class, build, client, client_version, route_kind)
		 select $1, e->>'kind', e->>'control', e->>'field', e->>'errorClass', e->>'build',
		        e->>'client', e->>'clientVersion', e->>'routeKind'
		   from jsonb_array_elements($2::jsonb) as e`,
		[reporter, JSON.stringify(events)],
	);
	if (random() < 1 / PRUNE_EVERY) await pruneQuietFailures();
	return "stored";
}

async function pruneQuietFailures() {
	await database().query(
		`delete from quiet_failure_event where at < now() - interval '3 days'`,
	);
}

/** The last `hours` of quiet failures by kind, what was attempted, client and build; old rows deleted first. */
export async function summarizeQuietFailures(
	hours: number,
): Promise<QuietFailureSummaryRow[]> {
	await pruneQuietFailures();
	const result = await database().query<QuietFailureSummaryRow>(
		`select kind, control, field, client, build,
		        count(*)::int as n, count(distinct reporter)::int as reporters
		   from quiet_failure_event
		  where at > now() - make_interval(hours => $1)
		  group by kind, control, field, client, build
		  order by n desc
		  limit 50`,
		[hours],
	);
	return result.rows.map((row) => ({
		kind: row.kind,
		control: row.control,
		field: row.field ?? null,
		client: row.client,
		build: row.build,
		n: Number(row.n),
		reporters: Number(row.reporters),
	}));
}

/**
 * The desktop's health per release over the last `hours` (docs/quiet-failures.md,
 * "Per release"): its quiet failures by kind, and its active users, the people
 * whose paired computer (local_device, refreshed by the app's heartbeat) was
 * seen on that version. A command that ran and exited non-zero is the agent's
 * work, not an error, and is left out. Newest version first.
 */
export async function summarizeDesktopReleases(
	hours: number,
): Promise<DesktopReleaseRow[]> {
	await pruneQuietFailures();
	const db = database();
	const [errors, active] = await Promise.all([
		db.query<{ version: string; kind: string; n: number }>(
			`select regexp_replace(client_version, '^desktop-', '') as version, kind, count(*)::int as n
			   from quiet_failure_event
			  where client = 'desktop' and client_version is not null
			    and at > now() - make_interval(hours => $1)
			    and not (kind = 'tool-failed' and field is not distinct from 'exit-nonzero')
			  group by 1, 2`,
			[hours],
		),
		db.query<{ version: string; users: number }>(
			`select regexp_replace(version, '^desktop-', '') as version,
			        count(distinct user_id)::int as users
			   from local_device
			  where revoked_at is null and version is not null
			    and last_seen_at > now() - make_interval(hours => $1)
			  group by 1`,
			[hours],
		),
	]);
	const byVersion = new Map<
		string,
		{ activeUsers: number; errors: number; kinds: Record<string, number> }
	>();
	const entry = (raw: string) => {
		const version = normalizeDesktopVersion(raw);
		let found = byVersion.get(version);
		if (!found) {
			found = { activeUsers: 0, errors: 0, kinds: {} };
			byVersion.set(version, found);
		}
		return found;
	};
	for (const row of active.rows)
		entry(row.version).activeUsers += Number(row.users);
	for (const row of errors.rows) {
		const found = entry(row.version);
		const n = Number(row.n);
		found.errors += n;
		found.kinds[row.kind] = (found.kinds[row.kind] ?? 0) + n;
	}
	return [...byVersion.entries()]
		.map(([version, found]) => ({
			version,
			activeUsers: found.activeUsers,
			errors: found.errors,
			kinds: Object.fromEntries(
				Object.entries(found.kinds).sort(([a], [b]) => a.localeCompare(b)),
			),
		}))
		.sort((a, b) => compareDesktopVersions(b.version, a.version));
}
