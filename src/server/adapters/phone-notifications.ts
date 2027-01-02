import {
	agentsBox,
	type BoxThread,
	LIVE_BOX,
	LIVE_BOX_STAYS_MS,
	liveBox,
	liveBoxIsOver,
	PHONE_AGENTS_CHANNEL,
	PHONE_AGENTS_TAG,
} from "#/domain/phone-agents";
import {
	type EndedThread,
	PHONE_NOTIFICATION_CHANNEL,
	type PhoneRegistration,
	phoneNotice,
} from "#/domain/phone-notifications";
import { WAKE_SENDERS } from "#/domain/session-item";
import { SUPER_AGENT_NAME } from "#/domain/y-squared";
import { startAfterResponse } from "./after-response";
import { applePushKey, updateLiveBox } from "./apple-push";
import { database } from "./database";
import { trackInvocationTask } from "./invocation-tasks";

const EXPO_PUSH = "https://exp.host/--/api/v2/push/send";
const TIMEOUT_MS = 5_000;
/** Expo's most messages in one request. */
const MOST_PHONES = 100;

/** This session's phone and what it wants to hear; a phone has one session. */
export async function registerPhone(
	session: { readonly id: string; readonly userId: string },
	{ token, needsYou, finished, working, liveToken }: PhoneRegistration,
) {
	await database().query(
		"delete from phone_push_device where token=$1 and session_id<>$2",
		[token, session.id],
	);
	await database().query(
		`insert into phone_push_device(session_id,user_id,token,needs_you,finished,working,live_token)
		 values($1,$2,$3,$4,$5,$6,$7)
		 on conflict(session_id) do update set token=excluded.token,
		  needs_you=excluded.needs_you,finished=excluded.finished,
		  working=excluded.working,live_token=excluded.live_token,updated_at=now()`,
		[
			session.id,
			session.userId,
			token,
			needsYou,
			finished,
			working,
			liveToken ?? null,
		],
	);
}

/**
 * Shows the person's phones what every agent is doing, each time a thread's
 * turn starts or ends. Best effort, like notifyPhones. A helper's turn changes
 * nothing there: its thread is the one shown.
 */
export function showAgents(turn: {
	readonly userId: string;
	readonly parentSessionId: string | null;
}) {
	if (turn.parentSessionId) return;
	const show = () =>
		tellAgents(turn.userId).catch((error: unknown) => {
			console.warn("Phones were not shown the agents.", {
				error: error instanceof Error ? error.message : String(error),
			});
		});
	// A send never waits for it.
	if (!startAfterResponse(show)) void trackInvocationTask(show());
}

/**
 * Threads with a turn now, and those whose last one ended lately: an hour for
 * finished work, a working day for what waits on the person. Super agents wake
 * all day by themselves, so theirs shows only when it needs the person.
 */
const THREADS_SQL = `coalesce((select jsonb_agg(jsonb_build_object(
	   'id',s.id,'threadNumber',s.thread_number,
	   'since',case when t.state in ('queued','running') then t.created_at end,
	   'title',case when s.chat_role='y2' then $2 else s.title end,
	   'running',t.state in ('queued','running'),'stopped',t.state='cancelled',
	   'turnStatus',s.turn_status,'waitingOn',s.waiting_on,
	   'pullNumber',(select max(l.pull_number) from pull_request_link l where l.session_id=s.id)
	  ) order by t.created_at desc)
	  from agent_session s
	  join lateral (select state,created_at,updated_at from api_turn
	   where session_id=s.id order by created_at desc limit 1) t on true
	  where s.user_id=$1 and s.parent_session_id is null and s.archived_at is null
	   and s.updated_at>now()-interval '1 day'
	   and (s.chat_role is distinct from 'y2' or coalesce(s.waiting_on,'failed')<>'failed')
	   and (t.state in ('queued','running') or t.updated_at>now()-case
	    when coalesce(s.waiting_on,'failed')<>'failed' then interval '8 hours'
	    else interval '1 hour' end)),'[]'::jsonb) as threads`;
const AGENTS_SQL = `with phones as (
	 select d.token,d.working,d.live_token from phone_push_device d
	 join auth_session a on a.id=d.session_id and a."expiresAt">now()
	 where d.user_id=$1 and (d.working or d.live_token is not null) limit ${MOST_PHONES})
	select (select coalesce(jsonb_agg(token),'[]'::jsonb) from phones where working) as tokens,
	 (select coalesce(jsonb_agg(live_token),'[]'::jsonb) from phones where live_token is not null) as "liveTokens",
	 ${THREADS_SQL}
	where exists(select 1 from phones)`;

/** What the iPhone's box shows now, for the app to start or correct it. */
export async function agentsNow(userId: string) {
	const { rows } = await database().query<{ threads: BoxThread[] }>(
		`select ${THREADS_SQL}`,
		[userId, SUPER_AGENT_NAME],
	);
	return liveBox(rows[0]?.threads ?? []);
}

