import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SessionItem } from "../../../../src/domain/session-item.ts";
import { createChatsCall } from "./chats-bridge.ts";
import {
	answerChatsRequest,
	parseChatsRequest,
} from "./store-chats/chat-requests.ts";
import { ChatStore } from "./store-chats/store.ts";

describe("parseChatsRequest", () => {
	it("takes only the reads it knows, with bounded fields", () => {
		expect(parseChatsRequest({ op: "list" })).toEqual({ op: "list" });
		expect(parseChatsRequest({ op: "page", chatId: "c", turns: 4 })).toEqual({
			op: "page",
			chatId: "c",
			turns: 4,
		});
		expect(
			parseChatsRequest({ op: "since", chatId: "c", rev: 3, count: 9 }),
		).toEqual({ op: "since", chatId: "c", rev: 3, count: 9 });
		expect(parseChatsRequest({ op: "blob", hash: "a".repeat(64) })).toEqual({
			op: "blob",
			hash: "a".repeat(64),
		});
	});

	it("refuses anything else", () => {
		for (const bad of [
			null,
			"list",
			{},
			{ op: "drop table" },
			{ op: "page" },
			{ op: "page", chatId: "" },
			{ op: "page", chatId: "c", turns: 0 },
			{ op: "page", chatId: "c", turns: 1.5 },
			{ op: "page", chatId: "c", turns: 1000 },
			{ op: "page", chatId: "x".repeat(300) },
			{ op: "since", chatId: "c", rev: -1, count: 0 },
			{ op: "since", chatId: "c", rev: "1", count: 0 },
			{ op: "detail", chatId: "c" },
			{ op: "blob", hash: "../../etc/passwd" },
			{ op: "blob", hash: "A".repeat(64) },
			{ op: "remember", chatId: "c", fields: { big: "x".repeat(70_000) } },
		])
			expect(parseChatsRequest(bad), JSON.stringify(bad)).toBeNull();
	});
});

describe("with no store", () => {
	it("says off for every read so the page reads the server", () => {
		expect(answerChatsRequest(null, { op: "list" })).toEqual({
			available: false,
		});
		expect(answerChatsRequest(null, { op: "page", chatId: "c" })).toEqual({
			local: false,
			reason: "off",
		});
		expect(
			answerChatsRequest(null, { op: "since", chatId: "c", rev: 0, count: 0 }),
		).toEqual({ local: false, reason: "off" });
		expect(answerChatsRequest(null, { op: "blob", hash: "a".repeat(64) })).toBe(
			null,
		);
	});
});

describe("with a store", () => {
	let dir: string;
	let store: ChatStore;
	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-chatsreq-"));
		store = ChatStore.open(dir, crypto.randomBytes(32));
	});
	afterEach(() => {
		store.close();
		fs.rmSync(dir, { recursive: true, force: true });
	});

	it("answers a page, a blob and a note, and falls back to off when the store throws", () => {
		store.receiveTurn({
			chatId: "c1",
			turnId: "t1",
			epoch: "e",
			fromId: "u1",
			items: [{ kind: "userMessage", id: "u1", text: "hello" } as SessionItem],
			messages: [{ role: "user", content: "hello" }],
			messagesFrom: 0,
		});
		const page = answerChatsRequest(store, { op: "page", chatId: "c1" });
		expect(page).toMatchObject({ local: true, items: [{ id: "u1" }] });
		const hash = store.putBlob(new Uint8Array([1, 2, 3]));
		expect(answerChatsRequest(store, { op: "blob", hash })).toEqual(
			new Uint8Array([1, 2, 3]),
		);
		expect(
			answerChatsRequest(store, { op: "remember", chatId: "c1", folder: "f" }),
		).toBe(true);
		store.close();
		expect(answerChatsRequest(store, { op: "page", chatId: "c1" })).toEqual({
			local: false,
			reason: "off",
		});
		store = ChatStore.open(dir, crypto.randomBytes(32));
	});
});

