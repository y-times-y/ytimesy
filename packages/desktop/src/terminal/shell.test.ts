import { expect, it } from "vitest";
import { terminalShell } from "./shell.ts";

it("starts the user's own shell as a login shell on a Mac", () => {
	const shell = terminalShell("darwin", { SHELL: "/opt/homebrew/bin/fish" });
	expect(shell.file).toBe("/opt/homebrew/bin/fish");
	expect(shell.args).toEqual(["-l"]);
});

it("falls back to zsh on a Mac, bash on Linux and PowerShell on Windows", () => {
	expect(terminalShell("darwin", {}).file).toBe("/bin/zsh");
	expect(terminalShell("linux", {}).file).toBe("/bin/bash");
	expect(terminalShell("linux", {}).args).toEqual([]);
	expect(terminalShell("win32", {}).file).toBe("powershell.exe");
	expect(terminalShell("win32", { COMSPEC: "C:\\Windows\\cmd.exe" }).file).toBe(
		"C:\\Windows\\cmd.exe",
	);
});

it("opens PowerShell on Windows, not the cmd.exe that COMSPEC always names", () => {
	const env = {
		SystemRoot: "C:\\Windows",
		COMSPEC: "C:\\Windows\\System32\\cmd.exe",
	};
	expect(terminalShell("win32", env, () => true).file).toBe(
		"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
	);
	expect(terminalShell("win32", env, () => false).file).toBe(
		"C:\\Windows\\System32\\cmd.exe",
	);
});

it("ignores a SHELL that is not an absolute path", () => {
	expect(terminalShell("linux", { SHELL: "bash; rm -rf" }).file).toBe(
		"/bin/bash",
	);
});

it("keeps the user's environment, minus the app's own, and says it is a terminal", () => {
	const shell = terminalShell("linux", {
		PATH: "/usr/bin",
		HOME: "/home/a",
		YTIMESY_DEV_SESSION_COOKIE: "secret",
		YTIMESY_LOCAL_FIRST: "1",
		ELECTRON_RUN_AS_NODE: "1",
		ELECTRON_ENABLE_LOGGING: "1",
	});
	expect(shell.env.PATH).toBe("/usr/bin");
	expect(shell.env.HOME).toBe("/home/a");
	expect(shell.env.TERM).toBe("xterm-256color");
	expect(shell.env.COLORTERM).toBe("truecolor");
	expect(
		Object.keys(shell.env).filter((key) => /^(YTIMESY|ELECTRON)_/.test(key)),
	).toEqual([]);
});

it("sets BROWSER to the app's opener, never on Windows", () => {
	const env = { BROWSER: "/usr/bin/firefox" };
	expect(
		terminalShell("darwin", env, () => true, "/app/open-link").env.BROWSER,
	).toBe("/app/open-link");
	expect(terminalShell("darwin", env).env.BROWSER).toBe("/usr/bin/firefox");
	expect(
		terminalShell("win32", {}, () => true, "/app/open-link").env.BROWSER,
	).toBeUndefined();
});
