/** The shell a chat's terminal runs, and the environment it gets. */
import fs from "node:fs";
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
	exists: (file: string) => boolean = fs.existsSync,
	/** A program that opens an address in the browser through the app (open-handoff.ts); set as $BROWSER. */
	browser?: string,
): TerminalShell {
	const absolute = (value: string | undefined) =>
		value && (path.posix.isAbsolute(value) || path.win32.isAbsolute(value))
			? value
			: undefined;
	let file: string;
	let args: string[] = [];
	if (platform === "win32") {
		// COMSPEC is cmd.exe on every Windows computer, so honouring it alone
		// would always open cmd: PowerShell (always installed) comes first.
		const powershell = env.SystemRoot
			? path.win32.join(
					env.SystemRoot,
					"System32",
					"WindowsPowerShell",
					"v1.0",
					"powershell.exe",
				)
			: undefined;
		file =
			powershell && exists(powershell)
				? powershell
				: (absolute(env.COMSPEC) ?? "powershell.exe");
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
	if (browser && platform !== "win32") clean.BROWSER = browser;
	return { file, args, env: clean };
}
