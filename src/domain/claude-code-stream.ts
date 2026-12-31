import type { ApiAgentEvent } from "./api-agent-event";
import type { ApiTokenUsage } from "./api-token-usage";
import { boxCallRunsOnEdge } from "./claude-box-tools";
import { claudeRetryReason } from "./claude-live-step";
import {
	CLAUDE_ANSWERS_LINE,
	CLAUDE_WORDS_GONE_LINE,
	CLAUDE_WORDS_LINE,
	type ClaudeWordsKind,
	claudeWordsId,
} from "./claude-streamed-words";
import type { CodexUsage } from "./codex-usage";
import type { RetryReason } from "./live-step";
import { knownModelLimits } from "./model-context-windows";

/** The MCP server name Claude Code knows ytimesy's own tools by. */
export const CLAUDE_CODE_MCP_SERVER = "ytimesy";
/** How Claude Code names ytimesy's tools: this prefix, then the tool's own name. */
export const CLAUDE_CODE_MCP_PREFIX = `mcp__${CLAUDE_CODE_MCP_SERVER}__`;
const MCP_PREFIX = CLAUDE_CODE_MCP_PREFIX;

export type ClaudeCodePlanStep = {
	readonly step: string;
	readonly status: "pending" | "in_progress" | "completed";
};

export type ClaudeCodeFailure =
	| "usage-limit"
	| "refused"
	| "rate-limited"
	| "overloaded"
	| "outage"
	| "error";

export type ClaudeCodeResult = {
	readonly ok: boolean;
	readonly subtype: string;
	readonly text: string;
	readonly sessionId: string | null;
	readonly usage: ApiTokenUsage | null;
	/** How many model turns the run took, when the CLI says; 0: it answered nothing (a resumed session's own start). */
	readonly turns?: number;
	/** A run the CLI made about a command that ended, not about the person's prompt. */
	readonly aboutTask?: true;
	/** The model's context window, as Claude Code reports it for this run. */
	readonly contextWindow?: number | null;
	/** The window of each model the run used, by its id. */
	readonly contextWindows?: Readonly<Record<string, number>>;
	readonly failure?: ClaudeCodeFailure;
	readonly resetsAt?: number | null;
};

/** What one stream-json line means for the chat. */
export type ClaudeCodeEffect =
	| { readonly kind: "event"; readonly event: ApiAgentEvent }
	/** Words of a block still being written (claude-streamed-words.ts). */
	| {
			readonly kind: "words";
			readonly id: string;
			readonly of: ClaudeWordsKind;
			readonly from: number;
			readonly text: string;
	  }
	/** The block those words became. */
	| {
			readonly kind: "words-finished";
			readonly id: string;
			readonly of: ClaudeWordsKind;
			readonly text: string;
			readonly seconds: number;
	  }
	| { readonly kind: "words-gone"; readonly ids: readonly string[] }
	| { readonly kind: "plan"; readonly plan: readonly ClaudeCodePlanStep[] }
	| {
			readonly kind: "session";
			readonly sessionId: string;
			/** MCP servers that failed to connect (ytimesy's own tools are then missing). */
			readonly failedMcpServers: readonly string[];
	  }
	| { readonly kind: "result"; readonly result: ClaudeCodeResult }
	/** The next message Claude Code predicts (`--prompt-suggestions`), after the result. */
	| { readonly kind: "suggestion"; readonly text: string }
	/** The context one model call used (its whole input and output), from an assistant line's usage. */
	| { readonly kind: "context"; readonly totalTokens: number }
	/** Claude Code started or finished summarizing its own history. */
	| { readonly kind: "compacting"; readonly active: boolean }
	/** Claude Code asks the model again, or (null) the model answers after all. */
	| { readonly kind: "retrying"; readonly why: RetryReason | null }
	/** Its own count of what fills its context (the answer to get_context_usage). */
	| {
			readonly kind: "context-usage";
			readonly context: ClaudeContext;
			/** The model it counted for, when it says. */
			readonly model?: string;
	  }
	/** Claude Code's own API error, written as an assistant line: never the agent's reply. */
	| {
			readonly kind: "api-error";
			readonly text: string;
			readonly signedOut?: true;
	  };

type Block = Record<string, unknown> & { type?: unknown };

