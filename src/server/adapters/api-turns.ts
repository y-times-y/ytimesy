import { randomUUID } from "node:crypto";
import type { ModelMessage } from "ai";
import { Effect, Schedule } from "effect";
import type { PoolClient } from "pg";
import {
	ApiTurnCancelled,
	TURN_ALREADY_RUNNING,
} from "#/domain/api-turn-failure";
import {
	type ApiTurnSettings,
	apiTurnSettings,
} from "#/domain/api-turn-settings";
import {
	CLAUDE_CODE_REVISION_PREFIX,
	isClaudeCodeRevision,
} from "#/domain/claude-code-route";
import { CLAUDE_TURN_LEASE_SECONDS } from "#/domain/claude-parked-turn";
import { DEVICE_CONTENT_HOME_REFUSAL } from "#/domain/content-home";
import { CONVERSATION_FORK_REQUEST_ID } from "#/domain/conversation-fork";
import { jsonbText } from "#/domain/jsonb";
import { isLocalRevision } from "#/domain/local-route";
import {
	type TurnFailover,
	type TurnFailoverColumn,
	turnFailover,
} from "#/domain/model-failover";
import {
	CHATS_CLOSED_REFUSAL,
	chatsClosedToCaller,
	FORK_ORIGIN_REQUEST_ID,
	isExistingChatOnDevice,
	REMOTE_STARTS_REFUSAL,
	remoteStartAllowed,
} from "#/domain/remote-starts";
import { continuedTurnHistory, sameTransport } from "#/domain/runtime-handoff";
import type { SessionItem } from "#/domain/session-item";
import { subscriptionTurnSettings } from "#/domain/subscription-turn";
import { settledTurnItems } from "#/domain/turn-end";
import {
	boxTurnBlock,
	boxTurnUsers,
	chooseTurnExecutor,
	configuredTurnExecutor,
	HELPER_OF_LOCAL_CHAT_REFUSAL,
	historyFitsBox,
	localTurnExecutor,
	localTurnsEnabled,
	type TurnExecutor,
} from "#/domain/turn-executor";
import {
	ABANDONED_TURN_MESSAGE,
	MACHINE_CANNOT_START_MESSAGE,
} from "#/domain/turn-interruption";
import { turnUsageFact } from "#/domain/usage-report";
import { Y_SQUARED_CLAUDE_CODE_REFUSAL } from "#/domain/y-squared";
import { withoutViewedImages } from "#/domain/y-squared-images";
import { relayConversationDeliveriesOnce } from "../jobs/conversation-delivery";
import { reportInterruption } from "../services/interruption-monitoring";
import { withStepTrace } from "../services/step-timing";
import {
	captureTurnFinished,
	captureTurnStarted,
	type TurnAnalyticsSession,
} from "../services/turn-analytics";
import { ADVISORY_LOCKS } from "./advisory-locks";
import { startAfterResponse } from "./after-response";
import {
	HELPER_LEAD_STOPPED,
	modelConcurrencyLimits,
	restUnstartedHelpers,
	stoppedLeadSql,
} from "./agent-capacity";
import { TURN_DEADLINE_REQUEST_ID } from "./attempt-loop-store";
import { dispatchBackgroundJob } from "./background-job-dispatch";
import { callerDeviceId, inQueuedDelivery } from "./caller-device";
import { wakeConversationProgress } from "./conversation-progress-wake";
import {
	recordConversationPoint,
	recoveredConversation,
	storePointMessages,
	turnMessagesObject,
} from "./conversation-recovery";
import { database } from "./database";
import { harnessVariantForUser } from "./dev-eval-users";
import { notifyDeviceHub } from "./device-hub-notify";
import { currentDeviceStart } from "./device-start-scope";
import {
	CONNECT_RETRY_DELAYS_MS,
	isConnectFailure,
	isDroppedConnection,
	logConnectionFailure,
	poolStats,
	retryDroppedConnection,
} from "./dropped-connection-retry";
import { infrastructureAdmissionEnabled } from "./freestyle/usage-admission";
import { evaluationRunForTask } from "./harness-evaluation";
import { assertUsageWindowsOpen } from "./infrastructure-usage";
import { alertMachineCannotStart } from "./owner-alerts";
import { observePeerInbox } from "./peer-inbox-observation";
import { notifyPhones, showAgents } from "./phone-notifications";
import { inboxId } from "./queued-user-messages";
import {
	APPENDED_SET,
	LOCKED_FOR_APPEND,
	SESSION_REWRITE_ATTEMPTS,
	sessionItemsSql,
	sessionUnchangedSql,
} from "./session-items-sql";
import { cloudSuggestionsOn, suggestionWanted } from "./suggestion-wish";
import { trainingEligibleAtTurnStart } from "./training-consent";
import { mirrorTurnHistory } from "./turn-history-mirror";
import {
	type ItemsWrite,
	newTurnItemsColumn,
	planItemsWrite,
	rebaseAfterWrite,
} from "./turn-items-storage";
import { boxRoutingFacts, turnRunnerBoxAlive } from "./turn-runner-boxes";
import { noteTurnsSettledElsewhere } from "./turn-settle-notes";
import { startQueuedTurnsDirectly } from "./turn-start";
import { recordTurnUsage } from "./usage-rollup";
import { claudeCodeYSquaredAvailable, isActiveYSquaredChat } from "./y-mode";

export type ApiTurn = {
	id: string;
	session_id: string;
	user_id: string;
	connection_id: string | null;
	connection_revision: string;
	model_id: string;
	state: "queued" | "running" | "completed" | "failed" | "cancelled";
	messages: ModelMessage[];
	items: SessionItem[];
	/** Set when the turn row is in the new shape: the id of the turn's first item (turn-items-storage.ts). */
	items_from?: string;
	lease_id: string | null;
	settings?: unknown;
	/** The fallback route serving the rest of this turn after a failover (TurnFailover), and its same-route retries. */
	failover?: unknown;
	/** Epoch ms the turn was queued, when its loader read it (timing only). */
	queued_at_ms?: number | null;
	/** How many times a box lost this turn and another took it over. */
	run_attempts?: number;
	/** Where it runs (read with `select *`); `device` is a local chat's turn. */
	executor?: string;
	/** A local chat's device (docs/local-execution.md). */
	device_id?: string | null;
	/** `device`: the chat's content lives on its computer; the server holds no items or messages for it (local-first phase 3). */
	content_home?: "account" | "device";
	/**
	 * A box claim's size of the history it did not read (messages plus items as
	 * JSON text, counted in the database): the row's content stays in Postgres.
	 */
	history_bytes?: number;
	/** A box claim only: the row still holds the whole transcript as an array (queued before the chat-items shape), which a box cannot write against. */
	items_whole?: boolean;
};

/** Internal child starts and wakeups retain the nearest same-model subscription selection. */
export async function inheritedSubscriptionSettings(
	userId: string,
	sessionId: string,
	modelId: string,
) {
	const result = await database().query<{ connection_revision: string }>(
		`with recursive ancestors as (
		 select id,parent_session_id,0 as depth from agent_session where id=$1 and user_id=$2
		 union all select p.id,p.parent_session_id,a.depth+1 from agent_session p
		 join ancestors a on p.id=a.parent_session_id where p.user_id=$2 and a.depth<8
		) select t.connection_revision from ancestors a join api_turn t on t.session_id=a.id
		 where t.user_id=$2 and t.model_id=$3 and t.connection_id is null
		 and t.connection_revision like 'codex-subscription:v1:%'
		 order by a.depth,t.created_at desc limit 1`,
		[sessionId, userId, modelId],
	);
	return result.rows[0]
		? subscriptionTurnSettings(result.rows[0].connection_revision)
		: null;
}

/** Internal child starts and wakeups retain the nearest same-model API-key turn's settings. */
export async function inheritedApiTurnSettings(
	userId: string,
	sessionId: string,
	modelId: string,
	connectionId: string | null,
) {
	const result = await database().query<{ settings: unknown }>(
		`with recursive ancestors as (
		 select id,parent_session_id,0 as depth from agent_session where id=$1 and user_id=$2
		 union all select p.id,p.parent_session_id,a.depth+1 from agent_session p
		 join ancestors a on p.id=a.parent_session_id where p.user_id=$2 and a.depth<8
		) select t.settings from ancestors a join api_turn t on t.session_id=a.id
		 where t.user_id=$2 and t.model_id=$3 and t.connection_id is not distinct from $4::uuid
		 and ($4::uuid is not null or t.connection_revision like 'claude-code:v1:%')
		 order by a.depth,t.created_at desc limit 1`,
		[sessionId, userId, modelId, connectionId],
	);
	return apiTurnSettings(result.rows[0]?.settings);
}

/** A child may report waiting before its model loop exits; UI status is not a turn lease. */
export async function hasActiveApiTurn(userId: string, sessionId: string) {
	const result = await database().query<{ active: boolean }>(
		"select exists(select 1 from api_turn where user_id=$1 and session_id=$2 and state in ('queued','running')) as active",
		[userId, sessionId],
	);
	return result.rows[0]?.active ?? false;
}

/**
 * Whether a running turn other than `turnId` works on this VM: its chat's
 * own machine, or, for a helper that shares its parent's machine (a reader,
 * or a writer placed 'shared': sharesParentMachine in subagent.ts), its
 * parent's, up the chain. Such a turn may exec at any moment from another
 * isolate, so the VM must not be paused under it.
 */
export async function otherRunningTurnOnMachine(
	userId: string,
	turnId: string,
	vm: string,
) {
	const result = await database().query<{ shared: boolean }>(
		`with recursive machine as (
			select s.provider_ref, s.parent_session_id,
				(s.agent_role is not null and (s.agent_role<>'writer' or s.task_placement='shared')) as shares,
				0 as depth
			from api_turn t join agent_session s on s.id=t.session_id
			where t.user_id=$1 and t.state='running' and t.id<>$2::uuid
			union all
			select parent.provider_ref, parent.parent_session_id,
				(parent.agent_role is not null and (parent.agent_role<>'writer' or parent.task_placement='shared')),
				machine.depth + 1
			from machine join agent_session parent on parent.id=machine.parent_session_id
			where machine.shares and parent.user_id=$1 and machine.depth < 8
		)
		select exists(select 1 from machine where provider_ref=$3) as shared`,
		[userId, turnId, vm],
	);
	return result.rows[0]?.shared ?? true;
}

/**
 * The waiting rows of the messages this turn starts with, deleted in the
 * transaction that creates the turn: a queued message leaves the chat's
 * queue exactly when a turn that holds it exists, never before (taking one
 * only claims it, queued-user-messages.ts). Rows that do not exist (a send
 * that never waited) delete nothing.
 */
async function deleteDeliveredQueuedMessages(
	client: { query: (sql: string, values: unknown[]) => Promise<unknown> },
	input: {
		readonly sessionId: string;
		readonly items: readonly SessionItem[];
		readonly appendItems?: readonly SessionItem[];
	},
) {
	const sent = (input.appendItems ?? input.items)
		.filter((item) => item.kind === "userMessage")
		.slice(-100)
		.map((item) => inboxId(item.id));
	if (!sent.length) return;
	const result = (await client.query(
		"delete from agent_peer_inbox where recipient_id=$1 and id=any($2::text[]) and not accepted and queued_send is not null",
		[input.sessionId, sent],
	)) as { rowCount?: number | null };
	if (result.rowCount)
		console.info(
			JSON.stringify({
				event: "queued_message.delivered",
				sessionId: input.sessionId,
				count: result.rowCount,
			}),
		);
}

/**
 * Whether a queued turn's row names only its own first item (`items->>'from'`)
 * and the chat holds the items: an object's turns, a box's and a computer's
 * (it reads its history through the same edge route, which refuses a row that
 * holds the whole transcript). Only the development in-process run keeps the
 * whole array.
 */
export function turnKeepsOwnItems(
	executor: string,
	runsLocally: boolean,
	configuredExecutor: string | undefined,
) {
	return (
		executor === "durable-object" ||
		executor === "device" ||
		(executor === "node" &&
			!runsLocally &&
			configuredExecutor === "durable-object")
	);
}

export function turnSettingsWithSuggestionWish(
	settings: ApiTurnSettings | undefined,
	executor: string = "device",
	env: Readonly<Record<string, string | undefined>> = process.env,
): ApiTurnSettings {
	const { suggest: _inherited, ...rest } = settings ?? {};
	const allowed = executor === "device" || cloudSuggestionsOn(env);
	return allowed && suggestionWanted() ? { ...rest, suggest: true } : rest;
}

