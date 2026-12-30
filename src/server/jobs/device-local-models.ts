/**
 * Models on the person's own server (Ollama, LM Studio, or any
 * OpenAI-compatible address on this computer or network): what it serves, and
 * a turn's requests to it. Runs in the desktop app only.
 *
 * Ollama gets its own chat API, not its OpenAI-compatible one. The latter
 * cannot set a context length and quietly drops the start of a longer prompt:
 * measured 2026-12-29 (0.32.5), 7,040 tokens became 2,050 and the model never
 * saw its instructions. Its default is 4,096 on a computer with less than
 * 24 GB of graphics memory.
 */
import os from "node:os";
import {
	LOCAL_CONTEXT_LARGE,
	LOCAL_CONTEXT_MINIMUM,
	LOCAL_CONTEXT_TARGET,
	type LocalServer,
	type LocalServerLogin,
} from "#/domain/local-model-server";
import { type LocalPlanModel, localProviderLabel } from "#/domain/local-route";

type Fetch = typeof globalThis.fetch;
type Row = Record<string, unknown>;
const LOOK_MS = 2_500;

/** A reason a local model cannot run, in words for the person. */
export class LocalModelProblem extends Error {
	constructor(message: string) {
		super(message);
		this.name = "LocalModelProblem";
	}
}

export type LocalServerModel = LocalPlanModel & {
	/** False: the server says it cannot call tools, so it cannot work as an agent. */
	readonly tools?: boolean;
	readonly images?: boolean;
	/** The most the model itself allows. */
	readonly maxContext?: number;
	/** Tokens it is loaded with now (LM Studio keeps the person's own setting). */
	readonly loadedContext?: number;
};

const record = (value: unknown): Row =>
	value && typeof value === "object" ? (value as Row) : {};
const rows = (value: unknown): Row[] =>
	Array.isArray(value) ? value.map(record) : [];
const text = (value: unknown) =>
	typeof value === "string" && value ? value : undefined;
const size = (value: unknown) =>
	typeof value === "number" && Number.isSafeInteger(value) && value > 0
		? value
		: undefined;
const root = (url: string) => new URL(url).origin;
const auth = (login: LocalServerLogin): Record<string, string> =>
	login.key ? { authorization: `Bearer ${login.key}` } : {};

async function read(login: LocalServerLogin, url: string, fetch: Fetch) {
	const response = await fetch(url, {
		headers: auth(login),
		redirect: "error",
		signal: AbortSignal.timeout(LOOK_MS),
	});
	if (!response.ok)
		throw new LocalModelProblem(
			response.status === 401 || response.status === 403
				? "The server refused this key."
				: `The server answered with an error (HTTP ${response.status}).`,
		);
	return record(await response.json());
}

async function readModels(
	server: LocalServer,
	login: LocalServerLogin,
	fetch: Fetch,
): Promise<LocalServerModel[]> {
	if (server === "ollama")
		return rows(
			(await read(login, `${root(login.url)}/api/tags`, fetch)).models,
		)
			.filter((row) => text(row.name))
			.map((row) => {
				const can = Array.isArray(row.capabilities) ? row.capabilities : null;
				const max = size(record(row.details).context_length);
				return {
					id: row.name as string,
					label: (row.name as string).replace(/:latest$/, ""),
					// Older versions do not list what a model can do: unknown, not "no".
					...(can ? { tools: can.includes("tools") } : {}),
					...(can ? { images: can.includes("vision") } : {}),
					...(max ? { maxContext: max } : {}),
				};
			});
	if (server === "lm-studio")
		return rows(
			(await read(login, `${root(login.url)}/api/v1/models`, fetch)).models,
		)
			.filter((row) => text(row.key) && (row.type ?? "llm") === "llm")
			.map((row) => {
				const can = record(row.capabilities);
				const loaded = size(
					record(rows(row.loaded_instances)[0]?.config).context_length,
				);
				const max = size(row.max_context_length);
				return {
					id: row.key as string,
					label: text(row.display_name) ?? (row.key as string),
					...(typeof can.vision === "boolean" ? { images: can.vision } : {}),
					...(max ? { maxContext: max } : {}),
					...(loaded ? { loadedContext: loaded } : {}),
				};
			});
	return rows((await read(login, `${login.url}/models`, fetch)).data)
		.filter((row) => text(row.id))
		.map((row) => {
			// vLLM and others say it on the row; llama.cpp under `meta`.
			const loaded =
				size(row.max_model_len) ??
				size(row.context_length) ??
				size(row.context_window) ??
				size(record(row.meta).n_ctx);
			return {
				id: row.id as string,
				label: (row.id as string).split("/").at(-1) ?? (row.id as string),
				...(loaded ? { loadedContext: loaded } : {}),
			};
		});
}

