import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { SessionItemId } from "../../../../../src/domain/ids.ts";
import { localRouteId } from "../../../../../src/domain/local-route.ts";
import type { SessionItem } from "../../../../../src/domain/session-item.ts";
import {
	localSendDeclined,
	runsLocalOnly,
} from "../../../../../src/server/jobs/local-send.ts";
import { createLocalHooks } from "./local-turn-session.ts";
import { ChatStore } from "./store.ts";

// The first message of an imported Claude Code session, with the local-only mode OFF (the default):
// the real store and the real hooks decide it runs here, not declined as 'claude-code'.
let dir: string;
let store: ChatStore;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-imported-claude-"));
	store = ChatStore.open(dir, Buffer.alloc(32, 7));
});
afterEach(() => {
	store.close();
	fs.rmSync(dir, { recursive: true, force: true });
});

const CHAT = "11111111-1111-4111-8111-111111111111";
const item = (id: string, kind: string, text: string) =>
	({ kind, id: SessionItemId(id), text }) as unknown as SessionItem;
const stub = {
	chatId: CHAT,
	sessionKey: "abc",
	title: "An imported session",
	source: "Claude Code",
	folder: "/work/app",
	originalUpdatedAt: 1_700_000_000_000,
};
const history = {
	chatId: CHAT,
	turnId: "turn-1",
	items: [item("i1", "userMessage", "Q"), item("i2", "agentMessage", "A")],
	messages: [{ role: "user" as const, content: "Q" }],
	title: "An imported session",
};
const request = (modelId: string) => ({
	sentBy: "person" as const,
	chatId: CHAT,
	text: "Reply with exactly: ok",
	modelId,
	clientTurnId: "t1",
});

function depsOf(localOnly: boolean) {
	const hooks = createLocalHooks({
		store,
		epoch: "launch-1",
		userId: "user-1",
		contentFree: true,
		localOnly,
	});
	const send = hooks.send;
	if (!send) throw new Error("no send hooks");
	return {
		store: send.store,
		lastRoute: send.lastRoute,
		...(send.localOnly ? { localOnly: send.localOnly } : {}),
	} as never;
}

it("an imported session's first Claude Code message runs here with the mode off", () => {
	store.importStubs([stub]);
	store.hydrateImport(history);
	const claude = request(localRouteId("claude-code", "sonnet"));
	const deps = depsOf(false);
	expect(runsLocalOnly(deps, claude)).toBe(true);
	expect(localSendDeclined(deps, claude)).toBeNull();
});

it("its first message on another route keeps the way it always went (registered)", () => {
	store.importStubs([stub]);
	store.hydrateImport(history);
	const gpt = request(localRouteId("anthropic", "claude-sonnet-5-5"));
	expect(runsLocalOnly(depsOf(false), gpt)).toBe(false);
});

it("a chat that is not imported and has no server record still declines Claude Code with the mode off", () => {
	const claude = request(localRouteId("claude-code", "sonnet"));
	expect(localSendDeclined(depsOf(false), claude)).toBe("claude-code");
});