export async function enqueueApiTurn(input: {
	sessionId: string;
	userId: string;
	connectionId: string | null;
	revision: string;
	modelId: string;
	routeId: string;
	messages: ModelMessage[];
	/** The chat's whole transcript after this send (replaces the stored one). */
	items: readonly SessionItem[];
	/**
	 * Instead: the items this send adds, appended in the database, so the
	 * send never reads the transcript (megabytes) nor overwrites a write
	 * that landed after it read.
	 */
	appendItems?: readonly SessionItem[];
	preparedTask?: boolean;
	idempotencyKey?: string;
	settings?: ApiTurnSettings;
	/** The user chose to continue this turn on a fallback route from the start. */
	failover?: TurnFailover;
	/**
	 * The settled turn this one continues unchanged (previousTurnHistory):
	 * `messages` are then only what follows its history, and the database
	 * prepends that history itself, so the send never reads it.
	 */
	base?: TurnBase;
}) {
	// Every turn is new work and waits for an exhausted usage window: one the
	// user (or a wake-up) starts, and a subagent's task too (its parent's own
	// turn still finishes, without starting more work past the limit).
	if (infrastructureAdmissionEnabled())
		await assertUsageWindowsOpen(input.userId);
	// The recovery point's messages go to private storage first, so neither
	// its row (megabytes per message otherwise) nor the chat's lock waits on it.
	const sentMessage = [...(input.appendItems ?? input.items)]
		.reverse()
		.find((item) => item.kind === "userMessage");
	// Continuing a settled turn, the point's messages are that turn's final
	// history, which its executor stored when it ended (turnMessagesObject).
	const messagesObject =
		input.messages.at(-1)?.role !== "user"
			? null
			: input.base
				? turnMessagesObject(input.userId, input.sessionId, input.base)
				: await storePointMessages({
						userId: input.userId,
						sessionId: input.sessionId,
						messageId: sentMessage?.id,
						messages: input.messages,
					});
	// Where the turn runs: its chat's Durable Object, or a turn runner box
	// (turn-executor.ts chooseTurnExecutor), decided before the chat is locked.
	const configuredExecutor = configuredTurnExecutor(
		process.env.YTIMESY_MODEL_EXECUTION_TARGET,
	);
	const boxUsers = boxTurnUsers(process.env.YTIMESY_BOX_TURN_USERS);
	// A local chat's turn runs on the user's own computer, with the model
	// login there (docs/local-execution.md): never in a box or an object.
	const local = isLocalRevision(input.revision);
	// Codex and Grok subscription turns run on a box too (the edge holds
	// their tokens, docs/turn-runner-boxes.md "Subscription routes"), and so
	// does every Claude Code turn, helpers and side chats included
	// (docs/turn-runner-boxes.md "Claude Code on a box"): a turn of any kind
	// is eligible unless boxTurnBlock says otherwise below.
	const claudeCode = isClaudeCodeRevision(input.revision);
	let eligibleForBox = !local;
	// Only read when the user may use boxes at all (flag off: no extra query,
	// the Durable Object path is exactly as before). A routing read that fails
	// keeps the turn in its object.
	if (
		eligibleForBox &&
		configuredExecutor === "durable-object" &&
		(boxUsers.has("*") || boxUsers.has(input.userId))
	) {
		const facts = await boxRoutingFacts(input.userId, input.sessionId).catch(
			() => null,
		);
		const evaluation = facts
			? Boolean(
					await evaluationRunForTask(input.userId, input.sessionId).catch(
						() => true,
					),
				)
			: true;
		// Lead mode fusion's sidekick work is not served to a box.
		const leadFusion = facts
			? await harnessVariantForUser(input.userId).then(
					(variant) => variant.lead === "fusion",
					() => true,
				)
			: true;
		eligibleForBox =
			!!facts &&
			boxTurnBlock({
				...facts,
				evaluation,
				leadFusion,
			}) === null;
	}
	// A chat whose model history already passes what a box may be sent stays in
	// its object (which holds it): the box would claim it, find it too long and
	// hand it back, two full reads of the row for nothing. `base.bytes` was
	// counted in the database when the base turn was read, so this costs no
	// query. A Claude Code turn is never held back by it: its box is sent a
	// bounded tail of the messages (readBoxTurnHistory).
	if (eligibleForBox && !historyFitsBox(input.base?.bytes, claudeCode))
		eligibleForBox = false;
	const chosenExecutor = chooseTurnExecutor({
		configured: configuredExecutor,
		userId: input.userId,
		boxUsers,
		eligible: eligibleForBox,
		boxAlive:
			boxUsers.size > 0 && eligibleForBox
				? await turnRunnerBoxAlive().catch(() => false)
				: false,
	});
	let turnId: string | undefined;
	let started: TurnAnalyticsSession | undefined;
	let executor: TurnExecutor = chosenExecutor;
	/** The device a local chat's turn is queued for. */
	let deviceId: string | null = null;
	// Development only: a Y² turn runs in this process (local-turn.ts).
	let runsLocally = false;
	// A connection that could not be had, or dropped, is tried again (250 ms,
	// 750 ms) when nothing was applied: it failed before `begin`, or the send
	// has an idempotency key, so a repeat finds a turn that did land
	// (`existing` below) instead of queueing a second one.
	for (let attempt = 1; ; attempt++) {
		let began = false;
		let held: PoolClient | undefined;
		try {
			const client = await database().connect();
			held = client;
			await client.query("begin");
			began = true;
			const subscription = subscriptionTurnSettings(input.revision);
			const claudeCode = isClaudeCodeRevision(input.revision);
			if ((subscription || claudeCode || local) && input.connectionId !== null)
				throw new Error("Subscription turns cannot use an API connection.");
			// Read with the gate below, so a send makes no extra round trip.
			const ownLogin = subscription || claudeCode || local;
			// One statement: the connection (or Codex sign-in) is share-locked,
			// the chat row locked for update, and a turn this send already queued
			// looked up, instead of three round trips.
			const gate = await client.query<{
				connected: boolean;
				found: boolean;
				turn_status: string | null;
				parent_session_id: string | null;
				task_state: string | null;
				task_access: string | null;
				project_id: string | null;
				existing: boolean;
				y_squared: boolean;
				execution_place: "cloud" | "device" | null;
				device_id: string | null;
				content_home: "account" | "device" | null;
				chat_role: string | null;
				parent_on_device: boolean;
				forked_here: boolean;
				device_reads: boolean | null;
			}>(
				`with connection as (${
					subscription
						? "select 1 from agent_account where user_id=$2 and provider='codex' and status='connected' and encrypted_codex_auth is not null for share"
						: claudeCode
							? "select 1 from claude_subscription where user_id=$2 and status in ('connected','limited') for share"
							: local
								? // The login is on the user's computer; the device is checked below.
									"select 1"
								: "select 1 from model_connection where id=$4 and user_id=$2 and revision=$5 for share"
				}),
			 chat as (select id,turn_status,parent_session_id,task_state,task_access,project_id,chat_role,archived_at,execution_place,device_id,content_home from agent_session where id=$1 and user_id=$2 for update)
			 select exists(select 1 from connection) as connected,chat.id is not null as found,
			 chat.execution_place,chat.device_id,chat.content_home,chat.chat_role,
			 exists(select 1 from agent_session pp where pp.id=chat.parent_session_id and pp.user_id=$2 and pp.execution_place='device') as parent_on_device,
			 exists(select 1 from agent_task_command_receipt fo where fo.parent_session_id=chat.id and fo.request_id='${FORK_ORIGIN_REQUEST_ID}') as forked_here,
			 (select d.remote_reads from local_device d where d.id=chat.device_id and d.user_id=$2 and d.revoked_at is null) as device_reads,
			 chat.turn_status,chat.parent_session_id,chat.task_state,chat.task_access,chat.project_id,
			 (chat.chat_role='y2' and chat.archived_at is null and exists(select 1 from project p where p.id=chat.project_id and p.user_id=$2 and p.y_enabled)) as y_squared,
			 ($3::text is not null and exists(select 1 from api_turn t where t.session_id=$1 and t.user_id=$2 and t.idempotency_key=$3::text)) as existing
			 from (select 1) one left join chat on true`,
				ownLogin
					? [input.sessionId, input.userId, input.idempotencyKey ?? null]
					: [
							input.sessionId,
							input.userId,
							input.idempotencyKey ?? null,
							input.connectionId,
							input.revision,
						],
			);
			const checked = gate.rows[0];
			if (!checked?.connected)
				throw new Error(
					"The model connection changed or is no longer available.",
				);
			if (checked.existing) {
				await deleteDeliveredQueuedMessages(client, input);
				await client.query("commit");
				client.release();
				return;
			}
			// A chat whose content stays on its computer (local-first phase 3) takes no
			// message through here: this path stores the message and the turn's
			// history on the server. Its computer starts its own turns.
			if (checked.found && checked.content_home === "device")
				throw new Error(DEVICE_CONTENT_HOME_REFUSAL);
			// A local chat runs only on its computer, and only local models run there.
			if (checked.found) {
				// A helper or side chat of a chat on a computer never runs in the
				// cloud: its brief and its reads are that chat's own content.
				if (checked.parent_on_device && checked.execution_place !== "device")
					throw new Error(HELPER_OF_LOCAL_CHAT_REFUSAL);
				const onComputer = localTurnExecutor({
					local,
					place: {
						executionPlace: checked.execution_place,
						deviceId: checked.device_id,
					},
				});
				if (onComputer) {
					executor = onComputer.executor;
					deviceId = onComputer.deviceId;
					// "Let my other devices start chats here" (remote-starts.ts):
					// refused here, with the chat row locked, before any turn exists.
					const facts = {
						deviceId: onComputer.deviceId,
						callerDeviceId: await callerDeviceId(input.userId),
						queuedDelivery: inQueuedDelivery(),
						// A follow-up into a chat that already lives on this computer
						// (the locked row): only NEW chats need the setting.
						existingChat: isExistingChatOnDevice(
							{
								found: Boolean(checked.found),
								executionPlace: checked.execution_place,
								chatDeviceId: checked.device_id,
								chatRole: checked.chat_role,
								parentSessionId: checked.parent_session_id,
								forkedHere: checked.forked_here,
							},
							onComputer.deviceId,
						),
					};
					// "Let my other devices use chats here" is off: no message from
					// them, into a chat that already lives there either.
					if (
						chatsClosedToCaller({ ...facts, remoteReads: checked.device_reads })
					)
						throw new Error(CHATS_CLOSED_REFUSAL);
					// The setting is read only when the other facts do not allow it.
					if (!remoteStartAllowed({ ...facts, remoteStarts: false })) {
						const target = await client.query<{ remote_starts: boolean }>(
							"select remote_starts from local_device where id=$1 and user_id=$2 and revoked_at is null",
							[onComputer.deviceId, input.userId],
						);
						if (target.rows[0] && !target.rows[0].remote_starts)
							throw new Error(REMOTE_STARTS_REFUSAL);
					}
				}
			}
			// Y² has no machine: its Claude Code turns need a Claude runner box.
			// Refuse before any turn row exists (the send paths check first; this
			// is the last gate).
			// Read by the gate statement above; the runner check is environment
			// only (claudeCodeYSquaredAvailable with a session id), so a normal
			// chat's send makes no query for it.
			if (
				claudeCode &&
				checked.found &&
				checked.y_squared &&
				!(await claudeCodeYSquaredAvailable(input.userId, input.sessionId))
			)
				throw new Error(Y_SQUARED_CLAUDE_CODE_REFUSAL);
			if (
				!checked.found ||
				(checked.turn_status === "running" &&
					!(
						input.preparedTask &&
						checked.parent_session_id &&
						checked.task_state === "working"
					))
			)
				throw new Error(TURN_ALREADY_RUNNING);
			// A helper's first turn, whose lead was stopped while starting it.
			if (input.preparedTask) {
				const lead = await client.query<{ stopped: boolean }>(
					stoppedLeadSql("$1"),
					[input.sessionId],
				);
				if (lead.rows[0]?.stopped) throw new Error(HELPER_LEAD_STOPPED);
			}
			if (input.base) {
				// The history it continues, unchanged since it was planned (share-locked
				// until commit); otherwise the caller plans the send again.
				const base = await client.query<{ count: number }>(
					`select api_turn_message_count(api_turn) as count from api_turn
				 where id=$1 and session_id=$2 and user_id=$3 and updated_at::text=$4 for share`,
					[
						input.base.turnId,
						input.sessionId,
						input.userId,
						input.base.version,
					],
				);
				if (base.rows[0]?.count !== input.base.count)
					throw new TurnBaseChanged();
			}
			await recordConversationPoint(client, {
				...input,
				messagesObject,
				messagesUnknown: Boolean(input.base),
			});
			// Development only: Y² (no machine) runs in this process (local-turn.ts).
			// A Y² placed on a computer is never taken into this process: its turn
			// stays queued for that computer.
			if (
				localTurnsEnabled() &&
				executor !== "device" &&
				checked.project_id &&
				(await isActiveYSquaredChat(input.userId, checked.project_id, {
					id: input.sessionId,
					parentSessionId: checked.parent_session_id,
				}))
			) {
				executor = "node";
				runsLocally = true;
			}
			// The last gate: a local model's turn is never queued for an object,
			// a box or this process, whatever chose them above.
			if (local && executor !== "device")
				throw new Error(
					"Models on your computer run only in chats on that computer.",
				);
			// A computer's own send names its turn (device-start-scope.ts): that
			// turn is created already running under the computer's lease.
			const deviceStart = currentDeviceStart();
			if (deviceStart && executor !== "device")
				throw new Error("A computer can start only its own chat's turn.");
			turnId = deviceStart?.turnId ?? randomUUID();
			started = {
				userId: input.userId,
				harness: subscription ? "codex" : "api",
				parentSessionId: checked.parent_session_id ?? null,
				taskAccess: checked.task_access ?? null,
				executor,
			};
			// The turn and the chat's running state in one statement.
			const append = input.appendItems !== undefined;
			const written = withComputerStart(
				append ? (input.appendItems ?? []) : input.items,
				deviceStart?.startedAt,
				input.idempotencyKey,
			);
			// Appending: the stored transcript plus this send's items (the row is
			// locked above); a turn row keeping whole items gets the same.
			const whole = append
				? `coalesce((select ${sessionItemsSql("a")} from agent_session a where a.id=$2),'[]'::jsonb)||$8::jsonb`
				: "$8";
			// Continuing a turn: its history (copied inside the database) and then
			// this send's messages.
			const messages = input.base
				? "(select api_turn_effective_messages(b) from api_turn b where b.id=$16::uuid)||$7::jsonb"
				: "$7";
			await client.query(
				`with queued as (insert into api_turn(id,session_id,user_id,connection_id,connection_revision,model_id,state,lease_id,heartbeat_at,messages,items,idempotency_key,executor,settings,failover,training_eligible,base_turn_id,base_version,base_count,device_id)
			 values($1,$2,$3,$4,$5,$6,case when $20::uuid is null then 'queued' else 'running' end,$20::uuid,case when $20::uuid is null then null else now() end,${messages},coalesce($15::jsonb,${whole}),$9,$10,$11,$12,${trainingEligibleAtTurnStart("$3", "$2")},$16::uuid,$17::text,$18::int,$19::uuid))
			 update agent_session set harness=$14,listed_model_id=$13,${append ? "" : "items=$8,"}turn_status='running',task_state=case when parent_session_id is null then task_state else 'working' end,
			 -- A stop ends the turn it was given in: kept, it ended every later one before its first step (production, 2026-12-28).
			 agent_budget=agent_budget-'stopAtStep',agent_fork=agent_fork-'reportedAt',updated_at=now() where id=$2 and user_id=$3`,
				[
					turnId,
					input.sessionId,
					input.userId,
					input.connectionId,
					input.revision,
					input.modelId,
					jsonbText(input.messages),
					jsonbText(written),
					input.idempotencyKey ?? null,
					executor,
					JSON.stringify(
						turnSettingsWithSuggestionWish(input.settings, executor),
					),
					input.failover ? JSON.stringify(input.failover) : null,
					input.routeId,
					subscription ? "codex" : "api",
					// A turn on a box keeps the same shape as an object's: the row names
					// the turn's first item and the chat holds the items, so a box is
					// sent and sends back only the turn's own (readBoxTurnHistory).
					// Only the development in-process run claims the whole array.
					turnKeepsOwnItems(executor, runsLocally, configuredExecutor)
						? newTurnItemsColumn(written)
						: null,
					input.base?.turnId ?? null,
					input.base?.version ?? null,
					input.base?.count ?? null,
					deviceId,
					deviceStart?.leaseId ?? null,
				],
			);
			// The send's message is a row after the chat's last item: nothing of the
			// chat is read or rewritten, whatever its length (the row lock is held).
			if (append && written.length)
				await client.query("select agent_session_append_rows($1,$2::jsonb)", [
					input.sessionId,
					jsonbText(written),
				]);
			await deleteDeliveredQueuedMessages(client, input);
			await client.query("commit");
			client.release();
			break;
		} catch (error) {
			await held?.query("rollback").catch(() => undefined);
			const repeat =
				attempt <= CONNECT_RETRY_DELAYS_MS.length &&
				(isConnectFailure(error) || isDroppedConnection(error)) &&
				(!began || input.idempotencyKey !== undefined);
			// A dead connection is destroyed, never pooled again.
			held?.release(repeat ? true : undefined);
			if (!repeat) throw error;
			logConnectionFailure(
				"send-transaction",
				error,
				attempt,
				poolStats(database()),
			);
			turnId = undefined;
			started = undefined;
			executor = chosenExecutor;
			deviceId = null;
			runsLocally = false;
			await new Promise((resolve) =>
				setTimeout(resolve, CONNECT_RETRY_DELAYS_MS[attempt - 1]),
			);
		}
	}
	if (turnId && started) {
		void captureTurnStarted(started, turnId, new Date());
		showAgents({
			userId: input.userId,
			parentSessionId: started.parentSessionId,
		});
	}
	// A turn queued for a computer: tell its standing connection to claim
	// (device-hub-notify.ts). No database read; a missed push is covered by the
	// computer's claim at its next connect and by its fallback poll.
	if (turnId && executor === "device" && deviceId) {
		const device = deviceId;
		const push = () => notifyDeviceHub(device, "turn").then(() => undefined);
		if (!startAfterResponse(push)) void push();
	}

	if (turnId && executor === "node" && runsLocally) {
		const { runQueuedLocalTurn } = await import("../jobs/local-turn");
		// Runs for the turn's length, past this request's response.
		void runQueuedLocalTurn(input.sessionId).catch((error) => {
			console.warn("The local turn failed.", {
				message: error instanceof Error ? error.message : "unknown",
			});
		});
		return;
	}
	if (executor === "durable-object") {
		// The turn is committed; waking its executor (an admission claim and the
		// chat's startTurn) need not hold the sender's response. A web request
		// sends it after responding; a lost wake is admitted by the next
		// minute's admission sweep, like before.
		const wake = async () => {
			// From the web Worker: claim here and start the chat's loop through
			// the executor binding (turn-start.ts); elsewhere, the admission job.
			try {
				if (await startQueuedTurnsDirectly()) return;
			} catch {
				console.warn("Direct turn start failed; dispatching admission.");
			}
			try {
				if (
					!(await dispatchBackgroundJob({
						id: randomUUID(),
						kind: "model-admission",
					}))
				)
					console.warn(
						"Cloudflare turn wake is unavailable; queued turn awaits recovery.",
					);
			} catch {
				console.warn(
					"Cloudflare turn wake deferred; queued turn awaits recovery.",
				);
			}
		};
		const traced = () =>
			withStepTrace({ wake: input.sessionId.slice(0, 8) }, wake);
		if (!startAfterResponse(traced)) {
			await traced();
			return;
		}
		// The chat's progress stream shows the sent message and the running
		// turn now, not when the executor's first step relays it (2-4 s later).
		// A failed relay keeps its durable receipt for the step to deliver.
		startAfterResponse(() => relayConversationDeliveriesOnce(input.sessionId));
	}
}

