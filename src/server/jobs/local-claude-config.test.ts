import { describe, expect, it } from "vitest";
import { artifactInstructions } from "#/domain/artifact";
import { CANVAS_TOOL, canvasInstructions } from "#/domain/canvas";
import {
	CLAUDE_DELEGATION_NATIVE_TOOLS,
	CLAUDE_WORKSPACE_NATIVE_TOOLS,
} from "#/domain/claude-code-parity";
import { CLAUDE_CODE_MCP_SERVER } from "#/domain/claude-code-stream";
import { CLAUDE_RUNNER_DISALLOWED_TOOLS } from "#/domain/claude-runner";
import {
	cloudAppChangeInstructions,
	OPEN_CUSTOMIZE_TOOL,
} from "#/domain/open-customize";
import { systemPrompt } from "../services/claude-code-runner";
import {
	claudeUserSettingsOn,
	claudeVersionNoteOnce,
	installedClaudeVersion,
	LOCAL_YTIMESY_TOOLS,
	localClaudeConfig,
	localClaudeConfigArgs,
	localClaudeEffortArgs,
} from "./local-claude-config";

/**
 * The drift test: the cloud's Claude Code turn and the one on a computer are
 * built from the same pieces. Whatever differs is listed here, with the reason
 * (docs/local-claude-parity.md); anything else that differs fails this test.
 */
const cloudOff = new Set<string>(CLAUDE_RUNNER_DISALLOWED_TOOLS);

describe("local and cloud Claude Code turns, side by side", () => {
	const local = localClaudeConfig({
		offered: [...LOCAL_YTIMESY_TOOLS],
		userSettings: true,
	});
	const localOff = new Set(local.disallowedTools);

	it("switches off nothing the cloud keeps on", () => {
		expect([...localOff].filter((name) => !cloudOff.has(name))).toEqual([]);
	});

	it("differs from the cloud's disallowed tools only by the documented exceptions", () => {
		const missing = [...cloudOff].filter((name) => !localOff.has(name)).sort();
		const documented = [
			// File and shell tools: the computer's files are here, the cloud's are on a remote machine.
			...CLAUDE_WORKSPACE_NATIVE_TOOLS,
			// Delegation: ytimesy's agent tools are not served on a computer yet.
			...CLAUDE_DELEGATION_NATIVE_TOOLS,
		].sort();
		expect(missing).toEqual(documented);
	});

	it("matches the cloud except for the file and shell tools once the agent tools are served", () => {
		const withAgents = localClaudeConfig({
			offered: ["ask_user", "agent", "agent_send"],
			userSettings: true,
		});
		const missing = [...cloudOff]
			.filter((name) => !withAgents.disallowedTools.includes(name))
			.sort();
		expect(missing).toEqual([...CLAUDE_WORKSPACE_NATIVE_TOOLS].sort());
	});

	it("names ytimesy's tools with the cloud's own words", () => {
		const cloud = systemPrompt("/repo", false);
		// The cloud names all three; the computer names the ones it serves, with the same text.
		expect(local.toolsPrompt).toContain(
			'"ask_user" asks the user a question (end your turn after asking)',
		);
		expect(cloud).toContain(
			'"ask_user" asks the user a question (end your turn after asking)',
		);
		expect(cloud).toContain(local.toolsPrompt.split(": ")[0] as string);
	});

	it("shares the canvas and artifact guidance text", () => {
		const cloud = systemPrompt("/repo", false);
		const named = `mcp__${CLAUDE_CODE_MCP_SERVER}__${CANVAS_TOOL}`;
		expect(cloud).toContain(canvasInstructions(named));
		expect(cloud).toContain(artifactInstructions());
	});

	it("gives the builder, never a reader, the Customize rule in its MCP tool name", () => {
		const named = `mcp__${CLAUDE_CODE_MCP_SERVER}__${OPEN_CUSTOMIZE_TOOL}`;
		expect(systemPrompt("/repo", false)).toContain(
			cloudAppChangeInstructions(named),
		);
		expect(systemPrompt("/repo", true)).not.toContain(
			cloudAppChangeInstructions(named),
		);
	});
});

