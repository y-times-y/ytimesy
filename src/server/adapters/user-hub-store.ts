import {
	type BudgetState,
	type BudgetUsage,
	budgetMessage,
	budgetPeriodKey,
	budgetState,
	cloudflareBudgetFromEnv,
	gbSecondsFromWallMs,
} from "../../domain/cloudflare-budget";
import type { SessionTurnStatus } from "../../domain/session-item";
import {
	applyHubSignals,
	applyHubTurnChange,
	type HubChats,
	type HubSignals,
	type HubStatusEntries,
	type HubTurnChange,
	hubStatusEntries,
	MAX_HUB_CHATS,
	MAX_HUB_SIGNALS,
} from "../../domain/user-hub";
import {
	type PgQuery,
	poolQuery,
	withKeyedTransaction,
} from "./pg-transaction";

/**
 * The per-user hub in Postgres (it was one Durable Object per user, billed for
 * wall time): each chat's turn status and the topics that changed, with a
 * `seq` that grows by one per change. A tab's socket (in the web Worker) polls
 * the user's seq and reads what is newer than the last one it sent, the same
 * shape as the open chat's live socket. A write holds the user's lock, so the
 * seqs commit in order and a reader never skips one.
 */

/** The channel a hub change is announced on, with the user id as payload (src/server/node/user-hub-listener.ts listens). */
export const USER_HUB_CHANNEL = "ytimesy_user_hub";

const bumpSeq = async (query: PgQuery, userId: string) => {
	const seq = Number(
		(
			await query(
				`insert into user_hub_state(user_id,seq) values($1,1)
				 on conflict(user_id) do update set seq=user_hub_state.seq+1
				 returning seq`,
				[userId],
			)
		).rows[0]?.seq,
	);
	// Delivered at commit, so a woken socket reads this change, not the one before.
	await query("select pg_notify($1, $2)", [USER_HUB_CHANNEL, userId]);
	return seq;
};

/** A chat's turn started or settled (from its chat object or a box's note). */
export function noteHubTurn(userId: string, change: HubTurnChange) {
	return withKeyedTransaction(`hub:${userId}`, async (query) => {
		const row = (
			await query(
				"select turn_status,updated_at from user_hub_chat where user_id=$1 and session_id=$2",
				[userId, change.sessionId],
			)
		).rows[0];
		const previous: HubChats = row
			? {
					[change.sessionId]: {
						turnStatus: row.turn_status as SessionTurnStatus,
						updatedAt: Number(row.updated_at),
					},
				}
			: {};
		const { chats, pushed } = applyHubTurnChange(previous, change);
		// An older change than the stored one.
		if (chats === previous) return false;
		const seq = pushed ? await bumpSeq(query, userId) : null;
		await query(
			`insert into user_hub_chat(user_id,session_id,turn_status,updated_at,seq)
			 values($1,$2,$3,$4,coalesce($5::integer,0))
			 on conflict(user_id,session_id) do update set
			  turn_status=excluded.turn_status,updated_at=excluded.updated_at,
			  seq=coalesce($5::integer,user_hub_chat.seq)`,
			[userId, change.sessionId, change.turnStatus, change.at, seq],
		);
		if (!row)
			await query(
				`delete from user_hub_chat where user_id=$1 and session_id in (
				   select session_id from user_hub_chat where user_id=$1
				   order by updated_at desc offset $2)`,
				[userId, MAX_HUB_CHATS],
			);
		return pushed !== null;
	});
}

/** Something a tab shows changed (the topics of hubTopic). */
export function noteHubSignals(userId: string, topics: readonly string[]) {
	return withKeyedTransaction(`hub:${userId}`, async (query) => {
		const wanted = [...new Set(topics)].slice(0, 20);
		const rows = (
			await query(
				"select topic,at from user_hub_signal where user_id=$1 and topic = any($2::text[])",
				[userId, wanted],
			)
		).rows;
		const current: HubSignals = Object.fromEntries(
			rows.map((row) => [String(row.topic), Number(row.at)]),
		);
		const { pushed } = applyHubSignals(current, wanted, Date.now());
		const entries = Object.entries(pushed);
		if (!entries.length) return false;
		const seq = await bumpSeq(query, userId);
		for (const [topic, at] of entries)
			await query(
				`insert into user_hub_signal(user_id,topic,at,seq) values($1,$2,$3,$4)
				 on conflict(user_id,topic) do update set at=excluded.at,seq=excluded.seq`,
				[userId, topic, at, seq],
			);
		await query(
			`delete from user_hub_signal where user_id=$1 and topic in (
			   select topic from user_hub_signal where user_id=$1
			   order by at desc offset $2)`,
			[userId, MAX_HUB_SIGNALS],
		);
		return true;
	});
}

