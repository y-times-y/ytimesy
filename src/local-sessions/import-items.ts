/**
 * A local coding-agent session as a chat's own items: every message, tool call
 * and result the agent recorded, mapped onto the cards the timeline already
 * renders (command, file change, tool call, reasoning), in the order and with
 * the times the source stored. Also the history the model reads on the next
 * turn, budgeted (newest kept).
 *
 * Reads one session, once, in whatever process calls it (the app runs it in a
 * worker thread). Nothing here touches the network or a credential file; every
 * string is passed through the secret redaction before it leaves.
 */
import os from "node:os";
import { redactSecrets } from "../domain/redact-secrets.ts";
import type {
	FileChangeEntry,
	SessionItem,
	ToolActivityStatus,
} from "../domain/session-item.ts";
import { type TranscriptEvent, transcriptEvents } from "./full-transcript.ts";
import { trimToBudget } from "./handoff-helpers.ts";
import { readSession } from "./index.ts";
import { skippedLineCount, withLineLimit, withSharedReads } from "./io.ts";
import { createToolCall } from "./tool-calls.ts";
import type { AgentTool, SessionRef, Turn } from "./types.ts";

/** Tool outputs and inputs kept per call in the thread; the rest is cut with a note. */
export const IMPORT_OUTPUT_CHARS = 6000;
/** Tool output kept for all but the newest IMPORT_RECENT_EVENTS events of a session. */
export const IMPORT_OLD_OUTPUT_CHARS = 1500;
export const IMPORT_RECENT_EVENTS = 1500;
export const IMPORT_INPUT_CHARS = 2000;
export const IMPORT_PREVIEW_CHARS = 2400;
/**
 * Newest events imported from one session; older ones are left out with a note.
 * Events are every message, thought, tool call and tool result, so a session of a
 * few hundred messages with heavy tool use is thousands of events: the bound is
 * only a safety against a runaway file, far above any real session, and the
 * person's first message must never be the thing it cuts.
 */
export const IMPORT_MAX_EVENTS = 40_000;
/** Characters of history the model is given on the next turn. */
export const IMPORT_MODEL_BUDGET_CHARS = 120_000;
/** Characters of one tool result in the model's history. */
const MODEL_TOOL_OUTPUT_CHARS = 600;

const AGENT_NAMES: Record<string, string> = {
	claude: "Claude Code",
	codex: "Codex",
	opencode: "OpenCode",
	pi: "Pi",
	grok: "Grok",
	gemini: "Gemini CLI",
	"cursor-agent": "Cursor",
	cursor: "Cursor",
};

export const agentName = (tool: AgentTool) => AGENT_NAMES[tool] ?? tool;

/** A message of the model's history (the shape the AI SDK takes as plain text). */
export type ImportedModelMessage = {
	readonly role: "user" | "assistant";
	readonly content: string;
};

export type ImportedHistory = {
	readonly tool: AgentTool;
	readonly title: string | null;
	/** The model the session last used, as its source names it; null when it does not say. */
	readonly model: string | null;
	/** User and assistant messages in what was imported. */
	readonly messageCount: number;
	readonly items: readonly SessionItem[];
	readonly messages: readonly ImportedModelMessage[];
	/** ISO times of the first and last event, when the source records them. */
	readonly startedAt: string | null;
	readonly lastAt: string | null;
	/** Events before the cap that were left out. */
	readonly leftOutEvents: number;
	/** The model's history is shorter than the thread (the budget cut older turns). */
	readonly trimmedForModel: boolean;
	/** A tool result was cut at the cap, somewhere. */
	readonly cutOutputs: number;
	readonly unparsedRecords: number;
};

/**
 * Git commit ids and sha256 digests (a whole hex word of 40 or 64) are
 * identifiers, not secrets: redactSecrets would mask them as "long opaque
 * strings". They are set aside while it runs and put back. A hex run that is
 * part of a token (`sk-<hex>`, `key_<hex>`, `a1b2…=`) is not a whole word, so
 * it is still masked.
 */
const HASH_WORD =
	/(?<![A-Za-z0-9_+/=-])(?:[0-9a-f]{64}|[0-9a-f]{40})(?![A-Za-z0-9_+/=-])/g;

export function redactForImport(text: string): string {
	const held: string[] = [];
	const masked = text.replace(HASH_WORD, (hash) => {
		held.push(hash);
		return `⟦hash${held.length - 1}⟧`;
	});
	return redactSecrets(masked, Number.MAX_SAFE_INTEGER).replace(
		/⟦hash(\d+)⟧/g,
		(_match, index: string) => held[Number(index)] ?? "",
	);
}