function record(value: unknown): Record<string, unknown> | null {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

function blocks(message: unknown): Block[] {
	const content = record(message)?.content;
	if (typeof content === "string") return [{ type: "text", text: content }];
	return Array.isArray(content)
		? content.filter((block): block is Block => Boolean(record(block)))
		: [];
}

/** A tool result's text: Claude Code sends a string or text parts. */
function resultText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.map((part) => {
			const row = record(part);
			if (row?.type === "text" && typeof row.text === "string") return row.text;
			if (row?.type === "image") return "[image]";
			return "";
		})
		.filter(Boolean)
		.join("\n");
}

const TODO_STATUSES = new Set(["pending", "in_progress", "completed"]);

function todoPlan(input: unknown): ClaudeCodePlanStep[] | null {
	const todos = record(input)?.todos;
	if (!Array.isArray(todos)) return null;
	const plan = todos.flatMap((todo) => {
		const row = record(todo);
		const step = typeof row?.content === "string" ? row.content.trim() : "";
		const status = typeof row?.status === "string" ? row.status : "";
		return step && TODO_STATUSES.has(status)
			? [
					{
						step: step.slice(0, 300),
						status: status as ClaudeCodePlanStep["status"],
					},
				]
			: [];
	});
	return plan.slice(0, 30);
}

function count(value: unknown) {
	return typeof value === "number" && Number.isFinite(value) && value >= 0
		? value
		: 0;
}

/** Claude Code's result usage as the chat's usage record. */
export function claudeCodeUsage(value: unknown): ApiTokenUsage | null {
	const usage = record(value);
	if (!usage) return null;
	const uncached = count(usage.input_tokens);
	const cacheRead = count(usage.cache_read_input_tokens);
	const cacheWrite = count(usage.cache_creation_input_tokens);
	return {
		inputTokens: uncached + cacheRead + cacheWrite,
		outputTokens: count(usage.output_tokens),
		uncachedInputTokens: uncached,
		cacheReadTokens: cacheRead,
		cacheWriteTokens: cacheWrite,
	};
}

/**
 * What one model call put in the context window: everything it read (fresh,
 * cached and newly cached input) and wrote. Null when the line has no usage.
 */
export function claudeCodeContextTokens(usage: unknown): number | null {
	const row = record(usage);
	if (!row) return null;
	const total =
		count(row.input_tokens) +
		count(row.cache_read_input_tokens) +
		count(row.cache_creation_input_tokens) +
		count(row.output_tokens);
	return total > 0 ? total : null;
}

/** The context window Claude Code reports for each model of the run, by its id. */
export function claudeCodeContextWindows(
	modelUsage: unknown,
): Readonly<Record<string, number>> {
	return Object.fromEntries(
		Object.entries(record(modelUsage) ?? {}).flatMap(([model, entry]) => {
			const window = record(entry)?.contextWindow;
			return typeof window === "number" && window > 0 ? [[model, window]] : [];
		}),
	);
}

/** The context window Claude Code reports for the run's model(s): the largest, when it names several. */
export function claudeCodeContextWindow(modelUsage: unknown): number | null {
	const windows = Object.values(claudeCodeContextWindows(modelUsage));
	return windows.length ? Math.max(...windows) : null;
}

/** A reading with the window a run's result names for its model, which is surer than ours. */
export function withReportedWindow(
	context: ClaudeContext,
	model: string | undefined,
	windows: Readonly<Record<string, number>> | undefined,
): ClaudeContext {
	const window =
		model && windows && Object.hasOwn(windows, model)
			? windows[model]
			: undefined;
	return window && window !== context.modelContextWindow
		? { ...context, modelContextWindow: window }
		: context;
}

/** What the CLI says (stream error field and text) when no one is signed in. */
const SIGNED_OUT_TEXT =
	/^\s*(?:Not logged in\b|Please run \/login\b|Invalid API key\b.*\/login)|Not logged in\s*[·-]\s*Please run \/login/i;

/**
 * Claude Code has no login: the CLI's own "Not logged in · Please run
 * /login" (its stream marks it error "authentication_failed"). A signed-in
 * CLI whose token expired says "OAuth token has expired" and is not this.
 */
export function isClaudeCodeSignedOut(text: string, errorField?: unknown) {
	if (SIGNED_OUT_TEXT.test(text.trim())) return true;
	return errorField === "authentication_failed" && /\/login/i.test(text);
}

/** The one line a chat shows when Claude Code is not signed in. */
export const CLAUDE_CODE_SIGNED_OUT_MESSAGE = "Claude Code is not signed in.";

/**
 * Reads `claude auth status --json` output: true or false
 * when it says so, null when it cannot be told (an older CLI, odd output).
 * Only the boolean is kept.
 */
