import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DeviceWorkspaceFailure } from "#/domain/api-turn-failure";
import { COMPUTER_WORKSPACE_PREFIX } from "#/domain/computer-workspace";
import { WorkspaceId as toWorkspaceId, type WorkspaceId } from "#/domain/ids";
import type { LocalBrowserPort } from "#/domain/local-browser";
import type { LocalComputerPort } from "#/domain/local-computer";
import { PROJECT_CWD_PATH } from "../adapters/freestyle/clone-project";
import { COMMAND_TMUX_SOCKET } from "../services/api-agent-command-tools";
import type {
	CommandOutput,
	WorkspaceMachines,
} from "../services/workspace-machines";
import { localAgentEnv } from "./local-agent-env";
import { localGitGuard } from "./local-git-guard";
import { LOCAL_TMUX_SHIM } from "./local-tmux-shim";
import {
	RUNTIME_PYTHON_VARIABLE,
	WINDOWS_PYTHON_LAUNCHER,
	windowsPythonShim,
} from "./local-windows-python";
import { shareInstalledDependencies } from "./worktree-dependencies";

/**
 * `WorkspaceMachines` on the user's own computer (docs/local-execution.md):
 * the agent's commands run in the user's shell, its files are read and
 * written on disk. There is one "machine", the computer, so every workspace
 * id names it; the chat's folder is the tool's `cwd` (a git worktree).
 *
 * The agent writes POSIX shell, as on a cloud VM: bash on macOS and Linux,
 * Git Bash on Windows (whose `/c/...` and `/tmp` paths are translated for
 * file reads and writes). What only a cloud VM has (previews published on
 * the internet, snapshots, VM copies) says so instead of pretending.
 */

/** Largest stdout or stderr kept from one command (the tools trim further). */
const OUTPUT_CAP_BYTES = 8 * 1024 * 1024;

export class CloudOnlyFeature extends DeviceWorkspaceFailure {
	constructor(feature: string) {
		super(
			`${feature} needs a cloud machine. This chat runs on your computer: move it to the cloud to use it.`,
		);
		this.name = "CloudOnlyFeature";
	}
}

export type LocalShell = {
	readonly file: string;
	readonly args: (command: string) => string[];
	/** Turns a path the agent wrote (`/c/x`, `/tmp/x`) into one Node can open. */
	readonly nativePath: (value: string) => string;
	/**
	 * Commands are run from a file in this folder, not from the command line:
	 * Windows allows 32,767 characters there, and Git Bash expands and unquotes
	 * what a Windows program wrote.
	 */
	readonly scriptFolder?: () => string;
};

function gitBashOnWindows(env: NodeJS.ProcessEnv) {
	const candidates = [
		env.YTIMESY_BASH,
		path.join(
			env.ProgramFiles ?? "C:\\Program Files",
			"Git",
			"bin",
			"bash.exe",
		),
		path.join(
			env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)",
			"Git",
			"bin",
			"bash.exe",
		),
		path.join(env.LOCALAPPDATA ?? "", "Programs", "Git", "bin", "bash.exe"),
	].filter((candidate): candidate is string => Boolean(candidate));
	return candidates.find((candidate) => fs.existsSync(candidate)) ?? null;
}

