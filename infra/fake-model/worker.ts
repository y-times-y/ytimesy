/**
 * A fake Anthropic Messages API for load tests (docs/testing-live.md): real turns
 * end to end with no model spend. It never thinks and answers from the last user
 * message. The one tool call it makes: a prompt with `[work N]` and a shell tool on
 * offer gets one call that sleeps N seconds, then a text answer, so a load chat uses
 * its workspace for a chosen time. Standalone: no import from the app.
 *
 * Routes: POST /v1/messages (stream or not), GET /v1/models, GET /health.
 * Everything but /health needs the x-api-key header to equal FAKE_MODEL_KEY.
 */

type Env = {
	/** The only accepted x-api-key. Unset: every call but /health is refused. */
	FAKE_MODEL_KEY?: string;
	/** Time to first token in ms (default 600). */
	FAKE_TTFT_MS?: string;
	/** Tokens per second after the first (default 60). */
	FAKE_TOKENS_PER_SEC?: string;
};

type Options = { sleep?: (ms: number) => Promise<void> };

const DEFAULT_TTFT_MS = 600;
const DEFAULT_TOKENS_PER_SEC = 60;
const MAX_TTFT_MS = 10_000;
const MAX_TOKENS_PER_SEC = 2_000;
const CANNED = "This is a canned reply from the fake model used for load tests.";

const MODELS = [
	["claude-opus-5-5", "Claude Opus 5.5"],
	["claude-sonnet-5-5", "Claude Sonnet 5.5"],
	["claude-haiku-5-5", "Claude Haiku 5.5"],
	["claude-fable-5-2", "Claude Fable 5.2"],
	["claude-fable-5-1", "Claude Fable 5.1"],
	["claude-mythos-5-2", "Claude Mythos 5.2"],
] as const;

type Block = { type?: string; text?: unknown };
type Message = { role?: string; content?: unknown };

const json = (body: unknown, status = 200) =>
	Response.json(body, { status, headers: { "cache-control": "no-store, no-transform" } });

const failure = (status: number, type: string, message: string) =>
	json({ type: "error", error: { type, message } }, status);

/** Compares without stopping at the first different character. */
function sameKey(presented: string | null, expected: string | undefined) {
	if (!expected || presented === null || presented.length !== expected.length)
		return false;
	let difference = 0;
	for (let index = 0; index < expected.length; index++)
		difference |= presented.charCodeAt(index) ^ expected.charCodeAt(index);
	return difference === 0;
}

function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return (content as Block[])
		.map((block) => (typeof block?.text === "string" ? block.text : ""))
		.join("\n");
}

/** The shell tool on offer and the field its command goes in, read from the tool's own schema. */
function shellTool(body: Record<string, unknown>) {
	const tools = Array.isArray(body.tools) ? (body.tools as Record<string, unknown>[]) : [];
	for (const tool of tools) {
		if (typeof tool?.name !== "string" || !/^(bash|shell|zsh|command|exec)$/i.test(tool.name))
			continue;
		const schema = tool.input_schema as { properties?: Record<string, { type?: string }>; required?: string[] } | undefined;
		const field =
			(schema?.required ?? []).find((name) => schema?.properties?.[name]?.type === "string") ??
			(schema?.properties?.command ? "command" : null);
		if (field) return { name: tool.name, field };
	}
	return null;
}

/** [work N] in any user text of the conversation (tool results carry none): seconds to sleep, capped at 900. */
function workSeconds(messages: Message[]) {
	for (const row of messages) {
		if (row?.role !== "user") continue;
		const asked = /\[work (\d{1,4})\]/.exec(textOf(row.content));
		if (asked) return Math.min(900, Number(asked[1]));
	}
	return null;
}

/**
 * Reclaim drills: `[write WORD]` leaves an uncommitted file in the workspace, `[cat]` prints it back,
 * so a drill can show that unsaved work survived a host being taken away.
 */
function proofCommand(messages: Message[]) {
	for (const row of messages) {
		if (row?.role !== "user") continue;
		const text = textOf(row.content);
		const wrote = /\[write ([A-Za-z0-9_-]{1,40})\]/.exec(text);
		if (wrote) return `echo ${wrote[1]} > drill-proof.txt; `;
		if (/\[cat\]/.test(text)) return "echo proof=$(cat drill-proof.txt 2>&1); ";
	}
	return "";
}

