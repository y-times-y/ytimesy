import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import {
	fixShellPath,
	mergePath,
	shellPathFromOutput,
	windowsGitFolders,
} from "./shell-path.ts";

it("reads the PATH between the markers, ignoring shell noise", () => {
	expect(
		shellPathFromOutput(
			"Welcome!\n__YTIMESY_PATH__/opt/homebrew/bin:/usr/bin__YTIMESY_PATH__",
		),
	).toBe("/opt/homebrew/bin:/usr/bin");
	expect(shellPathFromOutput("no markers")).toBeNull();
});

it("puts the shell's entries first and keeps ours, once each", () => {
	expect(mergePath("/usr/bin:/bin", "/opt/homebrew/bin:/usr/bin", ":")).toBe(
		"/opt/homebrew/bin:/usr/bin:/bin",
	);
	expect(mergePath("/usr/bin", null, ":")).toBe("/usr/bin");
});

it("finds Git for Windows where it installs, even off the PATH", async () => {
	const env = {
		ProgramFiles: "C:\\Program Files",
		LOCALAPPDATA: "C:\\Users\\ada\\AppData\\Local",
	};
	const installed = new Set([
		"C:\\Users\\ada\\AppData\\Local\\Programs\\Git\\cmd\\git.exe",
	]);
	expect(windowsGitFolders(env, (file) => installed.has(file))).toEqual([
		"C:\\Users\\ada\\AppData\\Local\\Programs\\Git\\cmd",
	]);
	expect(windowsGitFolders(env, () => false)).toEqual([]);
	// Nothing to add: the PATH stays as it was.
	const windows: NodeJS.ProcessEnv = {
		Path: "C:\\Windows",
		ProgramFiles: "C:\\none",
		"ProgramFiles(x86)": "C:\\none",
	};
	await fixShellPath(windows, "win32");
	expect(windows.Path).toBe("C:\\Windows");
});

it.skipIf(process.platform === "win32")(
	"asks a slow login shell without holding the app up, and gives up on a stuck one",
	async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-shell-"));
		const shell = path.join(dir, "shell");
		fs.writeFileSync(
			shell,
			'#!/bin/sh\nsleep 0.4\nprintf "%s" "hi __YTIMESY_PATH__/slow/bin:/usr/bin__YTIMESY_PATH__"\n',
			{ mode: 0o755 },
		);
		const env: NodeJS.ProcessEnv = { SHELL: shell, PATH: "/usr/bin:/bin" };
		let ticks = 0;
		const timer = setInterval(() => ticks++, 20);
		await fixShellPath(env, "darwin");
		clearInterval(timer);
		// The main process went on meanwhile: a window can be drawn.
		expect(ticks).toBeGreaterThan(5);
		expect(env.PATH).toBe("/slow/bin:/usr/bin:/bin");
		fs.writeFileSync(shell, "#!/bin/sh\nexec sleep 30\n", { mode: 0o755 });
		const stuck: NodeJS.ProcessEnv = { SHELL: shell, PATH: "/usr/bin" };
		await fixShellPath(stuck, "darwin", 300);
		expect(stuck.PATH).toBe("/usr/bin");
		const missing: NodeJS.ProcessEnv = { SHELL: "/no/shell", PATH: "/usr/bin" };
		await fixShellPath(missing, "darwin");
		expect(missing.PATH).toBe("/usr/bin");
		fs.rmSync(dir, { recursive: true, force: true });
	},
);
