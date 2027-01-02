import { randomUUID } from "node:crypto";
import { neutralChatLabel } from "#/domain/content-home";
import { localRevision, parseLocalRouteId } from "#/domain/local-route";
import type { TurnUsageFact } from "#/domain/usage-report";
import { restUnstartedHelpers } from "./agent-capacity";
import { apiReasoningEffort } from "./api-reasoning-effort";
import type { ApiTurn } from "./api-turns";
import { database } from "./database";
import { noteSessionsChanged } from "./list-change-notes";
import { notifyPhones, showAgents } from "./phone-notifications";
import { recordTurnUsage } from "./usage-rollup";

/**
 * Local-first chats, phase 3 (docs/design/local-first-chats.md, section 3.3,
 * 3.4): the server's side of a chat whose content lives on a computer. Every
 * function here writes metadata only: state, lease, model route, a neutral
 * label, counts. No message, item, checkpoint, title, folder name or path is
 * stored (the migration's triggers refuse them, so a missed writer fails
 * loudly instead of leaking).
 */

export type ContentFreeRefusal =
	| "not-found"
	| "not-here"
	| "queued"
	| "refused"
	| "account-chat";

export type ContentFreeOutcome =
	| { readonly ok: true; readonly turnId: string }
	| {
			readonly ok: false;
			readonly code: ContentFreeRefusal;
			readonly message: string;
	  };

/**
 * A new chat that exists to run on a computer: a metadata row, already
 * content_home='device', placed on the computer in an opaque folder, labelled
 * with the computer's name. The caller checked the flag and the device.
 */
export async function openContentFreeChat(input: {
	readonly userId: string;
	readonly projectId: string;
	readonly workspaceId: string;
	readonly deviceId: string;
	readonly folderId: string;
	readonly chatId?: string;
}) {
	const id = input.chatId ?? randomUUID();
	const result = await database().query<{ id: string }>(
		`/* openContentFreeChat */ insert into agent_session(
			id,user_id,project_id,workspace_id,harness,title,status,
			execution_place,device_id,device_folder,content_home,machine_provider)
		 select $1,$2,$3,$4,'api',$7,'ready','device',d.id,$6,'device','freestyle'
		 from local_device d where d.id=$5 and d.user_id=$2 and d.revoked_at is null
		 on conflict (id) do nothing
		 returning id`,
		[
			id,
			input.userId,
			input.projectId,
			input.workspaceId,
			input.deviceId,
			input.folderId,
			neutralChatLabel(await deviceName(input.userId, input.deviceId)),
		],
	);
	if (!result.rows[0]) {
		// A repeat of the same open finds its chat; anything else is refused.
		const again = await database().query(
			"select 1 from agent_session where id=$1 and user_id=$2 and device_id=$3 and content_home='device'",
			[id, input.userId, input.deviceId],
		);
		if (!again.rowCount)
			throw new Error("That computer is not paired with your account.");
	}
	noteSessionsChanged(input.userId, input.projectId);
	return id;
}

async function deviceName(userId: string, deviceId: string) {
	const result = await database().query<{ name: string }>(
		"select name from local_device where id=$1 and user_id=$2",
		[deviceId, userId],
	);
	return result.rows[0]?.name ?? null;
}

/**
 * Registers a computer's own turn without any content. The chat must be on
 * this computer and either already content_home='device' or empty (never
 * titled by a message, no items, no turn: a chat that holds content in the
 * account stays there). One transaction: the chat's state and the turn row.
 */