describe("localClaudeConfigArgs", () => {
	it("passes the tools to switch off as one comma-separated value", () => {
		const args = localClaudeConfigArgs(
			localClaudeConfig({ offered: ["ask_user"], userSettings: true }),
		);
		expect(args[0]).toBe("--disallowedTools");
		expect(args[1]).toContain("AskUserQuestion");
		expect(args[1]).toContain("EnterWorktree");
		expect(args[1]).not.toContain("Bash");
	});
	it("loads the person's own Claude settings by default, and only the repository's when told not to", () => {
		expect(
			localClaudeConfigArgs(
				localClaudeConfig({ offered: ["ask_user"], userSettings: true }),
			),
		).not.toContain("--setting-sources");
		const args = localClaudeConfigArgs(
			localClaudeConfig({ offered: ["ask_user"], userSettings: false }),
		);
		expect(args).toContain("--setting-sources");
		expect(args[args.indexOf("--setting-sources") + 1]).toBe("project,local");
	});
});

describe("localClaudeEffortArgs", () => {
	it("passes the level chosen in the picker, as the cloud does", () => {
		expect(localClaudeEffortArgs({ reasoning: "high" })).toEqual([
			"--effort",
			"high",
		]);
		expect(localClaudeEffortArgs({ reasoning: "minimal" })).toEqual([
			"--effort",
			"low",
		]);
	});
	it("passes nothing when none was chosen or the CLI has no such level", () => {
		expect(localClaudeEffortArgs({})).toEqual([]);
		expect(localClaudeEffortArgs(undefined)).toEqual([]);
		expect(localClaudeEffortArgs({ reasoning: "turbo" })).toEqual([]);
	});
});

describe("claudeUserSettingsOn", () => {
	it("is on unless the setting says off", () => {
		expect(claudeUserSettingsOn({})).toBe(true);
		expect(claudeUserSettingsOn({ YTIMESY_CLAUDE_USER_SETTINGS: "1" })).toBe(
			true,
		);
		for (const value of ["0", "off", "false", "no", "OFF"])
			expect(
				claudeUserSettingsOn({ YTIMESY_CLAUDE_USER_SETTINGS: value }),
			).toBe(false);
	});
});

describe("installedClaudeVersion", () => {
	it("asks the CLI once, then remembers for ten minutes", async () => {
		let asked = 0;
		let clock = 1_000;
		const detect = async () => {
			asked++;
			return "2.1.321 (Claude Code)";
		};
		await installedClaudeVersion("claude-a", detect, () => clock);
		await installedClaudeVersion("claude-a", detect, () => clock);
		expect(asked).toBe(1);
		clock += 11 * 60_000;
		await installedClaudeVersion("claude-a", detect, () => clock);
		expect(asked).toBe(2);
	});
	it("answers null when the CLI cannot be asked", async () => {
		expect(
			await installedClaudeVersion("claude-b", async () => {
				throw new Error("no cli");
			}),
		).toBeNull();
	});
});

describe("claudeVersionNoteOnce", () => {
	it("says an out-of-range version once, then not again until it changes", async () => {
		const fs = await import("node:fs");
		const os = await import("node:os");
		const path = await import("node:path");
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-claude-note-"));
		try {
			const env = { YTIMESY_STATE_DIR: dir };
			expect(claudeVersionNoteOnce(env, "2.1.321 (Claude Code)")).toBeNull();
			const first = claudeVersionNoteOnce(env, "2.1.100 (Claude Code)");
			expect(first).toContain("2.1.100");
			expect(claudeVersionNoteOnce(env, "2.1.100 (Claude Code)")).toBeNull();
			expect(claudeVersionNoteOnce(env, "2.4.0 (Claude Code)")).toContain(
				"newer",
			);
			expect(claudeVersionNoteOnce(env, null)).toBeNull();
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});
