import { describe, expect, it, vi } from "vitest";
import {
	AGENT_HOP_LIMIT,
	agentReplyText,
	agentRequestText,
	exchangeOfTurn,
} from "#/domain/agent-exchange";
import { peerMessageText, startedByPeerMessage } from "#/domain/thread-peer";
import { threadPeerTools } from "./thread-peer-tools";

const run = (tools: ReturnType<typeof threadPeerTools>, input: unknown) =>
	(
		tools.message_thread as unknown as {
			execute: (i: unknown, o: unknown) => Promise<string>;
		}
	).execute(input, { toolCallId: "c", messages: [] });

function setup(items: { kind: string; text?: string }[] = []) {
	const send = vi.fn(async () => "Sent");
	return {
		send,
		tools: threadPeerTools({
			read: async () => "text",
			send,
			exchange: () => exchangeOfTurn(items),
		}),
	};
}

describe("message_thread (worker)", () => {
	it("sends in queue mode by default, opening an exchange at hop 1", async () => {
		const { tools, send } = setup();
		await run(tools, { id: "t2", text: "hi" });
		expect(send).toHaveBeenCalledWith(
			expect.objectContaining({ id: "t2", text: "hi", mode: "queue", hop: 1 }),
		);
	});
	it("stops after three sends in one turn", async () => {
		const { tools, send } = setup();
		for (let i = 0; i < 3; i++) await run(tools, { id: "t2", text: `m${i}` });
		expect(await run(tools, { id: "t2", text: "m4" })).toMatch(/at most 3/);
		expect(send).toHaveBeenCalledTimes(3);
	});
	it("a turn another thread's request started may follow up, one hop further, in the same exchange", async () => {
		const asked = agentRequestText(
			{ kind: "thread", title: "Docs", id: "t1" },
			"Did you change the schema?",
			{ exchangeId: "x1", hop: 1 },
		);
		const { tools, send } = setup([{ kind: "userMessage", text: asked }]);
		await run(tools, { id: "t1", text: "Which table?" });
		expect(send).toHaveBeenCalledWith(
			expect.objectContaining({ exchangeId: "x1", hop: 2 }),
		);
	});
	it(`refuses past ${AGENT_HOP_LIMIT} hops in one exchange`, async () => {
		const reply = agentReplyText(
			{ kind: "thread", title: "Docs", id: "t1" },
			{ exchangeId: "x1", hop: AGENT_HOP_LIMIT, request: "Q", reply: "A" },
		);
		const { tools, send } = setup([{ kind: "userMessage", text: reply }]);
		expect(await run(tools, { id: "t1", text: "again" })).toMatch(/hops/);
		expect(send).not.toHaveBeenCalled();
	});
	it("says the answer comes back to it", () => {
		const { tools } = setup();
		expect(
			(tools.message_thread as unknown as { description: string }).description,
		).toMatch(/reply comes back into this chat/);
	});
});

describe("startedByPeerMessage", () => {
	const peer = peerMessageText({ title: "A", id: "t1" }, "do x");
	it("is true when the latest user message is a peer message", () => {
		expect(
			startedByPeerMessage([
				{ kind: "userMessage", text: "hello" },
				{ kind: "userMessage", text: peer },
				{ kind: "agentMessage", text: "ok" },
			]),
		).toBe(true);
	});
	it("is false once the person writes again", () => {
		expect(
			startedByPeerMessage([
				{ kind: "userMessage", text: peer },
				{ kind: "userMessage", text: "thanks, now message B" },
			]),
		).toBe(false);
	});
	it("is false without a user message", () => {
		expect(startedByPeerMessage([])).toBe(false);
	});
});

describe("parsePeerMessage", () => {
	it("splits a peer message into sender and body", async () => {
		const { parsePeerMessage } = await import("#/domain/thread-peer");
		const text = peerMessageText(
			{ title: 'Fix "login"', id: "t1" },
			"Rebase\n\nplease",
		);
		expect(parsePeerMessage(text)).toEqual({
			from: "Fix login",
			body: "Rebase\n\nplease",
		});
		expect(parsePeerMessage("hello")).toBeNull();
	});
});
