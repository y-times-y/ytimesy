import { createHash, randomUUID } from "node:crypto";
import type { AgentProviderId } from "#/domain/agent-provider";
import type {
	AgentTaskAccess,
	AgentTaskPlacement,
	AgentTaskReviewState,
	AgentTaskStatus,
} from "#/domain/agent-task";
import {
	type BackgroundCommandExit,
	backgroundCommandNoticeLine,
} from "#/domain/background-command";
import { callerHintFromStack } from "#/domain/caller-hint";
import { CODE_MODE_TOOL } from "#/domain/code-mode";
import type { CodexUsage } from "#/domain/codex-usage";
import {
	ENVIRONMENT_SETUP_TITLE,
	PREVIOUS_SETUP_TITLES,
} from "#/domain/environment-setup";
import { jsonbText } from "#/domain/jsonb";
import {
	type MachineProviderKind,
	parseMachineProviderKind,
} from "#/domain/machine-provider";
import type { MachineSizeId } from "#/domain/machine-size";
import { sessionTitleFromText } from "#/domain/session-item";
import type { ChatWaitingOn } from "#/domain/sidebar-chats";
import type {
	SubagentBudget,
	SubagentFork,
	SubagentRole,
} from "#/domain/subagent";
import {
	OPEN_PAGE_FALLBACK_TURNS,
	OPEN_PAGE_MIN_ITEMS,
	OPEN_PAGE_MIN_TURNS,
	OPEN_PAGE_TURNS,
} from "#/domain/transcript-page";
import { hubTopic } from "#/domain/user-hub";
import { captureServerAnalytics } from "./analytics";
import { NOT_CANARY_CHAT } from "./canary-chat";
import { takeNewChatSlot } from "./chat-creation-rate";
import { database } from "./database";
import { recordPageRead } from "./database-byte-accounting";
import { noteSessionsChanged } from "./list-change-notes";
import {
	assertChatReadableNow,
	CHAT_VISIBLE_WHILE_COMPUTER_ONLINE_SQL,
	hidesOfflineComputers,
	NOT_REMOVED_COMPUTER_Y_SQUARED_SQL,
} from "./local-chat-visibility";
import { heldForSetupSql } from "./queued-user-messages";
import { requestMemo } from "./request-memo";
import {
	sessionItemsColumn,
	sessionItemsSql,
	sessionUnchangedSql,
} from "./session-items-sql";
import {
	boundedPageStartSql,
	LATEST_CONTEXT_USAGE_SQL,
	pageItemSql,
	visibleTurnStartSql,
} from "./transcript-page-sql";
import { noteUserHub } from "./user-hub-notes";
import { NOT_UNPINNED_Y_SQUARED_CHAT } from "./y-mode";

const SESSION_COLUMNS =
	"id,user_id,project_id,workspace_id,harness,provider_ref,parent_session_id,title,briefing,items,listed_model_id,turn_status,status,task_prompt,task_state,task_placement,task_access,task_summary,task_review_state,task_branch,selected_branch,base_branch,working_branch,agent_role,agent_budget,agent_fork,agent_steps,machine_provider,created_at,updated_at";

/**
 * The same row without its transcript (`items` is null). The transcript is
 * most of database egress: a statement that does not need it, including one
 * that only `returning`s the updated row, takes these columns.
 */
const METADATA_COLUMNS = SESSION_COLUMNS.replace(",items,", ",null as items,");

/** The whole row, its transcript read through the tail when that is on. */
const sessionColumns = (row = "agent_session") =>
	SESSION_COLUMNS.replace(",items,", `,${sessionItemsColumn(row)},`);

export async function selectAgentSessionHarness(
	userId: string,
	projectId: string,
	sessionId: string,
	harness: AgentProviderId,
	preserveModelId?: string,
): Promise<AgentSessionRecord> {
	const result = await database().query(
		`/* selectAgentSessionHarness */ update agent_session set harness=$4,listed_model_id=case when listed_model_id=$5 then listed_model_id else null end,updated_at=now()
		 where user_id=$1 and project_id=$2 and id=$3 and turn_status <> 'running'
		 returning ${METADATA_COLUMNS}`,
		[userId, projectId, sessionId, harness, preserveModelId ?? null],
	);
	if (!result.rows[0])
		throw new Error(
			"Finish or stop the current turn before changing providers.",
		);
	return toSession(result.rows[0]);
}

/**
 * The newest root chat in a project that was opened but never used, so
 * "New chat" reopens it instead of leaving empty chats in the sidebar.
 * A send claims its chat by titling it before any slow work (see
 * `claimChatForSend`), so a chat whose first message is still being stored
 * is never handed out again. `claimTitle` claims the reused chat atomically.
 */
export async function reusableEmptyChat(
	userId: string,
	projectId: string,
	harness: AgentProviderId,
	claimTitle?: string,
	/**
	 * Chats the person's computer holds (its content never reaches the server,
	 * so their rows stay empty): never handed out as a new chat.
	 */
	avoidSessionIds: readonly string[] = [],
): Promise<AgentSessionRecord | null> {
	const result = await database().query(
		`/* reusableEmptyChat */ update agent_session set harness=$3,title=coalesce($4,title),updated_at=now()
		 where title='New session' and turn_status <> 'running'
			and not exists(select 1 from agent_session_item e where e.session_id=agent_session.id) and id=(
			select s.id from agent_session s
			where s.user_id=$1 and s.project_id=$2 and s.parent_session_id is null
				and s.title='New session' and s.turn_status <> 'running'
				and not (s.id::text = any($5::text[]))
				and s.provider_ref is null
				and not exists(select 1 from agent_session_item e where e.session_id=s.id)
				and not exists (select 1 from api_turn t where t.session_id=s.id)
				-- A chat holding a message (one waiting for setup) is in use.
				and not exists (select 1 from agent_peer_inbox q where q.recipient_id=s.id
					and not q.accepted and q.queued_send is not null)
			order by s.updated_at desc limit 1
		 )
		 returning ${SESSION_COLUMNS.replace(",items,", ",'[]'::jsonb as items,")}`,
		[userId, projectId, harness, claimTitle ?? null, [...avoidSessionIds]],
	);
	if (result.rows[0]) noteSessionsChanged(userId, projectId);
	return result.rows[0] ? toSession(result.rows[0]) : null;
}

/**
 * The user's chat in a project that already queued the send with this
 * message id. A new chat's first send has no chat id on the client yet, so a
 * resend after a lost reply finds its chat here instead of opening another.
 */
export async function chatHoldingSend(
	userId: string,
	projectId: string,
	messageId: string,
): Promise<string | null> {
	const result = await database().query(
		`/* chatHoldingSend */ select s.id from agent_session s
		 where s.user_id=$1 and s.project_id=$2 and s.parent_session_id is null
			and exists (select 1 from api_turn t where t.session_id=s.id and t.idempotency_key=$3)
		 order by s.updated_at desc limit 1`,
		[userId, projectId, messageId],
	);
	return result.rows[0]?.id ?? null;
}

/**
 * Marks a chat as taken by a send before the send stores files or commits:
 * an untitled chat takes its first message's title, which also keeps
 * "New chat" from reusing it while that message is still on its way.
 * Resolves whether this send claimed it, so a rejected send can let it go.
 */
export async function claimChatForSend(
	userId: string,
	sessionId: string,
	text: string,
) {
	return titleUntitledAgentSession(
		userId,
		sessionId,
		sessionTitleFromText(text),
	);
}

/**
 * Hands a chat claimed for a rejected send back as untitled when no message
 * was stored, so "New chat" reuses it instead of leaving an empty titled chat.
 */
export async function releaseChatClaim(
	userId: string,
	sessionId: string,
	text: string,
) {
	await database().query(
		`/* releaseChatClaim */ update agent_session s set title='New session', environment_setup=false
		 where s.user_id=$1 and s.id=$2 and (s.title=$3 or (s.environment_setup and s.title=$4))
		 and s.turn_status <> 'running' and not exists(select 1 from agent_session_item e where e.session_id=s.id)
		 and not exists (select 1 from api_turn t where t.session_id=s.id)
		 and not exists (select 1 from agent_peer_inbox q where q.recipient_id=s.id
		  and not q.accepted and q.queued_send is not null)`,
		[userId, sessionId, sessionTitleFromText(text), ENVIRONMENT_SETUP_TITLE],
	);
}

/** Runs a send on a chat it claimed (by `claimChatForSend` or opening it with a first message). */
export async function releasingChatClaimOnFailure<T>(
	userId: string,
	sessionId: string,
	text: string,
	send: () => Promise<T>,
) {
	try {
		return await send();
	} catch (error) {
		await releaseChatClaim(userId, sessionId, text).catch(() => undefined);
		throw error;
	}
}

