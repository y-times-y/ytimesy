import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { answerChatsRequest, parseChatsRequest } from "./chat-requests.ts";
import { ChatStore } from "./store.ts";

const CHAT = "11111111-1111-4111-8111-111111111111";
const TURN = "22222222-2222-4222-8222-222222222222";
const MESSAGE = "33333333-3333-4333-8333-333333333333";

describe("a send with files", () => {
	const send = (extra: object) => ({
		op: "send",
		chatId: CHAT,
		text: "look",
		modelId: "local/anthropic/x",
		clientTurnId: TURN,
		messageId: MESSAGE,
		...extra,
	});

	it("carries the page's wish for a suggestion, and only a true one", () => {
		expect(parseChatsRequest(send({ suggest: true }))).toMatchObject({
			suggest: true,
		});
		expect(parseChatsRequest(send({ suggest: "yes" }))).not.toHaveProperty(
			"suggest",
		);
	});

	it("is taken with its files, checked against the limits the server holds", () => {
		const base64 = Buffer.from("hello").toString("base64");
		expect(
			parseChatsRequest(
				send({
					attachments: [{ name: "a.txt", mediaType: "text/plain", base64 }],
				}),
			),
		).toMatchObject({
			op: "send",
			attachments: [{ name: "a.txt", mediaType: "text/plain", base64 }],
		});
		// Not base64, too many files, a bad shape: not one of ours.
		for (const attachments of [
			[{ name: "a.txt", mediaType: "text/plain", base64: "not base64!" }],
			Array.from({ length: 9 }, () => ({
				name: "a",
				mediaType: "text/plain",
				base64,
			})),
			[{ name: "", mediaType: "text/plain", base64 }],
			"files",
		])
			expect(parseChatsRequest(send({ attachments }))).toBeNull();
	});

	it("is the same send without files", () => {
		expect(parseChatsRequest(send({}))).toEqual({
			op: "send",
			chatId: CHAT,
			text: "look",
			modelId: "local/anthropic/x",
			clientTurnId: TURN,
			messageId: MESSAGE,
		});
	});
});

describe("the waiting messages read", () => {
	let dir: string;
	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-queued-"));
	});
	afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

	it("is parsed and answered from the store, oldest first, as queued user messages", () => {
		expect(parseChatsRequest({ op: "queued", chatId: CHAT })).toEqual({
			op: "queued",
			chatId: CHAT,
		});
		expect(parseChatsRequest({ op: "queued" })).toBeNull();
		const store = ChatStore.open(dir, crypto.randomBytes(32));
		for (const [n, text] of ["first", "second"].entries())
			store.queuePut({
				chatId: CHAT,
				messageId: `m${n}`,
				clientTurnId: `t${n}`,
				text,
				modelId: "local/anthropic/x",
				queuedAt: 100 + n,
				...(n === 1
					? {
							attachments: [
								{
									id: "f1",
									name: "n.txt",
									mediaType: "text/plain",
									size: 5,
									hash: "0".repeat(64),
								},
							],
						}
					: {}),
			});
		const answer = answerChatsRequest(store, { op: "queued", chatId: CHAT });
		expect(answer).toEqual([
			expect.objectContaining({
				kind: "userMessage",
				id: "m0",
				text: "first",
				queued: true,
			}),
			expect.objectContaining({
				id: "m1",
				text: "second",
				queued: true,
				attachments: [
					{ id: "f1", name: "n.txt", mediaType: "text/plain", size: 5 },
				],
			}),
		]);
		// Another chat has none; no store has none.
		expect(answerChatsRequest(store, { op: "queued", chatId: TURN })).toEqual(
			[],
		);
		expect(answerChatsRequest(null, { op: "queued", chatId: CHAT })).toEqual(
			[],
		);
		store.close();
	});

	it("takes a waiting message back (the person's Remove): it leaves the queue and never starts", () => {
		expect(
			parseChatsRequest({ op: "queued", chatId: CHAT, remove: "m0" }),
		).toEqual({ op: "queued", chatId: CHAT, remove: "m0" });
		const store = ChatStore.open(dir, crypto.randomBytes(32));
		const put = (chatId: string, messageId: string) =>
			store.queuePut({
				chatId,
				messageId,
				clientTurnId: `t-${messageId}`,
				text: messageId,
				modelId: "local/anthropic/x",
				queuedAt: 100,
			});
		put(CHAT, "m0");
		put(CHAT, "m1");
		put(TURN, "other");
		// A message of another chat's queue is not this chat's to remove.
		expect(
			answerChatsRequest(store, {
				op: "queued",
				chatId: CHAT,
				remove: "other",
			}),
		).toHaveLength(2);
		expect(store.queueList(TURN).map((entry) => entry.messageId)).toEqual([
			"other",
		]);
		// Its own: gone from the store (what the queue starts from), the rest still waits.
		expect(
			answerChatsRequest(store, { op: "queued", chatId: CHAT, remove: "m0" }),
		).toEqual([expect.objectContaining({ id: "m1", queued: true })]);
		expect(store.queueList(CHAT).map((entry) => entry.messageId)).toEqual([
			"m1",
		]);
		// One a turn already took: nothing to remove, not an error.
		expect(
			answerChatsRequest(store, { op: "queued", chatId: CHAT, remove: "m0" }),
		).toHaveLength(1);
		store.close();
	});
});

describe("a text search", () => {
	it("is taken as a short trimmed query, and nothing else", () => {
		expect(parseChatsRequest({ op: "search", query: "  login loop " })).toEqual(
			{ op: "search", query: "login loop" },
		);
		for (const query of ["", "   ", 5, null, "x".repeat(201)])
			expect(parseChatsRequest({ op: "search", query })).toBeNull();
	});
	it("answers nothing without a store, never an error", () => {
		expect(answerChatsRequest(null, { op: "search", query: "x" })).toEqual({
			hits: [],
			indexing: false,
			indexed: 0,
			total: 0,
		});
	});
});

describe("a send's speed", () => {
	const send = (extra: object) => ({
		op: "send",
		chatId: CHAT,
		text: "look",
		modelId: "local/codex/x",
		clientTurnId: TURN,
		messageId: MESSAGE,
		...extra,
	});
	it("is kept when it is fast and dropped for anything else", () => {
		expect(parseChatsRequest(send({ speed: "fast" }))).toMatchObject({
			speed: "fast",
		});
		for (const speed of ["ultrafast", "standard", 1, null, ""])
			expect(parseChatsRequest(send({ speed }))).not.toHaveProperty("speed");
		expect(parseChatsRequest(send({}))).not.toHaveProperty("speed");
	});
});