/** The shell the agent's commands run in on this computer; null when there is none. */
export function localShell(
	platform: NodeJS.Platform = process.platform,
	env: NodeJS.ProcessEnv = process.env,
): LocalShell | null {
	if (platform !== "win32") {
		const file =
			env.YTIMESY_BASH ??
			["/bin/bash", "/usr/bin/bash", "/usr/local/bin/bash", "/bin/sh"].find(
				(candidate) => fs.existsSync(candidate),
			);
		return file
			? {
					file,
					args: (command) => ["-c", command],
					nativePath: (value) => value,
				}
			: null;
	}
	const bash = gitBashOnWindows(env);
	if (!bash) return null;
	const cygpath = path.join(
		path.dirname(bash),
		"..",
		"usr",
		"bin",
		"cygpath.exe",
	);
	const cache = new Map<string, string>();
	const nativePath = (value: string) => {
		if (!value.startsWith("/")) return value;
		const known = cache.get(value);
		if (known) return known;
		let converted = value;
		try {
			converted = execFileSync(cygpath, ["-w", value], {
				encoding: "utf8",
				windowsHide: true,
			}).trim();
		} catch {
			// `/c/x` without cygpath: the drive letter form Git Bash uses.
			const drive = /^\/([a-zA-Z])\/(.*)$/.exec(value);
			if (drive) converted = `${drive[1]}:\\${drive[2]?.replaceAll("/", "\\")}`;
		}
		cache.set(value, converted);
		return converted;
	};
	return {
		file: bash,
		args: (command) => ["-c", command],
		nativePath,
		scriptFolder: () => nativePath("/tmp"),
	};
}

/** The workspace id a local chat's tools run against (one machine: this computer). */
/**
 * A workspace on this computer is a folder (a chat's git worktree): its id
 * names it, so any turn's machines can find any chat's checkout (a writer's
 * fork, its lead's) without sharing state.
 */
const LOCAL_WORKSPACE_PREFIX = COMPUTER_WORKSPACE_PREFIX;

export function localWorkspaceId(directory: string): WorkspaceId {
	return toWorkspaceId(`${LOCAL_WORKSPACE_PREFIX}${path.resolve(directory)}`);
}

/** The folder a local workspace id names, or null for any other id. */
export function localWorkspaceDirectory(workspace: string | null | undefined) {
	return workspace?.startsWith(LOCAL_WORKSPACE_PREFIX)
		? workspace.slice(LOCAL_WORKSPACE_PREFIX.length)
		: null;
}

/** Runs git in a folder; its trimmed output (throws with stderr on failure). */
function gitIn(cwd: string, args: readonly string[], env?: NodeJS.ProcessEnv) {
	return execFileSync("git", [...args], {
		cwd,
		env: env ?? process.env,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
		// Never wait on a stalled folder (a permission prompt) for a turn start.
		timeout: 30_000,
		killSignal: "SIGKILL",
	}).trim();
}

/**
 * A writer subagent's copy of its lead's checkout on this computer: a new
 * git worktree beside the lead's (same repository, so the lead sees its
 * commits), on its own branch, holding the lead's work as it is now,
 * uncommitted changes and new files included, uncommitted again (the fork
 * base script commits them as the fork's base, as on a VM). The lead's own
 * index and files are not touched.
 */
export function forkLocalWorktree(
	parentDirectory: string,
	slug: string,
	env?: NodeJS.ProcessEnv,
) {
	const started = Date.now();
	const top = gitIn(parentDirectory, ["rev-parse", "--show-toplevel"], env);
	const common = path.resolve(
		top,
		gitIn(top, ["rev-parse", "--git-common-dir"], env),
	);
	const repository = path.dirname(common);
	const directory = path.join(
		path.dirname(repository),
		".ytimesy-worktrees",
		`${path.basename(repository)}-${slug}`,
	);
	if (!fs.existsSync(directory)) {
		// The lead's whole working state as a commit, through a scratch index.
		const index = path.join(
			common,
			`ytimesy-fork-index-${process.pid}-${Date.now()}`,
		);
		const withIndex = { ...(env ?? process.env), GIT_INDEX_FILE: index };
		try {
			gitIn(top, ["read-tree", "HEAD"], withIndex);
			gitIn(top, ["add", "-A"], withIndex);
			const tree = gitIn(top, ["write-tree"], withIndex);
			const snapshot = gitIn(
				top,
				[
					"-c",
					"user.name=ytimesy",
					"-c",
					"user.email=ytimesy@users.noreply.ytimesy.com",
					"commit-tree",
					tree,
					"-p",
					"HEAD",
					"-m",
					"ytimesy fork snapshot",
				],
				env,
			);
			gitIn(
				top,
				[
					"worktree",
					"add",
					"-q",
					"-b",
					`ytimesy/local-${slug}`,
					directory,
					snapshot,
				],
				env,
			);
			// The branch starts at the lead's commit; its work stays in the files.
			gitIn(directory, ["reset", "-q", "HEAD~1"], env);
		} finally {
			fs.rmSync(index, { force: true });
		}
		// The lead's installed dependencies, so the writer can run the tests.
		shareInstalledDependencies(top, directory, env);
	}
	return { vm: localWorkspaceId(directory), forkMs: Date.now() - started };
}

