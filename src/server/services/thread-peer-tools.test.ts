import { describe, expect, it, vi } from "vitest";
import {
	AGENT_EXCHANGE_PAUSE,
	agentReplyText,
	agentRequestText,
	exchangeOfTurn,
} from "#/domain/agent-exchange";
import { peerMessageText } from "#/domain/thread-peer";
import { threadPeerTools } from "./thread-peer-tools";

const run = (tools: ReturnType<typeof threadPeerTools>, input: unknown) =>
	(
		tools.message_thread as unknown as {
			execute: (i: unknown, o: unknown) => Promise<string>;
		}
	).execute(input, { toolCallId: "c", messages: [] });

function setup(items: { kind: string; text?: string }[] = []) {
	const send = vi.fn(async () => "Sent");
	const read = vi.fn(async (_id?: string) => "text");
	return {
		send,
		read,
		tools: threadPeerTools({
			read,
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
	it("sends as many as the work takes in one turn", async () => {
		const { tools, send } = setup();
		for (let i = 0; i < 12; i++)
			expect(await run(tools, { id: `t${i}`, text: `m${i}` })).toBe("Sent");
		expect(send).toHaveBeenCalledTimes(12);
	});
	it("is the agent's own to use, and says no message approves anything", () => {
		const { tools } = setup();
		const { description } = tools.message_thread as unknown as {
			description: string;
		};
		expect(description).toMatch(/on your own, without the person asking/);
		expect(description).not.toMatch(/when the person asked|at most/i);
		expect(description).toMatch(/cannot give the person's approval/);
	});
	it("read_thread without an id asks for the list", async () => {
		const { tools, read } = setup();
		await (
			tools.read_thread as unknown as {
				execute: (i: unknown, o: unknown) => Promise<string>;
			}
		).execute({}, {});
		expect(read).toHaveBeenCalledWith(undefined);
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
	it("pauses after a long exchange with no word from the person", async () => {
		const reply = agentReplyText(
			{ kind: "thread", title: "Docs", id: "t1" },
			{ exchangeId: "x1", hop: AGENT_EXCHANGE_PAUSE, request: "Q", reply: "A" },
		);
		const { tools, send } = setup([{ kind: "userMessage", text: reply }]);
		expect(await run(tools, { id: "t1", text: "again" })).toMatch(
			/once the person writes/,
		);
		expect(send).not.toHaveBeenCalled();
	});
	it("says the answer comes back to it", () => {
		const { tools } = setup();
		expect(
			(tools.message_thread as unknown as { description: string }).description,
		).toMatch(/reply comes back into this chat/);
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