/** The user's current event version (0: nothing yet): the one tiny read a socket's poll makes. */
export async function readHubSeq(userId: string): Promise<number> {
	const row = (
		await poolQuery("select seq from user_hub_state where user_id=$1", [userId])
	).rows[0];
	return row ? Number(row.seq) : 0;
}

export type HubRead = {
	readonly seq: number;
	readonly chats: HubStatusEntries;
	readonly signals: HubSignals;
};

/**
 * Everything the hub holds (`after` omitted: a tab's first message) or only
 * what changed after `after`. The version is read first, so a row written
 * meanwhile is read again by the next poll, never missed.
 */
export async function readHub(
	userId: string,
	after?: number,
): Promise<HubRead> {
	const seq = await readHubSeq(userId);
	const since = after ?? -1;
	const chatRows = (
		await poolQuery(
			"select session_id,turn_status,updated_at from user_hub_chat where user_id=$1 and seq>$2",
			[userId, since],
		)
	).rows;
	const signalRows = (
		await poolQuery(
			"select topic,at from user_hub_signal where user_id=$1 and seq>$2",
			[userId, since],
		)
	).rows;
	const chats: HubChats = Object.fromEntries(
		chatRows.map((row) => [
			String(row.session_id),
			{
				turnStatus: row.turn_status as SessionTurnStatus,
				updatedAt: Number(row.updated_at),
			},
		]),
	);
	return {
		seq,
		chats: hubStatusEntries(chats),
		signals: Object.fromEntries(
			signalRows.map((row) => [String(row.topic), Number(row.at)]),
		),
	};
}

// ----------------------------------------------------------------- usage

export type UserUsage = {
	period: string;
	usage: BudgetUsage;
	gbSeconds: number;
	state: BudgetState;
	message: string | null;
};

/**
 * The user's compute this UTC month (all their chats' Durable Objects) and
 * its budget state.
 */
export async function userUsage(userId: string): Promise<UserUsage> {
	const period = budgetPeriodKey(Date.now());
	const row = (
		await poolQuery(
			"select wall_ms,requests,ws_msgs,alarms from user_usage_month where user_id=$1 and period=$2",
			[userId, period],
		)
	).rows[0];
	const usage: BudgetUsage = row
		? {
				wallMs: Number(row.wall_ms),
				requests: Number(row.requests),
				wsMsgs: Number(row.ws_msgs),
				alarms: Number(row.alarms),
			}
		: { wallMs: 0, requests: 0, wsMsgs: 0, alarms: 0 };
	const state = budgetState(usage, cloudflareBudgetFromEnv(process.env));
	return {
		period,
		usage,
		gbSeconds: gbSecondsFromWallMs(usage.wallMs),
		state,
		message: budgetMessage(state),
	};
}

/** A chat's unsent usage since its last flush; returns the new state. */
export async function addUserUsage(
	userId: string,
	delta: Omit<BudgetUsage, "workerRequests">,
): Promise<UserUsage> {
	const period = budgetPeriodKey(Date.now());
	const clean = (value: number) =>
		Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
	await poolQuery(
		`insert into user_usage_month(user_id,period,wall_ms,requests,ws_msgs,alarms)
		 values($1,$2,$3,$4,$5,$6)
		 on conflict(user_id,period) do update set
		  wall_ms=user_usage_month.wall_ms+excluded.wall_ms,
		  requests=user_usage_month.requests+excluded.requests,
		  ws_msgs=user_usage_month.ws_msgs+excluded.ws_msgs,
		  alarms=user_usage_month.alarms+excluded.alarms`,
		[
			userId,
			period,
			clean(delta.wallMs),
			clean(delta.requests),
			clean(delta.wsMsgs),
			clean(delta.alarms),
		],
	);
	// Only this and last month are kept.
	await poolQuery(
		"delete from user_usage_month where user_id=$1 and period<$2",
		[userId, budgetPeriodKey(Date.now() - 62 * 86_400_000)],
	);
	return userUsage(userId);
}
