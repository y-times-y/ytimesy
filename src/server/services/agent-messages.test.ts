import { describe, expect, it, vi } from "vitest";
import {
	AGENT_BURST,
	agentRequestText,
	parseAgentMessage,
} from "#/domain/agent-exchange";
import { agentMessageDigest } from "../adapters/agent-exchange-sends";
import {
	deliverAgentReply,
	NO_SUCH_AGENT,
	sendAgentRequest,
} from "./agent-messages";

const chat = (id: string, extra: Record<string, unknown> = {}) => ({
	id,
	projectId: "p1",
	title: "Y²",
	harness: "codex",
	listedModelId: "gpt-5",
	parentSessionId: null,
	chatRole: "y2",
	...extra,
});

function deps(over: Record<string, unknown> = {}) {
	const sent: { sessionId: string; text: string; key: string }[] = [];
	return {
		sent,
		deps: {
			metadata: vi.fn(async (_user: string, id: string) =>
				id === "gone" ? null : chat(id),
			),
			superAgent: vi.fn(async (_user: string, id: string) =>
				id === "lead" || id === "scout"
					? {
							id,
							projectId: "p1",
							name: id === "scout" ? "Scout" : null,
							role: id === "scout" ? "research" : null,
							rank: id === "scout" ? 1 : 0,
							askFirst: false,
						}
					: null,
			),
			sentTo: vi.fn(async () => []),
			recordSend: vi.fn(async () => undefined),
			send: vi.fn(
				async (
					scope: { sessionId: string },
					message: { text: string; idempotencyKey: string },
				) => {
					sent.push({
						sessionId: scope.sessionId,
						text: message.text,
						key: message.idempotencyKey,
					});
					return { turnStatus: "running" };
				},
			),
			...over,
		},
	};
}

describe("a Super agent asks another", () => {
	it("delivers the request into the other agent's chat, counts it, and says it will wake with the answer", async () => {
		const { deps: d, sent } = deps();
		const result = await sendAgentRequest(
			{
				userId: "u",
				projectId: "p1",
				fromId: "lead",
				toId: "scout",
				text: agentRequestText(
					{ kind: "agent", title: "shop-app", id: "lead" },
					"Which tests are slow?",
					{ exchangeId: "x1", hop: 1 },
				),
				exchangeId: "x1",
				hop: 1,
				idempotencyKey: "k1",
			},
			d,
		);
		expect(result).toMatch(/Scout/);
		expect(result).toMatch(/answer comes back/);
		expect(sent).toHaveLength(1);
		expect(sent[0]?.sessionId).toBe("scout");
		expect(parseAgentMessage(sent[0]?.text ?? "")?.body).toBe(
			"Which tests are slow?",
		);
		expect(d.recordSend).toHaveBeenCalledWith(
			expect.objectContaining({
				userId: "u",
				senderId: "lead",
				toId: "scout",
				exchangeId: "x1",
				hop: 1,
			}),
		);
	});

	it("refuses an agent of another project, itself, or one that is gone", async () => {
		const { deps: d, sent } = deps({
			superAgent: vi.fn(async (_u: string, id: string) =>
				id === "other"
					? {
							id,
							projectId: "p2",
							name: "X",
							role: null,
							rank: 1,
							askFirst: false,
						}
					: null,
			),
		});
		for (const toId of ["other", "lead", "gone"])
			expect(
				await sendAgentRequest(
					{
						userId: "u",
						projectId: "p1",
						fromId: "lead",
						toId,
						text: "x",
						exchangeId: "x1",
						hop: 1,
						idempotencyKey: "k",
					},
					d,
				),
			).toBe(NO_SUCH_AGENT);
		expect(sent).toHaveLength(0);
	});

	it.each([
		["the same words again at once", 1, "x", /Not sent again/],
		["a rapid burst", AGENT_BURST, "something else", /one message/],
	])("stops %s", async (_what, count, text, said) => {
		const { deps: d, sent } = deps({
			sentTo: vi.fn(async () =>
				Array.from({ length: count }, (_, i) => ({
					at: Date.now(),
					key: agentMessageDigest(i ? `x${i}` : "x"),
				})),
			),
		});
		const result = await sendAgentRequest(
			{
				userId: "u",
				projectId: "p1",
				fromId: "lead",
				toId: "scout",
				text,
				exchangeId: "x1",
				hop: 1,
				idempotencyKey: "k",
			},
			d,
		);
		expect(result).toMatch(said);
		expect(sent).toHaveLength(0);
	});
});

describe("the answer goes back", () => {
	const request = agentRequestText(
		{ kind: "agent", title: "shop-app", id: "lead" },
		"Which tests are slow?",
		{ exchangeId: "x1", hop: 1 },
	);

	it("a settled turn a request started sends its final reply into the asker's chat, once", async () => {
		const { deps: d, sent } = deps();
		const items = [
			{ kind: "userMessage", text: request },
			{ kind: "agentMessage", text: "The e2e suite: 8 min." },
		];
		await deliverAgentReply({ userId: "u", fromId: "scout", items }, d);
		await deliverAgentReply({ userId: "u", fromId: "scout", items }, d);
		expect(sent).toHaveLength(2);
		// The same answer twice is one message: the send's key is the same.
		expect(sent[0]?.key).toBe(sent[1]?.key);
		expect(sent[0]?.sessionId).toBe("lead");
		const reply = parseAgentMessage(sent[0]?.text ?? "");
		expect(reply).toMatchObject({
			kind: "reply",
			exchangeId: "x1",
			request: "Which tests are slow?",
			body: "The e2e suite: 8 min.",
			from: { kind: "agent", title: "Scout", id: "scout" },
		});
	});

	it("a thread's answer goes back to the thread that asked", async () => {
		const { deps: d, sent } = deps({
			metadata: vi.fn(async (_u: string, id: string) =>
				chat(id, { chatRole: null, title: id === "t2" ? "Fix login" : "Docs" }),
			),
			superAgent: vi.fn(async () => null),
		});
		const asked = agentRequestText(
			{ kind: "thread", title: "Docs", id: "t1" },
			"Did you change the schema?",
			{ exchangeId: "x2", hop: 1 },
		);
		await deliverAgentReply(
			{
				userId: "u",
				fromId: "t2",
				items: [
					{ kind: "userMessage", text: asked },
					{ kind: "agentMessage", text: "No." },
				],
			},
			d,
		);
		expect(sent[0]?.sessionId).toBe("t1");
		expect(parseAgentMessage(sent[0]?.text ?? "")?.from).toEqual({
			kind: "thread",
			title: "Fix login",
			id: "t2",
		});
	});

	it("never to a chat of another project, and nothing for the person's own turn", async () => {
		const { deps: d, sent } = deps({
			metadata: vi.fn(async (_u: string, id: string) =>
				chat(id, { projectId: id === "lead" ? "p2" : "p1" }),
			),
		});
		await deliverAgentReply(
			{
				userId: "u",
				fromId: "scout",
				items: [
					{ kind: "userMessage", text: request },
					{ kind: "agentMessage", text: "A" },
				],
			},
			d,
		);
		await deliverAgentReply(
			{
				userId: "u",
				fromId: "scout",
				items: [
					{ kind: "userMessage", text: "hi" },
					{ kind: "agentMessage", text: "hello" },
				],
			},
			d,
		);
		expect(sent).toHaveLength(0);
	});
});
