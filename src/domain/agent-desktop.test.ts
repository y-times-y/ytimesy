import { describe, expect, it } from "vitest";
import {
	BROWSER_ONLY_WHEN_NEEDED,
	leanVisualQaInstructions,
	localVisualQaInstructions,
	PR_EVIDENCE_INSTRUCTION,
	visualQaInstructions,
} from "./agent-desktop";

it("says when to check the UI and asks for screenshot evidence in the report", () => {
	const text = visualQaInstructions();
	expect(text).toContain("affects what a user sees");
	expect(text).toContain("before reporting done");
	expect(text).toContain("what the screenshot showed");
	expect(text).toContain("browser_screenshot");
	expect(text).toContain("browser_execute");
	expect(text).toContain("xdotool");
});

describe("pull request evidence line", () => {
	it("adds one ytimesy-evidence line only with prEvidence on", () => {
		const tools = { command: "bash", image: "read" };
		expect(leanVisualQaInstructions(tools)).not.toContain("ytimesy-evidence");
		const on = leanVisualQaInstructions(tools, { prEvidence: true });
		expect(on).toBe(
			`${leanVisualQaInstructions(tools)} ${PR_EVIDENCE_INSTRUCTION}`,
		);
		expect(PR_EVIDENCE_INSTRUCTION).toContain("ytimesy-evidence capture");
	});
});

// The owner's rule: the built-in browser shows up only when the task needs it.
// An agent fixing a Node MCP server started a dev server and opened localhost
// in the browser: the instructions must say not to.
describe("when a chat on a computer uses the built-in browser", () => {
	const text = localVisualQaInstructions();

	it("uses it only when the task needs to see or interact with a web page", () => {
		expect(text).toContain(BROWSER_ONLY_WHEN_NEEDED);
		expect(BROWSER_ONLY_WHEN_NEEDED).toMatch(
			/only when the task needs to see or interact with a web page/,
		);
		expect(BROWSER_ONLY_WHEN_NEEDED).toMatch(/UI work/);
		expect(BROWSER_ONLY_WHEN_NEEDED).toMatch(/a page the user asked about/);
	});

	it("never for server-only or command-line work, and never just because a server started", () => {
		expect(BROWSER_ONLY_WHEN_NEEDED).toMatch(/server-only/);
		expect(BROWSER_ONLY_WHEN_NEEDED).toMatch(/command-line/);
		expect(BROWSER_ONLY_WHEN_NEEDED).toMatch(
			/never just because a server started/,
		);
	});

	it("puts the rule before the steps, and no longer tells it to start a dev server to open", () => {
		expect(text.indexOf(BROWSER_ONLY_WHEN_NEEDED)).toBe(0);
		expect(text).not.toMatch(/Start the app with a background command/);
	});

	it("keeps the rule with the Claude Code tool names", () => {
		const named = localVisualQaInstructions((tool) => `mcp__ytimesy__${tool}`);
		expect(named).toContain(BROWSER_ONLY_WHEN_NEEDED);
		expect(named).toContain("mcp__ytimesy__browser_open");
	});
});
