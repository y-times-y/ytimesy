/**
 * The real-model release smoke (docs/releases.md, "Before each desktop
 * release"): ONE realistic session in a hidden test copy of the packaged app,
 * on a REAL model through this Mac's own plan login (ChatGPT plan or Claude
 * Code; never an API key), in tiny amounts. Run it with
 * scripts/desktop-release-smoke.ts, never by itself in CI.
 *
 * The session, in one chat of a throwaway project:
 *   helpers   two helpers started at once (run_code on the ChatGPT plan)
 *   test      a test command run in the chat's worktree
 *   commit    an edit committed on the chat's branch
 *   long      a long-ish turn, with a message queued while it runs
 *   stop      a turn stopped from the composer's Stop
 * Passes only with ZERO failure messages, failed tool calls, error toasts or
 * page errors (the shared invariants, harness.ts). Writes its report to
 * E2E_SMOKE_REPORT for the script to print.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";
import { unexpectedFailures } from "../web";

const context = inject("e2e");
const login = (process.env.E2E_REAL_LOGIN ?? "codex") as "codex" | "claude";
const source = login === "codex" ? "codex" : "claude-code";
const modelIndex = Number(process.env.E2E_SMOKE_MODEL_INDEX ?? 0);

const STOP = `document.querySelector('button.session-send[aria-label="Stop"]')`;
const NOTE = "release smoke";

type Step = {
	name: string;
	ok: boolean;
	seconds: number;
	detail: string;
	/** Failures a person could see that showed up during this step. */
	failures: string[];
};

/** A throwaway project as a person has one: a passing test and a notes file, committed. */
function seedProject(dir: string) {
	writeFileSync(
		join(dir, "package.json"),
		`${JSON.stringify({ name: "smoke-shop", version: "1.0.0", private: true, scripts: { test: "node --test" } }, null, 2)}\n`,
	);
	writeFileSync(
		join(dir, "sum.test.js"),
		`const test = require("node:test");\nconst assert = require("node:assert");\ntest("adds", () => assert.equal(1 + 2, 3));\n`,
	);
	writeFileSync(join(dir, "NOTES.md"), "# Notes\n");
	const git = (...args: string[]) =>
		execFileSync(
			"git",
			["-c", "user.name=E2E", "-c", "user.email=e2e@example.com", ...args],
			{ cwd: dir, stdio: "ignore" },
		);
	git("add", ".");
	git("commit", "--quiet", "-m", "A test and notes");
}

async function assistantSays(app: Desktop, needle: string, timeoutMs: number) {
	const end = Date.now() + timeoutMs;
	while (Date.now() < end) {
		const said = await app.c
			.eval<boolean>(
				`[...document.querySelectorAll('[data-role=assistant]')].some(e => e.innerText.includes(${JSON.stringify(needle)}))`,
				false,
			)
			.catch(() => false);
		if (said) return true;
		await delay(1000);
	}
	return false;
}

async function running(app: Desktop) {
	return app.c
		.eval<boolean>(`Boolean(${STOP}?.getClientRects().length)`, false)
		.catch(() => false);
}

async function waitUntil(check: () => Promise<boolean>, timeoutMs: number) {
	const end = Date.now() + timeoutMs;
	while (Date.now() < end) {
		if (await check()) return true;
		await delay(500);
	}
	return false;
}

const count = (app: Desktop, selector: string) =>
	app.c
		.eval<number>(
			`document.querySelectorAll(${JSON.stringify(selector)}).length`,
			false,
		)
		.catch(() => 0);

