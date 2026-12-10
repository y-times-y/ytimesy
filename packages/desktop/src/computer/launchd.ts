/**
 * Starts the computer-tools helper app the way macOS wants a program that
 * holds Accessibility and Screen Recording grants to be started: as its own
 * launchd job in the person's GUI session, so the grants belong to the helper
 * (named in System Settings) and not to whatever started it. Its MCP stdin and
 * stdout are two named pipes in a private folder.
 *
 * Nothing here is portable: macOS only, and the real thing is exercised by
 * scripts/ademark/computer-use-proof.ts. The pieces that can be tested alone
 * (the job file, the helper path) are exported separately.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { LineTransport } from "./mcp-client.ts";

const LAUNCHCTL = "/bin/launchctl";
const MKFIFO = "/usr/bin/mkfifo";
/** The helper must answer the handshake within this long, or it did not start in the GUI session. */
const START_TIMEOUT_MS = 15_000;

export const HELPER_APP_NAME = "ytimesy Computer Tools.app";
export const HELPER_EXECUTABLE = "ytimesy-computer-tools";

const xml = (value: string) =>
	value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The launchd job that runs the helper with its stdio on the two pipes. */
export function helperJobPlist(input: {
	readonly label: string;
	readonly executable: string;
	readonly stdin: string;
	readonly stdout: string;
	readonly stderr: string;
}): string {
	const entry = (key: string, value: string) =>
		`<key>${key}</key><string>${xml(value)}</string>`;
	return [
		'<?xml version="1.0" encoding="UTF-8"?>',
		'<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
		'<plist version="1.0"><dict>',
		entry("Label", input.label),
		`<key>ProgramArguments</key><array><string>${xml(input.executable)}</string></array>`,
		"<key>RunAtLoad</key><true/>",
		entry("LimitLoadToSessionType", "Aqua"),
		entry("StandardInPath", input.stdin),
		entry("StandardOutPath", input.stdout),
		entry("StandardErrorPath", input.stderr),
		"<key>ExitTimeOut</key><integer>2</integer>",
		"</dict></plist>",
		"",
	].join("\n");
}

/**
 * Where the helper app is: next to the app's resources when installed, in the
 * package's build folder when running from the sources. Null when it is not
 * part of this build (Windows, Linux, or an unbuilt checkout).
 */
export function helperAppPath(input: {
	readonly platform: NodeJS.Platform;
	readonly resourcesPath: string | undefined;
	readonly packaged: boolean;
	readonly sourceDir: string;
	readonly exists?: (p: string) => boolean;
}): string | null {
	if (input.platform !== "darwin") return null;
	const exists = input.exists ?? fs.existsSync;
	const candidates = input.packaged
		? [path.join(input.resourcesPath ?? "", "computer-tools", HELPER_APP_NAME)]
		: [path.join(input.sourceDir, "computer-tools", "build", HELPER_APP_NAME)];
	return (
		candidates.find((candidate) =>
			exists(path.join(candidate, "Contents", "MacOS", HELPER_EXECUTABLE)),
		) ?? null
	);
}

function run(file: string, args: string[], timeoutMs = 5_000) {
	return new Promise<string>((resolve, reject) => {
		execFile(file, args, { timeout: timeoutMs }, (error, stdout, stderr) => {
			if (error) reject(new Error(`${stderr}`.trim() || error.message));
			else resolve(stdout);
		});
	});
}

export type StartedHelper = {
	readonly transport: LineTransport;
	/** What the helper wrote to its error output so far (for the line that says why it did not start). */
	stderr(): string;
	/** Stops the job and removes the pipes. */
	stop(): Promise<void>;
};