export function claudeAuthFromStatus(stdout: string): boolean | null {
	try {
		const parsed: unknown = JSON.parse(stdout);
		const loggedIn = record(parsed)?.loggedIn;
		if (typeof loggedIn === "boolean") return loggedIn;
	} catch {
		// Not JSON: an older CLI.
	}
	return null;
}

/** Why a finished run failed, from its result text (never shown verbatim). */
export function claudeCodeFailure(text: string): {
	failure: ClaudeCodeFailure;
	resetsAt: number | null;
} {
	if (
		/usage limit|limit reached|out of (extra )?usage|limit will reset|hit your [^\n·]{0,40}limit/i.test(
			text,
		)
	) {
		const epoch = /\|(\d{10})\b/.exec(text)?.[1];
		return {
			failure: "usage-limit",
			resetsAt: epoch ? Number(epoch) * 1000 : null,
		};
	}
	if (
		/\b40[13]\b|authentication_error|permission_error|invalid api key|oauth token|\/login|invalid bearer|token (has )?expired|failed to authenticate/i.test(
			text,
		)
	)
		return { failure: "refused", resetsAt: null };
	if (/API Error: 429\b|rate_limit_error/i.test(text))
		return { failure: "rate-limited", resetsAt: null };
	if (/API Error: 529\b|overloaded/i.test(text))
		return { failure: "overloaded", resetsAt: null };
	if (
		/API Error: 5\d\d\b|api_error|Connection error|Request timed out/i.test(
			text,
		)
	)
		return { failure: "outage", resetsAt: null };
	return { failure: "error", resetsAt: null };
}

/**
 * Claude Code writes a failed model request as an assistant message of its
 * own ("API Error: 403 …", "Failed to authenticate. …"), which the SDK
 * marks with an `error` field. Its text is the run's failure, never the
 * agent's reply.
 */
