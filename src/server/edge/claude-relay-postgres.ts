import type { McpToolDefinition } from "../../domain/claude-code-mcp";
import {
	abandonClaudeCall,
	ackClaudeCalls,
	claudeCallReply,
	claudeTools,
	finishClaudeCall,
	insertClaudeCall,
	storeClaudeReply,
	storeClaudeTools,
	takeUnsentClaudeCalls,
} from "../adapters/claude-call-store";
import type { ClaudeCallBoxSide, ClaudeCallHold } from "./claude-relay";

type Scope = <T>(run: () => Promise<T>) => Promise<T>;

/** The held request's reads and writes: each in its own short database scope (nothing stays open while a tool runs). */
export function claudeCallHold(scope: Scope): ClaudeCallHold {
	return {
		insert: (ids, id, frame) => scope(() => insertClaudeCall(ids, id, frame)),
		reply: (ids, id) => scope(() => claudeCallReply(ids, id)),
		abandon: (ids, id) => scope(() => abandonClaudeCall(ids, id)),
		finish: (ids, id) => scope(() => finishClaudeCall(ids, id)),
	};
}

/** The box socket's side, in the box request's own scopes. */
export function claudeCallBoxSide(scope: Scope): ClaudeCallBoxSide {
	return {
		take: (ids, options) => scope(() => takeUnsentClaudeCalls(ids, options)),
		ack: (ids, callIds) => scope(() => ackClaudeCalls(ids, callIds)),
		storeReply: (ids, id, reply) =>
			scope(() => storeClaudeReply(ids, id, reply)),
		storeTools: (ids, definitions) =>
			scope(() => storeClaudeTools(ids, definitions)),
	};
}

/** The tools the box published for a turn (null before its first list). */
export function listedClaudeTools(
	scope: Scope,
	ids: { turnId: string; sessionId: string },
) {
	return scope(() => claudeTools(ids) as Promise<McpToolDefinition[] | null>);
}
