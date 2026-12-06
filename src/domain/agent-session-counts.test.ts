import { describe, expect, it } from "vitest";
import {
	agentSessionCounts,
	countLabel,
	foundAgents,
	hasSessionsToBring,
	type SessionScan,
	sessionPlacesLine,
} from "./agent-session-counts";
import type {
	AgentSessionRow,
	AgentSessionsAnswer,
} from "./agent-sessions-view";
import type { LocalAgent } from "./local-import-view";

const row = (agent: LocalAgent, n: number): AgentSessionRow => ({
	agent,
	id: `${agent}-${n}`.padEnd(24, "0"),
	title: "t",
	folder: "/a",
	display: "~/a",
	branch: null,
	messages: 3,
	updatedAt: 1,
});
const answer = (
	over: Partial<AgentSessionsAnswer> = {},
): AgentSessionsAnswer => ({
	sessions: [
		row("claude", 1),
		row("claude", 2),
		row("codex", 1),
		row("codex", 2),
		row("codex", 3),
	],
	problems: [],
	withoutFolder: 0,
	truncated: false,
	...over,
});

describe("per agent counts", () => {
	it("gives every agent a state: found, none or error", () => {
		const counts = agentSessionCounts(
			answer({ problems: [{ agent: "pi", message: "Could not read Pi" }] }),
		);
		expect(counts).toHaveLength(7);
		const by = Object.fromEntries(counts.map((c) => [c.agent, c]));
		expect(by.claude).toMatchObject({
			state: "found",
			count: 2,
			name: "Claude Code",
		});
		expect(by.codex).toMatchObject({ state: "found", count: 3 });
		expect(by.grok).toMatchObject({ state: "none", count: 0, message: null });
		expect(by.pi).toMatchObject({
			state: "error",
			message: "Could not read Pi",
		});
		expect(by.claude?.place).toBe("~/.claude/projects");
	});
	it("an agent that has sessions and a problem still reads as an error row", () => {
		const counts = agentSessionCounts(
			answer({ problems: [{ agent: "claude", message: "Partly unreadable" }] }),
		);
		expect(counts.find((c) => c.agent === "claude")?.state).toBe("error");
	});
	it("lists only agents with sessions, most first", () => {
		expect(foundAgents(answer()).map((c) => [c.agent, c.count])).toEqual([
			["codex", 3],
			["claude", 2],
		]);
	});
	it("marks a count that hit the list's bound", () => {
		expect(countLabel(32, answer())).toBe("32");
		expect(countLabel(300, answer({ truncated: true }))).toBe("300+");
		expect(countLabel(12, answer({ truncated: true }))).toBe("12");
	});
});

describe("whether there is anything to bring", () => {
	const scan = (s: SessionScan) => hasSessionsToBring(s);
	it("only when a scan finished with a session", () => {
		expect(scan({ kind: "off" })).toBe(false);
		expect(scan({ kind: "scanning" })).toBe(false);
		expect(scan({ kind: "error" })).toBe(false);
		expect(scan({ kind: "ready", answer: answer({ sessions: [] }) })).toBe(
			false,
		);
		expect(scan({ kind: "ready", answer: answer() })).toBe(true);
	});
	it("names every place it looks", () => {
		expect(sessionPlacesLine()).toContain("Codex: ~/.codex/sessions");
	});
});
