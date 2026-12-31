import { expect, it, vi } from "vitest";
import { UnsupportedEdgeModelEndpoint } from "../src/domain/api-turn-failure";
import { REFUSED_ENDPOINTS } from "../src/domain/custom-model-endpoint-cases";
import { modelEndpointTransport } from "../src/server/adapters/model-endpoint";
import {
	edgeModelEndpointTransport,
	withEdgeModelEndpoints,
} from "../src/server/edge/model-endpoint";

it("streams the original response and preserves request body, credentials and cancellation", async () => {
	const abort = new AbortController();
	const response = new Response("data: fixture\n\n");
	const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(response);
	const transport = edgeModelEndpointTransport(
		"https://openrouter.ai/api/v1",
		fetch,
	);
	const result = await transport.fetch(
		"https://openrouter.ai/api/v1/chat/completions",
		{
			method: "POST",
			body: "fixture",
			headers: { Authorization: "Bearer fixture" },
			signal: abort.signal,
		},
	);
	expect(result).toBe(response);
	const [request, options] = fetch.mock.calls[0];
	expect(request).toBeInstanceOf(Request);
	const sent = request as Request;
	expect(sent.method).toBe("POST");
	expect(sent.headers.get("authorization")).toBe("Bearer fixture");
	expect(await sent.text()).toBe("fixture");
	expect(options?.redirect).toBe("manual");
	abort.abort();
	expect(options?.signal?.aborted).toBe(true);
	await transport.close();
});

it("rejects redirects without following them or forwarding credentials", async () => {
	const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
		new Response(null, {
			status: 302,
			headers: { location: "https://other.example" },
		}),
	);
	const transport = edgeModelEndpointTransport(
		"https://api.openai.com/v1",
		fetch,
	);
	await expect(
		transport.fetch("https://api.openai.com/v1/responses", {
			headers: { authorization: "Bearer fixture" },
		}),
	).rejects.toThrow("redirect refused");
	expect(fetch).toHaveBeenCalledTimes(1);
});

it("normalizes Node-only redirect mode before constructing the edge Request", async () => {
	const NativeRequest = globalThis.Request;
	vi.stubGlobal(
		"Request",
		class extends NativeRequest {
			constructor(input: RequestInfo | URL, init?: RequestInit) {
				if (init?.redirect === "error")
					throw new TypeError("Unsupported edge redirect mode");
				super(input, init);
			}
		},
	);
	try {
		const fetch = vi
			.fn<typeof globalThis.fetch>()
			.mockResolvedValue(new Response("fixture"));
		const transport = edgeModelEndpointTransport(
			"https://openrouter.ai/api/v1",
			fetch,
		);
		await expect(
			transport.fetch("https://openrouter.ai/api/v1/models", {
				redirect: "manual",
			}),
		).resolves.toBeInstanceOf(Response);
	} finally {
		vi.unstubAllGlobals();
	}
});

it("rejects private, IP, insecure and our own addresses before any I/O", () => {
	for (const [base] of [...REFUSED_ENDPOINTS, ["http://api.openai.com/v1"]])
		expect(() => edgeModelEndpointTransport(base), base).toThrow();
});

it("calls a person's own public endpoint, and only that one", async () => {
	const fetch = vi
		.fn<typeof globalThis.fetch>()
		.mockResolvedValue(new Response("ok"));
	const own = edgeModelEndpointTransport("https://gateway.example/v1", fetch);
	await own.fetch("https://gateway.example/v1/chat/completions");
	expect(fetch).toHaveBeenCalledTimes(1);
	await expect(own.fetch("https://other.example/v1/x")).rejects.toThrow();
	expect(fetch).toHaveBeenCalledTimes(1);
});

it("rejects origin and API-path drift without transmitting credentials", async () => {
	const fetch = vi.fn<typeof globalThis.fetch>();
	const transport = edgeModelEndpointTransport(
		"https://api.openai.com/v1",
		fetch,
	);
	for (const url of [
		"https://other.example/v1/responses",
		"https://api.openai.com/other",
		"https://api.openai.com/v10/responses",
		"https://credential@api.openai.com/v1/responses",
	])
		await expect(transport.fetch(url)).rejects.toThrow();
	expect(fetch).not.toHaveBeenCalled();
});

it("selects the native factory only within the edge invocation", async () => {
	await withEdgeModelEndpoints(async () => {
		await Promise.resolve();
		expect(() => modelEndpointTransport("https://edge.ytimesy.com/v1")).toThrow(
			UnsupportedEdgeModelEndpoint,
		);
		await modelEndpointTransport("https://api.openai.com/v1").close();
	});
	const nodeTransport = modelEndpointTransport("https://gateway.example/v1");
	await nodeTransport.close();
});

it("bounds only the wait for a response, so long reasoning streams are not cut at two minutes", async () => {
	vi.useFakeTimers();
	try {
		let passed: AbortSignal | undefined;
		const fetch = vi.fn<typeof globalThis.fetch>(async (_input, init) => {
			passed = init?.signal ?? undefined;
			return new Response("data: started\n\n");
		});
		const transport = edgeModelEndpointTransport(
			"https://openrouter.ai/api/v1",
			fetch,
		);
		await transport.fetch("https://openrouter.ai/api/v1/chat/completions", {
			method: "POST",
			body: "{}",
		});
		await vi.advanceTimersByTimeAsync(10 * 60_000);
		expect(passed?.aborted).toBe(false);

		const stalled = edgeModelEndpointTransport(
			"https://openrouter.ai/api/v1",
			(_input, init) =>
				new Promise<Response>((_resolve, reject) =>
					init?.signal?.addEventListener("abort", () =>
						reject(init.signal?.reason),
					),
				),
		);
		const pending = stalled.fetch(
			"https://openrouter.ai/api/v1/chat/completions",
			{ method: "POST", body: "{}" },
		);
		const outcome = expect(pending).rejects.toThrow("timed out");
		await vi.advanceTimersByTimeAsync(121_000);
		await outcome;
	} finally {
		vi.useRealTimers();
	}
});
