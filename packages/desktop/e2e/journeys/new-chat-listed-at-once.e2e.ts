import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { journey } from "../harness";

const context = inject("e2e");

// A new chat on this computer stood in the sidebar as "New session" under the
// project that was open before, until the page's next look at the computer's
// list, up to 5 s later. Here that look comes once in ten minutes: its title
// and project must come from the send itself.

const FIRST = "Write the release notes";

test("a new chat on this computer is listed under its own title and project as soon as its first message is taken", () =>
	journey(
		context,
		"new-chat-listed-at-once",
		async (app) => {
			await app.addProjectFromFolder();
			await app.c.send("Page.enable");
			await app.c.send("Page.addScriptToEvaluateOnNewDocument", {
				source: `{
					const every = window.setInterval.bind(window);
					window.setInterval = (run, ms, ...rest) => {
						if (ms === 5000) window.__slowedLooks = (window.__slowedLooks ?? 0) + 1;
						return every(run, ms === 5000 ? 600000 : ms, ...rest);
					};
				}`,
			});
			await app.reload();
			const slowed = "window.__slowedLooks ?? 0";
			expect(await app.c.eval<number>(slowed, false)).toBeGreaterThan(0);

			const release = app.model.hold(FIRST);
			const { chatId } = await app.startChat(FIRST);
			await app.waitForState(chatId, "running", 30_000);
			const row = () =>
				app.c.eval<string>(
					`document.querySelector('li.sidebar-chat-row[data-chat-id="${chatId}"]')?.innerText ?? ''`,
					false,
				);
			const end = Date.now() + 3000;
			let shown = await row();
			while (!shown.includes("shop-app") && Date.now() < end) {
				await delay(100);
				shown = await row();
			}
			expect(shown).toContain(FIRST);
			expect(shown).toContain("shop-app");
			expect(await app.groupOf(chatId)).toBe("working");
			release();
			await app.waitForReply(chatId, FIRST);
		},
		{ repos: ["shop-app"] },
	));
