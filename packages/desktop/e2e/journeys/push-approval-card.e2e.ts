import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";

const context = inject("e2e");

// The owner's report (desktop, a chat on this Mac): the agent pushed its own
// branch, then ran `git push origin HEAD:main`. The git guard refused it and
// told the agent to ask for approval, but the person saw no card: the
// approval request had nowhere to be kept for a chat that stays on this
// computer ("The approval request failed to generate"), so the agent gave up
// and the person had nothing to tap. Now the card shows with Approve, Deny
// and "Approve and always allow for this project"; each answer reaches the
// agent; a request that cannot be shown says so in the chat.

const REPOSITORY = "e2e/pusher";
const CARD = `section[aria-label="Push approval"]`;

/** The project's `origin` is "on GitHub" (its URL names it) but really a bare repository next to it. */
function remoteOnDisk(app: Desktop) {
	const repo = app.repos.pusher as string;
	const bare = join(repo, "..", "pusher-remote.git");
	const run = (cwd: string, ...args: string[]) =>
		execFileSync("git", args, {
			cwd,
			stdio: "ignore",
			env: {
				...process.env,
				GIT_CONFIG_GLOBAL: join(app.home, ".gitconfig"),
			},
		});
	run(repo, "init", "--bare", "--quiet", "-b", "main", bare);
	run(repo, "remote", "add", "origin", `https://github.com/${REPOSITORY}.git`);
	run(
		repo,
		"config",
		`url.${bare}.insteadOf`,
		`https://github.com/${REPOSITORY}.git`,
	);
	run(repo, "push", "--quiet", "origin", "main");
	return {
		bare,
		/** The bare repository's main: the commit subject at its tip, or null. */
		subject: () => {
			try {
				return execFileSync(
					"git",
					["--git-dir", bare, "log", "-1", "--format=%s", "main"],
					{ encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
				).trim();
			} catch {
				return null;
			}
		},
	};
}

/** What the agent runs: commit a file, push it to main, print how it went. */
const pushToMain = (file: string) =>
	`echo ${file} > ${file} && git add ${file} && git -c user.name=E2E -c user.email=e2e@example.com commit -qm "add ${file}" && git push origin HEAD:main 2>&1; echo exit=$?`;

/** The scripted agent: runs the push; when git says it needs approval, asks; otherwise says so. */
function agent(ask: string, file: string, seen: string[]) {
	return (request: {
		lastUser: string;
		lastToolResult: string;
		toolsSince: number;
		tools: string[];
	}) => {
		if (!request.lastUser.includes(ask)) {
			seen.push(request.lastUser);
			return { text: "Noted" };
		}
		if (request.toolsSince === 0)
			return { tool: { name: "bash", input: { command: pushToMain(file) } } };
		if (request.toolsSince === 1) {
			if (/needs the user's approval/.test(request.lastToolResult))
				return {
					tool: {
						name: "request_push_approval",
						input: {
							repo: REPOSITORY,
							branch: "main",
							summary: `Add ${file}`,
						},
					},
				};
			return {
				text: /exit=0/.test(request.lastToolResult)
					? "PUSHED-WITHOUT-ASKING"
					: `PUSH-FAILED ${request.lastToolResult.slice(0, 200)}`,
			};
		}
		return { text: "WAITING-FOR-APPROVAL" };
	};
}

async function cardText(app: Desktop) {
	return app.c.eval<string>(
		`(document.querySelector('${CARD}')?.innerText ?? '').trim()`,
		false,
	);
}

async function waitForCard(app: Desktop, ms = 60_000) {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		if (await cardText(app)) return;
		await delay(400);
	}
	throw new Error(
		`No approval card was shown. The page says: ${(
			await app.c.eval<string>(`document.body.innerText.slice(-600)`, false)
		).replace(/\s+/g, " ")}`,
	);
}

async function click(app: Desktop, label: string) {
	const clicked = await app.c.eval<boolean>(
		`(() => { const b = [...document.querySelectorAll('${CARD} button')].find(b => b.innerText.trim() === ${JSON.stringify(label)}); if (!b) return false; b.click(); return true; })()`,
		false,
	);
	if (!clicked) throw new Error(`The card has no "${label}" button`);
}

async function waitUntil(
	what: string,
	check: () => Promise<boolean>,
	ms = 45_000,
) {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		if (await check()) return;
		await delay(400);
	}
	throw new Error(`Timed out: ${what}`);
}

