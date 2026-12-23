import { database } from "./database";

/**
 * The server's side of moving a local chat to the cloud (docs/design/
 * local-first-chats.md, phase 5). Only the chat's own computer reaches these
 * (the edge checks the turn's device), and only for this one chat.
 *
 * With the local-first flag on, a chat on a computer is content-free on the
 * server (content_home='device'): the migration's triggers refuse every
 * content write for it. The move therefore changes where the content lives
 * and writes the items in ONE transaction (the first history write), and a
 * failed move is undone in one transaction (`abortDeviceChatMove`): the chat
 * is back on its computer, content-free, with no item left on the server.
 */

/**
 * What the server holds of the chat: the item ids in order and where its
 * content lives. Null when the chat is not the user's.
 */
export async function deviceChatMoveState(userId: string, sessionId: string) {
	const owned = await database().query<{ content_home: string }>(
		"select content_home from agent_session where id=$1 and user_id=$2",
		[sessionId, userId],
	);
	const row = owned.rows[0];
	if (!row) return null;
	const result = await database().query<{ item_id: string | null }>(
		"select item_id from agent_session_item where session_id=$1 order by position",
		[sessionId],
	);
	return {
		ids: result.rows.map((item) => item.item_id),
		contentHome: row.content_home === "device" ? "device" : "account",
	} as const;
}

/**
 * Writes the chat's items from `from` on, only where the server's row is
 * missing or differs. Rows after the range are never touched or removed (the
 * running turn's items live there and its own writes own them). Idempotent.
 * Returns the number of rows written, or null when the chat is not the
 * user's.
 *
 * A content-free chat (content_home='device') refuses every content write, so
 * the first write here makes the chat's content live in the account IN THE
 * SAME TRANSACTION as the items. The chat is still on its computer until
 * `placeChatInCloudFromOwnTurn`; a failed write rolls back and leaves it as
 * it was.
 */
export async function restoreDeviceChatItems(
	userId: string,
	sessionId: string,
	from: number,
	items: readonly unknown[],
) {
	const client = await database().connect();
	try {
		await client.query("begin");
		const bumped = await client.query<{ items_rev: string }>(
			`update agent_session set items_rev=items_rev+1,content_home='account',updated_at=now()
			 where id=$1 and user_id=$2 and execution_place='device' returning items_rev::text`,
			[sessionId, userId],
		);
		const revision = bumped.rows[0]?.items_rev;
		if (revision === undefined) {
			await client.query("rollback");
			return null;
		}
		const written = await client.query(
			`insert into agent_session_item as i(session_id,position,kind,item_id,starts_turn,item,rev)
			 select $1,$2::int + n.o - 1,n.it->>'kind',n.it->>'id',agent_session_item_starts_turn(n.it),n.it,$4::bigint
			 from jsonb_array_elements($3::jsonb) with ordinality n(it,o)
			 on conflict (session_id,position) do update
			  set kind=excluded.kind,item_id=excluded.item_id,starts_turn=excluded.starts_turn,
			      item=excluded.item,rev=excluded.rev
			  where i.item is distinct from excluded.item`,
			[sessionId, from, JSON.stringify(items), revision],
		);
		await client.query("commit");
		return written.rowCount ?? 0;
	} catch (error) {
		await client.query("rollback").catch(() => undefined);
		throw error;
	} finally {
		client.release();
	}
}

/**
 * Puts a half-moved chat back: it is still on its computer
 * (execution_place='device'), so the items a move wrote are removed and its
 * content is the computer's again (content_home='device'), in one
 * transaction. A chat already in the cloud is never touched. Only for a chat
 * that was content-free when the move began (the server held no item of it).
 * True when it was put back.
 */
export async function abortDeviceChatMove(userId: string, sessionId: string) {
	const client = await database().connect();
	try {
		await client.query("begin");
		const locked = await client.query(
			`select 1 from agent_session where id=$1 and user_id=$2
			 and execution_place='device' and content_home='account' for update`,
			[sessionId, userId],
		);
		if (!locked.rows.length) {
			await client.query("rollback");
			return false;
		}
		await client.query("delete from agent_session_item where session_id=$1", [
			sessionId,
		]);
		await client.query(
			"update agent_session set content_home='device',items_rev=0,updated_at=now() where id=$1",
			[sessionId],
		);
		await client.query("commit");
		return true;
	} catch (error) {
		await client.query("rollback").catch(() => undefined);
		throw error;
	} finally {
		client.release();
	}
}

/**
 * The chat moves to the cloud while its own computer's turn is still running
 * (the turn that called move_to_cloud settles itself afterwards): its next
 * turn runs on a VM, on the branch the computer pushed. `projectId` links a
 * project the move just made. The place, the content's home and the cleared
 * computer change in one statement. False when the chat is not on that
 * computer.
 *
 * In another project the chat takes that project's next thread number, under
 * the project's row lock, as a new chat does (20261118120000_thread_number.sql
 * numbers inserts only). A counter behind its own chats, which moves left
 * before this, is caught up first.
 */
export async function placeChatInCloudFromOwnTurn(input: {
	userId: string;
	sessionId: string;
	deviceId: string;
	branch: string;
	projectId: string | null;
}) {
	const result = await database().query(
		`with chat as (
		   select id,project_id from agent_session
		   where id=$1 and user_id=$2 and execution_place='device' and device_id=$3 and chat_role is null
		   for update
		 ), numbered as (
		   update project p set thread_counter=1+greatest(p.thread_counter,
		     (select max(s.thread_number) from agent_session s where s.project_id=p.id))
		   from chat
		   where p.id=$5 and chat.project_id is distinct from p.id
		   returning p.thread_counter
		 )
		 update agent_session s set execution_place='cloud',content_home='account',device_id=null,device_folder=null,device_adopt_branch=null,
		 selected_branch=$4,working_branch=$4,project_id=coalesce($5,s.project_id),
		 thread_number=coalesce((select thread_counter from numbered),s.thread_number),updated_at=now()
		 from chat where s.id=chat.id`,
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