function kill(child: ReturnType<typeof spawn>) {
	if (!child.pid) return;
	try {
		if (process.platform === "win32")
			spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
				stdio: "ignore",
				windowsHide: true,
			});
		// The command's whole process group (it was started detached).
		else process.kill(-child.pid, "SIGKILL");
	} catch {
		child.kill("SIGKILL");
	}
}

/** Runs one command in the user's shell; exit code 124 when it outlived `timeoutMs`, as on a VM. */
export function runLocalCommand(
	shell: LocalShell,
	command: string,
	options: {
		readonly timeoutMs: number;
		readonly env?: NodeJS.ProcessEnv;
		readonly cwd?: string;
	},
): Promise<CommandOutput> {
	return new Promise((resolve) => {
		let script: string | undefined;
		if (shell.scriptFolder) {
			script = path.join(
				shell.scriptFolder(),
				`ytimesy-command-${randomUUID()}.sh`,
			);
			fs.writeFileSync(script, `${command}\n`, { mode: 0o600 });
		}
		const args = script ? [script] : shell.args(command);
		const child = spawn(shell.file, args, {
			cwd: options.cwd,
			env: options.env ?? process.env,
			stdio: ["ignore", "pipe", "pipe"],
			detached: process.platform !== "win32",
			windowsHide: true,
		});
		const out: Buffer[] = [];
		const err: Buffer[] = [];
		let outBytes = 0;
		let errBytes = 0;
		child.stdout?.on("data", (chunk: Buffer) => {
			if (outBytes < OUTPUT_CAP_BYTES) out.push(chunk);
			outBytes += chunk.length;
		});
		child.stderr?.on("data", (chunk: Buffer) => {
			if (errBytes < OUTPUT_CAP_BYTES) err.push(chunk);
			errBytes += chunk.length;
		});
		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			kill(child);
		}, options.timeoutMs);
		const finish = (exitCode: number, extra = "") => {
			clearTimeout(timer);
			if (script) fs.rm(script, { force: true }, () => undefined);
			resolve({
				exitCode: timedOut ? 124 : exitCode,
				stdout: Buffer.concat(out).toString("utf8"),
				stderr: Buffer.concat(err).toString("utf8") + extra,
			});
		};
		child.on("error", (error) => finish(127, error.message));
		child.on("close", (code, signal) => finish(code ?? (signal ? 128 + 9 : 1)));
	});
}

/**
 * The environment the agent's commands run in on this computer: the user's
 * own, plus what the shell tool's runner needs (api-agent-command-tools.ts):
 * Python 3, and tmux or our stand-in for it (local-tmux-shim.ts), installed
 * into `shimDirectory` and put first on PATH when tmux is missing.
 */