/** A worker stand-in: answers chats-request messages the way runner-worker does. */
function fakeWorker(answer: (request: unknown) => unknown | "silent") {
	const emitter = new EventEmitter();
	return {
		postMessage(message: unknown) {
			const { type, id, request } = message as {
				type: string;
				id: number;
				request: unknown;
			};
			if (type !== "chats-request") return;
			const result = answer(request);
			if (result === "silent") return;
			queueMicrotask(() =>
				emitter.emit("message", { type: "chats-reply", id, answer: result }),
			);
		},
		on: (event: "message", listener: (message: unknown) => void) =>
			emitter.on(event, listener),
		off: (event: "message", listener: (message: unknown) => void) =>
			emitter.off(event, listener),
	};
}

describe("the main process's call to the worker", () => {
	it("forwards a checked request and returns the worker's answer", async () => {
		const seen: unknown[] = [];
		const worker = fakeWorker((request) => {
			seen.push(request);
			return { local: true, ok: 1 };
		});
		const call = createChatsCall(() => worker);
		expect(await call({ op: "page", chatId: "c1", turns: 2 })).toEqual({
			local: true,
			ok: 1,
		});
		expect(seen).toEqual([{ op: "page", chatId: "c1", turns: 2 }]);
	});

	it("answers a bad request or a missing worker as a miss, without asking the worker", async () => {
		const seen: unknown[] = [];
		const worker = fakeWorker((request) => seen.push(request));
		expect(await createChatsCall(() => worker)({ op: "nope" })).toEqual({
			local: false,
			reason: "off",
		});
		expect(seen).toEqual([]);
		const none = createChatsCall(() => null);
		expect(await none({ op: "list" })).toEqual({ available: false });
		expect(await none({ op: "page", chatId: "c" })).toEqual({
			local: false,
			reason: "off",
		});
		expect(await none({ op: "blob", hash: "a".repeat(64) })).toBeNull();
	});

	it("gives up on a worker that does not answer", async () => {
		const worker = fakeWorker(() => "silent");
		const call = createChatsCall(() => worker, { timeoutMs: 20 });
		expect(await call({ op: "page", chatId: "c" })).toEqual({
			local: false,
			reason: "off",
		});
	});

	it("waits for a move, which may have to start the chat's cloud machine", async () => {
		const worker = new EventEmitter() as never as {
			postMessage(message: { id: number }): void;
			emit(event: string, value: unknown): void;
			on: never;
			off: never;
		};
		worker.postMessage = (message) => {
			setTimeout(
				() =>
					worker.emit("message", {
						type: "chats-reply",
						id: message.id,
						answer: { ok: true },
					}),
				60,
			);
		};
		const call = createChatsCall(() => worker, { timeoutMs: 20 });
		expect(
			await call({ op: "move-to-computer", chatId: "c", folder: "/p" }),
		).toEqual({ ok: true });
		expect(await call({ op: "list" })).toEqual({ available: false });
	});

	it("reports a send the worker never answered, by the route's provider only", async () => {
		const worker = fakeWorker(() => "silent");
		const stalled: string[] = [];
		const call = createChatsCall(() => worker, {
			timeoutMs: 20,
			onSendStalled: (errorClass) => stalled.push(errorClass),
		});
		expect(
			await call({
				op: "send",
				chatId: "11111111-1111-4111-8111-111111111111",
				clientTurnId: "22222222-2222-4222-8222-222222222222",
				text: "secret words",
				modelId: "local/codex/gpt-x",
			}),
		).toEqual({ started: false, reason: "off" });
		expect(stalled).toEqual(["CodexSendStalledError"]);
		// A read that times out is not a stalled send.
		await call({ op: "page", chatId: "c" });
		expect(stalled).toHaveLength(1);
	});

	it("a send made while the runner restarts waits for it, and is refused only when it never comes back", async () => {
		const send = {
			op: "send",
			chatId: "11111111-1111-4111-8111-111111111111",
			clientTurnId: "22222222-2222-4222-8222-222222222222",
			text: "hello",
			modelId: "local/codex/gpt-x",
		};
		const worker = fakeWorker(() => ({ started: true }));
		let current: ReturnType<typeof fakeWorker> | null = null;
		const call = createChatsCall(() => current, {
			expectWorker: () => true,
			waitForWorkerMs: 400,
		});
		const pending = call(send);
		setTimeout(() => {
			current = worker;
		}, 60);
		expect(await pending).toEqual({ started: true });
		// A read does not wait: the page reads the server meanwhile.
		current = null;
		expect(await call({ op: "page", chatId: "c" })).toEqual({
			local: false,
			reason: "off",
		});
		// A runner that stays down: the send is refused after the wait.
		const never = createChatsCall(() => null, {
			expectWorker: () => true,
			waitForWorkerMs: 50,
		});
		expect(await never(send)).toEqual({ started: false, reason: "off" });
		// Not expected here (the store is not in use): no wait.
		const off = createChatsCall(() => null, {
			expectWorker: () => false,
			waitForWorkerMs: 5_000,
		});
		const began = Date.now();
		await off(send);
		expect(Date.now() - began).toBeLessThan(500);
	});

	it("a send to a runner that has restarted but is not ready yet is asked again until it is", async () => {
		const send = {
			op: "send",
			chatId: "11111111-1111-4111-8111-111111111111",
			clientTurnId: "22222222-2222-4222-8222-222222222222",
			text: "hello",
			modelId: "local/codex/gpt-x",
		};
		let asked = 0;
		const worker = fakeWorker(() => {
			asked += 1;
			return asked < 3 ? { started: false, reason: "off" } : { started: true };
		});
		const call = createChatsCall(() => worker, {
			expectWorker: () => true,
			waitForWorkerMs: 2_000,
		});
		expect(await call(send)).toEqual({ started: true });
		expect(asked).toBe(3);
	});

	it("a send the worker took and never answered is not sent again", async () => {
		const send = {
			op: "send",
			chatId: "11111111-1111-4111-8111-111111111111",
			clientTurnId: "22222222-2222-4222-8222-222222222222",
			text: "hello",
			modelId: "local/codex/gpt-x",
		};
		let asked = 0;
		const worker = fakeWorker(() => {
			asked += 1;
			return "silent";
		});
		const call = createChatsCall(() => worker, {
			timeoutMs: 20,
			expectWorker: () => true,
			waitForWorkerMs: 2_000,
		});
		expect(await call(send)).toEqual({ started: false, reason: "off" });
		expect(asked).toBe(1);
	});

	it("a held send never reaches the worker and times out like a stuck runner (development hook)", async () => {
		const seen: unknown[] = [];
		const worker = fakeWorker((request) => {
			seen.push(request);
			return { started: true };
		});
		const stalled: string[] = [];
		const call = createChatsCall(() => worker, {
			timeoutMs: 20,
			onSendStalled: (errorClass) => stalled.push(errorClass),
			holdSend: () => true,
		});
		expect(
			await call({
				op: "send",
				chatId: "11111111-1111-4111-8111-111111111111",
				clientTurnId: "22222222-2222-4222-8222-222222222222",
				text: "held words",
				modelId: "local/anthropic/claude-x",
			}),
		).toEqual({ started: false, reason: "off" });
		expect(seen).toEqual([]);
		expect(stalled).toEqual(["AnthropicSendStalledError"]);
		// Reads still go through.
		await call({ op: "page", chatId: "c" });
		expect(seen).toHaveLength(1);
	});

	it("matches each answer to its own request", async () => {
		const worker = fakeWorker((request) => ({
			echo: (request as { chatId?: string }).chatId,
		}));
		const call = createChatsCall(() => worker);
		const [a, b] = await Promise.all([
			call({ op: "page", chatId: "a" }),
			call({ op: "page", chatId: "b" }),
		]);
		expect(a).toEqual({ echo: "a" });
		expect(b).toEqual({ echo: "b" });
	});
});
