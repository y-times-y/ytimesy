import { tool } from "ai";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { APP_CUSTOMIZE_TOOL } from "#/domain/app-customize";
import {
	COMPUTER_SUPER_AGENT_APP_CHANGE,
	cloudAppChangeInstructions,
	OPEN_CUSTOMIZE_TOOL,
} from "#/domain/open-customize";
import { ySquaredInstructions } from "#/domain/y-squared";
import { ySquaredClaudePrompt } from "#/domain/y-squared-claude";
import { agentTurnInstructions } from "./agent-turn-instructions";
import { systemPrompt } from "./claude-code-runner";
import { openCustomizeTools } from "./open-customize-tool";

/**
 * Every agent a person talks to in the cloud knows that ytimesy can be changed
 * by asking, but not from there, and where it can. A chat on the person's
 * computer changes the app itself and is never told it cannot.
 */
const FACT = "This chat runs in the cloud";
const stub = tool({ inputSchema: z.object({}), execute: async () => "" });
const base = { plugins: [], projectKnowledge: null };
const offered = { bash: stub, [OPEN_CUSTOMIZE_TOOL]: stub };
type Input = Parameters<typeof agentTurnInstructions>[0];
const told = (input: Partial<Input>) =>
	agentTurnInstructions({ ...base, session: {}, tools: offered, ...input });
const count = (text: string) => text.split(FACT).length - 1;
const sideChat = { agentRole: "writer", agentBudget: { sideChat: true } };

const cloud: [string, () => string][] = [
	["our agent, lean tools", () => told({ leanShape: "core" })],
	["our agent, the current tools", () => told({})],
	[
		"a side chat, lean tools",
		() =>
			told({
				leanShape: "core",
				session: sideChat as never,
				tools: { bash: stub },
			}),
	],
	[
		"a side chat, the current tools",
		() => told({ session: sideChat as never, tools: { bash: stub } }),
	],
	["Y", () => told({ y: true, tools: {} })],
	["the Super agent", () => told({ ySquared: true, tools: {} })],
	["Claude Code", () => systemPrompt("/repo", false)],
	[
		"the Super agent on Claude Code",
		() =>
			systemPrompt("/repo", false, undefined, {
				instructions: ySquaredInstructions({ cloud: true }),
			}),
	],
];
const elsewhere: [string, () => string][] = [
	[
		"a chat on the computer that can change the app",
		() =>
			told({
				leanShape: "core",
				onComputer: true,
				tools: { bash: stub, [APP_CUSTOMIZE_TOOL]: stub },
			}),
	],
	[
		"a chat on the computer without that tool",
		() => told({ leanShape: "core", onComputer: true }),
	],
	[
		"a side chat on the computer",
		() =>
			told({
				onComputer: true,
				session: sideChat as never,
				tools: { bash: stub },
			}),
	],
	[
		"a computer's Super agent",
		() => told({ ySquared: true, onComputer: true, tools: {} }),
	],
	[
		"a computer's Super agent on Claude Code",
		() => ySquaredClaudePrompt(ySquaredInstructions()),
	],
	["a Claude Code helper that only reads", () => systemPrompt("/repo", true)],
	[
		"a helper",
		() =>
			told({
				leanShape: "core",
				session: { agentRole: "writer" },
				tools: { bash: stub },
			}),
	],
	["an evaluation", () => told({ leanShape: "core", tools: { bash: stub } })],
];

describe("changing ytimesy from a chat in the cloud", () => {
	it.each(cloud)("%s is told once, the same on every turn", (_name, text) => {
		expect(count(text())).toBe(1);
		expect(text()).toBe(text());
		// The older rule sent people to a settings page and asked for one line.
		expect(text()).not.toContain("only through Customize");
	});

	it.each(elsewhere)("%s is not told it cannot", (_name, text) => {
		expect(count(text())).toBe(0);
	});

	// Its threads run on this computer, so they are offered app_customize
	// (device-turn-ports.ts, device-claude-code.ts); it has no such tool itself.
	it.each([
		["our agent", () => told({ ySquared: true, onComputer: true, tools: {} })],
		["Claude Code", () => ySquaredClaudePrompt(ySquaredInstructions())],
	] as [string, () => string][])(
		"a computer's Super agent on %s knows a thread it starts can",
		(_name, text) => {
			expect(text().split(COMPUTER_SUPER_AGENT_APP_CHANGE).length - 1).toBe(1);
			expect(text()).toContain("a thread you start here does");
			// Else its brief asks for tests and a merge, as for repository work.
			expect(text()).toContain("not repository work");
		},
	);

	it.each(cloud)("%s is not told a thread it starts can", (_name, text) => {
		expect(text()).not.toContain("a thread you start here does");
	});

	it("says what is possible, where, and what to do without the app", () => {
		const text = cloudAppChangeInstructions();
		expect(text).toContain("mods and plugins");
		expect(text).toContain('"This computer"');
		expect(text).toContain("https://ytimesy.com/download");
		expect(text).toContain("their own project");
		expect(text.length).toBeLessThan(1100);
	});

	it("names the button only where the tool may be offered", () => {
		expect(told({ leanShape: "core" })).toContain(OPEN_CUSTOMIZE_TOOL);
		expect(systemPrompt("/repo", false)).toContain(
			`mcp__ytimesy__${OPEN_CUSTOMIZE_TOOL}`,
		);
		expect(told({ ySquared: true, tools: {} })).not.toContain(
			OPEN_CUSTOMIZE_TOOL,
		);
	});

	it("the button's result leaves the reply to the agent", async () => {
		const button = openCustomizeTools()[OPEN_CUSTOMIZE_TOOL];
		const result = await button?.toModelOutput?.({
			toolCallId: "c",
			input: {},
			output: {},
		} as never);
		expect(JSON.stringify(result)).not.toContain("one short line");
	});
});
