import { createAnthropic } from "@ai-sdk/anthropic";
import { generateText, streamText } from "ai";
import { describe, expect, it } from "vitest";
import worker, { handleRequest } from "./worker";

const env = { FAKE_MODEL_KEY: "fake-key-for-tests" };
const noSleep = async () => {};

function call(
	path: string,
	init: RequestInit & { key?: string | null } = {},
	vars: Record<string, string> = {},
) {
	const { key = env.FAKE_MODEL_KEY, ...rest } = init;
	return handleRequest(
		new Request(`https://fake.test${path}`, {
			...rest,
			headers: {
				"content-type": "application/json",
				...(key ? { "x-api-key": key } : {}),
				...(rest.headers as Record<string, string> | undefined),
			},
		}),
		{ ...env, ...vars },
		{ sleep: noSleep },
	);
}

const message = (text: string, extra: Record<string, unknown> = {}) =>
	JSON.stringify({
		model: "claude-haiku-5-5",
		max_tokens: 1024,
		messages: [{ role: "user", content: text }],
		...extra,
	});

describe("fake model worker", () => {
	it("answers /health without a key and reveals nothing", async () => {
		const response = await call("/health", { key: null });
		expect(response.status).toBe(200);
		expect(await response.text()).not.toContain(env.FAKE_MODEL_KEY);
	});

	it("is closed without the exact key, and fails closed when no key is configured", async () => {
		for (const key of [null, "wrong", `${env.FAKE_MODEL_KEY}x`]) {
			const response = await call("/v1/messages", {
				method: "POST",
				key,
				body: message("hi"),
			});
			expect(response.status).toBe(401);
			expect(await response.text()).not.toContain(env.FAKE_MODEL_KEY);
		}
		const open = await handleRequest(
			new Request("https://fake.test/v1/messages", {
				method: "POST",
				headers: { "x-api-key": "" },
				body: message("hi"),
			}),
			{},
			{ sleep: noSleep },
		);
		expect(open.status).toBe(401);
		const models = await call("/v1/models", { key: "wrong" });
		expect(models.status).toBe(401);
	});

	it("lists the models our catalog offers", async () => {
		const response = await call("/v1/models");
		const body = (await response.json()) as {
			data: { id: string }[];
			has_more: boolean;
		};
		expect(body.has_more).toBe(false);
		const ids = body.data.map((row) => row.id);
		expect(ids).toContain("claude-haiku-5-5");
		expect(ids).toContain("claude-sonnet-5-5");
	});

	it("replies exactly the word asked for, in a non-streaming body with usage", async () => {
		const response = await call("/v1/messages", {
			method: "POST",
			body: message("Reply with exactly the word zebra42 and nothing else."),
		});
		const body = (await response.json()) as {
			type: string;
			role: string;
			model: string;
			content: { type: string; text: string }[];
			stop_reason: string;
			usage: { input_tokens: number; output_tokens: number };
		};
		expect(body.type).toBe("message");
		expect(body.role).toBe("assistant");
		expect(body.model).toBe("claude-haiku-5-5");
		expect(body.content).toEqual([{ type: "text", text: "zebra42" }]);
		expect(body.stop_reason).toBe("end_turn");
		expect(body.usage.input_tokens).toBeGreaterThan(0);
		expect(body.usage.output_tokens).toBeGreaterThan(0);
	});

	it("answers a short canned sentence otherwise, and reads the last user message of block content", async () => {
		const response = await call("/v1/messages", {
			method: "POST",
			body: JSON.stringify({
				model: "claude-haiku-5-5",
				max_tokens: 10,
				messages: [
					{
						role: "user",
						content: "Reply with exactly the word old and nothing else.",
					},
					{ role: "assistant", content: "old" },
					{ role: "user", content: [{ type: "text", text: "what is up" }] },
				],
			}),
		});
		const text = ((await response.json()) as { content: { text: string }[] })
			.content[0].text;
		expect(text).not.toBe("old");
		expect(text.length).toBeGreaterThan(5);
		expect(text.length).toBeLessThan(200);
	});

	it("ignores params it does not know (thinking, tools, metadata, cache_control, betas)", async () => {
		const response = await call("/v1/messages", {
			method: "POST",
			headers: { "anthropic-beta": "thinking-binding-controls-2026-08-01" },
			body: message("Reply with exactly the word ok and nothing else.", {
				thinking: { type: "adaptive", blockBinding: {} },
				tools: [{ name: "bash", input_schema: { type: "object" } }],
				tool_choice: { type: "auto" },
				metadata: { user_id: "x" },
				system: [
					{ type: "text", text: "s", cache_control: { type: "ephemeral" } },
				],
				temperature: 0.2,
			}),
		});
		expect(response.status).toBe(200);
	});

	it("rejects a body that is not a messages request with an Anthropic-shaped error", async () => {
		const response = await call("/v1/messages", {
			method: "POST",
			body: "not json",
		});
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			type: "error",
			error: { type: "invalid_request_error" },
		});
		const empty = await call("/v1/messages", { method: "POST", body: "{}" });
		expect(empty.status).toBe(400);
	});

	it("streams the event sequence Anthropic's API does", async () => {
		const response = await call("/v1/messages", {
			method: "POST",
			body: message("Reply with exactly the word pong and nothing else.", {
				stream: true,
			}),
		});
		expect(response.headers.get("content-type")).toContain("text/event-stream");
		const raw = await response.text();
		const events = raw
			.split("\n\n")
			.filter(Boolean)
			.map((block) => {
				const [eventLine, dataLine] = block.split("\n");
				return {
					event: eventLine.replace("event: ", ""),
					data: JSON.parse(dataLine.replace("data: ", "")),
				};
			});
		const names = events.map((row) => row.event);
		expect(names[0]).toBe("message_start");
		expect(names).toContain("content_block_start");
		expect(names).toContain("content_block_delta");
		expect(names.slice(-3)).toEqual([
			"content_block_stop",
			"message_delta",
			"message_stop",
		]);
		for (const row of events) expect(row.data.type).toBe(row.event);
		const text = events
			.filter((row) => row.event === "content_block_delta")
			.map((row) => row.data.delta.text)
			.join("");
		expect(text).toBe("pong");
		const delta = events.find((row) => row.event === "message_delta");
		expect(delta?.data.delta.stop_reason).toBe("end_turn");
		expect(delta?.data.usage.output_tokens).toBeGreaterThan(0);
	});

	it("emulates latency: time to first token, then the token rate (env, with a query override)", async () => {
		const waits: number[] = [];
		const run = async (path: string, vars: Record<string, string> = {}) => {
			waits.length = 0;
			const response = await handleRequest(
				new Request(`https://fake.test${path}`, {
					method: "POST",
					headers: { "x-api-key": env.FAKE_MODEL_KEY },
					body: message("Tell me something.", { stream: true }),
				}),
				{ ...env, ...vars },
				{ sleep: async (ms) => void waits.push(ms) },
			);
			await response.text();
			return [...waits];
		};
		const byDefault = await run("/v1/messages");
		expect(byDefault[0]).toBe(600);
		expect(byDefault.length).toBeGreaterThan(2);
		// After the first token each token waits 1000 / 60 ms.
		expect(byDefault.slice(1).every((ms) => Math.abs(ms - 1000 / 60) < 1)).toBe(
			true,
		);
		expect((await run("/v1/messages", { FAKE_TTFT_MS: "250" }))[0]).toBe(250);
		expect((await run("/v1/messages?ttft=40&tps=1000"))[0]).toBe(40);
		// A query cannot ask for an absurd wait.
		expect((await run("/v1/messages?ttft=99999999"))[0]).toBeLessThanOrEqual(
			10_000,
		);
		// The non-streaming body waits for the whole reply once.
		waits.length = 0;
		await handleRequest(
			new Request("https://fake.test/v1/messages", {
				method: "POST",
				headers: { "x-api-key": env.FAKE_MODEL_KEY },
				body: message("Tell me something."),
			}),
			env,
			{ sleep: async (ms) => void waits.push(ms) },
		);
		expect(waits).toHaveLength(1);
		expect(waits[0]).toBeGreaterThanOrEqual(600);
	});

	it("answers other paths 404 and the wrong method 405", async () => {
		expect((await call("/nope")).status).toBe(404);
		expect((await call("/v1/messages", { method: "GET" })).status).toBe(405);
	});

	it("exports a Worker fetch handler", async () => {
		const response = await worker.fetch(
			new Request("https://fake.test/health"),
			env,
		);
		expect(response.status).toBe(200);
	});
});