/** Names of the tools the conversation already called. */
function calledTools(messages: Message[]) {
	const names = new Set<string>();
	for (const row of messages)
		if (row?.role === "assistant" && Array.isArray(row.content))
			for (const block of row.content as Block[])
				if (block?.type === "tool_use" && typeof (block as { name?: unknown }).name === "string")
					names.add((block as { name: string }).name);
	return names;
}

/** The tool a chat offers to find other tools (workspace tools are not offered up front), and its text field. */
function searchTool(body: Record<string, unknown>) {
	const tools = Array.isArray(body.tools) ? (body.tools as Record<string, unknown>[]) : [];
	for (const tool of tools) {
		if (tool?.name !== "search_tools") continue;
		const schema = tool.input_schema as { properties?: Record<string, { type?: string }>; required?: string[] } | undefined;
		const field =
			(schema?.required ?? []).find((name) => schema?.properties?.[name]?.type === "string") ??
			Object.keys(schema?.properties ?? {}).find((name) => schema?.properties?.[name]?.type === "string");
		if (field) return { name: "search_tools", field };
	}
	return null;
}

/** What to say: the word a load prompt asks for, else a short canned sentence. */
function replyTo(messages: Message[]): string {
	// The last user message that has text: after a tool call the newest one is only the tool result.
	const last = [...messages]
		.reverse()
		.find((row) => row?.role === "user" && textOf(row.content).trim() !== "");
	const asked = /Reply with exactly the word\s+([^\s"'`.,;:!?]+)/i.exec(
		textOf(last?.content),
	);
	return asked?.[1] ?? CANNED;
}

/** One word per token chunk, with its space, so the stream has a token rhythm. */
function chunksOf(text: string): string[] {
	return text.match(/\S+\s*/g) ?? [text];
}

function boundedNumber(
	raw: string | null | undefined,
	fallback: number,
	min: number,
	max: number,
) {
	const value = raw === null || raw === undefined ? Number.NaN : Number(raw);
	return Number.isFinite(value)
		? Math.min(max, Math.max(min, value))
		: fallback;
}

function pacing(env: Env, url: URL) {
	const ttft = boundedNumber(
		url.searchParams.get("ttft") ?? env.FAKE_TTFT_MS,
		DEFAULT_TTFT_MS,
		0,
		MAX_TTFT_MS,
	);
	const tokensPerSecond = boundedNumber(
		url.searchParams.get("tps") ?? env.FAKE_TOKENS_PER_SEC,
		DEFAULT_TOKENS_PER_SEC,
		1,
		MAX_TOKENS_PER_SEC,
	);
	return { ttft, perToken: 1000 / tokensPerSecond };
}

function inputTokens(body: Record<string, unknown>) {
	const messages = Array.isArray(body.messages) ? (body.messages as Message[]) : [];
	const characters =
		messages.reduce((sum, row) => sum + textOf(row?.content).length, 0) +
		textOf(body.system).length;
	return Math.max(1, Math.ceil(characters / 4));
}

const sse = (event: string, data: Record<string, unknown>) =>
	`event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`;

export async function handleRequest(
	request: Request,
	env: Env,
	options: Options = {},
): Promise<Response> {
	const sleep =
		options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
	const url = new URL(request.url);
	if (url.pathname === "/health" && request.method === "GET")
		return json({ ok: true });
	if (url.pathname !== "/v1/messages" && url.pathname !== "/v1/models")
		return failure(404, "not_found_error", "Not found.");
	if (!sameKey(request.headers.get("x-api-key"), env.FAKE_MODEL_KEY))
		return failure(401, "authentication_error", "invalid x-api-key");

	if (url.pathname === "/v1/models") {
		if (request.method !== "GET")
			return failure(405, "invalid_request_error", "Method not allowed.");
		return json({
			data: MODELS.map(([id, display_name]) => ({
				type: "model",
				id,
				display_name,
				created_at: "2026-01-01T00:00:00Z",
				max_input_tokens: 200_000,
				max_tokens: 64_000,
			})),
			has_more: false,
			first_id: MODELS[0][0],
			last_id: MODELS[MODELS.length - 1][0],
		});
	}

	if (request.method !== "POST")
		return failure(405, "invalid_request_error", "Method not allowed.");
	let body: Record<string, unknown>;
	try {
		body = (await request.json()) as Record<string, unknown>;
	} catch {
		return failure(400, "invalid_request_error", "The body is not JSON.");
	}
	if (
		!body ||
		typeof body !== "object" ||
		!Array.isArray(body.messages) ||
		body.messages.length === 0
	)
		return failure(400, "invalid_request_error", "messages is required.");

	// Which tools the app offers this turn (names only), for reading load-test traces.
	console.log(
		JSON.stringify({
			fakeModel: "request",
			tools: (Array.isArray(body.tools) ? (body.tools as { name?: unknown }[]) : []).map((tool) => String(tool?.name)),
			last: (body.messages as Message[]).slice(-1)[0]?.role,
		}),
	);
	const model = typeof body.model === "string" ? body.model : "claude-haiku-5-5";
	const text = replyTo(body.messages as Message[]);
	const chunks = chunksOf(text);
	const { ttft, perToken } = pacing(env, url);
	const id = `msg_fake_${crypto.randomUUID().replaceAll("-", "").slice(0, 24)}`;
	const usageIn = inputTokens(body);
	const usage = (output: number) => ({
		input_tokens: usageIn,
		output_tokens: output,
		cache_creation_input_tokens: 0,
		cache_read_input_tokens: 0,
	});

	const messagesIn = body.messages as Message[];
	const work = workSeconds(messagesIn);
	const called = calledTools(messagesIn);
	const shellOffered = work === null ? null : shellTool(body);
	// Shell on offer and not used yet: run it. Not on offer: look for it once. Otherwise answer.
	const shell =
		work === null
			? null
			: shellOffered && !called.has(shellOffered.name)
				? { ...shellOffered, command: `${proofCommand(messagesIn)}sleep ${work}; echo done` }
				: !shellOffered && !called.has("search_tools")
					? (() => {
							const found = searchTool(body);
							return found ? { ...found, command: "bash shell command run" } : null;
						})()
					: null;
	if (work !== null && shell) {
		const toolId = `toolu_fake_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`;
		const input = { [shell.field]: shell.command };
		if (body.stream !== true) {
			await sleep(ttft);
			return json({
				id,
				type: "message",
				role: "assistant",
				model,
				content: [{ type: "tool_use", id: toolId, name: shell.name, input }],
				stop_reason: "tool_use",
				stop_sequence: null,
				usage: usage(8),
			});
		}
		const encoder = new TextEncoder();
		return new Response(
			new ReadableStream<Uint8Array>({
				async start(controller) {
					const send = (event: string, data: Record<string, unknown>) =>
						controller.enqueue(encoder.encode(sse(event, data)));
					send("message_start", {
						message: { id, type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: usage(1) },
					});
					await sleep(ttft);
					send("content_block_start", { index: 0, content_block: { type: "tool_use", id: toolId, name: shell.name, input: {} } });
					send("content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } });
					send("content_block_stop", { index: 0 });
					send("message_delta", { delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 8 } });
					send("message_stop", {});
					controller.close();
				},
			}),
			{ headers: { "content-type": "text/event-stream", "cache-control": "no-store, no-transform" } },
		);
	}

	if (body.stream !== true) {
		await sleep(ttft + perToken * Math.max(0, chunks.length - 1));
		return json({
			id,
			type: "message",
			role: "assistant",
			model,
			content: [{ type: "text", text }],
			stop_reason: "end_turn",
			stop_sequence: null,
			usage: usage(chunks.length),
		});
	}

	const encoder = new TextEncoder();
	const stream = new ReadableStream<Uint8Array>({
		async start(controller) {
			const send = (event: string, data: Record<string, unknown>) =>
				controller.enqueue(encoder.encode(sse(event, data)));
			send("message_start", {
				message: {
					id,
					type: "message",
					role: "assistant",
					model,
					content: [],
					stop_reason: null,
					stop_sequence: null,
					usage: usage(1),
				},
			});
			send("content_block_start", {
				index: 0,
				content_block: { type: "text", text: "" },
			});
			await sleep(ttft);
			for (let index = 0; index < chunks.length; index++) {
				if (index > 0) await sleep(perToken);
				send("content_block_delta", {
					index: 0,
					delta: { type: "text_delta", text: chunks[index] },
				});
			}
			send("content_block_stop", { index: 0 });
			send("message_delta", {
				delta: { stop_reason: "end_turn", stop_sequence: null },
				usage: { output_tokens: chunks.length },
			});
			send("message_stop", {});
			controller.close();
		},
	});
	return new Response(stream, {
		headers: {
			"content-type": "text/event-stream",
			"cache-control": "no-store, no-transform",
		},
	});
}

export default {
	fetch: (request: Request, env: Env) => handleRequest(request, env),
};
