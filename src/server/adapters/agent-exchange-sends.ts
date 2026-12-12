import { database } from "./database";

/**
 * Each agent's messages to other agents (agent_exchange_send), for the hourly
 * cap per agent (src/domain/agent-exchange.ts). The sender drops its rows
 * older than a day as it writes.
 */

export async function agentSendsLastHour(
	userId: string,
	senderId: string,
): Promise<number> {
	const result = await database().query<{ n: number }>(
		`select count(*)::int as n from agent_exchange_send
		 where user_id=$1 and sender_id=$2 and at > now() - interval '1 hour'`,
		[userId, senderId],
	);
	return Number(result.rows[0]?.n ?? 0);
}

export async function recordAgentSend(
	userId: string,
	senderId: string,
	exchangeId: string,
	hop: number,
): Promise<void> {
	await database().query(
		`with old as (
		   delete from agent_exchange_send where sender_id=$2 and at < now() - interval '1 day'
		 )
		 insert into agent_exchange_send(user_id,sender_id,exchange_id,hop) values($1,$2,$3,$4)`,
		[userId, senderId, exchangeId, hop],
	);
}
