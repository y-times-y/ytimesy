import type { OwnerAlert } from "#/domain/owner-alerts";
import { redactErrorText } from "./analytics";
import { database } from "./database";
import { sendOperationalEmail } from "./email";

const DEFAULT_ALERT_EMAIL = "het@ytimesy.com";

/** Production alerts the owner; other environments only when asked to. */
export function ownerAlertsEnabled(
	env: Readonly<Record<string, string | undefined>> = process.env,
) {
	return (
		env.YTIMESY_ENVIRONMENT === "production" ||
		env.YTIMESY_OWNER_ALERTS === "true"
	);
}

/**
 * Emails the owner (YTIMESY_ALERT_EMAIL, default het@ytimesy.com) about an
 * operational problem, at most once per alert kind and key. Best effort: an
 * alert must never fail the job that raised it.
 */
export async function alertOwner(
	alert: OwnerAlert,
	deps: {
		claim?: (alert: OwnerAlert) => Promise<boolean>;
		send?: typeof sendOperationalEmail;
	} = {},
): Promise<"sent" | "duplicate" | "disabled" | "failed"> {
	if (!ownerAlertsEnabled()) return "disabled";
	try {
		const claimed = await (deps.claim ?? claimAlert)(alert);
		if (!claimed) return "duplicate";
		const text = `${alert.text}\n\nEnvironment: ${process.env.YTIMESY_ENVIRONMENT ?? "unknown"}\nAlert: ${alert.kind} (${alert.key})`;
		const sent = await (deps.send ?? sendOperationalEmail)({
			to: process.env.YTIMESY_ALERT_EMAIL?.trim() || DEFAULT_ALERT_EMAIL,
			subject: alert.subject.slice(0, 200),
			text,
			html: `<pre style="font:14px/1.5 ui-monospace,monospace;white-space:pre-wrap">${escapeHtml(text)}</pre>`,
		});
		if (!sent) {
			console.warn("Owner alert not sent: no email sender.", {
				kind: alert.kind,
			});
			return "failed";
		}
		return "sent";
	} catch {
		console.warn("Owner alert failed.", { kind: alert.kind, key: alert.key });
		return "failed";
	}
}

/**
 * The owner_alert row is the claim: it holds across isolates and
 * invocations. When the insert fails the claim falls back to the Workers
 * cache (shared across isolates), so the owner is alerted once per key
 * rather than never or on every tick.
 */
/**
 * The interruption alerts share the existing 'abandoned-turns' row kind with
 * their own key prefix, so adding them needs no change to owner_alert's check
 * constraint (a migration that only adds tables stays additive).
 */
const OWN_ROW_KINDS = new Set([
	"interruption",
	"interruption-digest",
	"canary-failed",
	// Shares the existing row kind too: a new kind needs a constraint migration.
	"write-pressure",
	"traffic-failure-rate",
	"traffic-provider-failure",
	"traffic-queue-wait",
	"traffic-stuck",
	"diagnostics",
]);
function storedAlertClaim(alert: OwnerAlert): [string, string] {
	return OWN_ROW_KINDS.has(alert.kind)
		? ["abandoned-turns", `${alert.kind}:${alert.key}`.slice(0, 200)]
		: [alert.kind, alert.key.slice(0, 200)];
}

export async function claimAlert(alert: OwnerAlert) {
	try {
		const result = await database().query(
			"insert into owner_alert(kind,dedupe_key,subject) values($1,$2,$3) on conflict do nothing returning 1",
			[...storedAlertClaim(alert), alert.subject.slice(0, 200)],
		);
		return (result.rowCount ?? result.rows.length) > 0;
	} catch (error) {
		console.warn("Owner alert not claimed in the database; using the cache.", {
			kind: alert.kind,
			key: alert.key,
			reason: redactErrorText(
				error instanceof Error
					? `${error.name}: ${error.message}`
					: String(error),
			).slice(0, 300),
		});
		// The owner is still alerted: the Workers cache is shared by every
		// isolate in the location the cron runs in, so it still sends once per
		// key. Without a cache (Node), it sends rather than staying silent.
		return claimInCache(alert).catch(() => true);
	}
}

/**
 * Records a scheduled job's runtime blip and returns when its blip episode
 * began: the earlier blip's time while it is within `windowMinutes`, else
 * null (this blip starts a new episode). Kept as a "blip:<job>" row of
 * owner_alert, which never collides with an hourly alert key. Throws when
 * the database is unreachable; the caller then alerts as before.
 */
export async function recordCronBlip(job: string, windowMinutes: number) {
	const result = await database().query<{ started_at: Date | null }>(
		`with previous as (
			select created_at from owner_alert
			where kind = 'cron-failure' and dedupe_key = $1
				and created_at >= now() - $3::int * interval '1 minute'
		), upsert as (
			insert into owner_alert(kind, dedupe_key, subject)
			values ('cron-failure', $1, $2)
			on conflict (kind, dedupe_key) do update set created_at = now()
			where owner_alert.created_at < now() - $3::int * interval '1 minute'
		)
		select (select created_at from previous) as started_at`,
		[
			`blip:${job}`.slice(0, 200),
			`runtime blip: ${job}`.slice(0, 200),
			windowMinutes,
		],
	);
	const startedAt = result.rows[0]?.started_at;
	return startedAt ? new Date(startedAt) : null;
}

/** One claim per alert key in the Workers cache, for a day. */
async function claimInCache(alert: OwnerAlert) {
	const cacheStorage = (globalThis as { caches?: { default?: Cache } }).caches
		?.default;
	if (!cacheStorage) return true;
	const key = new Request(
		`https://owner-alerts.ytimesy.internal/${encodeURIComponent(`${alert.kind}:${alert.key}`)}`,
	);
	if (await cacheStorage.match(key)) return false;
	await cacheStorage.put(
		key,
		new Response("claimed", {
			headers: { "cache-control": "max-age=86400" },
		}),
	);
	return true;
}

function escapeHtml(text: string) {
	return text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;");
}

/**
 * A chat gave up because its cloud machine cannot start: one email per chat
 * and day. The refusal itself is in the logs. Never throws.
 */
export async function alertMachineCannotStart(
	sessionId: string,
	alert: (alert: OwnerAlert) => Promise<unknown> = alertOwner,
): Promise<void> {
	await alert({
		kind: "machine-cannot-start",
		key: `${sessionId}:${new Date().toISOString().slice(0, 10)}`,
		subject: "ytimesy: a chat's cloud machine cannot start",
		text: `Chat ${sessionId} stopped trying: its machine start was refused for a reason that waiting does not change. The refusal is in the logs.`,
	}).catch(() => undefined);
}