/** Names an untitled chat after its first message; a chosen title is kept. */
export async function titleUntitledAgentSession(
	userId: string,
	sessionId: string,
	title: string,
) {
	if (!title || title === "New session") return false;
	const result = await database().query(
		"/* titleUntitledAgentSession */ update agent_session set title=$3 where user_id=$1 and id=$2 and title='New session'",
		[userId, sessionId, title],
	);
	if (result.rowCount) noteSessionsChanged(userId);
	return (result.rowCount ?? 0) > 0;
}

export type AgentSessionRecord = {
	id: string;
	userId: string;
	projectId: string;
	workspaceId: string;
	harness: AgentProviderId;
	providerRef: string | null;
	parentSessionId: string | null;
	title: string;
	briefing: string | null;
	items: unknown;
	/** Latest context measurement outside the bounded visible page. */
	contextUsage?: Pick<CodexUsage, "context" | "compacting">;
	listedModelId: string | null;
	turnStatus: "idle" | "running" | "completed" | "failed";
	status: "starting" | "ready" | "failed";
	taskPrompt: string | null;
	taskState: AgentTaskStatus | null;
	taskPlacement: AgentTaskPlacement | null;
	taskAccess: AgentTaskAccess | null;
	taskSummary: string | null;
	/** Retired lead/child review state; read only by benchmarks/evaluation/production.ts. */
	taskReviewState: AgentTaskReviewState | null;
	taskBranch: string | null;
	selectedBranch?: string | null;
	baseBranch?: string | null;
	workingBranch?: string | null;
	/** Set for children started through the builder's agent tool (docs/subagents.md). */
	agentRole?: SubagentRole | null;
	agentBudget?: SubagentBudget | null;
	agentFork?: SubagentFork | null;
	agentSteps?: number;
	/** The thread's number in its project (src/domain/thread-label.ts); null for a subagent, a Y² chat or a row from before the numbers. */
	threadNumber?: number | null;
	/**
	 * Where providerRef lives (provider-workspace-machines.ts routes by it); a
	 * subagent's is its parent's. Always set on rows read here; absent (a
	 * record built by hand) means Freestyle.
	 */
	machineProvider?: MachineProviderKind;
	createdAt: string;
	updatedAt: string;
};

interface AgentSessionRow {
	id: string;
	user_id: string;
	project_id: string;
	workspace_id: string;
	harness: AgentProviderId;
	provider_ref: string | null;
	parent_session_id: string | null;
	title: string;
	briefing: string | null;
	items: unknown;
	listed_model_id: string | null;
	turn_status: AgentSessionRecord["turnStatus"];
	status: AgentSessionRecord["status"];
	task_prompt: string | null;
	task_state: AgentTaskStatus | null;
	task_placement: AgentTaskPlacement | null;
	task_access: AgentTaskAccess | null;
	task_summary: string | null;
	task_review_state: AgentTaskReviewState | null;
	task_branch: string | null;
	selected_branch: string | null;
	base_branch: string | null;
	working_branch: string | null;
	agent_role?: SubagentRole | null;
	agent_budget?: SubagentBudget | null;
	agent_fork?: SubagentFork | null;
	agent_steps?: number | null;
	thread_number?: number | null;
	machine_provider?: string | null;
	created_at: Date | string;
	updated_at: Date | string;
}

export async function listProjectProviderRefs(
	userId: string,
	projectId: string,
): Promise<string[]> {
	const result = await database().query(
		`/* listProjectProviderRefs */ select provider_ref
		 from agent_session
		 where user_id=$1 and project_id=$2 and provider_ref is not null`,
		[userId, projectId],
	);
	return result.rows.map((row: { provider_ref: string }) => row.provider_ref);
}

/**
 * The project's top-level chats, newest first, without their transcripts
 * (every chat's history was read here before: megabytes per call). A caller
 * that needs a few kinds of items reads them by chat id.
 */
export async function listAgentSessions(
	userId: string,
	projectId: string,
): Promise<Omit<AgentSessionRecord, "items">[]> {
	const result = await database().query(
		`/* listAgentSessions */ select ${SESSION_COLUMNS.replace(",items,", ",null as items,")}
		 from agent_session s
		 where s.user_id=$1 and s.project_id=$2 and s.parent_session_id is null
		   and s.archived_at is null and ${NOT_CANARY_CHAT}
		   and ${NOT_UNPINNED_Y_SQUARED_CHAT}
		 order by s.updated_at desc`,
		[userId, projectId],
	);
	return result.rows.map((row: AgentSessionRow) =>
		withoutItems(toSession(row)),
	);
}

/**
 * What sessionListedModelIsBlocked (listed-model.ts) scans of each of the
 * user's chats: its errors and replies from its last non-blank reply on, in
 * transcript order. The scan stops at that reply, so nothing older is read.
 */
export async function listedModelBlockItemsForOwner(
	userId: string,
	sessionIds: readonly string[],
): Promise<Map<string, unknown[]>> {
	const bySession = new Map<string, unknown[]>();
	if (!sessionIds.length) return bySession;
	const result = await database().query<{ session_id: string; item: unknown }>(
		`/* listedModelBlockItemsForOwner */ select i.session_id, i.item
		 from agent_session_item i join agent_session s on s.id=i.session_id and s.user_id=$1
		 where i.session_id = any($2::uuid[]) and i.kind in ('error','agentMessage')
		  and i.position >= coalesce((select max(j.position) from agent_session_item j
		   where j.session_id=i.session_id and j.kind='agentMessage' and j.item->>'text' ~ '[^[:space:]]'),0)
		 order by i.session_id, i.position`,
		[userId, [...sessionIds]],
	);
	for (const row of result.rows) {
		const items = bySession.get(row.session_id);
		if (items) items.push(row.item);
		else bySession.set(row.session_id, [row.item]);
	}
	return bySession;
}

/**
 * The project's chats for the sidebar, without their histories: each with
 * what it waits on from the user and when its oldest active turn (Main's or
 * a helper's) started (null when none is queued or running).
 */
export async function listSidebarAgentSessions(
	userId: string,
	projectId: string,
) {
	// A computer that is off shows none of its chats on the web or a phone
	// (local-chat-visibility.ts; behind YTIMESY_LOCAL_FIRST).
	const onlineOnly = await hidesOfflineComputers(userId);
	// No history: what each chat waits on from the user (chatWaitingOn) is
	// kept on the row (waiting_on, maintained by a trigger on items and
	// turn_status; supabase/migrations/20261026110000_agent_session_waiting_on.sql).
	const result = await database().query(
		`/* listSidebarAgentSessions */ select ${SESSION_COLUMNS.replace(",items,", ",null as items,")},s.thread_number,s.waiting_on,s.machine_size,s.work_started_at,
		  s.chat_role,s.device_id::text as device_id,s.execution_place,
		  (select d.name from local_device d where d.id=s.device_id) as computer_name,
		  -- Opened but never used (as reusableEmptyChat): the sidebar lists it only while open.
		  case when s.title='New session' and s.turn_status <> 'running' then
		    not exists(select 1 from agent_session_item e where e.session_id=s.id)
		    and not exists (select 1 from api_turn t where t.session_id=s.id)
		    -- A message waiting in it (held for setup) makes it a used chat.
		    and not exists (select 1 from agent_peer_inbox q where q.recipient_id=s.id
		     and not q.accepted and q.queued_send is not null)
		  else false end as unused,
		  exists (select 1 from agent_peer_inbox q where q.recipient_id=s.id
		   and not q.accepted and q.queued_send is not null and ${heldForSetupSql}) as waits_for_setup,
		  -- Created or queued, recent, and no turn has settled: its turn is about to
		  -- run (a machine starting, a queued turn). The sidebar lists it as
		  -- Working, never as Recently finished.
		  (s.turn_status <> 'running'
		   and s.created_at > now() - interval '3 minutes'
		   and (s.title <> 'New session'
		    or exists (select 1 from api_turn t where t.session_id=s.id))
		   and not exists (select 1 from api_turn t where t.session_id=s.id
		    and t.state in ('completed','failed','cancelled'))) as starting,
		  (select min(t.created_at) from api_turn t
		   where t.state in ('queued','running')
		    and t.session_id in (select s.id union all
		     select c.id from agent_session c where c.parent_session_id=s.id)) as working_since
		 from agent_session s
		 where s.user_id=$1 and s.project_id=$2 and s.parent_session_id is null
		   and s.archived_at is null and ${NOT_CANARY_CHAT}
		   and ${NOT_UNPINNED_Y_SQUARED_CHAT}
		   and ${NOT_REMOVED_COMPUTER_Y_SQUARED_SQL}
		   ${onlineOnly ? `and ${CHAT_VISIBLE_WHILE_COMPUTER_ONLINE_SQL}` : ""}
		 order by s.updated_at desc`,
		[userId, projectId],
	);
	return result.rows.map(
		({
			waiting_on,
			unused,
			waits_for_setup,
			starting,
			chat_role,
			device_id,
			computer_name,
			execution_place,
			machine_size,
			work_started_at,
			...row
		}: AgentSessionRow & {
			working_since: Date | string | null;
			work_started_at?: Date | string | null;
			waiting_on: ChatWaitingOn | null;
			unused: boolean | null;
			waits_for_setup?: boolean | null;
			starting?: boolean | null;
			chat_role?: string | null;
			device_id?: string | null;
			computer_name?: string | null;
			execution_place?: "cloud" | "device" | null;
			machine_size?: MachineSizeId | null;
		}) => ({
			...withoutItems(toSession(row)),
			waitingOn: waiting_on,
			// A Y² is one of the project's Super agents; a computer's chat names its
			// computer (the rows of the Super agent section say where each runs).
			...(chat_role === "y2" ? { chatRole: "y2" as const } : {}),
			...(device_id ? { deviceId: device_id } : {}),
			...(computer_name ? { computerName: computer_name } : {}),
			...(execution_place ? { executionPlace: execution_place } : {}),
			...(machine_size ? { machineSize: machine_size } : {}),
			...(unused ? { unused: true as const } : {}),
			...(waits_for_setup ? { waitsForSetup: true as const } : {}),
			...(starting ? { starting: true as const } : {}),
			// Kept between turns too, so it is listed only while the thread works.
			...(work_started_at && row.working_since
				? { workedSince: new Date(work_started_at).toISOString() }
				: {}),
			workingSince:
				row.working_since instanceof Date
					? row.working_since.toISOString()
					: row.working_since,
		}),
	);
}

