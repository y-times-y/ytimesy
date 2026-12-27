import fs from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TranscriptEvent } from "./full-transcript.ts";
import {
	buildImportedHistory,
	IMPORT_MAX_EVENTS,
	IMPORT_OLD_OUTPUT_CHARS,
	IMPORT_OUTPUT_CHARS,
	IMPORT_RECENT_EVENTS,
	mapEventsToItems,
	modelHistory,
} from "./import-items.ts";
import { discoverAllSessions } from "./index.ts";
import {
	type AgentFixtureHome,
	createAgentFixtureHome,
} from "./test-fixture-home.ts";
import { claudeFile, writeJsonl } from "./test-fixtures.ts";
import type { AgentTool, Turn } from "./types.ts";

let world: AgentFixtureHome;
beforeEach(() => {
	// Where set (a GitHub Linux runner), the readers look there, not in the fixture's home.
	for (const name of ["XDG_CONFIG_HOME", "CURSOR_CONFIG_DIR"])
		vi.stubEnv(name, undefined);
	world = createAgentFixtureHome();
});
afterEach(() => {
	world.cleanup();
	vi.unstubAllEnvs();
});

function history(tool: AgentTool) {
	const found = discoverAllSessions({ home: world.home, tools: [tool] });
	const session = found.sessions[0];
	if (!session) throw new Error(`no ${tool} fixture session`);
	return buildImportedHistory(session.ref, { home: world.home });
}
const kinds = (tool: AgentTool) => history(tool).items.map((item) => item.kind);

describe("every agent's session becomes the cards the timeline renders", () => {
	for (const tool of [
		"claude",
		"codex",
		"opencode",
		"pi",
		"grok",
		"gemini",
		"cursor-agent",
		"cursor",
	] as const)
		it(`${tool}: marked as imported, user message first, a command card, nothing left running`, () => {
			const result = history(tool);
			const [header, first] = result.items;
			expect(header?.kind).toBe("notice");
			expect((header as { message: string }).message).toMatch(
				/^Imported from /,
			);
			expect(first?.kind).toBe("userMessage");
			expect(kinds(tool)).toContain("commandExecution");
			expect(result.messageCount).toBeGreaterThan(0);
			for (const item of result.items) {
				if ("status" in item) expect(item.status).not.toBe("inProgress");
				if (item.kind === "reasoning")
					expect(item.durationSeconds).toBeDefined();
			}
			// Unique ids, so a timeline can key on them.
			const ids = result.items.map((item) => item.id);
			expect(new Set(ids).size).toBe(ids.length);
		});

	it("claude: order, tool results, exit codes, edits and the user's own time", () => {
		const result = history("claude");
		const texts = result.items.map((item) =>
			item.kind === "userMessage" || item.kind === "agentMessage"
				? item.text
				: item.kind,
		);
		expect(texts).toEqual([
			"notice",
			"fix the parser please",
			"reasoning",
			"Running the tests first.",
			"commandExecution",
			"commandExecution",
			"dynamicToolCall",
			"fileChange",
			"commandExecution",
			"Fixed.",
		]);
		const commands = result.items.filter(
			(item) => item.kind === "commandExecution",
		);
		expect(commands[0]).toMatchObject({
			command: "npm install",
			status: "completed",
			exitCode: 0,
			output: "added 3 packages",
		});
		expect(commands[1]).toMatchObject({
			command: "npm test",
			status: "failed",
			exitCode: 1,
		});
		const user = result.items.find((item) => item.kind === "userMessage");
		expect(user).toMatchObject({
			timing: { startedAt: Date.parse("2026-01-01T00:00:01.000Z") },
		});
		// The injected system reminder is not the person's message.
		expect(JSON.stringify(result.items)).not.toContain("system-reminder");
		expect(result.startedAt).toBe("2026-01-01T00:00:01.000Z");
		expect(result.lastAt).toBe("2026-01-01T00:00:13.000Z");
	});

	it("codex: a plain-text command line becomes the command, without the folder trailer", () => {
		const commands = history("codex").items.filter(
			(item) => item.kind === "commandExecution",
		);
		expect(
			commands.map((item) => (item as { command: string }).command),
		).toEqual(["pnpm install", "cat README.md", "pnpm test"]);
		expect(commands[2]).toMatchObject({ status: "failed", exitCode: 1 });
	});

	it("builds a model history with the agent named and no tool-call parts", () => {
		const result = history("claude");
		expect(result.messages[0]?.role).toBe("user");
		expect(result.messages[0]?.content).toContain(
			"continues a Claude Code session",
		);
		expect(result.messages[0]?.content).toContain("fix the parser please");
		const all = result.messages.map((m) => m.content).join("\n");
		expect(all).toContain("[ran `npm test` (exit 1)]");
		expect(result.trimmedForModel).toBe(false);
		for (const message of result.messages)
			expect(typeof message.content).toBe("string");
	});
});

