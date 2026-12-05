import { expect, it } from "vitest";
import { AcpTurnMapper } from "./acp-stream";
import { applyApiProgress } from "./api-progress";
import type { SessionItem } from "./session-item";

const events = (mapper: AcpTurnMapper, ...updates: unknown[]) =>
	updates.flatMap((update) =>
		mapper
			.update(update)
			.flatMap((effect) => (effect.kind === "event" ? [effect.event] : [])),
	);

const chunk = (sessionUpdate: string, text: string) => ({
	sessionUpdate,
	content: { type: "text", text },
});

it("joins message chunks into one message and starts a new one after a tool call", () => {
	const mapper = new AcpTurnMapper({ prefix: "p" });
	const out = events(
		mapper,
		chunk("agent_message_chunk", "Hel"),
		chunk("agent_message_chunk", "lo"),
		{
			sessionUpdate: "tool_call",
			toolCallId: "c1",
			title: "Read a",
			kind: "read",
		},
		chunk("agent_message_chunk", "Done"),
	);
	const text = out.filter((event) => event.type === "text-delta");
	expect(text.map((event) => event.id)).toEqual(["p-t0", "p-t0", "p-t1"]);
	expect(text.map((event) => event.text)).toEqual(["Hel", "lo", "Done"]);
});

it("shows thoughts as reasoning that ends with the next thing, with its duration", () => {
	let now = 1_000;
	const mapper = new AcpTurnMapper({ prefix: "p", now: () => now });
	const first = events(mapper, chunk("agent_thought_chunk", "hmm"));
	now = 4_000;
	const then = events(mapper, chunk("agent_message_chunk", "ok"));
	expect(first).toEqual([{ type: "reasoning-delta", id: "p-r0", text: "hmm" }]);
	expect(then[0]).toEqual({
		type: "reasoning-end",
		id: "p-r0",
		durationSeconds: 3,
	});
	expect(mapper.finish()).toEqual([]);
	events(mapper, chunk("agent_thought_chunk", "again"));
	expect(mapper.finish()).toHaveLength(1);
});

it("maps commands, reads, edits and writes onto the tools the chat's cards know", () => {
	const mapper = new AcpTurnMapper();
	const calls = events(
		mapper,
		{
			sessionUpdate: "tool_call",
			toolCallId: "a",
			title: "ls",
			kind: "execute",
			rawInput: { command: "ls -la" },
		},
		{
			sessionUpdate: "tool_call",
			toolCallId: "b",
			title: "Read x",
			kind: "read",
			locations: [{ path: "/w/x.ts" }],
		},
		{
			sessionUpdate: "tool_call",
			toolCallId: "c",
			title: "Edit",
			kind: "edit",
			content: [{ type: "diff", path: "/w/x.ts", oldText: "a", newText: "b" }],
		},
		{
			sessionUpdate: "tool_call",
			toolCallId: "d",
			title: "Create",
			kind: "edit",
			content: [{ type: "diff", path: "/w/new.ts", newText: "hi" }],
		},
	);
	expect(calls).toEqual([
		{ type: "tool-call", id: "a", name: "Bash", input: { command: "ls -la" } },
		{
			type: "tool-call",
			id: "b",
			name: "Read",
			input: { file_path: "/w/x.ts" },
		},
		{
			type: "tool-call",
			id: "c",
			name: "Edit",
			input: { file_path: "/w/x.ts", old_string: "a", new_string: "b" },
		},
		{
			type: "tool-call",
			id: "d",
			name: "Write",
			input: { file_path: "/w/new.ts", content: "hi" },
		},
	]);
});

it("shows a tool's result once, from the update that completes it, and marks a failure", () => {
	const mapper = new AcpTurnMapper();
	const out = events(
		mapper,
		{
			sessionUpdate: "tool_call",
			toolCallId: "a",
			title: "ls",
			kind: "execute",
		},
		{
			sessionUpdate: "tool_call_update",
			toolCallId: "a",
			status: "in_progress",
		},
		{
			sessionUpdate: "tool_call_update",
			toolCallId: "a",
			status: "failed",
			content: [{ type: "content", content: { type: "text", text: "boom" } }],
		},
		{ sessionUpdate: "tool_call_update", toolCallId: "a", status: "completed" },
	);
	expect(out.map((event) => event.type)).toEqual(["tool-call", "tool-result"]);
	expect(out[1]).toMatchObject({ output: "boom", failed: true, name: "Bash" });
});

it("an update for a call it never saw shows the call and its result", () => {
	const mapper = new AcpTurnMapper();
	const out = events(mapper, {
		sessionUpdate: "tool_call_update",
		toolCallId: "z",
		title: "Search",
		kind: "search",
		status: "completed",
		rawOutput: { matches: 2 },
	});
	expect(out.map((event) => event.type)).toEqual(["tool-call", "tool-result"]);
});

it("maps a plan, and ignores usage, commands, history replay and shapes it does not know", () => {
	const mapper = new AcpTurnMapper();
	expect(
		mapper.update({
			sessionUpdate: "plan",
			entries: [
				{ content: "One", status: "completed", priority: "high" },
				{ content: "Two", status: "weird" },
				{ content: "  " },
			],
		}),
	).toEqual([
		{
			kind: "plan",
			plan: [
				{ step: "One", status: "completed" },
				{ step: "Two", status: "pending" },
			],
		},
	]);
	for (const update of [
		{ sessionUpdate: "usage_update", used: 1, size: 2 },
		{ sessionUpdate: "available_commands_update", availableCommands: [] },
		chunk("user_message_chunk", "old"),
		{ sessionUpdate: "something_new" },
		null,
		"text",
		{ sessionUpdate: "agent_message_chunk", content: { type: "image" } },
		{ sessionUpdate: "tool_call" },
	])
		expect(mapper.update(update)).toEqual([]);
});

it("the events build the chat's items", () => {
	const mapper = new AcpTurnMapper({ prefix: "p" });
	let items: SessionItem[] = [];
	for (const event of events(
		mapper,
		chunk("agent_message_chunk", "Hi"),
		{
			sessionUpdate: "tool_call",
			toolCallId: "a",
			title: "ls",
			kind: "execute",
		},
		{ sessionUpdate: "tool_call_update", toolCallId: "a", status: "completed" },
	))
		items = applyApiProgress(items, "t1", event);
	expect(items.map((item) => item.kind)).toEqual([
		"agentMessage",
		"dynamicToolCall",
	]);
	expect(items[1]).toMatchObject({ tool: "Bash", status: "completed" });
});