/**
 * Session metadata without its chat history, for callers that already hold the
 * items (the turn executor has the turn's copy); avoids reading the history back.
 */
export function agentSessionMetadataForOwner(
	userId: string,
	sessionId: string,
): Promise<Omit<AgentSessionRecord, "items"> | null> {
	return requestMemo(`agent-session-metadata:${userId}:${sessionId}`, () =>
		readAgentSessionMetadata(userId, sessionId),
	);
}

async function readAgentSessionMetadata(
	userId: string,
	sessionId: string,
): Promise<Omit<AgentSessionRecord, "items"> | null> {
	const result = await database().query(
		`/* agentSessionMetadataForOwner */ select ${SESSION_COLUMNS.replace(",items,", ",null as items,")} from agent_session where id=$1 and user_id=$2`,
		[sessionId, userId],
	);
	if (!result.rows[0]) return null;
	const { items: _items, ...metadata } = toSession(result.rows[0]);
	return metadata;
}

/**
 * A chat with one page of its transcript (transcriptPageBefore in
 * transcript-page.ts): the `turns` turns before the item `beforeId`, else
 * its last `turns` turns. The database slices the stored array, so only the
 * page leaves it. Null for a chat that is not the user's; `items` is empty
 * and `pageFound` false when the transcript no longer holds `beforeId`.
 */
export async function agentSessionPageForOwner(
	userId: string,
	sessionId: string,
	page: { readonly turns: number; readonly beforeId?: string },
): Promise<
	| (AgentSessionRecord & {
			readonly hasOlderItems: boolean;
			readonly pageFound: boolean;
	  })
	| null
> {
	// A chat on a computer that is off fails closed on the web and phone.
	await assertChatReadableNow(userId, sessionId);
	// Reads agent_session_item (transcript-page-sql.ts): the cursor and the
	// turn starts by index, then only the page's rows.
	return readPageOnce(userId, sessionId, page);
}

/**
 * The page a chat opens on (and a send, stop or connect answers with): its
 * last `turns` turns (OPEN_PAGE_TURNS), never fewer than OPEN_PAGE_MIN_TURNS.
 * The running turn is the last one, so it is always whole. A page of short
 * turns that may not fill the screen is widened once to
 * OPEN_PAGE_FALLBACK_TURNS (its rows are small by construction, so the second
 * read is cheap).
 */
export async function openPageForOwner(
	userId: string,
	sessionId: string,
	turns = OPEN_PAGE_TURNS,
) {
	const asked = Math.max(turns, OPEN_PAGE_MIN_TURNS);
	const read = await agentSessionPageForOwner(userId, sessionId, {
		turns: asked,
	});
	if (
		read &&
		asked < OPEN_PAGE_FALLBACK_TURNS &&
		read.hasOlderItems &&
		(Array.isArray(read.items) ? read.items.length : 0) < OPEN_PAGE_MIN_ITEMS
	)
		return agentSessionPageForOwner(userId, sessionId, {
			turns: OPEN_PAGE_FALLBACK_TURNS,
		});
	return read;
}

function readPageOnce(
	userId: string,
	sessionId: string,
	page: { readonly turns: number; readonly beforeId?: string },
) {
	return requestMemo(
		`agent-session-page:${userId}:${sessionId}:${page.turns}:${page.beforeId ?? ""}`,
		() => readPage(userId, sessionId, page),
	);
}

async function readPage(
	userId: string,
	sessionId: string,
	page: { readonly turns: number; readonly beforeId?: string },
): Promise<
	| (AgentSessionRecord & {
			readonly hasOlderItems: boolean;
			readonly pageFound: boolean;
	  })
	| null
> {
	// Materialized: the page's start is worked out once. Inlined, PostgreSQL
	// works it out again at every place it is used.
	const result = await database().query(
		`/* agentSessionPageForOwner */ with s as (select ${SESSION_COLUMNS.replace(",items,", ",")} from agent_session where id=$1 and user_id=$2),
		 st as materialized (select case when $3::text is null
		   then (select coalesce(max(i.position)+1,0) from agent_session_item i where i.session_id=$1)
		   else (select min(i.position) from agent_session_item i where i.session_id=$1 and i.item_id=$3::text) end as stop),
		 turn_bounds as materialized (select st.stop, (select case when count(*) < $4 then 0 else min(t.position) end
		  from (select i.position from agent_session_item i
		   where i.session_id=$1 and ${visibleTurnStartSql("i")} and i.position < st.stop
		   order by i.position desc limit $4) t) as first from st),
		 b as materialized (select stop,case when stop is null then 0 else ${boundedPageStartSql("$1", "turn_bounds.first", "turn_bounds.stop")} end as first from turn_bounds)
		 select s.*, ${LATEST_CONTEXT_USAGE_SQL} as context_usage,
		  case when b.stop is null or b.stop <= b.first then '[]'::jsonb
		  else (select jsonb_agg(${pageItemSql("i")} order by i.position) from agent_session_item i
		   where i.session_id=$1 and i.position >= b.first and i.position < b.stop) end as items,
		  b.first > 0 as has_older_items, b.stop is not null as page_found
		 from s, b`,
		[sessionId, userId, page.beforeId ?? null, page.turns],
	);
	const row = result.rows[0] as
		| (AgentSessionRow & {
				has_older_items: boolean;
				page_found: boolean;
				context_usage?: AgentSessionRecord["contextUsage"];
		  })
		| undefined;
	if (!row) return null;
	// One field per page read (bytes of the page's items as they left the
	// database), beside db.egress_summary's per-statement totals.
	recordPageRead();
	console.info("session.page_read", {
		label: "agentSessionPageForOwner",
		items: Array.isArray(row.items) ? row.items.length : 0,
		bytes: JSON.stringify(row.items ?? []).length,
		older: page.beforeId !== undefined,
	});
	return {
		...toSession(row),
		hasOlderItems: row.has_older_items,
		contextUsage: row.context_usage ?? undefined,
		pageFound: row.page_found,
	};
}

/**
 * Only the transcript items that record a background command, of the user's
 * chats, by chat id and in transcript order. Read from agent_session_item
 * (kept in step with agent_session.items by a trigger), so the rest of each
 * transcript stays in the database.
 */
