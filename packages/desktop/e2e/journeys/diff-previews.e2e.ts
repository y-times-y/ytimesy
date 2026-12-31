import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { journey } from "../harness";
import { eventually } from "../move";

const context = inject("e2e");

// The owner's report (2026-12-27): a page with an embedded font and a new video
// both said "No diff preview for this file."

const SHOWN = `document.querySelector('.diff-inspector')?.innerText ?? ''`;

test("a page with an embedded font shows its edits, and a video says what it is and plays", () =>
	journey(
		context,
		"diff-previews",
		async (app) => {
			await app.addProjectFromFolder();
			const ask = "Make the page and the video";
			app.model.script = (request) =>
				request.lastUser.includes(ask) && request.toolsSince === 0
					? {
							tool: {
								name: "bash",
								input: {
									command: `node -e 'const fs=require("fs");fs.writeFileSync("page.html","<style>\\n"+"A".repeat(75000)+"\\n</style>\\n<h1>New title</h1>\\n");fs.writeFileSync("clip.mp4",Buffer.alloc(2097152))'`,
								},
							},
						}
					: undefined;
			const { chatId } = await app.startChat(ask, { folder: "shop-app" });
			await app.waitForReply(chatId, ask, 90_000);

			const page = <T>(code: string) => app.c.eval<T>(code, false);
			await page(
				`(() => { const t = document.querySelector('.workspace-inspector-toggle'); if (t?.getAttribute('aria-expanded') !== 'true') t?.click(); })()`,
			);
			await delay(400);
			await page(
				`(() => { const t = document.querySelector('.inspector-new-tab'); t.focus(); t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`,
			);
			await delay(400);
			await page(
				`[...document.querySelectorAll('.inspector-view-menu [role="menuitem"]')].find((e) => e.textContent.trim().startsWith('Diff'))?.click()`,
			);
			await eventually(
				() => page<boolean>(`(${SHOWN}).includes('page.html')`),
				"the changed files in Diff",
			);
			await page(
				`document.querySelectorAll('.diff-file:not([open]) > summary').forEach((e) => e.click())`,
			);
			await delay(500);
			const shown = await page<string>(SHOWN);
			expect(shown).toContain("<h1>New title</h1>");
			expect(shown).toMatch(/A{500}… \(74500 more characters\)/);
			expect(shown).toMatch(/Video, 2\.0 MB\s+Play/);
			expect(shown).not.toContain("No diff preview");

			// The button's way into the app, without starting a player here.
			const { folder } = (await app.chats()).find(
				(chat) => chat.id === chatId,
			) as unknown as { folder: string };
			expect(
				await app.c.eval<string>(
					`window.ytimesyDesktop.local.openChatFile(${JSON.stringify(folder)}, ${JSON.stringify(chatId)}, 'gone.mp4').then(() => 'opened', (e) => e.message)`,
				),
			).toContain("no longer there");
		},
		{ repos: ["shop-app"] },
	));
