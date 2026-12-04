import { database } from "./database";

/**
 * The server's side of moving a local chat to the cloud (docs/design/
 * local-first-chats.md, phase 5). Only the chat's own computer reaches these
 * (the edge checks the turn's device), and only for this one chat.
 */

/** The item ids the server holds for the chat, in order; null when the chat is not the user's. */
export async function deviceChatItemIds(userId: string, sessionId: string) {
	const owned = await database().query(
		"select 1 from agent_session where id=$1 and user_id=$2",
		[sessionId, userId],
	);
	if (!owned.rows.length) return null;
	const result = await database().query<{ item_id: string | null }>(
		"select item_id from agent_session_item where session_id=$1 order by position",
		[sessionId],
	);
	return result.rows.map((row) => row.item_id);
}

/**
 * Writes the chat's items from `from` on, only where the server's row is
 * missing or differs. Rows after the range are never touched or removed (the
 * running turn's items live there and its own writes own them). Idempotent.
 * Returns the number of rows written, or null when the chat is not the
 * user's.
 */
export async function restoreDeviceChatItems(
	userId: string,
	sessionId: string,
	from: number,
	items: readonly unknown[],
) {
	const bumped = await database().query<{ items_rev: string }>(
		`update agent_session set items_rev=items_rev+1,updated_at=now()
		 where id=$1 and user_id=$2 returning items_rev::text`,
		[sessionId, userId],
	);
	const revision = bumped.rows[0]?.items_rev;
	if (revision === undefined) return null;
	const written = await database().query(
		`insert into agent_session_item as i(session_id,position,kind,item_id,starts_turn,item,rev)
		 select $1,$2::int + n.o - 1,n.it->>'kind',n.it->>'id',agent_session_item_starts_turn(n.it),n.it,$4::bigint
		 from jsonb_array_elements($3::jsonb) with ordinality n(it,o)
		 on conflict (session_id,position) do update
		  set kind=excluded.kind,item_id=excluded.item_id,starts_turn=excluded.starts_turn,
		      item=excluded.item,rev=excluded.rev
		  where i.item is distinct from excluded.item`,
		[sessionId, from, JSON.stringify(items), revision],
	);
	return written.rowCount ?? 0;
}

/**
 * The chat moves to the cloud while its own computer's turn is still running
 * (the turn that called move_to_cloud settles itself afterwards): its next
 * turn runs on a VM, on the branch the computer pushed. `projectId` links a
 * project the move just made. False when the chat is not on that computer.
 */
export async function placeChatInCloudFromOwnTurn(input: {
	userId: string;
	sessionId: string;
	deviceId: string;
	branch: string;
	projectId: string | null;
}) {
	const result = await database().query(
		`update agent_session set execution_place='cloud',device_id=null,device_adopt_branch=null,
		 selected_branch=$4,working_branch=$4,project_id=coalesce($5,project_id),updated_at=now()
		 where id=$1 and user_id=$2 and execution_place='device' and device_id=$3 and chat_role is null`,
		[
			input.sessionId,
			input.userId,
			input.deviceId,
			input.branch,
			input.projectId,
		],
	);
	return (result.rowCount ?? 0) > 0;
}
