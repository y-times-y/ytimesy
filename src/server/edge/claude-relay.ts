import type { ClaudeCodeGrant } from "../../domain/claude-code-grant";
import type {
	McpCallResult,
	McpToolDefinition,
} from "../../domain/claude-code-mcp";
import type {
	TurnBoxEdgeSocketMessage,
	TurnBoxSocketMessage,
} from "../../domain/turn-box-protocol";

/**
 * The MCP bridge of a Claude Code turn whose step runs on a turn runner box
 * (docs/turn-runner-boxes.md, "Claude Code on a box"). No Durable Object is
 * involved (it is billed for wall time, and a busy turn made a call every
 * few seconds):
 *
 * - The Worker holding the call inserts a `claude_call` row and polls it
 *   for the box's reply (a Worker's wall time is not billed).
 * - The Worker end of the box's turn socket (turn-box-socket.ts) sends the
 *   turn's unacked rows over that socket, again every few seconds until the
 *   box acks, and records the box's ack, reply and tool list in Postgres.
 *
 * The box runs each call id once (it keeps the answers, and answers an id it
 * is asked again), so every step here is safe to repeat.
 */

/** An unacked call is sent again at most this often. */
export const CLAUDE_RELAY_RESEND_MS = 5_000;
/** How often the held request reads the row: quick at first, slower for a long tool. */
export function claudeReplyPollMs(waitedMs: number) {
	if (waitedMs < 5_000) return 250;
	if (waitedMs < 60_000) return 500;
	if (waitedMs < 5 * 60_000) return 1_000;
	return 2_000;
}
/** How often a box's socket reads the turn's calls: often while the turn is busy. */
export function claudePumpPollMs(idleMs: number) {
	return idleMs < 60_000 ? 500 : 2_000;
}
/** How many failed reads in a row a held call survives before it is given up. */
const RELAY_RETRIES = 4;

export type ClaudeRelayCall = Pick<
	Extract<TurnBoxEdgeSocketMessage, { t: "claude-call" }>,
	"name" | "args" | "invocationId" | "timeoutMs" | "graceMs"
>;
export type ClaudeCallFrameMessage = Extract<
	TurnBoxEdgeSocketMessage,
	{ t: "claude-call" }
>;

export type RelayIds = { turnId: string; sessionId: string };

/** What the Worker holding a call needs from Postgres. */
export interface ClaudeCallHold {
	insert(
		ids: RelayIds,
		id: string,
		frame: ClaudeCallFrameMessage,
	): Promise<void>;
	reply(ids: RelayIds, id: string): Promise<McpCallResult | null>;
	/** The request gave up: a call the box has not taken is dropped. */
	abandon(ids: RelayIds, id: string): Promise<void>;
	/** The request has its answer. */
	finish(ids: RelayIds, id: string): Promise<void>;
}

/** What the Worker end of a box's socket needs from Postgres. */
export interface ClaudeCallBoxSide {
	take(
		ids: RelayIds,
		options: { force: boolean; resendMs: number },
	): Promise<readonly Record<string, unknown>[]>;
	ack(ids: RelayIds, callIds: readonly string[]): Promise<void>;
	storeReply(ids: RelayIds, id: string, reply: McpCallResult): Promise<void>;
	storeTools(ids: RelayIds, definitions: readonly unknown[]): Promise<void>;
}

const sleep = (ms: number) =>
	new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * In the edge Worker: one relayed call, held here (a stateless request, no
 * duration billed) until the box's answer is in its row. A database error
 * is tried again for the same call (the row is stored once by its id).
 */