export async function localCommandEnvironment(input: {
	readonly shell: LocalShell;
	readonly env?: NodeJS.ProcessEnv;
	readonly shimDirectory?: string;
	readonly platform?: NodeJS.Platform;
}): Promise<NodeJS.ProcessEnv> {
	// An allow-list, not the app's whole environment (local-agent-env.ts).
	const env = localAgentEnv(input.env ?? process.env, input.platform);
	const windows = (input.platform ?? process.platform) === "win32";
	// Windows keeps the user's folder in USERPROFILE (Git Bash sets HOME itself).
	const home =
		env.HOME ?? env.USERPROFILE ?? process.env.HOME ?? os.homedir() ?? ".";
	const directory = input.shimDirectory ?? path.join(home, ".ytimesy", "bin");
	const has = async (program: string) =>
		(
			await runLocalCommand(input.shell, `command -v ${program}`, {
				timeoutMs: 10_000,
				env,
			})
		).exitCode === 0;
	if (windows) {
		// Git Bash has no python3 of its own: the user's Python (the `py`
		// launcher or `python`), behind a `python3` the runner can call. A
		// `python3` that is only the Microsoft Store stub does not count.
		const found = await windowsPython(input.shell, env);
		if (!found)
			throw new DeviceWorkspaceFailure(
				'Local chats on Windows need Python 3 to run commands. Install it from https://www.python.org/downloads/ (tick "Add python.exe to PATH"), then send again.',
			);
		await fs.promises.mkdir(directory, { recursive: true });
		const launcher = path.join(directory, "ytimesy-python.py");
		await writeIfChanged(launcher, WINDOWS_PYTHON_LAUNCHER);
		await writeIfChanged(
			path.join(directory, "python3"),
			windowsPythonShim({
				python: found,
				launcher,
				bash: input.shell.file,
				temporary: input.shell.nativePath("/tmp"),
			}),
		);
		env[RUNTIME_PYTHON_VARIABLE] = "1";
	} else if (!(await has("python3")))
		throw new DeviceWorkspaceFailure(
			process.platform === "darwin"
				? "Local chats need Python 3 to run commands. Install Apple's command line tools (xcode-select --install), then send again."
				: "Local chats need Python 3 to run commands. Install python3, then send again.",
		);
	// The agent's pushes to the default branch wait for the user's approval.
	Object.assign(
		env,
		await localGitGuard(path.join(home, ".ytimesy", "git-hooks"), env),
	);
	// ytimesy's own tmux server, private to this app: a server of the same
	// name started elsewhere (another tool, an earlier login with other
	// settings) would give the agent's long commands its environment, not
	// this computer's chat's.
	const tmuxFolder = tmuxServerFolder(home);
	await fs.promises.mkdir(tmuxFolder, { recursive: true, mode: 0o700 });
	await assertPrivateFolder(tmuxFolder);
	env.TMUX_TMPDIR = tmuxFolder;
	delete env.TMUX;
	if (!windows && env.YTIMESY_FORCE_TMUX_SHIM !== "1" && (await has("tmux")))
		return env;
	await fs.promises.mkdir(directory, { recursive: true });
	const shim = path.join(directory, "tmux");
	await writeIfChanged(shim, LOCAL_TMUX_SHIM);
	// Windows: Python starts the stand-in itself (it cannot run a script named tmux).
	if (windows) env.YTIMESY_TMUX_PY = shim;
	prependPath(env, directory, windows);
	return env;
}

/**
 * tmux keeps its socket at <TMUX_TMPDIR>/tmux-<uid>/<name>, and a unix
 * socket path must stay under the OS limit (104 bytes on macOS, 108 on
 * Linux). Past it the connection fails and the agent's bash tool answers
 * "interrupted" while the turn reports completed. Kept a little under.
 */
export const TMUX_SOCKET_PATH_LIMIT = 100;

/**
 * ytimesy's private tmux folder: under the user's home, or, when that would
 * make the socket path too long (macOS' per-user temporary folders, a deep
 * profile), a short one in /tmp.
 */
export function tmuxServerFolder(
	home: string,
	uid: number = process.getuid?.() ?? 0,
	platform: NodeJS.Platform = process.platform,
) {
	const preferred = path.join(home, ".ytimesy", "tmux-server");
	if (platform === "win32") return preferred;
	const socket = path.join(preferred, `tmux-${uid}`, COMMAND_TMUX_SOCKET);
	return socket.length <= TMUX_SOCKET_PATH_LIMIT
		? preferred
		: path.posix.join("/tmp", `ytimesy-${uid}`);
}