/** Tokens a turn on this model runs with; null when it cannot hold an agent. */
export function localModelContext(
	model: LocalServerModel,
	memory = os.totalmem(),
): number | null {
	const target =
		memory >= 48 * 1024 ** 3 ? LOCAL_CONTEXT_LARGE : LOCAL_CONTEXT_TARGET;
	const context =
		model.loadedContext ?? Math.min(model.maxContext ?? target, target);
	return context >= LOCAL_CONTEXT_MINIMUM ? context : null;
}

/** What a server offers an agent: models without tools are left out. */
export async function localServerModels(
	server: LocalServer,
	login: LocalServerLogin,
	fetch: Fetch = globalThis.fetch,
): Promise<LocalPlanModel[]> {
	return (await readModels(server, login, fetch))
		.filter((model) => model.tools !== false)
		.map((model) => {
			const contextWindow = localModelContext(model);
			return {
				id: model.id,
				label: model.label,
				...(contextWindow ? { contextWindow } : {}),
			};
		});
}

/** Opens the model a turn runs on: it is there, it has room, and how to call it. */
export async function openLocalModel(input: {
	readonly server: LocalServer;
	readonly login: LocalServerLogin;
	readonly modelId: string;
	readonly fetch?: Fetch;
}): Promise<{ readonly model: LocalPlanModel; readonly fetch: Fetch }> {
	const fetch = input.fetch ?? globalThis.fetch;
	const name = localProviderLabel(input.server);
	let models: LocalServerModel[];
	try {
		models = await readModels(input.server, input.login, fetch);
	} catch (error) {
		if (error instanceof LocalModelProblem) throw error;
		throw new LocalModelProblem(
			`${name} is not running. Start it, then send again.`,
		);
	}
	const model = models.find((row) => row.id === input.modelId);
	if (!model)
		throw new LocalModelProblem(
			`${name} no longer has ${input.modelId}. Pick another model.`,
		);
	if (model.tools === false)
		throw new LocalModelProblem(
			`${model.label} can't use tools, which coding needs. Pick another model.`,
		);
	const contextWindow = localModelContext(model);
	if (!contextWindow)
		throw new LocalModelProblem(
			model.loadedContext
				? `${model.label} is loaded with only ${model.loadedContext.toLocaleString("en-US")} tokens of context. Load it with at least ${LOCAL_CONTEXT_TARGET.toLocaleString("en-US")}, then send again.`
				: `${model.label} can hold only ${model.maxContext?.toLocaleString("en-US")} tokens, too few for coding. Pick another model.`,
		);
	if (input.server === "lm-studio" && !model.loadedContext) {
		// Its default size is often too small, and a chat request cannot raise it.
		const loaded = await fetch(`${root(input.login.url)}/api/v1/models/load`, {
			method: "POST",
			headers: { "content-type": "application/json", ...auth(input.login) },
			body: JSON.stringify({ model: model.id, context_length: contextWindow }),
			redirect: "error",
		}).catch(() => null);
		if (!loaded?.ok)
			throw new LocalModelProblem(
				`LM Studio could not load ${model.label}. It may need more memory.`,
			);
	}
	return {
		model: { id: model.id, label: model.label, contextWindow },
		fetch:
			input.server === "ollama"
				? ollamaChatFetch({
						contextWindow,
						images: model.images !== false,
						fetch,
					})
				: fetch,
	};
}

type OpenAiCall = {
	readonly id?: string;
	readonly function?: { readonly name?: string; readonly arguments?: string };
};