export async function relayClaudeCall(
	hold: ClaudeCallHold,
	grant: Pick<ClaudeCodeGrant, "turnId" | "sessionId">,
	call: ClaudeRelayCall,
	options: {
		pause?: (ms: number) => Promise<void>;
		now?: () => number;
		id?: string;
	} = {},
): Promise<McpCallResult> {
	const pause = options.pause ?? sleep;
	const now = options.now ?? Date.now;
	const ids = { turnId: grant.turnId, sessionId: grant.sessionId };
	const id = options.id ?? crypto.randomUUID();
	// Past the box's own timeout and grace (it answers those itself).
	const limitMs = call.timeoutMs + call.graceMs + 60_000;
	const startedAt = now();
	let failures = 0;
	let inserted = false;
	for (;;) {
		try {
			if (!inserted) {
				await hold.insert(ids, id, { t: "claude-call", id, ...call });
				inserted = true;
			}
			const reply = await hold.reply(ids, id);
			if (reply) {
				await hold.finish(ids, id).catch(() => undefined);
				return reply;
			}
			failures = 0;
		} catch (error) {
			console.warn("A relayed Claude call could not read its row.", {
				error: error instanceof Error ? error.name : "unknown",
			});
			if (++failures > RELAY_RETRIES)
				return {
					text: "ytimesy could not reach its database for this tool's answer. Its outcome is unknown; inspect workspace state before retrying.",
					isError: true,
				};
			await pause(500 * failures);
			continue;
		}
		const waited = now() - startedAt;
		if (waited >= limitMs) {
			await hold.abandon(ids, id).catch(() => undefined);
			return {
				text: "The tool's reply timed out. Its outcome is unknown; inspect workspace state and tracked jobs before retrying.",
				isError: true,
			};
		}
		await pause(claudeReplyPollMs(waited));
	}
}

/** In the edge Worker: the run's tools as the box published them (waits briefly for the first list). */
export async function relayedClaudeTools(
	listed: () => Promise<readonly McpToolDefinition[] | null>,
	pause: (ms: number) => Promise<void> = sleep,
): Promise<readonly McpToolDefinition[]> {
	for (let attempt = 0; attempt < 15; attempt++) {
		const tools = await listed().catch(() => null);
		if (tools) return tools;
		await pause(1_000);
	}
	return [];
}

type BoxClaudeMessage = Extract<
	TurnBoxSocketMessage,
	{ t: "claude-tools" | "claude-ack" | "claude-reply" }
>;

/** The box's Claude messages on its turn socket, handled by the relay. */
export function isClaudeRelayBoxMessage(
	parsed: TurnBoxSocketMessage,
): parsed is BoxClaudeMessage {
	return (
		parsed.t === "claude-tools" ||
		parsed.t === "claude-ack" ||
		parsed.t === "claude-reply"
	);
}

/** One Claude message from the box, recorded in Postgres. */
export async function recordClaudeBoxMessage(
	side: ClaudeCallBoxSide,
	ids: RelayIds,
	message: BoxClaudeMessage,
) {
	if (message.t === "claude-tools")
		await side.storeTools(ids, message.definitions);
	else if (message.t === "claude-ack") await side.ack(ids, message.ids);
	else await side.storeReply(ids, message.id, message.reply as McpCallResult);
}

/**
 * Sends a box socket's turn calls over it until the socket closes: all the
 * unacked ones when the box (re)connects, then those not sent in the last
 * few seconds (the box acks; a call it has not acked is sent again).
 */
export async function pumpClaudeCalls(
	side: ClaudeCallBoxSide,
	ids: RelayIds,
	socket: { send(data: string): void },
	state: { closed: () => boolean; lastActivityAt: () => number },
	options: {
		pause?: (ms: number) => Promise<void>;
		now?: () => number;
		log?: (message: string, detail: Record<string, unknown>) => void;
	} = {},
): Promise<void> {
	const pause = options.pause ?? sleep;
	const now = options.now ?? Date.now;
	let force = true;
	let failures = 0;
	while (!state.closed()) {
		try {
			const frames = await side.take(ids, {
				force,
				resendMs: CLAUDE_RELAY_RESEND_MS,
			});
			force = false;
			failures = 0;
			if (state.closed()) return;
			for (const frame of frames) socket.send(JSON.stringify(frame));
		} catch (error) {
			options.log?.("A box socket could not read its Claude calls.", {
				turnId: ids.turnId,
				name: error instanceof Error ? error.name : typeof error,
			});
			if (++failures > 20) return;
		}
		await pause(claudePumpPollMs(now() - state.lastActivityAt()));
	}
}

/** Whether a grant's MCP traffic is relayed to a box. */
export function relaysToBox(grant: ClaudeCodeGrant) {
	return grant.relay === "box";
}
