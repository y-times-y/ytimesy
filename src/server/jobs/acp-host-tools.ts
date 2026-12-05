import fs from "node:fs";
import path from "node:path";
import { RequestError } from "@agentclientprotocol/sdk";
import type { AcpHandlers } from "./acp-client";
import { insideWorktree } from "./acp-permissions";
import {
	type LocalShell,
	localCommandEnvironment,
	runLocalCommand,
} from "./local-workspace-machines";

/**
 * What ytimesy serves an ACP agent as its client: files and terminals, both
 * confined to the chat's worktree. Commands run through the same safe path as
 * every local chat's commands (the user's shell, the allow-listed environment,
 * the git guard that holds pushes to the default branch), never with more of
 * the app's environment than that.
 */

const READ_LIMIT_BYTES = 2 * 1024 * 1024;
const OUTPUT_LIMIT_BYTES = 64 * 1024;
const COMMAND_TIMEOUT_MS = 10 * 60_000;
const NOT_FOUND = -32002;

/** One argument for a POSIX shell (bash, or Git Bash on Windows). */
export function shellQuote(value: string): string {
	return `'${value.replaceAll("'", `'\\''`)}'`;
}

/** The command line for `command` and `args`: what the agent asked to run. */
export function terminalCommandLine(
	command: string,
	args: readonly string[] = [],
): string {
	// A command with arguments is a program; a lone string is the shell's own text.
	return args.length ? [command, ...args].map(shellQuote).join(" ") : command;
}

type Row = Record<string, unknown>;

function outside(file: unknown): RequestError {
	return new RequestError(
		-32602,
		`Refused: ${String(file)} is outside this chat's project folder copy.`,
	);
}

/** The last `limit` bytes of a text, on a character boundary. */
function lastBytes(text: string, limit: number) {
	const bytes = Buffer.from(text, "utf8");
	if (bytes.length <= limit) return { output: text, truncated: false };
	let start = bytes.length - limit;
	while (start < bytes.length && ((bytes[start] as number) & 0xc0) === 0x80)
		start++;
	return { output: bytes.subarray(start).toString("utf8"), truncated: true };
}

export function acpHostTools(input: {
	readonly worktree: string;
	readonly shell: LocalShell | null;
	readonly env: NodeJS.ProcessEnv;
	/** Variables every command gets on top (the git guard's switch). */
	readonly extraEnv?: Readonly<Record<string, string>>;
	readonly commandTimeoutMs?: number;
}): Pick<AcpHandlers, "readTextFile" | "writeTextFile" | "terminal"> & {
	/** Ends every command still running (the turn is over). */
	dispose(): void;
} {
	const resolve = (file: unknown) => {
		if (typeof file !== "string" || !insideWorktree(input.worktree, file))
			throw outside(file);
		return path.resolve(input.worktree, file);
	};
	let commandEnvironment: Promise<NodeJS.ProcessEnv> | undefined;
	const environment = () => {
		const shell = input.shell;
		if (!shell)
			throw new RequestError(
				-32603,
				"No shell is available on this computer for commands.",
			);
		commandEnvironment ??= localCommandEnvironment({
			shell,
			env: input.env,
		});
		return commandEnvironment;
	};
	const terminals = new Map<
		string,
		{
			readonly done: Promise<{
				exitCode: number;
				stdout: string;
				stderr: string;
			}>;
			result?: { exitCode: number; stdout: string; stderr: string };
			readonly abort: AbortController;
			readonly limit: number;
		}
	>();
	let counter = 0;
	const known = (params: Row) => {
		const terminal = terminals.get(String(params.terminalId));
		if (!terminal) throw new RequestError(NOT_FOUND, "No such terminal.");
		return terminal;
	};
	const exitStatus = (result: { exitCode: number }) =>
		result.exitCode >= 128
			? { exitCode: null, signal: result.exitCode === 137 ? "SIGKILL" : "SIG" }
			: { exitCode: result.exitCode, signal: null };

	return {
		dispose: () => {
			for (const terminal of terminals.values()) terminal.abort.abort();
			terminals.clear();
		},
		readTextFile: async (params) => {
			const file = resolve(params.path);
			let content: string;
			try {
				const stat = await fs.promises.stat(file);
				if (stat.size > READ_LIMIT_BYTES)
					throw new RequestError(-32602, "That file is too large to read.");
				content = await fs.promises.readFile(file, "utf8");
			} catch (error) {
				if (error instanceof RequestError) throw error;
				throw new RequestError(NOT_FOUND, "No such file.");
			}
			const line =
				typeof params.line === "number" && params.line > 1 ? params.line : 1;
			const limit = typeof params.limit === "number" ? params.limit : undefined;
			if (line === 1 && limit === undefined) return { content };
			const lines = content.split("\n");
			return {
				content: lines
					.slice(line - 1, limit === undefined ? undefined : line - 1 + limit)
					.join("\n"),
			};
		},
		writeTextFile: async (params) => {
			const file = resolve(params.path);
			if (typeof params.content !== "string")
				throw new RequestError(-32602, "No content to write.");
			await fs.promises.mkdir(path.dirname(file), { recursive: true });
			await fs.promises.writeFile(file, params.content, "utf8");
			return {};
		},
		terminal: {
			create: async (params) => {
				const cwd =
					params.cwd === undefined || params.cwd === null
						? input.worktree
						: resolve(params.cwd);
				const shell = input.shell;
				const env = { ...(await environment()), ...input.extraEnv };
				if (!shell) throw new RequestError(-32603, "No shell is available.");
				if (typeof params.command !== "string" || !params.command.trim())
					throw new RequestError(-32602, "No command to run.");
				const abort = new AbortController();
				const line = terminalCommandLine(
					params.command,
					Array.isArray(params.args) ? params.args.map(String) : [],
				);
				const id = `term-${++counter}`;
				const entry = {
					done: runLocalCommand(shell, line, {
						timeoutMs: input.commandTimeoutMs ?? COMMAND_TIMEOUT_MS,
						env,
						cwd,
						signal: abort.signal,
					}).then((result) => {
						entry.result = result;
						return result;
					}),
					abort,
					limit:
						typeof params.outputByteLimit === "number" &&
						params.outputByteLimit > 0
							? params.outputByteLimit
							: OUTPUT_LIMIT_BYTES,
				} as {
					done: Promise<{ exitCode: number; stdout: string; stderr: string }>;
					result?: { exitCode: number; stdout: string; stderr: string };
					abort: AbortController;
					limit: number;
				};
				terminals.set(id, entry);
				return { terminalId: id };
			},
			// Output arrives when the command ends: until then it is empty.
			output: async (params) => {
				const terminal = known(params);
				const result = terminal.result;
				const shown = lastBytes(
					result ? result.stdout + result.stderr : "",
					terminal.limit,
				);
				return {
					...shown,
					...(result ? { exitStatus: exitStatus(result) } : {}),
				};
			},
			waitForExit: async (params) => exitStatus(await known(params).done),
			kill: async (params) => {
				known(params).abort.abort();
				return {};
			},
			release: async (params) => {
				const terminal = terminals.get(String(params.terminalId));
				terminal?.abort.abort();
				terminals.delete(String(params.terminalId));
				return {};
			},
		},
	};
}
