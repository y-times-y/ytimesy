/**
 * Finds the Claude Code, Codex and Grok CLIs on this computer: the binary,
 * its version (`--version`, nothing else is run) and how it was installed,
 * read from where its real file lives. No shell (execFile with fixed
 * arguments), a cleaned environment, a 5 second limit, no network.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	CLI_INFO,
	type CliId,
	type CliInstallMethod,
	versionText,
} from "../../../../../src/domain/cli-tools.ts";

export const DETECT_TIMEOUT_MS = 5_000;

/** The only variables a CLI is started with: where things are, never a key or a token. */
const KEPT_ENV = [
	"PATH",
	"Path",
	"HOME",
	"USERPROFILE",
	"APPDATA",
	"LOCALAPPDATA",
	"SystemRoot",
	"ComSpec",
	"TMPDIR",
	"TEMP",
	"TMP",
	"LANG",
	"LC_ALL",
	"SHELL",
	"USER",
	"LOGNAME",
	"NVM_DIR",
	"NVM_BIN",
	"NPM_CONFIG_PREFIX",
	"npm_config_prefix",
	"HOMEBREW_PREFIX",
	"HOMEBREW_CELLAR",
	"HOMEBREW_REPOSITORY",
	"XDG_CONFIG_HOME",
	"XDG_DATA_HOME",
	"XDG_CACHE_HOME",
];

/** The environment for starting a CLI: the kept names only, optional folders first on PATH, quiet tools. */
export function cleanEnv(
	env: NodeJS.ProcessEnv,
	pathFirst: readonly string[] = [],
	platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
	const result: NodeJS.ProcessEnv = {};
	for (const name of KEPT_ENV) {
		const value = env[name];
		if (value !== undefined) result[name] = value;
	}
	const key = platform === "win32" ? (result.Path ? "Path" : "PATH") : "PATH";
	const delimiter = platform === "win32" ? ";" : ":";
	result[key] = [
		...new Set([...pathFirst, ...(result[key] ?? "").split(delimiter)]),
	]
		.filter(Boolean)
		.join(delimiter);
	result.CI = "1";
	result.NO_COLOR = "1";
	result.npm_config_update_notifier = "false";
	result.npm_config_fund = "false";
	result.npm_config_audit = "false";
	result.HOMEBREW_NO_ANALYTICS = "1";
	result.HOMEBREW_NO_ENV_HINTS = "1";
	result.DISABLE_AUTOUPDATER = "1";
	return result;
}

/**
 * How to start a file on Windows. npm's global installs there are `.cmd`
 * shims (`%APPDATA%\npm\codex.cmd`), and Node refuses to start one directly
 * (EINVAL since the 2024 security fix), so it goes through cmd.exe with the
 * whole command line quoted once. Only fixed arguments are passed: one with
 * a character cmd.exe reads as syntax is refused.
 */