export async function backgroundCommandItemsForOwner(
	userId: string,
	sessionIds: readonly string[],
	options: { records?: boolean } = {},
): Promise<Map<string, unknown[]>> {
	// `records`: only what runningBackgroundCommands reads (the item's kind and
	// its background record's id, label, start and exit), projected in the
	// database: the full item carries the tool's input and output.
	const item = options.records
		? `jsonb_build_object('kind',i.kind,'background',
		   jsonb_build_object('id',i.item->'background'->'id','label',i.item->'background'->'label','startedAt',i.item->'background'->'startedAt')
		   || case when i.item #>> '{background,wake}'='true' then '{"wake":true}'::jsonb else '{}'::jsonb end
		   || case when jsonb_exists(i.item->'background','exitCode') then jsonb_build_object('exitCode',i.item->'background'->'exitCode') else '{}'::jsonb end)`
		: // The card's tool output (a command's captured lines) is read by no caller.
			"i.item - 'output'";
	const result = await database().query<{ session_id: string; item: unknown }>(
		`/* backgroundCommandItemsForOwner */ select i.session_id, ${item} as item
		 from agent_session_item i join agent_session s on s.id=i.session_id and s.user_id=$1
		 where i.session_id = any($2::uuid[]) and i.kind='dynamicToolCall' and i.item->'background' is not null
		 order by i.session_id, i.position`,
		[userId, [...sessionIds]],
	);
	const bySession = new Map<string, unknown[]>();
	for (const row of result.rows)
		bySession.set(row.session_id, [
			...(bySession.get(row.session_id) ?? []),
			row.item,
		]);
	return bySession;
}

/**
 * How much of each item `agentSessionItemsOfKindsForOwner` returns. Items
 * are the transcript's bytes: a canvas carries its html (24 KB on average), a
 * tool call its input and output (2 KB), a message its attachments and the
 * memory it recalled. A caller names what it does not read.
 */
export type ItemProjection = {
	/** Top-level keys dropped from every item, in the database. */
	readonly omit?: readonly string[];
	/** Only these: `ids` the kind and id, `usage` also the turn's recorded token use. */
	readonly only?: "ids" | "usage";
};

function projectedItemSql(projection: ItemProjection | undefined) {
	if (projection?.only === "ids")
		return "jsonb_build_object('kind',i.kind,'id',i.item->'id','text','')";
	if (projection?.only === "usage")
		return "jsonb_build_object('kind',i.kind,'id',i.item->'id','text','','apiUsage',i.item->'apiUsage')";
	return projection?.omit?.length ? "i.item - $4::text[]" : "i.item";
}

/**
 * Only the transcript items of the given kinds, of the user's chats, by chat
 * id and in transcript order (agent_session_item mirrors agent_session.items
 * row by row), for a caller that reads a few kinds of a long transcript.
 * `projection` leaves out what the caller does not read.
 */
export async function agentSessionItemsOfKindsForOwner(
	userId: string,
	sessionIds: readonly string[],
	kinds: readonly string[],
	projection?: ItemProjection,
): Promise<Map<string, unknown[]>> {
	const bySession = new Map<string, unknown[]>();
	if (!sessionIds.length || !kinds.length) return bySession;
	const omit = projection?.only ? [] : [...(projection?.omit ?? [])];
	const result = await database().query<{ session_id: string; item: unknown }>(
		`/* agentSessionItemsOfKindsForOwner */ select i.session_id, ${projectedItemSql(projection)} as item
		 from agent_session_item i join agent_session s on s.id=i.session_id and s.user_id=$1
		 where i.session_id = any($2::uuid[]) and i.kind = any($3::text[])
		 order by i.session_id, i.position`,
		omit.length
			? [userId, [...sessionIds], [...kinds], omit]
			: [userId, [...sessionIds], [...kinds]],
	);
	for (const row of result.rows) {
		const items = bySession.get(row.session_id);
		if (items) items.push(row.item);
		else bySession.set(row.session_id, [row.item]);
	}
	return bySession;
}

/**
 * The one item of `kind` with this id in the user's chat (null when there is
 * none), read from its row instead of the chat's transcript.
 */
export async function sessionItemForOwner(
	userId: string,
	sessionId: string,
	itemId: string,
	kind: string,
): Promise<unknown | null> {
	const result = await database().query<{ item: unknown }>(
		`/* sessionItemForOwner */ select i.item from agent_session_item i join agent_session s on s.id=i.session_id and s.user_id=$1
		 where i.session_id=$2 and i.item_id=$3 and i.kind=$4 limit 1`,
		[userId, sessionId, itemId, kind],
	);
	return result.rows[0]?.item ?? null;
}

/** Every file attached to the user's messages in a chat, in order: the messages' text stays in the database. */
export async function userMessageAttachmentsForOwner(
	userId: string,
	sessionId: string,
): Promise<unknown[]> {
	const result = await database().query<{ attachments: unknown }>(
		`/* userMessageAttachmentsForOwner */ select i.item->'attachments' as attachments
		 from agent_session_item i join agent_session s on s.id=i.session_id and s.user_id=$1
		 where i.session_id=$2 and i.kind='userMessage' and jsonb_typeof(i.item->'attachments')='array'
		 order by i.position`,
		[userId, sessionId],
	);
	return result.rows.flatMap((row) =>
		Array.isArray(row.attachments) ? row.attachments : [],
	);
}

/** An item that records a background command which has not exited (`it` is a jsonb item). */
const OPEN_BACKGROUND_SQL = (it: string) =>
	`${it}->>'kind'='dynamicToolCall' and ${it}->'background' is not null and (${it} #> '{background,exitCode}') is null`;

/**
 * withBackgroundCommandExits (background-command.ts) done inside the
 * database, so a chat's transcript never leaves it: the cards of the given
 * exits that have no exit code yet get `background.exitCode` and
 * `background.endedAt`, and each announced exit that closed a card appends
 * its notice line after the transcript, in card order. One UPDATE of an idle
 * chat (as replaceIdleSessionItems: a running turn owns its timeline); the
 * new items are computed from the row being updated, so a write that lands
 * meanwhile is built on, not overwritten. `open` says whether the chat still
 * records a background command that has not exited. Null when the chat is
 * not the user's.
 */
export async function applyBackgroundCommandExits(
	userId: string,
	sessionId: string,
	exits: readonly (BackgroundCommandExit & { readonly announced: boolean })[],
): Promise<{ changed: boolean; open: boolean } | null> {
	// The last exit of an id wins, as in withBackgroundCommandExits.
	const byId = new Map(exits.map((exit) => [exit.id, exit]));
	const records = [...byId.values()].map((exit) => ({
		id: exit.id,
		exitCode: exit.exitCode,
		endedAt: exit.endedAt,
		...(exit.announced ? { message: backgroundCommandNoticeLine(exit) } : {}),
	}));
	const result = await database().query<{ changed: boolean; open: boolean }>(
		`/* applyBackgroundCommandExits */ with exits as (select x from jsonb_array_elements($3::jsonb) x),
		 updated as (
		  update agent_session s set items = (
		    select jsonb_agg(case when m.x is null then e.it
		        else jsonb_set(jsonb_set(e.it, '{background,exitCode}', coalesce(m.x->'exitCode','null'::jsonb)), '{background,endedAt}', coalesce(m.x->'endedAt','null'::jsonb)) end
		        order by e.o)
		      || coalesce(jsonb_agg(jsonb_build_object('kind', 'notice', 'id', (e.it->>'id') || ':background-exit',
		           'message', m.x->'message', 'background', true) order by e.o)
		         filter (where m.x->'message' is not null), '[]'::jsonb)
		    from jsonb_array_elements(${sessionItemsSql("s")}) with ordinality e(it, o)
		    left join lateral (select exits.x from exits
		      where e.it->>'kind'='dynamicToolCall' and e.it->'background'->'exitCode' is null
		        and exits.x->'id' = e.it->'background'->'id' limit 1) m on true),
		   updated_at=now()
		  where s.id=$1 and s.user_id=$2 and s.turn_status is distinct from 'running'
		    and jsonb_typeof(${sessionItemsSql("s")})='array'
		    and exists (select 1 from jsonb_array_elements(${sessionItemsSql("s")}) e(it) join exits
		      on exits.x->'id' = e.it->'background'->'id'
		      where e.it->>'kind'='dynamicToolCall' and e.it->'background'->'exitCode' is null)
		  returning s.items)
		 select exists(select 1 from updated) as changed,
		  case when exists(select 1 from updated)
		   then exists(select 1 from updated u cross join jsonb_array_elements(u.items) e(it)
		     where ${OPEN_BACKGROUND_SQL("e.it")})
		   else exists(select 1 from agent_session_item i where i.session_id=$1
		     and i.kind='dynamicToolCall' and ${OPEN_BACKGROUND_SQL("i.item")}) end as open
		 from agent_session where id=$1 and user_id=$2`,
		[sessionId, userId, jsonbText(records)],
	);
	const row = result.rows[0];
	if (row?.changed) noteUserHub(userId, [hubTopic.commands(sessionId)]);
	return row ? { changed: row.changed, open: row.open } : null;
}

