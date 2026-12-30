import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { localRevision } from "../../../../../src/domain/local-route.ts";
import type { LocalSendRequest } from "../../../../../src/server/jobs/local-send.ts";
import { ChatStore } from "./store.ts";
import { storeY2Wakes } from "./y2-wakes.ts";

// The computer's Super agent wakes read from the app's own store: a thread the
// person starts in a project here wakes the project's Super agent with the
// thread's title and what they asked, on the thread's route.

let dir: string;
let store: ChatStore;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-y2wakes-"));
	store = ChatStore.open(dir, crypto.randomBytes(32));
	vi.spyOn(console, "log").mockImplementation(() => undefined);
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
	store.close();
	fs.rmSync(dir, { recursive: true, force: true });
});

it("an archived Super agent is not woken, not even by a wake already on its way: the project's next one is, or nobody", async () => {
	vi.useFakeTimers();
	const project = store.addLocalProject("/code/shop");
	const chatId = crypto.randomUUID();
	store.receiveTurn({
		chatId,
		turnId: "t1",
		epoch: "e",
		fromId: "u1",
		items: [{ kind: "userMessage", id: "u1", text: "Notes" }] as never,
		messages: [{ role: "user", content: "Notes" }],
		messagesFrom: 0,
	});
	store.setChatMeta(chatId, {
		folder: "/code/shop",
		localOnly: true,
		projectId: project.id,
		route: { modelId: "claude-x", revision: localRevision("anthropic") },
	});
	const sent: string[] = [];
	const wakes = storeY2Wakes({
		store,
		submit: async (request) => {
			sent.push(request.chatId);
			return { started: true };
		},
	});
	wakes.started({ chatId, turnId: "t1" });
	store.archiveLocalSuperAgent(project.y2ChatId);
	await vi.advanceTimersByTimeAsync(5_000);
	wakes.settled({ chatId, turnId: "t2", settled: "completed" });
	await vi.advanceTimersByTimeAsync(5_000);
	expect(sent).toEqual([]);
	const scout = store.addLocalSuperAgent(project.id, { name: "Scout" });
	wakes.settled({ chatId, turnId: "t3", settled: "completed" });
	await vi.advanceTimersByTimeAsync(5_000);
	expect(sent).toEqual([scout.id]);
	store.restoreLocalSuperAgent(project.y2ChatId);
	wakes.settled({ chatId, turnId: "t4", settled: "completed" });
	await vi.advanceTimersByTimeAsync(5_000);
	expect(sent).toEqual([scout.id, project.y2ChatId]);
});

it("a thread the person starts in a project here wakes its Super agent with the thread's title and request", async () => {
	vi.useFakeTimers();
	const project = store.addLocalProject("/code/shop");
	const chatId = crypto.randomUUID();
	store.receiveTurn({
		chatId,
		turnId: "t1",
		epoch: "e",
		fromId: "u1",
		items: [
			{ kind: "userMessage", id: "u1", text: "Write the release notes" },
		] as never,
		messages: [{ role: "user", content: "Write the release notes" }],
		messagesFrom: 0,
	});
	store.setChatMeta(chatId, {
		folder: "/code/shop",
		localOnly: true,
		projectId: project.id,
		route: { modelId: "claude-x", revision: localRevision("anthropic") },
	});
	const sent: LocalSendRequest[] = [];
	const wakes = storeY2Wakes({
		store,
		submit: async (request) => {
			sent.push(request);
			return { started: true };
		},
	});
	wakes.started({ chatId, turnId: "t1" });
	await vi.advanceTimersByTimeAsync(10);
	expect(sent.map((request) => request.chatId)).toEqual([project.y2ChatId]);
	expect(sent[0]?.text).toContain(
		'- The person started "Write the release notes" themselves (Write the release notes).',
	);
});

it("a chat on the person's own model wakes no Super agent, whatever that one runs on", async () => {
	vi.useFakeTimers();
	const project = store.addLocalProject("/code/shop");
	const chatId = crypto.randomUUID();
	store.receiveTurn({
		chatId,
		turnId: "t1",
		epoch: "e",
		fromId: "u1",
		items: [{ kind: "userMessage", id: "u1", text: "Private" }] as never,
		messages: [{ role: "user", content: "Private" }],
		messagesFrom: 0,
	});
	store.setChatMeta(chatId, {
		folder: "/code/shop",
		localOnly: true,
		projectId: project.id,
		route: { modelId: "qwen3:8b", revision: localRevision("ollama") },
	});
	const sent: LocalSendRequest[] = [];
	const wakes = storeY2Wakes({
		store,
		submit: async (request) => sent.push(request),
	});
	wakes.started({ chatId, turnId: "t1" });
	wakes.settled({ chatId, turnId: "t1", settled: "completed" });
	await vi.advanceTimersByTimeAsync(10_000);
	expect(sent).toEqual([]);
});