/**
 * A computer's own send keeps the start time the computer stamped on the
 * message (the computer owns its stamps), so both copies hold one value.
 */
function withComputerStart(
	items: readonly SessionItem[],
	startedAt: number | undefined,
	messageId: string | undefined,
): readonly SessionItem[] {
	if (startedAt === undefined || !messageId) return items;
	return items.map((item) =>
		item.kind === "userMessage" && item.id === messageId && item.timing
			? { ...item, timing: { ...item.timing, startedAt } }
			: item,
	);
}

/** The history changed between planning a send on it and queueing the send. */
export class TurnBaseChanged extends Error {
	constructor() {
		super("The conversation changed while this message was being sent.");
	}
}

/**
 * A settled turn whose saved history the next turn continues unchanged (the
 * same model and credentials, every tool call answered): its row version,
 * message count and size (JSON characters).
 */
export type TurnBase = {
	readonly turnId: string;
	readonly version: string;
	readonly count: number;
	readonly bytes: number;
};

/**
 * Whether a jsonb array of model messages has an assistant tool call (not
 * provider-executed) without a tool result: closeUnansweredToolCalls would
 * change it.
 */
const UNANSWERED_TOOL_CALL_SQL = (column: string) => `exists(
 (select p->>'toolCallId' from jsonb_array_elements(${column}) m,
   jsonb_array_elements(case when jsonb_typeof(m->'content')='array' then m->'content' else '[]'::jsonb end) p
  where m->>'role'='assistant' and p->>'type'='tool-call' and coalesce(p->>'providerExecuted','false')<>'true')
 except
 (select q->>'toolCallId' from jsonb_array_elements(${column}) r,
   jsonb_array_elements(case when jsonb_typeof(r->'content')='array' then r->'content' else '[]'::jsonb end) q
  where r->>'role'='tool' and q->>'type'='tool-result'))`;

/**
 * What the next turn continues from, as previousTurnMessages decides it,
 * without reading the history when it continues unchanged: then only the
 * settled turn's identity (`base`), and the database copies its history
 * into the new turn (enqueueApiTurn). Otherwise the history itself.
 */
export async function previousTurnHistory(
	userId: string,
	sessionId: string,
	modelId: string,
	revision: string,
): Promise<
	| { readonly base: TurnBase; readonly messages?: undefined }
	| { readonly messages: ModelMessage[]; readonly base?: undefined }
	| null
> {
	const [recovered, result] = await Promise.all([
		recoveredConversation(userId, sessionId),
		database().query<{
			id: string;
			state: ApiTurn["state"];
			model_id: string;
			connection_revision: string;
			failover: unknown;
			version: string;
			count: number;
			bytes: number;
			unanswered: boolean;
		}>(
			`select t.id,t.state,t.model_id,t.connection_revision,t.failover,t.updated_at::text as version,
			 case when jsonb_typeof(m.messages)='array' then jsonb_array_length(m.messages) else 0 end as count,
			 length(m.messages::text) as bytes,
			 case when jsonb_typeof(m.messages)='array' then ${UNANSWERED_TOOL_CALL_SQL("m.messages")} else true end as unanswered
			 from (select * from api_turn where user_id=$1 and session_id=$2 order by created_at desc limit 1) t
			 cross join lateral (select api_turn_effective_messages(t) as messages) m`,
			[userId, sessionId],
		),
	]);
	const previous = result.rows[0];
	if (
		recovered === null &&
		previous &&
		previous.state !== "queued" &&
		previous.state !== "running" &&
		previous.count > 0 &&
		!previous.unanswered &&
		sameTransport(
			{
				modelId: previous.model_id,
				connectionRevision: previous.connection_revision,
				failedOver: turnFailover(previous.failover) !== null,
			},
			{ modelId, connectionRevision: revision },
		)
	)
		return {
			base: {
				turnId: previous.id,
				version: previous.version,
				count: previous.count,
				bytes: Number(previous.bytes),
			},
		};
	if (recovered !== null)
		return {
			messages: continuedTurnHistory(
				{
					messages: recovered.messages,
					modelId: recovered.modelId,
					connectionRevision: recovered.revision,
					state: "completed",
					failedOver: false,
				},
				{ modelId, connectionRevision: revision },
			),
		};
	const messages = await previousTurnMessages(
		userId,
		sessionId,
		modelId,
		revision,
	);
	return messages ? { messages } : null;
}

/**
 * The structured history the next turn continues from: the restored point,
 * else the latest settled turn's saved messages however it ended. Null only
 * when nothing was saved (the caller rebuilds visible text instead).
 */
export async function previousTurnMessages(
	userId: string,
	sessionId: string,
	modelId: string,
	revision: string,
) {
	const next = { modelId, connectionRevision: revision };
	// Both reads at once; the latest turn is used only without a restored point.
	const [recovered, result] = await Promise.all([
		recoveredConversation(userId, sessionId),
		database().query<
			Pick<
				ApiTurn,
				"messages" | "model_id" | "connection_revision" | "state" | "failover"
			>
		>(
			"select api_turn_effective_messages(t) as messages,t.model_id,t.connection_revision,t.state,t.failover from (select * from api_turn where user_id=$1 and session_id=$2 order by created_at desc limit 1) t",
			[userId, sessionId],
		),
	]);
	if (recovered !== null)
		return continuedTurnHistory(
			{
				messages: recovered.messages,
				modelId: recovered.modelId,
				connectionRevision: recovered.revision,
				state: "completed",
				failedOver: false,
			},
			next,
		);
	const previous = result.rows[0];
	if (
		!previous ||
		previous.state === "queued" ||
		previous.state === "running" ||
		!Array.isArray(previous.messages) ||
		!previous.messages.length
	)
		return null;
	return continuedTurnHistory(
		{
			messages: previous.messages,
			modelId: previous.model_id,
			connectionRevision: previous.connection_revision,
			state: previous.state,
			// Its native items (encrypted reasoning, signatures) came from the fallback.
			failedOver: turnFailover(previous.failover) !== null,
		},
		next,
	);
}

/**
 * The chat DO loads its turn's history itself (once per turn), so admission for
 * it returns identities only rather than the whole conversation.
 */
const CLAIM_IDENTITY_COLUMNS =
	// executor and device_id: a computer's port calls (devicePlacement) check them.
	"id,session_id,user_id,connection_id,connection_revision,model_id,state,lease_id,settings,failover,executor,device_id,content_home,'[]'::jsonb as messages,'[]'::jsonb as items";

/**
 * What a turn runner box's claim returns: the turn's identity and its history
 * size, never the history. A claimed row's messages and items were megabytes
 * (a Y² chat's turn is up to 8 MB), read in full on every claim and again by
 * the chat's object when the box handed the turn over (Supabase egress, about
 * 25 GB a day on 2026-11-23/24). The box loads its history with its own
 * request (boxTurnHistory: the turn's own items and its messages, a Claude
 * Code turn's last ones) and only when the turn is small enough to run there:
 * `history_bytes` counts the model messages of a turn that is not Claude Code
 * (never the chat's items, never a Claude Code turn's), `items_from` names the
 * turn's first item and `items_whole` marks a row that still holds the whole
 * transcript as an array (the claim hands that one to the chat's object).
 */