export function windowsLaunch(
	file: string,
	args: readonly string[],
	platform: NodeJS.Platform,
	env: NodeJS.ProcessEnv,
): { file: string; args: string[]; verbatim: boolean } {
	if (platform !== "win32" || !/\.(cmd|bat)$/i.test(file))
		return { file, args: [...args], verbatim: false };
	if (/["%\r\n]/.test(file)) throw new Error("unsafe path for a .cmd shim");
	for (const arg of args)
		if (!/^[\w.=:/-]+$/.test(arg))
			throw new Error("unsafe argument for a .cmd shim");
	const line = [`"${file}"`, ...args].join(" ");
	return {
		file: env.ComSpec || "cmd.exe",
		args: ["/d", "/s", "/c", `"${line}"`],
		verbatim: true,
	};
}

export type ExecResult = {
	readonly code: number | null;
	readonly stdout: string;
	readonly stderr: string;
	readonly timedOut: boolean;
	/** The file could not be started (ENOENT, EACCES). */
	readonly spawnError?: string;
};

/** Runs a file with fixed arguments, no shell, and never rejects. */
export function run(
	file: string,
	args: readonly string[],
	options: {
		readonly env: NodeJS.ProcessEnv;
		readonly timeoutMs?: number;
		readonly exec?: typeof execFile;
		readonly platform?: NodeJS.Platform;
	},
): Promise<ExecResult> {
	return new Promise((resolve) => {
		try {
			const launch = windowsLaunch(
				file,
				args,
				options.platform ?? process.platform,
				options.env,
			);
			(options.exec ?? execFile)(
				launch.file,
				launch.args,
				{
					env: options.env,
					windowsVerbatimArguments: launch.verbatim,
					timeout: options.timeoutMs ?? DETECT_TIMEOUT_MS,
					windowsHide: true,
					maxBuffer: 1024 * 1024,
					encoding: "utf8",
				},
				(error, stdout, stderr) => {
					if (!error)
						return resolve({
							code: 0,
							stdout: String(stdout),
							stderr: String(stderr),
							timedOut: false,
						});
					const failure = error as NodeJS.ErrnoException & {
						killed?: boolean;
						code?: number | string;
					};
					resolve({
						code: typeof failure.code === "number" ? failure.code : null,
						stdout: String(stdout ?? ""),
						stderr: String(stderr ?? ""),
						timedOut: failure.killed === true,
						...(typeof failure.code === "string"
							? { spawnError: failure.code }
							: {}),
					});
				},
			);
		} catch (error) {
			resolve({
				code: null,
				stdout: "",
				stderr: "",
				timedOut: false,
				spawnError: error instanceof Error ? error.message : "spawn failed",
			});
		}
	});
}

export type DetectInput = {
	readonly env: NodeJS.ProcessEnv;
	readonly home?: string;
	readonly platform?: NodeJS.Platform;
	/** The file the Claude Code route itself will run, when it names one (device-claude-code.ts). */
	readonly claudeRouteBinary?: string;
	readonly exec?: typeof execFile;
	/** The usual install folders, in place of the built-in list (tests). */
	readonly usualFolders?: readonly string[];
};

export type DetectedCli = {
	readonly id: CliId;
	/** The file found (as the PATH or folder named it). */
	readonly file: string;
	/** Where it really lives after symlinks. */
	readonly realPath: string;
	/** Null when the tool is there but did not answer `--version`. */
	readonly version: string | null;
	readonly method: CliInstallMethod;
	/** Homebrew: a cask (an app-style install) or a formula. */
	readonly brew?: "cask" | "formula";
};

const homeOf = (input: DetectInput) =>
	input.home ?? input.env.HOME ?? input.env.USERPROFILE ?? os.homedir();

function isRunnable(file: string, platform: NodeJS.Platform) {
	try {
		if (!fs.statSync(file).isFile()) return false;
		if (platform !== "win32") fs.accessSync(file, fs.constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

/** The npm global prefix named by the environment or the user's .npmrc (nothing is run to find it). */
export function npmPrefix(
	env: NodeJS.ProcessEnv,
	home: string,
	read: (file: string) => string = (file) => fs.readFileSync(file, "utf8"),
): string | null {
	const fromEnv = env.NPM_CONFIG_PREFIX ?? env.npm_config_prefix;
	if (fromEnv) return fromEnv;
	try {
		const line = read(path.join(home, ".npmrc"))
			.split(/\r?\n/)
			.map((text) => text.trim())
			.find((text) => /^prefix\s*=/.test(text));
		const value = line
			?.replace(/^prefix\s*=\s*/, "")
			.replace(/^["']|["']$/g, "");
		if (!value) return null;
		return value
			.replace(/^~(?=$|[\\/])/, home)
			.replace(/\$\{HOME\}|\$HOME/g, home);
	} catch {
		return null;
	}
}

/** Folders to look in, most trusted first. Claude's first is the file its route runs. */
export function searchFolders(
	id: CliId,
	input: DetectInput,
	list: (folder: string) => string[] = (folder) => {
		try {
			return fs.readdirSync(folder);
		} catch {
			return [];
		}
	},
): { readonly folders: string[]; readonly extraFiles: string[] } {
	const platform = input.platform ?? process.platform;
	const home = homeOf(input);
	const delimiter = platform === "win32" ? ";" : ":";
	const onPath = (input.env.PATH ?? input.env.Path ?? "")
		.split(delimiter)
		.filter(Boolean);
	const usual = input.usualFolders
		? [...input.usualFolders]
		: platform === "win32"
			? [
					...(input.env.APPDATA ? [path.join(input.env.APPDATA, "npm")] : []),
					path.join(home, ".local", "bin"),
					path.join(home, `.${id === "claude" ? "claude" : id}`, "bin"),
				]
			: [
					path.join(home, ".claude", "local"),
					path.join(home, ".local", "bin"),
					"/opt/homebrew/bin",
					"/usr/local/bin",
					path.join(home, ".npm-global", "bin"),
					path.join(home, ".grok", "bin"),
				];
	const prefix = npmPrefix(input.env, home);
	const npm = prefix
		? [platform === "win32" ? prefix : path.join(prefix, "bin")]
		: [];
	const bundled =
		platform === "darwin"
			? ["/Applications", path.join(home, "Applications")].flatMap((folder) =>
					list(folder)
						.filter((name) => name.endsWith(".app"))
						.sort()
						.map((name) =>
							path.join(folder, name, "Contents", "Resources", "bin"),
						),
				)
			: [];
	const route =
		id === "claude" &&
		input.claudeRouteBinary &&
		path.isAbsolute(input.claudeRouteBinary)
			? [input.claudeRouteBinary]
			: [];
	// Claude Code runs from its fixed places before PATH (the route does the same);
	// the others follow the user's PATH first.
	const folders =
		id === "claude" ? [...usual, ...onPath] : [...onPath, ...usual];
	return {
		folders: [...new Set([...folders, ...npm, ...bundled])],
		extraFiles: route,
	};
}

/**
 * How a copy was installed, from its real path. Only paths that say so are
 * named: anything else is "unknown" and is never updated by ytimesy.
 */
export function classifyInstall(
	id: CliId,
	realPath: string,
): { method: CliInstallMethod; brew?: "cask" | "formula" } {
	const normal = realPath.replaceAll("\\", "/");
	const lower = normal.toLowerCase();
	if (/\.app\/contents\//.test(lower)) return { method: "bundled" };
	if (/\/caskroom\//.test(lower)) return { method: "homebrew", brew: "cask" };
	if (/\/(cellar|linuxbrew)\//.test(lower))
		return { method: "homebrew", brew: "formula" };
	if (
		id === "claude" &&
		/(\/\.claude\/local\/|\/\.local\/share\/claude\/)/.test(lower)
	)
		return { method: "native" };
	// Other package managers keep their own node_modules; npm cannot update those.
	if (/\/(\.bun|\.volta|pnpm|\.pnpm|\.yarn)\//.test(lower))
		return { method: "unknown" };
	if (/\/node_modules\//.test(lower)) return { method: "npm" };
	if (id === "claude" && /\/\.local\/bin\/claude(\.exe)?$/.test(lower))
		return { method: "native" };
	if (id === "grok" && /\/\.grok\//.test(lower)) return { method: "native" };
	if (id === "codex" && /\/\.codex\//.test(lower)) return { method: "native" };
	return { method: "unknown" };
}

/** Finds one CLI, or null when no copy is here. */
export async function detectCli(
	id: CliId,
	input: DetectInput,
): Promise<DetectedCli | null> {
	const platform = input.platform ?? process.platform;
	const names =
		platform === "win32"
			? [`${CLI_INFO[id].bin}.exe`, `${CLI_INFO[id].bin}.cmd`]
			: [CLI_INFO[id].bin];
	const { folders, extraFiles } = searchFolders(id, input);
	const candidates = [
		...extraFiles,
		...folders.flatMap((folder) =>
			names.map((name) => path.join(folder, name)),
		),
	];
	const seen = new Set<string>();
	let unreadable: DetectedCli | null = null;
	for (const file of candidates) {
		if (!isRunnable(file, platform)) continue;
		let realPath = file;
		try {
			realPath = fs.realpathSync(file);
		} catch {
			// Keep the name as given.
		}
		if (seen.has(realPath)) continue;
		seen.add(realPath);
		const result = await run(file, ["--version"], {
			env: cleanEnv(input.env, [path.dirname(file)], platform),
			platform,
			...(input.exec ? { exec: input.exec } : {}),
		});
		const version =
			result.code === 0
				? versionText(`${result.stdout}\n${result.stderr}`)
				: null;
		const found: DetectedCli = {
			id,
			file,
			realPath,
			version,
			...classifyInstall(id, realPath),
		};
		if (version) return found;
		unreadable ??= found;
	}
	return unreadable;
}

export async function detectAll(
	input: DetectInput,
): Promise<Record<CliId, DetectedCli | null>> {
	const [claude, codex, grok] = await Promise.all([
		detectCli("claude", input),
		detectCli("codex", input),
		detectCli("grok", input),
	]);
	return { claude, codex, grok };
}
