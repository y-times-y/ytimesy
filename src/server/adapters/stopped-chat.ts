import { database } from "./database";

/**
 * Whether the chat's newest turn was stopped (the person's Stop, or a lead
 * stopping its helper). What agents left behind (a report, a finished command,
 * a message still on its way) never starts such a chat again: it waits for the
 * next message. Stop can only drop what is already there, and some of it
 * arrives later (production 2026-12-30: 2 s and 60 s after Stop).
 */
export async function lastTurnWasStopped(
	userId: string,
	sessionId: string,
): Promise<boolean> {
	const result = await database().query<{ cancel_requested: boolean }>(
		`select cancel_requested from api_turn where user_id=$1 and session_id=$2
		 order by created_at desc limit 1`,
		[userId, sessionId],
	);
	return result.rows[0]?.cancel_requested ?? false;
}
