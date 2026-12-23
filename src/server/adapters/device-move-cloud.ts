import type { PoolClient } from "pg";
import { MOVED_TO_COMPUTER } from "#/domain/moved-to-computer";
import {
	HOST_CLONED_CHECKOUT_PATH,
	projectCheckoutPath,
} from "#/domain/project-checkout";
import { projectFolderName } from "#/domain/projects";
import type { ChatMachine } from "../services/moved-chat-machine";
import { database } from "./database";
import { sessionSlugFamily } from "./freestyle/slug-sql";
import { chatOnComputer } from "./moved-to-computer-sql";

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
 * - `cloudChatForComputer` and `keepChatOnComputer` are Move to computer: the
 *   app reads the cloud chat as its owner, writes its own copy, and only then
 *   the cloud's row is marked as gone to that computer. Nothing is deleted: the
 *   row holds what the app does not copy (helpers' chats, restore points,
 *   turns). `commitMove` takes the same row back when the chat moves up again.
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

const ON_COMPUTER = chatOnComputer("s");

/** SQL over `s`: something of the chat works or waits, so its history is not settled. */
const AT_WORK = `(coalesce(s.turn_status,'idle')='running'
 or exists (select 1 from agent_session h where h.parent_session_id=s.id and h.turn_status='running')
 or exists (select 1 from api_turn t where t.session_id=s.id and t.state in ('queued','running'))
 or exists (select 1 from agent_peer_inbox q where q.recipient_id=s.id and not q.accepted))`;

/**
 * The row of a chat that comes back from its computer is a cloud chat again,
 * ready for the staged history. Its last turn's saved context ends before what
 * the computer added: emptied, the next turn reads the transcript instead.
 */
async function takeBack(
	client: Pick<PoolClient, "query">,
	input: {
		readonly chatId: string;
		readonly projectId: string;
		readonly workspaceId: string;
		readonly branch: string;
		readonly title: string;
	},
) {
	await client.query("delete from agent_session_item where session_id=$1", [
		input.chatId,
	]);
	await client.query(
		`update agent_session set project_id=$2,workspace_id=$3,title=$4,selected_branch=$5,working_branch=$5,
		  status='ready',turn_status='idle',execution_place='cloud',device_id=null,device_folder=null,
		  device_adopt_branch=null,archived_at=null,machine_released_at=null,provider_ref=null,
		  machine_provider='freestyle',items='[]'::jsonb,items_base=0,items_rev=items_rev+1,updated_at=now()
		 where id=$1`,
		[
			input.chatId,
			input.projectId,
			input.workspaceId,
			input.title,
			input.branch,
		],
	);
	await client.query(
		`with latest as (select id from api_turn where session_id=$1 order by created_at desc limit 1),
		 cleared as (delete from api_turn_message where turn_id in (select id from latest))
		 update api_turn set messages='[]'::jsonb,messages_cut=null where id in (select id from latest)`,
		[input.chatId],
	);
}

/**
 * Makes the cloud chat from the staged pieces. One transaction: the chat row
 * (the computer's chat id, so every link to it keeps working), its items, and
 * the staging cleanup. A chat that was in the cloud before gets its own row back. Refused, with nothing changed, when the staged items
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
		const existing = await client.query<{
			user_id: string;
			item_rows: string;
			on_computer: boolean;
			lacking: boolean;
		}>(
			`select s.user_id, (select count(*)::text from agent_session_item i where i.session_id=s.id) item_rows,
			  ${ON_COMPUTER} on_computer,
			  exists (select 1 from agent_session_item i where i.session_id=s.id and not exists (
			    select 1 from device_move_staging d where d.move_id=$2 and d.item->>'id'=i.item_id)) lacking
			 from agent_session s where s.id=$1 for update of s`,
			[input.chatId, input.moveId],
		);
		const row = existing.rows[0];
		// The chat went back to a computer and returns with everything it had.
		const returns =
			row?.user_id === input.userId && row.on_computer && !row.lacking;
		if (row && !returns) {
			// Only this user's own empty leftover may be replaced.
			if (row.user_id !== input.userId || Number(row.item_rows) > 0) {
				await client.query("rollback");
				return { ok: false, reason: "chat-exists" };
			}
			await client.query("delete from agent_session where id=$1", [
				input.chatId,
			]);
		}
		if (returns) await takeBack(client, input);
		else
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
			 select $1,s.position,s.item->>'kind',s.item->>'id',agent_session_item_starts_turn(s.item),s.item,
			  (select c.items_rev from agent_session c where c.id=$1)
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
		at_work: boolean;
		rev: string;
		repository: string | null;
		execution_place: string;
		unpushed: boolean;
	}>(
		// unpushed: the same rule as moveChatToDevice (local-devices.ts).
		`select s.title,s.selected_branch,s.working_branch,s.execution_place,
		        ${AT_WORK} as at_work,s.items_rev::text as rev,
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
		running: chat.at_work,
		/** The same on every page, or the history changed between them. */
		rev: chat.rev,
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
 * The machine a chat is bound to, and what makes it safe to touch: whether it
 * is this chat's own by name as well as by id, and whether anyone else holds it
 * (its own helpers share it and do not count). Null for a chat of someone else.
 */
