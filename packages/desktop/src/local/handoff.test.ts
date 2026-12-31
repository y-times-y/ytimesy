/**
 * The desktop's local side end to end against the CLI's stand-in server:
 * real Git repositories with bare remotes, real Claude Code session files,
 * the app's own request schemas and plan. The session is picked from the
 * list, not found from the folder, so an older session continues as well.
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { HandoffChoices } from "../../../../src/domain/desktop-bridge.ts";
import { initialChoices } from "../../../../src/domain/desktop-handoff.ts";
import {
	claudeFile,
	writeJsonl,
} from "../../../../src/local-sessions/test-fixtures.ts";
import {
	type FakeServer,
	startFakeServer,
} from "../../../ytimesy-cli/src/test-server.ts";
import {
	continueArguments,
	type LocalContext,
	listLocalSessions,
	runHandoff,
} from "./handoff.ts";

const CODE = "YTM-ABCD-EFGH-JKLM";
const READER_ENV = [
	"CODEX_HOME",
	"XDG_CONFIG_HOME",
	"CURSOR_CONFIG_DIR",
	"GEMINI_CLI_HOME",
	"APPDATA",
];
const FAKE_GH = `#!/bin/sh
case "$1" in
  --version) echo "gh version 2.99.0"; exit 0 ;;
  auth) exit 0 ;;
  api)
    for arg in "$@"; do case "$arg" in name=*) name="\${arg#name=}" ;; esac; done
    echo "$*" >> "$FAKE_GH_LOG"
    printf '{"full_name":"acme/%s","default_branch":"main","clone_url":"https://github.com/acme/%s.git","ssh_url":"git@github.com:acme/%s.git"}' "$name" "$name" "$name"
    exit 0 ;;
esac
exit 1
`;

let base: string;
let home: string;
let repo: string;
let scratch: string;
let remotes: { app: string; scratch: string };
let env: Record<string, string | undefined>;
let server: FakeServer;
let savedEnv: Record<string, string | undefined>;
const projectId = randomUUID();

function git(cwd: string, ...args: string[]) {
	return execFileSync("git", args, {
		cwd,
		env,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	}).trim();
}

function write(root: string, name: string, content: string) {
	fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
	fs.writeFileSync(path.join(root, name), content);
}

function claudeSession(cwd: string, id: string, prompt: string) {
	const envelope = (extra: object) => ({
		cwd,
		sessionId: id,
		version: "2.1.296",
		gitBranch: "main",
		isSidechain: false,
		userType: "external",
		entrypoint: "cli",
		...extra,
	});
	writeJsonl(claudeFile(home, cwd, id), [
		envelope({
			type: "user",
			uuid: `${id}-u1`,
			message: { role: "user", content: prompt },
			origin: { kind: "human" },
			promptSource: "typed",
			timestamp: "2026-10-30T10:00:00.000Z",
		}),
		envelope({
			type: "assistant",
			uuid: `${id}-a1`,
			message: {
				id: `${id}-m1`,
				model: "claude-test-1",
				role: "assistant",
				content: [{ type: "text", text: "Working on it." }],
			},
			timestamp: "2026-10-30T10:00:05.000Z",
		}),
	]);
}

function context(): LocalContext {
	return { home, env, api: server.url, version: "0.0.0-test" };
}

const appSession = { tool: "claude", id: "app-session" };
const scratchSession = { tool: "claude", id: "scratch-session" };

function request(
	session: { tool: string; id: string },
	choices: HandoffChoices = initialChoices(),
) {
	return { code: CODE, session, choices };
}

beforeEach(async () => {
	savedEnv = Object.fromEntries(
		READER_ENV.map((key) => [key, process.env[key]]),
	);
	for (const key of READER_ENV) delete process.env[key];
	base = fs.realpathSync.native(
		fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-desktop-")),
	);
	home = path.join(base, "home");
	repo = path.join(home, "code", "app");
	scratch = path.join(home, "code", "scratch");
	remotes = {
		app: path.join(base, "remotes", "app.git"),
		scratch: path.join(base, "remotes", "scratch.git"),
	};
	fs.mkdirSync(repo, { recursive: true });
	fs.mkdirSync(scratch, { recursive: true });
	fs.writeFileSync(
		path.join(base, "gitconfig"),
		[
			"[user]",
			"\tname = Test",
			"\temail = test@example.com",
			"[init]",
			"\tdefaultBranch = main",
			`[url "${remotes.app.replaceAll("\\", "/")}"]`,
			"\tinsteadOf = https://github.com/acme/app.git",
			`[url "${remotes.scratch.replaceAll("\\", "/")}"]`,
			"\tinsteadOf = https://github.com/acme/scratch.git",
			"",
		].join("\n"),
	);
	const bin = path.join(base, "bin");
	fs.mkdirSync(bin);
	fs.writeFileSync(path.join(bin, "gh"), FAKE_GH, { mode: 0o755 });
	// As the desktop runs: no calling agent in the environment.
	env = {
		PATH: `${bin}${path.delimiter}${process.env.PATH}`,
		FAKE_GH_LOG: path.join(base, "gh.log"),
		HOME: home,
		GIT_CONFIG_GLOBAL: path.join(base, "gitconfig"),
		GIT_CONFIG_NOSYSTEM: "1",
		YTIMESY_STATE_DIR: path.join(base, "state"),
	};
	git(base, "init", "--bare", "--quiet", remotes.app);
	git(base, "init", "--bare", "--quiet", remotes.scratch);
	git(repo, "init", "--quiet");
	write(repo, "src/app.ts", "export const a = 1;\n");
	git(repo, "add", ".");
	git(repo, "commit", "--quiet", "-m", "first");
	git(repo, "remote", "add", "origin", "https://github.com/acme/app.git");
	git(repo, "push", "--quiet", "origin", "main");
	write(repo, "src/app.ts", "export const a = 2;\n");
	write(repo, "notes.md", "next: wire the parser\n");
	write(repo, ".env", "API_KEY=sk-test-abcdefghijklmnop1234\nPORT=3000\n");
	write(scratch, "index.html", "<h1>scratch</h1>\n");

	claudeSession(repo, "app-session", "Fix the parser");
	claudeSession(scratch, "scratch-session", "Sketch a landing page");
	// The app session is the older one: picking must not fall back to "newest".
	fs.utimesSync(
		claudeFile(home, repo, "app-session"),
		new Date(Date.now() - 60_000),
		new Date(Date.now() - 60_000),
	);

	server = await startFakeServer({
		code: CODE,
		owner: "acme",
		projects: [{ id: projectId, name: "app", repositories: ["acme/app"] }],
		reachable: new Map([["acme/app", true]]),
		remotes: new Map([
			["acme/app", remotes.app],
			["acme/scratch", remotes.scratch],
		]),
	});
});

afterEach(async () => {
	await server.close();
	for (const [key, value] of Object.entries(savedEnv))
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	fs.rmSync(base, { recursive: true, force: true });
});

describe("listLocalSessions", () => {
	it("lists this computer's sessions, newest first, with their folders", () => {
		const { sessions } = listLocalSessions(context());
		expect(sessions.map((session) => session.id)).toEqual([
			"scratch-session",
			"app-session",
		]);
		const app = sessions[1];
		expect(app).toMatchObject({
			agent: "claude",
			title: "Fix the parser",
			folder: repo,
			display: path.join("~", "code", "app"),
			repository: "acme/app",
			branch: "main",
		});
		expect(sessions[0]?.repository).toBeNull();
	});
});

describe("runHandoff", () => {
	it("plans the picked session (not the newest) without uploading", async () => {
		const result = await runHandoff(context(), request(appSession), "plan");
		expect(result.step).toBe("plan");
		if (result.step !== "plan") return;
		expect(result.plan.session.title).toBe("Fix the parser");
		expect(result.plan.target).toEqual({
			kind: "project",
			repository: "acme/app",
			projectName: "app",
			newProject: false,
		});
		expect(result.plan.branch?.untracked).toEqual(["notes.md"]);
		expect(result.plan.branch?.trackedChanged).toEqual(["src/app.ts"]);
		expect(result.plan.secretNames).toEqual(["API_KEY", "PORT"]);
		expect(result.plan.needs).toEqual([]);
		expect(server.calls.map((call) => call.route)).toEqual(["start", "plan"]);
	});

	it("continues it: pushes a branch, uploads the session and chosen secrets", async () => {
		const progress: string[] = [];
		await runHandoff(context(), request(appSession), "plan");
		const result = await runHandoff(
			context(),
			request(appSession, { ...initialChoices(), secretNames: ["PORT"] }),
			"run",
			(line) => progress.push(line),
		);
		expect(result.step).toBe("done");
		if (result.step !== "done") return;
		expect(result.done.openUrl).toContain(server.url);
		expect(result.done.repository).toBe("acme/app");
		const branches = git(remotes.app, "branch", "--list", "ytimesy/*");
		expect(branches).toContain(result.done.branch);
		// Untracked files stay home unless chosen.
		const files = git(
			remotes.app,
			"ls-tree",
			"-r",
			"--name-only",
			result.done.branch,
		);
		expect(files).not.toContain("notes.md");
		expect(files).toContain("src/app.ts");
		expect(server.secrets).toEqual([{ projectId, names: ["PORT"] }]);
		const uploaded = [...server.sessions.values()];
		expect(uploaded).toHaveLength(1);
		expect(JSON.stringify(uploaded[0]?.handoff)).toContain("app-session");
		expect(progress.length).toBeGreaterThan(0);
		// The user's working tree is untouched.
		expect(git(repo, "status", "--porcelain")).toContain("notes.md");
	});

	// The stand-in GitHub CLI is a shell script.
	it.skipIf(process.platform === "win32")(
		"creates a private repository for a folder without one",
		async () => {
			const plan = await runHandoff(context(), request(scratchSession), "plan");
			expect(plan.step).toBe("plan");
			if (plan.step !== "plan") return;
			expect(plan.plan.target).toMatchObject({
				kind: "no-repository",
				canCreateRepository: true,
				suggestedName: "scratch",
			});
			const result = await runHandoff(
				context(),
				request(scratchSession, initialChoices(plan.plan)),
				"run",
			);
			expect(result.step).toBe("done");
			expect(fs.readFileSync(env.FAKE_GH_LOG as string, "utf8")).toContain(
				"name=scratch",
			);
		},
	);

	it("says so when the picked session is gone", async () => {
		const result = await runHandoff(
			context(),
			request({ tool: "claude", id: "missing" }),
			"plan",
		);
		expect(result).toMatchObject({ step: "error" });
		expect(server.calls).toEqual([]);
	});

	it("cancels a planned import", async () => {
		await runHandoff(context(), request(appSession), "plan");
		const result = await runHandoff(context(), request(appSession), "cancel");
		expect(result).toEqual({ step: "cancelled" });
		expect(server.cancelled()).toBe(true);
	});
});

describe("continueArguments", () => {
	it("turns the user's choices into the CLI's flags", () => {
		expect(
			continueArguments({
				code: CODE,
				api: "https://ytimesy.com",
				folder: "/w/app",
				choices: {
					pushUntracked: true,
					allowPublic: true,
					secretNames: ["A", "B"],
					createRepository: "app",
				},
				planOnly: false,
			}),
		).toEqual([
			"continue",
			"--code",
			CODE,
			"--scope",
			"session",
			"--api",
			"https://ytimesy.com",
			"--json",
			"--yes-untracked",
			"--yes-public",
			"--secrets",
			"A,B",
			"--create-repo",
			"/w/app=app",
		]);
		expect(
			continueArguments({
				code: CODE,
				api: "http://localhost:3000",
				folder: "/w/app",
				choices: initialChoices(),
				planOnly: true,
			}).slice(-3),
		).toEqual(["--plan", "--no-untracked", "--no-secrets"]);
	});
});
