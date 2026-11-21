import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DeviceWorkspaceFailure } from "#/domain/api-turn-failure";
import { WorkspaceId as toWorkspaceId, type WorkspaceId } from "#/domain/ids";
import type {
	CommandOutput,
	WorkspaceMachines,
} from "../services/workspace-machines";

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

export function localWorkspaceMachines(
	options: {
		readonly shell?: LocalShell | null;
		readonly env?: NodeJS.ProcessEnv;
	} = {},
): WorkspaceMachines {
	const shell = options.shell === undefined ? localShell() : options.shell;
	const needShell = () => {
		if (!shell)
			throw new Error(
				process.platform === "win32"
					? "Local chats on Windows need Git for Windows (its bash runs the agent's commands). Install it from https://git-scm.com, then try again."
					: "No bash or sh was found on this computer.",
			);
		return shell;
	};
	const native = (value: string) => (shell ? shell.nativePath(value) : value);
	const cloudOnly = (feature: string) => () =>
		Promise.reject(new CloudOnlyFeature(feature));
	return {
		exec: (_workspace, command, timeoutMs = 120_000) =>
			runLocalCommand(needShell(), command, {
				timeoutMs,
				env: options.env,
			}),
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