/** The same client code our turns use: the AI SDK's Anthropic provider, pointed at the fake's /v1. */
describe("through the AI SDK Anthropic client", () => {
	const viaFake = ((input: RequestInfo | URL, init?: RequestInit) =>
		handleRequest(new Request(input, init), env, {
			sleep: noSleep,
		})) as typeof fetch;
	const provider = createAnthropic({
		apiKey: env.FAKE_MODEL_KEY,
		baseURL: "https://fake.test/v1",
		fetch: viaFake,
	});

	it("streamText reads the stream: text, finish reason and usage", async () => {
		const result = streamText({
			model: provider("claude-haiku-5-5"),
			prompt: "Reply with exactly the word zebra and nothing else.",
			providerOptions: { anthropic: { thinking: { type: "adaptive" } } },
		});
		expect(await result.text).toBe("zebra");
		expect(await result.finishReason).toBe("stop");
		const usage = await result.usage;
		expect(usage.inputTokens).toBeGreaterThan(0);
		expect(usage.outputTokens).toBeGreaterThan(0);
	});

	it("generateText reads the JSON body", async () => {
		const result = await generateText({
			model: provider("claude-sonnet-5-5"),
			prompt: "Reply with exactly the word kiwi and nothing else.",
		});
		expect(result.text).toBe("kiwi");
		expect(result.finishReason).toBe("stop");
	});

	it("is refused with a wrong key, as the API does", async () => {
		const wrong = createAnthropic({
			apiKey: "wrong-key-1234",
			baseURL: "https://fake.test/v1",
			fetch: viaFake,
		});
		await expect(
			generateText({
				model: wrong("claude-haiku-5-5"),
				prompt: "hi",
				maxRetries: 0,
			}),
		).rejects.toThrow();
	});
});

