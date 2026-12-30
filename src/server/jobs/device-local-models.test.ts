import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { stepCountIs, streamText, tool } from "ai";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import {
	localModelContext,
	localServerModels,
	ollamaChatFetch,
	openLocalModel,
	testLocalModel,
} from "./device-local-models";

const URL_ = "http://127.0.0.1:11434/v1";
type Answer = {
	status?: number;
	json?: unknown;
	lines?: unknown[];
	text?: string;
};
/** A server that answers by path, and what it was asked. */
function server(answers: Record<string, Answer | Answer[]>) {
	const asked: { path: string; body: Record<string, unknown> }[] = [];
	const fetch = vi.fn(async (input: unknown, init?: RequestInit) => {
		const path = new URL(String(input)).pathname;
		asked.push({ path, body: init?.body ? JSON.parse(String(init.body)) : {} });
		const found = answers[path];
		const answer = Array.isArray(found) ? found.shift() : found;
		if (!answer) return new Response("{}", { status: 404 });
		if (answer.text) return new Response(answer.text);
		return answer.lines
			? new Response(
					answer.lines.map((row) => `${JSON.stringify(row)}\n`).join(""),
				)
			: Response.json(answer.json, { status: answer.status ?? 200 });
	}) as unknown as typeof globalThis.fetch;
	return { fetch, asked };
}
const tags = (rows: unknown[]) => ({ "/api/tags": { json: { models: rows } } });
const qwen = {
	name: "qwen3:8b",
	details: { context_length: 40_960 },
	capabilities: ["completion", "tools", "thinking"],
};

it("lists what Ollama has that can work as an agent", async () => {
	const { fetch } = server(
		tags([
			qwen,
			{ name: "embed:latest", capabilities: ["embedding"] },
			{ name: "old:latest", details: {} },
		]),
	);
	expect(await localServerModels("ollama", { url: URL_ }, fetch)).toEqual([
		{ id: "qwen3:8b", label: "qwen3:8b", contextWindow: 32_768 },
		{ id: "old:latest", label: "old", contextWindow: 32_768 },
	]);
});

it("lists LM Studio's models and keeps the size the person loaded one with", async () => {
	const { fetch } = server({
		"/api/v1/models": {
			json: {
				models: [
					{
						type: "llm",
						key: "openai/gpt-oss-20b",
						display_name: "GPT-OSS 20B",
						max_context_length: 131_072,
						loaded_instances: [{ id: "a", config: { context_length: 65_536 } }],
					},
					{ type: "embedding", key: "nomic" },
				],
			},
		},
	});
	expect(await localServerModels("lm-studio", { url: URL_ }, fetch)).toEqual([
		{ id: "openai/gpt-oss-20b", label: "GPT-OSS 20B", contextWindow: 65_536 },
	]);
});

it("gives a model more room on a computer with memory to spare, never past the person's own setting", () => {
	const model = { id: "m", label: "m", maxContext: 131_072 };
	const GB = 1024 ** 3;
	expect(localModelContext(model, 16 * GB)).toBe(32_768);
	expect(localModelContext(model, 64 * GB)).toBe(65_536);
	expect(localModelContext({ ...model, maxContext: 40_960 }, 64 * GB)).toBe(
		40_960,
	);
	expect(localModelContext({ ...model, loadedContext: 48_000 }, 64 * GB)).toBe(
		48_000,
	);
	expect(
		localModelContext({ ...model, maxContext: 16_384 }, 64 * GB),
	).toBeNull();
});

it("says plainly why a local model cannot run", async () => {
	const open = (
		answers: Record<string, Answer>,
		modelId = "qwen3:8b",
		kind: "ollama" | "lm-studio" = "ollama",
	) =>
		openLocalModel({
			server: kind,
			login: { url: URL_ },
			modelId,
			fetch: server(answers).fetch,
		});
	await expect(
		openLocalModel({
			server: "ollama",
			login: { url: URL_ },
			modelId: "x",
			fetch: (async () => {
				throw new TypeError("fetch failed");
			}) as typeof globalThis.fetch,
		}),
	).rejects.toThrow("Ollama is not running. Start it, then send again.");
	await expect(open(tags([]))).rejects.toThrow("no longer has qwen3:8b");
	await expect(
		open(tags([{ ...qwen, capabilities: ["completion"] }])),
	).rejects.toThrow("can't use tools");
	await expect(
		open(tags([{ ...qwen, details: { context_length: 8_192 } }])),
	).rejects.toThrow("can hold only 8,192 tokens");
	const loaded = (context_length: number) => ({
		"/api/v1/models": {
			json: {
				models: [
					{ key: "m", loaded_instances: [{ config: { context_length } }] },
				],
			},
		},
	});
	await expect(open(loaded(4_096), "m", "lm-studio")).rejects.toThrow(
		"loaded with only 4,096 tokens",
	);
	await expect(open(loaded(32_768), "m", "lm-studio")).resolves.toBeTruthy();
});

