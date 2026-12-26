import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * The fence around a local chat's commands in Auto mode
 * (docs/desktop-permission-modes.md): macOS' own `sandbox-exec`. Inside, a
 * command may read most of the computer and use the network, but write only
 * in the chat's worktree, its git data, temporary folders and package
 * caches; it cannot read keys or make another app act for it. What it
 * starts stays inside too.
 */

const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

/** Package caches and stores under the home folder that installs write to. */
const CACHES = [
	"Library/Caches",
	"Library/pnpm",
	".cache",
	".npm",
	".yarn",
	".bun/install",
	".cargo/registry",
	".cargo/git",
	"go/pkg",
];

/** Never readable inside: keys and saved logins. */
const SECRETS = [
	".ssh",
	".aws",
	".gnupg",
	".kube",
	".netrc",
	".git-credentials",
	".config/gcloud",
	"Library/Keychains",
];

export type FenceFolders = {
	/** The chat's worktree. */
	readonly worktree: string;
	/** The repository's shared git directory. */
	readonly gitDirectory: string;
	readonly home: string;
	/** ytimesy's own folders these commands write to (its tmux server, command output). */
	readonly own?: readonly string[];
};

/** Whether this computer can fence a command; without it Auto is not offered. */
export function fenceAvailable(platform: NodeJS.Platform = process.platform) {
	return platform === "darwin" && fs.existsSync(SANDBOX_EXEC);
}

/** The path as the system sees it (/tmp is /private/tmp), also for one not made yet. */
function realPath(file: string): string {
	try {
		return fs.realpathSync(file);
	} catch {
		const parent = path.dirname(file);
		return parent === file
			? file
			: path.join(realPath(parent), path.basename(file));
	}
}

/**
 * The arguments that put `sandbox-exec` before a command. Paths go in as
 * parameters, never into the profile's text, so no folder name can change
 * the rules.
 */
export function fenceArguments(folders: FenceFolders): string[] {
	const parameters: string[] = [];
	const param = (value: string) => {
		const name = `P${parameters.length / 2}`;
		parameters.push("-D", `${name}=${realPath(value)}`);
		return `(param "${name}")`;
	};
	const within = (values: readonly string[]) =>
		values.map((value) => `(subpath ${param(value)})`).join(" ");
	const inHome = (names: readonly string[]) =>
		names.map((name) => path.join(folders.home, name));
	const git = folders.gitDirectory;
	const userTmux = `/private/tmp/tmux-${process.getuid?.() ?? 0}`;
	const profile = [
		"(version 1)",
		"(allow default)",
		"(deny file-write*)",
		`(allow file-write* ${within([
			folders.worktree,
			git,
			"/private/tmp",
			"/private/var/folders",
			"/dev",
			...inHome(CACHES),
			...(folders.own ?? []),
		])})`,
		// What git would run later, outside the fence, for the person.
		`(deny file-write* ${within([path.join(git, "hooks"), path.join(git, "config")])})`,
		`(deny file-read* file-write* ${within(inHome(SECRETS))})`,
		// Another app, or a server outside, must not act for a fenced command.
		"(deny appleevent-send)",
		'(deny process-exec (literal "/usr/bin/osascript"))',
		'(deny mach-lookup (global-name "com.apple.coreservices.appleevents") (global-name "com.apple.coreservices.launchservicesd") (global-name-prefix "com.apple.lsd"))',
		`(deny file-write* ${within([userTmux])})`,
		`(deny network-outbound ${within([
			userTmux,
			"/private/var/run/docker.sock",
			...inHome([".docker/run", ".orbstack/run", ".colima"]),
		])})`,
	].join("\n");
	return ["-p", profile, ...parameters];
}

/** The fence for a chat's worktree; throws when the folder is not a git checkout. */
export function chatFence(
	worktree: string,
	options: { readonly home?: string; readonly own?: readonly string[] } = {},
) {
	const gitDirectory = execFileSync(
		"git",
		["rev-parse", "--path-format=absolute", "--git-common-dir"],
		{ cwd: worktree, encoding: "utf8", timeout: 10_000 },
	).trim();
	return fenceArguments({
		worktree,
		gitDirectory,
		home: options.home ?? os.homedir(),
		...(options.own ? { own: options.own } : {}),
	});
}

/** The program and arguments that run `file` inside the fence. */
export function fenced(
	fence: readonly string[],
	file: string,
	args: readonly string[],
) {
	return { file: SANDBOX_EXEC, args: [...fence, file, ...args] };
}