export async function machineOfChat(
	userId: string,
	chatId: string,
): Promise<ChatMachine | null> {
	const result = await database().query<{
		on_computer: boolean;
		ref: string | null;
		provider: string;
		named: boolean;
		shared: boolean;
		ran: boolean;
		repositories: string[];
	}>(
		`with recursive family as (
		   select id from agent_session where id=$1 and user_id=$2
		   union select h.id from agent_session h join family f on h.parent_session_id=f.id)
		 select ${ON_COMPUTER} on_computer,s.provider_ref ref,s.machine_provider provider,
		  s.provider_ref is not null and (${sessionSlugFamily("s.provider_ref", "s.id")}
		   or exists (select 1 from infrastructure_vm_admission a where a.vm_id=s.provider_ref
		     and ${sessionSlugFamily("a.slug", "s.id")})) named,
		  exists (select 1 from agent_session o where o.provider_ref=s.provider_ref and o.id not in (select id from family))
		   or exists (select 1 from workspace w where w.provider_ref=s.provider_ref)
		   or exists (select 1 from environment_build b where b.provider_ref=s.provider_ref) shared,
		  exists (select 1 from api_turn t where t.session_id=s.id)
		   or exists (select 1 from session_checkpoint c where c.session_id=s.id) ran,
		  coalesce((select array_agg(r.full_name order by r.position) from project_repository r where r.project_id=p.id),
		   array_remove(array[p.full_name],null)) repositories
		 from agent_session s left join project p on p.id=s.project_id
		 where s.id=$1 and s.user_id=$2 and s.parent_session_id is null`,
		[chatId, userId],
	);
	const row = result.rows[0];
	if (!row) return null;
	return {
		onComputer: row.on_computer,
		ref: row.ref,
		named: row.named,
		shared: row.shared,
		ranInCloud: row.ran,
		checkouts: row.repositories.map((fullName, index) =>
			index === 0 && row.provider === "ec2"
				? HOST_CLONED_CHECKOUT_PATH
				: projectCheckoutPath("/home/ubuntu", projectFolderName(fullName)),
		),
	};
}

/**
 * The computer holds its own copy of the chat as it was at `rev`: the cloud's
 * row leaves every list and stays, with everything in it. Refused, with nothing
 * changed, when the history moved on since the computer read it, or while
 * anything of the chat works or waits. Asked again, it answers the same.
 */
export async function keepChatOnComputer(input: {
	readonly userId: string;
	readonly chatId: string;
	readonly deviceId: string;
	readonly rev: string;
}): Promise<
	| { ok: true; projectId: string }
	| { ok: false; reason: "not-found" | "changed" | "running" }
> {
	const client = await database().connect();
	const stop = async (reason: "not-found" | "changed" | "running") => {
		await client.query("rollback");
		return { ok: false as const, reason };
	};
	try {
		await client.query("begin");
		const locked = await client.query(
			`select 1 from agent_session where id=$1 and user_id=$2
			 and parent_session_id is null and chat_role is null for update`,
			[input.chatId, input.userId],
		);
		if (!locked.rows.length) return await stop("not-found");
		// Read under the lock: a send that was first is seen here.
		const chat = (
			await client.query<{
				project_id: string;
				rev: string;
				at_work: boolean;
				on_computer: boolean;
				in_cloud: boolean;
			}>(
				`select s.project_id::text,s.items_rev::text rev,${AT_WORK} at_work,${ON_COMPUTER} on_computer,
				  s.execution_place='cloud' in_cloud from agent_session s where s.id=$1`,
				[input.chatId],
			)
		).rows[0];
		if (!chat || !(chat.in_cloud || chat.on_computer))
			return await stop("not-found");
		if (chat.rev !== input.rev) return await stop("changed");
		if (!chat.on_computer) {
			if (chat.at_work) return await stop("running");
			await client.query(
				`update agent_session set execution_place='device',device_id=$2,device_folder=$3,
				  archived_at=now(),updated_at=now() where id=$1`,
				[input.chatId, input.deviceId, MOVED_TO_COMPUTER],
			);
		}
		await client.query("commit");
		return { ok: true, projectId: chat.project_id };
	} catch (error) {
		await client.query("rollback").catch(() => undefined);
		throw error;
	} finally {
		client.release();
	}
}
