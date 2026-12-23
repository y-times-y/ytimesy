import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import {
	CLAUDE_DEV_SERVER,
	CLAUDE_DEV_SERVER_PID_FILE,
	type Desktop,
	journey,
} from "../harness";

const context = inject("e2e");

// A person's report (desktop beta.9): Claude Code left a dev server running in
// the background, its reply was done, and the chat stayed Working: a message
// queued behind that turn could never start. A command that never ends must
// not hold the turn: the chat leaves Working, the message runs at once, the
// server lives on, shows as running, can be stopped, and dies with the app.

const STOP = `Boolean(document.querySelector('button.session-send[aria-label="Stop"]')?.getClientRects().length)`;

const agentsList = (app: Desktop) =>
	app.c.eval<string>(
		`(document.querySelector('.agent-panel .agent-panel-summary')?.textContent ?? '').trim().slice(0, 300)`,
		false,
	);

async function until(what: string, check: () => Promise<boolean>, ms = 15_000) {
	const end = Date.now() + ms;
	while (!(await check())) {
		if (Date.now() > end) throw new Error(`Never saw: ${what}`);
		await delay(200);
	}
}

const alive = (pid: number) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};

const serverPid = (app: Desktop) => {
	const file = join(app.home, CLAUDE_DEV_SERVER_PID_FILE);
	return existsSync(file) ? Number(readFileSync(file, "utf8")) : 0;
};

test("Claude Code leaves a dev server running: the chat leaves Working, the queued message starts at once, the server shows as running and stays up until it is stopped", () =>
	journey(
		context,
		"dev-server-left-running",
		async (app) => {
			await app.addProjectFromFolder();
			const { chatId } = await app.startChat("What is in this folder?", {
				source: "claude-code",
			});
			await app.waitForReply(chatId, "What is in this folder?");

			const ask = `Start the dev server ${CLAUDE_DEV_SERVER}`;
			const queued = "Queued behind the dev server";
			const release = app.model.hold(ask);
			await app.send(ask);
			await app.waitForState(chatId, "running", 30_000);
			await app.send(queued);
			await delay(1500);
			expect(app.model.requestsFor(queued), "ran too early").toEqual([]);
			release();
			await until(
				"the queued message's own turn",
				async () => app.model.requestsFor(queued).length > 0,
			);
			await app.waitForReply(chatId, queued, 45_000);
			await app.waitForState(chatId, "idle", 15_000);
			await until("Stop gone", async () => !(await app.c.eval(STOP, false)));

			const pid = serverPid(app);
			expect(pid, "the server was started").toBeGreaterThan(0);
			expect(alive(pid), "the server is still up").toBe(true);
			await until("the server in the agents list", async () =>
				/1 background running/i.test(await agentsList(app)),
			);
			await app.shot("dev-server-running");

			// The person stops it from its row.
			await app.c.eval(
				`document.querySelector('.agent-panel .agent-panel-summary')?.click()`,
				false,
			);
			const ROW_STOP = `document.querySelector('.agent-panel .agent-row-stop')`;
			await until("Stop on its row", () =>
				app.c.eval<boolean>(`Boolean(${ROW_STOP})`, false),
			);
			await app.shot("dev-server-row");
			await app.c.eval(`${ROW_STOP}.click()`, false);
			await until("the server to end", async () => !alive(pid));
			await until(
				"the list without it",
				async () => !/background running/i.test(await agentsList(app)),
			);
			// Stopping it is the person's: the agent is not woken about it.
			await delay(5000);
			expect(app.model.requestsFor("Background command")).toEqual([]);

			const after = "Sent after the server was stopped";
			await app.send(after);
			await app.waitForReply(chatId, after);
			const { toasts, pageErrors } = await app.problems();
			expect(toasts).toEqual([]);
			expect(pageErrors).toEqual([]);
		},
		{ repos: ["dev-app"], claudeCode: true },
	));

// The same person, later: that turn was stopped with its dev server, and the
// next message ("can you delete this") ended with no answer at all: the CLI
// first ends an empty run about the command it lost, then answers.
test("Claude Code, a turn stopped with its dev server running: the next message is answered", () =>
	journey(
		context,
		"dev-server-turn-stopped",
		async (app) => {
			await app.addProjectFromFolder();
			const { chatId } = await app.startChat("What is in this folder?", {
				source: "claude-code",
			});
			await app.waitForReply(chatId, "What is in this folder?");
			const ask = `Start the dev server ${CLAUDE_DEV_SERVER}`;
			const release = app.model.hold(ask);
			try {
				await app.send(ask);
				await until("the server started", async () => serverPid(app) > 0);
				await delay(1500);
				await app.c.eval(
					`document.querySelector('button.session-send[aria-label="Stop"]')?.click()`,
					false,
				);
				await app.waitForState(chatId, "idle", 20_000);
				await until("the server gone", async () => !alive(serverPid(app)));
				const next = "Can you delete this";
				await app.send(next);
				await app.waitForReply(chatId, next, 30_000);
				const { toasts, pageErrors } = await app.problems();
				expect(toasts).toEqual([]);
				expect(pageErrors).toEqual([]);
			} finally {
				release();
			}
		},
		{ repos: ["dev-app"], claudeCode: true },
	));

test("Claude Code leaves a dev server running: quitting the app ends it, and the chat does not show it as running afterwards", () =>
	journey(
		context,
		"dev-server-quit",
		async (app) => {
			await app.addProjectFromFolder();
			const { chatId } = await app.startChat(
				`Start the dev server ${CLAUDE_DEV_SERVER}`,
				{ source: "claude-code" },
			);
			await app.waitForState(chatId, "idle", 30_000);
			const pid = serverPid(app);
			expect(alive(pid), "up while the app runs").toBe(true);
			await app.restart();
			await until("the server to end with the app", async () => !alive(pid));
			await app.openThread(chatId);
			await until(
				"the list without it",
				async () => !/background running/i.test(await agentsList(app)),
			);
			const after = "Sent after the restart";
			await app.send(after);
			await app.waitForReply(chatId, after);
		},
		{ repos: ["dev-app"], claudeCode: true },
	));
