import { afterEach, describe, expect, it, vi } from "vitest";
import {
	generateTurnBoxKeyPair,
	issueTurnBoxGrant,
	verifyTurnBoxGrant,
} from "../../domain/turn-box-grant";
import { scopedDatabase } from "../adapters/database-scope";
import { turnBoxRequestScope, turnBoxSocketScope } from "./turn-box-scope";
import {
	serveTurnBoxSocket,
	type TurnBoxWorkerSocket,
} from "./turn-box-socket";
import { createTunnelServer } from "./turn-box-tunnel";

/**
 * CPU proxy for a box's Worker socket (workerd-free). The Worker is billed
 * CPU time, and in production a socket cost ~7,700 ms. What the CPU buys is
 * countable: a database pool (a new connection: protocol start and
 * authentication) per read or write, an Ed25519 verification and key import
 * per frame, a JSON encode per frame. These tests count them per streamed
 * 500-chunk model call and per 40-step turn.
 *
 * Counts before this change (measured on the parent commit with the same
 * scenarios): 40-step turn = 280 pools; 500 grant verifications = 500
 * signature checks and 500 key imports.
 */
const db = vi.hoisted(() => ({ pools: 0, queries: 0, ended: 0 }));
vi.mock("pg", async () => {
	const { EventEmitter } = await import("node:events");
	class Pool extends EventEmitter {
		constructor() {
			super();
			db.pools++;
		}
		async query() {
			db.queries++;
			return { rows: [] };
		}
		async connect() {
			return { query: this.query, release() {} };
		}
		async end() {
			db.ended++;
		}
	}
	return { Pool };
});

afterEach(() => {
	vi.restoreAllMocks();
	db.pools = 0;
	db.queries = 0;
	db.ended = 0;
});

const URL_ = "postgres://box:box@127.0.0.1:1/box";
const noDispatch = async () => undefined;

/** One 40-step turn, as the socket sees it: per step a model call (box active, authorization, reservation), a progress write (lease check and write) and a checkpoint; a renewal (four reads and a write) every fifth step. */
async function runTurn(scope: <T>(run: () => Promise<T>) => Promise<T>) {
	const op = () => scope(async () => scopedDatabase()?.query("select 1"));
	for (let step = 1; step <= 40; step++) {
		await op();
		await op();
		await op();
		await op();
		await op();
		await op();
		if (step % 5 === 0) for (let read = 0; read < 5; read++) await op();
	}
}

describe("a box socket's database connections", () => {
	it("before: a pool for every read and write of a 40-step turn", async () => {
		await runTurn(turnBoxRequestScope(URL_, noDispatch));
		expect(db.queries).toBe(40 * 6 + 8 * 5);
		expect(db.pools).toBe(db.queries);
		expect(db.ended).toBe(db.pools);
	});

	it("after: one pool for the whole socket, closed when it ends", async () => {
		const own = turnBoxSocketScope(URL_, noDispatch);
		await runTurn(own.scope);
		expect(db.queries).toBe(40 * 6 + 8 * 5);
		expect(db.pools).toBe(1);
		expect(db.ended).toBe(0);
		await own.close();
		expect(db.ended).toBe(1);
	});
});