/** The boxes on iPhones. One that left its phone is forgotten. */
async function tellLiveBoxes(
	tokens: readonly string[],
	threads: readonly BoxThread[],
) {
	const key = applePushKey();
	if (!key || !tokens.length) return;
	const box = liveBox(threads);
	const over = !box || liveBoxIsOver(box);
	const told = await Promise.allSettled(
		tokens.map((token) =>
			updateLiveBox(key, token, {
				name: LIVE_BOX,
				props: box ?? { title: "", working: 0, needs: 0, rows: [], more: 0 },
				...(over && {
					// Nothing left to show: it goes at once.
					leavesAt: box ? Date.now() + LIVE_BOX_STAYS_MS : Date.now() - 1_000,
				}),
			}),
		),
	);
	const gone = tokens.filter((_, index) => {
		const answer = told[index];
		return answer?.status === "fulfilled" && (over || !answer.value);
	});
	if (gone.length)
		await database().query(
			"update phone_push_device set live_token=null where live_token=any($1::text[])",
			[gone],
		);
	const failed = told.find((answer) => answer.status === "rejected");
	if (failed) throw failed.reason;
}

/** Exported for its test; everything else goes through showAgents. */
export async function tellAgents(userId: string) {
	const { rows } = await database().query<{
		tokens: string[];
		liveTokens: string[];
		threads: BoxThread[];
	}>(AGENTS_SQL, [userId, SUPER_AGENT_NAME]);
	if (!rows[0]) return;
	const { tokens, liveTokens, threads } = rows[0];
	const box = agentsBox(threads);
	const [boxes, notified] = await Promise.allSettled([
		tellLiveBoxes(liveTokens, threads),
		box && tokens.length
			? send(tokens, {
					title: box.title,
					body: box.body,
					tag: PHONE_AGENTS_TAG,
					collapseId: PHONE_AGENTS_TAG,
					channelId: PHONE_AGENTS_CHANNEL,
				})
			: undefined,
	]);
	if (notified.status === "rejected") throw notified.reason;
	if (boxes.status === "rejected") throw boxes.reason;
}

type EndedTurn = {
	readonly sessionId: string;
	readonly state: "completed" | "failed" | "cancelled";
	readonly parentSessionId: string | null;
};

/**
 * Tells the person's phones that a thread's turn ended. Best effort: never
 * throws, and the settled turn does not wait for it.
 */
export function notifyPhones(ended: EndedTurn) {
	// A stop is the person's own doing, and a helper reports to its lead.
	if (ended.state === "cancelled" || ended.parentSessionId) return;
	void trackInvocationTask(
		tellPhones(ended.sessionId).catch((error: unknown) => {
			console.warn("Phones were not told a turn ended.", {
				sessionId: ended.sessionId,
				error: error instanceof Error ? error.message : String(error),
			});
		}),
	);
}

type EndedRow = EndedThread & {
	readonly phones: { token: string; needsYou: boolean; finished: boolean }[];
};

/** Nothing is read of the thread when no phone is registered. */
const ENDED_THREAD_SQL = `with phones as (
	 select d.token,d.needs_you,d.finished from phone_push_device d
	 join agent_session s on s.user_id=d.user_id
	 join auth_session a on a.id=d.session_id and a."expiresAt">now()
	 where s.id=$1 limit ${MOST_PHONES})
	select s.id::text as "sessionId",s.project_id::text as "projectId",s.title,
	 s.chat_role is not distinct from 'y2' as "superAgent",
	 s.turn_status as "turnStatus",s.waiting_on as "waitingOn",
	 case when s.chat_role is distinct from 'y2' then true
	  else coalesce((select i.item->>'sentBy' from agent_session_item i
	   where i.session_id=s.id and i.kind='userMessage'
	   order by i.position desc limit 1),'person')<>all($2::text[]) end as asked,
	 exists(select 1 from api_turn t where t.session_id=s.id and t.state in ('queued','running'))
	  or exists(select 1 from agent_peer_inbox q where q.recipient_id=s.id and not q.accepted
	   -- Notes about the machine wait for a next turn and never start one.
	   and q.id not like 'fresh-machine:%' and q.id not like 'setup-catch-up:%') as "goesOn",
	 (select jsonb_agg(jsonb_build_object('token',token,'needsYou',needs_you,'finished',finished)) from phones) as phones
	from agent_session s where s.id=$1 and exists(select 1 from phones)`;

/** Exported for its test; everything else goes through notifyPhones. */
export async function tellPhones(sessionId: string) {
	const { rows } = await database().query<EndedRow>(ENDED_THREAD_SQL, [
		sessionId,
		WAKE_SENDERS,
	]);
	const ended = rows[0];
	const notice = ended && phoneNotice(ended);
	if (!notice) return;
	const tokens = ended.phones
		.filter((phone) => phone[notice.setting])
		.map(({ token }) => token);
	if (tokens.length)
		await send(tokens, {
			title: notice.title,
			body: notice.body,
			data: notice.thread,
			sound: "default",
			channelId: PHONE_NOTIFICATION_CHANNEL,
		});
}

type Ticket = { status?: string; details?: { error?: string } };

async function send(
	tokens: readonly string[],
	message: { title: string; body: string; channelId: string } & Record<
		string,
		unknown
	>,
) {
	const body = JSON.stringify(
		tokens.map((to) => ({ to, priority: "high", ...message })),
	);
	const post = () =>
		fetch(EXPO_PUSH, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body,
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
	let response = await post();
	// Refused whole, so nothing was sent: once more. A lost answer is not
	// repeated: the phone would ring twice.
	if (response.status === 429 || response.status >= 500)
		response = await post();
	if (!response.ok) throw new Error(`Expo answered ${response.status}.`);
	const { data } = (await response.json()) as { data?: Ticket[] };
	// The app was removed from these phones.
	const gone = tokens.filter(
		(_, index) => data?.[index]?.details?.error === "DeviceNotRegistered",
	);
	if (gone.length)
		await database().query(
			"delete from phone_push_device where token=any($1::text[])",
			[gone],
		);
}