test("a push to main in a chat on this computer shows a card; Approve pushes, and the agent is told", () =>
	journey(
		context,
		"push-approval-approve",
		async (app) => {
			const remote = remoteOnDisk(app);
			await app.addProjectFromFolder();
			const seen: string[] = [];
			const ask = "Push this to main";
			app.model.script = agent(ask, "approved.txt", seen);
			const { chatId } = await app.startChat(ask);
			await waitForCard(app);
			await app.waitForState(chatId, "idle", 60_000);
			const wrong: string[] = [];
			const shown = await cardText(app);
			for (const needle of ["Approve", "Deny", "always allow"])
				if (!shown.includes(needle))
					wrong.push(`the card shows no "${needle}": ${shown}`);
			if (remote.subject() !== "first")
				wrong.push("main moved before the person approved");
			const offered = app.model.requests.some((r) =>
				r.tools.includes("request_push_approval"),
			);
			if (!offered)
				wrong.push("the agent was not offered request_push_approval");

			await click(app, "Approve");
			await waitUntil(
				"main to receive the commit",
				async () => remote.subject() === "add approved.txt",
			);
			await waitUntil("the agent to be told", async () =>
				seen.some((text) => /approved the push/.test(text)),
			);
			await waitUntil("the card to say it pushed", async () =>
				/Pushed to main/.test(await cardText(app)),
			);
			const { toasts, pageErrors } = await app.problems();
			if (toasts.length) wrong.push(`toasts: ${toasts.join(" | ")}`);
			if (pageErrors.length)
				wrong.push(`page errors: ${pageErrors.join(" | ")}`);
			expect(wrong).toEqual([]);
		},
		{ repos: ["pusher"] },
	));

test("Deny pushes nothing and tells the agent plainly", () =>
	journey(
		context,
		"push-approval-deny",
		async (app) => {
			const remote = remoteOnDisk(app);
			await app.addProjectFromFolder();
			const seen: string[] = [];
			const ask = "Push this to main, deny";
			app.model.script = agent(ask, "denied.txt", seen);
			const { chatId } = await app.startChat(ask);
			await waitForCard(app);
			await app.waitForState(chatId, "idle", 60_000);
			await click(app, "Deny");
			await waitUntil("the agent to be told", async () =>
				seen.some((text) => /cancelled the push/.test(text)),
			);
			await waitUntil("the card to say it was cancelled", async () =>
				/Cancelled/.test(await cardText(app)),
			);
			expect(remote.subject()).toBe("first");
		},
		{ repos: ["pusher"] },
	));

test("Approve and always allow pushes, the next push to main does not ask, and turning it off asks again", () =>
	journey(
		context,
		"push-approval-always",
		async (app) => {
			const remote = remoteOnDisk(app);
			await app.addProjectFromFolder();
			const wrong: string[] = [];
			const seen: string[] = [];
			const first = "Push the first change to main";
			const second = "Push the second change to main";
			const third = "Push the third change to main";
			const scripts = [
				agent(first, "one.txt", seen),
				agent(second, "two.txt", seen),
				agent(third, "three.txt", seen),
			];
			app.model.script = (request) => {
				for (const script of scripts) {
					const answer = script(request);
					if (answer?.text !== "Noted") return answer;
				}
				return { text: "Noted" };
			};
			const { chatId } = await app.startChat(first);
			await waitForCard(app);
			await app.waitForState(chatId, "idle", 60_000);
			await click(app, "Approve and always allow for this project");
			await waitUntil(
				"the first push to land",
				async () => remote.subject() === "add one.txt",
			);
			await waitUntil("the agent to be told", async () =>
				seen.some((text) => /approved the push/.test(text)),
			);
			await app.waitForState(chatId, "idle", 60_000);

			// The setting is on: this computer no longer asks for the folder.
			const folder = await app.c.eval<string>(
				`window.ytimesyDesktop.local.status().then(s => (s.defaultPushGuardOff ?? [])[0] ?? '')`,
			);
			if (!folder) wrong.push("the folder's setting was not saved");
			await app.send(second);
			await waitUntil(
				"the second push to land without a card",
				async () => remote.subject() === "add two.txt",
			);
			await app.waitForState(chatId, "idle", 60_000);
			const cards = await app.c.eval<number>(
				`document.querySelectorAll('${CARD}').length`,
				false,
			);
			if (cards !== 1) wrong.push(`${cards} cards were shown, not one`);

			// Off again: the next push asks.
			await app.c.eval(
				`window.ytimesyDesktop.local.setDefaultPushGuard(${JSON.stringify(folder)}, true)`,
			);
			await app.send(third);
			await waitUntil(
				"a second card",
				async () =>
					(await app.c.eval<number>(
						`document.querySelectorAll('${CARD}').length`,
						false,
					)) === 2,
			);
			if (remote.subject() !== "add two.txt")
				wrong.push("the third push reached main without approval");
			expect(wrong).toEqual([]);
		},
		{ repos: ["pusher"] },
	));

test("an approval request that cannot be shown says so in the chat", () =>
	journey(
		context,
		"push-approval-not-shown",
		async (app) => {
			remoteOnDisk(app);
			await app.addProjectFromFolder();
			const ask = "Ask for approval with nothing to approve";
			app.model.script = (request) => {
				if (!request.lastUser.includes(ask)) return undefined;
				if (request.toolsSince === 0)
					return {
						tool: {
							name: "request_push_approval",
							input: { repo: REPOSITORY, branch: "main", summary: "Nothing" },
						},
					};
				return { text: "DONE-ASKING" };
			};
			const { chatId } = await app.startChat(ask);
			await app.waitForState(chatId, "idle", 60_000);
			await waitUntil("the plain message", async () =>
				app.c.eval<boolean>(
					`document.body.innerText.includes('approval card could not be shown')`,
					false,
				),
			);
		},
		{ repos: ["pusher"] },
	));
