import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { journey } from "../harness";

const context = inject("e2e");
let crashFile = "";

// The owner's report (2026-12-26): on a Mac under heavy load every working
// chat left the sidebar and only cloud chats stayed. The page asks the app for
// its chats every few seconds; no answer in time was taken for "no chats".
test("while the computer does not answer, its chats stay in the sidebar", () =>
	journey(
		context,
		"chats-stay-listed",
		async (app) => {
			await app.addProjectFromFolder();
			const chat = await app.startChat("Write the release notes", {
				folder: "shop-app",
			});
			await app.waitForReply(chat.chatId, "Write the release notes");
			await app.openSidebar();
			const row = `.sidebar-chat-row[data-chat-id="${chat.chatId}"], [data-chat-id="${chat.chatId}"]`;
			expect(
				await app.c.eval<boolean>(
					`Boolean(document.querySelector(${JSON.stringify(row)}))`,
					false,
				),
				"the chat is listed",
			).toBe(true);
			await app.c.eval(
				`(() => { window.rowLooks = { there: 0, gone: 0 }; setInterval(() => { window.rowLooks[document.querySelector(${JSON.stringify(row)}) ? "there" : "gone"]++; }, 50); })()`,
				false,
			);
			// The app gives no list for six seconds: longer than the page waits between reads.
			writeFileSync(crashFile, "");
			const end = Date.now() + 10_000;
			while (existsSync(crashFile) && Date.now() < end) await delay(100);
			await delay(9_000);
			const looks = await app.c.eval<{ there: number; gone: number }>(
				"window.rowLooks",
				false,
			);
			expect(
				looks.gone,
				`looks without the chat (${looks.there} with it)`,
			).toBe(0);
			expect(looks.there).toBeGreaterThan(20);
		},
		{
			repos: ["shop-app"],
			env: (dir) => {
				crashFile = join(dir, "crash-runner");
				return {
					YTIMESY_DEV_CRASH_RUNNER_FILE: crashFile,
					YTIMESY_DEV_RUNNER_RESTART_DELAY_MS: "6000",
				};
			},
		},
	));
