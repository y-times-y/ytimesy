import {
	INBOX_MAX_PER_DEVICE,
	INBOX_MAX_SEALED_BYTES,
	INBOX_TTL_MS,
} from "#/domain/device-hub-protocol";
import { toBase64Url } from "#/domain/sealed-box";
import { database } from "./database";

/**
 * The transit queue (docs/design/local-first-chats.md 3.6): messages sent from
 * another device to a computer's chat, sealed to that computer's public key
 * (domain/sealed-box.ts). A row is deleted when the computer acknowledges it
 * (it stored the message first) and expires in minutes otherwise: a send
 * needs an online computer. The server never holds plaintext at rest.
 */
export type InboxEnqueue = "queued" | "duplicate" | "full" | "too-large";

export async function enqueueInbox(input: {
	readonly userId: string;
	readonly deviceId: string;
	readonly chatId: string;
	readonly messageId: string;
	readonly sealed: Uint8Array;
	/** The public key it was sealed to. */
	readonly recipientKey: string;
}): Promise<InboxEnqueue> {
	if (input.sealed.length > INBOX_MAX_SEALED_BYTES) return "too-large";
	const live = await database().query<{ n: string }>(
		"select count(*)::text as n from local_chat_inbox where device_id=$1 and expires_at>now()",
		[input.deviceId],
	);
	if (Number(live.rows[0]?.n ?? 0) >= INBOX_MAX_PER_DEVICE) return "full";
	const inserted = await database().query(
		`insert into local_chat_inbox(user_id,device_id,chat_id,message_id,sealed,recipient_key,expires_at)
		 values($1,$2,$3,$4,$5,$6,now()+make_interval(secs => $7))
		 on conflict (chat_id,message_id) do nothing`,
		[
			input.userId,
			input.deviceId,
			input.chatId,
			input.messageId,
			Buffer.from(input.sealed),
			input.recipientKey,
			INBOX_TTL_MS / 1000,
		],
	);
	return (inserted.rowCount ?? 0) > 0 ? "queued" : "duplicate";
}

/** A computer's waiting messages, oldest first (expired rows are not offered). */
export async function listInbox(userId: string, deviceId: string, limit = 20) {
	const result = await database().query<{
		id: string;
		chat_id: string;
		message_id: string;
		sealed: Uint8Array;
		recipient_key: string;
		created_at: Date;
	}>(
		`select id::text as id,chat_id::text as chat_id,message_id,sealed,recipient_key,created_at
		 from local_chat_inbox
		 where user_id=$1 and device_id=$2 and expires_at>now()
		 order by created_at limit $3`,
		[userId, deviceId, limit],
	);
	return result.rows.map((row) => ({
		id: row.id,
		chatId: row.chat_id,
		messageId: row.message_id,
		sealed: toBase64Url(new Uint8Array(row.sealed)),
		recipientKey: row.recipient_key,
		createdAt: new Date(row.created_at).toISOString(),
	}));
}

/** Deletes the rows this computer stored; the count it deleted. Only its own rows. */
export async function ackInbox(
	userId: string,
	deviceId: string,
	ids: readonly string[],
) {
	const result = await database().query(
		`delete from local_chat_inbox where user_id=$1 and device_id=$2 and id = any($3::uuid[]) returning id`,
		[userId, deviceId, ids],
	);
	return result.rowCount ?? 0;
}

/** Deletes expired rows (the sweeper); how many went. */
export async function sweepInbox() {
	const result = await database().query(
		"delete from local_chat_inbox where expires_at<=now() returning id",
	);
	return result.rowCount ?? 0;
}

/** The oldest row's age in seconds, for the alert "a row older than its TTL exists"; null when empty. */
export async function oldestInboxAgeSeconds() {
	const result = await database().query<{ age: number | null }>(
		"select extract(epoch from now()-min(created_at))::float as age from local_chat_inbox",
	);
	return result.rows[0]?.age ?? null;
}
