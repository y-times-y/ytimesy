import { describe, expect, it, vi } from "vitest";
import type { ClientSocket } from "../sockets/client-socket";
import { artifactsOverShim } from "./artifacts-shim";
import { cronTickId, startMinuteCron } from "./cron";
import { createOriginShimClient, OriginShimError } from "./do-client";
import {
	ORIGIN_NONCE_HEADER,
	ORIGIN_SIGNATURE_HEADER,
	ORIGIN_TIMESTAMP_HEADER,
	signOriginCall,
	verifyOriginCall,
} from "./origin-signature";
import { createTaskRunner } from "./tasks";
import { deferredClientSocket } from "./upgrade";

const SECRET = "s".repeat(40);

describe("origin signature", () => {
	const call = {
		timestamp: "1000",
		nonce: "n1",
		method: "POST",
		path: "/do/v1/ModelConversation/chat-1/note",
		body: '{"a":1}',
	};
	it("verifies what it signed and nothing else", async () => {
		const signature = await signOriginCall(SECRET, call);
		expect(signature).toMatch(/^v1=[0-9a-f]{64}$/);
		const ok = (changes: object, secret = SECRET, now = 1000) =>
			verifyOriginCall(secret, { ...call, ...changes, signature }, now);
		expect(await ok({})).toBe(true);
		expect(await ok({ body: '{"a":2}' })).toBe(false);
		expect(await ok({ path: "/do/v1/ModelConversation/chat-2/note" })).toBe(
			false,
		);
		expect(await ok({ nonce: "n2" })).toBe(false);
		expect(await ok({}, "t".repeat(40))).toBe(false);
		// Outside the skew window, either way.
		expect(await ok({}, SECRET, 1000 + 61_000)).toBe(false);
		expect(await ok({}, SECRET, 1000 - 61_000)).toBe(false);
		expect(
			await verifyOriginCall(SECRET, { ...call, signature: "v1=zz" }, 1000),
		).toBe(false);
	});
});

describe("shim client", () => {
	it("posts a signed JSON call to /do/v1/<class>/<id>/<method>", async () => {
		const seen: Request[] = [];
		const client = createOriginShimClient({
			baseUrl: "https://edge.example",
			secret: SECRET,
			now: () => 5000,
			nonce: () => "nonce-1",
			fetch: async (input, init) => {
				seen.push(new Request(input, init));
				return Response.json({ revision: 7 });
			},
		});
		const result = await client.call({
			class: "ModelConversation",
			id: "chat/with slash",
			method: "noteBoxTurn",
			body: { turn: "t1" },
		});
		expect(result).toEqual({ revision: 7 });
		const request = seen[0];
		const url = new URL(request.url);
		expect(request.method).toBe("POST");
		expect(url.pathname).toBe(
			"/do/v1/ModelConversation/chat%2Fwith%20slash/noteBoxTurn",
		);
		const body = await request.text();
		expect(JSON.parse(body)).toEqual({ turn: "t1" });
		expect(request.headers.get(ORIGIN_TIMESTAMP_HEADER)).toBe("5000");
		expect(request.headers.get(ORIGIN_NONCE_HEADER)).toBe("nonce-1");
		// The Worker side verifies with the same module.
		expect(
			await verifyOriginCall(
				SECRET,
				{
					timestamp: "5000",
					nonce: "nonce-1",
					method: "POST",
					path: url.pathname,
					body,
					signature: request.headers.get(ORIGIN_SIGNATURE_HEADER) ?? "",
				},
				5000,
			),
		).toBe(true);
	});

	it("turns a non-200 answer into an OriginShimError and refuses bad names", async () => {
		const client = createOriginShimClient({
			baseUrl: "https://edge.example",
			secret: SECRET,
			fetch: async () =>
				Response.json(
					{ error: "Not your chat.", code: "forbidden" },
					{ status: 403 },
				),
		});
		await expect(
			client.call({ class: "UserHub", id: "u1", method: "read" }),
		).rejects.toMatchObject({
			status: 403,
			message: "Not your chat.",
			code: "forbidden",
		});
		await expect(
			client.call({ class: "../x", id: "u1", method: "read" }),
		).rejects.toThrow("Invalid");
		expect(() =>
			createOriginShimClient({ baseUrl: "https://e.example", secret: "short" }),
		).toThrow("32 characters");
		expect(new OriginShimError(500, "x")).toBeInstanceOf(Error);
	});

	it("carries the Artifacts namespace over the same contract", async () => {
		const calls: Array<{ class: string; id: string; method: string }> = [];
		const shim = {
			call: async (call: {
				class: string;
				id: string;
				method: string;
				body?: unknown;
			}) => {
				calls.push(call);
				return call.method === "readBlob"
					? {
							base64: Buffer.from("hello").toString("base64"),
							type: "text/plain",
						}
					: { remote: "https://git.example/r" };
			},
		};
		const repo = await artifactsOverShim(shim as never).get("memory-u1");
		expect(await repo.info()).toEqual({ remote: "https://git.example/r" });
		const blob = await repo.readBlob("abc");
		expect(await blob?.text()).toBe("hello");
		expect(
			calls.map((call) => `${call.class}/${call.id}/${call.method}`),
		).toEqual(["artifacts/memory-u1/info", "artifacts/memory-u1/readBlob"]);
	});
});