describe("responses stay uncompressed", () => {
	// Cloudflare's edge compresses with zstd; the origin's Node cannot decode it
	// (zlib.createZstdDecompress is missing) and the web process dies on the error.
	it("tells the edge not to transform any response", async () => {
		const responses = [
			await call("/health", { key: null }),
			await call("/v1/models"),
			await call("/v1/messages", { method: "POST", body: message("hi") }),
			await call("/v1/messages", { method: "POST", body: message("hi", { stream: true }) }),
			await call("/v1/messages", { method: "POST", body: "{}", key: "wrong" }),
		];
		for (const response of responses)
			expect(response.headers.get("cache-control")).toContain("no-transform");
	});
});


describe("a prompt that asks for work", () => {
	const shell = {
		name: "bash",
		description: "Run a command",
		input_schema: {
			type: "object",
			properties: { timeoutMs: { type: "number" }, command: { type: "string" } },
			required: ["command"],
		},
	};

	it("calls the shell tool once with a sleep of that length", async () => {
		const response = await call("/v1/messages", {
			method: "POST",
			body: message("Do some work [work 45]", { tools: [shell] }),
		});
		const body = (await response.json()) as {
			stop_reason: string;
			content: { type: string; name?: string; input?: Record<string, unknown> }[];
		};
		expect(body.stop_reason).toBe("tool_use");
		const use = body.content.find((block) => block.type === "tool_use");
		expect(use?.name).toBe("bash");
		expect(String(use?.input?.command)).toMatch(/sleep 45/);
	});

	it("writes and reads back a proof file for reclaim drills", async () => {
		const command = async (text: string) => {
			const response = await call("/v1/messages", {
				method: "POST",
				body: message(text, { tools: [shell] }),
			});
			const body = (await response.json()) as { content: { type: string; input?: Record<string, unknown> }[] };
			return String(body.content.find((block) => block.type === "tool_use")?.input?.command);
		};
		expect(await command("[work 5] [write mark-1]")).toBe("echo mark-1 > drill-proof.txt; sleep 5; echo done");
		expect(await command("[work 1] [cat]")).toBe("echo proof=$(cat drill-proof.txt 2>&1); sleep 1; echo done");
		expect(await command("[work 5]")).toBe("sleep 5; echo done");
	});

	it("streams the tool call too", async () => {
		const response = await call("/v1/messages", {
			method: "POST",
			body: message("[work 5]", { tools: [shell], stream: true }),
		});
		const text = await response.text();
		expect(text).toContain('"type":"tool_use"');
		expect(text).toContain("input_json_delta");
		expect(text).toContain('"stop_reason":"tool_use"');
	});

	it("answers in text once the tool result is back", async () => {
		const response = await call("/v1/messages", {
			method: "POST",
			body: JSON.stringify({
				model: "claude-haiku-5-5",
				max_tokens: 1024,
				tools: [shell],
				messages: [
					{ role: "user", content: "[work 5]" },
					{ role: "assistant", content: [{ type: "tool_use", id: "toolu_1", name: "bash", input: { command: "sleep 5" } }] },
					{ role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "ok" }] },
				],
			}),
		});
		const body = (await response.json()) as { stop_reason: string };
		expect(body.stop_reason).toBe("end_turn");
	});

	it("still answers with the word the first prompt asked for, after the tool result", async () => {
		const response = await call("/v1/messages", {
			method: "POST",
			body: JSON.stringify({
				model: "claude-haiku-5-5",
				max_tokens: 1024,
				tools: [shell],
				messages: [
					{ role: "user", content: "Reply with exactly the word zebra7 and nothing else. [work 5]" },
					{ role: "assistant", content: [{ type: "tool_use", id: "toolu_1", name: "bash", input: { command: "sleep 5" } }] },
					{ role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "ok" }] },
				],
			}),
		});
		const body = (await response.json()) as { content: { text?: string }[] };
		expect(body.content[0]?.text).toBe("zebra7");
	});

	it("stays text only without the marker or without a shell tool", async () => {
		for (const init of [
			{ body: message("hello", { tools: [shell] }) },
			{ body: message("[work 5]", { tools: [{ name: "read", input_schema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } }] }) },
		]) {
			const response = await call("/v1/messages", { method: "POST", ...init });
			expect(((await response.json()) as { stop_reason: string }).stop_reason).toBe("end_turn");
		}
	});
});