const API_ERROR_TEXT =
	/^\s*(?:Failed to authenticate\.|API Error(?: \(|:\s*\d{3}\b)|Invalid API key\b|OAuth token (?:has )?expired|Credit balance is too low\b|Please run \/login\b|Not logged in\b)/i;

export function isClaudeCodeApiErrorText(text: string) {
	return API_ERROR_TEXT.test(text);
}

function apiErrorText(event: Record<string, unknown>): string | null {
	const text = blocks(event.message)
		.flatMap((block) =>
			block.type === "text" && typeof block.text === "string"
				? [block.text]
				: [],
		)
		.join("\n")
		.trim();
	if (!text) return null;
	if (typeof event.error === "string" && event.error) return text;
	return isClaudeCodeApiErrorText(text) ? text : null;
}

export type ClaudeContext = NonNullable<CodexUsage["context"]>;

/** The request a running Claude Code answers with its context's breakdown (measured on 2.1.357: under half a second, no model call). */
export const claudeContextRequest = (id: string) =>
	`${JSON.stringify({ type: "control_request", request_id: id, request: { subtype: "get_context_usage" } })}\n`;

/**
 * The total shared out. Claude Code counts a picture as if its data were text,
 * so messages or work can come out many times the whole context: the larger of
 * the two then gets what the others leave. Null when that cannot be told.
 */
function contextParts(raw: {
	readonly total: number;
	readonly messages: number;
	readonly work: number;
	/** At least this much; null when Claude Code did not say. */
	readonly instructions: number | null;
}): NonNullable<ClaudeContext["parts"]> | null {
	const { total, messages, work } = raw;
	const rest = total - messages - work;
	if (rest >= (raw.instructions ?? 0))
		return { instructions: rest, messages, work };
	if (raw.instructions === null) return null;
	const instructions = Math.min(total, raw.instructions);
	const left = total - instructions;
	const smaller = Math.min(messages, work, left);
	return work >= messages
		? { instructions, messages: smaller, work: left - smaller }
		: { instructions, messages: left - smaller, work: smaller };
}

/** Why `maxTokens` is the model's own limit; any other reason is a size to compact at. */
const OWN_LIMIT = new Set(["model-default", "unknown-model"]);

/**
 * The model's window. Claude Code's `maxTokens` is how far it lets the context
 * grow: since 2.1.334 it compacts a 1M model near 400K and says 400000
 * (measured on 2.1.358), and a person can set a size too. Its result names the
 * real window; until then the model's known one stands in.
 */
function windowOf(usage: Record<string, unknown>, limit: number) {
	const source = usage.autocompactSource;
	if (
		typeof source !== "string" ||
		OWN_LIMIT.has(source) ||
		usage.isAutoCompactEnabled === false ||
		typeof usage.model !== "string"
	)
		return limit;
	return Math.max(limit, knownModelLimits(usage.model)?.contextWindow ?? 0);
}

/** Claude Code's breakdown as the context ring shows it; null for any other answer. */
export function claudeContextUsage(value: unknown): ClaudeContext | null {
	const usage = record(value);
	const total = usage?.totalTokens;
	const limit = usage?.maxTokens;
	if (
		!usage ||
		typeof total !== "number" ||
		typeof limit !== "number" ||
		limit <= 0
	)
		return null;
	const counts = record(usage.messageBreakdown);
	const count = (key: string) => {
		const tokens = counts?.[key];
		return typeof tokens === "number" && tokens > 0 ? tokens : 0;
	};
	const listed = Array.isArray(usage.categories)
		? usage.categories.map(record).find((one) => one?.name === "Messages")
		: null;
	const conversation = listed?.tokens;
	const parts = counts
		? contextParts({
				total,
				messages: count("userMessageTokens") + count("assistantMessageTokens"),
				work: count("toolCallTokens") + count("toolResultTokens"),
				instructions:
					typeof conversation === "number"
						? Math.max(0, total - conversation) + count("attachmentTokens")
						: null,
			})
		: null;
	const line = usage.autoCompactThreshold;
	return {
		last: { totalTokens: total },
		modelContextWindow: windowOf(usage, limit),
		...(usage.isAutoCompactEnabled !== false &&
		typeof line === "number" &&
		line > 0
			? { compactAtTokens: line }
			: {}),
		...(parts ? { parts } : {}),
	};
}

/** What a /compact turn says: Claude Code itself says nothing. (Its own totals leave its instructions out, so they would not match the ring.) */
export const COMPACTED_LINE = "Compacted the conversation.";

/**
 * One stream-json line's effects. `lineKey` (the line's byte offset in the
 * run's output) makes text and reasoning ids stable when a step re-reads a
 * line after a restart. Subagent traffic (Claude Code's own Task tool) has a
 * parent tool id and stays inside that tool's card. ytimesy's own MCP tools
 * show from the bridge that runs them, never twice.
 */
export function claudeCodeEffects(
	line: string,
	lineKey: string,
	context: {
		readonly toolName: (id: string) => string | undefined;
		/**
		 * ytimesy tools the run's runner box served itself (claude-box-tools.ts):
		 * no bridge call shows them, so their calls are shown from here. Calls
		 * the box handed to the edge are shown by the bridge as before.
		 */
		readonly boxTools?: ReadonlySet<string>;
	},
): ClaudeCodeEffect[] {
	let parsed: unknown;
	try {
		parsed = JSON.parse(line);
	} catch {
		return [];
	}
	const event = record(parsed);
	if (!event) return [];
	if (event.type === "control_response") {
		const answer = record(record(event.response)?.response);
		const context = claudeContextUsage(answer);
		return context
			? [
					{
						kind: "context-usage",
						context,
						...(typeof answer?.model === "string"
							? { model: answer.model }
							: {}),
					},
				]
			: [];
	}
	if (event.type === "system" && event.subtype === "api_retry") {
		const why = claudeRetryReason(event);
		return why ? [{ kind: "retrying", why }] : [];
	}
	if (event.type === CLAUDE_ANSWERS_LINE)
		return [{ kind: "retrying", why: null }];
	if (event.type === "system" && event.subtype === "status")
		return event.status === "compacting"
			? [{ kind: "compacting", active: true }]
			: "compact_result" in event
				? [{ kind: "compacting", active: false }]
				: [];
	if (event.type === "system" && event.subtype === "init") {
		const sessionId =
			typeof event.session_id === "string" ? event.session_id : null;
		if (!sessionId) return [];
		const servers = Array.isArray(event.mcp_servers) ? event.mcp_servers : [];
		return [
			{
				kind: "session",
				sessionId,
				failedMcpServers: servers.flatMap((server) => {
					const row = record(server);
					return row &&
						typeof row.name === "string" &&
						row.status !== "connected"
						? [row.name]
						: [];
				}),
			},
		];
	}
	if (event.type === "prompt_suggestion")
		return typeof event.suggestion === "string"
			? [{ kind: "suggestion", text: event.suggestion }]
			: [];
	if (event.type === "result") {
		const text = typeof event.result === "string" ? event.result : "";
		const ok =
			event.is_error !== true &&
			event.subtype === "success" &&
			!isClaudeCodeApiErrorText(text);
		const failure = ok ? null : claudeCodeFailure(text);
		return [
			{
				kind: "result",
				result: {
					ok,
					subtype: typeof event.subtype === "string" ? event.subtype : "",
					text,
					sessionId:
						typeof event.session_id === "string" ? event.session_id : null,
					usage: claudeCodeUsage(event.usage),
					contextWindow: claudeCodeContextWindow(event.modelUsage),
					contextWindows: claudeCodeContextWindows(event.modelUsage),
					...(typeof event.num_turns === "number"
						? { turns: event.num_turns }
						: {}),
					...((event.origin as { kind?: unknown } | null | undefined)?.kind ===
					"task-notification"
						? { aboutTask: true as const }
						: {}),
					...(failure
						? { failure: failure.failure, resetsAt: failure.resetsAt }
						: {}),
				},
			},
		];
	}
	if (event.type === CLAUDE_WORDS_LINE)
		return typeof event.text === "string" && typeof event.from === "number"
			? [
					{
						kind: "words",
						id: claudeWordsId(event.message, event.block),
						of: event.kind === "reasoning" ? "reasoning" : "text",
						from: event.from,
						text: event.text,
					},
				]
			: [];
	if (event.type === CLAUDE_WORDS_GONE_LINE)
		return Array.isArray(event.blocks)
			? [
					{
						kind: "words-gone",
						ids: event.blocks.map((block) =>
							claudeWordsId(event.message, block),
						),
					},
				]
			: [];
	if (event.parent_tool_use_id) return [];
	if (event.type === "assistant") {
		const failed = apiErrorText(event);
		if (failed)
			return [
				{
					kind: "api-error",
					text: failed.slice(0, 2000),
					...(isClaudeCodeSignedOut(failed, event.error)
						? { signedOut: true as const }
						: {}),
				},
			];
		const effects: ClaudeCodeEffect[] = [];
		const written = record(event[CLAUDE_WORDS_LINE]);
		blocks(event.message).forEach((block, index) => {
			const id = `cc-${lineKey}-${index}`;
			const text = block.type === "text" ? block.text : block.thinking;
			if (
				written &&
				(block.type === "text" || block.type === "thinking") &&
				typeof text === "string"
			) {
				effects.push({
					kind: "words-finished",
					id: claudeWordsId(record(event.message)?.id, written.block),
					of: block.type === "text" ? "text" : "reasoning",
					text,
					seconds: count(written.seconds),
				});
				return;
			}
			if (block.type === "text" && typeof block.text === "string") {
				if (block.text.trim())
					effects.push({
						kind: "event",
						event: { type: "text-delta", id, text: block.text },
					});
			} else if (
				block.type === "thinking" &&
				typeof block.thinking === "string" &&
				block.thinking.trim()
			) {
				effects.push(
					{
						kind: "event",
						event: { type: "reasoning-delta", id, text: block.thinking },
					},
					{
						kind: "event",
						event: { type: "reasoning-end", id, durationSeconds: 0 },
					},
				);
			} else if (
				block.type === "tool_use" &&
				typeof block.id === "string" &&
				typeof block.name === "string"
			) {
				if (block.name.startsWith(MCP_PREFIX)) {
					const name = block.name.slice(MCP_PREFIX.length);
					if (context.boxTools?.has(name) && !boxCallRunsOnEdge(block.input))
						effects.push({
							kind: "event",
							event: {
								type: "tool-call",
								id: block.id,
								name,
								input: block.input ?? {},
							},
						});
					return;
				}
				if (block.name === "TodoWrite") {
					const plan = todoPlan(block.input);
					if (plan?.length) effects.push({ kind: "plan", plan });
					return;
				}
				effects.push({
					kind: "event",
					event: {
						type: "tool-call",
						id: block.id,
						name: block.name,
						input: block.input ?? {},
					},
				});
			}
		});
		const contextTokens = claudeCodeContextTokens(record(event.message)?.usage);
		if (contextTokens !== null)
			effects.push({ kind: "context", totalTokens: contextTokens });
		return effects;
	}
	if (event.type === "user") {
		return blocks(event.message).flatMap((block): ClaudeCodeEffect[] => {
			if (block.type !== "tool_result" || typeof block.tool_use_id !== "string")
				return [];
			const name = context.toolName(block.tool_use_id);
			// A call the chat never showed (ytimesy's own tools, TodoWrite).
			if (!name) return [];
			return [
				{
					kind: "event",
					event: {
						type: "tool-result",
						id: block.tool_use_id,
						name,
						output: resultText(block.content),
						...(block.is_error === true ? { failed: true } : {}),
					},
				},
			];
		});
	}
	return [];
}

type PromptMessage = { readonly role: string; readonly content: unknown };

function messageText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.map((part) => {
			const row = record(part);
			if (row?.type === "text" && typeof row.text === "string") return row.text;
			if (row?.type === "image" || row?.type === "file")
				return "[An attached file is in the chat's attachments folder.]";
			return "";
		})
		.filter(Boolean)
		.join("\n\n");
}

