import { database } from "./database";

/**
 * The server's side of moving a local-only chat (docs/design/local-only-chats.md,
 * 4.6). A chat of a local-only user has no record here, so the move CREATES the
 * cloud chat instead of flipping one:
 *
 * - `stageMoveItems` keeps the history pieces the computer uploads in
 *   `device_move_staging`, where no list or read looks (the migration
 *   20261208000000_device_move_staging.sql);
 * - `commitMove` makes the chat and its items from them in ONE transaction, so
 *   a move either exists whole in the cloud or not at all;
 * - `abortMove` (or the one-hour sweep inside `stageMoveItems`) removes what a
 *   failed or abandoned move left;
 * - `cloudChatForComputer` and `deleteCloudChatAfterCopy` are Move to computer:
 *   the app reads the cloud chat as its owner, writes its own copy, and only
 *   then asks for the cloud chat to be deleted.
 *
 * Only the signed-in owner's own device reaches these (the edge checks the
 * device identity and the local-only rollout before calling).
 */

/** A staged move older than this is an abandoned one. */
export const MOVE_STAGING_TTL_MS = 60 * 60_000;

export type MoveCommitRefusal =
	| "incomplete"
	| "chat-exists"
	| "no-staged-history";

/** Pieces the computer uploaded, kept until the commit. Idempotent per position. */
export async function stageMoveItems(input: {
	readonly userId: string;
	readonly moveId: string;
	readonly chatId: string;
	readonly from: number;
	readonly items: readonly unknown[];
}) {
	// Abandoned moves go as new ones arrive (no timer is needed).
	await database().query(
		"delete from device_move_staging where created_at < now() - ($1::bigint * interval '1 millisecond')",
		[MOVE_STAGING_TTL_MS],
	);
	const result = await database().query(
		`insert into device_move_staging as s(move_id,user_id,chat_id,position,item)
		 select $1,$2,$3,$4::int + n.o - 1,n.it
		 from jsonb_array_elements($5::jsonb) with ordinality n(it,o)
		 -- A repeat of a piece rewrites it; a move id belongs to one user and one chat.
		 on conflict (move_id,position) do update set item=excluded.item
		  where s.user_id=excluded.user_id and s.chat_id=excluded.chat_id`,
		[
			input.moveId,
			input.userId,
			input.chatId,
			input.from,
			JSON.stringify(input.items),
		],
	);
	return result.rowCount ?? 0;
}

/** Removes what a move staged (a failed upload, a declined commit). True when anything went. */
export async function abortMove(userId: string, moveId: string) {
	const result = await database().query(
		"delete from device_move_staging where move_id=$1 and user_id=$2",
		[moveId, userId],
	);
	return (result.rowCount ?? 0) > 0;
}

/**
 * Makes the cloud chat from the staged pieces. One transaction: the chat row
 * (the computer's chat id, so every link to it keeps working), its items, and
 * the staging cleanup. Refused, with nothing changed, when the staged items
 * are not exactly `count` in order, or when a chat of that id already holds
 * content (a leftover empty record of this user's own is replaced).
 */
export async function commitMove(input: {
	readonly userId: string;
	readonly moveId: string;
	readonly chatId: string;
	readonly projectId: string;
	readonly workspaceId: string;
	readonly branch: string;
	readonly title: string;
	readonly count: number;
}): Promise<{ ok: true } | { ok: false; reason: MoveCommitRefusal }> {
	const client = await database().connect();
	try {
		await client.query("begin");
		const staged = await client.query<{ n: string; last: string | null }>(
			`select count(*)::text n, max(position)::text last
			 from device_move_staging where move_id=$1 and user_id=$2 and chat_id=$3`,
			[input.moveId, input.userId, input.chatId],
		);
		const n = Number(staged.rows[0]?.n ?? 0);
		if (n === 0 && input.count > 0) {
			await client.query("rollback");
			return { ok: false, reason: "no-staged-history" };
		}
		if (
			n !== input.count ||
			(n > 0 && Number(staged.rows[0]?.last) !== n - 1)
		) {
			await client.query("rollback");
			return { ok: false, reason: "incomplete" };
		}
		const existing = await client.query<{ user_id: string; item_rows: string }>(
			`select s.user_id, (select count(*)::text from agent_session_item i where i.session_id=s.id) item_rows
			 from agent_session s where s.id=$1 for update`,
			[input.chatId],
		);
		const row = existing.rows[0];
		if (row) {
			// Only this user's own empty leftover may be replaced.
			if (row.user_id !== input.userId || Number(row.item_rows) > 0) {
				await client.query("rollback");
				return { ok: false, reason: "chat-exists" };
			}
			await client.query("delete from agent_session where id=$1", [
				input.chatId,
			]);
		}
		await client.query(
			`insert into agent_session(id,user_id,project_id,workspace_id,harness,title,status,
			  execution_place,selected_branch,working_branch,machine_provider,items_rev)
			 values($1,$2,$3,$4,'api',$5,'ready','cloud',$6,$6,'freestyle',1)`,
			[
				input.chatId,
				input.userId,
				input.projectId,
				input.workspaceId,
				input.title,
				input.branch,
			],
		);
		await client.query(
			`insert into agent_session_item(session_id,position,kind,item_id,starts_turn,item,rev)
			 select $1,s.position,s.item->>'kind',s.item->>'id',agent_session_item_starts_turn(s.item),s.item,1
			 from device_move_staging s where s.move_id=$2 and s.user_id=$3 and s.chat_id=$1
			 order by s.position`,
			[input.chatId, input.moveId, input.userId],
		);
		await client.query("delete from device_move_staging where move_id=$1", [
			input.moveId,
		]);
		await client.query("commit");
		return { ok: true };
	} catch (error) {
		await client.query("rollback").catch(() => undefined);
		throw error;
	} finally {
		client.release();
	}
}

