import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ACP_AGENTS } from "#/domain/acp-agents";
import { localRevision, parseLocalRouteId } from "#/domain/local-route";
import { MANAGED_GIT_BOT, MANAGED_GIT_TRAILER } from "#/domain/managed-git-bot";
import type { SessionItem } from "#/domain/session-item";
import { ACP_TIMEOUTS } from "./acp-client";
import {
	acpAgentFound,
	probeAcpAgent,
	runAcpOnComputer,
	whichBinary,
} from "./device-acp";
import { fakeAcpBin } from "./fixtures/fake-acp";

const ADA = "[user]\n\tname = Ada\n\temail = ada@example.com\n";
const SESSION = "abcdef12-0000-4000-8000-0000000000aa";
const BOT = `${MANAGED_GIT_BOT.name} <${MANAGED_GIT_BOT.email}>`;

let base: string;
let repo: string;
let env: NodeJS.ProcessEnv;
const fakes: ReturnType<typeof fakeAcpBin>[] = [];

beforeEach(() => {
	base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "yt-acp-run-")));
	fs.writeFileSync(path.join(base, "gitconfig"), ADA);
	env = {
		PATH: process.env.PATH,
		HOME: base,
		GIT_CONFIG_GLOBAL: path.join(base, "gitconfig"),
		GIT_CONFIG_NOSYSTEM: "1",
		YTIMESY_STATE_DIR: path.join(base, "state"),
		// None of these may reach the agent.
		ANTHROPIC_API_KEY: "sk-ant-must-not-leak",
		XAI_API_KEY: "xai-must-not-leak",
		GEMINI_API_KEY: "gem-must-not-leak",
	};
	repo = path.join(base, "app");
	fs.mkdirSync(repo);
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: repo, env, encoding: "utf8" }).trim();
	git("init", "--quiet", "-b", "main");
	fs.writeFileSync(path.join(repo, "README.md"), "# app\n");
	git("add", ".");
	git(
		"-c",
		"user.name=Setup",
		"-c",
		"user.email=setup@example.com",
		"commit",
		"--quiet",
		"-m",
		"first",
	);
});
afterEach(() => {
	for (const fake of fakes.splice(0)) fake.remove();
	fs.rmSync(base, { recursive: true, force: true });
});

function fake(flags: string[] = []) {
	const made = fakeAcpBin(flags);
	fakes.push(made);
	return made;
}

/** A turn session standing in for the server's: what the runner reads and writes. */
function turnSession(input: {
	prompt: string;
	model?: string;
	provider?: "acp-antigravity" | "acp-grok";
	id?: string;
	cancelAfterMs?: number;
}) {
	const started = Date.now();
	const finalize = vi.fn(async (status: string) => status);
	const progress: SessionItem[][] = [];
	let items: SessionItem[] = [];
	const session = {
		turn: {
			id: input.id ?? "turn-0001",
			session_id: SESSION,
			model_id: input.model ?? "default",
			connection_revision: localRevision(input.provider ?? "acp-antigravity"),
		},
		history: async () => ({
			items,
			messages: [{ role: "user", content: input.prompt }],
		}),
		port: async (op: string) =>
			op === "devicePlacement" ? { folder: repo } : { author: null },
		finalize,
		publishProgress: (next: SessionItem[]) => progress.push(next),
		renew: async () =>
			input.cancelAfterMs !== undefined &&
			Date.now() - started > input.cancelAfterMs
				? ("cancel" as const)
				: ("renewed" as const),
	};
	return {
		session: session as never,
		finalize,
		progress,
		setItems: (next: SessionItem[]) => {
			items = next;
		},
		saved: () =>
			finalize.mock.calls.at(-1) as unknown as [
				string,
				SessionItem[],
				{ role: string; content: string }[],
			],
	};
}

function run(
	made: ReturnType<typeof fakeAcpBin>,
	turn: ReturnType<typeof turnSession>,
	options: Record<string, unknown> = {},
) {
	return runAcpOnComputer(turn.session, {
		allowed: () => true,
		env,
		bin: made.bin,
		pollMs: 100,
		timeouts: { ...ACP_TIMEOUTS, idleMs: 1_500, cancelMs: 1_000 },
		...options,
	});
}

