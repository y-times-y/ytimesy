import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	chatFence,
	fenceArguments,
	fenceAvailable,
	fenced,
} from "./local-fence";

describe("fence rules", () => {
	it("never put a folder's name into the rules' text", () => {
		const odd = '/x/a") (allow file-write* (subpath "/';
		const args = fenceArguments({
			worktree: odd,
			gitDirectory: "/x/.git",
			home: "/home",
		});
		expect(args[1]).not.toContain("/x/a");
		expect(args).toContain(`P0=${odd.replace(/\/$/, "")}`);
	});
	it("are offered on macOS only", () => {
		expect(fenceAvailable("win32")).toBe(false);
		expect(fenceAvailable("linux")).toBe(false);
	});
});

// The real fence. Everything lives in a folder made for the test, in the home
// folder: temporary folders are writable inside, so they would prove nothing.
describe.runIf(fenceAvailable())("a fenced command on this Mac", () => {
	let home: string;
	let repo: string;
	let worktree: string;
	beforeAll(() => {
		home = fs.mkdtempSync(path.join(os.homedir(), ".ytimesy-fence-test-"));
		repo = path.join(home, "repo");
		worktree = path.join(home, "chat's tree");
		fs.mkdirSync(repo);
		fs.mkdirSync(path.join(home, ".ssh"));
		fs.writeFileSync(path.join(home, ".ssh", "id"), "key");
		const git = (...args: string[]) =>
			execFileSync("git", args, { cwd: repo, stdio: "ignore" });
		git("init", "-q");
		git("config", "user.email", "t@example.com");
		git("config", "user.name", "t");
		git("commit", "-q", "--allow-empty", "-m", "a");
		git("worktree", "add", "-q", "-b", "chat", worktree);
	});
	afterAll(() => fs.rmSync(home, { recursive: true, force: true }));
	const run = (command: string) => {
		const { file, args } = fenced(chatFence(worktree, { home }), "/bin/bash", [
			"-c",
			command,
		]);
		const result = spawnSync(file, args, {
			cwd: worktree,
			encoding: "utf8",
			timeout: 10_000,
		});
		return { ok: result.status === 0, text: result.stdout + result.stderr };
	};

	it("edits and commits in the chat's worktree", () => {
		const result = run("echo hi > a.txt && git add -A && git commit -qm b");
		expect(result).toEqual({ ok: true, text: "" });
	});
	it("runs Node and a local server", () => {
		expect(
			run(
				`"${process.execPath}" -e 'const s=require("http").createServer((q,r)=>r.end("x")).listen(0,"127.0.0.1",()=>fetch("http://127.0.0.1:"+s.address().port).then(()=>process.exit(0)))'`,
			).ok,
		).toBe(true);
	});
	it.each([
		["the person's own checkout", "echo x > ../repo/x"],
		["the home folder", "echo x > ../x"],
		["a git hook", "echo x > ../repo/.git/hooks/pre-commit"],
		["git's settings", "git config core.fsmonitor /tmp/x"],
		["a key, to read", "cat ../.ssh/id"],
		["a fence of its own", "sandbox-exec -p '(version 1)(allow default)' true"],
		["another app", "osascript -e 'tell application \"Finder\" to get name'"],
		["a child's write outside", "bash -c 'bash -c \"echo x > ../x\"'"],
	])("is refused %s, at once", (_what, command) => {
		const started = Date.now();
		expect(run(command).ok).toBe(false);
		expect(Date.now() - started).toBeLessThan(5_000);
		expect(fs.existsSync(path.join(home, "x"))).toBe(false);
	});
});