/**
 * The rest of the turn that moved the chat (the move's own result and the
 * closing message), sent once that turn ended on the computer. The items go
 * right after `after` and what of the turn is already there, before anything
 * the chat got in the cloud since; an item already there (the person's "yes",
 * sent with the move) takes its ended form. One transaction under the chat's
 * row lock. Sent again, it finds every item in place and changes nothing.
 * Refused while a cloud turn runs: its writer counts positions, so the
 * computer keeps the items and sends them later.
 */
export async function finishMovedTurn(input: {
	readonly userId: string;
	readonly chatId: string;
	readonly after: string | null;
	readonly items: readonly unknown[];
}): Promise<
	| { ok: true; projectId: string }
	| { ok: false; reason: "not-found" | "running" }
> {
	const items = input.items as readonly { readonly id?: unknown }[];
	const ids = items.map((item) => String(item.id ?? ""));
	const client = await database().connect();
	const stop = async (reason: "not-found" | "running") => {
		await client.query("rollback");
		return { ok: false as const, reason };
	};
	try {
		await client.query("begin");
		const chat = (
			await client.query<{
				project_id: string;
				turn_status: string | null;
				rev: string;
			}>(
				`select project_id::text, turn_status, (items_rev+1)::text rev from agent_session
				 where id=$1 and user_id=$2 and parent_session_id is null and execution_place='cloud' for update`,
				[input.chatId, input.userId],
			)
		).rows[0];
		if (!chat || ids.includes("")) return await stop("not-found");
		const held = new Map(
			(
				await client.query<{ item_id: string; position: number }>(
					`select item_id, position from agent_session_item
					 where session_id=$1 and item_id = any($2::text[])`,
					[input.chatId, input.after === null ? ids : [input.after, ...ids]],
				)
			).rows.map((row) => [row.item_id, row.position]),
		);
		const anchor = input.after === null ? -1 : held.get(input.after);
		// The place it belongs is gone (the history was restored to before it).
		if (anchor === undefined) return await stop("not-found");
		const fresh = items.filter((_, index) => !held.has(ids[index] as string));
		if (!fresh.length) {
			await client.query("rollback");
			return { ok: true, projectId: chat.project_id };
		}
		if (chat.turn_status === "running") return await stop("running");
		const known = ids.flatMap((id) => held.get(id) ?? []);
		const last = Math.max(anchor, ...known);
		// Two steps, through negative positions: the key is (chat, position).
		await client.query(
			"update agent_session_item set position=-position-1-$3::int where session_id=$1 and position>$2",
			[input.chatId, last, fresh.length],
		);
		await client.query(
			"update agent_session_item set position=-position-1, rev=$2 where session_id=$1 and position<0",
			[input.chatId, chat.rev],
		);
		await client.query(
			`update agent_session_item i set item=n.it, rev=$3
			 from jsonb_array_elements($2::jsonb) n(it)
			 where i.session_id=$1 and i.item_id=n.it->>'id' and i.item is distinct from n.it`,
			[
				input.chatId,
				JSON.stringify(items.filter((_, i) => held.has(ids[i] as string))),
				chat.rev,
			],
		);
		await client.query(
			`insert into agent_session_item(session_id,position,kind,item_id,starts_turn,item,rev)
			 select $1,$2::int + n.o,n.it->>'kind',n.it->>'id',agent_session_item_starts_turn(n.it),n.it,$4
			 from jsonb_array_elements($3::jsonb) with ordinality n(it,o)`,
			[input.chatId, last, JSON.stringify(fresh), chat.rev],
		);
		// The rows are the truth from the first one written here (transcript_rows_source.sql).
		await client.query(
			`update agent_session set items_rev=$2,updated_at=now(),
			  items_base=least(coalesce(items_base,items_len,0),$3::int) where id=$1`,
			[input.chatId, chat.rev, Math.min(last + 1, ...known)],
		);
		await client.query("commit");
		return { ok: true, projectId: chat.project_id };
	} catch (error) {
		await client.query("rollback").catch(() => undefined);
		throw error;
	} finally {
		client.release();
	}
}

