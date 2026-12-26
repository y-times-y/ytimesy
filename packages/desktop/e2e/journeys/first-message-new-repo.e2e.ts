import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { expect, inject, test } from "vitest";
import { journey } from "../harness";

const context = inject("e2e");

// Found 2026-12-25: in a project with `git init` and nothing committed yet, the
// first message never reached the model. The chat showed git's own words
// ("fatal: not a valid object name: 'HEAD'").

test("the first message in a repository with no commits gets its answer", () =>
	journey(
		context,
		"first-message-new-repo",
		async (app) => {
			const folder = app.repos["new-app"] as string;
			const git = (...args: string[]) =>
				execFileSync("git", args, { cwd: folder, encoding: "utf8" }).trim();
			rmSync(join(folder, ".git"), { recursive: true });
			git("init", "--quiet", "-b", "main");

			const first = "Hello from a new project";
			const { chatId } = await app.startChatInAddedFolder(first);
			await app.waitForReply(chatId, first);
			expect(git("rev-list", "--count", "main")).toBe("1");
			expect(
				await app.c.eval<string>("document.body.innerText", false),
			).toContain("had no commits yet, so I made the first one.");

			const next = "And a second message";
			await app.send(next);
			await app.waitForReply(chatId, next);
			await app.shot("answered");
		},
		{ repos: ["new-app"] },
	));
