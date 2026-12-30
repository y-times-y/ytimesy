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
	/** LM Studio only: its roomiest loaded copy, or null when it has to be loaded. */
	readonly copy?: string | null;
	/** Served by Ollama, so called through its own chat API. */
	readonly ollama?: true;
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
		redirect: "manual",
		signal: AbortSignal.timeout(LOOK_MS),
	});
	if (!response.ok)
		throw new LocalModelProblem(
			response.status === 401 || response.status === 403
				? login.key
					? "The server refused this key."
					: "This server needs a key."
				: `The server answered with an error (HTTP ${response.status}).`,
		);
	return record(await response.json());
}

/** Its front page says so; others (llama.cpp) answer Ollama's list as well. */
async function saysOllama(login: LocalServerLogin, fetch: Fetch) {
	try {
		const response = await fetch(`${root(login.url)}/`, {
			headers: auth(login),
			redirect: "manual",
			signal: AbortSignal.timeout(LOOK_MS),
		});
		return (
			response.ok && (await response.text()).trim() === "Ollama is running"
		);
	} catch {
		return false;
	}
}

async function readModels(
	server: LocalServer,
	login: LocalServerLogin,
	fetch: Fetch,
): Promise<LocalServerModel[]> {
	const lmStudioRows = async () =>
		rows((await read(login, `${root(login.url)}/api/v1/models`, fetch)).models);
	const ollamaModels = async (): Promise<LocalServerModel[]> =>
		rows((await read(login, `${root(login.url)}/api/tags`, fetch)).models)
			.filter((row) => text(row.name))
			.map((row) => {
				const can = Array.isArray(row.capabilities) ? row.capabilities : null;
				const max = size(record(row.details).context_length);
				return {
					id: row.name as string,
					label: (row.name as string).replace(/:latest$/, ""),
					ollama: true,
					// Older versions do not list what a model can do: unknown, not "no".
					...(can ? { tools: can.includes("tools") } : {}),
					...(can ? { images: can.includes("vision") } : {}),
					...(max ? { maxContext: max } : {}),
				};
			});
	if (server === "ollama") return ollamaModels();
	if (server === "lm-studio") return lmStudioModels(await lmStudioRows());
	// So can Ollama, whose OpenAI address drops the start of a long prompt.
	if (await saysOllama(login, fetch)) return ollamaModels();
	// LM Studio can be named by its address too: with a key, another port, or on
	// another computer. Its OpenAI list says neither a model's size nor its kind.
	const named = (await lmStudioRows().catch(() => [])).filter(
		(row) => text(row.key) && Array.isArray(row.loaded_instances),
	);
	if (named.length) return lmStudioModels(named);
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

/**
 * `trained_for_tool_use: false` does not leave a model out: LM Studio still
 * runs it with tools, and Test says whether it uses them.
 */
function lmStudioModels(found: Row[]): LocalServerModel[] {
	return found
		.filter((row) => text(row.key) && (row.type ?? "llm") === "llm")
		.map((row) => {
			const can = record(row.capabilities);
			const [roomiest] = rows(row.loaded_instances)
				.map((copy) => ({
					id: text(copy.id) ?? (row.key as string),
					context: size(record(copy.config).context_length) ?? 0,
				}))
				.sort((a, b) => b.context - a.context);
			const max = size(row.max_context_length);
			return {
				id: row.key as string,
				label: text(row.display_name) ?? (row.key as string),
				copy: roomiest?.id ?? null,
				...(typeof can.vision === "boolean" ? { images: can.vision } : {}),
				...(max ? { maxContext: max } : {}),
				...(roomiest?.context ? { loadedContext: roomiest.context } : {}),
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
	const answer = { id: model.id, label: model.label, contextWindow };
	if (model.ollama)
		return {
			model: answer,
			fetch: ollamaChatFetch({
				contextWindow,
				images: model.images !== false,
				fetch,
			}),
		};
	if (model.copy === undefined) return { model: answer, fetch };
	const copy =
		model.copy ?? (await loadOnce({ ...input, fetch, model, contextWindow }));
	return { model: answer, fetch: chatWithCopy(copy, fetch) };
}

/** Loads under way, so chats that start together share one copy in memory. */
const loading = new Map<string, Promise<string>>();

/**
 * Has LM Studio load the model with room for an agent, and returns the copy's
 * id. Left to itself it loads at its default (8,192 tokens), a chat request
 * cannot raise that, and every load request makes one more copy.
 */
function loadOnce(input: {
	readonly server: LocalServer;
	readonly login: LocalServerLogin;
	readonly fetch: Fetch;
	readonly model: LocalServerModel;
	readonly contextWindow: number;
}): Promise<string> {
	const { login, fetch, model } = input;
	const place = `${root(login.url)} ${model.id}`;
	const load = async () => {
		// A load that ended since the first look left its copy there.
		const now = await readModels(input.server, login, fetch).catch(() => []);
		const there = now.find((row) => row.id === model.id);
		if (there?.copy && localModelContext(there)) return there.copy;
		const loaded = await fetch(`${root(login.url)}/api/v1/models/load`, {
			method: "POST",
			headers: { "content-type": "application/json", ...auth(login) },
			body: JSON.stringify({
				model: model.id,
				context_length: input.contextWindow,
			}),
			redirect: "manual",
		}).catch(() => null);
		if (!loaded?.ok)
			throw new LocalModelProblem(
				`LM Studio could not load ${model.label}. It may need more memory.`,
			);
		const said = record(await loaded.json().catch(() => null));
		return text(said.instance_id) ?? model.id;
	};
	const running =
		loading.get(place) ?? load().finally(() => loading.delete(place));
	loading.set(place, running);
	return running;
}

/**
 * Names the copy in every chat request: a model's name can reach any of its
 * loaded copies, a small one too. Also asks for a streamed answer's token
 * counts, which LM Studio leaves out otherwise.
 */
function chatWithCopy(copy: string, fetch: Fetch): Fetch {
	return (input, init) => {
		const url = String(input instanceof Request ? input.url : input);
		if (!url.endsWith("/chat/completions") || typeof init?.body !== "string")
			return fetch(input, init);
		const body = record(JSON.parse(init.body));
		return fetch(input, {
			...init,
			body: JSON.stringify({
				...body,
				model: copy,
				...(body.stream === true
					? { stream_options: { include_usage: true } }
					: {}),
			}),
		});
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
		const key = new Headers(init.headers).get("authorization");
		const answer = await options.fetch(`${root(url)}/api/chat`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				...(key ? { authorization: key } : {}),
			},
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
			redirect: "manual",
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
				text(body.error) ??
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