const BOX_CLAIM_COLUMNS = `id,session_id,user_id,connection_id,connection_revision,model_id,state,lease_id,settings,failover,run_attempts,updated_at,content_home,'[]'::jsonb as messages,'[]'::jsonb as items,items->>'from' as items_from,jsonb_typeof(items)='array' as items_whole,
 case when starts_with(connection_revision,'${CLAUDE_CODE_REVISION_PREFIX}') then 0 else octet_length(api_turn_effective_messages(api_turn)::text) end as history_bytes,(extract(epoch from now()-created_at)*1000)::int as queue_wait_ms`;

export async function claimApiTurn(
	perUserLimit = 2,
	fleetLimit = modelConcurrencyLimits().fleet,
	executor: TurnExecutor = "node",
	sessionId?: string,
	/** Users whose turns stay queued this pass (compute budget); ids that are not plain are ignored. */
	excludedUserIds: readonly string[] = [],
	/** "box": the turn runner boxes' claim, which returns no history (BOX_CLAIM_COLUMNS). */
	shape: "full" | "box" = "full",
): Promise<ApiTurn | null> {
	if (
		!Number.isInteger(perUserLimit) ||
		perUserLimit < 1 ||
		perUserLimit > 64 ||
		!Number.isInteger(fleetLimit) ||
		fleetLimit < 1 ||
		fleetLimit > 10_000
	)
		throw new Error("Turn admission limits must be positive bounded integers.");
	if (executor !== "node" && executor !== "durable-object")
		throw new Error("Unknown turn executor.");
	if (shape !== "full" && shape !== "box")
		throw new Error("Unknown claim shape.");
	if (sessionId !== undefined && !UUID.test(sessionId))
		throw new Error("Invalid chat id.");
	const lease = randomUUID();
	const excluded = excludedUserIds.filter((id) =>
		/^[A-Za-z0-9_-]{1,256}$/.test(id),
	);
	// One round trip: the whole transaction goes as one simple-protocol batch,
	// so its values are validated literals above (no parameters). Poolers may
	// ignore startup settings, so the bounds are set inside the transaction,
	// covering a worker that disappears after claiming but before committing.
	// The admission lock (serialized across workers; model/tool work never
	// holds it) is taken first and held until the commit; without it the
	// queued turn is never read or locked, so another worker's claim order
	// is unchanged.
	// A forked chat's turn waits queued until its VM copy is bound
	// (conversation-fork.ts journal).
	const batch = `begin;
set local idle_in_transaction_session_timeout = '30s';
set local statement_timeout = '20s';
with admission as (select pg_try_advisory_xact_lock(${ADVISORY_LOCKS.admissionClaim}) as acquired)
 update api_turn set state='running',lease_id='${lease}',heartbeat_at=now(),updated_at=now(),executor='${executor}'
 where id=(select q.id from api_turn q where (select acquired from admission)
 and q.state='queued' and q.executor='${executor}' and not q.cancel_requested
 ${sessionId ? `and q.session_id='${sessionId}'::uuid` : ""}
 ${excluded.length ? `and q.user_id not in (${excluded.map((id) => `'${id}'`).join(",")})` : ""}
 and not exists(select 1 from agent_task_command_receipt f where f.parent_session_id=q.session_id and f.request_id='${CONVERSATION_FORK_REQUEST_ID}')
 and (select count(*) from api_turn r where r.user_id=q.user_id and r.state='running')<${perUserLimit}
 and (select count(*) from api_turn r where r.state='running')<${fleetLimit}
 order by q.created_at for update skip locked limit 1)
 returning ${executor === "durable-object" ? CLAIM_IDENTITY_COLUMNS : shape === "box" ? BOX_CLAIM_COLUMNS : "*"}${executor === "durable-object" || shape === "box" ? "" : ",api_turn_effective_messages(api_turn) as messages_effective"};
commit;`;
	const client = await database().connect();
	let discardConnection = false;
	try {
		type Result = { fields?: readonly unknown[]; rows: ApiTurn[] };
		const results = (await client.query(batch)) as unknown as Result[] | Result;
		// The only statement with a result shape is the claim (its returning).
		const claimed = (Array.isArray(results) ? results : [results]).find(
			(result) => result.fields?.length,
		);
		const row = claimed?.rows[0] as
			| (ApiTurn & { messages_effective?: ModelMessage[] })
			| undefined;
		if (!row) return null;
		const { messages_effective: effective, ...turn } = row;
		return effective ? { ...turn, messages: effective } : turn;
	} catch (error) {
		// A failed statement leaves the batch's transaction aborted on this
		// connection; it is rolled back, or the connection is discarded.
		try {
			await client.query("rollback");
		} catch {
			discardConnection = true;
		}
		throw error;
	} finally {
		client.release(discardConnection);
	}
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * SQL: the turn aliased `alias` has passed its eval runner's hard deadline
 * (saveTurnDeadline). Past it the turn is cancelled on the edge as if its
 * owner pressed Stop, so a detached run ends on time without its runner.
 */
export const turnPastDeadlineSql = (alias: string) =>
	`exists(select 1 from agent_task_command_receipt d where d.parent_session_id=${alias}.session_id
	 and d.request_id='${TURN_DEADLINE_REQUEST_ID}' and d.status='done'
	 and (d.response->>'deadlineAt')::double precision <= extract(epoch from now())*1000)`;

/**
 * SQL: the turn's lease is fresh, renewed within its window. A chat
 * object's Claude Code turn may park between steps and renew only every
 * CLAUDE_PARKED_RENEW_MS (claude-parked-turn.ts), so its window is
 * CLAUDE_TURN_LEASE_SECONDS, still inside the three minutes after which
 * expireApiTurnLeases fails it; every other turn's (box turns, API and
 * Codex turns) stays 45 seconds. `alias` names the turn row where the
 * statement aliases it.
 */
export function apiTurnLeaseFreshSql(alias?: string) {
	const c = alias ? `${alias}.` : "";
	return `${c}heartbeat_at>=now()-case when ${c}executor='durable-object' and ${c}connection_id is null
	 and starts_with(${c}connection_revision,'${CLAUDE_CODE_REVISION_PREFIX}')
	 then interval '${CLAUDE_TURN_LEASE_SECONDS} seconds' else interval '45 seconds' end`;
}

/**
 * Renews the turn's lease ($1 id, $2 lease) unless it is cancelled or stale;
 * a turn past its runner deadline is cancelled in the same statement, so
 * the renewal fails and the turn settles as a clean stop. Returns the row
 * with whether the chat's peer inbox holds anything (and a sent message).
 */
const INBOX_FLAGS = `exists(select 1 from agent_peer_inbox q where q.recipient_id=api_turn.session_id and not q.accepted) as inbox_pending,
		 exists(select 1 from agent_peer_inbox q where q.recipient_id=api_turn.session_id and not q.accepted and q.queued_send->>'released'='true') as sent_pending`;
const RENEW_TURN_LEASE_SQL = `with expired as (update api_turn t set cancel_requested=true where t.id=$1 and t.lease_id=$2 and t.state='running'
		 and not t.cancel_requested and ${turnPastDeadlineSql("t")} returning t.id)
		 update api_turn set heartbeat_at=now() where id=$1 and lease_id=$2 and state='running' and not cancel_requested
		 and ${apiTurnLeaseFreshSql()} and not exists(select 1 from expired)
		 returning id,session_id,${INBOX_FLAGS}`;

/**
 * The renewal's read-only form: the same checks (this lease, running, not
 * cancelled, fresh, not past its deadline) and the same inbox flags, with no
 * write. The heartbeat runs every second so a Stop, the deadline and a sent
 * queued message are noticed within a second; the write that keeps the lease
 * alive is needed only every LEASE_WRITE_EVERY_MS (the lease holds 45 s).
 */
const CHECK_TURN_LEASE_SQL = `select id,session_id,${INBOX_FLAGS} from api_turn
		 where id=$1 and lease_id=$2 and state='running' and not cancel_requested
		 and ${apiTurnLeaseFreshSql()} and not ${turnPastDeadlineSql("api_turn")}`;

/**
 * How long a turn's lease may go without a write: a ninth of the 45 s window,
 * so several consecutive failed writes still leave the lease alive, and the
 * heartbeat's own failure grace (20 s) stops the turn before the lease lapses.
 * A failed or refused write is not recorded, so the next tick writes again.
 */
export const LEASE_WRITE_EVERY_MS = 5_000;
const leaseWrites = new Map<string, number>();
const leaseKey = (turn: { id: string; lease_id?: string | null }) =>
	`${turn.id}:${turn.lease_id}`;
/** A write that set the turn's heartbeat_at (the renewal, a progress write or a checkpoint) counts as a renewal. */
function noteLeaseWrite(
	turn: { id: string; lease_id?: string | null },
	at: number,
) {
	leaseWrites.set(leaseKey(turn), at);
	if (leaseWrites.size > 2_000)
		for (const [key, seen] of leaseWrites)
			if (at - seen > 60_000) leaseWrites.delete(key);
}
/** The turn is settled or its lease gone: the next renewal (if any) writes. */
export function forgetLeaseWrite(turn: {
	id: string;
	lease_id?: string | null;
}) {
	leaseWrites.delete(leaseKey(turn));
}
type RenewedTurnLease = {
	session_id: string;
	inbox_pending: boolean;
	sent_pending: boolean;
};

/**
 * The renewal of a parked Claude Code turn, which runs no step
 * (claude-parked-turn.ts): "renewed", "inbox" when renewed but the chat's
 * peer inbox holds something a step should see, or "lost" (cancelled, past
 * its deadline, stale or no longer this lease's), when a step should run
 * and settle it.
 */
export async function renewParkedClaudeTurn(
	turnId: string,
	leaseId: string,
): Promise<"renewed" | "inbox" | "lost"> {
	const startedAt = Date.now();
	const row = (
		await retryDroppedConnection(() =>
			database().query<RenewedTurnLease>(RENEW_TURN_LEASE_SQL, [
				turnId,
				leaseId,
			]),
		)
	).rows?.[0];
	if (!row) return "lost";
	observePeerInbox(
		row.session_id,
		startedAt,
		row.inbox_pending,
		row.sent_pending,
	);
	return row.inbox_pending || row.sent_pending ? "inbox" : "renewed";
}

export async function renewApiTurn(turn: ApiTurn): Promise<boolean> {
	// Only the idempotent, identity-fenced heartbeat may retry a disconnected socket.
	// Cancellation, stale leases, pool saturation and SQL errors remain terminal.
	// A turn past its runner deadline is cancelled in the same statement, so
	// the heartbeat fails and the turn settles as a clean stop.
	const result = await Effect.runPromise(
		Effect.tryPromise({
			try: async () => {
				const startedAt = Date.now();
				const lastWrite = leaseWrites.get(leaseKey(turn));
				// The inbox flag rides the heartbeat so steps can skip reading an empty inbox.
				let renewed: { rows?: RenewedTurnLease[]; rowCount?: number | null } = {
					rows: [],
					rowCount: 0,
				};
				if (
					lastWrite !== undefined &&
					startedAt - lastWrite < LEASE_WRITE_EVERY_MS
				)
					renewed = await database().query<RenewedTurnLease>(
						CHECK_TURN_LEASE_SQL,
						[turn.id, turn.lease_id],
					);
				// No row from the read: the write form decides (it also cancels a
				// turn past its deadline), so a refusal is exactly as before.
				if (!renewed.rows?.length && !renewed.rowCount) {
					renewed = await database().query<RenewedTurnLease>(
						RENEW_TURN_LEASE_SQL,
						[turn.id, turn.lease_id],
					);
					if (renewed.rowCount || renewed.rows?.length)
						noteLeaseWrite(turn, startedAt);
					else forgetLeaseWrite(turn);
				}
				const row = renewed.rows?.[0];
				if (row && turn.session_id)
					observePeerInbox(
						turn.session_id,
						startedAt,
						row.inbox_pending,
						row.sent_pending,
					);
				return renewed;
			},
			catch: (error) => error,
		}).pipe(
			Effect.retry({
				schedule: Schedule.spaced("250 millis"),
				times: 1,
				while: (error) =>
					typeof error === "object" &&
					error !== null &&
					(isDroppedConnection(error) ||
						("code" in error &&
							["ECONNRESET", "EPIPE", "08006"].includes(String(error.code)))),
			}),
			Effect.result,
		),
	);
	if (result._tag === "Failure") throw result.failure;
	return Boolean(result.success.rowCount || result.success.rows?.length);
}

/**
 * A turn in the row shape (its row names its first item, and no earlier item
 * changed in memory) writes only its own items, as rows after the chat's
 * earlier ones: the statements below lock the chat row, stamp the next
 * revision on the rows they write and set it on the chat, so the cost does not
 * depend on the chat's length. A legacy turn (whole array in its row) or one
 * that changed an earlier item sends the whole chat and rewrites the array.
 */
const rowsFrom = (write: ItemsWrite) =>
	!write.rewroteHistory && write.extra.length === 1 ? write.extra[0] : null;

/**
 * The chat row's `set` after a write of a turn's rows (the `locked` and
 * `written` CTEs): the next revision, the array's length (so no write reads
 * the array), and items_base lowered to the turn's first position when an
 * earlier whole-array write left the array holding the turn's items.
 */
const ROWS_BUMP =
	"items_rev=locked.rev,items_len=locked.len,items_base=case when written.base<coalesce(s.items_base,locked.len) then written.base else s.items_base end";

/**
 * The CTEs that write a turn's items as rows. `saved` (the fenced turn update)
 * must come first and return `session_id`; `locked` takes the chat's row lock
 * and the next revision and `written` writes the rows; the statement then
 * stamps them with ROWS_BUMP. `from` and `items` are parameter placeholders.
 */
const turnRowsCtes = (from: string, items: string, afterMessages = false) =>
	`locked as (select s.id,s.items_rev+1 as rev,coalesce(s.items_len,jsonb_array_length(s.items)) as len from agent_session s where s.id in(select session_id from saved)${afterMessages ? " and exists(select 1 from msgs)" : ""} for update of s),
	 written as (select agent_session_write_turn_rows(locked.id,${from},${items}::jsonb,locked.rev) as base from locked)`;

/** `failover`, when given, moves the rest of the turn to its route (or records its same-route retries) in the same write. */
export async function checkpointApiTurn(
	turn: ApiTurn,
	messages: ModelMessage[],
	items: readonly SessionItem[],
	failover?: TurnFailoverColumn,
	/** The first `messagesFrom` saved messages stay as they are and `messages` replaces the rest (a box that was sent only the tail). */
	messagesFrom = 0,
) {
	// A viewed attachment's pixels are never persisted: a later step or turn reads a note.
	messages = withoutViewedImages(messages);
	// $5 is the failover, so the first item's id is $6.
	const write = planItemsWrite(turn, items, 4, "agent_session.items", 6);
	const from = rowsFrom(write);
	const plan = planMessagesWrite(turn, messages, messagesFrom);
	// $5 is the failover and the items' first id is $6 (rows path only), so the count is next.
	const hintParam = `$${6 + write.extra.length}`;
	const sql = messagesSql(plan, "$3", hintParam);
	const savedTurn = `update api_turn set ${sql.set},base_turn_id=null,base_version=null,base_count=null,items=${write.apiTurn},failover=coalesce($5::jsonb,failover),updated_at=now(),heartbeat_at=now()
		 where id=$1 and lease_id=$2 and state='running' and not cancel_requested
		 ${sql.guard}
		 and ${apiTurnLeaseFreshSql()} returning id,session_id,updated_at`;
	const wroteAt = Date.now();
	const result = await retryDroppedConnection(() =>
		database().query<{ version: string; previous: string; items_rev: string }>(
			from !== null
				? `with ${sql.diff},saved as (${savedTurn}),
		 ${sql.rows},
		 ${turnRowsCtes("$6", "$4", true)},
		 bumped as (update agent_session s set ${ROWS_BUMP},updated_at=now() from locked,written where s.id=locked.id returning s.items_rev)
		 select (select updated_at::text from saved) as version,${PREVIOUS_VERSION},bumped.items_rev::text as items_rev from bumped`
				: `with ${sql.diff},saved as (${savedTurn}),
		 ${sql.rows}
		 update agent_session set items=${write.session},updated_at=now() where id in(select session_id from saved) and exists(select 1 from msgs)
		 returning (select updated_at::text from saved) as version,${PREVIOUS_VERSION},items_rev::text as items_rev`,
			[
				turn.id,
				turn.lease_id,
				plan.text,
				write.itemsText,
				failover ? JSON.stringify(failover) : null,
				...write.extra,
				...(plan.hint !== null ? [plan.hint] : []),
			],
		),
	);
	if (result.rows[0]) {
		noteLeaseWrite(turn, wroteAt);
		if (plan.known) savedMessages.set(turn, plan.known);
		else savedMessages.delete(turn);
	}
	if (!result.rows[0]) throw new Error("API turn lease was lost.");
	rebaseAfterWrite(turn, items, write);
	mirrorTurnHistory(
		turn.id,
		result.rows[0].version,
		{ messages, items },
		result.rows[0].previous,
		result.rows[0].items_rev,
	);
	await wakeConversationProgress();
}

/**
 * What a turn already saved of its model history, as one JSON text per
 * message, kept by the process that writes it. A checkpoint then tells the
 * database how many leading messages are already saved (the step's new ones
 * are the rows it writes); a process that does not know (a new or resumed
 * turn) lets the database find the first difference itself, once.
 */
const savedMessages = new WeakMap<object, string[]>();

type MessagesWrite = {
	/** Parameter text: the whole list, or (offset above 0) the messages from `offset` on, as a JSON array. */
	text: string;
	/** Message number of the text's first message (a box that was sent only the last messages writes back only those). */
	offset: number;
	/** How many leading messages are saved already, when known; null: the database compares. */
	hint: number | null;
	/** What the process will know to be saved once this write lands (whole lists only). */
	known: string[] | null;
};

/**
 * The model-history write of a checkpoint or finalize. `messages` replaces
 * everything from message number `from` on (a box that was sent only the last
 * messages of a long chat, a Claude Code turn's prompt needs no more, writes
 * back only those: the earlier ones stay, so the next turn that continues from
 * them still has the whole history); `from` is 0 when `messages` is the whole
 * list. The saved messages are not rewritten: the row's messages_cut says where
 * the rows (api_turn_message) take over from its array (20261130100000_*).
 */
export function planMessagesWrite(
	turn: object,
	messages: readonly ModelMessage[],
	from: number,
): MessagesWrite {
	if (!Number.isSafeInteger(from) || from < 0)
		throw new Error("Invalid message offset.");
	const texts = messages.map((message) => jsonbText(message));
	const listFrom = (offset: number) => `[${texts.slice(offset).join(",")}]`;
	if (from > 0)
		return { text: listFrom(0), offset: from, hint: from, known: null };
	const saved = savedMessages.get(turn);
	if (!saved) return { text: listFrom(0), offset: 0, hint: null, known: texts };
	let skip = 0;
	while (
		skip < saved.length &&
		skip < texts.length &&
		saved[skip] === texts[skip]
	)
		skip++;
	// Only the messages after the saved ones go to the database.
	return { text: listFrom(skip), offset: skip, hint: skip, known: texts };
}

/**
 * The statement parts of a planned messages write after the fenced turn
 * update: `diff` (the first position that changes), the turn's `set`, its
 * `where` guard (a write past the saved messages is refused) and the CTE that
 * writes the rows (it needs `saved` to return `id`). `param` is the text's
 * placeholder and `hintParam` the placeholder of the known count.
 */
function messagesSql(plan: MessagesWrite, param: string, hintParam: string) {
	const d = "(select d from diff)";
	const position =
		plan.hint !== null
			? `${hintParam}::int`
			: `api_turn_first_difference(t,${param}::jsonb)`;
	const cut = `least(coalesce(messages_cut,jsonb_array_length(messages)),${d})`;
	return {
		diff: `diff as (select ${position} as d from api_turn t where t.id=$1)`,
		set:
			plan.offset > 0
				? `messages_cut=${cut}`
				: `messages=case when ${d}=0 then ${param}::jsonb else messages end,messages_cut=case when ${d}=0 then null else ${cut} end`,
		guard:
			plan.hint !== null ? `and api_turn_message_count(api_turn)>=${d}` : "",
		rows: `msgs as (select api_turn_write_messages(saved.id,${d},${param}::jsonb,${plan.offset}) from saved)`,
	};
}

/**
 * The turn row's version just before the write (the statement's snapshot
 * does not see its own update): the local history copy may move to the new
 * version only from this one, so a write by anyone else in between is not
 * folded into it unseen.
 */
const PREVIOUS_VERSION =
	"(select updated_at::text from api_turn where id=$1) as previous";

/** Stream checkpoints avoid rewriting the model history on every text delta. */
export async function publishApiTurnProgress(
	turn: ApiTurn,
	items: readonly SessionItem[],
) {
	const write = planItemsWrite(turn, items, 3, "agent_session.items");
	// The turn's own items replace the chat's rows from its first item on; the
	// chat's big items array is not rewritten (it was 98% of the database's WAL).
	const from = rowsFrom(write);
	// The write also renews the lease (same fenced row, same statement): the
	// heartbeat then needs no write of its own while progress is flowing.
	const savedTurn = `update api_turn set items=${write.apiTurn},updated_at=now(),heartbeat_at=now()
	 where id=$1 and lease_id=$2 and state='running' and not cancel_requested
	 and ${apiTurnLeaseFreshSql()} returning session_id,updated_at`;
	const wroteAt = Date.now();
	const result = await retryDroppedConnection(() =>
		database().query<{ version: string; previous: string; items_rev: string }>(
			from !== null
				? `with saved as (${savedTurn}),
	 ${turnRowsCtes("$4", "$3")},
	 bumped as (update agent_session s set ${ROWS_BUMP},updated_at=now() from locked,written where s.id=locked.id returning s.items_rev)
	 select (select updated_at::text from saved) as version,${PREVIOUS_VERSION},bumped.items_rev::text as items_rev from bumped`
				: `with saved as (${savedTurn})
	 update agent_session set items=${write.session},updated_at=now() where id in(select session_id from saved)
	 returning (select updated_at::text from saved) as version,${PREVIOUS_VERSION},items_rev::text as items_rev`,
			[turn.id, turn.lease_id, write.itemsText, ...write.extra],
		),
	);
	if (result.rows[0]) {
		noteLeaseWrite(turn, wroteAt);
		rebaseAfterWrite(turn, items, write);
		mirrorTurnHistory(
			turn.id,
			result.rows[0].version,
			{ items },
			result.rows[0].previous,
			result.rows[0].items_rev,
		);
	} else {
		const cancelled = await database().query(
			"select 1 from api_turn where id=$1 and lease_id=$2 and user_id=$3 and cancel_requested",
			[turn.id, turn.lease_id, turn.user_id],
		);
		if (cancelled.rows.length) throw new ApiTurnCancelled();
		throw new Error("API turn lease was lost.");
	}
	await wakeConversationProgress();
	return write.bytes;
}

/** Whichever watcher noticed first, a stop the user asked for is a clean stop. */
export async function apiTurnCancelRequested(turn: ApiTurn) {
	const result = await database().query(
		"select 1 from api_turn where id=$1 and lease_id=$2 and user_id=$3 and cancel_requested",
		[turn.id, turn.lease_id, turn.user_id],
	);
	return result.rows.length > 0;
}

export async function finishApiTurn(
	turn: ApiTurn,
	state: "completed" | "failed" | "cancelled",
	items: readonly SessionItem[],
) {
	return (await finalizeApiTurn(turn, state, items)) !== null;
}

/**
 * Return the effective state so a stop racing with completion still stops owned commands.
 * `messages`, when given, replaces the saved model history in the same fenced
 * write: a stop or failure mid-step keeps the step's started tool calls, which
 * checkpoints (refused once a stop is requested) could not save.
 */
export async function finalizeApiTurn(
	turn: ApiTurn,
	state: "completed" | "failed" | "cancelled",
	settled: readonly SessionItem[],
	messages?: readonly ModelMessage[],
	/** As for checkpointApiTurn: `messages` replaces the saved ones from this message number on. */
	messagesFrom = 0,
) {
	if (messages) messages = withoutViewedImages(messages);
	// Its messages record when it ended (turn-end.ts).
	const items = settledTurnItems(settled, Date.now());
	// $5 is the messages, so the first item's id is $6.
	const write = planItemsWrite(turn, items, 4, "s.items", 6);
	const from = rowsFrom(write);
	const plan = messages
		? planMessagesWrite(turn, messages, messagesFrom)
		: null;
	// $5 is the messages and the items' first id is $6 (rows path only), so the count is next.
	const sql = plan
		? messagesSql(plan, "$5", `$${6 + write.extra.length}`)
		: null;
	const settleChat = `turn_status=case when saved.state='cancelled' then 'idle' else saved.state end,
		 task_state=case when parent_session_id is null then task_state when saved.state='completed' then 'done' when saved.state='failed' then 'failed' else 'idle' end,
		 updated_at=now()`;
	const result = await database().query<
		{ state: "completed" | "failed" | "cancelled" } & SettledTurnRow & {
				version: string;
				previous: string;
				items_rev: string;
			}
	>(
		`with ${sql ? `${sql.diff},` : ""}saved as (update api_turn set state=case when cancel_requested then 'cancelled' else $3 end,items=${write.apiTurn},${sql ? `${sql.set},` : ""}
		 base_turn_id=case when $5::jsonb is null then base_turn_id end,updated_at=now()
		 where id=$1 and lease_id=$2 and state='running' ${sql?.guard ?? ""} and ${apiTurnLeaseFreshSql()} returning id,session_id,state,created_at,updated_at,executor)${
				sql ? `,\n\t\t ${sql.rows}` : ""
}${from !== null ? `,\n\t\t ${turnRowsCtes("$6", "$4", Boolean(sql))}` : ""}
		 update agent_session s set ${
				from !== null ? `${ROWS_BUMP},` : `items=${write.session},`
}${settleChat}
		 from saved${from !== null ? ",locked,written" : ""} where s.id=saved.session_id${
				from !== null ? " and s.id=locked.id" : ""
}${from === null && sql ? " and exists(select 1 from msgs)" : ""} returning ${SETTLED_TURN_COLUMNS},
		 saved.updated_at::text as version,${PREVIOUS_VERSION},s.items_rev::text as items_rev`,
		[
			turn.id,
			turn.lease_id,
			state,
			write.itemsText,
			plan ? plan.text : null,
			...write.extra,
			...(plan && plan.hint !== null ? [plan.hint] : []),
		],
	);
	if (result.rows[0] && plan) {
		if (plan.known) savedMessages.set(turn, plan.known);
		else savedMessages.delete(turn);
	}
	captureSettledTurns(result.rows);
	forgetLeaseWrite(turn);
	const settledRow = result.rows[0];
	if (settledRow) {
		// The chat's copy follows the last write too: the next turn continues
		// from exactly this history (previousTurnHistory) and reads only what
		// follows it when the copy is this version.
		mirrorTurnHistory(
			turn.id,
			settledRow.version,
			messages ? { messages: [...messages], items } : { items },
			settledRow.previous,
			settledRow.items_rev,
			true,
		);
		// Bookkeeping: never fails the settled turn (recordTurnUsage catches).
		await recordTurnUsage(turn.id, turn.model_id, turnUsageFact(items));
		// Helpers it opened after Stop had looked for them.
		if (settledRow.state === "cancelled")
			await restUnstartedHelpers(turn.user_id, [turn.session_id]).catch(
				() => {},
			);
		await wakeConversationProgress();
	}
	return settledRow?.state ?? null;
}

/** `source` (a jsonb array expression) with the element whose id is $2 replaced by $3 (removed when $3 is null). */
const replacedItem = (
	source: string,
) => `(select coalesce(jsonb_agg(case when e->>'id'=$2 then $3::jsonb else e end order by o)
 filter (where e->>'id'<>$2 or $3::jsonb is not null),'[]'::jsonb) from jsonb_array_elements(${source}) with ordinality x(e,o))`;
const hasItem = (source: string) =>
	`jsonb_typeof(${source})='array' and ${source} @> jsonb_build_array(jsonb_build_object('id',$2::text))`;

/**
 * Runs a rewrite of one settled item. No row means the chat lacks the item,
 * or a send reached the chat first (sessionUnchangedSql): only then again.
 */
async function rewriteSettledItem(
	turn: Pick<ApiTurn, "session_id" | "user_id">,
	itemId: string,
	statement: string,
	values: unknown[],
) {
	for (let attempt = 0; attempt < SESSION_REWRITE_ATTEMPTS; attempt++) {
		if ((await database().query<{ id: string }>(statement, values)).rows[0])
			return true;
		const held = await database().query(
			"select 1 from agent_session_item i join agent_session s on s.id=i.session_id where s.id=$1 and s.user_id=$2 and i.item_id=$3 limit 1",
			[turn.session_id, turn.user_id, itemId],
		);
		if (!held.rows[0]) return false;
	}
	throw new Error("The chat kept changing; its finished item was not updated.");
}

/**
 * Replaces one item of a turn already marked done (with null, removes it):
 * in the turn's row, the chat, and any turn of the chat queued or started
 * since, which copied the chat's items. Element by element, so a message
 * sent meanwhile stays. The chat's open progress stream gets the change.
 * False when the chat no longer holds the item.
 */
export async function replaceSettledTurnItem(
	turn: Pick<ApiTurn, "id" | "session_id" | "user_id">,
	itemId: string,
	item: SessionItem | null,
) {
	const saved = await rewriteSettledItem(
		turn,
		itemId,
		`with turns as (update api_turn set items=case when jsonb_typeof(items)='array' then ${replacedItem("items")} else items end,updated_at=now()
		 where session_id=$4 and user_id=$5 and (id=$1 or state in ('queued','running')) and (${hasItem("items")} or (jsonb_typeof(items)='object' and state in ('queued','running'))) returning id)
		 update agent_session set items=${replacedItem(sessionItemsSql())},updated_at=now()
		 where id=$4 and user_id=$5 and ${sessionUnchangedSql()} and ${hasItem(sessionItemsSql())} returning id`,
		[
			turn.id,
			itemId,
			item ? jsonbText(item) : null,
			turn.session_id,
			turn.user_id,
		],
	);
	if (!saved) return false;
	await wakeConversationProgress();
	return true;
}

/** `source` with the fields of $3 merged into the element whose id is $2. */
const patchedItem = (source: string) =>
	`(select coalesce(jsonb_agg(case when e->>'id'=$2 then e || $3::jsonb else e end order by o),'[]'::jsonb) from jsonb_array_elements(${source}) with ordinality x(e,o))`;

/**
 * As replaceSettledTurnItem, merging fields into the item instead: what the
 * turn's write added to it (its timing) stays.
 */
export async function patchSettledTurnItem(
	turn: Pick<ApiTurn, "id" | "session_id" | "user_id">,
	itemId: string,
	patch: Readonly<Record<string, unknown>>,
) {
	const saved = await rewriteSettledItem(
		turn,
		itemId,
		`with turns as (update api_turn set items=case when jsonb_typeof(items)='array' then ${patchedItem("items")} else items end,updated_at=now()
		 where session_id=$4 and user_id=$5 and (id=$1 or state in ('queued','running')) and (${hasItem("items")} or (jsonb_typeof(items)='object' and state in ('queued','running'))) returning id)
		 update agent_session set items=${patchedItem(sessionItemsSql())},updated_at=now()
		 where id=$4 and user_id=$5 and ${sessionUnchangedSql()} and ${hasItem(sessionItemsSql())} returning id`,
		[turn.id, itemId, jsonbText(patch), turn.session_id, turn.user_id],
	);
	if (!saved) return false;
	await wakeConversationProgress();
	return true;
}

export async function cancelApiTurn(userId: string, sessionId: string) {
	const result = await database().query<
		{ id: string; lease_id: string | null } & Partial<SettledTurnRow>
	>(
		`with cancelled as (update api_turn set cancel_requested=true,state=case when state='queued' then 'cancelled' else state end
		 where user_id=$1 and session_id=$2 and state in ('queued','running') returning id,lease_id,session_id,state,created_at,executor),
		 updated as (update agent_session s set turn_status='idle',task_state=case when parent_session_id is null then task_state else 'idle' end,updated_at=now() from cancelled c where s.id=c.session_id and c.state='cancelled'
		  returning ${SETTLED_TURN_COLUMNS.replaceAll("saved.", "c.")})
		 select c.id,c.lease_id,u.* from cancelled c left join updated u on u.turn_id=c.id`,
		[userId, sessionId],
	);
	// A queued turn settles here; a running one settles when its executor finalizes it.
	captureSettledTurns(
		result.rows.filter((row): row is typeof row & SettledTurnRow =>
			Boolean(row.turn_id),
		),
	);
	return result.rows.map(({ id, lease_id }) => ({ id, lease_id }));
}

/**
 * A chat Durable Object holds a claimed turn while its previous turn's loop
 * ends. Nothing else renews that turn meanwhile, so the chat keeps it fresh
 * until it starts; otherwise its first step finds the lease stale and drops it.
 */
export async function refreshWaitingApiTurns(
	turns: readonly { turnId: string; leaseId: string }[],
) {
	if (!turns.length) return;
	await database().query(
		`update api_turn t set heartbeat_at=now() from unnest($1::uuid[],$2::uuid[]) w(id,lease_id)
		 where t.id=w.id and t.lease_id=w.lease_id and t.state='running' and t.executor='durable-object'`,
		[turns.map((turn) => turn.turnId), turns.map((turn) => turn.leaseId)],
	);
}

/**
 * Stop on a turn still waiting in its chat's queue: it never ran, so it settles
 * here. The chat reads idle only once no other turn of it is still running:
 * the active turn Stop also cancelled reports its own end when it finishes.
 */
/**
 * Puts a claimed durable turn whose hand-off to its chat failed back in the
 * queue, so the next admission claims it again (with a new lease) instead of
 * it waiting out its lease. Fenced by the lease it was claimed with: a chat
 * that did receive it can no longer read or write it under that lease, so
 * it still runs exactly once.
 */
export async function releaseClaimedApiTurn(
	turnId: string,
	leaseId: string,
	executor: TurnExecutor = "durable-object",
) {
	const result = await database().query(
		`update api_turn set state='queued',lease_id=null,updated_at=now()
		 where id=$1 and lease_id=$2 and state='running' and executor=$3`,
		[turnId, leaseId, executor],
	);
	return (result.rowCount ?? 0) > 0;
}

/**
 * The two items the chat's crew note needs when a box turn starts (the first
 * user message, for the title, then the last item, the request the turn began
 * with), read in the database so the turn's whole history never leaves it.
 * A turn whose row names its first item (the chat-items shape) reads both from the chat's item rows. Empty when the lease no longer matches.
 */
export async function readTurnNoteItems(
	turnId: string,
	leaseId: string,
): Promise<SessionItem[]> {
	const result = await database().query<{
		first_user: SessionItem | null;
		last_item: SessionItem | null;
	}>(
		`select case when jsonb_typeof(t.items)='array'
		   then (select e from jsonb_array_elements(t.items) e
		    where e->>'kind'='userMessage' and coalesce(e->>'wake','false')<>'true' limit 1)
		   else (select i.item from agent_session_item i where i.session_id=t.session_id
		    and i.kind='userMessage' and coalesce(i.item->>'wake','false')<>'true' order by i.position limit 1) end as first_user,
		   case when jsonb_typeof(t.items)='array' then t.items->-1
		   else (select i.item from agent_session_item i where i.session_id=t.session_id
		    and i.item_id=t.items->>'from' order by i.position desc limit 1) end as last_item
		 from api_turn t where t.id=$1 and t.lease_id=$2`,
		[turnId, leaseId],
	);
	const row = result.rows[0];
	if (!row?.last_item) return [];
	return row.first_user && row.first_user !== row.last_item
		? [row.first_user, row.last_item]
		: [row.last_item];
}

/**
 * A turn a box claimed but should not run (too long for a box): queued again
 * for its chat's Durable Object, whose admission sweep starts it.
 */
export async function handClaimedApiTurnToObject(
	turnId: string,
	leaseId: string,
) {
	// Two statements, one transaction: an admitted turn's executor is
	// immutable (api_turn_executor_immutable), so it is queued first.
	const client = await database().connect();
	let discard = false;
	try {
		await client.query("begin");
		const queued = await client.query(
			`update api_turn set state='queued',lease_id=null,updated_at=now()
			 where id=$1 and lease_id=$2 and state='running' and executor='node'`,
			[turnId, leaseId],
		);
		if (!queued.rowCount) {
			await client.query("rollback");
			return false;
		}
		await client.query(
			`update api_turn set executor='durable-object' where id=$1 and state='queued'`,
			[turnId],
		);
		await client.query("commit");
		return true;
	} catch (error) {
		await client.query("rollback").catch(() => {
			discard = true;
		});
		throw error;
	} finally {
		client.release(discard);
	}
}

/**
 * A running object turn whose row still holds the whole transcript (queued
 * for a box, then handed to its chat's object) keeps only `{"from": <id>}`
 * instead, so the object's steps load, write and mirror only the turn's own
 * items. A box keeps the whole array, so the hand-off cannot set it when the
 * turn is queued (Y² chat, 2026-11-23: a 9 MB transcript in every step
 * reset the object for memory 38 times an hour).
 *
 * Only when the row's array is exactly the chat's transcript: the new shape
 * then rebuilds the very same history, so no item is lost or changed. The
 * marker is the chat's last turn start, by position, whose id is not
 * repeated after it (activeTurnHistory anchors on the last row with that
 * id). Fenced by the lease; null leaves the row as it was.
 */
export async function keepTurnItemsInChat(turnId: string, leaseId: string) {
	const result = await database().query<{ from: string; version: string }>(
		`with marker as (select i.session_id,i.item_id,i.position from api_turn a join agent_session_item i on i.session_id=a.session_id
		 where a.id=$1 and i.starts_turn and i.item_id is not null order by i.position desc limit 1)
		 update api_turn t set items=jsonb_build_object('from',m.item_id),updated_at=now()
		 from marker m, agent_session s
		 where t.id=$1 and t.lease_id=$2 and t.state='running' and t.executor='durable-object'
		 and jsonb_typeof(t.items)='array' and s.id=t.session_id and ${sessionItemsSql("s")}=t.items
		 and not exists(select 1 from agent_session_item k
		  where k.session_id=m.session_id and k.item_id=m.item_id and k.position>m.position)
		 returning m.item_id as "from",t.updated_at::text as version`,
		[turnId, leaseId],
	);
	return result.rows[0] ?? null;
}

/** Turn ids whose budget notice this isolate already wrote or found, so repeated admission passes ask the database nothing. */
const budgetNoticed = new Set<string>();

/**
 * Shows the chat why its queued turn is not starting (the compute budget or
 * the global pause): one notice item after the turn's user message. The
 * statement is a no-op when the notice is already there or the turn is no
 * longer queued, so a repeated pass writes nothing. The turn's own first
 * progress write replaces everything from its user message on, which clears
 * the notice when the turn starts.
 */
export async function noteBudgetHeldTurn(
	turn: Pick<ApiTurn, "id" | "session_id" | "user_id">,
	message: string,
) {
	if (budgetNoticed.has(turn.id)) return false;
	if (budgetNoticed.size > 2000) budgetNoticed.clear();
	budgetNoticed.add(turn.id);
	const itemId = `budget-hold:${turn.id}`;
	const result = await database().query(
		`select agent_session_append_rows(s.id,jsonb_build_array(jsonb_build_object('kind','notice','id',$3::text,'message',$4::text)))
		 from agent_session s where s.id=$1 and s.user_id=$2
		 and not exists(select 1 from agent_session_item i where i.session_id=s.id and i.item_id=$3::text)
		 and exists(select 1 from api_turn where id=$5 and state='queued')`,
		[turn.session_id, turn.user_id, itemId, message, turn.id],
	);
	if (!result.rowCount) return false;
	await wakeConversationProgress();
	return true;
}

export async function cancelWaitingApiTurn(turnId: string, leaseId: string) {
	const result = await database().query<SettledTurnRow>(
		`with saved as (update api_turn set state='cancelled',updated_at=now()
		 where id=$1 and lease_id=$2 and state='running' and cancel_requested and executor='durable-object'
		 returning id,session_id,state,created_at,executor),
		 busy as (select exists (select 1 from api_turn o join saved on o.session_id=saved.session_id
		  where o.id<>saved.id and o.state in ('queued','running')) as running)
		 update agent_session s set
		 turn_status=case when busy.running then s.turn_status else 'idle' end,
		 task_state=case when parent_session_id is null or busy.running then task_state else 'idle' end,
		 updated_at=now() from saved, busy where s.id=saved.session_id returning ${SETTLED_TURN_COLUMNS}`,
		[turnId, leaseId],
	);
	captureSettledTurns(result.rows);
	if (result.rows[0]) await wakeConversationProgress();
	return result.rows.length > 0;
}

/** The settled turn plus the session fields its analytics event is categorized by. */
type SettledTurnRow = {
	turn_id: string;
	session_id: string;
	state: "completed" | "failed" | "cancelled";
	started_at: Date | string | null;
	user_id: string;
	harness: string;
	parent_session_id: string | null;
	task_access: string | null;
	executor?: string | null;
};
const SETTLED_TURN_COLUMNS =
	"saved.id as turn_id,saved.session_id,saved.state,saved.created_at as started_at,saved.executor,s.user_id,s.harness,s.parent_session_id,s.task_access";

function captureSettledTurns(rows: readonly SettledTurnRow[]) {
	const endedAt = new Date();
	for (const row of rows) {
		notifyPhones({
			sessionId: row.session_id,
			state: row.state,
			parentSessionId: row.parent_session_id,
		});
		showAgents({
			userId: row.user_id,
			parentSessionId: row.parent_session_id,
		});
		void captureTurnFinished(
			{
				userId: row.user_id,
				harness: row.harness,
				parentSessionId: row.parent_session_id,
				taskAccess: row.task_access,
				executor: row.executor ?? null,
			},
			row.turn_id,
			row.state,
			{
				startedAt: row.started_at ? new Date(row.started_at) : null,
				endedAt,
			},
		);
	}
}

/**
 * Never replay a turn whose tool side effects may have happened before worker loss.
 * Chat Durable Objects resume their own interrupted steps (alarm retries back off
 * for up to about two minutes), so their turns get a longer grace period.
 */
export { ABANDONED_TURN_MESSAGE };

/**
 * The CTEs that add a failed turn's error line to its chat (`saved` is the
 * failed turn). The line is the chat's content: a chat whose content stays on
 * its computer gets only the state, and the computer writes its own line when
 * it is back (local-first phase 3).
 */
const lostTurnNote = (message: string) =>
	`locked as (select s.id,s.content_home,${LOCKED_FOR_APPEND} from agent_session s where s.id in(select session_id from saved) for update of s),
	 written as (select locked.id,agent_session_write_turn_rows(locked.id,saved.id::text || ':lost',jsonb_build_array(jsonb_build_object('kind','error','id',saved.id::text || ':lost','message',${message})),locked.rev) as base
	  from locked join saved on saved.session_id=locked.id where locked.content_home is distinct from 'device')`;

/**
 * Fails the turn the executor has just stopped driving, now. Waiting for its
 * lease to lapse left the chat "running" for three minutes with a generic
 * message. Fenced by the lease, so only the attempt that owns the turn (or a
 * settled one, a no-op) can do it. Returns whether a running turn was failed.
 */
export async function abandonApiTurn(
	turnId: string,
	leaseId: string,
	/** Shown instead of the generic one when the turn only waited (our own hold). */
	message: string = ABANDONED_TURN_MESSAGE,
) {
	const result = await database().query<SettledTurnRow>(
		`with saved as (
	 update api_turn set state='failed',updated_at=now()
	 where id=$1 and lease_id=$2 and state='running'
	 returning session_id,id,state,created_at,executor
	), ${lostTurnNote("$3::text")}
	update agent_session s set turn_status='failed',${APPENDED_SET},
	 task_state=case when parent_session_id is null then task_state else 'failed' end,updated_at=now()
	 from saved join locked on locked.id=saved.session_id left join written on written.id=locked.id
	 where s.id=saved.session_id returning ${SETTLED_TURN_COLUMNS}`,
		[turnId, leaseId, message],
	);
	captureSettledTurns(result.rows ?? []);
	await reportSettledInterruptions(result.rows ?? [], "executor-stopped");
	if (message === MACHINE_CANNOT_START_MESSAGE)
		for (const row of result.rows ?? [])
			await alertMachineCannotStart(row.session_id);
	return (result.rows?.length ?? 0) > 0;
}

/**
 * Turns failed for an infrastructure cause: one interruption each, which
 * the user saw (the chat shows the error item). Best effort, never throws.
 */
async function reportSettledInterruptions(
	rows: readonly Pick<SettledTurnRow, "turn_id" | "session_id">[],
	cause: string,
) {
	await Promise.all(
		rows.map((row) =>
			reportInterruption({
				kind: "turn-abandoned",
				turnId: row.turn_id,
				sessionId: row.session_id,
				cause,
				recovered: false,
				userVisible: true,
			}),
		),
	);
}

/**
 * Empties the model history and whole-transcript copy of settled turns no
 * reader needs: every reader takes a chat's latest turn (the next send's
 * history, recovery, helper reports), recovery points keep their own, and
 * training keeps the turns marked eligible. Each turn row held the whole
 * conversation again (half a gigabyte for one user); batches stay small.
 */
export async function compactSettledTurns(limit = 50) {
	const result = await database().query(
		`with picked as (select o.id from api_turn o
		  where o.state in ('completed','failed','cancelled') and not o.training_eligible
		  and o.updated_at < now() - interval '1 hour'
		  and (pg_column_size(o.messages) > 64 or o.messages_cut is not null or pg_column_size(o.items) > 200)
		  and exists(select 1 from api_turn n where n.session_id=o.session_id and n.created_at > o.created_at)
		  order by o.created_at limit $1),
		 cleared as (delete from api_turn_message where turn_id in (select id from picked) returning 1)
		 update api_turn t set messages='[]'::jsonb,messages_cut=null,
		  items=case when jsonb_typeof(t.items)='array' then '[]'::jsonb else t.items end
		 where t.id in (select id from picked)`,
		[limit],
	);
	return result.rowCount ?? 0;
}

/**
 * A turn this lease settled moments ago, as far as saving its suggestion needs
 * it; a chat whose content stays on its computer never qualifies.
 */
export async function readJustSettledApiTurn(turnId: string, leaseId: string) {
	const result = await database().query<
		Pick<ApiTurn, "id" | "session_id" | "user_id" | "model_id">
	>(
		`select id,session_id,user_id,model_id from api_turn where id=$1 and lease_id=$2
		 and state='completed' and coalesce(content_home,'')<>'device' and updated_at > now() - interval '5 minutes'`,
		[turnId, leaseId],
	);
	return result.rows[0] ?? null;
}

/**
 * A turn this lease still owns, whole; null once it is not running. A row in
 * the chat-items shape (`{"from": id}`) has its items resolved to the chat's
 * (the tail included), so a reader that wants the whole transcript gets an
 * array in either shape. The box protocol does not read this: a box is sent
 * the turn's own items only (boxTurnHistory).
 */
export async function readRunningApiTurn(
	turnId: string,
	leaseId: string,
): Promise<ApiTurn | null> {
	const result = await database().query<
		ApiTurn & { resolved_items: unknown; resolved_messages: ModelMessage[] }
	>(
		`select t.*,api_turn_effective_messages(t) as resolved_messages,case when jsonb_typeof(t.items)='array' then t.items else ${sessionItemsSql("s")} end as resolved_items
		 from api_turn t join agent_session s on s.id=t.session_id
		 where t.id=$1 and t.lease_id=$2 and t.state='running'`,
		[turnId, leaseId],
	);
	const row = result.rows[0];
	if (!row) return null;
	const { resolved_items: items, resolved_messages: messages, ...turn } = row;
	const resolved = { ...turn, messages, items: items as SessionItem[] };
	// The history this turn object holds is what the database has: its next
	// checkpoint sends only what the turn adds.
	if (Array.isArray(messages))
		savedMessages.set(
			resolved,
			messages.map((message) => jsonbText(message)),
		);
	return resolved;
}

/**
 * Claims the oldest queued turn of a user's local chats on one device
 * (docs/local-execution.md), under a new lease; null when none waits. The
 * edge calls it for a verified, unrevoked device identity only. Unlike a
 * box claim there is no fleet limit: the turn runs on the user's computer.
 */
export async function claimDeviceTurn(
	userId: string,
	deviceId: string,
): Promise<ApiTurn | null> {
	if (!UUID.test(deviceId)) throw new Error("Invalid device id.");
	const result = await database().query<ApiTurn>(
		`update api_turn set state='running',lease_id=$3,heartbeat_at=now(),updated_at=now()
		 where id=(select q.id from api_turn q where q.state='queued' and q.executor='device'
		 and q.device_id=$2::uuid and q.user_id=$1 and not q.cancel_requested
		 and not exists(select 1 from agent_task_command_receipt f where f.parent_session_id=q.session_id and f.request_id=$4)
		 order by q.created_at for update skip locked limit 1)
		 and state='queued'
		 returning ${BOX_CLAIM_COLUMNS}`,
		[userId, deviceId, randomUUID(), CONVERSATION_FORK_REQUEST_ID],
	);
	return result.rows[0] ?? null;
}

/**
 * A turn of the user's by id, as a claim returns it (identity, no history),
 * with its device and its saved message count: what a computer's own send
 * registers against (device-send-start.ts). Null when there is none.
 */
export async function readDeviceStartTurn(userId: string, turnId: string) {
	if (!UUID.test(turnId)) return null;
	const result = await database().query<
		ApiTurn & { device_id: string | null; message_count: number }
	>(
		`select ${BOX_CLAIM_COLUMNS},device_id,api_turn_message_count(api_turn) as message_count
		 from api_turn where id=$1::uuid and user_id=$2`,
		[turnId, userId],
	);
	const row = result.rows[0];
	if (!row) return null;
	const { device_id: deviceId, message_count: messageCount, ...turn } = row;
	return {
		turn: turn as ApiTurn,
		sessionId: turn.session_id,
		deviceId,
		messageCount: Number(messageCount),
	};
}

/**
 * The running turn's identity only (no messages or items): what a box
 * socket's renewal and progress need. A long chat's full row is megabytes,
 * and progress arrives twice a second. `items_from` is the turn's first item
 * as the row names it (the chat-items shape), which every box write is
 * checked against and planned from; absent for a row holding a whole array.
 */
export async function readRunningApiTurnIdentity(
	turnId: string,
	leaseId: string,
): Promise<ApiTurn | null> {
	const result = await database().query<
		ApiTurn & { items_from: string | null }
	>(
		`select ${BOX_IDENTITY_COLUMNS} from api_turn where id=$1 and lease_id=$2 and state='running'`,
		[turnId, leaseId],
	);
	const row = result.rows[0];
	if (!row) return null;
	const { items_from: itemsFrom, ...turn } = row;
	return itemsFrom ? { ...turn, items_from: itemsFrom } : turn;
}

const BOX_IDENTITY_COLUMNS = `${CLAIM_IDENTITY_COLUMNS},items->>'from' as items_from`;

/**
 * How many times a box-run turn is handed to another box after its box stopped
 * heartbeating. Each takeover resumes from a checkpoint, so a fleet replacement
 * or a few crashes in a row must not fail a turn (was 3). A cloud turn leaves
 * the boxes sooner (BOX_DROPS_BEFORE_OBJECT); a computer's turn uses them all.
 */
export const MAX_BOX_TURN_TAKEOVERS = 10;

/**
 * A turn running on a box whose heartbeat stopped (the box died, lost its
 * network, or was stopped for an upgrade) goes back to the queue with the
 * progress it saved, for another box to claim under a new lease (the old
 * lease's writes are then refused). After MAX_BOX_TURN_TAKEOVERS it is left
 * to expireApiTurnLeases, which fails it. A turn asked to stop is not resumed.
 */
/**
 * A turn queued for a box that no box takes within this many seconds goes to
 * its chat's Durable Object instead. A claim is a long poll answered in
 * seconds, so a longer wait means no box can take it: every live box is
 * draining for a new program with a long turn still running, restarting,
 * full, or gone. Production, 2026-11-24 19:18 UTC: three turns waited 16
 * minutes ("thinking", no tokens) behind one box's 32-minute turn.
 */
export const STRANDED_BOX_TURN_SECONDS = 20;

/**
 * A turn this many boxes in a row stopped renewing goes to its chat's Durable
 * Object, with the progress it saved, not to one more box. One lost box is
 * ordinary (a replaced or crashed machine). Production, 2026-12-29 03:20 UTC:
 * boxes let go of one turn within two seconds of each claim, once a minute,
 * until its takeovers ran out eleven minutes later.
 */
export const BOX_DROPS_BEFORE_OBJECT = 2;

const HAND_DROPPED_BOX_TURNS_SQL = `update api_turn set executor='durable-object',updated_at=now()
		 where state='queued' and executor='node' and not cancel_requested
		 and run_attempts >= $1 returning id,session_id`;

const REASSIGN_STRANDED_BOX_TURNS_SQL = `update api_turn set executor='durable-object',updated_at=now()
		 where state='queued' and executor='node' and not cancel_requested
		 and updated_at < now()-make_interval(secs => $1) returning id,session_id`;

async function reportReassignedBoxTurns(
	rows: readonly RequeuedTurnRow[],
	cause = "no-box-took-turn",
) {
	await Promise.all(
		rows.map((row) =>
			reportInterruption({
				kind: "delayed-start",
				turnId: row.id,
				sessionId: row.session_id,
				cause,
				recovered: true,
				userVisible: false,
			}),
		),
	);
}

export async function reassignStrandedBoxTurns() {
	const result = await database().query<RequeuedTurnRow>(
		REASSIGN_STRANDED_BOX_TURNS_SQL,
		[STRANDED_BOX_TURN_SECONDS],
	);
	await reportReassignedBoxTurns(result.rows);
	return result.rowCount ?? 0;
}

/** A box turn whose box stopped renewing goes back to the queue (with its saved progress) while it has takeovers left. */
// A device's turn (a local chat) waits for its own computer to come back
// (asleep, offline); it is never handed to anyone else.
const REQUEUE_STALE_BOX_TURNS_SQL = `update api_turn set state='queued',run_attempts=run_attempts+1,updated_at=now()
		 where state='running' and executor in ('node','device') and not cancel_requested
		 -- A chat whose content stays on its computer (local-first phase 3) has no progress here to resume from: the computer reconciles when it is back.
		 and content_home <> 'device'
		 and run_attempts < $1 and heartbeat_at < now()-interval '45 seconds' returning id,session_id`;

/**
 * A stopped turn whose executor died settles as stopped (see
 * settleStoppedAbandonedTurns). So does one back in the queue: Stop reached it
 * while it was claimed, then the claim was given back (releaseClaimedApiTurn,
 * handClaimedApiTurnToObject). No claim takes it, so its chat said "Working"
 * for good (production, 2026-12-13).
 */
const SETTLE_STOPPED_STALE_TURNS_SQL = `with saved as (
	 update api_turn set state='cancelled',updated_at=now()
	 where cancel_requested and (state='queued' or (state='running' and heartbeat_at < now()-case when executor='durable-object'
	  then interval '3 minutes' else interval '45 seconds' end))
	 returning session_id,id,state,created_at,executor
	) update agent_session s set turn_status='idle',
	 task_state=case when parent_session_id is null then task_state else 'idle' end,updated_at=now()
	 from saved where s.id=saved.session_id returning ${SETTLED_TURN_COLUMNS}`;

/** Every other running turn whose lease lapsed fails visibly. */
const FAIL_STALE_TURNS_SQL = () => `with saved as (
	 update api_turn set state='failed',updated_at=now()
	 where state='running' and not cancel_requested and heartbeat_at < now()-case when executor='durable-object'
	  then interval '3 minutes' else interval '45 seconds' end
	 returning session_id,id,state,created_at,executor
	), ${lostTurnNote(
		"'The worker disconnected. Inspect the workspace before continuing; uncertain tool calls were not replayed.'",
	)}
	update agent_session s set turn_status='failed',${APPENDED_SET},
	 task_state=case when parent_session_id is null then task_state else 'failed' end,updated_at=now()
	 from saved join locked on locked.id=saved.session_id left join written on written.id=locked.id
	 where s.id=saved.session_id returning ${SETTLED_TURN_COLUMNS}`;

type RequeuedTurnRow = { id: string; session_id: string };

async function reportRequeuedBoxTurns(rows: readonly RequeuedTurnRow[]) {
	// Another box resumes each of these from its saved progress.
	await Promise.all(
		rows.map((row) =>
			reportInterruption({
				kind: "lease-takeover",
				turnId: row.id,
				sessionId: row.session_id,
				cause: "box-heartbeat-lost",
				recovered: true,
				userVisible: false,
			}),
		),
	);
}

async function reportStoppedAbandonedTurns(rows: readonly SettledTurnRow[]) {
	captureSettledTurns(rows);
	await Promise.all(
		rows.map((row) =>
			reportInterruption({
				kind: "turn-abandoned",
				turnId: row.turn_id,
				sessionId: row.session_id,
				cause: "stopped-executor-lost",
				recovered: true,
				userVisible: false,
			}),
		),
	);
	await noteTurnsSettledElsewhere(
		rows.map((row) => ({
			userId: row.user_id,
			sessionId: row.session_id,
			turnId: row.turn_id,
			turnStatus: "idle" as const,
		})),
	);
}

async function reportFailedStaleTurns(rows: readonly SettledTurnRow[]) {
	captureSettledTurns(rows);
	await reportSettledInterruptions(rows, "lease-expired");
	// No executor is left to tell the chat (its object or box stopped): the
	// crew and the user's hub would show these turns working for good.
	await noteTurnsSettledElsewhere(
		rows.map((row) => ({
			userId: row.user_id,
			sessionId: row.session_id,
			turnId: row.turn_id,
			turnStatus: "failed" as const,
		})),
	);
}

export async function requeueInterruptedBoxTurns() {
	await reassignStrandedBoxTurns().catch(() => 0);
	const result = await database().query<RequeuedTurnRow>(
		REQUEUE_STALE_BOX_TURNS_SQL,
		[MAX_BOX_TURN_TAKEOVERS],
	);
	const handed = await database()
		.query<RequeuedTurnRow>(HAND_DROPPED_BOX_TURNS_SQL, [
			BOX_DROPS_BEFORE_OBJECT,
		])
		.catch(() => null);
	await reportRequeuedBoxTurns(result.rows);
	await reportReassignedBoxTurns(handed?.rows ?? [], "boxes-dropped-turn");
	return result.rowCount ?? 0;
}

/**
 * A turn the user asked to stop whose executor then died (its box or object
 * stopped heartbeating) settles as stopped: nothing is left to finish it, the
 * stop was what the user wanted, and the takeover above skips it. It used to
 * fall through to the failure below and show "The worker disconnected"
 * (production 2026-11-25 19:37, three turns). The chat's queued messages run.
 */
export async function settleStoppedAbandonedTurns() {
	const result = await database().query<SettledTurnRow>(
		SETTLE_STOPPED_STALE_TURNS_SQL,
	);
	await reportStoppedAbandonedTurns(result.rows ?? []);
}

/**
 * The requeue, the stop settlement and the failing update in one
 * transaction, so all three judge staleness by the same now(). As three
 * statements, a lease turning 45 s old between them was not requeued but
 * failed ("The worker disconnected" for a turn with takeovers left), and a
 * stopped turn was failed instead of settled. A failed stop settlement is
 * rolled back to its savepoint alone, as before.
 */
/** The lease sweep has its own advisory lock key (advisory-locks.ts): it must never share the usage ledger's. */
const LEASE_SWEEP_LOCK = ADVISORY_LOCKS.leaseSweep;

/**
 * A sweep step that failed is rolled back alone and the sweep goes on, but it
 * must not fail silently: a stopped turn whose settlement throws every tick
 * would stay "running" with nothing in the logs. Only the message is logged.
 */
function warnSweepStepFailed(step: string, error: unknown) {
	console.warn("Lease sweep step failed; rolled back, tried again next tick.", {
		step,
		message: (error instanceof Error ? error.message : String(error)).slice(
			0,
			200,
		),
	});
}

async function sweepStaleLeasesInOneTransaction() {
	const client = await database().connect();
	let discard = false;
	try {
		await client.query("begin");
		// One sweep at a time. Every box and the cron run this, and failing a
		// stale turn appends an error item to its chat (agent_session.items,
		// 13 MB for the Super agent chat): on 2026-11-30 one such sweep ran
		// for almost two minutes while a second waited on its row lock, each
		// holding one of the few database connections. A sweep that finds
		// another running does nothing; the next tick repeats it. The
		// timeouts keep a stuck sweep from holding a connection indefinitely.
		await client.query("set local lock_timeout = '10s'");
		await client.query("set local statement_timeout = '120s'");
		const lock = await client.query<{ acquired: boolean }>(
			"select pg_try_advisory_xact_lock($1) as acquired",
			[LEASE_SWEEP_LOCK],
		);
		if (!lock.rows?.[0]?.acquired) {
			await client.query("rollback");
			return {
				reassigned: [],
				requeued: [],
				handed: [],
				stopped: [],
				failed: [],
			};
		}
		await client.query("savepoint stranded_reassignment");
		let reassigned: RequeuedTurnRow[] = [];
		try {
			reassigned =
				(
					await client.query<RequeuedTurnRow>(REASSIGN_STRANDED_BOX_TURNS_SQL, [
						STRANDED_BOX_TURN_SECONDS,
					])
				).rows ?? [];
			await client.query("release savepoint stranded_reassignment");
		} catch (error) {
			await client.query("rollback to savepoint stranded_reassignment");
			warnSweepStepFailed("stranded_reassignment", error);
		}
		const requeued = await client.query<RequeuedTurnRow>(
			REQUEUE_STALE_BOX_TURNS_SQL,
			[MAX_BOX_TURN_TAKEOVERS],
		);
		// In the same transaction: committed first, a box would claim it again.
		await client.query("savepoint dropped_hand_over");
		let handed: RequeuedTurnRow[] = [];
		try {
			handed =
				(
					await client.query<RequeuedTurnRow>(HAND_DROPPED_BOX_TURNS_SQL, [
						BOX_DROPS_BEFORE_OBJECT,
					])
				).rows ?? [];
			await client.query("release savepoint dropped_hand_over");
		} catch (error) {
			await client.query("rollback to savepoint dropped_hand_over");
			warnSweepStepFailed("dropped_hand_over", error);
		}
		await client.query("savepoint stopped_settlement");
		let stopped: SettledTurnRow[] = [];
		try {
			stopped =
				(await client.query<SettledTurnRow>(SETTLE_STOPPED_STALE_TURNS_SQL))
					.rows ?? [];
			await client.query("release savepoint stopped_settlement");
		} catch (error) {
			await client.query("rollback to savepoint stopped_settlement");
			warnSweepStepFailed("stopped_settlement", error);
		}
		const failed = await client.query<SettledTurnRow>(FAIL_STALE_TURNS_SQL());
		await client.query("commit");
		return {
			reassigned,
			requeued: requeued.rows ?? [],
			handed,
			stopped,
			failed: failed.rows ?? [],
		};
	} catch (error) {
		await client.query("rollback").catch(() => {
			discard = true;
		});
		throw error;
	} finally {
		client.release(discard);
	}
}

export async function expireApiTurnLeases() {
	const swept = await sweepStaleLeasesInOneTransaction();
	await reportReassignedBoxTurns(swept.reassigned).catch(() => {});
	await reportRequeuedBoxTurns(swept.requeued);
	await reportReassignedBoxTurns(swept.handed, "boxes-dropped-turn").catch(
		() => {},
	);
	await reportStoppedAbandonedTurns(swept.stopped).catch(() => {});
	await reportFailedStaleTurns(swept.failed);
	/** How many turns were abandoned, for the owner's alert. */
	return swept.failed.length;
}

/**
 * The Freestyle identity the turn's runner box uses for its workspace tools
 * (claude-box-tool-grant.ts), or null. Only its id is kept; never the token.
 */
export async function turnBoxToolIdentity(
	turnId: string,
	/** Only while this lease still owns the turn: a lost attempt never revokes its successor's grant. */
	leaseId?: string | null,
): Promise<string | null> {
	const result = await database().query<{ box_tool_identity: string | null }>(
		"select box_tool_identity from api_turn where id=$1 and ($2::text is null or lease_id::text=$2::text)",
		[turnId, leaseId ?? null],
	);
	return result.rows[0]?.box_tool_identity ?? null;
}

/**
 * Records a new identity on a turn this lease still runs and that holds none;
 * false otherwise (the identity must then be deleted, not used).
 */
export async function recordTurnBoxToolIdentity(
	turnId: string,
	leaseId: string,
	identityId: string,
): Promise<boolean> {
	const result = await database().query(
		`update api_turn set box_tool_identity=$3
		 where id=$1 and lease_id=$2 and state='running' and box_tool_identity is null`,
		[turnId, leaseId, identityId],
	);
	return (result.rowCount ?? 0) > 0;
}

/** Forgets a deleted identity, only if the turn still names that one. */
export async function clearTurnBoxToolIdentity(
	turnId: string,
	identityId: string,
): Promise<void> {
	await database().query(
		"update api_turn set box_tool_identity=null where id=$1 and box_tool_identity=$2",
		[turnId, identityId],
	);
}

/**
 * Identities of turns that no longer run: settled, or whose lease lapsed
 * (no renewal for 3 minutes, as expireApiTurnLeases counts it). A step that
 * still owns its turn deletes its own identity; these are what it could not.
 */
export async function staleTurnBoxToolIdentities(
	limit = 50,
): Promise<{ turnId: string; identityId: string }[]> {
	const result = await database().query<{
		id: string;
		box_tool_identity: string;
	}>(
		`select id,box_tool_identity from api_turn
		 where box_tool_identity is not null
		 and (state<>'running' or heartbeat_at < now()-interval '3 minutes')
		 order by updated_at limit $1`,
		[limit],
	);
	return result.rows.map((row) => ({
		turnId: row.id,
		identityId: row.box_tool_identity,
	}));
}
