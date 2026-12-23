/**
 * An app opened from the Dock, Finder or a Linux launcher gets a minimal PATH
 * (/usr/bin:/bin…), not the one the user's terminal has, so `git` from
 * Homebrew and the GitHub CLI (`gh`) are not found. The hand-off pushes with
 * the user's own `git` and `gh`, so the app asks the user's login shell for
 * its PATH once at start. Windows apps already get the user's PATH, but a
 * Git for Windows installed without "add to PATH" (or just now, before the
 * PATH reached running apps) is found in its usual folders instead.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const MARK = "__YTIMESY_PATH__";

export function shellPathFromOutput(output: string) {
	const start = output.indexOf(MARK);
	const end = output.indexOf(MARK, start + MARK.length);
	if (start < 0 || end < 0) return null;
	const value = output.slice(start + MARK.length, end).trim();
	return value || null;
}

/** The shell's entries first, then any of ours it lacks; no duplicates. */
export function mergePath(
	current: string | undefined,
	fromShell: string | null,
	delimiter = path.delimiter,
) {
	const entries = [
		...(fromShell ?? "").split(delimiter),
		...(current ?? "").split(delimiter),
	].filter(Boolean);
	return [...new Set(entries)].join(delimiter);
}

/** Git for Windows' `cmd` folders that exist here (git.exe without its bash). */
export function windowsGitFolders(
	env: NodeJS.ProcessEnv,
	exists: (file: string) => boolean = fs.existsSync,
) {
	const join = path.win32.join;
	return [
		join(env.ProgramFiles ?? "C:\\Program Files", "Git", "cmd"),
		join(env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Git", "cmd"),
		...(env.LOCALAPPDATA
			? [join(env.LOCALAPPDATA, "Programs", "Git", "cmd")]
			: []),
	].filter((folder) => exists(join(folder, "git.exe")));
}

/**
 * Not synchronous: a slow shell profile (seconds, with some version managers)
 * would hold back the app's first window.
 */
export async function fixShellPath(
	env: NodeJS.ProcessEnv = process.env,
	platform: NodeJS.Platform = process.platform,
	timeout = 5_000,
): Promise<void> {
	if (platform === "win32") {
		// Windows names it Path; Node reads either spelling.
		const key =
			Object.keys(env).find((name) => name.toUpperCase() === "PATH") ?? "Path";
		env[key] = mergePath(
			env[key],
			windowsGitFolders(env).join(";") || null,
			";",
		);
		return;
	}
	const shell = env.SHELL || (platform === "darwin" ? "/bin/zsh" : "/bin/bash");
	const output = await new Promise<string>((resolve) => {
		try {
			const child = execFile(
				shell,
				["-ilc", `printf '%s%s%s' '${MARK}' "$PATH" '${MARK}'`],
				{
					encoding: "utf8",
					timeout,
					killSignal: "SIGKILL",
					env: { ...env, DISABLE_AUTO_UPDATE: "true" },
				},
				(_error, stdout) => resolve(stdout ?? ""),
			);
			// Nothing to read: a profile that asks a question gets no answer.
			child.stdin?.end();
		} catch {
			resolve("");
		}
	});
	// Without an answer: the PATH the app was given; the hand-off names what is missing.
	env.PATH = mergePath(env.PATH, shellPathFromOutput(output));
}