const worktreeOf = () =>
	path.join(base, ".ytimesy", "worktrees").length
		? (execFileSync("git", ["worktree", "list", "--porcelain"], {
				cwd: repo,
				env,
				encoding: "utf8",
			})
				.split("\n")
				.filter((line) => line.startsWith("worktree "))
				.map((line) => line.slice(9))
				.find((dir) => dir !== repo) as string)
		: "";

it("runs a turn: streams the agent's work into items, commits it as the user with the bot trailer, shows no tokens", async () => {
	const made = fake();
	const turn = turnSession({ prompt: "write" });
	expect(await run(made, turn)).toBe("completed");
	const [status, items, messages] = turn.saved();
	expect(status).toBe("completed");
	const kinds = items.map((item) => item.kind);
	expect(kinds).toContain("reasoning");
	expect(kinds).toContain("agentMessage");
	expect(kinds).toContain("plan");
	expect(items.filter((item) => item.kind === "dynamicToolCall")).toMatchObject(
		[
			{ tool: "Read", status: "completed" },
			{ tool: "Write", status: "completed" },
		],
	);
	// A tool call ends a message: the text after it is the next one.
	expect(
		items
			.filter((item) => item.kind === "agentMessage")
			.map((item) => [item.text, item.streaming]),
	).toEqual([
		["Hello from the fake agent.", false],
		["\nDone.", false],
	]);
	expect(messages.at(-1)).toEqual({
		role: "assistant",
		content: "Hello from the fake agent.\nDone.",
	});
	// No token accounting: nothing is recorded rather than zero.
	expect(JSON.stringify(items)).not.toContain("apiUsage");
	// The agent's file is in the chat's worktree, committed there, not in the user's folder.
	const tree = worktreeOf();
	expect(fs.readFileSync(path.join(tree, "fake-acp.txt"), "utf8")).toBe("hi\n");
	expect(fs.existsSync(path.join(repo, "fake-acp.txt"))).toBe(false);
	const log = execFileSync(
		"git",
		["log", "-1", "--format=%an <%ae>|%cn <%ce>|%B"],
		{ cwd: tree, env, encoding: "utf8" },
	);
	expect(log.split("|").slice(0, 2)).toEqual(["Ada <ada@example.com>", BOT]);
	expect(log.split(MANAGED_GIT_TRAILER).length - 1).toBe(1);
});

it("starts the agent in the worktree with a cleaned environment: no keys, the git guard on", async () => {
	const made = fake();
	await run(made, turnSession({ prompt: "hello" }));
	const names = made.entries().find((e) => e.out === "env-names");
	const tree = worktreeOf();
	expect(fs.realpathSync(names?.cwd)).toBe(fs.realpathSync(tree));
	expect(names?.names).toContain("PATH");
	expect(names?.names).toContain("YTIMESY_ALLOW_DEFAULT_PUSH");
	expect(names?.names).toContain("GIT_CONFIG_COUNT");
	for (const secret of ["ANTHROPIC_API_KEY", "XAI_API_KEY", "GEMINI_API_KEY"])
		expect(names?.names).not.toContain(secret);
	// Nothing of the keys, anywhere in what the agent received.
	expect(JSON.stringify(made.entries())).not.toMatch(/must-not-leak/);
	const created = made.entries().find((e) => e.in === "session/new");
	expect(fs.realpathSync(created?.message.params.cwd)).toBe(
		fs.realpathSync(tree),
	);
});

it("refuses what is outside the worktree, shows the refusal, and the turn still completes", async () => {
	const made = fake();
	const turn = turnSession({ prompt: "outside" });
	expect(await run(made, turn)).toBe("completed");
	expect(
		made.entries().find((e) => e.out === "permission-answer")?.answer.outcome,
	).toEqual({ outcome: "selected", optionId: "reject-once" });
	const notices = turn.saved()[1].filter((item) => item.kind === "notice");
	expect(JSON.stringify(notices)).toContain("outside");
});