/** A shared folder like /tmp/ytimesy-<uid> must be ours alone: not a link, ours, mode 700. */
async function assertPrivateFolder(folder: string) {
	if (process.platform === "win32") return;
	const info = await fs.promises.lstat(folder);
	const uid = process.getuid?.();
	if (
		!info.isDirectory() ||
		(uid !== undefined && info.uid !== uid) ||
		(info.mode & 0o077) !== 0
	)
		throw new DeviceWorkspaceFailure(
			`${folder} is not a private folder of this user. Remove it, then send again.`,
		);
}

async function writeIfChanged(file: string, content: string) {
	const current = await fs.promises.readFile(file, "utf8").catch(() => "");
	if (current !== content)
		await fs.promises.writeFile(file, content, { mode: 0o755 });
	await fs.promises.chmod(file, 0o755);
}

/**
 * Puts a folder first on the commands' PATH. Windows names it `Path` (any
 * case, one variable): the existing name is kept, and its separator is `;`.
 */
export function prependPath(
	env: NodeJS.ProcessEnv,
	directory: string,
	windows = process.platform === "win32",
) {
	const key = windows
		? (Object.keys(env).find((name) => name.toUpperCase() === "PATH") ?? "Path")
		: "PATH";
	env[key] = [directory, env[key]].filter(Boolean).join(windows ? ";" : ":");
}

/** The user's Python 3 on Windows, as a native path; null when there is none. */
async function windowsPython(shell: LocalShell, env: NodeJS.ProcessEnv) {
	for (const candidate of ["py -3", "python", "python3"]) {
		const result = await runLocalCommand(
			shell,
			`${candidate} -c "import sys; assert sys.version_info >= (3, 8); print(sys.executable)"`,
			{ timeoutMs: 15_000, env },
		);
		const executable = result.stdout.trim().split(/\r?\n/).at(-1) ?? "";
		if (result.exitCode === 0 && /python[0-9.]*\.exe$/i.test(executable))
			return executable;
	}
	return null;
}

/**
 * Commands that outlive their call run in sessions of ytimesy's own tmux
 * server (COMMAND_TMUX_SOCKET), which a session takes its environment from,
 * not from whoever starts it. `update-environment` makes the server copy
 * these variables from the starting command into each new session: the
 * values reach the agent's commands through memory, with no file and no
 * value on any command line (the names only). Without tmux (the stand-in),
 * sessions inherit the starting command's environment as they are.
 */
/** The git guard's settings (GIT_CONFIG_*): long-running sessions need them too. */
function guardVariables(env: NodeJS.ProcessEnv) {
	return Object.fromEntries(
		Object.entries(env).filter(
			(entry): entry is [string, string] =>
				entry[0].startsWith("GIT_CONFIG_") && typeof entry[1] === "string",
		),
	);
}

export function withSessionVariables(
	command: string,
	variables: Readonly<Record<string, string>> | undefined,
) {
	const names = Object.keys(variables ?? {}).filter((name) =>
		/^[A-Za-z_][A-Za-z0-9_]*$/.test(name),
	);
	if (!names.length) return command;
	const copy = names
		.map(
			(name) =>
				`tmux -L ${COMMAND_TMUX_SOCKET} set-option -ga update-environment ${name} >/dev/null 2>&1`,
		)
		.join("; ");
	return `${copy}; ${command}`;
}