/**
 * The session's ancestors without their transcripts, nearest first (the root
 * last), at most `limit` of them: one recursive read of the parent chain
 * instead of a whole row per level. A parent that is not the user's ends it.
 */
export async function agentSessionAncestorMetadata(
	userId: string,
	sessionId: string,
	limit: number,
): Promise<Omit<AgentSessionRecord, "items">[]> {
	const columns = SESSION_COLUMNS.replace(",items,", ",");
	const result = await database().query(
		`/* agentSessionAncestorMetadata */ with recursive chain as (
			select ${columns}, 0 as depth
			from agent_session
			where id=$2 and user_id=$1
			union all
			select ${columns
				.split(",")
				.map((column) => `parent.${column}`)
				.join(",")}, chain.depth + 1
			from agent_session parent
			join chain on parent.id=chain.parent_session_id
			where parent.user_id=$1 and chain.depth < $3
		)
		select * from chain where depth > 0 order by depth asc`,
		[userId, sessionId, limit],
	);
	return result.rows.map((row: AgentSessionRow) => {
		const { items: _items, ...metadata } = toSession(row);
		return metadata;
	});
}

/**
 * The chat with its whole transcript (`items`, up to 0.5 MB a read). A caller
 * that does not read `items` should take agentSessionMetadataForOwner: the
 * transcript is what database egress is made of.
 */
/** Above this many items a whole-row read is worth attributing (hundreds of KB and up). */
const FULL_READ_LOG_ITEMS = 60;

/**
 * One log line when a caller reads a chat's whole row with a long transcript:
 * these reads were about a third of database egress and the callers were not
 * known. Cheap: only a count and a stack, only for long transcripts.
 */
function noteFullSessionRead(reader: string, row: { items?: unknown }) {
	try {
		const count = Array.isArray(row.items) ? row.items.length : 0;
		if (count < FULL_READ_LOG_ITEMS) return;
		console.info(
			JSON.stringify({
				event: "session.full_read",
				reader,
				items: count,
				caller: callerHintFromStack(new Error().stack, [
					"agent-sessions",
					"noteFullSessionRead",
				]),
			}),
		);
	} catch {
		// Bookkeeping only.
	}
}

export async function agentSessionForOwner(userId: string, sessionId: string) {
	const result = await database().query(
		`/* agentSessionForOwner */ select ${sessionColumns()} from agent_session where id=$1 and user_id=$2`,
		[sessionId, userId],
	);
	if (result.rows[0])
		noteFullSessionRead("agentSessionForOwner", result.rows[0]);
	return result.rows[0] ? toSession(result.rows[0]) : null;
}

/**
 * A fingerprint of the chat's transcript, computed in the database: the
 * checkpoint only compares it with itself, so the transcript need not travel.
 */
export async function agentSessionItemsFingerprint(
	userId: string,
	sessionId: string,
) {
	const result = await database().query<{ fingerprint: string }>(
		`/* agentSessionItemsFingerprint */ select md5(${sessionItemsSql()}::text) as fingerprint from agent_session where id=$1 and user_id=$2`,
		[sessionId, userId],
	);
	return result.rows[0]?.fingerprint ?? null;
}

/**
 * Whether the chat's transcript holds any item, answered in the database:
 * the transcript itself is not read. False for a chat that is not the user's.
 */
export async function agentSessionHasItems(userId: string, sessionId: string) {
	const result = await database().query<{ has_items: boolean }>(
		`/* agentSessionHasItems */ select jsonb_typeof(${sessionItemsSql()})='array' and jsonb_array_length(${sessionItemsSql()}) > 0 as has_items
		 from agent_session where id=$1 and user_id=$2`,
		[sessionId, userId],
	);
	return result.rows[0]?.has_items === true;
}

/** The project's latest chat without its history (listAgentSessions()[0], metadata only). */
export async function latestAgentSessionMetadata(
	userId: string,
	projectId: string,
): Promise<Omit<AgentSessionRecord, "items"> | null> {
	const result = await database().query(
		`/* latestAgentSessionMetadata */ select ${SESSION_COLUMNS.replace(",items,", ",null as items,")} from agent_session
		 where user_id=$1 and project_id=$2 and parent_session_id is null
		   and archived_at is null
		 order by updated_at desc limit 1`,
		[userId, projectId],
	);
	if (!result.rows[0]) return null;
	const { items: _items, ...metadata } = toSession(result.rows[0]);
	return metadata;
}

/** The route and model of the person's latest top-level chat that names one, in any project. */
export async function latestListedModelForUser(
	userId: string,
): Promise<{ harnessId: AgentProviderId; modelId: string } | null> {
	const result = await database().query<{
		harness: AgentProviderId;
		listed_model_id: string;
	}>(
		`/* latestListedModelForUser */ select harness,listed_model_id from agent_session
		 where user_id=$1 and parent_session_id is null
		   and coalesce(listed_model_id,'')<>''
		 order by updated_at desc limit 1`,
		[userId],
	);
	const row = result.rows[0];
	return row ? { harnessId: row.harness, modelId: row.listed_model_id } : null;
}

/**
 * The chat a page opens in a project, without its history: the linked chat
 * when it is one of the project's top-level chats (as the sidebar lists
 * them), else the latest. Read beside the sidebar list instead of after it.
 */
export async function chatToOpenMetadata(
	userId: string,
	projectId: string,
	linkedChatId?: string,
): Promise<Omit<AgentSessionRecord, "items"> | null> {
	if (linkedChatId) {
		const [linked, archived] = await Promise.all([
			agentSessionMetadataForOwner(userId, linkedChatId),
			database().query(
				"/* chatToOpenMetadata */ select 1 from agent_session where id=$1 and user_id=$2 and archived_at is not null",
				[linkedChatId, userId],
			),
		]);
		// An archived chat stays out of the app until it is restored.
		if (
			linked?.projectId === projectId &&
			!linked.parentSessionId &&
			!archived.rows[0]
		)
			return linked;
	}
	// Never the project's setup chat, which runs in the background, nor its
	// Super agent: both open only when picked (chatOpenedWithProject).
	const result = await database().query(
		`/* chatToOpenMetadata */ select ${SESSION_COLUMNS.replace(",items,", ",null as items,")} from agent_session
		 where user_id=$1 and project_id=$2 and parent_session_id is null
		   and archived_at is null and not environment_setup
		   and chat_role is distinct from 'y2'
		   and not (title = any($3::text[]))
		 order by updated_at desc limit 1`,
		[userId, projectId, [ENVIRONMENT_SETUP_TITLE, ...PREVIOUS_SETUP_TITLES]],
	);
	if (!result.rows[0]) return null;
	const { items: _items, ...metadata } = toSession(result.rows[0]);
	return metadata;
}

/** Selection is a chat draft; it must never invalidate the project template. */
export async function saveSessionBranchSelection(
	userId: string,
	sessionId: string,
	branch: string,
) {
	const result = await database().query(
		`/* saveSessionBranchSelection */ with selected as (
		 update agent_session set selected_branch=$3, updated_at=now()
		 where user_id=$1 and id=$2 and parent_session_id is null and turn_status <> 'running'
		 returning ${METADATA_COLUMNS}
		), retired as (
		 delete from agent_task_command_receipt receipt using selected
		 where receipt.parent_session_id=selected.id
		 and (receipt.request_id like 'verification-baseline:%'
		      or receipt.request_id like 'completion-verification:%')
		)
		 select * from selected`,
		[userId, sessionId, branch],
	);
	if (!result.rows[0])
		throw new Error("Stop the active turn before changing branches.");
	return toSession(result.rows[0]);
}

export async function saveSessionWorkingBranch(
	userId: string,
	sessionId: string,
	branch: string,
	baseBranch?: string,
) {
	const result = await database().query(
		`/* saveSessionWorkingBranch */ update agent_session set selected_branch=$3, working_branch=$3, base_branch=coalesce($4,base_branch), updated_at=now()
		 where user_id=$1 and id=$2 and turn_status <> 'running' returning ${METADATA_COLUMNS}`,
		[userId, sessionId, branch, baseBranch ?? null],
	);
	if (!result.rows[0])
		throw new Error("Finish the active turn before submitting another task.");
	return toSession(result.rows[0]);
}

/**
 * Gives a root chat that has no branch of its own (one opened before chats
 * published) its publication branch, during the turn that first pushes. Only
 * a chat still without a working branch takes it, so a name is never
 * replaced; the stored row is returned either way.
 */
