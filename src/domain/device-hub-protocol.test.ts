import { describe, expect, it } from "vitest";
import {
	argsDigest,
	CHAT_READ_OPS,
	COMPUTER_LIST_CHAT,
	COMPUTER_OPS,
	canonicalJson,
	deviceToHub,
	frameChunks,
	HUB_FRAME_BYTES,
	hubToDevice,
	isWriteOp,
	READ_OPS,
	readArgs,
	readLines,
	WRITE_OPS,
} from "./device-hub-protocol";
import {
	generateTurnBoxKeyPair,
	issueReadRequest,
	verifyReadRequest,
} from "./turn-box-grant";

const DEVICE = "11111111-1111-4111-8111-111111111111";
const CHAT = "22222222-2222-4222-8222-222222222222";

describe("canonical arguments", () => {
	it("sorts keys and ignores undefined, so a digest does not depend on order", async () => {
		expect(canonicalJson({ b: 1, a: [2, { d: 1, c: undefined }] })).toBe(
			'{"a":[2,{"d":1}],"b":1}',
		);
		expect(await argsDigest({ turns: 4, beforeId: "x" })).toBe(
			await argsDigest({ beforeId: "x", turns: 4 }),
		);
		expect(await argsDigest({ turns: 4 })).not.toBe(
			await argsDigest({ turns: 5 }),
		);
	});

	it("refuses unknown or oversized arguments", () => {
		expect(readArgs.safeParse({ turns: 99 }).success).toBe(false);
		expect(readArgs.safeParse({ rm: "-rf" }).success).toBe(false);
		expect(readArgs.safeParse({ chatIds: ["a"] }).success).toBe(true);
	});
});

describe("frame chunking", () => {
	it("keeps every piece within the byte limit and never splits a surrogate pair", () => {
		const text =
			"a".repeat(10) + "\u{1F600}".repeat(50_000) + "é".repeat(90_000);
		const pieces = frameChunks(text);
		expect(pieces.join("")).toBe(text);
		for (const piece of pieces) {
			expect(new TextEncoder().encode(piece).length).toBeLessThanOrEqual(
				HUB_FRAME_BYTES,
			);
			// A lone surrogate would not survive its own encoding.
			expect(new TextDecoder().decode(new TextEncoder().encode(piece))).toBe(
				piece,
			);
		}
		expect(frameChunks("")).toEqual([]);
	});
});

describe("frames", () => {
	it("parses the frames of both directions and refuses others", () => {
		expect(
			deviceToHub.safeParse({ t: "chunk", reqId: "r", data: "x" }).success,
		).toBe(true);
		expect(deviceToHub.safeParse({ t: "req" }).success).toBe(false);
		expect(hubToDevice.safeParse({ t: "wake", why: "turn" }).success).toBe(
			true,
		);
		expect(hubToDevice.safeParse({ t: "wake", why: "x" }).success).toBe(false);
	});
});

describe("the read envelope", () => {
	it("round-trips with the longest allowed fields and fails when forged, expired or for another key", async () => {
		const keys = await generateTurnBoxKeyPair();
		const other = await generateTurnBoxKeyPair();
		const now = 1_000_000;
		const token = await issueReadRequest(
			keys.privateKey,
			{
				userId: "u".repeat(128),
				chatId: CHAT,
				deviceId: DEVICE,
				op: "subscribe",
				argsDigest: await argsDigest({ rev: 3 }),
				viewerId: "v".repeat(48),
				viewerLabel: "L".repeat(64),
			},
			now,
		);
		expect(token.length).toBeLessThanOrEqual(1024);
		const opened = await verifyReadRequest(keys.publicKey, token, now + 1);
		expect(opened?.op).toBe("subscribe");
		expect(opened?.chatId).toBe(CHAT);
		expect(await verifyReadRequest(keys.publicKey, token, now + 61_000)).toBe(
			null,
		);
		expect(await verifyReadRequest(other.publicKey, token, now + 1)).toBe(null);
		expect(
			await verifyReadRequest(keys.publicKey, `${token.slice(0, -3)}AAA`, now),
		).toBe(null);
		// A read envelope is not a grant or an identity.
		expect(await verifyReadRequest(keys.publicKey, "ytbg1.x.y", now)).toBe(
			null,
		);
	});
});