const HISTORY_CHARACTERS = 40_000;

/** The prompt that goes on with a request whose CLI was interrupted from outside, in the same session. */
export const PICK_UP_NOTE =
	"You were cut off in the middle of the last request. The person did not stop you: the process was interrupted from outside. First check what the step that was cut off already did, then go on with the request from there. Do not repeat what is done.";

/** Added to a prompt whose chat has a request that never finished. */
export const UNFINISHED_REQUEST_NOTE =
	"The previous request did not finish (the person stopped it, or the app closed). Do not resume or re-run it unless they ask again.";

/**
 * A request the person stopped (or the app closed on) has no answer after it,
 * so the next prompt would send it again with the new message, and a resumed
 * Claude Code session still holds its half-run tool call. Keep only the
 * newest user message as the request and say once that the earlier one did
 * not finish. A chat whose earlier requests were all answered is unchanged.
 */
export function withoutUnfinishedRequests<Message extends PromptMessage>(
	messages: readonly Message[],
): { readonly messages: readonly Message[]; readonly unfinished: boolean } {
	let lastAnswer = messages.length - 1;
	while (lastAnswer >= 0 && messages[lastAnswer]?.role !== "assistant")
		lastAnswer--;
	const asked = messages
		.slice(lastAnswer + 1)
		.filter((message) => message.role === "user");
	if (asked.length < 2) return { messages, unfinished: false };
	const newest = asked[asked.length - 1] as Message;
	return {
		messages: [...messages.slice(0, lastAnswer + 1), newest],
		unfinished: true,
	};
}

