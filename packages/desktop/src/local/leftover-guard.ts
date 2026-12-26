import { type ChildProcess, spawn } from "node:child_process";

/**
 * Ends the Claude Code processes of this app, and the commands they left
 * running, when the app is gone without having done it (a crash, a force
 * quit). A CLI does not end by itself then: with its output closed it goes on
 * for as long as its commands do, and the next launch, which tidies up too,
 * may be days away.
 *
 * One small shell waits on a pipe only this app holds. Each line is the whole
 * list of process groups; the pipe's end, which the system makes whatever
 * ended the app, is what it acts on. SIGTERM, not SIGKILL: the CLI then ends
 * its own commands, which live in groups of their own. (`-s TERM --`: the
 * `-TERM --` form is an error in dash, the /bin/sh of many Linux systems.)
 */
const SCRIPT = `trap '' HUP INT
groups=
while IFS= read -r line; do groups=$line; done
for group in $groups; do kill -s TERM -- "-$group" 2>/dev/null; done`;

export function createLeftoverGuard(
	options: {
		readonly platform?: NodeJS.Platform;
		readonly shell?: string;
	} = {},
) {
	let guard: ChildProcess | null = null;
	const start = () => {
		// Its own group: what ends the app's does not end it.
		const child = spawn(options.shell ?? "/bin/sh", ["-c", SCRIPT], {
			detached: true,
			stdio: ["pipe", "ignore", "ignore"],
		});
		const gone = () => {
			if (guard === child) guard = null;
		};
		child.once("error", gone);
		child.once("exit", gone);
		child.stdin?.on("error", gone);
		// It never keeps the app open.
		child.unref();
		(child.stdin as unknown as { unref?: () => void } | null)?.unref?.();
		return child;
	};
	return {
		/** The CLIs that are to end with the app, all of them each time. */
		watch(pids: readonly number[]) {
			// (Windows has no process groups or shell: the next launch tidies up there.)
			if ((options.platform ?? process.platform) === "win32") return;
			const groups = pids.filter((pid) => Number.isInteger(pid) && pid > 1);
			if (!guard && !groups.length) return;
			guard ??= start();
			guard.stdin?.write(`${groups.join(" ")}\n`);
		},
	};
}
