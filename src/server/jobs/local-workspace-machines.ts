import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DeviceWorkspaceFailure } from "#/domain/api-turn-failure";
import { WorkspaceId as toWorkspaceId, type WorkspaceId } from "#/domain/ids";
import { COMMAND_TMUX_SOCKET } from "../services/api-agent-command-tools";
import type {
	CommandOutput,
	WorkspaceMachines,
} from "../services/workspace-machines";
import { localGitGuard } from "./local-git-guard";
import { LOCAL_TMUX_SHIM } from "./local-tmux-shim";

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
	return {
		file: bash,
		args: (command) => ["-c", command],
		nativePath: (value) => {
			if (!value.startsWith("/")) return value;
			const known = cache.get(value);
			if (known) return known;
			let converted = value;
			try {
				converted = execFileSync(cygpath, ["-w", value], {
					encoding: "utf8",
				}).trim();
			} catch {
				// `/c/x` without cygpath: the drive letter form Git Bash uses.
				const drive = /^\/([a-zA-Z])\/(.*)$/.exec(value);
				if (drive)
					converted = `${drive[1]}:\\${drive[2]?.replaceAll("/", "\\")}`;
			}
			cache.set(value, converted);
			return converted;
		},
	};
}

/** The workspace id a local chat's tools run against (one machine: this computer). */
export function localWorkspaceId(sessionId: string): WorkspaceId {
	return toWorkspaceId(`local:${sessionId}`);
}

function kill(child: ReturnType<typeof spawn>) {
	if (!child.pid) return;
	try {
		if (process.platform === "win32")
			spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
				stdio: "ignore",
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
		const child = spawn(shell.file, shell.args(command), {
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
	const env = { ...(input.env ?? process.env) };
	if ((input.platform ?? process.platform) === "win32")
		throw new CloudOnlyFeature(
			"Running commands in a local chat on Windows (not supported yet: the agent's command runner needs a POSIX system; WSL support is planned)",
		);
	const has = async (program: string) =>
		(
			await runLocalCommand(input.shell, `command -v ${program}`, {
				timeoutMs: 10_000,
				env,
			})
		).exitCode === 0;
	if (!(await has("python3")))
		throw new DeviceWorkspaceFailure(
			process.platform === "darwin"
				? "Local chats need Python 3 to run commands. Install Apple's command line tools (xcode-select --install), then send again."
				: "Local chats need Python 3 to run commands. Install python3, then send again.",
		);
	// The agent's pushes to the default branch wait for the user's approval.
	Object.assign(
		env,
		await localGitGuard(
			path.join(env.HOME ?? process.env.HOME ?? ".", ".ytimesy", "git-hooks"),
			env,
		),
	);
	if (env.YTIMESY_FORCE_TMUX_SHIM !== "1" && (await has("tmux"))) return env;
	const directory =
		input.shimDirectory ??
		path.join(env.HOME ?? process.env.HOME ?? ".", ".ytimesy", "bin");
	await fs.promises.mkdir(directory, { recursive: true });
	const shim = path.join(directory, "tmux");
	const current = await fs.promises.readFile(shim, "utf8").catch(() => "");
	if (current !== LOCAL_TMUX_SHIM)
		await fs.promises.writeFile(shim, LOCAL_TMUX_SHIM, { mode: 0o755 });
	await fs.promises.chmod(shim, 0o755);
	env.PATH = [directory, env.PATH].filter(Boolean).join(path.delimiter);
	return env;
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
			const target = native(file);
			await fs.promises.mkdir(path.dirname(target), { recursive: true });
			await fs.promises.writeFile(target, contents, "utf8");
		},
		readTextFile: async (_workspace, file) => {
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
		// This computer is always "running" while the app runs.
		ensureRunning: async (workspace) => workspace,
		isRunning: async () => true,
		destroy: async () => undefined,
		destroyOrphans: async () => [],
		exposeHttp: cloudOnly("Publishing a preview on the internet"),
		createProofWorkspace: cloudOnly("A proof workspace"),
		destroySnapshot: cloudOnly("Snapshots"),
		snapshotEnvironment: cloudOnly("An environment snapshot"),
		provisionSession: cloudOnly("A new cloud machine"),
	};
}
