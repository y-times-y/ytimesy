import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { SessionItem } from "../../../../../src/domain/session-item.ts";
import { localY2Source } from "./local-y2-source.ts";
import { ChatStore } from "./store.ts";

let dir: string;
let store: ChatStore;
const KEY = crypto.randomBytes(32);
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-y2src-"));
	store = ChatStore.open(dir, KEY);
});
afterEach(() => {
	store.close();
	fs.rmSync(dir, { recursive: true, force: true });
});

const item = (kind: string, id: string, text: string) =>
	({ kind, id, text }) as unknown as SessionItem;

function chat(chatId: string, folder: string, request: string, reply?: string) {
	store.receiveTurn({
		chatId,
		turnId: `${chatId}-t0`,
		epoch: "e1",
		fromId: "u0",
		items: [
			item("userMessage", "u0", request),
			...(reply ? [item("agentMessage", "a0", reply)] : []),
		],
		messages: [{ role: "user", content: "x" }],
		messagesFrom: 0,
	});
	store.finalizeTurn({
		chatId,
		turnId: `${chatId}-t0`,
		state: "completed",
		fromId: "u0",
		items: [
			item("userMessage", "u0", request),
			...(reply ? [item("agentMessage", "a0", reply)] : []),
		],
	});
	store.setChatMeta(chatId, { folder, localOnly: true });
}

it("lists the project's threads with what was asked and answered, never the Y2 itself", () => {
	const project = store.addLocalProject("/work/shop-app");
	chat("c1", "/work/shop-app", "fix the cart", "Fixed it.");
	chat("c2", "/work/shop-app", "write docs");
	chat("c-other", "/work/elsewhere", "unrelated", "no");
	chat(project.y2ChatId, "/work/shop-app", "what is going on?", "Two threads.");
	const source = localY2Source(store, project.id);
	expect(source).not.toBeNull();
	const found = source?.threads() ?? [];
	expect(found.map((thread) => thread.id).sort()).toEqual(["c1", "c2"]);
	const c1 = found.find((thread) => thread.id === "c1");
	expect(c1).toMatchObject({
		lastRequest: "fix the cart",
		lastReply: "Fixed it.",
		state: "idle",
	});
	expect(found.find((thread) => thread.id === "c2")?.lastReply).toBeNull();
	expect(source?.projectName).toBe("shop-app");
	expect(source?.y2ChatId).toBe(project.y2ChatId);
});

it("finds one thread of the project by id, and no thread of another project or the Y2", () => {
	const project = store.addLocalProject("/work/shop-app");
	chat("c1", "/work/shop-app", "fix the cart", "Fixed it.");
	chat("c-other", "/work/elsewhere", "unrelated");
	const source = localY2Source(store, project.id);
	expect(source?.thread("c1")?.title).toBeTruthy();
	expect(source?.thread("c-other")).toBeNull();
	expect(source?.thread(project.y2ChatId)).toBeNull();
	expect(source?.thread("missing")).toBeNull();
});

it("leaves out an archived thread", () => {
	const project = store.addLocalProject("/work/shop-app");
	chat("c1", "/work/shop-app", "fix the cart");
	store.setChatMeta("c1", { hiddenAt: 1 });
	expect(localY2Source(store, project.id)?.threads()).toEqual([]);
});

it("has no source for a project that is gone or has no Y2", () => {
	const project = store.addLocalProject("/work/shop-app");
	expect(localY2Source(store, "local-unknown")).toBeNull();
	store.setLocalProjectY2(project.id, false);
	expect(localY2Source(store, project.id)).toBeNull();
});

it("reads a helper of a thread by its id, as a helper (never in the threads list)", () => {
	const project = store.addLocalProject("/work/shop-app");
	chat("c1", "/work/shop-app", "fix the cart", "Fixed it.");
	chat("h1", "/work/shop-app", "count the entries", "Two entries.");
	store.putHelper({
		id: "h1",
		parentId: "c1",
		rootId: "c1",
		userId: "u1",
		projectId: "p1",
		title: "Count entries",
		role: "researcher",
		harness: "api" as never,
		listedModelId: "local/codex/gpt-test",
		prompt: "count",
		placement: "shared",
		access: "read_only",
		budget: null,
		fork: null,
		vm: null,
		taskState: "done",
		turnStatus: "completed",
		steps: 2,
		createdAt: "2026-12-08T10:00:00.000Z",
		updatedAt: "2026-12-08T10:00:05.000Z",
	});
	const source = localY2Source(store, project.id);
	expect(source?.threads().map((thread) => thread.id)).toEqual(["c1"]);
	expect(source?.thread("h1")).toMatchObject({
		id: "h1",
		parentId: "c1",
		role: "researcher",
		lastReply: "Two entries.",
	});
	expect(source?.thread("nope")).toBeNull();
});

it("passes a steer on as a steer, and says what the queue did with it", async () => {
	const project = store.addLocalProject("/work/shop-app");
	chat("c1", "/work/shop-app", "fix the cart");
	const asked: unknown[] = [];
	let answer = "steered";
	const source = localY2Source(store, project.id, undefined, {
		submit: async (request) => {
			asked.push(request);
			return answer;
		},
	});
	const send = (released?: true) =>
		source?.send?.({
			chatId: "c1",
			text: "use tabs",
			modelId: "local/anthropic/x",
			...(released ? { released } : {}),
		});
	expect(await send(true)).toMatchObject({
		turnStatus: "running",
		delivery: "steered",
	});
	expect(asked[0]).toMatchObject({ chatId: "c1", released: true });
	answer = "queued";
	expect(await send()).toMatchObject({
		turnStatus: "queued",
		delivery: "queued",
	});
	expect(asked[1]).not.toHaveProperty("released");
	answer = "started";
	expect(await send(true)).toMatchObject({
		turnStatus: "running",
		delivery: "started",
	});
});