test(`a realistic session on a real model (${login} plan login) shows no failure`, () =>
	journey(
		context,
		"release-smoke",
		async (app) => {
			const repo = app.repos["smoke-shop"] as string;
			seedProject(repo);
			await app.addProjectFromFolder();
			const steps: Step[] = [];
			let chatId = "";
			let seen = 0;
			const step = async (name: string, body: () => Promise<string>) => {
				const started = Date.now();
				let ok = true;
				let detail = "";
				try {
					detail = await body();
				} catch (error) {
					ok = false;
					detail = error instanceof Error ? error.message : String(error);
				}
				const all = unexpectedFailures(await app.failuresSeen(), []);
				const { toasts, pageErrors } = await app.problems();
				const failures = [
					...all.slice(seen),
					...toasts.map((text) => `error toast: ${text}`),
					...pageErrors.map((text) => `page error: ${text}`),
				];
				seen = all.length;
				const entry = {
					name,
					ok: ok && failures.length === 0,
					seconds: Math.round((Date.now() - started) / 1000),
					detail,
					failures,
				};
				steps.push(entry);
				console.log(
					`[smoke] ${entry.ok ? "PASS" : "FAIL"} ${name} (${entry.seconds} s): ${detail}${failures.length ? ` | failures: ${failures.join(" | ")}` : ""}`,
				);
			};

			await step("helpers", async () => {
				const ask =
					login === "codex"
						? 'Use the run_code tool once. In it, start two helpers at the same time: `await Promise.all([tools.agent({ role: "researcher", title: "Readme", brief: "Read README.md and report its first line." }), tools.agent({ role: "researcher", title: "Package", brief: "Read package.json and report its name field." })])`. When both have reported, reply with their two lines and then exactly HELPERS-DONE.'
						: "Start two subagents at the same time: one reads README.md and reports its first line, one reads package.json and reports its name field. When both have reported, reply with their two lines and then exactly HELPERS-DONE.";
				const started = await app.startChat(ask, {
					model: modelIndex,
					source,
				});
				chatId = started.chatId;
				if (!(await assistantSays(app, "HELPERS-DONE", 6 * 60_000)))
					throw new Error("no HELPERS-DONE within 6 min");
				await app.waitForState(chatId, "idle", 3 * 60_000);
				const helpers = Math.max(
					await count(app, '[data-kind="agentCall"]'),
					await count(app, ".helper-line"),
				);
				if (login === "codex" && helpers < 2)
					throw new Error(`${helpers} helper(s) shown, expected 2`);
				return `${started.model}; ${helpers} helper(s) shown`;
			});

			await step("test", async () => {
				await app.send(
					"Run `npm test` in this project and tell me in one line whether it passed, then exactly TESTS-DONE.",
				);
				if (!(await assistantSays(app, "TESTS-DONE", 4 * 60_000)))
					throw new Error("no TESTS-DONE within 4 min");
				await app.waitForState(chatId, "idle", 2 * 60_000);
				const worktrees = execFileSync("git", ["worktree", "list"], {
					cwd: repo,
					encoding: "utf8",
				})
					.trim()
					.split("\n").length;
				if (worktrees < 2)
					throw new Error("the chat did not run in a worktree of its own");
				const commands = await count(
					app,
					'.session-activity[data-kind="commandExecution"][data-status="completed"]',
				);
				if (commands < 1) throw new Error("no command ran to completion");
				return `${commands} command(s) completed, ${worktrees - 1} chat worktree(s)`;
			});

			await step("commit", async () => {
				await app.send(
					`Append the line \`${NOTE}\` to NOTES.md, then commit only that change with the message \`Release smoke note\`. Reply with exactly COMMIT-DONE.`,
				);
				if (!(await assistantSays(app, "COMMIT-DONE", 4 * 60_000)))
					throw new Error("no COMMIT-DONE within 4 min");
				await app.waitForState(chatId, "idle", 2 * 60_000);
				const subjects = execFileSync("git", ["log", "--all", "--format=%s"], {
					cwd: repo,
					encoding: "utf8",
				});
				if (!subjects.includes("Release smoke note"))
					throw new Error("no commit 'Release smoke note' on any branch");
				if (readFileSync(join(repo, "NOTES.md"), "utf8").includes(NOTE))
					throw new Error("the person's own checkout was changed");
				return "committed on the chat's branch; the person's checkout untouched";
			});

			await step("long turn and a queued message", async () => {
				await app.send(
					"Run the shell command `sleep 40 && echo slept`, then reply with exactly LONG-DONE.",
				);
				if (!(await waitUntil(() => running(app), 60_000)))
					throw new Error("the long turn never showed as running");
				await delay(8_000);
				await app.send("Now reply with exactly QUEUED-OK.");
				if (!(await assistantSays(app, "LONG-DONE", 4 * 60_000)))
					throw new Error("no LONG-DONE within 4 min");
				if (!(await assistantSays(app, "QUEUED-OK", 3 * 60_000)))
					throw new Error("the queued message never ran");
				await app.waitForState(chatId, "idle", 2 * 60_000);
				return "the long turn finished, then the queued message ran";
			});

			await step("stop", async () => {
				await app.send(
					"Run the shell command `sleep 600`, then reply with exactly NEVER-SHOWN.",
				);
				const shell = await waitUntil(
					async () =>
						(await count(
							app,
							'.session-activity[data-kind="commandExecution"][data-status="inProgress"]',
						)) > 0,
					90_000,
				);
				if (!(await running(app)))
					throw new Error("the turn to stop never showed as running");
				await app.c.eval(`${STOP}?.click()`, false);
				if (!(await waitUntil(async () => !(await running(app)), 20_000)))
					throw new Error("still running 20 s after Stop");
				await app.waitForState(chatId, "idle", 30_000);
				if (await assistantSays(app, "NEVER-SHOWN", 1000))
					throw new Error("the stopped turn went on");
				return `stopped${shell ? " during its command" : ""}`;
			});

			const report = {
				login,
				passed: steps.every((entry) => entry.ok),
				steps,
			};
			if (process.env.E2E_SMOKE_REPORT)
				writeFileSync(
					process.env.E2E_SMOKE_REPORT,
					`${JSON.stringify(report, null, 2)}\n`,
				);
			expect(
				steps.filter((entry) => !entry.ok),
				"every step passes with no failure shown",
			).toEqual([]);
		},
		{ repos: ["smoke-shop"], realModel: login },
	));