const clean = redactForImport;

/** A line of a transcript longer than this is never decoded: the import skips it (see withLineLimit). */
export const IMPORT_MAX_LINE_BYTES = 1024 * 1024;
/** A tool input longer than this is shortened before its redaction and its preview. */
const IMPORT_RAW_INPUT_CHARS = 100_000;

/**
 * A long text is shortened before the redaction runs over it (the masking
 * patterns are the slow part on a multi-megabyte tool output): twice what the
 * cut keeps, middle left out. A secret that straddles the cut here lies in the
 * middle the later cut removes, so nothing partly masked is kept.
 */
function cleanThenCut(text: string, max: number, total = text.length) {
	const wide = max * 2;
	const pre = text.length > wide + 200 ? cut(text, wide, total).text : text;
	return cut(clean(pre), max, total);
}

/** Output kept per event while a session is read: more than any cut keeps, so the buffer of events stays small. */
const BUFFERED_OUTPUT_CHARS = IMPORT_OUTPUT_CHARS * 2;
type BufferedEvent = TranscriptEvent & { readonly total?: number };

/** A long tool output or thought is shortened as it is buffered (a session of tens of thousands of events must not hold every byte of every output). */
function shrunk(event: TranscriptEvent): BufferedEvent {
	if (
		(event.type === "tool_result" || event.type === "thinking") &&
		(event.type === "tool_result" ? event.output : event.text).length >
			BUFFERED_OUTPUT_CHARS + 200
	) {
		const full = event.type === "tool_result" ? event.output : event.text;
		const text = cut(full, BUFFERED_OUTPUT_CHARS).text;
		return {
			...event,
			...(event.type === "tool_result" ? { output: text } : { text }),
			total: full.length,
		};
	}
	return event;
}

/** `total`: how long the text was before an earlier cut (the note says how much is left out of the original). */
function cut(
	text: string,
	max: number,
	total = text.length,
): { text: string; cut: boolean } {
	if (text.length <= max) return { text, cut: false };
	const head = Math.floor(max * 0.7);
	const tail = max - head;
	return {
		text: `${text.slice(0, head)}\n[… ${total - max} characters left out]\n${text.slice(-tail)}`,
		cut: true,
	};
}

function ms(at: string | undefined): number | undefined {
	if (!at) return undefined;
	const value = Date.parse(at);
	return Number.isNaN(value) ? undefined : value;
}

function parseObject(text: string): Record<string, unknown> | undefined {
	try {
		const value = JSON.parse(text);
		return value && typeof value === "object" && !Array.isArray(value)
			? (value as Record<string, unknown>)
			: undefined;
	} catch {
		return undefined;
	}
}

const lines = (text: string) => (text ? text.split("\n").length : 0);
const str = (value: unknown) => (typeof value === "string" ? value : undefined);

/** Old and new text of an edit call, or the content of a write, as a small diff preview. */
function previewOf(
	input: string,
	kind: "edit" | "write",
): { preview: string | null; additions: number; deletions: number } {
	const object = parseObject(input);
	const oldText =
		str(object?.old_string) ?? str(object?.old_str) ?? str(object?.oldText);
	const newText =
		str(object?.new_string) ??
		str(object?.new_str) ??
		str(object?.newText) ??
		(kind === "write"
			? (str(object?.content) ?? str(object?.file_text) ?? str(object?.text))
			: undefined);
	if (newText !== undefined || oldText !== undefined) {
		const minus = oldText
			? oldText
					.split("\n")
					.map((line) => `-${line}`)
					.join("\n")
			: "";
		const plus = newText
			? newText
					.split("\n")
					.map((line) => `+${line}`)
					.join("\n")
			: "";
		const body = [minus, plus].filter(Boolean).join("\n");
		return {
			preview: cut(body, IMPORT_PREVIEW_CHARS).text,
			additions: lines(newText ?? ""),
			deletions: lines(oldText ?? ""),
		};
	}
	if (input.includes("*** Begin Patch")) {
		const body = input.split("\n");
		return {
			preview: cut(input, IMPORT_PREVIEW_CHARS).text,
			additions: body.filter((line) => line.startsWith("+")).length,
			deletions: body.filter((line) => line.startsWith("-")).length,
		};
	}
	return { preview: null, additions: 0, deletions: 0 };
}