function ollamaMessages(messages: Row[], images: boolean) {
	/** Ollama names a tool result by its tool, OpenAI by the call. */
	const called = new Map<string, string>();
	return messages.map((message) => {
		const parts = Array.isArray(message.content) ? rows(message.content) : null;
		const pictures = (parts ?? []).flatMap((part) => {
			const url = text(record(part.image_url).url);
			return url?.startsWith("data:") ? [url.slice(url.indexOf(",") + 1)] : [];
		});
		const said = parts
			? parts
					.flatMap((part) => text(part.text) ?? [])
					.concat(
						pictures.length && !images
							? ["[Image not shown: this model cannot see images.]"]
							: [],
					)
					.join("\n")
			: (text(message.content) ?? "");
		const calls = rows(message.tool_calls).map((entry) => {
			const call = entry as OpenAiCall;
			const name = call.function?.name ?? "";
			if (call.id) called.set(call.id, name);
			let args: unknown = {};
			try {
				args = JSON.parse(call.function?.arguments || "{}");
			} catch {
				// A call the model wrote badly is shown back as it was.
				args = { input: call.function?.arguments };
			}
			return { function: { name, arguments: args } };
		});
		const thinking = text(message.reasoning_content);
		return {
			role: message.role === "developer" ? "system" : message.role,
			content: said,
			...(thinking ? { thinking } : {}),
			...(pictures.length && images ? { images: pictures } : {}),
			...(calls.length ? { tool_calls: calls } : {}),
			...(message.role === "tool"
				? { tool_name: called.get(String(message.tool_call_id)) ?? "tool" }
				: {}),
		};
	});
}

/** An OpenAI chat request answered by Ollama's own chat API, with a set context length. */
export function ollamaChatFetch(options: {
	readonly contextWindow: number;
	readonly images: boolean;
	readonly fetch: Fetch;
}): Fetch {
	return async (input, init) => {
		const url = String(input instanceof Request ? input.url : input);
		if (!url.endsWith("/chat/completions") || typeof init?.body !== "string")
			return options.fetch(input, init);
		const body = record(JSON.parse(init.body));
		const streaming = body.stream === true;
		const format = record(body.response_format);
		const limit = size(body.max_completion_tokens) ?? size(body.max_tokens);
		const answer = await options.fetch(`${root(url)}/api/chat`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				model: body.model,
				messages: ollamaMessages(rows(body.messages), options.images),
				...(Array.isArray(body.tools) && body.tools.length
					? { tools: body.tools }
					: {}),
				...(format.type === "json_schema"
					? { format: record(format.json_schema).schema }
					: format.type === "json_object"
						? { format: "json" }
						: {}),
				stream: true,
				options: {
					num_ctx: options.contextWindow,
					...(limit ? { num_predict: limit } : {}),
					...(typeof body.temperature === "number"
						? { temperature: body.temperature }
						: {}),
				},
			}),
			redirect: "error",
			...(init.signal ? { signal: init.signal } : {}),
		});
		if (!answer.ok || !answer.body) {
			const said = text(record(await answer.json().catch(() => null)).error);
			return Response.json(
				{ error: { message: said ?? "Ollama could not run this model." } },
				{ status: answer.status },
			);
		}
		const chunks = openAiChunks(answer.body, String(body.model));
		if (streaming)
			return new Response(chunks.pipeThrough(serverSentEvents()), {
				headers: { "content-type": "text/event-stream" },
			});
		return Response.json(await wholeAnswer(chunks));
	};
}

type Chunk = {
	readonly id: string;
	readonly object: string;
	readonly created: number;
	readonly model: string;
	readonly choices: readonly {
		readonly index: 0;
		readonly delta: Row;
		readonly finish_reason: string | null;
	}[];
	readonly usage?: Row;
};

