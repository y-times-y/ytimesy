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
	| {
			tool: { name: string; input: unknown };
			/** What the model says before the call, in the same answer (Messages API only). */
			text?: string;
			delayMs?: number;
			/** The second half of the call's input is written once this is done. */
			rest?: Promise<unknown>;
	  }
	| {
			status: number;
			/** The plan's usage is used up, in the words each provider uses. */
			spent?: true;
	  }
	| {
			text: string;
			delayMs?: number;
			/** The reply waits for this (a test releases a turn it keeps running). */
			until?: Promise<unknown>;
			/** The start of `text`, streamed once `when` is done; the rest waits for `until`. */
			first?: { text: string; when: Promise<unknown> };
			/** A piece of this many letters every 40 ms, as a real model writes. */
			letters?: number;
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
/** A text cut into `parts` pieces. */
const pieces = (text: string, parts: number) => {
	const size = Math.ceil(text.length / parts);
	return Array.from({ length: parts }, (_, part) =>
		text.slice(part * size, (part + 1) * size),
	);
};
const toolUse = (
	id: string,
	name: string,
	input: unknown,
	said = "",
	parts = 1,
) =>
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
	(said
		? sse("content_block_start", {
				index: 0,
				content_block: { type: "text", text: "" },
			}) +
			delta(said) +
			sse("content_block_stop", { index: 0 })
		: "") +
	sse("content_block_start", {
		index: said ? 1 : 0,
		content_block: { type: "tool_use", id: `toolu_${id}`, name, input: {} },
	}) +
	pieces(JSON.stringify(input), parts)
		.map((partial_json) =>
			sse("content_block_delta", {
				index: said ? 1 : 0,
				delta: { type: "input_json_delta", partial_json },
			}),
		)
		.join("") +
	sse("content_block_stop", { index: said ? 1 : 0 }) +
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

/** The ChatGPT plan's model catalog, as its Codex backend lists it (two models). */
const CODEX_CATALOG = ["gpt-6.1-sol", "gpt-6-luna"].map((slug, priority) => ({
	slug,
	display_name: slug,
	visibility: "list",
	supported_reasoning_levels: [
		{ effort: "low" },
		{ effort: "medium" },
		{ effort: "high" },
	],
	default_reasoning_level: "medium",
	priority,
	context_window: 272_000,
	auto_compact_token_limit: 240_000,
}));

type CodexItem = {
	type?: string;
	role?: string;
	content?: unknown;
	output?: unknown;
};
const codexText = (content: unknown): string =>
	typeof content === "string"
		? content
		: Array.isArray(content)
			? content
					.map((part) =>
						typeof part === "string"
							? part
							: typeof (part as { text?: unknown }).text === "string"
								? (part as { text: string }).text
								: "",
					)
					.join("")
			: "";

/** What a Codex (Responses API) request says, in the same facts a Messages request gives. */
export function codexRequestFacts(body: string) {
	let input: CodexItem[] = [];
	try {
		input = (JSON.parse(body) as { input?: CodexItem[] }).input ?? [];
	} catch {
		// not JSON
	}
	let last = -1;
	input.forEach((item, index) => {
		if (item.role === "user" && codexText(item.content).trim()) last = index;
	});
	const text = last >= 0 ? codexText(input[last]?.content) : "";
	const calls = (items: CodexItem[]) =>
		items.filter(
			(item) =>
				item.type === "function_call" || item.type === "custom_tool_call",
		).length;
	const outputs = input.filter(
		(item) =>
			item.type === "function_call_output" ||
			item.type === "custom_tool_call_output",
	);
	const lastOutput = outputs.at(-1)?.output;
	return {
		text,
		sawToolResult: outputs.length > 0,
		toolsSince: calls(input.slice(last + 1)),
		totalTools: calls(input),
		lastToolResult:
			lastOutput === undefined
				? ""
				: typeof lastOutput === "string"
					? lastOutput
					: codexText(lastOutput) || JSON.stringify(lastOutput),
		allUserText: input
			.filter((item) => item.role === "user")
			.map((item) => codexText(item.content))
			.join("\n"),
	};
}

/** A Responses API stream: one message, or one function call. */
function codexStream(
	model: string,
	reply: { text: string } | { tool: { name: string; input: unknown } },
) {
	const events: unknown[] = [
		{
			type: "response.created",
			response: { id: `resp_${Date.now()}`, created_at: 1, model },
		},
	];
	if ("tool" in reply) {
		const item = {
			type: "function_call",
			id: `fc_${Date.now()}`,
			call_id: `call_${Date.now()}`,
			name: reply.tool.name,
			arguments: JSON.stringify(reply.tool.input ?? {}),
		};
		events.push(
			{
				type: "response.output_item.added",
				output_index: 0,
				item: { ...item, arguments: "" },
			},
			{
				type: "response.function_call_arguments.delta",
				item_id: item.id,
				output_index: 0,
				delta: item.arguments,
			},
			{
				type: "response.output_item.done",
				output_index: 0,
				item: { ...item, status: "completed" },
			},
		);
	} else {
		const id = `msg_${Date.now()}`;
		events.push(
			{
				type: "response.output_item.added",
				output_index: 0,
				item: { type: "message", id },
			},
			{ type: "response.output_text.delta", item_id: id, delta: reply.text },
			{
				type: "response.output_item.done",
				output_index: 0,
				item: { type: "message", id },
			},
		);
	}
	events.push({
		type: "response.completed",
		response: {
			usage: {
				input_tokens: 100,
				input_tokens_details: { cached_tokens: 0 },
				output_tokens: 5,
				output_tokens_details: { reasoning_tokens: 0 },
			},
		},
	});
	return events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
}

/** What the app asks of xAI's sign-in: whether its code was approved, or new tokens for a refresh token. */
export type XaiTokenAsk =
	| { readonly deviceCode: true }
	| { readonly refreshToken: string };
export type XaiTokenAnswer =
	| { readonly accessToken: string; readonly refreshToken: string }
	| "pending"
	| "refused";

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
		/** The model ids xAI lists for the signed-in account. */
		xaiModels?: () => readonly string[];
		/** xAI's sign-in (auth.x.ai): every token asked for, and what is answered. */
		xaiToken?: (asked: XaiTokenAsk) => XaiTokenAnswer;
	} = {},
) {
	const requests: ModelRequest[] = [];
	let calls = 0;
	const server = http.createServer((request, response) => {
		const chunks: Buffer[] = [];
		request.on("data", (chunk) => chunks.push(chunk as Buffer));
		request.on("end", async () => {
			const url = request.url ?? "";
			// The ChatGPT plan's Codex backend (a computer's Codex CLI login): its
			// catalog, its usage and its Responses API, from the same decisions.
			if (url.includes("/codex/models")) {
				response.setHeader("content-type", "application/json");
				return response.end(JSON.stringify({ models: CODEX_CATALOG }));
			}
			if (url.includes("/wham/usage")) {
				response.setHeader("content-type", "application/json");
				return response.end(JSON.stringify({ rate_limit: null }));
			}
			// xAI's sign-in: a code to approve, then tokens that end when they are used to get new ones.
			if (url === "/xai/oauth2/device/code") {
				response.setHeader("content-type", "application/json");
				return response.end(
					JSON.stringify({
						device_code: "e2e-device",
						user_code: "GROK-2468",
						verification_uri: "https://accounts.x.ai/oauth2/device",
						expires_in: 300,
						interval: 1,
					}),
				);
			}
			if (url === "/xai/oauth2/token") {
				const form = new URLSearchParams(Buffer.concat(chunks).toString());
				const refreshToken = form.get("refresh_token");
				const answer =
					options.xaiToken?.(
						refreshToken ? { refreshToken } : { deviceCode: true },
					) ?? "pending";
				response.setHeader("content-type", "application/json");
				if (typeof answer === "object")
					return response.end(
						JSON.stringify({
							access_token: answer.accessToken,
							refresh_token: answer.refreshToken,
							expires_in: 6 * 3600,
						}),
					);
				response.statusCode = 400;
				return response.end(
					JSON.stringify({
						error:
							answer === "pending" ? "authorization_pending" : "invalid_grant",
					}),
				);
			}
			// What xAI lists for this Grok login or key (GET /v1/models).
			if (url === "/xai/models") {
				response.setHeader("content-type", "application/json");
				const ids = options.xaiModels?.() ?? ["grok-4.7", "grok-4.6"];
				return response.end(
					JSON.stringify({ data: ids.map((id) => ({ id })) }),
				);
			}
			// xAI's API (a Grok plan) speaks the same Responses format.
			const xai = url.startsWith("/xai/responses");
			if (xai || url.includes("/codex/responses")) {
				calls++;
				const body = Buffer.concat(chunks).toString();
				const facts = codexRequestFacts(body);
				let model = "gpt-6.1-sol";
				try {
					model = (JSON.parse(body) as { model?: string }).model ?? model;
				} catch {}
				const decision = options.decide?.({
					index: calls,
					at: Date.now(),
					...facts,
					body,
				});
				requests.push({
					at: Date.now(),
					lastUser: facts.text,
					messages: 0,
					sawToolResult: facts.sawToolResult,
					allUserText: facts.allUserText,
				});
				if (decision && "delayMs" in decision && decision.delayMs)
					await new Promise((r) => setTimeout(r, decision.delayMs));
				if (decision && "until" in decision && decision.until)
					await decision.until;
				if (decision && "status" in decision) {
					response.writeHead(xai && decision.spent ? 403 : decision.status, {
						"content-type": "application/json",
					});
					// xAI's own words for a used-up plan (a 403 that names the subscription).
					if (xai && decision.spent)
						return response.end(
							JSON.stringify({
								code: "personal-team-blocked:spending-limit",
								error:
									"You have run out of credits or need a Grok subscription. Add credits at https://grok.com/?_s=usage",
							}),
						);
					return response.end(
						JSON.stringify({
							error: decision.spent
								? { type: "usage_limit_reached", resets_in_seconds: 3600 }
								: { message: "scripted outage" },
						}),
					);
				}
				response.setHeader("content-type", "text/event-stream");
				return response.end(
					codexStream(
						model,
						decision && "tool" in decision
							? { tool: decision.tool }
							: {
									text:
										decision && "text" in decision
											? decision.text
											: `Echo: ${facts.text.slice(0, 120)}`,
								},
					),
				);
			}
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
					const first =
						decision && "text" in decision && !("tool" in decision)
							? decision.first
							: undefined;
					if (first) {
						await first.when;
						response.setHeader("content-type", "text/event-stream");
						response.write(head(`msg_${calls}`) + delta(first.text));
					}
					if (decision && "until" in decision && decision.until)
						await decision.until;
					if (first && decision && "text" in decision && decision.text)
						return response.end(
							delta(decision.text.slice(first.text.length)) + tail,
						);
					if (decision && "letters" in decision && decision.letters) {
						const { letters, text } = decision;
						response.setHeader("content-type", "text/event-stream");
						response.write(head(`msg_${calls}`));
						for (let at = 0; at < text.length; at += letters) {
							if (response.destroyed) return;
							response.write(delta(text.slice(at, at + letters)));
							await new Promise((r) => setTimeout(r, 40));
						}
						return response.end(tail);
					}
					if (decision && "status" in decision) {
						response.writeHead(decision.status, {
							"content-type": "application/json",
						});
						return response.end(
							JSON.stringify({
								type: "error",
								error: decision.spent
									? { type: "rate_limit_error", message: "scripted-spent" }
									: { type: "overloaded_error", message: "scripted outage" },
							}),
						);
					}
					response.setHeader("content-type", "text/event-stream");
					if (decision && "tool" in decision && decision.rest) {
						const call = toolUse(
							`msg_${calls}`,
							decision.tool.name,
							decision.tool.input,
							decision.text,
							2,
						);
						const half = call.lastIndexOf("event: content_block_delta");
						response.write(call.slice(0, half));
						await decision.rest;
						return response.end(call.slice(half));
					}
					if (decision && "tool" in decision)
						return response.end(
							toolUse(
								`msg_${calls}`,
								decision.tool.name,
								decision.tool.input,
								decision.text,
							),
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
		/** Where ChatGPT's Codex backend (https://chatgpt.com/backend-api) is answered. */
		codexBackend: `http://127.0.0.1:${port}/codex-backend`,
		/** Where xAI's API (https://api.x.ai/v1) is answered. */
		xaiBackend: `http://127.0.0.1:${port}/xai`,
		requests,
		stop: () =>
			new Promise<void>((resolve) => {
				server.closeAllConnections();
				server.close(() => resolve());
			}),
	};
}