describe("reading a relayed stream", () => {
	const body = (...parts: string[]) =>
		new ReadableStream<Uint8Array>({
			start(controller) {
				for (const part of parts)
					controller.enqueue(new TextEncoder().encode(part));
				controller.close();
			},
		});
	const collect = async (stream: ReadableStream<Uint8Array>) => {
		const lines = [];
		for await (const line of readLines(stream)) lines.push(line);
		return lines;
	};

	it("stops at the terminal line, across split chunks", async () => {
		const lines = await collect(
			body('{"t":"result","da', 'ta":1}\n{"t":"end"}\n{"t":"result"}\n'),
		);
		expect(lines).toEqual([{ t: "result", data: 1 }, { t: "end" }]);
	});

	it("reports a stream without a terminal line as failed", async () => {
		const lines = await collect(body('{"t":"delta","data":1}\n'));
		expect(lines.at(-1)).toEqual({ t: "error", code: "device-disconnected" });
	});

	it("passes an error line through", async () => {
		const lines = await collect(body('{"t":"error","code":"denied"}\n'));
		expect(lines).toEqual([{ t: "error", code: "denied" }]);
	});
});

describe("the computer ops (the web reads and writes a local-only user's computer live)", () => {
	it("names list, send, stop and place, which a chat read never serves", () => {
		expect([...COMPUTER_OPS]).toEqual([
			"list",
			"send",
			"stop",
			"place",
			"queued",
		]);
		for (const op of COMPUTER_OPS) expect(READ_OPS).toContain(op);
		for (const op of COMPUTER_OPS) expect(CHAT_READ_OPS).not.toContain(op);
		expect(CHAT_READ_OPS).toContain("page");
	});

	it("tells the writes from the reads", () => {
		expect([...WRITE_OPS]).toEqual(["send", "stop", "place", "queued"]);
		expect(isWriteOp("send")).toBe(true);
		expect(isWriteOp("list")).toBe(false);
		expect(isWriteOp("page")).toBe(false);
	});

	it("takes a bounded list request and refuses an unbounded or unknown one", () => {
		expect(
			readArgs.safeParse({ limit: 100, query: "fix", cursor: "abc" }).success,
		).toBe(true);
		expect(readArgs.safeParse({ limit: 101 }).success).toBe(false);
		expect(readArgs.safeParse({ limit: 0 }).success).toBe(false);
		expect(readArgs.safeParse({ query: "x".repeat(121) }).success).toBe(false);
		expect(readArgs.safeParse({ unknown: 1 }).success).toBe(false);
	});

	it("takes a sealed send, a place and the setting the edge signs, and bounds each", () => {
		expect(
			readArgs.safeParse({
				messageId: "message-0001",
				sealed: "AAAA",
				starts: true,
				newChat: { projectId: "p1", folderId: "f1" },
			}).success,
		).toBe(true);
		expect(readArgs.safeParse({ messageId: "short" }).success).toBe(false);
		expect(readArgs.safeParse({ sealed: "x".repeat(300_001) }).success).toBe(
			false,
		);
		expect(
			readArgs.safeParse({ newChat: { projectId: "", folderId: "f" } }).success,
		).toBe(false);
	});

	it("signs the same digest for the same arguments whatever their order", async () => {
		const a = await argsDigest({ limit: 10, query: "x" });
		const b = await argsDigest({ query: "x", limit: 10 });
		expect(a).toBe(b);
		expect(a).not.toBe(await argsDigest({ limit: 11, query: "x" }));
	});

	it("uses a placeholder chat id for ops that name no chat, inside the envelope's bounds", async () => {
		const keys = await generateTurnBoxKeyPair();
		const envelope = await issueReadRequest(keys.privateKey, {
			userId: "user-1",
			chatId: COMPUTER_LIST_CHAT,
			deviceId: DEVICE,
			op: "list",
			argsDigest: await argsDigest({}),
			viewerId: "viewer-12345678",
			viewerLabel: "Chrome on Mac",
		});
		const opened = await verifyReadRequest(keys.publicKey, envelope);
		expect(opened?.op).toBe("list");
		expect(opened?.chatId).toBe(COMPUTER_LIST_CHAT);
	});

	it("lets a hello_ack carry the ops a hub supports, and an older one omit them", () => {
		const base = {
			t: "hello_ack",
			window: 4,
			frameBytes: 1,
			pingMs: 1,
			presenceMs: 1,
		};
		expect(hubToDevice.safeParse(base).success).toBe(true);
		expect(
			hubToDevice.safeParse({ ...base, ops: ["list", "send"] }).success,
		).toBe(true);
		expect(
			hubToDevice.safeParse({ ...base, ops: Array(33).fill("list") }).success,
		).toBe(false);
	});
});
