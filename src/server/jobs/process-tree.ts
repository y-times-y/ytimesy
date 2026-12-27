import { execFileSync, spawn } from "node:child_process";

/**
 * Ends a process and everything it started. Off Windows it must have been
 * started `detached` (its own process group); throws when that group is gone.
 */
export function endProcessTree(
	pid: number,
	signal: "SIGTERM" | "SIGKILL" = "SIGTERM",
) {
	if (process.platform !== "win32") {
		process.kill(-pid, signal);
		return;
	}
	// Windows has no signals: a program there is only ever ended by force.
	spawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
		stdio: "ignore",
		windowsHide: true,
	}).on("error", () => undefined);
}

/** The command line a running process was started with; null when it cannot be told. */
export function processCommandLine(pid: number): string | null {
	const [program, args] =
		process.platform === "win32"
			? [
					"powershell.exe",
					[
						"-NoProfile",
						"-NonInteractive",
						"-Command",
						`(Get-CimInstance Win32_Process -Filter 'ProcessId=${Number(pid)}').CommandLine`,
					],
				]
			: ["ps", ["-ww", "-o", "command=", "-p", String(pid)]];
	try {
		return (
			execFileSync(program as string, args as string[], {
				encoding: "utf8",
				timeout: 10_000,
				windowsHide: true,
				stdio: ["ignore", "pipe", "ignore"],
			}).trim() || null
		);
	} catch {
		return null;
	}
}