it("has LM Studio load a model with room for an agent", async () => {
	const { fetch, asked } = server({
		"/api/v1/models": {
			json: { models: [{ key: "m", max_context_length: 131_072 }] },
		},
		"/api/v1/models/load": { json: { status: "loaded" } },
	});
	await openLocalModel({
		server: "lm-studio",
		login: { url: URL_ },
		modelId: "m",
		fetch,
	});
	expect(asked.at(-1)).toEqual({
		path: "/api/v1/models/load",
		body: { model: "m", context_length: 32_768 },
	});
});

/** Rows as LM Studio answered them (llmster 0.1.6, 2026-12-29). */
const lmModel = (loaded: [id: string, context: number][] = []) => ({
	type: "llm",
	key: "qwen3-1.7b",
	display_name: "Qwen3 1.7B",
	loaded_instances: loaded.map(([id, context_length]) => ({
		id,
		engine: "llama.cpp",
		config: { context_length, parallel: 4 },
	})),
	max_context_length: 32_768,
	capabilities: { vision: false, trained_for_tool_use: true },
});
const lmEmbedding = {
	type: "embedding",
	key: "text-embedding-nomic-embed-text-v1.5",
	loaded_instances: [],
	max_context_length: 2_048,
};
const listed = (...models: unknown[]) => ({ json: { models } });
const lmLoaded = {
	json: {
		type: "llm",
		instance_id: "qwen3-1.7b:2",
		load_time_seconds: 7.114,
		status: "loaded",
	},
};
const lmOpen = (
	fetch: typeof globalThis.fetch,
	server: "lm-studio" | "local-server" = "lm-studio",
) =>
	openLocalModel({
		server,
		login: { url: URL_ },
		modelId: "qwen3-1.7b",
		fetch,
	});
const say = (fetch: typeof globalThis.fetch) =>
	fetch(`${URL_}/chat/completions`, {
		method: "POST",
		body: JSON.stringify({ model: "qwen3-1.7b", messages: [] }),
	});

it("runs on LM Studio's roomiest loaded copy and names that copy in the chat", async () => {
	const { fetch, asked } = server({
		"/api/v1/models": listed(
			lmModel([
				["qwen3-1.7b", 4_096],
				["qwen3-1.7b:2", 32_768],
			]),
		),
		"/v1/chat/completions": { json: {} },
	});
	const opened = await lmOpen(fetch);
	expect(opened.model.contextWindow).toBe(32_768);
	await say(opened.fetch);
	expect(asked.map(({ path }) => path)).toEqual([
		"/api/v1/models",
		"/v1/chat/completions",
	]);
	expect(asked.at(-1)?.body.model).toBe("qwen3-1.7b:2");
});

it("chats with the copy LM Studio just loaded", async () => {
	const { fetch, asked } = server({
		"/api/v1/models": listed(lmModel()),
		"/api/v1/models/load": lmLoaded,
		"/v1/chat/completions": { json: {} },
	});
	await say((await lmOpen(fetch)).fetch);
	expect(asked.at(-1)?.body.model).toBe("qwen3-1.7b:2");
});

it("asks LM Studio to report the tokens of a streamed answer: it does not by itself", async () => {
	const { fetch, asked } = server({
		"/api/v1/models": listed(lmModel([["qwen3-1.7b", 32_768]])),
		"/v1/chat/completions": { json: {} },
	});
	const opened = await lmOpen(fetch);
	const send = (body: object) =>
		opened.fetch(`${URL_}/chat/completions`, {
			method: "POST",
			body: JSON.stringify(body),
		});
	await send({ stream: true });
	expect(asked.at(-1)?.body.stream_options).toEqual({ include_usage: true });
	await send({});
	expect(asked.at(-1)?.body).toEqual({ model: "qwen3-1.7b" });
});