export async function adoptChatPublicationBranch(
	userId: string,
	sessionId: string,
	branch: string,
	baseBranch: string,
): Promise<Omit<AgentSessionRecord, "items">> {
	// Its branches are what the publication reads: the transcript is not returned.
	const result = await database().query(
		`/* adoptChatPublicationBranch */ update agent_session set selected_branch=$3, working_branch=$3, base_branch=coalesce(base_branch,$4), updated_at=now()
		 where user_id=$1 and id=$2 and parent_session_id is null and working_branch is null
		 returning ${SESSION_COLUMNS.replace(",items,", ",null as items,")}`,
		[userId, sessionId, branch, baseBranch],
	);
	if (result.rows[0]) {
		const { items: _items, ...metadata } = toSession(result.rows[0]);
		return metadata;
	}
	const stored = await agentSessionMetadataForOwner(userId, sessionId);
	if (!stored) throw new Error("This chat is no longer available.");
	return stored;
}

/**
 * Records the branch the agent left a root chat's checkout on, so later
 * turns stay there and publish it. The base branch is kept: pull requests
 * still target it. Null when the chat has no branch of its own yet.
 */
export async function saveAgentWorkingBranch(
	userId: string,
	sessionId: string,
	branch: string,
) {
	const result = await database().query(
		`/* saveAgentWorkingBranch */ update agent_session set selected_branch=$3, working_branch=$3, updated_at=now()
		 where user_id=$1 and id=$2 and parent_session_id is null and working_branch is not null
		 returning ${METADATA_COLUMNS}`,
		[userId, sessionId, branch],
	);
	return result.rows[0] ? toSession(result.rows[0]) : null;
}

/** Whether another chat or task in the project already works on or published this branch. */
export async function projectBranchHeldByOtherSession(
	userId: string,
	projectId: string,
	sessionId: string,
	branch: string,
) {
	const result = await database().query(
		`/* projectBranchHeldByOtherSession */ select 1 from agent_session where user_id=$1 and project_id=$2 and id<>$3
		 and (working_branch=$4 or task_branch=$4) limit 1`,
		[userId, projectId, sessionId, branch],
	);
	return Boolean(result.rows[0]);
}

/** A chat by id, without its transcript (no caller reads a whole transcript by id alone). */
export async function agentSessionById(sessionId: string) {
	const result = await database().query(
		`/* agentSessionById */ select ${METADATA_COLUMNS} from agent_session where id=$1`,
		[sessionId],
	);
	return result.rows[0] ? withoutItems(toSession(result.rows[0])) : null;
}

/** The parent's oldest child, without its transcript (every child's was read before). */
export async function childAgentSession(
	userId: string,
	parentSessionId: string,
): Promise<Omit<AgentSessionRecord, "items"> | null> {
	const result = await database().query(
		`/* childAgentSession */ select ${SESSION_COLUMNS.replace(",items,", ",null as items,")}
		 from agent_session
		 where user_id=$1 and parent_session_id=$2
		 order by created_at asc limit 1`,
		[userId, parentSessionId],
	);
	return result.rows[0] ? withoutItems(toSession(result.rows[0])) : null;
}

/** The chat's side conversation, the oldest if more than one was opened. */
export async function sideChatForParent(
	userId: string,
	parentSessionId: string,
) {
	const result = await database().query(
		`/* sideChatForParent */ select ${METADATA_COLUMNS} from agent_session
		 where user_id=$1 and parent_session_id=$2
		 and agent_budget->>'sideChat' = 'true'
		 order by created_at asc limit 1`,
		[userId, parentSessionId],
	);
	return result.rows[0] ? withoutItems(toSession(result.rows[0])) : null;
}

/** Full transcripts for offline evaluation/export callers; live review uses projected evidence. */
export async function descendantAgentSessions(
	userId: string,
	parentSessionId: string,
) {
	const result = await database().query(
		`/* descendantAgentSessions */ with recursive descendants as (
			select ${sessionColumns()}
			from agent_session
			where user_id=$1 and parent_session_id=$2
			union all
			select ${SESSION_COLUMNS.split(",")
				.map((column) =>
					column === "items"
						? `${sessionItemsSql("child")} as items`
						: `child.${column}`,
				)
				.join(",")}
			from agent_session child
			join descendants parent on child.parent_session_id=parent.id
			where child.user_id=$1
		)
		select * from descendants order by created_at asc`,
		[userId, parentSessionId],
	);
	return result.rows.map((row: AgentSessionRow) => toSession(row));
}

/**
 * The descendant tree's shape and state without transcripts, for callers
 * that read only the evidence or page they need by chat id.
 */
export async function descendantAgentSessionMetadata(
	userId: string,
	parentSessionId: string,
): Promise<Omit<AgentSessionRecord, "items">[]> {
	const columns = SESSION_COLUMNS.replace(",items,", ",");
	const result = await database().query(
		`/* descendantAgentSessionMetadata */ with recursive descendants as (
			select ${columns}
			from agent_session
			where user_id=$1 and parent_session_id=$2
			union all
			select ${columns
				.split(",")
				.map((column) => `child.${column}`)
				.join(",")}
			from agent_session child
			join descendants parent on child.parent_session_id=parent.id
			where child.user_id=$1
		)
		select * from descendants order by created_at asc`,
		[userId, parentSessionId],
	);
	return result.rows.map((row: AgentSessionRow) => {
		const { items: _items, ...metadata } = toSession(row);
		return metadata;
	});
}

/**
 * Review workers' usage and execution evidence, never complete transcripts.
 * run_code output is retained intact because executedCommands reads its inner
 * calls; ordinary tool outputs, user text and assistant replies are unused.
 * These projected records are not transcripts to display or write back.
 */
export async function reviewWorkerEvidenceForOwner(
	userId: string,
	sessionIds: readonly string[],
) {
	if (!sessionIds.length) return new Map<string, unknown[]>();
	const result = await database().query<{ session_id: string; item: unknown }>(
		`/* reviewWorkerEvidenceForOwner */ select i.session_id, case when i.kind='userMessage' then
		 jsonb_build_object('kind',i.kind,'id',i.item->'id','text','','apiUsage',i.item->'apiUsage')
		 when i.kind='commandExecution' then
		 jsonb_build_object('kind',i.kind,'id',i.item->'id','command',i.item->'command')
		 else jsonb_build_object('kind',i.kind,'id',i.item->'id','tool',i.item->'tool',
		 'input',i.item->'input','output',case when i.item->>'tool'='${CODE_MODE_TOOL}' then i.item->'output' else null end) end as item
		 from agent_session_item i join agent_session s on s.id=i.session_id and s.user_id=$1
		 where i.session_id=any($2::uuid[]) and i.kind in ('userMessage','commandExecution','dynamicToolCall')
		 order by i.session_id,i.position`,
		[userId, [...sessionIds]],
	);
	const evidence = new Map<string, unknown[]>();
	for (const row of result.rows) {
		const items = evidence.get(row.session_id);
		if (items) items.push(row.item);
		else evidence.set(row.session_id, [row.item]);
	}
	return evidence;
}

/**
 * Each descendant's model and the rows its token use is recorded on (its
 * turns' user messages, sessionTokenUsage): what a subagent's budget check
 * reads at every model step, instead of every descendant's whole transcript.
 * `usageItems` is never a transcript to write back.
 */
export async function descendantTokenUsageItemsForOwner(
	userId: string,
	parentSessionId: string,
): Promise<
	{
		readonly id: string;
		readonly listedModelId: string | null;
		readonly usageItems: readonly unknown[];
	}[]
> {
	const descendants = await descendantAgentSessionMetadata(
		userId,
		parentSessionId,
	);
	if (!descendants.length) return [];
	const usage = await agentSessionItemsOfKindsForOwner(
		userId,
		descendants.map((session) => session.id),
		["userMessage"],
		{ only: "usage" },
	);
	return descendants.map((session) => ({
		id: session.id,
		listedModelId: session.listedModelId,
		usageItems: usage.get(session.id) ?? [],
	}));
}

/**
 * For each of the owner's chats `since` names (id -> the transcript revision
 * a reader holds): the chat's revision now, its length, and every item row
 * written after that revision, with positions. A chat whose revision is
 * ahead of the chat (a restored database) is absent: read it whole.
 * One statement, so rows and revision are of the same moment.
 */
export async function itemRowsSinceForOwner(
	userId: string,
	since: Readonly<Record<string, string>>,
): Promise<
	Map<
		string,
		{
			itemsRev: string;
			count: number;
			rows: { position: number; item: unknown }[];
		}
	>