export async function startLaunchdHelper(input: {
	readonly app: string;
	readonly uid?: number;
}): Promise<StartedHelper> {
	const uid = input.uid ?? process.getuid?.() ?? 0;
	const executable = path.join(
		input.app,
		"Contents",
		"MacOS",
		HELPER_EXECUTABLE,
	);
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-computer-"));
	fs.chmodSync(dir, 0o700);
	const stdin = path.join(dir, "input");
	const stdout = path.join(dir, "output");
	const stderr = path.join(dir, "stderr");
	await run(MKFIFO, ["-m", "600", stdin]);
	await run(MKFIFO, ["-m", "600", stdout]);

	const open = (target: string, mode: number) =>
		fs.openSync(target, mode | fs.constants.O_NONBLOCK);
	// Each pipe is held open at both ends for the helper's whole life, so the
	// reads and writes below never wait on a missing other end.
	const inGuard = open(stdin, fs.constants.O_RDONLY);
	const outReadGuard = open(stdout, fs.constants.O_RDONLY);
	const outGuard = open(stdout, fs.constants.O_WRONLY);
	let guards: number[] | null = [inGuard, outReadGuard, outGuard];
	const dropGuards = () => {
		// A last empty line wakes a read that is waiting on the pipe.
		try {
			if (guards) fs.writeSync(outGuard, "\n");
		} catch {
			// The pipe is gone.
		}
		for (const fd of guards ?? []) {
			try {
				fs.closeSync(fd);
			} catch {
				// Already closed.
			}
		}
		guards = null;
	};

	const label = `com.ytimesy.computer-tools.session.${Date.now().toString(36)}${process.pid}`;
	const job = path.join(dir, "job.plist");
	fs.writeFileSync(
		job,
		helperJobPlist({ label, executable, stdin, stdout, stderr }),
		{ mode: 0o600 },
	);

	let booted = false;
	const cleanup = async () => {
		dropGuards();
		if (booted)
			await run(LAUNCHCTL, ["bootout", `gui/${uid}/${label}`], 3_000).catch(
				() => undefined,
			);
		booted = false;
		fs.rmSync(dir, { recursive: true, force: true });
	};

	// Blocking opens, on the threadpool: they return at once because the guards hold the other ends.
	const reader = fs.createReadStream(stdout, { encoding: "utf8" });
	const writer = fs.createWriteStream(stdin, { encoding: "utf8" });
	let lineCallback: (line: string) => void = () => undefined;
	let closeCallback: () => void = () => undefined;
	let buffer = "";
	let answered = false;
	reader.on("data", (chunk) => {
		answered = true;
		buffer += chunk;
		let index = buffer.indexOf("\n");
		while (index >= 0) {
			const line = buffer.slice(0, index);
			buffer = buffer.slice(index + 1);
			if (line.trim()) lineCallback(line);
			index = buffer.indexOf("\n");
		}
	});
	let closed = false;
	const closeAll = () => {
		if (closed) return;
		closed = true;
		reader.destroy();
		writer.destroy();
		void cleanup().finally(() => closeCallback());
	};
	reader.on("error", closeAll);
	writer.on("error", closeAll);
	reader.on("end", closeAll);

	try {
		await run(LAUNCHCTL, ["bootstrap", `gui/${uid}`, job], 5_000);
		booted = true;
	} catch (error) {
		closeAll();
		throw new Error(
			`The computer helper could not start in your session: ${(error as Error).message}`,
		);
	}
	// If the helper never answers the handshake, say why.
	const timer = setTimeout(() => {
		if (answered) return;
		const detail = fs.existsSync(stderr)
			? fs.readFileSync(stderr, "utf8").trim().slice(-300)
			: "";
		closeAll();
		void detail;
	}, START_TIMEOUT_MS);
	timer.unref?.();
	reader.once("data", () => clearTimeout(timer));

	return {
		transport: {
			send: (line) => {
				if (!closed) writer.write(`${line}\n`);
			},
			onLine: (callback) => {
				lineCallback = callback;
			},
			onClose: (callback) => {
				closeCallback = callback;
			},
			close: closeAll,
		},
		stderr: () =>
			fs.existsSync(stderr)
				? fs.readFileSync(stderr, "utf8").trim().slice(-400)
				: "",
		stop: async () => {
			closeAll();
		},
	};
}
