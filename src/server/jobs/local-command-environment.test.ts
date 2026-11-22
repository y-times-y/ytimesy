import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import {
	localCommandEnvironment,
	localShell,
} from "./local-workspace-machines";

let home: string;
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

it("gives the agent's commands ytimesy's own tmux server, never another of the same name", async () => {
	home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "yt-home-")));
	const shell = localShell();
	if (!shell) return;
	const env = await localCommandEnvironment({
		shell,
		env: {
			...process.env,
			HOME: home,
			// Started from inside the user's own tmux session.
			TMUX: "/tmp/tmux-1000/default,1234,0",
			TMUX_TMPDIR: "/tmp",
		},
		shimDirectory: path.join(home, "bin"),
	});
	const folder = path.join(home, ".ytimesy", "tmux-server");
	expect(env.TMUX_TMPDIR).toBe(folder);
	expect(env.TMUX).toBeUndefined();
	// Windows has no POSIX permission bits.
	if (process.platform !== "win32")
		expect(fs.statSync(folder).mode & 0o777).toBe(0o700);
});

it("puts ytimesy's folder first on PATH, keeping Windows' own name for it", async () => {
	const { prependPath } = await import("./local-workspace-machines");
	const windows: NodeJS.ProcessEnv = { Path: "C:\\Windows;C:\\Git\\usr\\bin" };
	prependPath(windows, "C:\\Users\\ada\\.ytimesy\\bin", true);
	expect(windows).toEqual({
		Path: "C:\\Users\\ada\\.ytimesy\\bin;C:\\Windows;C:\\Git\\usr\\bin",
	});
	const posix: NodeJS.ProcessEnv = { PATH: "/usr/bin" };
	prependPath(posix, "/home/ada/.ytimesy/bin", false);
	expect(posix.PATH).toBe("/home/ada/.ytimesy/bin:/usr/bin");
});