> {
	const ids = Object.keys(since);
	if (!ids.length) return new Map();
	const result = await database().query<{
		id: string;
		items_rev: string;
		count: number;
		rows: { position: number; item: unknown }[];
	}>(
		`/* itemRowsSinceForOwner */ select s.id, s.items_rev::text as items_rev,
		  (select coalesce(max(i.position)+1,0)::int from agent_session_item i where i.session_id=s.id) as count,
		  (select coalesce(jsonb_agg(jsonb_build_object('position',i.position,'item',i.item) order by i.position),'[]'::jsonb)
		   from agent_session_item i where i.session_id=s.id and i.rev > w.rev) as rows
		 from agent_session s
		 join unnest($2::uuid[], $3::bigint[]) as w(id, rev) on w.id = s.id
		 where s.user_id=$1 and w.rev <= s.items_rev`,
		[userId, ids, ids.map((id) => since[id])],
	);
	return new Map(
		result.rows.map((row) => [
			row.id,
			{ itemsRev: row.items_rev, count: row.count, rows: row.rows },
		]),
	);
}

/**
 * One item of a chat, whole, by id: what a page read cut from it (a tool
 * call's full input and output, a canvas's html). Null when the user's chat
 * does not hold it.
 */
export async function sessionItemDetailForOwner(
	userId: string,
	sessionId: string,
	itemId: string,
): Promise<unknown | null> {
	await assertChatReadableNow(userId, sessionId);
	const result = await database().query<{ item: unknown }>(
		`/* sessionItemDetailForOwner */ select i.item from agent_session_item i join agent_session s on s.id=i.session_id and s.user_id=$1
		 where i.session_id=$2 and i.item_id=$3 and i.kind in ('dynamicToolCall','canvas') limit 1`,
		[userId, sessionId, itemId],
	);
	return result.rows[0]?.item ?? null;
}

/**
 * Whether the owner's chat holds a user message (with id `messageId`, if
 * given), from agent_session_item's index: no transcript leaves the database.
 */
export async function sessionHoldsUserMessage(
	userId: string,
	sessionId: string,
	messageId?: string,
): Promise<boolean> {
	const result = await database().query<{ held: boolean }>(
		`/* sessionHoldsUserMessage */ select exists(select 1 from agent_session_item i join agent_session s on s.id=i.session_id and s.user_id=$1
		 where i.session_id=$2 and i.kind='userMessage' and ($3::text is null or i.item_id=$3::text)) as held`,
		[userId, sessionId, messageId ?? null],
	);
	return result.rows[0]?.held === true;
}

/** Each of the owner's chats' transcript write count (items_rev), as text. */
export async function itemsRevisionsForOwner(
	userId: string,
	sessionIds: readonly string[],
): Promise<Map<string, string>> {
	if (!sessionIds.length) return new Map();
	const result = await database().query<{ id: string; items_rev: string }>(
		"/* itemsRevisionsForOwner */ select id, items_rev::text as items_rev from agent_session where user_id=$1 and id = any($2::uuid[])",
		[userId, [...sessionIds]],
	);
	return new Map(result.rows.map((row) => [row.id, row.items_rev]));
}

/** VMs still bound to one of the owner's sessions outside `sessionIds`. */
export async function providerRefsHeldOutside(
	userId: string,
	sessionIds: readonly string[],
) {
	const result = await database().query<{ provider_ref: string }>(
		`/* providerRefsHeldOutside */ select distinct provider_ref from agent_session
		where user_id=$1 and provider_ref is not null and not (id::text = any($2::text[]))
		union
		/* a project's template VM is never a chat's to delete (2026-11-27: an old project's template was gone) */
		select provider_ref from workspace where user_id=$1 and provider_ref is not null
		union
		select b.provider_ref from environment_build b join workspace w on w.id=b.workspace_id
		where w.user_id=$1 and b.provider_ref is not null and b.provider_released_at is null and b.status<>'failed'`,
		[userId, sessionIds],
	);
	return new Set(result.rows.map((row) => row.provider_ref));
}

export async function deleteAgentSessionForOwner(
	userId: string,
	sessionId: string,
) {
	await database().query(
		`/* deleteAgentSessionForOwner */ delete from agent_session where id=$1 and user_id=$2`,
		[sessionId, userId],
	);
	noteSessionsChanged(userId);
}

export async function insertAgentSession(input: {
	readonly userId: string;
	readonly projectId: string;
	readonly workspaceId: string;
	readonly harness: AgentProviderId;
	readonly providerRef?: string | null;
	readonly parentSessionId?: string | null;
	readonly title?: string;
	readonly listedModelId?: string | null;
	readonly task?: {
		readonly prompt: string;
		readonly placement: AgentTaskPlacement;
		readonly access: AgentTaskAccess;
	};
}) {
	// A new root chat takes a per-user rate slot first (docs/limits.md), so a refusal creates nothing;
	// helper, side and fork chats (they have a parent) are the agent's own and are not counted.
	if (!input.parentSessionId) await takeNewChatSlot(input.userId);
	const id = randomUUID();
	const result = await database().query(
		`/* insertAgentSession */ insert into agent_session(
			id,user_id,project_id,workspace_id,harness,provider_ref,
			parent_session_id,title,listed_model_id,status,
			task_prompt,task_state,task_placement,task_access,machine_provider
		)
			 values($1,$2,$3,$4,$5,$6,$7,$8,$9,'starting',$10,$11,$12,$13,
			  -- A subagent's machine is its parent's or a fork of it: the same provider.
			  coalesce((select p.machine_provider from agent_session p where p.id=$7 and p.user_id=$2),'freestyle'))
		 returning ${sessionColumns()}`,
		[
			id,
			input.userId,
			input.projectId,
			input.workspaceId,
			input.harness,
			input.providerRef ?? null,
			input.parentSessionId ?? null,
			input.title ?? (input.parentSessionId ? "Task" : "New session"),
			input.listedModelId?.trim() || null,
			input.task?.prompt ?? null,
			input.task ? "draft" : null,
			input.task?.placement ?? null,
			// Root chats carry no task access: they publish as chats (turnPublicationRole).
			input.task?.access ?? null,
		],
	);
	const session = toSession(result.rows[0]);
	if (session.parentSessionId)
		noteUserHub(session.userId, [hubTopic.agents(session.parentSessionId)]);
	// A new thread (by a person, another session, or Y²) joins every open tab's list.
	noteSessionsChanged(session.userId, session.projectId);
	void captureServerAnalytics(
		session.userId,
		"agent_created",
		{
			runtime: session.harness,
			role: !session.parentSessionId
				? "lead"
				: session.taskAccess === "read_write"
					? "builder"
					: "reader",
		},
		{ key: session.id, timestamp: new Date(session.createdAt) },
	);
	return session;
}

/**
 * The one chat a new project's own setup starts in. Its id is derived from
 * the project's, so the primary key makes the start idempotent in the
 * database: two tabs (or a retried request) starting it together insert the
 * same row, and the second gets the first's chat. Null only if that id were
 * somehow another person's or project's row.
 */
