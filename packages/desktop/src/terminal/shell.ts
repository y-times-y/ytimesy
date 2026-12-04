/** The shell a chat's terminal runs, and the environment it gets. */
import path from "node:path";

export type TerminalShell = {
	file: string;
	args: string[];
	env: Record<string, string>;
};

/**
 * The user's own shell (their dotfiles, their prompt), as a login shell on a
 * Mac like Terminal.app does. Never taken from anything but this computer's
 * environment; a value that is not an absolute path is ignored.
 */
export function terminalShell(
	platform: NodeJS.Platform,
	env: NodeJS.ProcessEnv,
): TerminalShell {
	const absolute = (value: string | undefined) =>
		value && (path.posix.isAbsolute(value) || path.win32.isAbsolute(value))
			? value
			: undefined;
	let file: string;
	let args: string[] = [];
	if (platform === "win32") {
		file = absolute(env.COMSPEC) ?? "powershell.exe";
	} else {
		file =
			absolute(env.SHELL) ?? (platform === "darwin" ? "/bin/zsh" : "/bin/bash");
		if (platform === "darwin") args = ["-l"];
	}
	const clean: Record<string, string> = {};
	for (const [key, value] of Object.entries(env)) {
		// The app's own settings (a dev session cookie, a flag) are not the user's shell's business.
		if (value === undefined || /^(YTIMESY|ELECTRON)_/.test(key)) continue;
		clean[key] = value;
	}
	clean.TERM = "xterm-256color";
	clean.COLORTERM = "truecolor";
	return { file, args, env: clean };
}
