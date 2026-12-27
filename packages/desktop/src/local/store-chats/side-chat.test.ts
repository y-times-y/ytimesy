import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { SessionItemId } from "../../../../../src/domain/ids.ts";
import type { SessionItem } from "../../../../../src/domain/session-item.ts";
import { localSideChatId } from "../../../../../src/domain/side-chat.ts";
import { TurnBoxTurnSession } from "../../../../../src/server/jobs/turn-box-client.ts";
import { listChats, readPage } from "./chat-reads.ts";
import { parseChatsRequest, sidePlacement } from "./chat-requests.ts";
import { createLocalHooks } from "./local-turn-session.ts";
import { ChatStore } from "./store.ts";

const MAIN = "22222222-2222-4222-8222-222222222222";
const SIDE = localSideChatId(MAIN);
const TURN = "33333333-3333-4333-8333-333333333333";

let dir: string;
let store: ChatStore;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-side-"));
	store = ChatStore.open(dir, Buffer.alloc(32, 9));
});
afterEach(() => {
	store.close();
	fs.rmSync(dir, { recursive: true, force: true });
});

const hooks = () =>
	createLocalHooks({
		store,
		epoch: "launch-1",
		userId: "user-1",
		contentFree: true,
		localOnly: true,
	});

/** One turn of a chat, up to its first write (`end`: to its end). */
async function turn(
	h: ReturnType<typeof hooks>,
	chatId: string,
	placement: { projectId: string; folder: string; sideOf?: string },
	end = true,
) {
	h.send?.localOnly?.facts(chatId, placement);
	const id = `m-${chatId}`;
	const first = {
		kind: "userMessage",
		id: SessionItemId(id),
		text: "hello",
	} as SessionItem;
	const inner = TurnBoxTurnSession.standalone(
		{
			id: `t-${chatId}`,
			session_id: chatId,
			user_id: "user-1",
			connection_id: null,
			connection_revision: 'local:{"provider":"anthropic"}',
			model_id: "claude-sonnet-5-5",
			lease_id: "lease",
			settings: {},
			failover: null,
			run_attempts: 0,
		},
		{ ports: async () => null },
	);
	inner.seedHistory(
		{ messages: [{ role: "user", content: "hello" }], items: [first] },
		first.id,
		0,
	);
	const session = h.session(inner);
	await session.history();
	if (end) await session.finalize("completed", [first]);
}

it("works in Main's folder, is read by its id and is never a thread", async () => {
	const h = hooks();
	await turn(h, MAIN, { projectId: "p1", folder: "/work/app" }, false);
	const place = sidePlacement(store, MAIN);
	expect(place).toEqual({
		projectId: "p1",
		folder: "/work/app",
		sideOf: MAIN,
	});
	if (!place) return;
	await turn(h, SIDE, place);
	const listed = listChats(store);
	expect(listed.available && listed.chats.map((chat) => chat.id)).toEqual([
		MAIN,
	]);
	expect(readPage(store, { chatId: SIDE })).toMatchObject({
		local: true,
		items: [{ text: "hello" }],
	});
	// After a restart the store alone says whose side chat it is, and that Main works.
	expect(hooks().send?.localOnly?.facts(SIDE)).toMatchObject({
		folder: "/work/app",
		side: { parentId: MAIN, parentTurnStatus: "running" },
	});
	expect(hooks().send?.store.sideOf?.(SIDE)).toBe(MAIN);
	expect(hooks().send?.localOnly?.facts(MAIN).side).toBeUndefined();
	// A side chat has none of its own, and an unknown chat has nowhere to work.
	expect(sidePlacement(store, SIDE)).toBeNull();
	expect(sidePlacement(store, TURN)).toBeNull();
});

it("takes a side message only for the chat's own side chat", () => {
	const send = (chatId: string) =>
		parseChatsRequest({
			op: "send",
			chatId,
			clientTurnId: TURN,
			text: "hello",
			modelId: "local/claude-code/haiku",
			sideOf: MAIN,
		});
	expect(send(SIDE)).toMatchObject({ sideOf: MAIN });
	expect(send(TURN)).toBeNull();
	expect(send(MAIN)).toBeNull();
});
