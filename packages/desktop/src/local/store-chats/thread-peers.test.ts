import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
	AGENT_BURST,
	AGENT_LOOP_WINDOW_MS,
	parseAgentMessage,
} from "../../../../../src/domain/agent-exchange.ts";
import { localRevision } from "../../../../../src/domain/local-route.ts";
import type { SessionItem } from "../../../../../src/domain/session-item.ts";
import { localAgentReply } from "./agent-replies.ts";
import { ChatStore } from "./store.ts";
import { localThreadPeers } from "./thread-peers.ts";

let dir: string;
let store: ChatStore;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-thread-peers-"));
	store = ChatStore.open(dir, crypto.randomBytes(32));
});
afterEach(() => {
	store.close();
	fs.rmSync(dir, { recursive: true, force: true });
});

/** A finished chat in `folder` that said `reply`. */
function thread(title: string, folder: string, asked: string, reply: string) {
	const id = crypto.randomUUID();
	turn(id, asked, reply);
	store.setChatMeta(id, {
		folder,
		localOnly: true,
		route: { modelId: "sonnet", revision: localRevision("claude-code") },
	} as never);
	store.renameChat(id, title);
	return id;
}
function turn(chatId: string, asked: string, reply: string) {
	store.receiveTurn({
		chatId,
		turnId: crypto.randomUUID(),
		epoch: "e1",
		fromId: "i0",
		items: [
			{ id: "i0", kind: "userMessage", text: asked },
			{ id: "i1", kind: "agentMessage", text: reply },
		] as unknown as SessionItem[],
		messages: [{ role: "user", content: asked }],
		messagesFrom: 0,
	});
}
const peers = (submit = vi.fn(async (_: unknown) => "started")) => ({
	submit,
	...localThreadPeers(store, {
		submit: submit as never,
		route: () => "local/claude-code/sonnet",
	}),
});

it("reads another thread of the project by its title or id, and nothing outside the project", () => {
	const project = store.addLocalProject("/code/shop-app");
	store.addLocalProject("/code/other");
	const api = thread("Build the API", "/code/shop-app", "x", "Use /v2/orders.");
	const page = thread("Orders page", "/code/shop-app", "x", "Drawn.");
	const secret = thread("Payroll", "/code/other", "x", "Private words.");
	const { read } = peers();
	expect(read(page, "build the api")).toContain("Use /v2/orders.");
	expect(read(page, api)).toContain("Use /v2/orders.");
	// A short reply is not all the thread knows.
	expect(read(page, api)).toContain("message_thread asks it");
	for (const ref of ["Payroll", secret, project.y2ChatId, page]) {
		const answer = read(page, ref);
		expect(answer).toContain("No such thread in this project.");
		expect(answer).toContain(`"Build the API" (id ${api}, `);
		expect(answer).not.toContain("Private words.");
		expect(answer).not.toContain("Payroll");
	}
});

it("a message starts the other thread's turn, and its answer comes back once", async () => {
	store.addLocalProject("/code/shop-app");
	const api = thread("Build the API", "/code/shop-app", "x", "Done.");
	const page = thread("Orders page", "/code/shop-app", "x", "Drawn.");
	const { send, submit } = peers();
	const said = await send(page, {
		id: "Build the API",
		text: "Which route lists orders?",
		mode: "queue",
		exchangeId: "x1",
		hop: 1,
	});
	expect(said).toContain("its turn started");
	const request = submit.mock.calls[0]?.[0] as { chatId: string; text: string };
	expect(request).toMatchObject({
		chatId: api,
		modelId: "local/claude-code/sonnet",
	});
	expect(parseAgentMessage(request.text)).toMatchObject({
		kind: "request",
		from: { kind: "thread", title: "Orders page", id: page },
		body: "Which route lists orders?",
	});
	turn(api, request.text, "GET /v2/orders.");
	const reply = localAgentReply(store, api);
	expect(reply).toMatchObject({
		chatId: page,
		modelId: "local/claude-code/sonnet",
	});
	expect(parseAgentMessage(reply?.text ?? "")).toMatchObject({
		kind: "reply",
		body: "GET /v2/orders.",
		request: "Which route lists orders?",
		from: { kind: "thread", title: "Build the API" },
	});
	// The turn that reads the reply answers nobody: no loop.
	turn(page, reply?.text ?? "", "Thanks.");
	expect(localAgentReply(store, page)).toBeNull();
	// An exchange the server carries is the server's to answer.
	turn(api, request.text.replace("here-x1", "x1"), "GET /v2/orders.");
	expect(localAgentReply(store, api)).toBeNull();
});