export function localWorkspaceMachines(
	options: {
		readonly shell?: LocalShell | null;
		readonly env?: NodeJS.ProcessEnv;
		/** Where the tmux stand-in goes when tmux is missing (default ~/.ytimesy/bin). */
		readonly shimDirectory?: string;
		/**
		 * Variables every command gets on top (a local chat's project secrets,
		 * held in memory, never written to a file). Read at each command.
		 */
		readonly extraEnv?: () => Readonly<Record<string, string>>;
		/** The desktop app's built-in browser for this turn (the browser tools drive it). */
		readonly browser?: LocalBrowserPort;
		/** The Mac's other apps for this turn (opt-in computer use). */
		readonly computer?: LocalComputerPort;
		/** Computer use exists here but the person's switch is off. */
		readonly computerOff?: boolean;
	} = {},
): WorkspaceMachines {
	const shell = options.shell === undefined ? localShell() : options.shell;
	const needShell = () => {
		if (!shell)
			throw new DeviceWorkspaceFailure(
				process.platform === "win32"
					? "Local chats on Windows need Git for Windows (its bash runs the agent's commands). Install it from https://git-scm.com, then try again."
					: "No bash or sh was found on this computer.",
			);
		return shell;
	};
	let environment: Promise<NodeJS.ProcessEnv> | undefined;
	const commandEnvironment = () => {
		environment ??= localCommandEnvironment({
			shell: needShell(),
			env: options.env,
			shimDirectory: options.shimDirectory,
		});
		// A missing Python is checked again on the next command (after an install).
		environment.catch(() => {
			environment = undefined;
		});
		return environment;
	};
	const native = (value: string) => (shell ? shell.nativePath(value) : value);
	const cloudOnly = (feature: string) => () =>
		Promise.reject(new CloudOnlyFeature(feature));
	return {
		...(options.browser ? { browser: options.browser } : {}),
		...(options.computerOff ? { computerOff: true } : {}),
		...(options.computer ? { computer: options.computer } : {}),
		exec: async (_workspace, command, timeoutMs = 120_000) =>
			runLocalCommand(
				needShell(),
				withSessionVariables(command, {
					...guardVariables(await commandEnvironment()),
					...options.extraEnv?.(),
				}),
				{
					timeoutMs,
					env: { ...(await commandEnvironment()), ...options.extraEnv?.() },
				},
			),
		writeTextFile: async (_workspace, file, contents) => {
			// A workspace's folder is its id here (localWorkspaceId).
			if (file === PROJECT_CWD_PATH) return;
			const target = native(file);
			await fs.promises.mkdir(path.dirname(target), { recursive: true });
			await fs.promises.writeFile(target, contents, "utf8");
		},
		readTextFile: async (workspace, file) => {
			// "Where is this workspace's repository": the folder its id names.
			if (file === PROJECT_CWD_PATH)
				return localWorkspaceDirectory(workspace) ?? null;
			try {
				return await fs.promises.readFile(native(file), "utf8");
			} catch {
				return null;
			}
		},
		readFile: async (_workspace, file) => {
			try {
				return new Uint8Array(await fs.promises.readFile(native(file)));
			} catch {
				return null;
			}
		},
		// The language, debugger and browser tools install npm packages into a
		// private folder of a cloud machine (flock, timeout, /tmp): never on the
		// user's computer. The model reads the reason and uses read_file or bash.
		runCapability: async () => ({
			exitCode: 1,
			stdout: "",
			stderr:
				"This tool installs packages from npm, so it runs only on a cloud machine, not on your computer. Use read_file or bash here.",
		}),
		// This computer is always "running" while the app runs.
		ensureRunning: async (workspace) => workspace,
		isRunning: async () => true,
		destroy: async () => undefined,
		// A writer subagent's fork: a worktree beside its lead's.
		forkWorkspace: async (source, slug) => {
			const parent = localWorkspaceDirectory(source);
			if (!parent)
				throw new DeviceWorkspaceFailure(
					"This chat's checkout on this computer is not known; a writer cannot be started from it.",
				);
			return forkLocalWorktree(parent, slug, options.env);
		},
		destroyOrphans: async () => [],
		exposeHttp: cloudOnly("Publishing a preview on the internet"),
		createProofWorkspace: cloudOnly("A proof workspace"),
		destroySnapshot: cloudOnly("Snapshots"),
		snapshotEnvironment: cloudOnly("An environment snapshot"),
		provisionSession: cloudOnly("A new cloud machine"),
	};
}
