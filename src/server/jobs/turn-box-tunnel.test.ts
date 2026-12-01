import { describe, expect, it, vi } from "vitest";
import { TURN_BOX_TUNNEL_WINDOW } from "#/domain/turn-box-tunnel";
import { isCutConnection } from "../adapters/freestyle/provider-retry";
import {
	createTunnelServer,
	type TunnelServerOptions,
} from "../edge/turn-box-tunnel";
import { TunnelClient, TunnelClosed } from "./turn-box-tunnel-client";

/**
 * The tunnel in isolation (domain/turn-box-tunnel.ts): a fake socket pair,
 * the real edge end and the real box end.
 */
function pair(options: Partial<TunnelServerOptions> = {}) {
	const toEdge: string[] = [];
	const toBox: string[] = [];
	let boxEnd: TunnelClient;
	const signals: AbortSignal[] = [];
	const handle: TunnelServerOptions["handle"] =
		options.handle ??
		(async (request) => Response.json({ echoed: await request.text() }));
	const server = createTunnelServer(
		(text) => {
			toBox.push(text);
			queueMicrotask(() => boxEnd.handle(text));
		},
		{
			allowed: () => true,
			authorize: async () => true,
			coalesceMs: 1,
			...options,
			handle: (request) => {
				signals.push(request.signal);
				return handle(request);
			},
		},
	);
	boxEnd = new TunnelClient((text) => {
		toEdge.push(text);
		void server.frame(text);
	});
	return { server, client: boxEnd, toEdge, toBox, signals };
}

const post = (client: TunnelClient, body: string, init: RequestInit = {}) =>
	client.fetch("https://edge.test/box/v1/port", {
		method: "POST",
		headers: { authorization: "Bearer grant" },
		body,
		...init,
	});

