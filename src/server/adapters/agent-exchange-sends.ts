import { createHash } from "node:crypto";
import { agentMessageKey, type SentToAgent } from "#/domain/agent-exchange";
import { database } from "./database";

/**
 * Each agent's messages to other agents (agent_exchange_send), by which a loop
 * is seen (`agentLoop`, src/domain/agent-exchange.ts). Only a digest of the
 * words is kept. The sender drops its rows older than a day as it writes.
 */

export const agentMessageDigest = (text: string) =>
	createHash("sha256").update(agentMessageKey(text)).digest("hex");

/** What one agent sent into one chat in the last minutes. */
export async function agentSendsTo(
	userId: string,
	senderId: string,
	toId: string,
): Promise<readonly SentToAgent[]> {
	const { rows } = await database().query<{ at: Date | string; key: string }>(
		`select at, digest as key from agent_exchange_send
		 where user_id=$1 and sender_id=$2 and to_id=$3 and at > now() - interval '5 minutes'`,
		[userId, senderId, toId],
	);
	return rows.map((row) => ({ at: new Date(row.at).getTime(), key: row.key }));
}

export async function recordAgentSend(sent: {
	readonly userId: string;
	readonly senderId: string;
	readonly toId: string;
	readonly text: string;
	readonly exchangeId: string;
	readonly hop: number;
}): Promise<void> {
	await database().query(
		`with old as (
		   delete from agent_exchange_send where sender_id=$2 and at < now() - interval '1 day'
		 )
		 insert into agent_exchange_send(user_id,sender_id,to_id,digest,exchange_id,hop) values($1,$2,$3,$4,$5,$6)`,
		[
			sent.userId,
			sent.senderId,
			sent.toId,
			agentMessageDigest(sent.text),
			sent.exchangeId,
			sent.hop,
		],
	);
}
