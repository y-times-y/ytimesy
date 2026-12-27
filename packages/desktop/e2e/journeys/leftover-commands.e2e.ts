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

// A person's report (2026-12-26): eight background commands listed in a chat,
// seven of them over for up to 22 minutes, and processes of closed apps still
// running days later. The list was made from the messages on screen, and a CLI
// goes on by itself once its app is gone.

const START = `Start the dev server ${CLAUDE_DEV_SERVER}`;

const list = (app: Desktop) =>
	app.c.eval<string>(
		`(document.querySelector('.agent-panel .agent-panel-summary')?.textContent ?? '').trim().slice(0, 300)`,
		false,
	);
const until = async (what: string, check: () => Promise<boolean>) => {
	const end = Date.now() + 15_000;
	while (!(await check())) {
		if (Date.now() > end) throw new Error(`Never saw: ${what}`);
		await delay(200);
	}
};
const running = async (app: Desktop) =>
	/1 background running/i.test(await list(app));
const serverPid = (app: Desktop) => {
	const file = join(app.home, CLAUDE_DEV_SERVER_PID_FILE);
	return existsSync(file) ? Number(readFileSync(file, "utf8")) : 0;
};
const alive = (pid: number) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};

test("a command started many turns ago is listed while it runs, and leaves the list when it ends", () =>
	journey(
		context,
		"leftover-command-listed",
		async (app) => {
			await app.addProjectFromFolder();
			const { chatId } = await app.startChat(START, { source: "claude-code" });
			await app.waitForState(chatId, "idle", 30_000);
			const pid = serverPid(app);
			expect(alive(pid)).toBe(true);
			for (let turn = 1; turn <= 11; turn++) {
				const said = `Message number ${turn} of eleven`;
				await app.send(said);
				await app.waitForReply(chatId, said);
				await app.waitForState(chatId, "idle", 15_000);
			}
			// The page now holds the last turns only: the card is not among them.
			await app.reload();
			await until("the chat", async () =>
				(await app.c.eval<string>("document.body.innerText", false)).includes(
					"Message number 11",
				),
			);
			await until("the old command in the list", () => running(app));
			await app.shot("listed-after-reload");

			// The turns above are read and kept on screen, with the card as it was.
			await until("the first message", async () => {
				await app.c.eval(
					`for (const el of document.querySelectorAll('*')) if (el.scrollHeight > el.clientHeight + 50 && /auto|scroll/.test(getComputedStyle(el).overflowY) && el.innerText?.includes('Message number')) el.scrollTop = 0`,
					false,
				);
				await delay(300);
				return (
					await app.c.eval<string>("document.body.innerText", false)
				).includes("Start the dev server");
			});
			const row = `document.querySelector('.agent-panel .agent-row-stop')`;
			await app.c.eval(
				`document.querySelector('.agent-panel .agent-panel-summary')?.click()`,
				false,
			);
			await until("Stop on its row", () =>
				app.c.eval<boolean>(`Boolean(${row})`, false),
			);
			await app.c.eval(`${row}.click()`, false);
			await until("the server to end", async () => !alive(pid));
			await until("the list without it", async () => !(await running(app)));
			// It stays gone through another turn.
			const after = "Sent after it was stopped";
			await app.send(after);
			await app.waitForReply(chatId, after);
			await delay(1000);
			expect(await running(app)).toBe(false);
			await app.shot("gone-after-stop");
		},
		{ repos: ["dev-app"], claudeCode: true },
	));

test("an app that is force-quit takes the commands it left running with it", () =>
	journey(
		context,
		"leftover-command-force-quit",
		async (app) => {
			await app.addProjectFromFolder();
			const { chatId } = await app.startChat(START, { source: "claude-code" });
			await app.waitForState(chatId, "idle", 30_000);
			await until("the command in the list", () => running(app));
			const pid = serverPid(app);
			expect(alive(pid)).toBe(true);
			await app.forceQuit(() =>
				until("the server to end with no app open", async () => !alive(pid)),
			);
			await app.openThread(chatId);
			await until("the list without it", async () => !(await running(app)));
		},
		{ repos: ["dev-app"], claudeCode: true },
	));
