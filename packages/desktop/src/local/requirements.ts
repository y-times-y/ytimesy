/**
 * Looks for what local chats need on this computer, the way the runner will
 * run it (the same PATH, fixed at start by shell-path.ts), so the settings
 * can say "Git not found" with an install link instead of a chat failing.
 */
import { execFile } from "node:child_process";

/** `git version 2.47.1` → `2.47.1`; null when git is not there or fails. */
export function gitVersion(
	env: NodeJS.ProcessEnv = process.env,
	run: typeof execFile = execFile,
): Promise<string | null> {
	return new Promise((resolve) => {
		try {
			run(
				"git",
				["--version"],
				{ env, timeout: 10_000, windowsHide: true },
				(error, stdout) => {
					if (error) return resolve(null);
					const text = String(stdout).trim();
					resolve(text.replace(/^git version\s*/i, "").slice(0, 60) || "git");
				},
			);
		} catch {
			resolve(null);
		}
	});
}