type Pending = {
	readonly index: number;
	readonly kind: "shell" | "edit" | "write" | "web" | "tool";
	readonly name: string;
};

/**
 * Maps the events of one session. `events` is read once; only the newest
 * IMPORT_MAX_EVENTS are kept (a long session is cut at the front, with a note).
 */
export function mapEventsToItems(
	events: Iterable<TranscriptEvent>,
	context: {
		readonly tool: AgentTool;
		readonly cwd: string;
		/** Lines the reader skipped as too long: a call left without a result is then not shown as failed. */
		readonly skippedLines?: () => number;
	},
) {
	const buffer: BufferedEvent[] = [];
	let total = 0;
	for (const event of events) {
		if (event.type === "image") continue;
		buffer.push(shrunk(event));
		total++;
		if (buffer.length > IMPORT_MAX_EVENTS * 2)
			buffer.splice(0, buffer.length - IMPORT_MAX_EVENTS);
	}
	const kept = buffer.slice(-IMPORT_MAX_EVENTS);
	const leftOutEvents = total - kept.length;

	const items: SessionItem[] = [];
	const pendingById = new Map<string, Pending>();
	const pendingOrder: Pending[] = [];
	let counter = 0;
	let cutOutputs = 0;
	let messageCount = 0;
	let firstAt: string | undefined;
	let lastAt: string | undefined;
	let userIndex: number | null = null;
	let lastEventMs: number | undefined;
	const id = (kind: string) => `imp-${++counter}-${kind}`;
	const setItem = (index: number, update: Partial<SessionItem>) => {
		items[index] = { ...items[index], ...update } as SessionItem;
	};
	/** Closes the user message's timing at the last event before the next one. */
	const closeUser = () => {
		if (userIndex === null) return;
		const item = items[userIndex];
		if (item?.kind === "userMessage" && item.timing) {
			const end = lastEventMs ?? item.timing.startedAt;
			setItem(userIndex, {
				timing: { startedAt: item.timing.startedAt, completedAt: end },
			} as Partial<SessionItem>);
		}
	};

	for (const [position, event] of kept.entries()) {
		// Older tool output is kept shorter: the chat opens on the newest events,
		// and a long session's thread must stay a size the app can hand around.
		const outputChars =
			position < kept.length - IMPORT_RECENT_EVENTS
				? IMPORT_OLD_OUTPUT_CHARS
				: IMPORT_OUTPUT_CHARS;
		if (event.at) {
			firstAt ??= event.at;
			lastAt = event.at;
		}
		const stamp = ms(event.at);
		switch (event.type) {
			case "message": {
				// Context the tool injected (system reminders, project instructions) is not the person's message.
				if (event.injected) break;
				const text = clean(event.text).trim();
				if (!text) break;
				messageCount++;
				if (event.role === "user") {
					closeUser();
					items.push({
						kind: "userMessage",
						id: id("user") as never,
						text,
						...(stamp !== undefined
							? { timing: { startedAt: stamp, completedAt: stamp } }
							: {}),
					} as SessionItem);
					userIndex = items.length - 1;
				} else {
					items.push({
						kind: "agentMessage",
						id: id("agent") as never,
						text,
					} as SessionItem);
				}
				break;
			}
			case "thinking": {
				const shown = cleanThenCut(
					event.text,
					outputChars,
					(event as BufferedEvent).total,
				).text.trim();
				if (!shown) break;
				items.push({
					kind: "reasoning",
					id: id("reasoning") as never,
					summaries: [shown],
					durationSeconds: 0,
				} as SessionItem);
				break;
			}
			case "compaction": {
				const text = clean(event.text).trim();
				if (!text) break;
				items.push({
					kind: "notice",
					id: id("compaction") as never,
					message: `${agentName(context.tool)} summarized the earlier conversation here.`,
				} as SessionItem);
				break;
			}
			case "tool_call": {
				const call = createToolCall({ name: event.name, input: event.input });
				// Inputs are redacted whole up to a size (an edit's JSON is read
				// next); a larger one (a file written in one call) keeps its ends.
				const input = clean(
					event.input.length > IMPORT_RAW_INPUT_CHARS
						? cut(event.input, IMPORT_RAW_INPUT_CHARS).text
						: event.input,
				);
				const index = items.length;
				let pending: Pending;
				if (call.kind === "shell") {
					items.push({
						kind: "commandExecution",
						id: id("command") as never,
						command: clean(
							call.command ??
								// Some tools record the command line as plain text, with the folder after a "# cwd:" line.
								((event.input.split(/\n# cwd: /)[0] ?? event.input).trim() ||
									call.name),
						),
						cwd: context.cwd,
						status: "inProgress",
						output: null,
						exitCode: null,
					} as SessionItem);
					pending = { index, kind: "shell", name: event.name };
				} else if (call.kind === "edit" || call.kind === "write") {
					const shown = previewOf(input, call.kind);
					const paths = call.paths.length ? call.paths : call.changedPaths;
					const changes: FileChangeEntry[] = (
						paths.length ? paths : [event.name]
					).map((path, position) => ({
						path,
						change: call.kind === "write" ? "add" : "update",
						additions: position === 0 ? shown.additions : 0,
						deletions: position === 0 ? shown.deletions : 0,
						preview: position === 0 ? shown.preview : null,
					}));
					items.push({
						kind: "fileChange",
						id: id("change") as never,
						status: "inProgress",
						changes,
					} as SessionItem);
					pending = { index, kind: call.kind, name: event.name };
				} else if (/web.?(search|fetch)/i.test(event.name)) {
					const object = parseObject(event.input);
					items.push({
						kind: "webSearch",
						id: id("web") as never,
						query:
							str(object?.query) ?? str(object?.url) ?? str(object?.q) ?? null,
					} as SessionItem);
					pending = { index, kind: "web", name: event.name };
				} else {
					const shown = cut(input, IMPORT_INPUT_CHARS);
					items.push({
						kind: "dynamicToolCall",
						id: id("tool") as never,
						tool: event.name,
						input: shown.text,
						status: "inProgress" as never,
					} as SessionItem);
					pending = { index, kind: "tool", name: event.name };
				}
				pendingOrder.push(pending);
				if (event.callId) pendingById.set(event.callId, pending);
				break;
			}
			case "tool_result": {
				const pending =
					(event.callId ? pendingById.get(event.callId) : undefined) ??
					(event.callId === undefined ? pendingOrder.at(-1) : undefined);
				if (!pending) break;
				const order = pendingOrder.indexOf(pending);
				if (order !== -1) pendingOrder.splice(order, 1);
				if (event.callId) pendingById.delete(event.callId);
				const failed =
					event.isError === true ||
					(event.exitCode !== undefined && event.exitCode !== 0);
				const status: ToolActivityStatus = failed ? "failed" : "completed";
				const shown = cleanThenCut(
					event.output,
					outputChars,
					(event as BufferedEvent).total,
				);
				if (shown.cut) cutOutputs++;
				if (pending.kind === "shell")
					setItem(pending.index, {
						status,
						output: shown.text || null,
						exitCode: event.exitCode ?? (failed ? 1 : 0),
					} as Partial<SessionItem>);
				else if (pending.kind === "edit" || pending.kind === "write")
					setItem(pending.index, { status } as Partial<SessionItem>);
				else if (pending.kind === "tool")
					setItem(pending.index, {
						status: failed ? "failed" : "completed",
						output: shown.text,
						...(shown.cut ? { truncated: true } : {}),
					} as Partial<SessionItem>);
				break;
			}
		}
		if (stamp !== undefined) lastEventMs = stamp;
	}
	closeUser();
	// A call with no result (the session ended there) did not finish; when very
	// long lines were skipped, its result may have been one of them.
	const skippedLines = context.skippedLines?.() ?? 0;
	cutOutputs += skippedLines;
	for (const pending of pendingOrder) {
		const item = items[pending.index];
		if (item && "status" in item && item.status === "inProgress")
			setItem(pending.index, {
				status: skippedLines > 0 ? "completed" : "failed",
			} as Partial<SessionItem>);
	}
	return {
		items,
		messageCount,
		firstAt: firstAt ?? null,
		lastAt: lastAt ?? null,
		leftOutEvents,
		cutOutputs,
	};
}

function turnToModelText(turn: Turn): string {
	const parts: string[] = [];
	if (turn.text.trim()) parts.push(turn.text.trim());
	for (const call of turn.toolCalls) {
		const what =
			call.kind === "shell"
				? `ran \`${call.command ?? call.name}\`${call.exitCode !== undefined ? ` (exit ${call.exitCode})` : ""}`
				: call.paths.length
					? `${call.kind === "other" ? call.name : call.kind} ${call.paths.slice(0, 3).join(", ")}`
					: call.name;
		const output = call.output?.trim();
		parts.push(
			output
				? `[${what}]\n${cut(output, MODEL_TOOL_OUTPUT_CHARS).text}`
				: `[${what}]`,
		);
	}
	return parts.join("\n\n");
}

/** The model's history: the session's turns cut to the budget (newest kept), as plain messages. */
export function modelHistory(
	turns: Turn[],
	tool: AgentTool,
	budgetChars = IMPORT_MODEL_BUDGET_CHARS,
): { messages: ImportedModelMessage[]; trimmed: boolean } {
	const usable = turns.filter(
		(turn) => turn.text.trim() || turn.toolCalls.length,
	);
	const kept = trimToBudget(usable, budgetChars);
	const trimmed = kept.some((turn) => turn.synthetic === "trim-digest");
	const messages: ImportedModelMessage[] = [];
	const push = (role: "user" | "assistant", content: string) => {
		const text = clean(content).trim();
		if (!text) return;
		const last = messages.at(-1);
		if (last?.role === role)
			messages[messages.length - 1] = {
				role,
				content: `${last.content}\n\n${text}`,
			};
		else messages.push({ role, content: text });
	};
	for (const turn of kept) {
		if (turn.synthetic === "compaction-summary")
			push("user", `Summary of the earlier conversation:\n${turn.text}`);
		else if (turn.synthetic === "trim-digest")
			push("user", `Earlier history was trimmed.\n${turn.text}`);
		else push(turn.role, turnToModelText(turn));
	}
	const intro = `This conversation continues a ${agentName(tool)} session from this computer. The messages below are its history.`;
	if (messages[0]?.role === "user")
		messages[0] = {
			role: "user",
			content: `${intro}\n\n${messages[0].content}`,
		};
	else messages.unshift({ role: "user", content: intro });
	return { messages, trimmed };
}

/** Reads a session (full transcript, once) into a thread and the model's history. */
export function buildImportedHistory(
	ref: SessionRef,
	options: { home?: string; budgetChars?: number } = {},
): ImportedHistory {
	const home = options.home ?? os.homedir();
	const budget = options.budgetChars ?? IMPORT_MODEL_BUDGET_CHARS;
	const { mapped, session } = withSharedReads(() => {
		const { value: mapped } = withLineLimit(IMPORT_MAX_LINE_BYTES, () =>
			mapEventsToItems(transcriptEvents(ref, home, true), {
				tool: ref.tool,
				cwd: ref.cwd,
				skippedLines: skippedLineCount,
			}),
		);
		// The model reads the newest part only: a long transcript is read from its
		// end, as far as the budget needs (with slack for turns that carry no text).
		return {
			mapped,
			session: readSession(ref, { budgetChars: budget * 3 }, home),
		};
	});
	const history = modelHistory(session.turns, ref.tool, budget);
	const name = agentName(ref.tool);
	const when = mapped.firstAt
		? new Date(mapped.firstAt).toLocaleDateString("en-US", {
				month: "short",
				day: "numeric",
				year: "numeric",
			})
		: null;
	const header: SessionItem = {
		kind: "notice",
		id: "imp-0-header" as never,
		message: `Imported from ${name}${when ? `, started ${when}` : ""}. ${mapped.messageCount} messages.`,
		...(mapped.firstAt && ms(mapped.firstAt) !== undefined
			? { timing: { startedAt: ms(mapped.firstAt) as number } }
			: {}),
	};
	const notes: SessionItem[] = [];
	if (mapped.leftOutEvents > 0)
		notes.push({
			kind: "notice",
			id: "imp-0-left-out" as never,
			message: "Earlier history was left out because the session is very long.",
		});
	if (history.trimmed)
		notes.push({
			kind: "notice",
			id: "imp-0-trimmed" as never,
			message:
				"The agent sees the latest history. Earlier history was trimmed.",
		});
	return {
		tool: ref.tool,
		title: session.title?.trim() || null,
		model: session.model?.trim() || null,
		messageCount: mapped.messageCount,
		items: [header, ...notes, ...mapped.items],
		messages: history.messages,
		startedAt: mapped.firstAt,
		lastAt: mapped.lastAt,
		leftOutEvents: mapped.leftOutEvents,
		trimmedForModel: history.trimmed,
		cutOutputs: mapped.cutOutputs,
		unparsedRecords: session.unparsedRecords,
	};
}
