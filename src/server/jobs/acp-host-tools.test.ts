import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
	acpHostTools,
	shellQuote,
	terminalCommandLine,
} from "./acp-host-tools";

let base: string;
let worktree: string;
beforeEach(() => {
	base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "yt-host-")));
	worktree = path.join(base, "wt");
	fs.mkdirSync(worktree);
	fs.writeFileSync(path.join(worktree, "a.txt"), "one\ntwo\nthree\n");
	fs.writeFileSync(path.join(base, "secret.txt"), "secret");
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

const tools = () =>
	acpHostTools({
		worktree,
		shell: { file: "/bin/sh", args: (c) => ["-c", c], nativePath: (v) => v },
		env: { PATH: process.env.PATH, HOME: base },
		commandTimeoutMs: 5_000,
	});

it("reads a file in the worktree, with a line and limit", async () => {
	const host = tools();
	expect(
		await host.readTextFile({ path: path.join(worktree, "a.txt") }),
	).toEqual({
		content: "one\ntwo\nthree\n",
	});
	expect(await host.readTextFile({ path: "a.txt", line: 2, limit: 1 })).toEqual(
		{ content: "two" },
	);
});

it("refuses files outside the worktree, by absolute path, climbing, or a link", async () => {
	const host = tools();
	fs.symlinkSync(path.join(base, "secret.txt"), path.join(worktree, "link"));
	for (const file of [
		path.join(base, "secret.txt"),
		"../secret.txt",
		"/etc/hosts",
		"link",
	]) {
		await expect(host.readTextFile({ path: file })).rejects.toMatchObject({
			code: -32602,
		});
		await expect(
			host.writeTextFile({ path: file, content: "x" }),
		).rejects.toMatchObject({ code: -32602 });
	}
	expect(fs.readFileSync(path.join(base, "secret.txt"), "utf8")).toBe("secret");
});

it("writes inside the worktree, creating folders, and says when a file is missing", async () => {
	const host = tools();
	await host.writeTextFile({ path: "deep/er/new.txt", content: "hello" });
	expect(fs.readFileSync(path.join(worktree, "deep/er/new.txt"), "utf8")).toBe(
		"hello",
	);
	await expect(
		host.readTextFile({ path: "missing.txt" }),
	).rejects.toMatchObject({
		code: -32002,
	});
});

it("a terminal runs in the worktree, returns its output and exit, and refuses a folder outside", async () => {
	const host = tools();
	const terminal = host.terminal as NonNullable<typeof host.terminal>;
	const { terminalId } = await terminal.create({
		command: "sh",
		args: ["-c", "pwd; echo err >&2; exit 4"],
	});
	expect(await terminal.waitForExit({ terminalId })).toEqual({
		exitCode: 4,
		signal: null,
	});
	const output = (await terminal.output({ terminalId })) as {
		output: string;
		exitStatus: unknown;
	};
	expect(fs.realpathSync(output.output.split("\n")[0] as string)).toBe(
		worktree,
	);
	expect(output.output).toContain("err");
	await terminal.release({ terminalId });
	await expect(terminal.output({ terminalId })).rejects.toMatchObject({
		code: -32002,
	});
	await expect(
		terminal.create({ command: "ls", cwd: base }),
	).rejects.toMatchObject({ code: -32602 });
});

it("kill ends a running command", async () => {
	const host = tools();
	const terminal = host.terminal as NonNullable<typeof host.terminal>;
	const { terminalId } = await terminal.create({ command: "sleep 30" });
	const started = Date.now();
	await terminal.kill({ terminalId });
	const exit = (await terminal.waitForExit({ terminalId })) as {
		exitCode: number | null;
		signal: string | null;
	};
	expect(Date.now() - started).toBeLessThan(4_000);
	expect(exit.exitCode).toBeNull();
	expect(exit.signal).not.toBeNull();
	host.dispose();
});

it("quotes arguments for the shell: a program with arguments is never reinterpreted", () => {
	expect(shellQuote("it's")).toBe(`'it'\\''s'`);
	expect(terminalCommandLine("echo", ["a b", "$(id)", "x;y"])).toBe(
		`'echo' 'a b' '$(id)' 'x;y'`,
	);
	// No arguments: the text is the shell's own command line, as an agent's execute call is.
	expect(terminalCommandLine("ls -la | head")).toBe("ls -la | head");
});