it("lists the project's other threads for a read without a name", () => {
	store.addLocalProject("/code/shop-app");
	const api = thread("Build the API", "/code/shop-app", "x", "Done.");
	const page = thread("Orders page", "/code/shop-app", "x", "Drawn.");
	const list = peers().read(page);
	expect(list).toContain(`"Build the API" (id ${api}, `);
	expect(list).not.toContain("Orders page");
	expect(list).not.toContain("No such thread");
});

it("says so when nothing was sent, and stops only a loop: a repeat, a burst, a full inbox", async () => {
	store.addLocalProject("/code/shop-app");
	const api = thread("Build the API", "/code/shop-app", "x", "Done.");
	const page = thread("Orders page", "/code/shop-app", "x", "Drawn.");
	const message = { id: "Build the API", text: "Hi", mode: "steer" } as const;
	expect(
		await peers(vi.fn(async () => "the queue is not ready")).send(
			page,
			message,
		),
	).toBe("Not sent: the queue is not ready");
	let at = 0;
	const submit = vi.fn(async () => "started");
	const { send } = localThreadPeers(store, {
		submit: submit as never,
		route: () => "local/claude-code/sonnet",
		now: () => at,
	});
	await send(page, message);
	expect(await send(page, message)).toContain("Not sent again");
	for (let i = 1; i < AGENT_BURST; i++)
		await send(page, { ...message, text: `Hi ${i}` });
	expect(await send(page, { ...message, text: "more" })).toContain(
		"one message",
	);
	expect(submit).toHaveBeenCalledTimes(AGENT_BURST);
	// Over time there is no count.
	at += AGENT_LOOP_WINDOW_MS;
	for (let i = 0; i < 60; i++) {
		at += AGENT_LOOP_WINDOW_MS / 5;
		expect(await send(page, { ...message, text: `Later ${i}` })).toContain(
			"Sent to",
		);
	}
	vi.spyOn(store, "queueList").mockReturnValue(Array(50).fill({}) as never);
	at += AGENT_LOOP_WINDOW_MS;
	expect(await send(page, message)).toContain("50 messages waiting");
	expect(store.queueList).toHaveBeenCalledWith(api);
	expect(await send(page, { ...message, id: "nobody" })).toContain(
		"No such thread",
	);
});

it("hands back the question about a paid key instead of sending", async () => {
	store.addLocalProject("/code/shop-app");
	const api = thread("Build the API", "/code/shop-app", "x", "Done.");
	const page = thread("Orders page", "/code/shop-app", "x", "Drawn.");
	const submit = vi.fn(async () => "started");
	const paid = vi.fn(async () => "Not sent: ask first");
	const { send } = localThreadPeers(store, {
		submit: submit as never,
		route: (id) => (id === api ? "local/api/paid" : "local/claude-code/sonnet"),
		paid,
	});
	expect(await send(page, { id: api, text: "Hi", mode: "queue" })).toBe(
		"Not sent: ask first",
	);
	expect(paid).toHaveBeenCalledWith(page, {
		ownModelId: "local/claude-code/sonnet",
		targetModelId: "local/api/paid",
		targetTitle: "Build the API",
	});
	expect(submit).not.toHaveBeenCalled();
});
