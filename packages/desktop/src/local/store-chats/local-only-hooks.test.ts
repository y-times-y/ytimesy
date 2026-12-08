import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { SessionItemId } from "../../../../../src/domain/ids.ts";
import type { SessionItem } from "../../../../../src/domain/session-item.ts";
import { TurnBoxTurnSession } from "../../../../../src/server/jobs/turn-box-client.ts";
import { createLocalHooks } from "./local-turn-session.ts";
import { ChatStore } from "./store.ts";

let dir: string;
let store: ChatStore;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-local-only-"));
	store = ChatStore.open(dir, Buffer.alloc(32, 9));
});
afterEach(() => {
	store.close();
	fs.rmSync(dir, { recursive: true, force: true });
});

const CHAT = "22222222-2222-4222-8222-222222222222";
const identity = (turnId: string) => ({
	id: turnId,
	session_id: CHAT,
	user_id: "user-1",
	connection_id: null,
	connection_revision: 'local:{"provider":"anthropic"}',
	model_id: "claude-sonnet-5-5",
	lease_id: "lease",
	settings: {},
	failover: null,
	run_attempts: 0,
});
const user = (id: string, text: string) =>
	({ kind: "userMessage", id: SessionItemId(id), text }) as SessionItem;
const answer = (id: string, text: string) =>
	({ kind: "agentMessage", id: SessionItemId(id), text }) as SessionItem;

function hooks(localOnly = true) {
	return createLocalHooks({
		store,
		epoch: "launch-1",
		userId: "user-1",
		contentFree: true,
		localOnly,
	});
}

it("a standalone turn is written to the store and marks the chat local-only with its placement", async () => {
	const h = hooks();
	const placement = { projectId: "p1", folder: "/work/app" };
	// The send tells the hooks where a new chat belongs before its row exists.
	expect(h.send?.localOnly?.facts(CHAT, placement)).toMatchObject({
		folder: "/work/app",
		projectId: "p1",
	});
	const first = user("m1", "hello");
	const inner = TurnBoxTurnSession.standalone(identity("t1"), {
		ports: async () => null,
	});
	inner.seedHistory(
		{ messages: [{ role: "user", content: "hello" }], items: [first] },
		first.id,
		0,
	);
	const session = h.session(inner);
	await session.history();
	const reply = answer("a1", "hi");
	await session.checkpoint(
		[
			{ role: "user", content: "hello" },
			{ role: "assistant", content: "hi" },
		],
		[first, reply],
	);
	await session.finalize("completed", [first, reply]);
	const info = store.chatInfo(CHAT);
	expect(info?.meta).toMatchObject({
		localOnly: true,
		folder: "/work/app",
		placedProject: "p1",
		turnCount: 1,
	});
	// The server lists no such chat: `projectId` stays unset, so the sidebar keeps it under its folder.
	expect(info?.meta?.projectId).toBeUndefined();
	expect(info?.itemCount).toBe(2);
	expect(h.send?.store.localOnly?.(CHAT)).toBe(true);
	// Later turns find the placement in the store, with no send naming it.
	expect(hooks().send?.localOnly?.facts(CHAT)).toMatchObject({
		folder: "/work/app",
		projectId: "p1",
	});
});

it("a second turn counts, and a chat the server holds is never marked local-only", async () => {
	const h = hooks();
	const first = user("m1", "one");
	const a = TurnBoxTurnSession.standalone(identity("t1"), {
		ports: async () => null,
	});
	a.seedHistory({ messages: [], items: [first] }, first.id, 0);
	const s1 = h.session(a);
	await s1.history();
	await s1.finalize("completed", [first, answer("a1", "x")]);
	const second = user("m2", "two");
	const b = TurnBoxTurnSession.standalone(identity("t2"), {
		ports: async () => null,
	});
	b.seedHistory({ messages: [], items: [second] }, second.id, 0);
	const s2 = h.session(b);
	await s2.history();
	await s2.finalize("completed", [second, answer("a2", "y")]);
	expect(store.chatInfo(CHAT)?.meta?.turnCount).toBe(2);
	// Without the mode the standalone start is still offered (a chat only this
	// computer holds has no server to go on with), marked off: the send decides.
	expect(hooks(false).send?.localOnly?.mode).toBe(false);
	expect(hooks(true).send?.localOnly?.mode).toBe(true);
});
