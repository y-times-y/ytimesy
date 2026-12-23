import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { PushStopped, pushWithProgress } from "./move-push";

let base: string;
let folder: string;
let env: NodeJS.ProcessEnv;
let server: http.Server | undefined;
const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();

beforeEach(() => {
	base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "yt-push-")));
	fs.writeFileSync(path.join(base, "gitconfig"), "");
	env = {
		...process.env,
		HOME: base,
		GIT_CONFIG_GLOBAL: path.join(base, "gitconfig"),
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_AUTHOR_NAME: "Ada",
		GIT_AUTHOR_EMAIL: "ada@example.com",
		GIT_COMMITTER_NAME: "Ada",
		GIT_COMMITTER_EMAIL: "ada@example.com",
	};
	folder = path.join(base, "app");
	fs.mkdirSync(folder);
	git(folder, "init", "--quiet", "-b", "main");
	git(folder, "commit", "--quiet", "--allow-empty", "-m", "first");
	fs.mkdirSync(path.join(base, "remote.git"));
	git(path.join(base, "remote.git"), "init", "--quiet", "--bare");
});
afterEach(() => {
	server?.closeAllConnections();
	server?.close();
	server = undefined;
	fs.rmSync(base, { recursive: true, force: true });
});

const alive = (pid: number) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};
const hook = (script: string) =>
	fs.writeFileSync(
		path.join(folder, ".git/hooks/pre-push"),
		`#!/bin/sh\n${script}\n`,
		{ mode: 0o755 },
	);

it("a sign-in question nobody answers stops the push, and everything it started", async () => {
	server = http.createServer((_request, response) => {
		response.writeHead(401, { "WWW-Authenticate": 'Basic realm="git"' });
		response.end();
	});
	await new Promise<void>((ready) => server?.listen(0, "127.0.0.1", ready));
	const { port } = server.address() as AddressInfo;
	const pidFile = path.join(base, "helper.pid");
	const helper = path.join(base, "helper.sh");
	fs.writeFileSync(
		helper,
		`#!/bin/sh\necho $$ > '${pidFile}'\nexec sleep 60\n`,
		{ mode: 0o755 },
	);
	git(folder, "config", "credential.helper", `!'${helper}'`);
	const started = Date.now();
	const failure = await pushWithProgress(
		folder,
		[`http://127.0.0.1:${port}/app.git`, "main:main"],
		env,
		{ quietMs: 1_500 },
	).catch((error) => error);
	expect(failure).toBeInstanceOf(PushStopped);
	expect(Date.now() - started).toBeLessThan(10_000);
	const pid = Number(fs.readFileSync(pidFile, "utf8"));
	expect(pid).toBeGreaterThan(0);
	await expect.poll(() => alive(pid), { timeout: 4_000 }).toBe(false);
});

it("a push that goes on for longer than the limit, and says so, is not stopped", async () => {
	hook("for i in 1 2 3 4 5 6 7 8; do echo step $i >&2; sleep 0.4; done");
	const started = Date.now();
	await pushWithProgress(
		folder,
		[path.join(base, "remote.git"), "main:main"],
		env,
		{ quietMs: 1_500 },
	);
	expect(Date.now() - started).toBeGreaterThan(2_500);
	expect(git(path.join(base, "remote.git"), "rev-parse", "main")).toBe(
		git(folder, "rev-parse", "HEAD"),
	);
});

it("one large file going up slowly is not stopped", async () => {
	fs.writeFileSync(path.join(folder, "big.bin"), randomBytes(16 * 1024 * 1024));
	git(folder, "add", ".");
	git(folder, "commit", "--quiet", "-m", "big");
	// The other end takes about 3 MB a second.
	const slow = path.join(base, "slow.mjs");
	fs.writeFileSync(
		slow,
		`import { spawn } from "node:child_process";
const end = spawn("git", ["receive-pack", process.argv[2]], { stdio: ["pipe", "inherit", "inherit"] });
end.on("close", (code) => process.exit(code ?? 1));
for await (const chunk of process.stdin) {
	await new Promise((next) => setTimeout(next, chunk.length / 3000));
	end.stdin.write(chunk);
}
end.stdin.end();
`,
	);
	const ssh = path.join(base, "ssh.sh");
	fs.writeFileSync(
		ssh,
		`#!/bin/sh\nexec '${process.execPath}' '${slow}' '${path.join(base, "remote.git")}'\n`,
		{ mode: 0o755 },
	);
	const started = Date.now();
	await pushWithProgress(
		folder,
		["ssh://nowhere/app.git", "main:main"],
		{ ...env, GIT_SSH: ssh, GIT_SSH_VARIANT: "simple" },
		{ quietMs: 2_000 },
	);
	expect(Date.now() - started).toBeGreaterThan(4_000);
	expect(git(path.join(base, "remote.git"), "rev-parse", "main")).toBe(
		git(folder, "rev-parse", "HEAD"),
	);
}, 30_000);

it("a push git refuses fails with git's own last line, not as a stopped one", async () => {
	const failure = await pushWithProgress(
		folder,
		[path.join(base, "nowhere.git"), "main:main"],
		env,
	).catch((error) => error);
	expect(failure).toBeInstanceOf(Error);
	expect(failure).not.toBeInstanceOf(PushStopped);
	expect(failure.stderr).toContain("nowhere.git");
	expect(failure.stderr).not.toContain("\r");
});
