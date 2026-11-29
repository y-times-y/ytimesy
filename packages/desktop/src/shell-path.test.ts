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

it("finds Git for Windows where it installs, even off the PATH", () => {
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
	const windows: NodeJS.ProcessEnv = { Path: "C:\\Windows" };
	fixShellPath(windows, "win32");
	expect(windows.Path).toBe("C:\\Windows");
});
