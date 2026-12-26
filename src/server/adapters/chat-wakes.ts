import { randomUUID } from "node:crypto";
import {
	CHAT_WAKE_LIMITS,
	nextWakeDueAt,
	type StoredWakeTrigger,
	type WakeDraft,
	type WakeEventRecord,
	type WakeFireKind,
	type WakeStatus,
	type WakeView,
} from "#/domain/chat-wake";
import {
	type GithubWakeEvent,
	matchesGithubWake,
} from "#/domain/github-wake-event";
import { hubTopic } from "#/domain/user-hub";
import { validTimeZone } from "#/domain/y-squared-proactive";
import {
	type PgQuery,
	poolQuery,
	withKeyedTransaction,
} from "./pg-transaction";
import { noteUserHub } from "./user-hub-notes";

/**
 * The cloud's wakes (supabase/migrations/20261226000000_chat_wakes.sql). A
 * fire is written down before it is sent and settled after: a worker that
 * dies in between leaves the same fire, with the same events, for the next
 * one, and its message id makes the second send harmless.
 */

const DAY = 24 * 60 * 60_000;
/** Longer than any send takes; a dead worker's fire waits this long. */
const LEASE_MS = 5 * 60_000;
const KEEP_ENDED_MS = 30 * DAY;
const CALL_WINDOW_MS = 60_000;

type WakeRow = {
	id: string;
	user_id: string;
	session_id: string;
	root_session_id: string;
	reason: string;
	note: string | null;
	trigger: StoredWakeTrigger;
	repeats: boolean;
	timezone: string;
	status: WakeStatus;
	problem: string | null;
	due_at: number | null;
	expires_at: number | null;
	repository_id: string | null;
	fires: number;
	uncounted: number;
	failures: number;
};

const COLUMNS =
	"w.id,w.user_id,w.session_id,w.root_session_id,w.reason,w.note,w.trigger,w.repeats,w.timezone,w.status,w.problem,w.due_at,w.expires_at,w.repository_id::text,w.fires,w.uncounted,w.failures";

/** The page that shows a wake is the person's chat, also when a helper of it waits. */
export const noteWakes = (userId: string, rootId: string) =>
	noteUserHub(userId, [hubTopic.wakes(rootId)]);

/** `$1` is an agent's id, `$2` its owner: the person's chat it works for, unless that was archived. */
export const LIVE_ROOT_SQL = `with recursive up as (
	   select id,parent_session_id,archived_at from agent_session where id=$1 and user_id=$2
	   union all
	   select p.id,p.parent_session_id,p.archived_at from agent_session p join up on p.id=up.parent_session_id)
	 select id from up where parent_session_id is null and archived_at is null`;

/** One writer per account: its limits are counted and spent under this key. */
const accountKey = (userId: string) => `chat-wakes:${userId}`;

const toView = (row: WakeRow): WakeView => ({
	id: row.id,
	reason: row.reason,
	trigger: row.trigger,
	repeats: row.repeats,
	status: row.status,
	dueAt: row.due_at,
	expiresAt: row.expires_at,
	problem: row.problem,
});

