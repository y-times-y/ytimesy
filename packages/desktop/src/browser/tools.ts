/**
 * The browser helper for one chat's turn: the bridge that exposes the chat's
 * page on a loopback DevTools address (cdp-bridge.ts), and the helper process
 * (browser-tools/, ytimesy-browser-tools) that drives the page through it and
 * serves the page tools over MCP on its standard input and output.
 *
 * A session is made when a turn first needs the page and is closed when the
 * turn ends, the user stops it, or the page closes: the process is killed and
 * the bridge shut. Nothing outlives it; its private folder is removed. A
 * missing or crashing helper is a plain error to the one call, never a crash
 * of the app.
 */
import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createMcpClient, type LineTransport } from "../computer/mcp-client.ts";

const EXECUTABLE = "ytimesy-browser-tools";

/** Where the helper is: next to the app's resources when installed, in its build folder from the sources (browser-tools/build.sh). */
export function browserToolsPath(input: {
	readonly platform: NodeJS.Platform;
	readonly arch: string;
	readonly resourcesPath: string | undefined;
	readonly packaged: boolean;
	readonly sourceDir: string;
	readonly exists?: (target: string) => boolean;
}): string | null {
	const file = input.platform === "win32" ? `${EXECUTABLE}.exe` : EXECUTABLE;
	const built = path.join(input.sourceDir, "browser-tools", "build");
	const folder = input.packaged
		? path.join(input.resourcesPath ?? "", "browser-tools")
		: input.platform === "darwin"
			? built
			: path.join(built, input.arch);
	const candidate = path.join(folder, file);
	return (input.exists ?? fs.existsSync)(candidate) ? candidate : null;
}

export type PageToolAnswer = {
	readonly text: string;
	readonly images: readonly {
		readonly data: string;
		readonly mimeType: string;
	}[];
};

/** One turn's page tools. */
export type PageTools = {
	call(
		name: string,
		args: Record<string, unknown>,
		signal?: AbortSignal,
		timeoutMs?: number,
	): Promise<PageToolAnswer>;
	/** Runs once when the helper process is gone (ended by itself, killed, or closed): its calls in flight have already failed. */
	onExit(callback: () => void): void;
	/** Ends the helper process and closes the bridge. Safe to call twice. */
	close(): Promise<void>;
};

/** The bridge, as far as a session needs it. */
export type SessionBridge = {
	readonly wsUrl: string;
	close(): Promise<void>;
};

const START_TIMEOUT_MS = 10_000;

export async function startPageTools(input: {
	binary: string;
	bridge: SessionBridge;
	/** Where the private folder goes (default: the OS temp folder). */
	tmp?: string;
	/** Debug only: a file the helper's own log is appended to when it ends. */
	debugLog?: string;
	/** A test replaces the process start. */
	spawnProcess?: typeof spawn;
}): Promise<PageTools> {
	// A short path: the helper's socket lives in it (a socket path is limited to about 100 characters).
	const home = fs.mkdtempSync(path.join(input.tmp ?? os.tmpdir(), "ybt-"));
	let child: ChildProcessWithoutNullStreams;
	let stderr = "";
	let exited = false;
	let closed = false;
	let onLine: (line: string) => void = () => undefined;
	let onClose: () => void = () => undefined;
	const exitWaiters: (() => void)[] = [];
	const cleanup = async () => {
		// Debug only (YTIMESY_DEBUG_BROWSER): the helper's own log goes into the trace before its folder is removed.
		const traceFile = input.debugLog;
		if (traceFile) {
			try {
				const log = fs
					.readFileSync(path.join(home, "t", "daemon.log"), "utf8")
					.slice(-4000);
				fs.appendFileSync(
					traceFile,
					`${JSON.stringify({ helperLog: log, stderr: stderr.slice(-1000) })}\n`,
				);
			} catch {
				// No log written.
			}
		}
		try {
			await input.bridge.close();
		} catch {
			// Already closed.
		}
		fs.rmSync(home, { recursive: true, force: true });
	};
	try {
		child = (input.spawnProcess ?? spawn)(input.binary, ["mcp"], {
			// Only what the helper needs: no inherited secrets, no profile folders.
			env: { BU_CDP_WS: input.bridge.wsUrl, BH_HOME: home },
			stdio: ["pipe", "pipe", "pipe"],
			windowsHide: true,
		}) as ChildProcessWithoutNullStreams;
	} catch {
		await cleanup();
		throw new Error("The browser tools could not start.");
	}
	let buffer = "";
	child.stdout.on("data", (chunk: Buffer) => {
		buffer += chunk.toString("utf8");
		for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
			const line = buffer.slice(0, at);
			buffer = buffer.slice(at + 1);
			if (line.trim()) onLine(line);
		}
	});
	child.stderr.on("data", (chunk: Buffer) => {
		stderr = (stderr + chunk.toString("utf8")).slice(-2000);
	});
	child.stdin.on("error", () => undefined);
	const spawned = new Promise<void>((resolve, reject) => {
		child.once("spawn", () => resolve());
		child.once("error", (error) =>
			reject(
				new Error(
					(error as NodeJS.ErrnoException).code === "ENOENT"
						? "The browser tools are not part of this build."
						: "The browser tools could not start.",
				),
			),
		);
	});
	const exitCallbacks: (() => void)[] = [];
	child.once("exit", () => {
		exited = true;
		onClose();
		for (const waiter of exitWaiters) waiter();
		for (const callback of exitCallbacks.splice(0)) callback();
	});
	const transport: LineTransport = {
		send: (line) => {
			if (!exited && !closed) child.stdin.write(`${line}\n`);
		},
		onLine: (callback) => {
			onLine = callback;
		},
		onClose: (callback) => {
			onClose = callback;
		},
		close: () => {
			if (!exited) child.kill("SIGKILL");
		},
	};
	const client = createMcpClient(transport, {
		timeoutMs: START_TIMEOUT_MS,
		label: "browser helper",
	});
	const close = async () => {
		if (closed) return;
		closed = true;
		client.close();
		if (!exited)
			await new Promise<void>((resolve) => {
				exitWaiters.push(resolve);
				const timer = setTimeout(resolve, 2000);
				timer.unref?.();
			});
		await cleanup();
	};
	try {
		await spawned;
		await client.initialize();
	} catch (error) {
		await close();
		throw error instanceof Error && !/helper/.test(error.message)
			? error
			: new Error(
					`The browser tools did not start${stderr ? `: ${stderr.trim().slice(-200)}` : "."}`,
				);
	}
	return {
		onExit(callback) {
			if (exited) callback();
			else exitCallbacks.push(callback);
		},
		async call(name, args, signal, timeoutMs) {
			if (closed || exited)
				throw new Error("The browser tools stopped. Try again.");
			const result = await client.callTool(name, args, {
				...(signal ? { signal } : {}),
				timeoutMs: timeoutMs ?? 40_000,
			});
			const parts = result.content;
			return {
				text: parts
					.filter((part) => part.type === "text")
					.map((part) => part.text ?? "")
					.join("\n"),
				images: parts
					.filter((part) => part.type === "image" && part.data)
					.map((part) => ({
						data: part.data as string,
						mimeType: part.mimeType ?? "image/png",
					})),
			};
		},
		close,
	};
}
