/**
 * ACP `session/update` notifications as the chat's events (the same events
 * the Claude Code route makes from stream-json, claude-code-stream.ts), one
 * mapper for every ACP agent. Pure: it reads loosely typed updates (an agent
 * may send fields we do not know) and never throws on a shape it does not
 * understand.
 *
 * Tool calls are shown as the tools the chat's cards already know (Bash,
 * Read, Write, Edit, Glob, Grep) so a command or an edit reads the same on
 * every route. Token usage is not mapped: ACP has per-turn usage only as a
 * draft, so the route shows no tokens rather than zero.
 */
import type { ApiAgentEvent } from "./api-agent-event";

type Row = Record<string, unknown>;

function row(value: unknown): Row | null {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Row)
		: null;
}

function text(value: unknown): string {
	return typeof value === "string" ? value : "";
}

export type AcpPlanStep = {
	readonly step: string;
	readonly status: "pending" | "in_progress" | "completed";
};

export type AcpEffect =
	| { readonly kind: "event"; readonly event: ApiAgentEvent }
	| { readonly kind: "plan"; readonly plan: readonly AcpPlanStep[] };

/** What a tool call shows as: a name the cards know and the input they read. */
export function acpToolShape(call: {
	kind?: unknown;
	title?: unknown;
	name?: unknown;
	rawInput?: unknown;
	locations?: unknown;
	content?: unknown;
}): { name: string; input: Record<string, unknown> } {
	const raw = row(call.rawInput) ?? {};
	const title = text(call.title).slice(0, 200);
	const location = row(
		Array.isArray(call.locations) ? call.locations[0] : undefined,
	);
	const path =
		text(raw.file_path) ||
		text(raw.path) ||
		text(raw.filePath) ||
		text(location?.path);
	const diff = diffOf(call.content);
	switch (text(call.kind)) {
		case "execute": {
			const command =
				text(raw.command) ||
				text(raw.cmd) ||
				(Array.isArray(raw.command) ? raw.command.join(" ") : "") ||
				title;
			return { name: "Bash", input: { command } };
		}
		case "read":
			return { name: "Read", input: { file_path: path || title } };
		case "edit":
			if (diff)
				return {
					name: diff.oldText === null ? "Write" : "Edit",
					input:
						diff.oldText === null
							? { file_path: diff.path, content: diff.newText }
							: {
									file_path: diff.path,
									old_string: diff.oldText,
									new_string: diff.newText,
								},
				};
			return { name: "Edit", input: { file_path: path || title } };
		case "delete":
			return { name: "Bash", input: { command: `rm ${path || title}` } };
		case "move":
			return { name: "Bash", input: { command: title } };
		case "search":
			return {
				name: path || text(raw.glob) ? "Glob" : "Grep",
				input: { pattern: text(raw.pattern) || text(raw.query) || title },
			};
		case "fetch":
			return {
				name: "WebFetch",
				input: { url: text(raw.url) || title },
			};
		case "think":
			return { name: "Think", input: { note: title } };
		default:
			return {
				name: text(call.name) || title.split(/\s+/)[0] || "tool",
				input: { title, ...raw },
			};
	}
}

function diffOf(content: unknown) {
	if (!Array.isArray(content)) return null;
	for (const part of content) {
		const item = row(part);
		if (item?.type === "diff" && typeof item.path === "string")
			return {
				path: item.path,
				oldText: typeof item.oldText === "string" ? item.oldText : null,
				newText: text(item.newText),
			};
	}
	return null;
}

/** A tool call's result as text for its card: text parts, diffs by path, terminals by id. */
export function acpToolOutput(content: unknown, rawOutput?: unknown): string {
	const parts: string[] = [];
	if (Array.isArray(content))
		for (const part of content) {
			const item = row(part);
			if (!item) continue;
			if (item.type === "content") {
				const block = row(item.content);
				if (block?.type === "text") parts.push(text(block.text));
				else if (block?.type === "image") parts.push("[image]");
				else if (block?.type === "resource_link")
					parts.push(text(block.uri) || text(block.name));
			} else if (item.type === "diff") parts.push(`Changed ${text(item.path)}`);
			else if (item.type === "terminal") parts.push("[terminal output]");
		}
	if (!parts.length && rawOutput !== undefined && rawOutput !== null)
		parts.push(
			typeof rawOutput === "string" ? rawOutput : JSON.stringify(rawOutput),
		);
	return parts.filter(Boolean).join("\n").slice(0, 20_000);
}

type Tool = {
	kind: unknown;
	title: unknown;
	name: unknown;
	rawInput: unknown;
	locations: unknown;
	content: unknown;
	shown: boolean;
	done: boolean;
	chatName: string;
};

/**
 * One turn's mapper. `update` takes each notification in order. Consecutive
 * message chunks join into one message, a tool call or a thought ends it, and
 * a thought ends with the first thing that follows it. `finish` closes what
 * is still open.
 */
