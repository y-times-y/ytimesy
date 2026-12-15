import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { journey } from "../harness";

const context = inject("e2e");

// The owner's report: a writer helper on This computer could not run the
// project's tests ("npm test blocked, exit 127; Jest is not installed"): its
// new git worktree had no node_modules. A chat's worktree and a helper's both
// run the project's test command with the dependencies installed in the
// folder, and the link never shows as a change.

const BRIEF = "DEPS-BRIEF";
const PASSED = "FAKE-JEST 3 passed";
const TEST = "npm test --silent; echo exit=$?; git status --porcelain";

/** A JavaScript project with its dependencies installed (not committed), as a person's folder is. */
function jsProject(dir: string) {
	writeFileSync(
		join(dir, "package.json"),
		`${JSON.stringify({ name: "js-app", private: true, scripts: { test: "fake-jest" } }, null, 2)}\n`,
	);
	writeFileSync(
		join(dir, "package-lock.json"),
		`${JSON.stringify({ name: "js-app", lockfileVersion: 3, requires: true, packages: { "": { name: "js-app" } } }, null, 2)}\n`,
	);
	writeFileSync(join(dir, ".gitignore"), "node_modules/\n");
	execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
	execFileSync(
		"git",
		[
			"-c",
			"user.name=E2E",
			"-c",
			"user.email=e2e@example.com",
			"commit",
			"-qm",
			"js project",
		],
		{ cwd: dir, stdio: "ignore" },
	);
	const bin = join(dir, "node_modules", ".bin");
	mkdirSync(bin, { recursive: true });
	writeFileSync(join(bin, "fake-jest"), `#!/bin/sh\necho "${PASSED}"\n`);
	chmodSync(join(bin, "fake-jest"), 0o755);
}

test("a chat's worktree and a writer helper's on this computer run the project's tests with its installed dependencies", () =>
	journey(
		context,
		"worktree-dependencies",
		async (app) => {
			jsProject(app.repos["js-app"] as string);
			await app.addProjectFromFolder();
			const ask = "Run the tests here and in a helper";
			const results: Record<string, string> = {};
			app.model.script = (request) => {
				if (
					request.lastUser.includes(BRIEF) &&
					!request.lastUser.includes(ask)
				) {
					if (request.toolsSince === 0)
						return { tool: { name: "bash", input: { command: TEST } } };
					results.helper = request.lastToolResult;
					return { text: "Helper ran the tests" };
				}
				if (!request.lastUser.includes(ask)) return undefined;
				if (request.toolsSince === 0)
					return { tool: { name: "bash", input: { command: TEST } } };
				if (request.toolsSince === 1) {
					results.chat = request.lastToolResult;
					return {
						tool: {
							name: "agent",
							input: {
								role: "writer",
								title: "Run the tests",
								brief: `${BRIEF}: run the project's tests and report.`,
							},
						},
					};
				}
				return undefined;
			};
			const { chatId } = await app.startChat(ask);
			await app.waitForReply(chatId, ask, 90_000);
			const end = Date.now() + 90_000;
			while (Date.now() < end && results.helper === undefined) await delay(500);
			await delay(1500);

			const wrong: string[] = [];
			for (const where of ["chat", "helper"] as const) {
				const result = results[where];
				if (result === undefined)
					wrong.push(`the ${where} never ran the tests`);
				else {
					if (!result.includes(PASSED) || !result.includes("exit=0"))
						wrong.push(
							`the ${where}'s tests did not run: ${result.slice(0, 400)}`,
						);
					if (/node_modules/.test(result))
						wrong.push(
							`the ${where}'s git status shows the dependencies: ${result.slice(0, 400)}`,
						);
				}
			}
			const { toasts, pageErrors } = await app.problems();
			if (toasts.length) wrong.push(`toasts: ${toasts.join(" | ")}`);
			if (pageErrors.length)
				wrong.push(`page errors: ${pageErrors.join(" | ")}`);
			expect(wrong).toEqual([]);
		},
		{ repos: ["js-app"] },
	));
