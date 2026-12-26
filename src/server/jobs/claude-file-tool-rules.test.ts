import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { claudeFileToolRules } from "./claude-file-tool-rules";

let root: string;
let home: string;
let repo: string;
beforeEach(() => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-rules-"));
	home = path.join(root, "home");
	repo = path.join(root, "repo");
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const put = (file: string, value: unknown) => {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(
		file,
		typeof value === "string" ? value : JSON.stringify(value),
	);
};
const hook = (matcher?: string, event = "PostToolUse") => ({
	hooks: {
		[event]: [
			{
				...(matcher === undefined ? {} : { matcher }),
				hooks: [{ type: "command", command: "true" }],
			},
		],
	},
});
const rules = (userSettings = true, env: NodeJS.ProcessEnv = {}) =>
	claudeFileToolRules({ env: { HOME: home, ...env }, cwd: repo, userSettings });

it("finds none without settings, or with ones that say nothing of file tools", () => {
	expect(rules()).toBe(false);
	put(path.join(home, ".claude/settings.json"), {
		...hook(undefined, "Stop"),
		permissions: { allow: ["Edit"], deny: ["Bash(rm:*)"] },
	});
	expect(rules()).toBe(false);
});

it("finds a hook on file tools that Bash would never reach", () => {
	for (const matcher of ["Edit|Write", "Write", "Read", "^(Edit|Write)$"]) {
		put(path.join(home, ".claude/settings.json"), hook(matcher));
		expect(rules(), matcher).toBe(true);
	}
});

it("a hook that also runs on Bash, or on everything, goes on working", () => {
	for (const matcher of ["Edit|Write|Bash", "*", "", ".*", undefined]) {
		put(path.join(home, ".claude/settings.json"), hook(matcher));
		expect(rules(), String(matcher)).toBe(false);
	}
});

it("finds a deny or ask rule on a file tool", () => {
	for (const permissions of [
		{ deny: ["Read(./.env)"] },
		{ ask: ["Edit(/src/**)"] },
		{ deny: ["Write"] },
	]) {
		put(path.join(repo, ".claude/settings.json"), { permissions });
		expect(rules()).toBe(true);
	}
});

it("reads the repository's settings too, and leaves the person's own out when they are off", () => {
	put(path.join(home, ".claude/settings.json"), hook("Edit"));
	expect(rules(false)).toBe(false);
	put(path.join(repo, ".claude/settings.local.json"), hook("Edit"));
	expect(rules(false)).toBe(true);
});

it("reads the settings folder the CLI is told to use", () => {
	const other = path.join(root, "other");
	put(path.join(other, "settings.json"), hook("Edit"));
	expect(rules()).toBe(false);
	expect(rules(true, { CLAUDE_CONFIG_DIR: other })).toBe(true);
});

it("reads the hooks of plugins that are on, not of those that are off", () => {
	const plugin = path.join(home, "plugin");
	put(path.join(plugin, "hooks/hooks.json"), hook("Write|Edit"));
	put(path.join(home, ".claude/plugins/installed_plugins.json"), {
		version: 2,
		plugins: { "format@shop": [{ scope: "user", installPath: plugin }] },
	});
	const enabled = (on: boolean) =>
		put(path.join(home, ".claude/settings.json"), {
			enabledPlugins: { "format@shop": on },
		});
	enabled(false);
	expect(rules()).toBe(false);
	enabled(true);
	expect(rules()).toBe(true);
});

it("settings that cannot be read count as rules: nobody's protection is dropped by a typo", () => {
	put(path.join(repo, ".claude/settings.json"), "{ not json");
	expect(rules()).toBe(true);
	put(path.join(repo, ".claude/settings.json"), hook("Edit("));
	expect(rules()).toBe(true);
});