it("loads a model once when two chats start on it together", async () => {
	let loads = 0;
	const fetch = (async (input: unknown) => {
		if (String(input).endsWith("/load")) {
			await new Promise((resolve) => setTimeout(resolve, 5));
			loads++;
			return Response.json(lmLoaded.json);
		}
		return Response.json({
			models: [lmModel(loads ? [["qwen3-1.7b:2", 32_768]] : [])],
		});
	}) as typeof globalThis.fetch;
	await Promise.all([lmOpen(fetch), lmOpen(fetch)]);
	await lmOpen(fetch);
	expect(loads).toBe(1);
});

it("treats an LM Studio named by its address as LM Studio", async () => {
	const answers = () => ({
		"/api/v1/models": listed(lmModel(), lmEmbedding),
		"/api/v1/models/load": lmLoaded,
		"/v1/models": {
			json: { data: [{ id: "qwen3-1.7b" }, { id: lmEmbedding.key }] },
		},
	});
	expect(
		await localServerModels(
			"local-server",
			{ url: URL_ },
			server(answers()).fetch,
		),
	).toEqual([{ id: "qwen3-1.7b", label: "Qwen3 1.7B", contextWindow: 32_768 }]);
	const { fetch, asked } = server(answers());
	await lmOpen(fetch, "local-server");
	expect(asked.at(-1)).toEqual({
		path: "/api/v1/models/load",
		body: { model: "qwen3-1.7b", context_length: 32_768 },
	});
});

it("treats an Ollama named by its address as Ollama: its own chat API, with room", async () => {
	const answers = () => ({
		"/": { text: "Ollama is running" },
		...tags([qwen, { name: "embed:latest", capabilities: ["embedding"] }]),
		"/v1/models": { json: { data: [{ id: "qwen3:8b" }, { id: "embed" }] } },
		"/api/chat": { json: { message: { content: "ok" }, done: true } },
	});
	expect(
		await localServerModels(
			"local-server",
			{ url: URL_ },
			server(answers()).fetch,
		),
	).toEqual([{ id: "qwen3:8b", label: "qwen3:8b", contextWindow: 32_768 }]);
	const { fetch, asked } = server(answers());
	const opened = await openLocalModel({
		server: "local-server",
		login: { url: URL_ },
		modelId: "qwen3:8b",
		fetch,
	});
	await opened.fetch(`${URL_}/chat/completions`, {
		method: "POST",
		headers: { authorization: "Bearer mine" },
		body: JSON.stringify({
			model: "qwen3:8b",
			messages: [{ role: "user", content: "hi" }],
		}),
	});
	expect(asked.at(-1)).toMatchObject({
		path: "/api/chat",
		body: { options: { num_ctx: 32_768 } },
	});
	expect(vi.mocked(fetch).mock.calls.at(-1)?.[1]?.headers).toMatchObject({
		authorization: "Bearer mine",
	});
});

it("does not take a server that only answers Ollama's list for Ollama", async () => {
	const { fetch } = server({
		"/": { text: "<html>llama.cpp</html>" },
		...tags([qwen]),
		"/v1/models": { json: { data: [{ id: "org/m", max_model_len: 40_000 }] } },
	});
	expect(await localServerModels("local-server", { url: URL_ }, fetch)).toEqual(
		[{ id: "org/m", label: "m", contextWindow: 40_000 }],
	);
});

it("still lists what any other named server serves", async () => {
	const { fetch } = server({
		"/v1/models": { json: { data: [{ id: "org/m", max_model_len: 40_000 }] } },
	});
	expect(await localServerModels("local-server", { url: URL_ }, fetch)).toEqual(
		[{ id: "org/m", label: "m", contextWindow: 40_000 }],
	);
});

it("keeps a model LM Studio does not call trained for tools: Test says whether it works", async () => {
	const row = {
		...lmModel([["qwen3-1.7b", 32_768]]),
		capabilities: { vision: false, trained_for_tool_use: false },
	};
	const { fetch } = server({
		"/api/v1/models": listed(row),
		"/v1/chat/completions": {
			json: {
				choices: [{ message: { content: "echo ok", tool_calls: [] } }],
			},
		},
	});
	const login = { url: URL_ };
	expect(await localServerModels("lm-studio", login, fetch)).toHaveLength(1);
	expect(
		await testLocalModel({
			server: "lm-studio",
			login,
			modelId: "qwen3-1.7b",
			fetch,
		}),
	).toContain("didn't use the tool");
});

