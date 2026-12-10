import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	localCommandEnvironment,
	localShell,
	runLocalCommand,
} from "./local-workspace-machines";

/**
 * Local chats on Windows (docs/local-execution.md, "Windows"): the agent's
 * commands run in Git Bash, with the user's Python behind `python3` and
 * ytimesy's tmux stand-in. Runs on Windows only (the desktop workflow's
 * Windows job); elsewhere it is skipped.
 */
const onWindows = process.platform === "win32";
let home: string;
afterEach(() => {
	if (home) fs.rmSync(home, { recursive: true, force: true });
});

describe.skipIf(!onWindows)("local chats on Windows (Git Bash)", () => {
	it("runs the agent's commands in Git Bash, with python3 and the tmux stand-in", async () => {
		home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "yt-win-")));
		const shell = localShell();
		expect(shell, "Git for Windows' bash").not.toBeNull();
		if (!shell) return;
		const env = await localCommandEnvironment({
			shell,
			env: { ...process.env, HOME: home, USERPROFILE: home },
			shimDirectory: path.join(home, "bin"),
		});
		expect(env.YTIMESY_TMUX_PY).toBe(path.join(home, "bin", "tmux"));
		const run = (command: string) =>
			runLocalCommand(shell, command, { timeoutMs: 60_000, env });

		// python3 is the user's Python.
		const python = await run(
			'python3 -c "import sys; print(sys.version_info[0])"',
		);
		expect(python.exitCode, python.stderr).toBe(0);
		expect(python.stdout.trim()).toBe("3");

		// A session: started detached, alive, fed input, stopped.
		const out = path.join(home, "out.txt").replace(/\\/g, "/");
		const started = await run(
			`tmux -L ytimesy-api new-session -d -s win1 bash -c 'read line; echo "$line" > "${out}"; sleep 60'`,
		);
		expect(started.exitCode, started.stderr).toBe(0);
		expect(
			(await run("tmux -L ytimesy-api has-session -t win1")).exitCode,
		).toBe(0);
		await run("tmux -L ytimesy-api send-keys -t win1 -l -- 'hello windows'");
		await run("tmux -L ytimesy-api send-keys -t win1 Enter");
		let written = "";
		for (let tries = 0; tries < 50 && !written; tries++) {
			written = fs.existsSync(out) ? fs.readFileSync(out, "utf8") : "";
			if (!written) await new Promise((done) => setTimeout(done, 200));
		}
		expect(written.trim()).toBe("hello windows");
		expect(
			(await run("tmux -L ytimesy-api kill-session -t win1")).exitCode,
		).toBe(0);
		expect(
			(await run("tmux -L ytimesy-api has-session -t win1")).exitCode,
		).toBe(1);

		// The runner's own Python helpers reach the stand-in the same way.
		const asked = await run(
			`python3 -c "import os, subprocess, sys; TMUX = [sys.executable, os.environ['YTIMESY_TMUX_PY']]; print(subprocess.run(TMUX + ['-L', 'ytimesy-api', 'has-session', '-t', 'win1']).returncode)"`,
		);
		expect(asked.stdout.trim()).toBe("1");
	}, 120_000);
});