/** What the cloud chat is, for the app that is about to copy it. Null when it is not the user's. */
export async function cloudChatForComputer(input: {
	readonly userId: string;
	readonly chatId: string;
	readonly from: number;
	readonly limit: number;
}) {
	const meta = await database().query<{
		title: string;
		selected_branch: string | null;
		working_branch: string | null;
		turn_status: string | null;
		repository: string | null;
		execution_place: string;
		unpushed: boolean;
	}>(
		// unpushed: the same rule as moveChatToDevice (local-devices.ts).
		`select s.title,s.selected_branch,s.working_branch,s.turn_status,s.execution_place,
		        p.full_name as repository,
		        exists (select 1 from agent_session_item n
		          where n.session_id=s.id and n.kind='notice'
		            and (n.item->>'message' like 'Changes are committed in this chat but were not pushed%'
		              or n.item->>'message' like 'Changes stay in this chat but were not committed%')
		            and n.position > coalesce((select max(o.position) from agent_session_item o
		              where o.session_id=s.id and o.kind='notice'
		                and o.item->'pullRequest'->>'state'='opened'),-1)) as unpushed
		 from agent_session s left join project p on p.id::text=s.project_id::text and p.user_id=s.user_id
		 where s.id=$1 and s.user_id=$2 and s.parent_session_id is null`,
		[input.chatId, input.userId],
	);
	const chat = meta.rows[0];
	if (!chat) return null;
	const items = await database().query<{ position: number; item: unknown }>(
		`select position,item from agent_session_item
		 where session_id=$1 and position >= $2 order by position limit $3`,
		[input.chatId, input.from, input.limit],
	);
	const total = await database().query<{ n: string }>(
		"select count(*)::text n from agent_session_item where session_id=$1",
		[input.chatId],
	);
	return {
		title: chat.title,
		branch: chat.working_branch ?? chat.selected_branch,
		repository: chat.repository,
		running: chat.turn_status === "running",
		unpushed: chat.unpushed === true,
		inCloud: chat.execution_place === "cloud",
		total: Number(total.rows[0]?.n ?? 0),
		items: items.rows.map((row) => ({
			position: row.position,
			item: row.item,
		})),
	};
}

/**
 * The user's own project of a repository (`owner/name`, any case), when one
 * exists: the move lands the chat there without asking GitHub anything. Null
 * when the repository has no project of theirs yet.
 */
export async function projectOfRepository(userId: string, repository: string) {
	const result = await database().query<{ id: string }>(
		`select id::text from project
		 where user_id=$1 and lower(full_name)=lower($2) and repository_id is not null
		 order by created_at limit 1`,
		[userId, repository],
	);
	return result.rows[0]?.id ?? null;
}

/** The project a user's own cloud chat belongs to; null when the chat is not theirs. */
export async function cloudChatProject(userId: string, chatId: string) {
	const result = await database().query<{ project_id: string }>(
		"select project_id::text from agent_session where id=$1 and user_id=$2 and parent_session_id is null",
		[chatId, userId],
	);
	return result.rows[0]?.project_id ?? null;
}

/**
 * Deletes the cloud chat once the computer has its own copy. Only a root chat
 * of the user's own with no running turn; its items go with it. True when it
 * was deleted.
 */
export async function deleteCloudChatAfterCopy(userId: string, chatId: string) {
	const result = await database().query(
		`delete from agent_session where id=$1 and user_id=$2
		 and parent_session_id is null and coalesce(turn_status,'idle') <> 'running'`,
		[chatId, userId],
	);
	return (result.rowCount ?? 0) > 0;
}