it("allows an edit inside the worktree once", async () => {
	const made = fake();
	await run(made, turnSession({ prompt: "permission" }));
	expect(
		made.entries().find((e) => e.out === "permission-answer")?.answer.outcome,
	).toEqual({ outcome: "selected", optionId: "allow-once" });
});

it("runs the agent's terminal commands in the worktree under the git guard's environment", async () => {
	const made = fake();
	const turn = turnSession({ prompt: "run" });
	await run(made, turn);
	expect(
		made.entries().find((e) => e.out === "terminal")?.output.output,
	).toContain("from-terminal");
	expect(
		turn
			.saved()[1]
			.find((i) => i.kind === "dynamicToolCall" && i.tool === "Bash"),
	).toMatchObject({ status: "completed" });
});

it("selects the chosen model through the agent's model option, and not the default", async () => {
	const made = fake(["--models=fake-fast,fake-smart"]);
	await run(made, turnSession({ prompt: "hi", model: "fake-smart" }));
	expect(
		made.entries().find((e) => e.in === "session/set_config_option")?.message
			.params.value,
	).toBe("fake-smart");
	const second = fake(["--models=fake-fast,fake-smart"]);
	await run(second, turnSession({ prompt: "hi", model: "default", id: "t2" }));
	expect(
		second.entries().some((e) => e.in === "session/set_config_option"),
	).toBe(false);
});

it("fails a model the agent does not offer, before prompting it", async () => {
	const made = fake();
	const turn = turnSession({ prompt: "hi", model: "not-a-model" });
	expect(await run(made, turn)).toBe("failed");
	expect(JSON.stringify(turn.saved()[1].at(-1))).toContain("does not offer");
	expect(made.entries().some((e) => e.in === "prompt")).toBe(false);
});

it("Stop cancels the agent's prompt and settles the turn as cancelled", async () => {
	const made = fake();
	const turn = turnSession({ prompt: "slow", cancelAfterMs: 600 });
	const started = Date.now();
	expect(await run(made, turn)).toBe("cancelled");
	expect(Date.now() - started).toBeLessThan(8_000);
	expect(turn.saved()[0]).toBe("cancelled");
	expect(made.entries().some((e) => e.in === "session/cancel")).toBe(true);
});

it("an agent that crashes mid-turn fails the turn with one short line", async () => {
	const made = fake();
	const turn = turnSession({ prompt: "crash" });
	expect(await run(made, turn)).toBe("failed");
	const error = turn.saved()[1].at(-1) as { kind: string; message: string };
	expect(error.kind).toBe("error");
	expect(error.message).toContain("Antigravity stopped unexpectedly");
});

it("an agent that goes quiet is stopped and the turn fails", async () => {
	const made = fake();
	const turn = turnSession({ prompt: "hang" });
	const options = { timeouts: { ...ACP_TIMEOUTS, idleMs: 400, cancelMs: 500 } };
	expect(await run(made, turn, options)).toBe("failed");
	expect(JSON.stringify(turn.saved()[1].at(-1))).toContain("stopped answering");
});

it("a program that is not installed fails with how to install it", async () => {
	const turn = turnSession({ prompt: "hi", provider: "acp-grok" });
	const outcome = await runAcpOnComputer(turn.session, {
		allowed: () => true,
		env,
		bin: path.join(base, "no-such-agent"),
	});
	expect(outcome).toBe("failed");
	const message = JSON.stringify(turn.saved()[1].at(-1));
	expect(message).toContain("Grok Build is not installed");
});

it("an agent that asks for an interactive sign-in is reported with the one line to run, no token handling", async () => {
	const made = fake(["--auth=terminal"]);
	const turn = turnSession({ prompt: "hi" });
	expect(await run(made, turn)).toBe("failed");
	expect(JSON.stringify(turn.saved()[1].at(-1))).toContain(
		ACP_AGENTS["acp-antigravity"].signInHint,
	);
	// It was never asked to authenticate (this agent has no silent method).
	expect(made.entries().some((e) => e.in === "authenticate")).toBe(false);
});