/** Ollama's lines of JSON as OpenAI's chunks. */
function openAiChunks(body: ReadableStream<Uint8Array>, model: string) {
	const id = `chatcmpl-${crypto.randomUUID()}`;
	const decoder = new TextDecoder();
	let rest = "";
	let calls = 0;
	let ended = false;
	const chunk = (delta: Row, finish: string | null, usage?: Row): Chunk => ({
		id,
		object: "chat.completion.chunk",
		created: Math.floor(Date.now() / 1000),
		model,
		choices: [{ index: 0, delta, finish_reason: finish }],
		...(usage ? { usage } : {}),
	});
	const line = (
		value: string,
		controller: TransformStreamDefaultController<Chunk>,
	) => {
		if (!value.trim()) return;
		const row = record(JSON.parse(value));
		if (row.error) throw new Error(`Ollama: ${String(row.error)}`);
		const message = record(row.message);
		const delta: Row = {
			...(text(message.thinking)
				? { reasoning_content: message.thinking }
				: {}),
			...(text(message.content) ? { content: message.content } : {}),
		};
		const asked = rows(message.tool_calls).map((call) => ({
			index: calls,
			id: `call_${id.slice(9, 17)}_${calls++}`,
			type: "function",
			function: {
				name: record(call.function).name,
				arguments: JSON.stringify(record(call.function).arguments ?? {}),
			},
		}));
		if (asked.length) delta.tool_calls = asked;
		if (Object.keys(delta).length)
			controller.enqueue(chunk({ role: "assistant", ...delta }, null));
		if (row.done === true) {
			ended = true;
			const input = size(row.prompt_eval_count) ?? 0;
			const output = size(row.eval_count) ?? 0;
			controller.enqueue(
				chunk(
					{},
					calls
						? "tool_calls"
						: row.done_reason === "length"
							? "length"
							: "stop",
					{
						prompt_tokens: input,
						completion_tokens: output,
						total_tokens: input + output,
					},
				),
			);
		}
	};
	return body.pipeThrough(
		new TransformStream<Uint8Array, Chunk>({
			transform(bytes, controller) {
				rest += decoder.decode(bytes, { stream: true });
				const lines = rest.split("\n");
				rest = lines.pop() ?? "";
				for (const value of lines) line(value, controller);
			},
			flush(controller) {
				line(rest + decoder.decode(), controller);
				// Ollama stopped (out of memory, quit) mid-answer: never a finished one.
				if (!ended) throw new Error("Ollama stopped before it finished.");
			},
		}),
	);
}

function serverSentEvents() {
	const encoder = new TextEncoder();
	return new TransformStream<Chunk, Uint8Array>({
		transform: (chunk, controller) =>
			controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`)),
		flush: (controller) =>
			controller.enqueue(encoder.encode("data: [DONE]\n\n")),
	});
}

async function wholeAnswer(chunks: ReadableStream<Chunk>) {
	let content = "";
	let reasoning = "";
	const calls: unknown[] = [];
	let last: Chunk | undefined;
	const reader = chunks.getReader();
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		last = value;
		const delta = record(value.choices[0]?.delta);
		content += text(delta.content) ?? "";
		reasoning += text(delta.reasoning_content) ?? "";
		calls.push(...rows(delta.tool_calls));
	}
	return {
		...last,
		object: "chat.completion",
		choices: [
			{
				index: 0,
				message: {
					role: "assistant",
					content,
					...(reasoning ? { reasoning_content: reasoning } : {}),
					...(calls.length ? { tool_calls: calls } : {}),
				},
				finish_reason: last?.choices[0]?.finish_reason ?? "stop",
			},
		],
	};
}

/** A cold model has to be read from disk first. */
const TEST_MS = 180_000;

/** One small request with a tool: null when the model called it, else why it cannot be used. */
export async function testLocalModel(input: {
	readonly server: LocalServer;
	readonly login: LocalServerLogin;
	readonly modelId: string;
	readonly fetch?: Fetch;
}): Promise<string | null> {
	try {
		const { model, fetch } = await openLocalModel(input);
		const response = await fetch(`${input.login.url}/chat/completions`, {
			method: "POST",
			headers: { "content-type": "application/json", ...auth(input.login) },
			body: JSON.stringify({
				model: input.modelId,
				messages: [
					{
						role: "user",
						content: "Run the command `echo ok` with the bash tool.",
					},
				],
				tools: [
					{
						type: "function",
						function: {
							name: "bash",
							description: "Runs a shell command.",
							parameters: {
								type: "object",
								properties: { command: { type: "string" } },
								required: ["command"],
							},
						},
					},
				],
				max_tokens: 2_000,
			}),
			signal: AbortSignal.timeout(TEST_MS),
		});
		const body = record(await response.json().catch(() => null));
		if (!response.ok)
			return (
				text(record(body.error).message) ??
				`The server answered with an error (HTTP ${response.status}).`
			);
		const message = record(rows(body.choices)[0]?.message);
		return rows(message.tool_calls).length
			? null
			: `${model.label} answered but didn't use the tool. It may not work for coding.`;
	} catch (error) {
		if (error instanceof LocalModelProblem) return error.message;
		return error instanceof Error && error.name === "TimeoutError"
			? "The model took longer than 3 minutes."
			: "The server stopped answering.";
	}
}