describe("the box socket's tunnel", () => {
	it("answers a call with the route's status, headers and body", async () => {
		const { client } = pair({
			handle: async (request) =>
				Response.json(
					{
						got: await request.text(),
						auth: request.headers.get("authorization"),
					},
					{ status: 409, headers: { "x-reason": "lease" } },
				),
		});
		const response = await post(client, '{"op":"x"}');
		expect(response.status).toBe(409);
		expect(response.headers.get("x-reason")).toBe("lease");
		expect(await response.json()).toEqual({
			got: '{"op":"x"}',
			auth: "Bearer grant",
		});
	});

	it("runs calls at once: a slow stream does not hold up a renewal", async () => {
		let release: () => void = () => undefined;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const { client } = pair({
			handle: async (request) => {
				if (request.url.includes("slow")) {
					await gate;
					return new Response("late");
				}
				return new Response("quick");
			},
		});
		const slow = client.fetch("https://edge.test/box/v1/model/slow", {
			method: "POST",
			body: "{}",
		});
		const quick = await client.fetch("https://edge.test/box/v1/renew", {
			method: "POST",
			body: "{}",
		});
		expect(await quick.text()).toBe("quick");
		release();
		expect(await (await slow).text()).toBe("late");
	});

	it("streams a long answer in order, in bounded chunks, and reads it whole", async () => {
		const parts = Array.from(
			{ length: 200 },
			(_, index) => `${String(index).padStart(3, "0")}:${"x".repeat(2_000)}\n`,
		);
		const { client, toBox } = pair({
			handle: async () =>
				new Response(
					new ReadableStream({
						pull(controller) {
							const next = parts.shift();
							if (next) controller.enqueue(new TextEncoder().encode(next));
							else controller.close();
						},
					}),
				),
		});
		const response = await post(client, "{}");
		const text = await response.text();
		const lines = text.trim().split("\n");
		expect(lines).toHaveLength(200);
		expect(lines.map((line) => Number(line.slice(0, 3)))).toEqual(
			Array.from({ length: 200 }, (_, index) => index),
		);
		// Joined into 48 KB frames, not one frame per upstream chunk.
		const chunks = toBox.filter((text) => text.startsWith('{"t":"res-chunk"'));
		expect(chunks.length).toBeLessThan(40);
	});

	it("does not read the upstream faster than the box consumes it (backpressure)", async () => {
		let pulled = 0;
		const { client } = pair({
			handle: async () =>
				new Response(
					new ReadableStream({
						pull(controller) {
							pulled++;
							controller.enqueue(new Uint8Array(60 * 1024).fill(97));
							if (pulled >= 400) controller.close();
						},
					}),
				),
		});
		const response = await post(client, "{}");
		const reader = (response.body as ReadableStream<Uint8Array>).getReader();
		await reader.read();
		await new Promise((resolve) => setTimeout(resolve, 50));
		// One chunk read: the edge may be a window (plus what the stream holds) ahead, never the whole answer.
		expect(pulled).toBeLessThan(TURN_BOX_TUNNEL_WINDOW + 10);
		let total = 0;
		for (;;) {
			const next = await reader.read();
			if (next.done) break;
			total += next.value.length;
		}
		expect(pulled).toBe(400);
		expect(total).toBeGreaterThan(399 * 60 * 1024);
	});

	it("cancel: aborting the call aborts the edge's request (and its upstream)", async () => {
		let upstreamCancelled = false;
		const { client, signals } = pair({
			handle: async () =>
				new Response(
					new ReadableStream({
						pull(controller) {
							controller.enqueue(new TextEncoder().encode("data\n"));
							return new Promise((resolve) => setTimeout(resolve, 5));
						},
						cancel() {
							upstreamCancelled = true;
						},
					}),
				),
		});
		const controller = new AbortController();
		const response = await post(client, "{}", { signal: controller.signal });
		const reader = (response.body as ReadableStream<Uint8Array>).getReader();
		await reader.read();
		controller.abort();
		await expect(reader.read()).rejects.toThrow();
		await vi.waitFor(() => expect(upstreamCancelled).toBe(true));
		expect(signals[0]?.aborted).toBe(true);
	});

	it("cancel before the answer rejects the fetch", async () => {
		const { client } = pair({
			handle: () => new Promise<Response>(() => undefined),
		});
		const controller = new AbortController();
		const call = post(client, "{}", { signal: controller.signal });
		controller.abort();
		await expect(call).rejects.toThrow();
		expect(client.inFlight).toBe(0);
	});

	it("auth refused: credentials of another turn answer 401 and reach no route", async () => {
		let reached = false;
		const { client } = pair({
			authorize: async (headers) =>
				headers.get("authorization") === "Bearer mine",
			handle: async () => {
				reached = true;
				return new Response("secret");
			},
		});
		const refused = await post(client, "{}");
		expect(refused.status).toBe(401);
		expect(reached).toBe(false);
		const accepted = await client.fetch("https://edge.test/box/v1/port", {
			method: "POST",
			headers: { authorization: "Bearer mine" },
			body: "{}",
		});
		expect(await accepted.text()).toBe("secret");
	});

	it("a path the socket does not tunnel answers 404", async () => {
		const { client } = pair({
			allowed: (pathname) => pathname !== "/box/v1/socket",
		});
		const response = await client.fetch("https://edge.test/box/v1/socket", {
			method: "POST",
			body: "{}",
		});
		expect(response.status).toBe(404);
	});

	it("a socket that closes mid-call fails it like a cut connection and aborts the edge's request", async () => {
		const { client, server, signals } = pair({
			handle: () => new Promise<Response>(() => undefined),
		});
		const call = post(client, "{}");
		await new Promise((resolve) => setTimeout(resolve, 5));
		server.close();
		client.closed();
		const error = await call.catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(TunnelClosed);
		expect(isCutConnection(error)).toBe(true);
		expect(signals[0]?.aborted).toBe(true);
		// Nothing more is carried once it is down.
		await expect(post(client, "{}")).rejects.toBeInstanceOf(TunnelClosed);
	});

	it("a socket that closes mid-stream errors the body", async () => {
		const { client } = pair({
			handle: async () =>
				new Response(
					new ReadableStream({
						pull(controller) {
							controller.enqueue(new TextEncoder().encode("partial"));
							return new Promise((resolve) => setTimeout(resolve, 5));
						},
					}),
				),
		});
		const response = await post(client, "{}");
		const reader = (response.body as ReadableStream<Uint8Array>).getReader();
		await reader.read();
		client.closed();
		await expect(
			(async () => {
				for (;;) if ((await reader.read()).done) return;
			})(),
		).rejects.toBeInstanceOf(TunnelClosed);
	});

	it("an edge failure after the head errors the body, before it rejects the fetch", async () => {
		const early = pair({
			handle: async () => {
				throw new Error("boom");
			},
		});
		await expect(post(early.client, "{}")).rejects.toThrow(/connection lost/);
		const late = pair({
			handle: async () =>
				new Response(
					new ReadableStream({
						start(controller) {
							controller.enqueue(new TextEncoder().encode("a"));
						},
						pull() {
							throw new Error("upstream died");
						},
					}),
				),
		});
		const response = await post(late.client, "{}");
		await expect(response.text()).rejects.toThrow(/connection lost/);
	});

	it("inflates the edge's own gzip answer (the history route)", async () => {
		const bytes = await new Response(
			new Blob(['{"history":true}'])
				.stream()
				.pipeThrough(new CompressionStream("gzip")),
		).arrayBuffer();
		const { client } = pair({
			handle: async () =>
				new Response(bytes, { headers: { "content-encoding": "gzip" } }),
		});
		const response = await post(client, "{}");
		expect(response.headers.get("content-encoding")).toBeNull();
		expect(await response.json()).toEqual({ history: true });
	});

	it("carries only what fits one frame: a gzip body or a very large one goes over HTTP", () => {
		const { client } = pair();
		expect(client.canCarry({ body: "{}" })).toBe(true);
		expect(
			client.canCarry({
				body: "{}",
				headers: { "content-encoding": "gzip" },
			}),
		).toBe(false);
		expect(client.canCarry({ body: "x".repeat(5 * 1024 * 1024) })).toBe(false);
		expect(client.canCarry({ body: new Uint8Array(3) })).toBe(false);
	});
});