it("signs in by the agent's own cached login when its table allows it, and the turn runs", async () => {
	const cached = path.join(base, "cached-login");
	fs.writeFileSync(cached, "x");
	const made = fake(["--auth=cached", `--cached=${cached}`]);
	const turn = turnSession({ prompt: "hi", provider: "acp-grok" });
	expect(await run(made, turn)).toBe("completed");
	expect(
		made.entries().find((e) => e.in === "authenticate")?.message.params,
	).toEqual({ methodId: "cached_token" });
	// When the cached login is gone the line to sign in is shown instead.
	fs.rmSync(cached);
	const again = fake(["--auth=cached", `--cached=${cached}`]);
	const second = turnSession({ prompt: "hi", provider: "acp-grok", id: "t2" });
	expect(await run(again, second)).toBe("failed");
	expect(JSON.stringify(second.saved()[1].at(-1))).toContain("grok login");
});

it("resumes the agent's session on the chat's next turn and sends only the new request", async () => {
	const made = fake(["--resume"]);
	await run(made, turnSession({ prompt: "first" }));
	const turn = turnSession({ prompt: "second", id: "t2" });
	await run(made, turn);
	const resumed = made.entries().find((e) => e.in === "session/resume");
	expect(resumed?.message.params.sessionId).toBe("fake-session-1");
	const prompts = made.entries().filter((e) => e.in === "prompt");
	expect(prompts.map((p) => p.text)).toEqual(["first", "second"]);
});

it("a session the agent no longer has starts a new one with the chat's history", async () => {
	const made = fake(["--resume"]);
	fs.mkdirSync(path.join(base, "state", "acp-sessions"), { recursive: true });
	fs.writeFileSync(
		path.join(base, "state", "acp-sessions", `acp-antigravity-${SESSION}.json`),
		JSON.stringify({ sessionId: "gone" }),
	);
	const turn = turnSession({ prompt: "again" });
	expect(await run(made, turn)).toBe("completed");
	expect(made.entries().some((e) => e.in === "session/new")).toBe(true);
});

it("a Y-less turn with a refused folder never starts the agent", async () => {
	const made = fake();
	const turn = turnSession({ prompt: "hi" });
	expect(await run(made, turn, { allowed: () => false })).toBe("failed");
	expect(made.entries()).toEqual([]);
});

it("finds an agent by looking along PATH, never by running it", () => {
	const dir = path.join(base, "bin");
	fs.mkdirSync(dir);
	const agy = path.join(dir, "agy");
	fs.writeFileSync(
		agy,
		"#!/bin/sh\ntouch " + path.join(base, "was-run") + "\n",
		{
			mode: 0o755,
		},
	);
	const found = acpAgentFound(ACP_AGENTS["acp-antigravity"], {
		PATH: dir,
		HOME: base,
	});
	expect(found).toBe(agy);
	expect(fs.existsSync(path.join(base, "was-run"))).toBe(false);
	expect(
		whichBinary("no-such-agent-here", {
			PATH: dir,
			HOME: path.join(base, "nohome"),
		}),
	).toBeNull();
	// An override names the program.
	expect(
		acpAgentFound(ACP_AGENTS["acp-antigravity"], {
			PATH: "",
			HOME: base,
			YTIMESY_ACP_ANTIGRAVITY_BIN: agy,
		}),
	).toBe(agy);
});

it("a look at an agent lists its models, and says when it is not signed in", async () => {
	const made = fake(["--models=a,b"]);
	expect(
		await probeAcpAgent(ACP_AGENTS["acp-antigravity"], { env, bin: made.bin }),
	).toEqual({
		signedIn: true,
		models: [
			{ id: "a", label: "Fake a" },
			{ id: "b", label: "Fake b" },
		],
	});
	const out = fake(["--auth=terminal"]);
	expect(
		await probeAcpAgent(ACP_AGENTS["acp-antigravity"], { env, bin: out.bin }),
	).toEqual({ signedIn: false, models: [] });
});

it("route ids name the agent and its model", () => {
	expect(parseLocalRouteId("local/acp-antigravity/gemini-3-pro")).toEqual({
		provider: "acp-antigravity",
		modelId: "gemini-3-pro",
	});
	expect(parseLocalRouteId("local/acp-grok/default")?.provider).toBe(
		"acp-grok",
	);
	expect(parseLocalRouteId("local/acp-nope/x")).toBeNull();
});
