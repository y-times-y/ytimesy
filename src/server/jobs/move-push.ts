import { type ChildProcess, spawn } from "node:child_process";

/** How long a push may say nothing at all before it counts as stuck. */
export const PUSH_QUIET_MS = 120_000;
/** How long the stopped programs get to leave on their own. */
const LEAVE_MS = 2_000;
const KEPT_OUTPUT = 64 * 1024;

/** A push that went quiet (a sign-in question nobody answered, a dead network) and was stopped. */
export class PushStopped extends Error {
	constructor(readonly quietMs: number) {
		const minutes = Math.max(1, Math.round(quietMs / 60_000));
		super(
			`The push was stopped: no progress for ${minutes} ${minutes === 1 ? "minute" : "minutes"}, git may be waiting for a sign-in`,
		);
		this.name = "PushStopped";
	}
}

/**
 * Pushes with the person's own git for as long as it makes progress. Git tells
 * its progress about once a second while bytes move, so a large, slow push
 * goes on; one that says nothing for `quietMs` is stopped with every program
 * it started (the credential helper that asked, ssh, a hook).
 */
export function pushWithProgress(
	cwd: string,
	refs: readonly string[],
	env: NodeJS.ProcessEnv = process.env,
	options: { readonly quietMs?: number } = {},
) {
	const override = Number(env.YTIMESY_PUSH_QUIET_MS);
	const quietMs =
		options.quietMs ??
		(Number.isFinite(override) && override > 0 ? override : PUSH_QUIET_MS);
	return new Promise<void>((resolve, reject) => {
		const child = spawn("git", ["push", "--progress", ...refs], {
			cwd,
			// Nobody can type into this push: git fails instead of asking on a terminal.
			env: { ...env, GIT_TERMINAL_PROMPT: "0" },
			stdio: ["ignore", "pipe", "pipe"],
			// Its own process group, so all of it can be stopped.
			detached: process.platform !== "win32",
			windowsHide: true,
		});
		let output = "";
		let settled = false;
		let quiet: NodeJS.Timeout | undefined;
		const settle = (error?: Error) => {
			if (settled) return;
			settled = true;
			clearTimeout(quiet);
			if (error) reject(error);
			else resolve();
		};
		const heard = () => {
			clearTimeout(quiet);
			if (settled) return;
			quiet = setTimeout(() => {
				settle(new PushStopped(quietMs));
				stopGroup(child, "SIGTERM");
				setTimeout(() => stopGroup(child, "SIGKILL"), LEAVE_MS).unref();
			}, quietMs);
		};
		heard();
		child.stdout.on("data", heard);
		child.stderr.on("data", (data: Buffer) => {
			output = (output + data.toString("utf8")).slice(-KEPT_OUTPUT);
			heard();
		});
		child.on("error", (error) => settle(error));
		child.on("close", (code) =>
			settle(
				code === 0
					? undefined
					: Object.assign(new Error("git push failed"), {
							code,
							stderr: output.replaceAll("\r", "\n"),
						}),
			),
		);
	});
}

/** Signals the push and every program it started. */
function stopGroup(child: ChildProcess, signal: "SIGTERM" | "SIGKILL") {
	if (!child.pid) return;
	try {
		if (process.platform === "win32")
			spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
				stdio: "ignore",
				windowsHide: true,
			}).on("error", () => undefined);
		else process.kill(-child.pid, signal);
	} catch {
		// All of it is already gone.
	}
}