/**
 * What a run sends Claude Code on stdin: the user messages since the last
 * answer. A run that cannot resume an earlier session (the chat's first
 * Claude Code turn, a switch from another model, a lost transcript) also
 * gets the conversation so far, newest last, bounded.
 */
export function claudeCodePrompt(
	messages: readonly PromptMessage[],
	resuming: boolean,
): string {
	let lastAnswer = messages.length - 1;
	while (lastAnswer >= 0 && messages[lastAnswer]?.role !== "assistant")
		lastAnswer--;
	const request = messages
		.slice(lastAnswer + 1)
		.filter((message) => message.role === "user")
		.map((message) => messageText(message.content).trim())
		.filter(Boolean)
		.join("\n\n");
	if (resuming || lastAnswer < 0) return request;
	const earlier: string[] = [];
	let used = 0;
	for (
		let index = lastAnswer;
		index >= 0 && used < HISTORY_CHARACTERS;
		index--
	) {
		const message = messages[index];
		if (!message || (message.role !== "user" && message.role !== "assistant"))
			continue;
		const text = messageText(message.content).trim();
		if (!text) continue;
		const entry =
			`${message.role === "user" ? "User" : "Assistant"}: ${text}`.slice(
				0,
				HISTORY_CHARACTERS - used,
			);
		used += entry.length;
		earlier.unshift(entry);
	}
	return earlier.length
		? `Earlier in this chat, for context:\n\n${earlier.join("\n\n")}\n\nThe request now:\n\n${request}`
		: request;
}

/** Claude Code's per-project directory name for a working directory. */
export function claudeCodeProjectDirectory(cwd: string) {
	return cwd.replace(/[^a-zA-Z0-9]/g, "-");
}

/** Claude Code session ids are UUIDs; anything else is never used in a path. */
export function isClaudeCodeSessionId(value: unknown): value is string {
	return (
		typeof value === "string" &&
		/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)
	);
}

/** ytimesy's MCP tool name as Claude Code calls it. */
export function claudeCodeMcpToolName(name: string) {
	return `${MCP_PREFIX}${name}`;
}
