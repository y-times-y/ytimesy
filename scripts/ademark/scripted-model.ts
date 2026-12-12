// A scripted Anthropic-format model server for the hidden-app proofs: it
// answers every /v1/messages request with a short text built from the last
// user message ("Echo: <text>"), or with a tool call a script asks for, and
// records what it was sent. Loopback only, own port. Not shipped.
import http from "node:http";

export type ModelRequest = {
	at: number;
	lastUser: string;
	messages: number;
	/** The reply was a tool call, or the request carried a tool result. */
	tool?: string;
	sawToolResult: boolean;
	/** Every user text in the request (a follow-up is delivered once it shows up here). */
	allUserText?: string;
	/** What the reply was: a status code, a hang, or the tool called. */
	answered?: string;
	/** Needles (option `needles`) found anywhere in the request body. */
	seen?: string[];
};

/** A scripted decision for one request (reliability battery). */
export type Decision =
	| { tool: { name: string; input: unknown }; delayMs?: number }
	| { status: number }
	| {
			text: string;
			delayMs?: number;
			/** The reply waits for this (a test releases a turn it keeps running). */
			until?: Promise<unknown>;
	  }
	| undefined;

const MODEL = "claude-sonnet-5-5";
const sse = (type: string, data: object) =>
	`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
const head = (id: string) =>
	sse("message_start", {
		message: {
			id,
			type: "message",
			role: "assistant",
			model: MODEL,
			content: [],
			stop_reason: null,
			stop_sequence: null,
			usage: { input_tokens: 5, output_tokens: 1 },
		},
	}) +
	sse("content_block_start", {
		index: 0,
		content_block: { type: "text", text: "" },
	});
const tail =
	sse("content_block_stop", { index: 0 }) +
	sse("message_delta", {
		delta: { stop_reason: "end_turn", stop_sequence: null },
		usage: { output_tokens: 3 },
	}) +
	sse("message_stop", {});
const delta = (text: string) =>
	sse("content_block_delta", {
		index: 0,
		delta: { type: "text_delta", text },
	});

type Block = { type?: string; text?: string; content?: unknown };
const toolUse = (id: string, name: string, input: unknown) =>
	sse("message_start", {
		message: {
			id,
			type: "message",
			role: "assistant",
			model: MODEL,
			content: [],
			stop_reason: null,
			stop_sequence: null,
			usage: { input_tokens: 5, output_tokens: 1 },
		},
	}) +
	sse("content_block_start", {
		index: 0,
		content_block: { type: "tool_use", id: `toolu_${id}`, name, input: {} },
	}) +
	sse("content_block_delta", {
		index: 0,
		delta: { type: "input_json_delta", partial_json: JSON.stringify(input) },
	}) +
	sse("content_block_stop", { index: 0 }) +
	sse("message_delta", {
		delta: { stop_reason: "tool_use", stop_sequence: null },
		usage: { output_tokens: 3 },
	}) +
	sse("message_stop", {});
function allUserTexts(body: string) {
	try {
		const messages = (
			JSON.parse(body) as {
				messages?: { role: string; content: string | Block[] }[];
			}
		).messages;
		return (messages ?? [])
			.filter((m) => m.role === "user")
			.map((m) =>
				typeof m.content === "string"
					? m.content
					: m.content
							.filter((b) => b.type === "text")
							.map((b) => b.text ?? "")
							.join(""),
			)
			.join("\n");
	} catch {
		return "";
	}
}
function lastUserText(body: string) {
	try {
		const messages = (
			JSON.parse(body) as {
				messages?: { role: string; content: string | Block[] }[];
			}
		).messages;
		let text = "";
		let sawToolResult = false;
		for (const message of messages ?? []) {
			if (message.role !== "user") continue;
			if (
				Array.isArray(message.content) &&
				message.content.some((block) => block.type === "tool_result")
			)
				sawToolResult = true;
			const plain =
				typeof message.content === "string"
					? message.content
					: message.content
							.filter((block) => block.type === "text")
							.map((block) => block.text ?? "")
							.join("");
			if (plain.trim()) text = plain;
		}
		return { text, count: messages?.length ?? 0, sawToolResult };
	} catch {
		return { text: "", count: 0, sawToolResult: false };
	}
}

/** What a script needs to know about one request: tool calls since the newest user text, and the newest tool result. */
export function requestFacts(body: string): {
	toolsSince: number;
	/** Tool calls in the whole request (a steered message resets toolsSince, not this). */
	totalTools: number;
	lastToolResult: string;
	allUserText: string;
} {
	type Item = { role: string; content: string | Block[] };
	let messages: Item[] = [];
	try {
		messages = (JSON.parse(body) as { messages?: Item[] }).messages ?? [];
	} catch {
		return {
			toolsSince: 0,
			totalTools: 0,
			lastToolResult: "",
			allUserText: "",
		};
	}
	const plain = (m: Item) =>
		typeof m.content === "string"
			? m.content
			: m.content
					.filter((b) => b.type === "text")
					.map((b) => b.text ?? "")
					.join("");
	let last = -1;
	messages.forEach((m, i) => {
		if (m.role === "user" && plain(m).trim()) last = i;
	});
	const after = messages.slice(last + 1);
	const toolsSince = after
		.filter((m) => m.role === "assistant" && typeof m.content !== "string")
		.flatMap((m) => m.content as Block[])
		.filter((b) => b.type === "tool_use").length;
	const totalTools = messages
		.filter((m) => m.role === "assistant" && typeof m.content !== "string")
		.flatMap((m) => m.content as Block[])
		.filter((b) => b.type === "tool_use").length;
	let lastToolResult = "";
	for (const message of messages) {
		if (typeof message.content === "string") continue;
		for (const block of message.content) {
			if (block.type !== "tool_result") continue;
			const raw = block.content;
			lastToolResult =
				typeof raw === "string"
					? raw
					: Array.isArray(raw)
						? (raw as Block[]).map((part) => part.text ?? "").join("")
						: JSON.stringify(raw ?? "");
		}
	}
	return {
		toolsSince,
		totalTools,
		lastToolResult,
		allUserText: allUserTexts(body),
	};
}

export async function startScriptedModel(
	options: {
		holdMs?: () => number;
		/** A tool the model calls once when the last user message holds the needle (then it answers). */
		toolCall?: { needle: string; name: string; input: unknown };
		/** Decides each request (overrides toolCall): a tool call, an error status, or a text. */
		needles?: string[];
		decide?: (info: {
			index: number;
			at: number;
			text: string;
			sawToolResult: boolean;
			/** The whole request body, for a script that needs more than the last user text. */
			body?: string;
			/** The tool calls the model already made since the newest plain user message. */
			toolsSince?: number;
			/** Tool calls in the whole request. */
			totalTools?: number;
			/** The text of the newest tool result in the request ('' when none). */
			lastToolResult?: string;
			/** Every user text in the request, joined. */
			allUserText?: string;
		}) => Decision;
	} = {},
) {
	const requests: ModelRequest[] = [];
	let calls = 0;
	const server = http.createServer((request, response) => {
		const chunks: Buffer[] = [];
		request.on("data", (chunk) => chunks.push(chunk as Buffer));
		request.on("end", async () => {
			const url = request.url ?? "";
			if (url.startsWith("/v1/models/")) {
				response.setHeader("content-type", "application/json");
				return response.end(
					JSON.stringify({ id: MODEL, type: "model", display_name: MODEL }),
				);
			}
			if (url.startsWith("/v1/messages")) {
				calls++;
				const { text, count, sawToolResult } = lastUserText(
					Buffer.concat(chunks).toString(),
				);
				const body = Buffer.concat(chunks).toString();
				const facts = options.decide ? requestFacts(body) : null;
				const decision = options.decide?.({
					index: calls,
					at: Date.now(),
					text,
					sawToolResult,
					...(facts ?? {}),
					body,
				});
				if (options.decide) {
					requests.push({
						at: Date.now(),
						lastUser: text,
						messages: count,
						sawToolResult,
						allUserText: allUserTexts(body),
						seen: (options.needles ?? []).filter((n) => body.includes(n)),
						answered: !decision
							? "text"
							: "status" in decision
								? `status ${decision.status}`
								: "tool" in decision
									? decision.tool.name
									: "text",
					});
					if (decision && "delayMs" in decision && decision.delayMs)
						await new Promise((r) => setTimeout(r, decision.delayMs));
					if (decision && "until" in decision && decision.until)
						await decision.until;
					if (decision && "status" in decision) {
						response.writeHead(decision.status, {
							"content-type": "application/json",
						});
						return response.end(
							JSON.stringify({
								type: "error",
								error: { type: "overloaded_error", message: "scripted outage" },
							}),
						);
					}
					response.setHeader("content-type", "text/event-stream");
					if (decision && "tool" in decision)
						return response.end(
							toolUse(`msg_${calls}`, decision.tool.name, decision.tool.input),
						);
					return response.end(
						head(`msg_${calls}`) +
							delta(
								decision && "text" in decision
									? decision.text
									: `Echo: ${text.slice(0, 120)}`,
							) +
							tail,
					);
				}
				const call = options.toolCall;
				const calling = Boolean(
					call && text.includes(call.needle) && !sawToolResult,
				);
				requests.push({
					at: Date.now(),
					lastUser: text,
					messages: count,
					sawToolResult,
					...(calling && call ? { tool: call.name } : {}),
				});
				const hold = options.holdMs?.() ?? 0;
				if (hold > 0) await new Promise((resolve) => setTimeout(resolve, hold));
				response.setHeader("content-type", "text/event-stream");
				if (calling && call)
					return response.end(toolUse(`msg_${calls}`, call.name, call.input));
				return response.end(
					head(`msg_${calls}`) + delta(`Echo: ${text.slice(0, 120)}`) + tail,
				);
			}
			response.writeHead(404);
			response.end();
		});
	});
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	const port = (server.address() as { port: number }).port;
	return {
		url: `http://127.0.0.1:${port}/v1`,
		requests,
		stop: () =>
			new Promise<void>((resolve) => {
				server.closeAllConnections();
				server.close(() => resolve());
			}),
	};
}
