import type { Here } from "#/domain/person-presence";
import type { NoticeSettings } from "#/domain/thread-notices";
import { database } from "./database";

/**
 * Notes where the person is and answers what their phones ring for. Without a
 * phone nothing is written, and null is answered: their computer always rings.
 */
export async function noteHere(
	userId: string,
	here: Here,
): Promise<NoticeSettings | null> {
	const { rows } = await database().query<NoticeSettings>(
		`with phones as (
		   select bool_or(d.needs_you) as needs_you,bool_or(d.finished) as finished
		   from phone_push_device d join auth_session a on a.id=d.session_id and a."expiresAt">now()
		   where d.user_id=$1 having count(*)>0),
		 noted as (
		   insert into person_presence(user_id,at,chat_id,needs_you,finished)
		   select $1,now(),$2,$3,$4 from phones
		   on conflict(user_id) do update set at=excluded.at,chat_id=excluded.chat_id,
		    needs_you=excluded.needs_you,finished=excluded.finished)
		 select needs_you as "needsYou",finished from phones`,
		[userId, here.chatId, here.needsYou, here.finished],
	);
	return rows[0] ?? null;
}