describe("task runner (after-response work)", () => {
	it("tracks work, swallows its errors and drains at shutdown", async () => {
		const runner = createTaskRunner();
		let finish: () => void = () => undefined;
		runner.track(new Promise<void>((done) => (finish = done)));
		runner.track(Promise.reject(new Error("boom")));
		expect(runner.size).toBeGreaterThan(0);
		const draining = runner.drain(5000);
		finish();
		expect(await draining).toBe(0);
		expect(runner.size).toBe(0);
	});

	it("gives up on a task that never ends, and says how many were left", async () => {
		const runner = createTaskRunner();
		runner.track(new Promise(() => undefined));
		expect(await runner.drain(20)).toBe(1);
	});

	it("warns once about a task older than its lease", async () => {
		vi.useFakeTimers();
		try {
			const warn = vi.fn();
			const runner = createTaskRunner({ maxAgeMs: 1000, warn });
			runner.track(new Promise(() => undefined));
			await vi.advanceTimersByTimeAsync(1500);
			expect(warn).toHaveBeenCalledTimes(1);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("minute cron", () => {
	it("derives one id per minute and runs only on the node that wins the claim", async () => {
		expect(cronTickId(10)).toBe(cronTickId(10));
		expect(cronTickId(10)).not.toBe(cronTickId(11));
		expect(cronTickId(10)).toMatch(
			/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/,
		);
		const claimed = new Set<number>();
		const claim = async (minute: number) => {
			if (claimed.has(minute)) return false;
			claimed.add(minute);
			return true;
		};
		let clock = 120 * 60_000;
		const ran: string[] = [];
		const node = (name: string) =>
			startMinuteCron({
				claim,
				now: () => clock,
				intervalMs: 3_600_000,
				run: async (minute) => void ran.push(`${name}:${minute}`),
				hourly: async () => void ran.push(`${name}:hourly`),
			});
		const a = node("a");
		const b = node("b");
		await a.tick();
		await b.tick();
		expect(ran).toEqual(["a:120", "a:hourly"]);
		// The same minute again: this node does not ask twice.
		await a.tick();
		expect(ran).toHaveLength(2);
		clock += 60_000;
		await b.tick();
		await a.tick();
		expect(ran.slice(2)).toEqual(["b:121"]);
		await a.stop();
		await b.stop();
	});

	it("retries a minute whose claim failed and keeps going after a failing run", async () => {
		let attempts = 0;
		const errors: unknown[] = [];
		const cron = startMinuteCron({
			now: () => 5 * 60_000,
			intervalMs: 3_600_000,
			claim: async () => {
				attempts += 1;
				if (attempts === 1) throw new Error("db down");
				return true;
			},
			run: async () => {
				throw new Error("edge down");
			},
			onError: (error) => errors.push(error),
		});
		await cron.tick();
		await cron.tick();
		expect(attempts).toBe(2);
		expect(errors).toHaveLength(2);
		await cron.stop();
	});
});

describe("deferred browser socket", () => {
	function fake() {
		const sent: Array<string | Uint8Array> = [];
		const listeners: {
			message: Array<(data: string | Uint8Array, binary: boolean) => void>;
			close: Array<() => void>;
		} = { message: [], close: [] };
		const socket: ClientSocket = {
			open: true,
			send: (data) => void sent.push(data),
			close: vi.fn(),
			onMessage: (listener) => void listeners.message.push(listener),
			onClose: (listener) => void listeners.close.push(listener),
		};
		return { socket, sent, listeners };
	}

	it("holds sends and listeners until the handshake finishes, in order", () => {
		const pair = deferredClientSocket();
		const received: string[] = [];
		pair.socket.onMessage((data) => void received.push(String(data)));
		pair.socket.send("first");
		pair.socket.send("second");
		const real = fake();
		pair.attach(real.socket);
		expect(real.sent).toEqual(["first", "second"]);
		pair.socket.send("third");
		expect(real.sent).toEqual(["first", "second", "third"]);
		real.listeners.message[0]("hello", false);
		expect(received).toEqual(["hello"]);
	});

	it("closes the real socket when the session ended before the handshake", () => {
		const pair = deferredClientSocket();
		pair.socket.send("dropped");
		pair.socket.close(4001, "done");
		expect(pair.socket.open).toBe(false);
		const real = fake();
		pair.attach(real.socket);
		expect(real.socket.close).toHaveBeenCalledWith(4001, "done");
		expect(real.sent).toEqual([]);
	});
});