export function initialSetupChatId(projectId: string): string {
	const hex = createHash("sha256")
		.update(`ytimesy:initial-setup-chat:${projectId}`)
		.digest("hex");
	const variant = ((Number.parseInt(hex[16] ?? "0", 16) & 0x3) | 0x8).toString(
		16,
	);
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export async function claimInitialSetupChat(input: {
	readonly userId: string;
	readonly projectId: string;
	readonly workspaceId: string;
	readonly harness: AgentProviderId;
	readonly title: string;
}): Promise<{ session: AgentSessionRecord; created: boolean } | null> {
	const id = initialSetupChatId(input.projectId);
	const inserted = await database().query(
		`/* claimInitialSetupChat */ insert into agent_session(id,user_id,project_id,workspace_id,harness,title,status)
		 values($1,$2,$3,$4,$5,$6,'starting')
		 on conflict (id) do nothing
		 returning ${sessionColumns()}`,
		[
			id,
			input.userId,
			input.projectId,
			input.workspaceId,
			input.harness,
			input.title,
		],
	);
	if (inserted.rows[0]) {
		const session = toSession(inserted.rows[0]);
		noteSessionsChanged(session.userId, session.projectId);
		void captureServerAnalytics(
			session.userId,
			"agent_created",
			{ runtime: session.harness, role: "lead" },
			{ key: session.id, timestamp: new Date(session.createdAt) },
		);
		return { session, created: true };
	}
	const existing = await database().query(
		`/* claimInitialSetupChat */ select ${sessionColumns()} from agent_session where id=$1 and user_id=$2 and project_id=$3`,
		[id, input.userId, input.projectId],
	);
	return existing.rows[0]
		? { session: toSession(existing.rows[0]), created: false }
		: null;
}

export async function saveAgentTaskState(
	sessionId: string,
	taskState: AgentTaskStatus,
) {
	const turnStatus =
		taskState === "working"
			? "running"
			: taskState === "done"
				? "completed"
				: taskState === "failed"
					? "failed"
					: "idle";
	const result = await database().query(
		`/* saveAgentTaskState */ update agent_session
		 set task_state=$2, turn_status=$3, updated_at=now()
		 where id=$1 and parent_session_id is not null
		 returning ${METADATA_COLUMNS}`,
		[sessionId, taskState, turnStatus],
	);
	const session = result.rows[0] ? toSession(result.rows[0]) : null;
	if (session?.parentSessionId)
		noteUserHub(session.userId, [hubTopic.agents(session.parentSessionId)]);
	if (session) noteSessionsChanged(session.userId, session.projectId);
	return session;
}

export async function saveAgentSessionProviderRef(
	sessionId: string,
	providerRef: string,
) {
	const result = await database().query(
		`/* saveAgentSessionProviderRef */ update agent_session set provider_ref=$2, status='ready', updated_at=now(),
		   turn_status=turn_status /* fires the delivery trigger: viewers drop "preparing" */
		 where id=$1
		 returning ${METADATA_COLUMNS}`,
		[sessionId, providerRef],
	);
	return toSession(result.rows[0]);
}

/** How long a "waking" flag counts: a flag left by a crashed request expires on its own. */
export const WAKING_FLAG_MINUTES = 3;

/**
 * A chat's sleeping machine is waking for the running turn: viewers show
 * "Preparing your workspace" until it is cleared. Only a chat that already
 * has a machine (a first turn is covered by its missing provider_ref), and
 * one small UPDATE that fires the delivery trigger. No-op otherwise.
 */
export async function markAgentSessionWaking(sessionId: string) {
	await database().query(
		`/* markAgentSessionWaking */ update agent_session set status='starting', updated_at=now(),
		   turn_status=turn_status /* fires the delivery trigger */
		 where id=$1 and provider_ref is not null and status='ready'`,
		[sessionId],
	);
}

/** The machine is running (or the wake failed): viewers drop "Preparing your workspace". */
export async function clearAgentSessionWaking(sessionId: string) {
	await database().query(
		`/* clearAgentSessionWaking */ update agent_session set status='ready',
		   turn_status=turn_status /* fires the delivery trigger */
		 where id=$1 and provider_ref is not null and status='starting'`,
		[sessionId],
	);
}

/**
 * Names a new EC2 workspace on a chat that has no machine yet (or already
 * names this one: a retried placement). False when another turn bound a
 * machine first.
 */
export async function saveAgentSessionEc2Machine(
	sessionId: string,
	providerRef: string,
) {
	const result = await database().query(
		`/* saveAgentSessionEc2Machine */ update agent_session
		 set provider_ref=$2, machine_provider='ec2', status='ready', updated_at=now(),
		   turn_status=turn_status /* fires the delivery trigger: viewers drop "preparing" */
		 where id=$1 and (provider_ref is null or provider_ref=$2) returning id`,
		[sessionId, providerRef],
	);
	return result.rows.length > 0;
}

/**
 * Moves an EC2 chat whose workspace is gone (its spot host was reclaimed) to
 * Freestyle, before its replacement is made: placement looks the provider up
 * by chat, so the copy then lands on Freestyle, from the project's template,
 * and its checkpoint is restored there. Only while the chat still names the
 * lost workspace; true when this call moved it.
 */
export async function moveAgentSessionToFreestyle(
	sessionId: string,
	lostProviderRef: string,
) {
	const result = await database().query(
		`/* moveAgentSessionToFreestyle */ update agent_session
		 set machine_provider='freestyle', updated_at=now()
		 where id=$1 and provider_ref=$2 and machine_provider='ec2' returning id`,
		[sessionId, lostProviderRef],
	);
	return result.rows.length > 0;
}

/**
 * Compare-and-swap of a chat's machine: only the caller that still sees `from`
 * wins, so two turns replacing the same unstartable VM can never leave a chat
 * owned by two machines. Returns whether this call made the swap.
 */
export async function swapAgentSessionProviderRef(
	sessionId: string,
	from: string,
	to: string,
) {
	const result = await database().query(
		`/* swapAgentSessionProviderRef */ update agent_session set provider_ref=$3, status='ready', updated_at=now()
		 where id=$1 and provider_ref=$2 returning id`,
		[sessionId, from, to],
	);
	return result.rows.length === 1;
}

export async function saveAgentSessionItems(
	sessionId: string,
	items: unknown,
	title?: string,
	listedModelId?: string | null,
	turnStatus?: AgentSessionRecord["turnStatus"],
	expectedRunningItems?: unknown,
) {
	const result = await database().query(
		`/* saveAgentSessionItems */ update agent_session
		 set items=$2::jsonb,
		     title=coalesce($3, title),
		     listed_model_id=coalesce($4, listed_model_id),
		     turn_status=coalesce($5, turn_status),
		     task_state=case
		       when parent_session_id is null or task_state='draft' or $5 is null then task_state
		       when $5='running' then 'working'
		       when $5='completed' then 'done'
		       when $5='failed' then 'failed'
		       else 'idle'
		     end,
		     updated_at=now()
		 where id=$1 and ($6::jsonb is null or (turn_status='running' and ${sessionUnchangedSql()} and ${sessionItemsSql()}=$6::jsonb))
		 returning ${sessionColumns()}`,
		[
			sessionId,
			jsonbText(items),
			title ?? null,
			listedModelId?.trim() || null,
			turnStatus ?? null,
			expectedRunningItems === undefined
				? null
				: jsonbText(expectedRunningItems),
		],
	);
	return result.rows[0] ? toSession(result.rows[0]) : null;
}

function withoutItems(
	session: AgentSessionRecord,
): Omit<AgentSessionRecord, "items"> {
	const { items: _items, ...metadata } = session;
	return metadata;
}

function toSession(row: AgentSessionRow): AgentSessionRecord {
	return {
		id: row.id,
		userId: row.user_id,
		projectId: row.project_id,
		workspaceId: row.workspace_id,
		harness: row.harness,
		providerRef: row.provider_ref,
		parentSessionId: row.parent_session_id,
		title: row.title,
		briefing: row.briefing,
		items: row.items,
		listedModelId: row.listed_model_id,
		turnStatus: row.turn_status ?? "idle",
		status: row.status,
		taskPrompt: row.task_prompt,
		taskState: row.task_state,
		taskPlacement: row.task_placement,
		taskAccess: row.task_access,
		taskSummary: row.task_summary,
		taskReviewState: row.task_review_state,
		taskBranch: row.task_branch,
		selectedBranch: row.selected_branch ?? null,
		baseBranch: row.base_branch ?? null,
		workingBranch: row.working_branch ?? null,
		agentRole: row.agent_role ?? null,
		agentBudget: row.agent_budget ?? null,
		agentFork: row.agent_fork ?? null,
		agentSteps: row.agent_steps ?? 0,
		// Only the sidebar list reads it (listSidebarAgentSessions).
		...(row.thread_number === undefined
			? {}
			: { threadNumber: row.thread_number }),
		machineProvider: parseMachineProviderKind(row.machine_provider),
		createdAt:
			row.created_at instanceof Date
				? row.created_at.toISOString()
				: String(row.created_at),
		updatedAt:
			row.updated_at instanceof Date
				? row.updated_at.toISOString()
				: String(row.updated_at),
	};
}

/**
 * Helpers with no turn 15 minutes after they were last touched: created and
 * never started (`draft`), or marked working by a start that ended before it
 * queued the turn (Stop pressed on the lead in that moment). Marked failed, so
 * their card stops showing "Starting" or "Working" with nothing behind it.
 * Production, 2026-12-29: one was "working" for 16 hours, and kept an EC2
 * host up all that time. A chat on a computer has no turn rows here.
 */
export const FAIL_UNSTARTED_HELPERS_SQL = `/* failAbandonedHelperDrafts */ update agent_session s
		 set task_state='failed', turn_status='idle', updated_at=now()
		 where s.agent_role is not null and s.execution_place is distinct from 'device'
		 and ((s.task_state='draft' and s.turn_status is distinct from 'running')
		  or (s.task_state='working' and s.turn_status='running'))
		 and s.updated_at < now() - interval '15 minutes'
		 and not exists (select 1 from api_turn t where t.session_id=s.id)`;

export async function failAbandonedHelperDrafts() {
	const result = await database().query(FAIL_UNSTARTED_HELPERS_SQL);
	return result.rowCount ?? 0;
}
