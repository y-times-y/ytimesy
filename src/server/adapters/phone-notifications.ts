import type { ComputerThreadEnd } from "#/domain/computer-thread-end";
import { type Here, phonesRing } from "#/domain/person-presence";
import {
	computerPhoneNotice,
	type EndedThread,
	PHONE_NOTIFICATION_CHANNEL,
	type PhoneNotice,
	type PhoneRegistration,
	phoneNotice,
} from "#/domain/phone-notifications";
import { WAKE_SENDERS } from "#/domain/session-item";
import { database } from "./database";
import { trackInvocationTask } from "./invocation-tasks";

const EXPO_PUSH = "https://exp.host/--/api/v2/push/send";
const TIMEOUT_MS = 5_000;
/** Expo's most messages in one request. */
const MOST_PHONES = 100;

/** This session's phone and what it wants to hear; a phone has one session. */
export async function registerPhone(
	session: { readonly id: string; readonly userId: string },
	{ token, needsYou, finished }: PhoneRegistration,
) {
	await database().query(
		"delete from phone_push_device where token=$1 and session_id<>$2",
		[token, session.id],
	);
	await database().query(
		`insert into phone_push_device(session_id,user_id,token,needs_you,finished)
		 values($1,$2,$3,$4,$5)
		 on conflict(session_id) do update set token=excluded.token,
		  needs_you=excluded.needs_you,finished=excluded.finished,updated_at=now()`,
		[session.id, session.userId, token, needsYou, finished],
	);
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

type Person = {
	readonly phones: { token: string; needsYou: boolean; finished: boolean }[];
	/** Where they last were at a computer (person-presence.ts). */
	readonly here: (Here & { agoMs: number }) | null;
};
type EndedRow = EndedThread & Person;

const PHONES_JSON =
	"(select jsonb_agg(jsonb_build_object('token',token,'needsYou',needs_you,'finished',finished)) from phones) as phones";
const hereJson = (userId: string) =>
	`(select jsonb_build_object('chatId',p.chat_id,'needsYou',p.needs_you,'finished',p.finished,
	   'agoMs',extract(epoch from now()-p.at)*1000) from person_presence p where p.user_id=${userId}) as here`;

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
	  or exists(select 1 from agent_peer_inbox q where q.recipient_id=s.id and not q.accepted) as "goesOn",
	 ${PHONES_JSON},${hereJson("s.user_id")}
	from agent_session s where s.id=$1 and exists(select 1 from phones)`;

/** Exported for its test; everything else goes through notifyPhones. */
export async function tellPhones(sessionId: string) {
	const { rows } = await database().query<EndedRow>(ENDED_THREAD_SQL, [
		sessionId,
		WAKE_SENDERS,
	]);
	const ended = rows[0];
	const notice = ended && phoneNotice(ended);
	if (notice) await ring(ended, notice);
}

const COMPUTER_SQL = `with phones as (
	 select d.token,d.needs_you,d.finished from phone_push_device d
	 join auth_session a on a.id=d.session_id and a."expiresAt">now()
	 where d.user_id=$1 limit ${MOST_PHONES})
	select c.platform,${PHONES_JSON},${hereJson("c.user_id")}
	from local_device c where c.user_id=$1 and c.id=$2 and c.revoked_at is null
	 and exists(select 1 from phones)`;

/** The same for a thread the server never sees: its computer says it ended. */
export async function tellPhonesOfComputerThread(ended: {
	readonly userId: string;
	readonly deviceId: string;
	readonly chatId: string;
	readonly end: ComputerThreadEnd;
}) {
	const { rows } = await database().query<Person & { platform: string | null }>(
		COMPUTER_SQL,
		[ended.userId, ended.deviceId],
	);
	const person = rows[0];
	if (!person) return;
	await ring(
		person,
		computerPhoneNotice({
			deviceId: ended.deviceId,
			platform: person.platform,
			sessionId: ended.chatId,
			end: ended.end,
		}),
	);
}

async function ring({ here, phones }: Person, notice: PhoneNotice) {
	const { setting } = notice;
	if (!phonesRing({ here, chatId: notice.thread.sessionId, setting })) return;
	const tokens = phones
		.filter((phone) => phone[setting])
		.map(({ token }) => token);
	if (tokens.length) await send(tokens, notice);
}

type Ticket = { status?: string; details?: { error?: string } };

async function send(tokens: readonly string[], notice: PhoneNotice) {
	const body = JSON.stringify(
		tokens.map((to) => ({
			to,
			title: notice.title,
			body: notice.body,
			data: notice.thread,
			sound: "default",
			priority: "high",
			channelId: PHONE_NOTIFICATION_CHANNEL,
		})),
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
