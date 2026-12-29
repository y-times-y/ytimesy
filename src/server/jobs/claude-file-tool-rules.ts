import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CLAUDE_FILE_NATIVE_TOOLS } from "#/domain/claude-code-parity";

/**
 * Whether the settings a local Claude Code turn loads have rules about its file
 * tools that would stop working if it edited with Bash alone: a hook that
 * formats after Edit, a "never read .env". Such a chat keeps the file tools
 * (docs/local-claude-parity.md). Settings that cannot be read count as rules.
 */

type Json = Record<string, unknown>;
const record = (value: unknown): Json =>
	value && typeof value === "object" && !Array.isArray(value)
		? (value as Json)
		: {};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** The file's JSON; {} when there is no such file. Throws when it cannot be read. */
function readJson(file: string): Json {
	try {
		return record(JSON.parse(fs.readFileSync(file, "utf8")));
	} catch (error) {
		const code = (error as { code?: string }).code;
		if (code === "ENOENT" || code === "ENOTDIR") return {};
		throw error;
	}
}

/** A hook that runs on a file tool and not on Bash. */
function missesBash(matcher: unknown): boolean {
	if (typeof matcher !== "string" || !matcher || matcher === "*") return false;
	const pattern = new RegExp(`^(?:${matcher})$`);
	return (
		!pattern.test("Bash") &&
		CLAUDE_FILE_NATIVE_TOOLS.some((name) => pattern.test(name))
	);
}

const hooksMissBash = (settings: Json) =>
	Object.values(record(settings.hooks)).some((entries) =>
		list(entries).some((entry) => missesBash(record(entry).matcher)),
	);

const fileTools = new Set<string>(CLAUDE_FILE_NATIVE_TOOLS);
function deniesFiles(settings: Json) {
	const permissions = record(settings.permissions);
	return [...list(permissions.deny), ...list(permissions.ask)].some(
		(rule) =>
			typeof rule === "string" &&
			fileTools.has((rule.split("(")[0] ?? "").trim()),
	);
}

const managedSettings = () =>
	process.platform === "darwin"
		? "/Library/Application Support/ClaudeCode/managed-settings.json"
		: "/etc/claude-code/managed-settings.json";

export function claudeFileToolRules(input: {
	readonly env: NodeJS.ProcessEnv;
	/** Where the CLI runs: the repository's own settings are read from here. */
	readonly cwd: string;
	/** The person's own settings load too (claudeUserSettingsOn). */
	readonly userSettings: boolean;
}): boolean {
	const own =
		input.env.CLAUDE_CONFIG_DIR ||
		path.join(input.env.HOME || os.homedir(), ".claude");
	try {
		const settings = [
			managedSettings(),
			...(input.userSettings ? [path.join(own, "settings.json")] : []),
			path.join(input.cwd, ".claude", "settings.json"),
			path.join(input.cwd, ".claude", "settings.local.json"),
		].map(readJson);
		if (settings.some((file) => hooksMissBash(file) || deniesFiles(file)))
			return true;
		// A later file's word on a plugin wins over an earlier one's.
		const enabled = Object.assign(
			{},
			...settings.map((file) => record(file.enabledPlugins)),
		) as Json;
		const installed = record(
			readJson(path.join(own, "plugins", "installed_plugins.json")).plugins,
		);
		return Object.entries(installed).some(
			([name, installs]) =>
				enabled[name] === true &&
				[installs].flat().some((install) => {
					const folder = record(install).installPath;
					return (
						typeof folder === "string" &&
						hooksMissBash(readJson(path.join(folder, "hooks", "hooks.json")))
					);
				}),
		);
	} catch {
		return true;
	}
}
