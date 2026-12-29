import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	AGENT_BURST,
	agentRequestText,
	parseAgentMessage,
} from "../../../../../src/domain/agent-exchange.ts";
import { localRevision } from "../../../../../src/domain/local-route.ts";
import type { SessionItem } from "../../../../../src/domain/session-item.ts";
import {
	localAgentMessenger,
	localAgentReply,
	localRouteOf,
} from "./agent-replies.ts";
import { ChatStore } from "./store.ts";

let dir: string;
let store: ChatStore;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-agent-replies-"));
	store = ChatStore.open(dir, crypto.randomBytes(32));
});
afterEach(() => {
	store.close();
	fs.rmSync(dir, { recursive: true, force: true });
});

function turn(chatId: string, items: { kind: string; text: string }[]) {
	store.receiveTurn({
		chatId,
		turnId: `t-${chatId}`,
		epoch: "e1",
		fromId: "i0",
		items: items.map((item, index) => ({
			...item,
			id: `i${index}`,
		})) as unknown as SessionItem[],
		messages: [{ role: "user", content: "x" }],
		messagesFrom: 0,
	});
}

describe("a Super agent on this computer asks another and hears back", () => {
	it("the turn a request started answers into the asker's chat, on the asker's model", () => {
		const project = store.addLocalProject("/code/shop-app");
		const scout = store.addLocalSuperAgent(project.id, { name: "Scout" });
		const lead = project.y2ChatId;
		turn(lead, [{ kind: "userMessage", text: "Ask Scout" }]);
		// What the store keeps of a turn's route: the bare model and the local
		// revision naming its provider (local-send.ts identityFor).
		store.setChatMeta(lead, {
			route: {
				modelId: "claude-opus-5-5",
				revision: localRevision("anthropic"),
			},
		} as never);
		turn(scout.id, [
			{
				kind: "userMessage",
				text: agentRequestText(
					{ kind: "agent", title: "shop-app", id: lead },
					"Which tests are slow?",
					{ exchangeId: "x1", hop: 1 },
				),
			},
			{ kind: "agentMessage", text: "The e2e suite." },
		]);
		const reply = localAgentReply(store, scout.id);
		expect(reply?.chatId).toBe(lead);
		expect(reply?.modelId).toBe("local/anthropic/claude-opus-5-5");
		expect(parseAgentMessage(reply?.text ?? "")).toMatchObject({
			kind: "reply",
			body: "The e2e suite.",
			request: "Which tests are slow?",
			from: { kind: "agent", title: "Scout", id: scout.id },
		});
	});

	it("nothing for a turn the person started, nor to a chat of another project", () => {
		const a = store.addLocalProject("/code/a");
		const b = store.addLocalProject("/code/b");
		turn(a.y2ChatId, [
			{ kind: "userMessage", text: "hi" },
			{ kind: "agentMessage", text: "hello" },
		]);
		expect(localAgentReply(store, a.y2ChatId)).toBeNull();
		turn(a.y2ChatId, [
			{
				kind: "userMessage",
				text: agentRequestText(
					{ kind: "agent", title: "b", id: b.y2ChatId },
					"Q",
					{ exchangeId: "x1", hop: 1 },
				),
			},
			{ kind: "agentMessage", text: "A" },
		]);
		expect(localAgentReply(store, a.y2ChatId)).toBeNull();
	});

	it("a kept route becomes the route id a send takes; a route of no local provider is none", () => {
		expect(
			localRouteOf({
				modelId: "claude-opus-5-5",
				revision: localRevision("anthropic"),
			}),
		).toBe("local/anthropic/claude-opus-5-5");
		expect(
			localRouteOf({ modelId: "gpt-6", revision: localRevision("codex") }),
		).toBe("local/codex/gpt-6");
		expect(localRouteOf({ modelId: "m", revision: "conn-rev-1" })).toBeNull();
		expect(localRouteOf(undefined)).toBeNull();
	});

	it("the target's own kept route wins over the sender's; neither kept, the sender's running route", async () => {
		const project = store.addLocalProject("/code/shop-app");
		const scout = store.addLocalSuperAgent(project.id, { name: "Scout" });
		const submitted: {
			modelId: string;
			newChat?: { projectId: string; folder: string };
		}[] = [];
		const send = localAgentMessenger(store, {
			submit: async (request) => {
				submitted.push(request);
				return "started";
			},
			ownModel: () => "local/openai/gpt-6",
		});
		const ask = (text = "Q") =>
			send(project.y2ChatId, {
				toId: scout.id,
				text,
				exchangeId: "x1",
				hop: 1,
			});
		// A Super agent just added has run no turn: the sender's route.
		await ask();
		expect(submitted[0]?.modelId).toBe("local/openai/gpt-6");
		// Its chat has no copy here yet: the request opens it in the project's
		// folder, as the page does for a chat's first message.
		expect(submitted[0]?.newChat).toEqual({
			projectId: project.id,
			folder: project.folder,
		});
		turn(scout.id, [{ kind: "userMessage", text: "hi" }]);
		store.setChatMeta(scout.id, {
			route: {
				modelId: "claude-opus-5-5",
				revision: localRevision("anthropic"),
			},
		} as never);
		await ask("Q2");
		expect(submitted[1]?.modelId).toBe("local/anthropic/claude-opus-5-5");
		expect(submitted[1]?.newChat).toBeUndefined();
	});

	it("a request goes only to another Super agent of the same project, and only a burst is stopped", async () => {
		const project = store.addLocalProject("/code/shop-app");
		const scout = store.addLocalSuperAgent(project.id, { name: "Scout" });
		const submitted: { chatId: string; text: string; modelId: string }[] = [];
		const send = localAgentMessenger(store, {
			submit: async (request) => {
				submitted.push(request);
				return "started";
			},
			ownModel: () => "local/anthropic/claude-opus-5-5",
		});
		expect(
			await send(project.y2ChatId, {
				toId: scout.id,
				text: "Q",
				exchangeId: "x1",
				hop: 1,
			}),
		).toMatch(/Scout/);
		expect(submitted[0]).toMatchObject({
			chatId: scout.id,
			text: "Q",
			modelId: "local/anthropic/claude-opus-5-5",
		});
		expect(
			await send(project.y2ChatId, {
				toId: "not-an-agent",
				text: "Q",
				exchangeId: "x1",
				hop: 1,
			}),
		).toMatch(/No such Super agent/);
		for (let i = 1; i < AGENT_BURST; i++)
			await send(project.y2ChatId, {
				toId: scout.id,
				text: `Q${i}`,
				exchangeId: "x1",
				hop: 1,
			});
		expect(
			await send(project.y2ChatId, {
				toId: scout.id,
				text: "one too many",
				exchangeId: "x1",
				hop: 1,
			}),
		).toMatch(/one message/);
	});
});
