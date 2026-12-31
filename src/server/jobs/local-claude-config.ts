import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { apiTurnSettings } from "#/domain/api-turn-settings";
import {
	CLAUDE_EDIT_NATIVE_TOOLS,
	localClaudeDisallowedTools,
	ytimesyToolsPrompt,
} from "#/domain/claude-code-parity";
import { CLAUDE_CODE_MCP_SERVER } from "#/domain/claude-code-stream";
import { claudeCodeVersionNote } from "#/domain/claude-code-version";

/**
 * How the user's own `claude` is launched for a local chat, kept beside the
 * cloud's (docs/local-claude-parity.md): the tools ytimesy serves it, the
 * built-in tools switched off, the prompt line naming ytimesy's tools, and
 * which of the person's own Claude settings it loads. Pure, so the drift test
 * (claude-code-parity.test.ts) can compare it with the cloud's.
 */

/** The names of ytimesy's own tools (the ones the cloud's prompt names) this computer serves. */
export const LOCAL_YTIMESY_TOOLS = ["ask_user"] as const;

export type LocalClaudeConfig = {
	/** Claude Code's own tools switched off for this run. */
	readonly disallowedTools: readonly string[];
	/** `--setting-sources` value; null leaves the CLI's default (user, project and local). */
	readonly settingSources: string | null;
	/** The line naming ytimesy's tools in the appended system prompt ("" when none). */
	readonly toolsPrompt: string;
};

/**
 * The person's own Claude settings (their global CLAUDE.md, hooks, MCP servers
 * and permissions) load by default: it is their Claude Code on their computer.
 * YTIMESY_CLAUDE_USER_SETTINGS=0 loads only the repository's own (project and
 * local), the nearest thing to the cloud, whose machine has none.
 */
export function claudeUserSettingsOn(env: NodeJS.ProcessEnv): boolean {
	return !/^(0|off|false|no)$/i.test(env.YTIMESY_CLAUDE_USER_SETTINGS ?? "");
}

export function localClaudeConfig(input: {
	/** The ytimesy tools (unprefixed names) served to this run. */
	readonly offered: readonly string[];
	readonly userSettings: boolean;
	/** A helper that only reads: it works in its lead's own checkout. */
	readonly readOnly?: boolean;
}): LocalClaudeConfig {
	const delegation =
		input.offered.includes("agent") && input.offered.includes("agent_send");
	const bashOnly = input.offered.includes("view_image");
	return {
		disallowedTools: [
			...localClaudeDisallowedTools({
				askUser: input.offered.includes("ask_user"),
				delegation,
				bashOnly,
			}),
			...(input.readOnly && !bashOnly ? CLAUDE_EDIT_NATIVE_TOOLS : []),
		],
		settingSources: input.userSettings ? null : "project,local",
		toolsPrompt: ytimesyToolsPrompt(CLAUDE_CODE_MCP_SERVER, input.offered),
	};
}

const CLAUDE_EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"];

/**
 * `--effort` for the level the person chose in the picker (the cloud passes the
 * same level to its run). Nothing when none was chosen or the CLI has no such level.
 */
export function localClaudeEffortArgs(settings: unknown): string[] {
	const chosen = apiTurnSettings(settings).reasoning;
	const level = chosen === "minimal" ? "low" : chosen;
	return level && CLAUDE_EFFORT_LEVELS.includes(level)
		? ["--effort", level]
		: [];
}

/** The flags this config adds to the CLI's command line. */
export function localClaudeConfigArgs(config: LocalClaudeConfig): string[] {
	return [
		...(config.disallowedTools.length
			? ["--disallowedTools", config.disallowedTools.join(",")]
			: []),
		...(config.settingSources
			? ["--setting-sources", config.settingSources]
			: []),
	];
}

// ---- the installed version -------------------------------------------------

const VERSION_TTL_MS = 10 * 60_000;
const versions = new Map<
	string,
	{ at: number; version: Promise<string | null> }
>();

/** `claude --version`, asked at most once per ten minutes for a given CLI. */
export function installedClaudeVersion(
	bin: string,
	detect: () => Promise<string | null>,
	now: () => number = Date.now,
): Promise<string | null> {
	const known = versions.get(bin);
	if (known && now() - known.at < VERSION_TTL_MS) return known.version;
	const version = detect().catch(() => null);
	versions.set(bin, { at: now(), version });
	return version;
}

let updatedLine: string | null = null;

/** The app updated Claude Code: its version is read again, and the next Claude turn says so when it did that by itself. */
export function claudeCliUpdated(byItselfTo: string | null) {
	versions.clear();
	updatedLine = byItselfTo ? `Claude Code updated to ${byItselfTo}.` : null;
}

/** That line, once. */
export function takeClaudeUpdatedLine(): string | null {
	const line = updatedLine;
	updatedLine = null;
	return line;
}

function noteFile(env: NodeJS.ProcessEnv) {
	return path.join(
		env.YTIMESY_STATE_DIR ?? path.join(env.HOME ?? os.homedir(), ".ytimesy"),
		"claude-version-note.json",
	);
}

/**
 * The one line to show in the chat's turn: the version note for the installed
 * CLI, once per version (remembered on this computer). Null when there is
 * nothing to say or it was said already.
 */
export function claudeVersionNoteOnce(
	env: NodeJS.ProcessEnv,
	installed: string | null,
): string | null {
	const note = claudeCodeVersionNote(installed);
	if (!note || !installed) return null;
	const file = noteFile(env);
	try {
		const saved = JSON.parse(fs.readFileSync(file, "utf8")) as {
			version?: unknown;
		};
		if (saved.version === installed) return null;
	} catch {
		// Never said: say it.
	}
	try {
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, JSON.stringify({ version: installed }), {
			mode: 0o600,
		});
	} catch {
		// Not remembered: it may be said again next time, which is harmless.
	}
	return note;
}