export async function createWake(input: {
	readonly userId: string;
	readonly sessionId: string;
	readonly draft: WakeDraft;
	readonly timezone: string;
	readonly repositoryId: number | null;
	readonly tokenHash: string | null;
	readonly now: number;
}): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
	const { draft, now } = input;
	const made = await withKeyedTransaction(
		accountKey(input.userId),
		async (query) => {
			await query("delete from chat_wake where user_id=$1 and ended_at<$2", [
				input.userId,
				now - KEEP_ENDED_MS,
			]);
			const root = (await query(LIVE_ROOT_SQL, [input.sessionId, input.userId]))
				.rows[0]?.id;
			if (typeof root !== "string")
				return { ok: false as const, error: "This chat is not available." };
			const { rows } = await query(
				`select count(*)::int as account, (count(*) filter (where root_session_id=$2))::int as chat
			 from chat_wake where user_id=$1 and status='active'`,
				[input.userId, root],
			);
			const active = rows[0] as { account: number; chat: number };
			if (active.chat >= CHAT_WAKE_LIMITS.activePerChat)
				return {
					ok: false as const,
					error: `This chat and its helpers already have ${CHAT_WAKE_LIMITS.activePerChat} active wakes. Cancel one first.`,
				};
			if (active.account >= CHAT_WAKE_LIMITS.activePerAccount)
				return {
					ok: false as const,
					error: `This account already has ${CHAT_WAKE_LIMITS.activePerAccount} active wakes. Cancel one first.`,
				};
			const id = randomUUID();
			await query(
				`insert into chat_wake(id,user_id,session_id,reason,note,trigger,kind,repeats,timezone,due_at,expires_at,repository_id,token_hash,created_at,root_session_id)
			 values($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
				[
					id,
					input.userId,
					input.sessionId,
					draft.reason,
					draft.note,
					JSON.stringify(draft.trigger),
					draft.trigger.kind,
					draft.repeats,
					input.timezone,
					draft.dueAt,
					draft.expiresAt,
					input.repositoryId,
					input.tokenHash,
					now,
					root,
				],
			);
			return { ok: true as const, id, root };
		},
	);
	if (!made.ok) return made;
	noteWakes(input.userId, made.root);
	return { ok: true, id: made.id };
}

/** One agent's own wakes that still wait, and those that stopped on a problem. */
export async function activeWakes(
	userId: string,
	sessionId: string,
): Promise<WakeView[]> {
	const { rows } = await poolQuery(
		`select ${COLUMNS} from chat_wake w
		 where w.user_id=$1 and w.session_id=$2 and w.status in ('active','blocked')
		 order by w.created_at, w.id`,
		[userId, sessionId],
	);
	return (rows as WakeRow[]).map(toView);
}

/** What the chat's page shows: the chat's own wakes and those of its helpers. */
export async function treeWakes(
	userId: string,
	rootId: string,
): Promise<WakeView[]> {
	const { rows } = await poolQuery(
		`select ${COLUMNS} from chat_wake w
		 where w.user_id=$1 and w.root_session_id=$2 and w.status in ('active','blocked')
		 order by w.created_at, w.id`,
		[userId, rootId],
	);
	return (rows as WakeRow[]).map((row) => ({
		...toView(row),
		...(row.session_id === rootId ? {} : { helperId: row.session_id }),
	}));
}

/** Whether there was one to cancel; `sessionId` keeps an agent to its own, `rootId` a page to its chat's. */
export async function cancelWake(input: {
	readonly userId: string;
	readonly id: string;
	readonly sessionId?: string;
	readonly rootId?: string;
	readonly now: number;
}) {
	const { rows } = await poolQuery(
		`update chat_wake set status='cancelled',due_at=null,ended_at=$3
		 where id::text=$1 and user_id=$2 and status in ('active','blocked')
		   and ($4::text is null or session_id::text=$4)
		   and ($5::text is null or root_session_id::text=$5)
		 returning root_session_id`,
		[
			input.id,
			input.userId,
			input.now,
			input.sessionId ?? null,
			input.rootId ?? null,
		],
	);
	const [cancelled] = rows;
	if (cancelled) noteWakes(input.userId, String(cancelled.root_session_id));
	return cancelled !== undefined;
}

type HeldEvent = {
	readonly key: string;
	readonly title: string;
	readonly body: string;
	readonly now: number;
};

/** Keeps one event for a wake's next turn; false when the wake no longer waits or knows it already. */
async function holdEvent(query: PgQuery, wakeId: string, event: HeldEvent) {
	const locked = await query(
		"select 1 from chat_wake where id=$1 and status='active' and (expires_at is null or expires_at>$2) for update",
		[wakeId, event.now],
	);
	if (!locked.rows.length) return false;
	const known = await query(
		"select 1 from chat_wake_event where wake_id=$1 and key=$2",
		[wakeId, event.key],
	);
	if (known.rows.length) return false;
	const waiting = await query(
		"select count(*)::int as n from chat_wake_event where wake_id=$1 and fire is null",
		[wakeId],
	);
	if (Number(waiting.rows[0]?.n) >= CHAT_WAKE_LIMITS.heldEvents) {
		await query("update chat_wake set uncounted=uncounted+1 where id=$1", [
			wakeId,
		]);
		return true;
	}
	await query(
		"insert into chat_wake_event(wake_id,key,at,title,body) values($1,$2,$3,$4,$5)",
		[
			wakeId,
			event.key,
			event.now,
			event.title.slice(0, 200),
			event.body.slice(0, 9000),
		],
	);
	await query(
		`update chat_wake set due_at=coalesce(due_at,greatest($2::float8,
		   (select max(at)+$3 from chat_wake_fire where wake_id=$1)))
		 where id=$1`,
		[wakeId, event.now, CHAT_WAKE_LIMITS.betweenFiresMs],
	);
	return true;
}

/**
 * Gives a verified GitHub event to every wake that waits for it; how many
 * there were. The repository must still be in the chat's project, reached
 * through the installation the event came from.
 */
export async function holdGithubEvent(input: {
	readonly event: GithubWakeEvent;
	readonly key: string;
	readonly now: number;
}) {
	const { event } = input;
	if (event.installationId === null) return 0;
	const { rows } = await poolQuery(
		`select w.id,w.user_id,w.trigger from chat_wake w
		 join agent_session s on s.id=w.session_id and s.archived_at is null
		 join project p on p.id=s.project_id and p.user_id=w.user_id and p.archived_at is null
		 join project_repository r on r.project_id=p.id and r.repository_id=w.repository_id
		 where w.status='active' and w.kind='github' and w.repository_id=$1 and r.installation_id=$2
		 order by w.id`,
		[event.repositoryId, event.installationId],
	);
	let held = 0;
	for (const row of rows as Pick<WakeRow, "id" | "user_id" | "trigger">[]) {
		if (
			row.trigger.kind !== "github" ||
			!matchesGithubWake(event, row.trigger.filter)
		)
			continue;
		const kept = await withKeyedTransaction(accountKey(row.user_id), (query) =>
			holdEvent(query, row.id, {
				key: input.key,
				title: event.title,
				body: event.body,
				now: input.now,
			}),
		);
		if (kept) held += 1;
	}
	return held;
}

/** A call to a wake's private address. Nothing tells a caller why an address is unknown. */
export async function holdWebhookCall(
	input: { readonly tokenHash: string } & HeldEvent,
): Promise<"held" | "unknown" | "too-many"> {
	const window = Math.floor(input.now / CALL_WINDOW_MS) * CALL_WINDOW_MS;
	const { rows } = await poolQuery(
		`update chat_wake set
		   calls_in_window=case when call_window=$2 then calls_in_window+1 else 1 end,
		   call_window=$2
		 where token_hash=$1 and status='active' and expires_at>$3
		 returning id,user_id,calls_in_window`,
		[input.tokenHash, window, input.now],
	);
	const wake = rows[0] as
		| { id: string; user_id: string; calls_in_window: number }
		| undefined;
	if (!wake) return "unknown";
	if (wake.calls_in_window > CHAT_WAKE_LIMITS.webhookPerMinute)
		return "too-many";
	await withKeyedTransaction(accountKey(wake.user_id), (query) =>
		holdEvent(query, wake.id, input),
	);
	return "held";
}

/** A fire as it was written down: what to send, the same on every attempt. */
export type WakeFire = {
	readonly id: string;
	readonly userId: string;
	readonly sessionId: string;
	/** The person's chat: the agent's own, or the one its helper works for. */
	readonly rootId: string;
	readonly reason: string;
	readonly note: string | null;
	readonly trigger: StoredWakeTrigger;
	readonly repeats: boolean;
	readonly timezone: string;
	readonly repositoryId: number | null;
	readonly fire: number;
	readonly kind: WakeFireKind;
	readonly at: number;
	readonly dueAt: number;
	readonly events: readonly WakeEventRecord[];
	readonly moreEvents: number;
};

/** When the daily limits allow the next fire; null: now. */
async function allowedAgainAt(query: PgQuery, row: WakeRow, now: number) {
	const { rows } = await query(
		`select greatest(
		   (select at from chat_wake_fire where user_id=$1 and root_session_id=$2 and at>$3 order by at desc offset $4 limit 1),
		   (select at from chat_wake_fire where user_id=$1 and at>$3 order by at desc offset $5 limit 1)) as at`,
		[
			row.user_id,
			row.root_session_id,
			now - DAY,
			CHAT_WAKE_LIMITS.firesPerChatPerDay - 1,
			CHAT_WAKE_LIMITS.firesPerAccountPerDay - 1,
		],
	);
	const at = rows[0]?.at;
	return typeof at === "number" ? at + DAY : null;
}

type FireRow = {
	kind: WakeFireKind;
	at: number;
	due_at: number;
	uncounted: number;
};

/** Writes down the wake's next fire and what it carries; null when the daily limit put it off. */
async function startFire(
	query: PgQuery,
	row: WakeRow,
	now: number,
): Promise<FireRow | null> {
	const again = await allowedAgainAt(query, row, now);
	if (again !== null) {
		await query("update chat_wake set due_at=$2 where id=$1", [row.id, again]);
		return null;
	}
	const fire = row.fires + 1;
	const pinned = await query(
		"update chat_wake_event set fire=$2 where wake_id=$1 and fire is null returning key",
		[row.id, fire],
	);
	const kind: WakeFireKind = pinned.rows.length
		? "event"
		: row.trigger.kind === "time" && row.due_at !== null && row.due_at <= now
			? "time"
			: "expired";
	const dueAt =
		(kind === "expired" ? row.expires_at : row.due_at) ?? row.due_at ?? now;
	const { rows } = await query(
		`insert into chat_wake_fire(wake_id,fire,user_id,root_session_id,kind,at,due_at,uncounted)
		 values($1,$2,$3,$4,$5,$6,$7,$8) returning kind,at,due_at,uncounted`,
		[
			row.id,
			fire,
			row.user_id,
			row.root_session_id,
			kind,
			now,
			dueAt,
			row.uncounted,
		],
	);
	return rows[0] as FireRow;
}

async function claimWake(
	query: PgQuery,
	id: string,
	now: number,
): Promise<WakeFire | null> {
	const { rows } = await query(
		`select ${COLUMNS} from chat_wake w
		 where w.id=$1 and w.status='active' and w.leased_until<=$2 and (w.due_at<=$2 or w.expires_at<=$2)
		 for update`,
		[id, now],
	);
	const row = rows[0] as WakeRow | undefined;
	if (!row) return null;
	const fire = row.fires + 1;
	const begun = await query(
		"select kind,at,due_at,uncounted from chat_wake_fire where wake_id=$1 and fire=$2",
		[id, fire],
	);
	const started =
		(begun.rows[0] as FireRow | undefined) ??
		(await startFire(query, row, now));
	if (!started) return null;
	await query("update chat_wake set leased_until=$2 where id=$1", [
		id,
		now + LEASE_MS,
	]);
	const events = await query(
		"select at,title,body from chat_wake_event where wake_id=$1 and fire=$2 order by at,key",
		[id, fire],
	);
	return {
		id,
		userId: row.user_id,
		sessionId: row.session_id,
		rootId: row.root_session_id,
		reason: row.reason,
		note: row.note,
		trigger: row.trigger,
		repeats: row.repeats,
		timezone: row.timezone,
		repositoryId: row.repository_id === null ? null : Number(row.repository_id),
		fire,
		kind: started.kind,
		at: started.at,
		dueAt: started.due_at,
		events: events.rows as WakeEventRecord[],
		moreEvents: started.uncounted,
	};
}

/** Takes the wakes that are due. Each is nobody else's until it is settled or its lease ends. */
export async function claimDueWakes(input: {
	readonly now: number;
	readonly limit?: number;
}): Promise<WakeFire[]> {
	const { now } = input;
	const { rows } = await poolQuery(
		`select id,user_id from chat_wake
		 where status='active' and leased_until<=$1 and (due_at<=$1 or expires_at<=$1)
		 order by least(due_at,expires_at) limit $2`,
		[now, input.limit ?? 50],
	);
	const fires: WakeFire[] = [];
	for (const row of rows as { id: string; user_id: string }[]) {
		const fire = await withKeyedTransaction(accountKey(row.user_id), (query) =>
			claimWake(query, row.id, now),
		);
		if (fire) fires.push(fire);
	}
	return fires;
}

export type WakeOutcome =
	| { readonly sent: true; readonly now: number }
	| {
			readonly sent: false;
			readonly problem: string;
			/** Trying again cannot help. */
			readonly final?: boolean;
			readonly now: number;
	  };

/** After the send: the wake waits on, is over, or is tried again later. */
export async function settleWake(fire: WakeFire, outcome: WakeOutcome) {
	const { now } = outcome;
	await withKeyedTransaction(accountKey(fire.userId), async (query) => {
		if (!outcome.sent) {
			await query(
				`update chat_wake set failures=failures+1,problem=$3,
				   leased_until=$4+least(30,power(2,failures))*60000,
				   status=case when status='active' and ($5 or failures+1>=$6) then 'blocked' else status end,
				   ended_at=case when status='active' and ($5 or failures+1>=$6) then $4 else ended_at end
				 where id=$1 and fires=$2-1`,
				[
					fire.id,
					fire.fire,
					outcome.problem.slice(0, 300),
					now,
					outcome.final ?? false,
					CHAT_WAKE_LIMITS.deliveryAttempts,
				],
			);
			return;
		}
		const waiting = await query(
			"select 1 from chat_wake_event where wake_id=$1 and fire is null limit 1",
			[fire.id],
		);
		const goesOn = fire.repeats && fire.kind !== "expired";
		const dueAt = !goesOn
			? null
			: waiting.rows.length
				? now + CHAT_WAKE_LIMITS.betweenFiresMs
				: nextWakeDueAt(fire.trigger, fire.dueAt, now);
		const ended = fire.kind === "expired" ? "expired" : "done";
		await query(
			`update chat_wake set fires=$2,failures=0,problem=null,leased_until=0,uncounted=greatest(0,uncounted-$3),
			   due_at=case when status='active' then $4 else due_at end,
			   status=case when status='active' and not $5 then $6 else status end,
			   ended_at=case when status='active' and not $5 then $7 else ended_at end
			 where id=$1 and fires=$2-1`,
			[fire.id, fire.fire, fire.moreEvents, dueAt, goesOn, ended, now],
		);
		await query(
			"delete from chat_wake_event where wake_id=$1 and fire is not null and at<$2",
			[fire.id, now - 3 * DAY],
		);
	});
	noteWakes(fire.userId, fire.rootId);
}

/** The repositories of the chat's project, the main one first. */
export async function chatRepositories(userId: string, sessionId: string) {
	const { rows } = await poolQuery(
		`select r.repository_id::text as repository_id,r.installation_id::text as installation_id,r.full_name
		 from agent_session s join project p on p.id=s.project_id and p.user_id=s.user_id
		 join project_repository r on r.project_id=p.id
		 where s.id=$2 and s.user_id=$1 order by r.position`,
		[userId, sessionId],
	);
	return rows.map((row) => ({
		repositoryId: Number(row.repository_id),
		installationId: Number(row.installation_id),
		fullName: String(row.full_name),
	}));
}

/** The person's time zone, as their browser last saved it for a project. */
export async function wakeTimezone(userId: string) {
	const { rows } = await poolQuery(
		"select timezone from ysq_wake_state where user_id=$1 and timezone is not null order by last_wake_at desc limit 1",
		[userId],
	);
	return validTimeZone(rows[0]?.timezone);
}