export class AcpTurnMapper {
	private text: string | null = null;
	private thought: { id: string; startedAt: number } | null = null;
	private counter = 0;
	private readonly tools = new Map<string, Tool>();

	constructor(
		private readonly options: {
			readonly prefix?: string;
			readonly now?: () => number;
		} = {},
	) {}

	private id(kind: string) {
		return `${this.options.prefix ?? "acp"}-${kind}${this.counter++}`;
	}

	private now() {
		return (this.options.now ?? Date.now)();
	}

	private closeText() {
		this.text = null;
	}

	private closeThought(): AcpEffect[] {
		if (!this.thought) return [];
		const { id, startedAt } = this.thought;
		this.thought = null;
		return [
			{
				kind: "event",
				event: {
					type: "reasoning-end",
					id,
					durationSeconds: Math.max(
						0,
						Math.round((this.now() - startedAt) / 1000),
					),
				},
			},
		];
	}

	update(raw: unknown): AcpEffect[] {
		const update = row(raw);
		if (!update) return [];
		switch (text(update.sessionUpdate)) {
			case "agent_message_chunk": {
				const block = row(update.content);
				if (block?.type !== "text" || !text(block.text)) return [];
				const effects = this.closeThought();
				this.text ??= this.id("t");
				effects.push({
					kind: "event",
					event: { type: "text-delta", id: this.text, text: text(block.text) },
				});
				return effects;
			}
			case "agent_thought_chunk": {
				const block = row(update.content);
				if (block?.type !== "text" || !text(block.text)) return [];
				this.closeText();
				this.thought ??= { id: this.id("r"), startedAt: this.now() };
				return [
					{
						kind: "event",
						event: {
							type: "reasoning-delta",
							id: this.thought.id,
							text: text(block.text),
						},
					},
				];
			}
			case "tool_call":
				return this.toolCall(update);
			case "tool_call_update":
				return this.toolUpdate(update);
			case "plan": {
				const entries = Array.isArray(update.entries) ? update.entries : [];
				const plan = entries.flatMap((entry): AcpPlanStep[] => {
					const item = row(entry);
					const step = text(item?.content).trim();
					const status = text(item?.status);
					return step
						? [
								{
									step: step.slice(0, 300),
									status:
										status === "completed" || status === "in_progress"
											? status
											: "pending",
								},
							]
						: [];
				});
				return plan.length ? [{ kind: "plan", plan: plan.slice(0, 30) }] : [];
			}
			default:
				// user_message_chunk (history replay), commands, modes, usage, notices.
				return [];
		}
	}

	private toolCall(update: Row): AcpEffect[] {
		const id = text(update.toolCallId);
		if (!id) return [];
		const effects = [...this.closeThought()];
		this.closeText();
		const existing = this.tools.get(id);
		const tool: Tool = {
			kind: update.kind ?? existing?.kind,
			title: update.title ?? existing?.title,
			name: update.name ?? existing?.name,
			rawInput: update.rawInput ?? existing?.rawInput,
			locations: update.locations ?? existing?.locations,
			content: update.content ?? existing?.content,
			shown: existing?.shown ?? false,
			done: existing?.done ?? false,
			chatName: existing?.chatName ?? "",
		};
		this.tools.set(id, tool);
		if (!tool.shown) {
			const shape = acpToolShape(tool);
			tool.shown = true;
			tool.chatName = shape.name;
			effects.push({
				kind: "event",
				event: {
					type: "tool-call",
					id,
					name: shape.name,
					input: shape.input,
				},
			});
		}
		const status = text(update.status);
		if (status === "completed" || status === "failed")
			effects.push(...this.result(id, tool, status === "failed", update));
		return effects;
	}

	private toolUpdate(update: Row): AcpEffect[] {
		const id = text(update.toolCallId);
		if (!id) return [];
		if (!this.tools.has(id)) return this.toolCall(update);
		const tool = this.tools.get(id) as Tool;
		for (const key of [
			"kind",
			"title",
			"name",
			"rawInput",
			"locations",
			"content",
		] as const)
			if (update[key] !== undefined && update[key] !== null)
				tool[key] = update[key];
		const status = text(update.status);
		return status === "completed" || status === "failed"
			? this.result(id, tool, status === "failed", update)
			: [];
	}

	private result(
		id: string,
		tool: Tool,
		failed: boolean,
		update: Row,
	): AcpEffect[] {
		// A result is shown once, and only for a call that was shown.
		if (!tool.shown || tool.done) return [];
		tool.done = true;
		return [
			{
				kind: "event",
				event: {
					type: "tool-result",
					id,
					name: tool.chatName,
					output: acpToolOutput(tool.content, update.rawOutput),
					...(failed ? { failed: true } : {}),
				},
			},
		];
	}

	/** The turn is over: end a thought still open. */
	finish(): AcpEffect[] {
		this.closeText();
		return this.closeThought();
	}
}
