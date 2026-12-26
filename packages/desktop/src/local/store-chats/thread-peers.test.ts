import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
	AGENT_SENDS_PER_HOUR,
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

it("says so when nothing was sent, and stops at the hourly limit", async () => {
	store.addLocalProject("/code/shop-app");
	thread("Build the API", "/code/shop-app", "x", "Done.");
	const page = thread("Orders page", "/code/shop-app", "x", "Drawn.");
	const message = { id: "Build the API", text: "Hi", mode: "steer" } as const;
	expect(
		await peers(vi.fn(async () => "the queue is not ready")).send(
			page,
			message,
		),
	).toBe("Not sent: the queue is not ready");
	const { send, submit } = peers();
	for (let i = 0; i < AGENT_SENDS_PER_HOUR; i++) await send(page, message);
	expect(await send(page, message)).toContain("Not sent: at most");
	expect(submit).toHaveBeenCalledTimes(AGENT_SENDS_PER_HOUR);
	expect(await send(page, { ...message, id: "nobody" })).toContain(
		"No such thread",
	);
});