describe("finding the shell tool first", () => {
	const search = {
		name: "search_tools",
		input_schema: {
			type: "object",
			properties: { query: { type: "string" } },
			required: ["query"],
		},
	};
	const shell = {
		name: "bash",
		input_schema: { type: "object", properties: { command: { type: "string" } }, required: ["command"] },
	};
	const asked = { role: "user", content: "Reply with exactly the word zebra7 and nothing else. [work 9]" };
	const use = (id: string, name: string, input: unknown) => ({ role: "assistant", content: [{ type: "tool_use", id, name, input }] });
	const result = (id: string) => ({ role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] });
	const ask = (messages: unknown[], tools: unknown[]) =>
		call("/v1/messages", { method: "POST", body: JSON.stringify({ model: "claude-haiku-5-5", max_tokens: 1024, tools, messages }) }).then(
			(response) => response.json() as Promise<{ stop_reason: string; content: { type: string; name?: string; text?: string; input?: Record<string, unknown> }[] }>,
		);

	it("searches for the shell when only search_tools is offered", async () => {
		const body = await ask([asked], [search]);
		expect(body.stop_reason).toBe("tool_use");
		expect(body.content[0]?.name).toBe("search_tools");
		expect(String(body.content[0]?.input?.query)).toMatch(/bash|shell/i);
	});

	it("runs the shell once the search made it available", async () => {
		const body = await ask([asked, use("t1", "search_tools", { query: "bash" }), result("t1")], [search, shell]);
		expect(body.content[0]?.name).toBe("bash");
		expect(String(body.content[0]?.input?.command)).toMatch(/sleep 9/);
	});

	it("does not search forever when the shell never shows up", async () => {
		const body = await ask([asked, use("t1", "search_tools", { query: "bash" }), result("t1")], [search]);
		expect(body.stop_reason).toBe("end_turn");
		expect(body.content[0]?.text).toBe("zebra7");
	});

	it("answers with the word after the shell ran", async () => {
		const body = await ask(
			[asked, use("t1", "search_tools", { query: "bash" }), result("t1"), use("t2", "bash", { command: "sleep 9" }), result("t2")],
			[search, shell],
		);
		expect(body.stop_reason).toBe("end_turn");
		expect(body.content[0]?.text).toBe("zebra7");
	});
});