export async function registerContentFreeTurn(input: {
	readonly userId: string;
	readonly deviceId: string;
	readonly chatId: string;
	readonly turnId: string;
	readonly leaseId: string;
	/** `local:<provider>:<model>` */
	readonly routeId: string;
	readonly messageId: string;
	readonly variant?: string;
	/**
	 * The first message of a chat the app opened ahead of it (a cloud-placed,
	 * empty chat): place it on this computer, in this opaque folder.
	 */
	readonly placeFolderId?: string;
}): Promise<ContentFreeOutcome> {
	const route = parseLocalRouteId(input.routeId);
	if (!route)
		return {
			ok: false,
			code: "refused",
			message: "Choose a model on this computer.",
		};
	const client = await database().connect();
	try {
		await client.query("begin");
		const chat = (
			await client.query<{
				execution_place: string;
				device_id: string | null;
				content_home: string;
				turn_status: string;
				empty: boolean;
				special: boolean;
			}>(
				`select s.execution_place,s.device_id,s.content_home,s.turn_status,
				 (s.chat_role is not null or s.parent_session_id is not null) as special,
				 (s.items='[]'::jsonb and not exists(select 1 from agent_session_item e where e.session_id=s.id)
				  and not exists(select 1 from api_turn t where t.session_id=s.id)
				  and not exists(select 1 from agent_peer_inbox q where q.recipient_id=s.id and q.queued_send is not null)) as empty
				 from agent_session s where s.id=$1 and s.user_id=$2 for update`,
				[input.chatId, input.userId],
			)
		).rows[0];
		if (!chat) {
			await client.query("rollback");
			return {
				ok: false,
				code: "not-found",
				message: "This chat is not available.",
			};
		}
		// A Y² chat and a helper keep the account path: their tools and reports
		// are server-side (the content ports are not served for a device chat).
		if (chat.special) {
			await client.query("rollback");
			return {
				ok: false,
				code: "account-chat",
				message: "This chat is stored in your account.",
			};
		}
		const placing =
			chat.execution_place === "cloud" &&
			chat.empty &&
			chat.turn_status !== "running" &&
			input.placeFolderId !== undefined;
		if (
			!placing &&
			(chat.execution_place !== "device" || chat.device_id !== input.deviceId)
		) {
			await client.query("rollback");
			return {
				ok: false,
				code: "not-here",
				message: "This chat does not run on this computer.",
			};
		}
		if (chat.content_home !== "device" && !chat.empty) {
			// Existing chats are not migrated: their content stays in the account.
			await client.query("rollback");
			return {
				ok: false,
				code: "account-chat",
				message: "This chat is stored in your account.",
			};
		}
		if (chat.turn_status === "running") {
			await client.query("rollback");
			return {
				ok: false,
				code: "queued",
				message: "A turn is already running in this chat.",
			};
		}
		const effort = apiReasoningEffort(input.variant);
		await client.query(
			`update agent_session set content_home='device',harness='api',listed_model_id=$3,
			 title=$4,turn_status='running',
			 execution_place='device',device_id=$5,device_folder=coalesce($6,device_folder),updated_at=now()
			 where id=$1 and user_id=$2`,
			[
				input.chatId,
				input.userId,
				input.routeId,
				neutralChatLabel(await deviceName(input.userId, input.deviceId)),
				input.deviceId,
				placing ? input.placeFolderId : null,
			],
		);
		await client.query(
			`insert into api_turn(id,session_id,user_id,connection_id,connection_revision,model_id,state,lease_id,heartbeat_at,
			   messages,items,idempotency_key,executor,settings,device_id,content_home)
			 values($1,$2,$3,null,$4,$5,'running',$6,now(),'[]'::jsonb,'[]'::jsonb,$7,'device',$8::jsonb,$9,'device')`,
			[
				input.turnId,
				input.chatId,
				input.userId,
				localRevision(route.provider),
				route.modelId,
				input.leaseId,
				input.messageId,
				JSON.stringify(effort ? { reasoning: effort } : {}),
				input.deviceId,
			],
		);
		await client.query("commit");
	} catch (error) {
		await client.query("rollback").catch(() => undefined);
		throw error;
	} finally {
		client.release();
	}
	noteSessionsChanged(input.userId);
	showAgents({ userId: input.userId, parentSessionId: null });
	return { ok: true, turnId: input.turnId };
}

/**
 * A content-free turn's checkpoint or progress: proof of life only (the lease
 * heartbeat). Throws "lease was lost" when the lease moved or a stop was asked,
 * like the content writers do.
 */
export async function touchContentFreeTurn(
	turn: Pick<ApiTurn, "id" | "lease_id">,
) {
	const result = await database().query(
		`update api_turn set heartbeat_at=now(),updated_at=now()
		 where id=$1 and lease_id=$2 and state='running' and not cancel_requested and content_home='device'`,
		[turn.id, turn.lease_id],
	);
	if (!result.rowCount) throw new Error("API turn lease was lost.");
}

/**
 * Settles a content-free turn: its state and the chat's, and its token counts
 * in the day's usage. Returns
 * the effective state (a stop that raced completion wins), null when the lease
 * moved.
 */
export async function finalizeContentFreeTurn(
	turn: Pick<ApiTurn, "id" | "lease_id">,
	state: "completed" | "failed" | "cancelled",
	/** Absent when the turn reported none (or the computer's app is older). */
	usage?: Omit<TurnUsageFact, "known">,
) {
	const result = await database().query<{
		state: "completed" | "failed" | "cancelled";
		session_id: string;
		user_id: string;
		model_id: string;
		parent_session_id: string | null;
	}>(
		`with saved as (update api_turn set state=case when cancel_requested then 'cancelled' else $3 end,updated_at=now()
		   where id=$1 and lease_id=$2 and state='running' and content_home='device'
		   returning id,session_id,user_id,state,model_id)
		 update agent_session s set turn_status=case when saved.state='cancelled' then 'idle' else saved.state end,
		   task_state=case when s.parent_session_id is null then s.task_state when saved.state='completed' then 'done' when saved.state='failed' then 'failed' else 'idle' end,
		   updated_at=now()
		 from saved where s.id=saved.session_id
		 returning saved.state,saved.session_id,saved.user_id,saved.model_id,s.parent_session_id`,
		[turn.id, turn.lease_id, state],
	);
	const row = result.rows[0];
	if (row) {
		noteSessionsChanged(row.user_id);
		notifyPhones({
			sessionId: row.session_id,
			state: row.state,
			parentSessionId: row.parent_session_id,
		});
		showAgents({
			userId: row.user_id,
			parentSessionId: row.parent_session_id,
		});
		await recordTurnUsage(turn.id, row.model_id, {
			inputTokens: 0,
			outputTokens: 0,
			cacheReadTokens: 0,
			...usage,
			known: usage !== undefined,
		});
		if (row.state === "cancelled")
			await restUnstartedHelpers(row.user_id, [row.session_id]).catch(() => {});
	}
	return row?.state ?? null;
}
