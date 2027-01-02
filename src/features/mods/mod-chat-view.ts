import { childTaskPublicItems } from "#/domain/child-task-activity";
import type { SessionItem } from "#/domain/session-item";
import type { ChatView, ModToolCall, TurnUsage } from "./mod-runtime";

const MAX_MESSAGES = 200;
const MAX_TEXT = 20_000;
const MAX_TOOLS = 400;
const MAX_TARGET = 160;

const short = (text: string | null | undefined) => {
	const line = (text ?? "").replace(/\s+/g, " ").trim();
	return line ? line.slice(0, MAX_TARGET) : undefined;
};

/** The file, URL, command or query a tool's input names, if it names one. */
function targetOf(input: string | undefined) {
	if (!input) return undefined;
	try {
		const value = JSON.parse(input) as Record<string, unknown>;
		for (const key of [
			"path",
			"file_path",
			"url",
			"command",
			"query",
			"pattern",
		])
			if (typeof value[key] === "string") return short(value[key] as string);
	} catch {
		// not JSON: nothing named
	}
	return undefined;
}

/** One item as the tool calls a mod sees (never their output). */
function toolCallsOf(item: SessionItem, turn: number): ModToolCall[] {
	const call = (name: string, status: string, target?: string) => ({
		turn,
		name,
		status,
		...(target ? { target } : {}),
	});
	switch (item.kind) {
		case "commandExecution":
			return [call("bash", item.status, short(item.command))];
		case "fileChange":
			return item.changes.map((change) => ({
				...call(
					change.change === "add"
						? "write"
						: change.change === "delete"
							? "delete"
							: "edit",
					item.status,
					short(change.path),
				),
				additions: change.additions,
				deletions: change.deletions,
			}));
		case "dynamicToolCall":
			return [call(item.tool, item.status, targetOf(item.input))];
		case "mcpToolCall":
			return [call(item.tool, item.status, short(item.server))];
		case "webSearch":
			return [call("web_search", "completed", short(item.query))];
		default:
			return [];
	}
}

function usageOf(item: SessionItem): TurnUsage | undefined {
	if (item.kind !== "userMessage" || !item.apiUsage) return undefined;
	const usage = item.apiUsage;
	return {
		inputTokens: usage.inputTokens,
		outputTokens: usage.outputTokens,
		costUsd: usage.costUsd ?? null,
	};
}

/** The open chat as a mod with "chat.read" sees it: the person's messages, the replies and the agent's tool calls, newest last, bounded. */
export function modChatView(
	chatId: string | null,
	title: string,
	items: readonly SessionItem[],
): ChatView {
	const messages = childTaskPublicItems(items)
		.flatMap((item): ChatView["messages"][number][] => {
			if (item.kind === "userMessage") {
				const usage = usageOf(item);
				return [
					{
						role: "user" as const,
						text: item.text.slice(0, MAX_TEXT),
						...(usage ? { usage } : {}),
					},
				];
			}
			if (item.kind === "agentMessage")
				return [
					{ role: "assistant" as const, text: item.text.slice(0, MAX_TEXT) },
				];
			return [];
		})
		.slice(-MAX_MESSAGES);
	let turn = -1;
	const tools = items
		.flatMap((item) => {
			if (item.kind === "userMessage") turn++;
			return toolCallsOf(item, Math.max(0, turn));
		})
		.slice(-MAX_TOOLS);
	return { chatId, title, messages, tools };
}

/** The usage of the last turn in the chat (on its user message), for turn.finished. */
export function lastTurnUsage(items: readonly SessionItem[]): TurnUsage | null {
	for (let i = items.length - 1; i >= 0; i--) {
		const item = items[i];
		if (item?.kind === "userMessage") return usageOf(item) ?? null;
	}
	return null;
}
