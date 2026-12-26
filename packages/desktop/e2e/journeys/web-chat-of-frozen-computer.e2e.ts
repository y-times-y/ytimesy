import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { cloudProjectOn } from "../cloud-project";
import { journey } from "../harness";
import { WebPage } from "../web";

const context = inject("e2e");

// Seen on CI on a slow Mac (local-chat-cloud-project-model): the computer did
// not answer in time while a browser opened its chat. The server keeps an empty
// record behind a computer's chat whose repository is also a cloud project, and
// the page took that for the chat: an empty "new chat" box, set to run in the
// cloud, that stayed after the computer was back.
test("a computer's chat opened in a browser while the computer does not answer is never an empty new chat, and shows once it answers", () =>
	journey(
		context,
		"web-chat-of-frozen-computer",
		async (app) => {
			const cloud = await cloudProjectOn(context, "gpt-6.2-sol");
			let web: WebPage | null = null;
			let frozen: string[] = [];
			const thaw = () => {
				if (frozen.length) execFileSync("kill", ["-CONT", ...frozen]);
				frozen = [];
			};
			try {
				execFileSync(
					"git",
					[
						"remote",
						"add",
						"origin",
						`https://github.com/${cloud.repository}.git`,
					],
					{ cwd: app.repos["pelican-app"] as string },
				);
				await app.reload();
				const chat = await app.startChatInAddedFolder("Remember PELICAN", {
					source: "claude-code",
					model: 1,
				});
				await app.waitForReply(chat.chatId, "Remember PELICAN");
				await delay(3000);
				await cloud.db.query("update local_device set remote_starts = true");
				web = await WebPage.open(context);
				const { page } = web;
				await web.openSidebar();
				const row = page
					.locator(
						`li.sidebar-chat-row[data-chat-id="${chat.chatId}"] button.sidebar-chat`,
					)
					.first();
				await row.waitFor({ timeout: 60_000 });
				await page.reload();
				await row.waitFor({ timeout: 60_000 });
				// The app and every process of it stop answering, for longer than a read waits.
				frozen = execFileSync("pgrep", ["-f", app.dir], { encoding: "utf8" })
					.split("\n")
					.filter(Boolean);
				execFileSync("kill", ["-STOP", ...frozen]);
				await row.click();
				const newChatBox = page.locator("[data-kind=where-it-runs]");
				for (let second = 0; second < 20; second++) {
					await delay(1000);
					expect(
						await newChatBox.count(),
						`the new chat's place, ${second + 1} s after the click`,
					).toBe(0);
				}
				thaw();
				expect(
					await web.shows("Echo: Remember PELICAN", 60_000),
					"the chat, once the computer answers",
				).toBe(true);
				expect(await web.composerModel(), "its model").toBe(chat.model);
			} catch (error) {
				await web?.keepEvidence("web-chat-of-frozen-computer");
				throw error;
			} finally {
				thaw();
				await web?.close();
				await cloud.undo();
			}
		},
		{ repos: ["pelican-app"], claudeCode: true },
	));

test("a computer's chat opened before the browser knows it is on a computer stops looking like an empty new chat once it knows, and shows once the computer answers", () =>
	journey(
		context,
		"web-chat-known-late",
		async (app) => {
			const cloud = await cloudProjectOn(context, "gpt-6.2-sol");
			let web: WebPage | null = null;
			let frozen: string[] = [];
			const thaw = () => {
				if (frozen.length) execFileSync("kill", ["-CONT", ...frozen]);
				frozen = [];
			};
			try {
				execFileSync(
					"git",
					[
						"remote",
						"add",
						"origin",
						`https://github.com/${cloud.repository}.git`,
					],
					{ cwd: app.repos["pelican-app"] as string },
				);
				await app.reload();
				const chat = await app.startChatInAddedFolder("Remember PELICAN", {
					source: "claude-code",
					model: 1,
				});
				await app.waitForReply(chat.chatId, "Remember PELICAN");
				await delay(3000);
				await cloud.db.query("update local_device set remote_starts = true");
				web = await WebPage.open(context);
				const { page } = web;
				await web.openSidebar();
				const row = page
					.locator(
						`li.sidebar-chat-row[data-chat-id="${chat.chatId}"] button.sidebar-chat`,
					)
					.first();
				await row.waitFor({ timeout: 60_000 });
				// The computer's list has come to this browser, but the page gets it only after the click.
				let deliver: () => void = () => undefined;
				const clicked = new Promise<void>((done) => {
					deliver = done;
				});
				await page.route("**/api/local-live/computer", async (route) => {
					const response = await route.fetch().catch(() => null);
					await clicked;
					if (response)
						await route.fulfill({ response }).catch(() => undefined);
					else await route.abort().catch(() => undefined);
				});
				await page.reload();
				await row.waitFor({ timeout: 60_000 });
				await delay(3000);
				// The app and every process of it stop answering, for longer than a read waits.
				frozen = execFileSync("pgrep", ["-f", app.dir], { encoding: "utf8" })
					.split("\n")
					.filter(Boolean);
				execFileSync("kill", ["-STOP", ...frozen]);
				await row.click();
				const newChatBox = page.locator("[data-kind=where-it-runs]");
				await delay(1500);
				console.log(
					`[e2e] before the list: ${await newChatBox.count()} new chat box`,
				);
				deliver();
				await delay(1000);
				for (let second = 0; second < 10; second++) {
					await delay(1000);
					expect(
						await newChatBox.count(),
						`the new chat's place, ${second + 1} s after the click`,
					).toBe(0);
				}
				thaw();
				expect(
					await web.shows("Echo: Remember PELICAN", 60_000),
					"the chat, once the computer answers",
				).toBe(true);
				expect(await web.composerModel(), "its model").toBe(chat.model);
			} catch (error) {
				await web?.keepEvidence("web-chat-known-late");
				throw error;
			} finally {
				thaw();
				await web?.close();
				await cloud.undo();
			}
		},
		{ repos: ["pelican-app"], claudeCode: true },
	));