it("passes on LM Studio's own words, which it sends as plain text", async () => {
	const { fetch } = server({
		"/api/v1/models": listed(lmModel([["qwen3-1.7b", 32_768]])),
		"/v1/chat/completions": {
			status: 400,
			json: { error: "The model has crashed." },
		},
	});
	expect(
		await testLocalModel({
			server: "lm-studio",
			login: { url: URL_ },
			modelId: "qwen3-1.7b",
			fetch,
		}),
	).toBe("The model has crashed.");
});

it("tells a missing key from a wrong one", async () => {
	const { fetch } = server({
		"/api/v1/models": { status: 401, json: {} },
		"/v1/models": { status: 401, json: {} },
	});
	for (const kind of ["lm-studio", "local-server"] as const) {
		await expect(localServerModels(kind, { url: URL_ }, fetch)).rejects.toThrow(
			"This server needs a key.",
		);
		await expect(
			localServerModels(kind, { url: URL_, key: "wrong" }, fetch),
		).rejects.toThrow("The server refused this key.");
	}
});

it("runs a tool and an answer through Ollama's own API with the context set", async () => {
	const { fetch, asked } = server({
		"/api/chat": [
			{
				lines: [
					{ message: { role: "assistant", thinking: "Look first." } },
					{
						message: {
							role: "assistant",
							content: "",
							tool_calls: [
								{ function: { name: "bash", arguments: { command: "ls" } } },
							],
						},
					},
					{
						done: true,
						done_reason: "stop",
						prompt_eval_count: 90,
						eval_count: 9,
					},
				],
			},
			{
				lines: [
					{ message: { role: "assistant", content: "Two " } },
					{ message: { role: "assistant", content: "files." } },
					{
						done: true,
						done_reason: "stop",
						prompt_eval_count: 120,
						eval_count: 4,
					},
				],
			},
		],
	});
	const result = streamText({
		model: createOpenAICompatible({
			name: "compatible",
			baseURL: URL_,
			fetch: ollamaChatFetch({ contextWindow: 32_768, images: false, fetch }),
		})("qwen3:8b"),
		messages: [{ role: "user", content: "How many files?" }],
		tools: {
			bash: tool({
				inputSchema: z.object({ command: z.string() }),
				execute: async () => "a\nb",
			}),
		},
		stopWhen: stepCountIs(3),
	});
	expect(await result.text).toBe("Two files.");
	const steps = await result.steps;
	expect(steps[0]?.toolCalls[0]?.input).toEqual({ command: "ls" });
	expect(steps[0]?.reasoningText).toBe("Look first.");
	expect(steps[1]?.usage.inputTokens).toBe(120);
	expect(asked.map((row) => row.path)).toEqual(["/api/chat", "/api/chat"]);
	expect(asked[0]?.body.options).toMatchObject({ num_ctx: 32_768 });
	expect(asked[1]?.body.messages).toMatchObject([
		{ role: "user", content: "How many files?" },
		{
			role: "assistant",
			tool_calls: [
				{ function: { name: "bash", arguments: { command: "ls" } } },
			],
		},
		{ role: "tool", tool_name: "bash", content: "a\nb" },
	]);
});

it("never shows an answer Ollama broke off as finished", async () => {
	const call = async (answer: Answer) => {
		const { fetch } = server({ "/api/chat": answer });
		const response = await ollamaChatFetch({
			contextWindow: 32_768,
			images: false,
			fetch,
		})(`${URL_}/chat/completions`, {
			method: "POST",
			body: JSON.stringify({ model: "m", messages: [], stream: true }),
		});
		return { status: response.status, text: () => response.text() };
	};
	const cut = await call({ lines: [{ message: { content: "Half an" } }] });
	await expect(cut.text()).rejects.toThrow("stopped before it finished");
	const refused = await call({
		status: 500,
		json: { error: "model requires more system memory" },
	});
	expect(refused.status).toBe(500);
	expect(await refused.text()).toContain("more system memory");
});
