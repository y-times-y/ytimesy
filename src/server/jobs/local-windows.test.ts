import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { WorkspaceId } from "#/domain/ids";
import { posixShellQuoted as quote } from "#/domain/posix-command";
import type { AgentToolWorkspace } from "../services/agent-tool-workspace";
import {
	commandScopeRoot,
	scopedShellCommand,
	stopApiCommand,
} from "../services/api-command-scope";
import { WRITE_SCRIPT } from "../services/lean-scripts";
import {
	type LocalShell,
	localCommandEnvironment,
	localShell,
	localWorkspaceMachines,
	runLocalCommand,
} from "./local-workspace-machines";

/**
 * Local chats on Windows (docs/local-execution.md, "Windows"): the agent's
 * commands run in Git Bash, and ytimesy's own scripts in the user's Python
 * behind its launcher (local-windows-python.ts). Runs on Windows only.
 */
describe.skipIf(process.platform !== "win32")("local chats on Windows", () => {
	let home: string;
	let project: string;
	let shell: LocalShell;
	let env: NodeJS.ProcessEnv;
	beforeAll(async () => {
		// A space and an apostrophe, as a person's name has.
		home = path.join(
			fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "yt-win-"))),
			"Ada O'Neil",
		);
		project = path.join(home, "code", "my app");
		fs.mkdirSync(project, { recursive: true });
		const found = localShell();
		if (!found) throw new Error("Git for Windows' bash was not found.");
		shell = found;
		env = await localCommandEnvironment({
			shell,
			env: { ...process.env, HOME: home, USERPROFILE: home },
		});
	}, 60_000);
	afterAll(() => {
		if (home)
			fs.rmSync(path.dirname(home), {
				recursive: true,
				force: true,
				maxRetries: 5,
				retryDelay: 200,
			});
	});
	const run = (command: string, timeoutMs = 60_000, cwd = project) =>
		runLocalCommand(shell, command, { timeoutMs, env, cwd });
	const scoped = (command: string, seconds = 30, ids: Partial<Ids> = {}) =>
		scopedShellCommand({
			turnId: ids.turnId ?? randomUUID(),
			commandId: ids.commandId ?? randomUUID(),
			cwd: project,
			command,
			seconds,
		});
	type Ids = { turnId: string; commandId: string };
	const until = async (what: string, ready: () => boolean) => {
		for (let tries = 0; tries < 100; tries++) {
			if (ready()) return;
			await new Promise((done) => setTimeout(done, 100));
		}
		throw new Error(`Timed out: ${what}`);
	};
	const ended = (pid: number) => {
		try {
			process.kill(pid, 0);
			return false;
		} catch {
			return true;
		}
	};
	/** Starts a sleeping grandchild and writes the Windows process ids of both. */
	const family = (file: string) =>
		`node -e "const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)']);require('fs').writeFileSync('${file}',process.pid+' '+c.pid);setInterval(()=>{},1000)"`;
	const pids = (file: string) =>
		fs.readFileSync(path.join(project, file), "utf8").split(" ").map(Number);

	it("runs the agent's command in Git Bash, in the chat's folder, with its exit code", async () => {
		const done = await run(
			scoped(`echo "it's $((1+1)) * done" > 'a b.txt'; pwd; exit 7`),
		);
		expect(done.stderr).toBe("");
		expect(done.exitCode).toBe(7);
		expect(done.stdout.trim()).toMatch(/^\/.*\/my app$/);
		expect(fs.readFileSync(path.join(project, "a b.txt"), "utf8")).toBe(
			"it's 2 * done\n",
		);
	}, 60_000);

	it("runs a command longer than a Windows command line", async () => {
		const text = "x".repeat(45_000);
		const done = await run(scoped(`cat > long.txt <<'END'\n${text}\nEND`));
		expect(done.exitCode, done.stderr).toBe(0);
		expect(fs.readFileSync(path.join(project, "long.txt"), "utf8")).toBe(
			`${text}\n`,
		);
	}, 60_000);

	it("gives the agent the user's own Python, not ytimesy's launcher", async () => {
		const done = await run(
			scoped(`python3 -c "import os, sys; print(hasattr(os, 'killpg'))"`),
		);
		expect(done.stdout.trim()).toBe("False");
	}, 60_000);

	it("ends everything a command started when its time is up", async () => {
		const done = await run(scoped(family("late.txt"), 4));
		expect(done.exitCode).toBe(124);
		const started = pids("late.txt");
		expect(started).toHaveLength(2);
		await until("both ended", () => started.every(ended));
	}, 60_000);

	it("stops one command, and everything it started, from outside", async () => {
		const ids = { turnId: randomUUID(), commandId: randomUUID() };
		const running = run(scoped(family("stop.txt"), 60, ids));
		await until(
			"started",
			() =>
				fs.existsSync(path.join(project, "stop.txt")) &&
				pids("stop.txt").length === 2,
		);
		const started = pids("stop.txt");
		expect(started.some(ended)).toBe(false);
		await stopApiCommand(
			{
				machines: { exec: (_vm: WorkspaceId, command: string) => run(command) },
			} as unknown as AgentToolWorkspace,
			ids.turnId,
			ids.commandId,
		);
		expect((await running).exitCode).toBe(143);
		await until("both ended", () => started.every(ended));
		expect(
			fs.existsSync(
				path.join(
					shell.nativePath(commandScopeRoot(ids.turnId)),
					`${ids.commandId}.json`,
				),
			),
		).toBe(false);
	}, 60_000);

	it("keeps a session running after the call that started it, fed and stopped", async () => {
		const tmux = "tmux -L ytimesy-api";
		const started = await run(
			`${tmux} new-session -d -s win1 bash -c 'read line; echo "$line" > said.txt; sleep 60'`,
		);
		expect(started.exitCode, started.stderr).toBe(0);
		expect((await run(`${tmux} has-session -t win1`)).exitCode).toBe(0);
		await run(`${tmux} send-keys -t win1 -l -- 'hello windows'`);
		await run(`${tmux} send-keys -t win1 Enter`);
		const said = path.join(project, "said.txt");
		await until(
			"the line arrived",
			() => fs.existsSync(said) && fs.readFileSync(said, "utf8") !== "",
		);
		expect(fs.readFileSync(said, "utf8")).toBe("hello windows\n");
		expect((await run(`${tmux} kill-session -t win1`)).exitCode).toBe(0);
		expect((await run(`${tmux} has-session -t win1`)).exitCode).toBe(1);
	}, 60_000);

	it("writes a file exactly as it was given", async () => {
		const machines = localWorkspaceMachines({
			shell,
			env: { ...process.env, HOME: home, USERPROFILE: home },
		});
		const payload = `/tmp/ytimesy-lean-write-${randomUUID()}.json`;
		const vm = "local" as WorkspaceId;
		await machines.writeTextFile(
			vm,
			payload,
			JSON.stringify({
				cwd: project,
				roots: [project],
				path: "src/é.txt",
				content: "one\ntwo\n",
			}),
		);
		const done = await machines.exec(
			vm,
			`python3 -c ${quote(WRITE_SCRIPT)} ${quote(payload)}`,
		);
		expect(done.exitCode, done.stderr).toBe(0);
		expect(JSON.parse(done.stdout)).toMatchObject({ created: true, lines: 2 });
		expect(fs.readFileSync(path.join(project, "src", "é.txt"), "utf8")).toBe(
			"one\ntwo\n",
		);
	}, 60_000);

	it("runs the repository's own git hook when the agent commits", async () => {
		const repository = path.join(home, "code", "hooked");
		fs.mkdirSync(repository);
		const git = (...args: string[]) =>
			execFileSync("git", args, { cwd: repository, encoding: "utf8" });
		git("init", "--quiet");
		git("config", "user.name", "Ada");
		git("config", "user.email", "ada@example.com");
		const hook = path.join(repository, ".git", "hooks", "pre-commit");
		fs.writeFileSync(
			hook,
			"#!/bin/sh\necho ran >> hook.txt\n[ ! -f refuse ]\n",
		);
		const commit = `cd ${quote(repository.replaceAll("\\", "/"))} && git commit --quiet --allow-empty -m x`;
		const allowed = await run(scoped(commit));
		expect(allowed.exitCode, allowed.stderr).toBe(0);
		expect(fs.readFileSync(path.join(repository, "hook.txt"), "utf8")).toBe(
			"ran\n",
		);
		fs.writeFileSync(path.join(repository, "refuse"), "");
		expect((await run(scoped(commit))).exitCode).not.toBe(0);
		expect(git("rev-list", "--count", "HEAD").trim()).toBe("1");
	}, 60_000);
});