describe("redaction, trimming and size", () => {
	const SECRET = "sk-live-abcdefghijklmnop1234";
	it("redacts secrets in messages, commands, outputs and the model history", () => {
		const events = [
			{
				type: "message" as const,
				role: "user" as const,
				text: `use ${SECRET}`,
			},
			{
				type: "tool_call" as const,
				callId: "1",
				name: "Bash",
				input: JSON.stringify({ command: `curl -H "x-api-key: ${SECRET}"` }),
			},
			{ type: "tool_result" as const, callId: "1", output: `ok ${SECRET}` },
		];
		const mapped = mapEventsToItems(events, { tool: "claude", cwd: "/x" });
		expect(JSON.stringify(mapped.items)).not.toContain(SECRET);
		const turns: Turn[] = [
			{ role: "user", text: `token ${SECRET}`, toolCalls: [] },
		];
		expect(
			JSON.stringify(modelHistory(turns, "claude").messages),
		).not.toContain(SECRET);
	});

	it("cuts a huge tool output with a note and counts it", () => {
		const big = "line of output\n".repeat(5000);
		const mapped = mapEventsToItems(
			[
				{
					type: "tool_call",
					callId: "1",
					name: "Bash",
					input: JSON.stringify({ command: "cat big" }),
				},
				{ type: "tool_result", callId: "1", output: big, exitCode: 0 },
			],
			{ tool: "claude", cwd: "/x" },
		);
		const command = mapped.items[0] as { output: string };
		expect(command.output.length).toBeLessThan(IMPORT_OUTPUT_CHARS + 200);
		expect(command.output).toContain("characters left out");
		expect(mapped.cutOutputs).toBe(1);
	});

	it("keeps the newest events of a huge session and says so", () => {
		const events = Array.from(
			{ length: IMPORT_MAX_EVENTS + 500 },
			(_, index) => ({
				type: "message" as const,
				role: (index % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
				text: `message ${index}`,
			}),
		);
		const mapped = mapEventsToItems(events, { tool: "claude", cwd: "/x" });
		expect(mapped.leftOutEvents).toBe(500);
		expect(JSON.stringify(mapped.items.at(-1))).toContain(
			`message ${IMPORT_MAX_EVENTS + 499}`,
		);
		expect(mapped.items.length).toBe(IMPORT_MAX_EVENTS);
	});

	it("keeps the first message of a tool-heavy session of a few hundred messages (thousands of events)", () => {
		// 250 turns, each a user message, a reply and 40 tool calls with results: 20,500 events.
		const events: TranscriptEvent[] = [];
		for (let turn = 1; turn <= 250; turn++) {
			events.push({ type: "message", role: "user", text: `ask ${turn}` });
			for (let call = 0; call < 40; call++) {
				events.push(
					{
						type: "tool_call",
						callId: `t${turn}-${call}`,
						name: "Bash",
						input: "ls",
					},
					{ type: "tool_result", callId: `t${turn}-${call}`, output: "ok" },
				);
			}
			events.push({ type: "message", role: "assistant", text: `done ${turn}` });
		}
		const mapped = mapEventsToItems(events, { tool: "claude", cwd: "/x" });
		expect(mapped.leftOutEvents).toBe(0);
		expect(mapped.messageCount).toBe(500);
		expect(JSON.stringify(mapped.items[0])).toContain("ask 1");
	});

	it("trims the model's history to the budget, newest kept, with one line saying so", () => {
		const turns: Turn[] = Array.from({ length: 40 }, (_, index) => ({
			role: index % 2 === 0 ? "user" : "assistant",
			text: `turn ${index} ${"x".repeat(1000)}`,
			toolCalls: [],
		}));
		const result = modelHistory(turns, "codex", 8000);
		expect(result.trimmed).toBe(true);
		const joined = result.messages.map((m) => m.content).join("\n");
		expect(joined).toContain("Earlier history was trimmed");
		expect(joined).toContain("turn 39");
		expect(joined).not.toContain("turn 1 ");
		expect(joined.length).toBeLessThan(12_000);
	});
});

describe("big transcripts cost a scan, not a parse", () => {
	const SECRET = "sk-live-abcdefghijklmnop1234";

	/** A Claude session whose one tool result is `result` (one huge line). */
	function bigSession(result: string, id: string) {
		const envelope = (extra: object) => ({
			cwd: world.repo,
			sessionId: id,
			version: "2.1.296",
			isSidechain: false,
			...extra,
		});
		writeJsonl(claudeFile(world.home, world.repo, id), [
			envelope({
				type: "user",
				message: { role: "user", content: "show me the log" },
				timestamp: "2026-01-01T00:00:01.000Z",
			}),
			envelope({
				type: "assistant",
				message: {
					id: "m1",
					model: "claude-test-1",
					role: "assistant",
					content: [
						{
							type: "tool_use",
							id: "toolu_1",
							name: "Bash",
							input: { command: "cat log" },
						},
					],
				},
				timestamp: "2026-01-01T00:00:02.000Z",
			}),
			envelope({
				type: "user",
				message: {
					role: "user",
					content: [
						{ type: "tool_result", tool_use_id: "toolu_1", content: result },
					],
				},
				timestamp: "2026-01-01T00:00:03.000Z",
			}),
			envelope({
				type: "assistant",
				message: {
					id: "m2",
					model: "claude-test-1",
					role: "assistant",
					content: [{ type: "text", text: "That is the log." }],
				},
				timestamp: "2026-01-01T00:00:04.000Z",
			}),
		]);
		const found = discoverAllSessions({ home: world.home, tools: ["claude"] });
		const session = found.sessions.find((one) => one.id === id);
		if (!session) throw new Error("no session");
		return buildImportedHistory(session.ref, { home: world.home });
	}

	it("cuts a long result before masking it, keeps its ends, masks a secret near the start", () => {
		const middle = `${SECRET}\n`.repeat(2000);
		const result = `start ${SECRET}\n${"x ".repeat(100_000)}${middle}${"y ".repeat(100_000)}end`;
		const built = bigSession(result, "long-result");
		const command = built.items.find(
			(item) => item.kind === "commandExecution",
		) as { output: string; status: string };
		expect(command.status).toBe("completed");
		expect(command.output.length).toBeLessThan(IMPORT_OUTPUT_CHARS + 200);
		expect(command.output).toContain("characters left out");
		expect(command.output).toContain("start ");
		expect(JSON.stringify(built.items)).not.toContain(SECRET);
		expect(built.cutOutputs).toBe(1);
	});

	it("skips a line over the cap without failing the call or the session", () => {
		const built = bigSession("z".repeat(2 * 1024 * 1024), "huge-result");
		expect(built.messageCount).toBe(2);
		const command = built.items.find(
			(item) => item.kind === "commandExecution",
		) as { status: string };
		expect(command.status).toBe("completed");
		expect(built.cutOutputs).toBeGreaterThanOrEqual(1);
		expect(built.items.at(-1)).toMatchObject({ text: "That is the log." });
	});

	it("says how much of the original output was left out, however long it was", () => {
		const mapped = mapEventsToItems(
			[
				{
					type: "tool_call",
					callId: "1",
					name: "Bash",
					input: JSON.stringify({ command: "cat big" }),
				},
				{
					type: "tool_result",
					callId: "1",
					output: "line\n".repeat(100_000),
					exitCode: 0,
				},
			],
			{ tool: "claude", cwd: "/x" },
		);
		const command = mapped.items[0] as { output: string };
		expect(command.output).toContain("[… 494000 characters left out]");
		expect(command.output.length).toBeLessThan(IMPORT_OUTPUT_CHARS + 200);
	});

	it("keeps older tool output shorter than the newest, so a long session stays a size the app can hand around", () => {
		const events: TranscriptEvent[] = [];
		for (let call = 0; call < IMPORT_RECENT_EVENTS + 50; call++)
			events.push(
				{
					type: "tool_call",
					callId: `c${call}`,
					name: "Bash",
					input: JSON.stringify({ command: "ls" }),
				},
				{
					type: "tool_result",
					callId: `c${call}`,
					output: "line\n".repeat(3000),
					exitCode: 0,
				},
			);
		const mapped = mapEventsToItems(events, { tool: "claude", cwd: "/x" });
		const outputs = mapped.items.map(
			(item) => (item as { output: string }).output,
		);
		expect(outputs[0]?.length).toBeLessThan(IMPORT_OLD_OUTPUT_CHARS + 200);
		expect(outputs.at(-1)?.length).toBeGreaterThan(
			IMPORT_OLD_OUTPUT_CHARS + 500,
		);
		expect(outputs.at(-1)?.length).toBeLessThan(IMPORT_OUTPUT_CHARS + 200);
	});

	it("builds the model's history from the end of a long transcript only", () => {
		const built = bigSession("ok", "short");
		expect(built.messages.map((message) => message.role)).toEqual([
			"user",
			"assistant",
		]);
		expect(built.messages.at(-1)?.content).toContain("That is the log.");
	});
});

describe("a corrupt file", () => {
	it("does not stop the readable part of a transcript", () => {
		const found = discoverAllSessions({ home: world.home, tools: ["claude"] });
		const ref = found.sessions[0]?.ref;
		if (!ref) throw new Error("no session");
		fs.appendFileSync(ref.location, "\n{{{ not json\n\u0000\u0000\n");
		const result = buildImportedHistory(ref, { home: world.home });
		expect(result.messageCount).toBeGreaterThan(0);
	});
});