describe("the grant a box presents on every frame", () => {
	it("is verified once, not once per frame (500 frames: 1 signature check, 1 key import)", async () => {
		const keys = await generateTurnBoxKeyPair();
		const grant = await issueTurnBoxGrant(keys.privateKey, {
			userId: "00000000-0000-4000-8000-000000000001",
			sessionId: "00000000-0000-4000-8000-000000000002",
			turnId: "00000000-0000-4000-8000-000000000003",
			leaseId: "00000000-0000-4000-8000-000000000004",
			boxId: "b",
		});
		const verify = vi.spyOn(crypto.subtle, "verify");
		const importKey = vi.spyOn(crypto.subtle, "importKey");
		for (let frame = 0; frame < 500; frame++)
			expect((await verifyTurnBoxGrant(keys.publicKey, grant))?.userId).toBe(
				"00000000-0000-4000-8000-000000000001",
			);
		expect(verify).toHaveBeenCalledTimes(1);
		expect(importKey).toHaveBeenCalledTimes(1);
	});

	it("is still refused once expired, forged or presented to another key", async () => {
		const keys = await generateTurnBoxKeyPair();
		const other = await generateTurnBoxKeyPair();
		const ids = {
			userId: "00000000-0000-4000-8000-000000000001",
			sessionId: "00000000-0000-4000-8000-000000000002",
			turnId: "00000000-0000-4000-8000-000000000003",
			leaseId: "00000000-0000-4000-8000-000000000004",
			boxId: "b",
		};
		const grant = await issueTurnBoxGrant(keys.privateKey, ids, 1_000);
		expect(await verifyTurnBoxGrant(keys.publicKey, grant, 2_000)).not.toBe(
			null,
		);
		// The same token after its expiry: refused even though it was verified before.
		expect(await verifyTurnBoxGrant(keys.publicKey, grant, 1e13)).toBe(null);
		expect(await verifyTurnBoxGrant(other.publicKey, grant, 2_000)).toBe(null);
		const [prefix, body, signature] = grant.split(".") as [
			string,
			string,
			string,
		];
		// Change a character in the middle: the last base64 characters carry
		// padding bits, so replacing them sometimes left the bytes unchanged.
		const middle = Math.floor(signature.length / 2);
		const swapped = signature[middle] === "A" ? "B" : "A";
		const forged = `${prefix}.${body}.${signature.slice(0, middle)}${swapped}${signature.slice(middle + 1)}`;
		expect(await verifyTurnBoxGrant(keys.publicKey, forged, 2_000)).toBe(null);
	});
});

describe("a streamed model call through the tunnel", () => {
	it("500 upstream chunks leave as a handful of frames, one JSON encode each, no per-chunk credit frames", async () => {
		const sent: string[] = [];
		let authorized = 0;
		let handled = 0;
		const server = createTunnelServer((text) => sent.push(text), {
			allowed: () => true,
			authorize: async () => {
				authorized++;
				return true;
			},
			handle: async () => {
				handled++;
				let index = 0;
				return new Response(
					new ReadableStream<Uint8Array>({
						pull(controller) {
							if (index++ >= 500) controller.close();
							else
								controller.enqueue(
									new TextEncoder().encode(
										`data: {"delta":"${"x".repeat(280)}"}\n\n`,
									),
								);
						},
					}),
				);
			},
		});
		const stringify = vi.spyOn(JSON, "stringify");
		await server.frame(
			JSON.stringify({
				t: "req",
				id: "call-1",
				path: "/box/v1/model/v1/messages",
				headers: { authorization: "Bearer grant" },
				body: "{}",
			}),
		);
		// Credit: the box acknowledges as it consumes; replay it as a fast reader would.
		const frames = sent.map(
			(text) => JSON.parse(text) as { t: string; n?: number },
		);
		const chunks = frames.filter((frame) => frame.t === "res-chunk");
		expect(handled).toBe(1);
		expect(authorized).toBe(1);
		expect(frames.at(-1)?.t).toBe("res-end");
		// 500 x ~300 bytes = 150 KB: a few 48 KB frames plus coalesced tails.
		expect(chunks.length).toBeLessThanOrEqual(8);
		// About two encodes per frame sent (and the test's own), nowhere near one per upstream chunk (500).
		expect(stringify.mock.calls.length).toBeLessThanOrEqual(20);
	});
});

describe("a box socket's end", () => {
	it("closes its database scope once, after its messages, when the socket closes", async () => {
		const listeners: Record<string, (() => void)[]> = {};
		const socket: TurnBoxWorkerSocket = {
			accept: () => undefined,
			send: () => undefined,
			close: () => undefined,
			addEventListener: ((type: string, listener: () => void) => {
				listeners[type] = [...(listeners[type] ?? []), listener];
			}) as TurnBoxWorkerSocket["addEventListener"],
		};
		const onClose = vi.fn(async () => undefined);
		serveTurnBoxSocket(
			socket,
			{
				userId: "00000000-0000-4000-8000-000000000001",
				sessionId: "00000000-0000-4000-8000-000000000002",
				turnId: "00000000-0000-4000-8000-000000000003",
				leaseId: "00000000-0000-4000-8000-000000000004",
				boxId: "b",
			},
			() => {
				throw new Error("not used");
			},
			undefined,
			undefined,
			undefined,
			onClose,
		);
		for (const listener of listeners.close ?? []) listener();
		for (const listener of listeners.error ?? []) listener();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(onClose).toHaveBeenCalledTimes(1);
	});
});
