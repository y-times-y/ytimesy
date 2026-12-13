import { describe, expect, it, vi } from "vitest";
import {
	AGENT_HOP_LIMIT,
	agentReplyText,
	agentRequestText,
	parseAgentMessage,
} from "#/domain/agent-exchange";
import type { SuperAgent } from "#/domain/super-agents";
import {
	Y_SQUARED_AGENTS_TOOL,
	Y_SQUARED_MESSAGE_AGENT_TOOL,
	Y_SQUARED_TOOLS,
} from "#/domain/y-squared";
import { ySquaredTools } from "./y-squared-tools";

const run = (
	tools: ReturnType<typeof ySquaredTools>,
	name: string,
	input: unknown,
) =>
	(
		tools[name] as {
			execute: (input: unknown, options: unknown) => Promise<string>;
		}
	).execute(input, { toolCallId: "c", messages: [] });

const agents: SuperAgent[] = [
	{
		id: "lead",
		projectId: "p",
		name: null,
		role: null,
		rank: 0,
		askFirst: false,
	},
	{
		id: "scout",
		projectId: "p",
		name: "Scout",
		role: "research",
		rank: 1,
		askFirst: false,
	},
	{
		id: "notes",
		projectId: "p",
		name: "Notes",
		role: "release notes",
		rank: 2,
		askFirst: true,
	},
];

function make(
	selfId: string,
	items: { kind: string; text?: string; wake?: true }[] = [
		{ kind: "userMessage", text: "Find out which tests are slow" },
	],
) {
	const messageAgent = vi.fn(
		async (input: {
			toId: string;
			text: string;
			exchangeId: string;
			hop: number;
		}) => `Sent to ${input.toId}`,
	);
	const tools = ySquaredTools({
		userId: "u",
		projectId: "p",
		selfId,
		turnId: "turn-1",
		items: () => items as never,
		deps: {
			list: (async () => []) as never,
			crew: () => null,
			superAgents: async () => agents,
			messageAgent: messageAgent as never,
		},
	});
	return { tools, messageAgent };
}

describe("a Super agent sees the others and asks them on its own", () => {
	it("both tools are kept for a Super agent", () => {
		expect(Y_SQUARED_TOOLS.has(Y_SQUARED_AGENTS_TOOL)).toBe(true);
		expect(Y_SQUARED_TOOLS.has(Y_SQUARED_MESSAGE_AGENT_TOOL)).toBe(true);
	});

	it("`agents` names itself with its role, and lists the others with ids and roles", async () => {
		const { tools } = make("scout");
		const text = await run(tools, Y_SQUARED_AGENTS_TOOL, {});
		expect(text).toContain('You are "Scout": research');
		expect(text).toContain('"Notes" (id notes): release notes');
		expect(text).toContain("(id lead)");
		expect(text).not.toContain("(id scout)");
	});

	it("a request starts a new exchange at hop 1, from this agent, with no person's say-so needed", async () => {
		const { tools, messageAgent } = make("lead", [
			// A crew wake, not the person: an agent without Ask me first may still ask.
			{ kind: "userMessage", text: "Thread X finished.", wake: true },
		]);
		const result = await run(tools, Y_SQUARED_MESSAGE_AGENT_TOOL, {
			id: "scout",
			text: "Which tests are slow?",
		});
		expect(result).toBe("Sent to scout");
		const call = messageAgent.mock.calls[0]?.[0];
		expect(call?.hop).toBe(1);
		const parsed = parseAgentMessage(call?.text ?? "");
		expect(parsed).toMatchObject({
			kind: "request",
			hop: 1,
			body: "Which tests are slow?",
			from: { kind: "agent", id: "lead" },
		});
		expect(parsed?.exchangeId).toBe(call?.exchangeId);
	});

	it("a turn another agent's request started continues that exchange one hop further", async () => {
		const request = agentRequestText(
			{ kind: "agent", title: "shop-app", id: "lead" },
			"Q",
			{ exchangeId: "x1", hop: 1 },
		);
		const { tools, messageAgent } = make("scout", [
			{ kind: "userMessage", text: request },
		]);
		await run(tools, Y_SQUARED_MESSAGE_AGENT_TOOL, {
			id: "notes",
			text: "Do the notes mention it?",
		});
		expect(messageAgent.mock.calls[0]?.[0]).toMatchObject({
			exchangeId: "x1",
			hop: 2,
		});
	});

	it(`stops at ${AGENT_HOP_LIMIT} hops: no endless ping-pong`, async () => {
		const reply = agentReplyText(
			{ kind: "agent", title: "Scout", id: "scout" },
			{ exchangeId: "x1", hop: AGENT_HOP_LIMIT, request: "Q", reply: "A" },
		);
		const { tools, messageAgent } = make("lead", [
			{ kind: "userMessage", text: reply },
		]);
		const result = await run(tools, Y_SQUARED_MESSAGE_AGENT_TOOL, {
			id: "scout",
			text: "And again?",
		});
		expect(result).toMatch(/hops/);
		expect(messageAgent).not.toHaveBeenCalled();
	});

	it("Ask me first: only in a turn the person started", async () => {
		const woken = make("notes", [
			{ kind: "userMessage", text: "Thread X finished.", wake: true },
		]);
		expect(
			await run(woken.tools, Y_SQUARED_MESSAGE_AGENT_TOOL, {
				id: "scout",
				text: "Q",
			}),
		).toMatch(/Ask me first/);
		expect(woken.messageAgent).not.toHaveBeenCalled();
		const asked = make("notes", [
			{ kind: "userMessage", text: "Ask Scout which tests are slow" },
		]);
		expect(
			await run(asked.tools, Y_SQUARED_MESSAGE_AGENT_TOOL, {
				id: "scout",
				text: "Which tests are slow?",
			}),
		).toBe("Sent to scout");
	});

	it("never to itself, and at most 3 in one turn", async () => {
		const { tools, messageAgent } = make("lead");
		expect(
			await run(tools, Y_SQUARED_MESSAGE_AGENT_TOOL, { id: "lead", text: "Q" }),
		).toMatch(/No such Super agent/);
		for (let i = 0; i < 3; i++)
			await run(tools, Y_SQUARED_MESSAGE_AGENT_TOOL, {
				id: "scout",
				text: `Q${i}`,
			});
		expect(
			await run(tools, Y_SQUARED_MESSAGE_AGENT_TOOL, {
				id: "scout",
				text: "Q4",
			}),
		).toMatch(/per turn/);
		expect(messageAgent).toHaveBeenCalledTimes(3);
	});
});
