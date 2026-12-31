import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";
import { waitUntil } from "../mods";
import { WebPage } from "../web";

const context = inject("e2e");

// 2026-12-29: a new chat had the project, the branch, the setup and the place
// in one row over the message box, and new people did not know what to choose.
// The project is now in the headline and the rest is one line under the box.

/** The new chat's screen: the headline, and which side of the box each control is on. */
const SCREEN = `(() => {
	const box = document.querySelector('.session-composer')?.getBoundingClientRect();
	const side = (selector) => {
		const shown = [...document.querySelectorAll(selector)].find((e) => e.getClientRects().length);
		if (!shown || !box) return null;
		return shown.getBoundingClientRect().bottom <= box.top ? 'above' : 'below';
	};
	return {
		headline: document.querySelector('.new-chat-headline h2')?.innerText.replace(/\\s+/g, ' ').trim() ?? null,
		project: side('.new-chat-headline .project-select, .new-chat-headline .local-folder-chip'),
		row: side('.session-context'),
		// The project's name reads as part of the sentence.
		oneSize: new Set(['h2', 'h2 button span'].map((s) => {
			const e = document.querySelector('.new-chat-headline ' + s);
			return e && getComputedStyle(e).fontSize;
		})).size === 1,
	};
})()`;
type Screen = {
	readonly headline: string | null;
	readonly project: string | null;
	readonly row: string | null;
	readonly oneSize: boolean;
};
const ASKED = {
	headline: "What should we build in shop-app",
	project: "above",
	row: "below",
	oneSize: true,
};

test("a new chat on the Mac asks what to build in the project, and the headline goes once it starts", () =>
	journey(
		context,
		"first-screen-mac",
		async (app: Desktop) => {
			await app.addProjectFromFolder();
			let seen: Screen | null = null;
			await waitUntil(async () => {
				seen = await app.c.eval<Screen>(SCREEN, false);
				// The app names the added folder a moment after its store has it.
				return seen.headline === ASKED.headline && seen.row !== null;
			}, "the headline to name the added folder");
			await app.shot("first-screen-mac");
			expect(seen).toEqual(ASKED);
			const chat = await app.startChat("Write the release notes", {
				folder: "shop-app",
			});
			await app.waitForReply(chat.chatId, "Write the release notes");
			expect((await app.c.eval<Screen>(SCREEN, false)).headline).toBeNull();
			await app.shot("first-screen-started");
		},
		{ repos: ["shop-app"] },
	));

test("on the web the project is chosen in the headline, on a computer and on a phone", () =>
	journey(
		context,
		"first-screen-web",
		async (app) => {
			await app.addProjectFromFolder();
			const chat = await app.startChat("Write the release notes", {
				folder: "shop-app",
			});
			await app.waitForReply(chat.chatId, "Write the release notes");
			const web = await WebPage.open(context);
			const { page } = web;
			try {
				for (const size of [
					{ width: 1440, height: 900 },
					{ width: 390, height: 844 },
				]) {
					const at = `${size.width}`;
					await page.setViewportSize(size);
					await page.reload({ waitUntil: "domcontentloaded" });
					await web.openSidebar();
					await page
						.getByRole("button", { name: /^New (chat|thread)/ })
						.first()
						.click();
					const { ok, last } = await web.until(
						() => page.evaluate<Screen>(SCREEN),
						(screen) => Boolean(screen.headline) && screen.project === "above",
						15_000,
					);
					await web.keepEvidence(`first-screen-web-${at}`);
					expect(ok, `${at}: ${JSON.stringify(last)}`).toBe(true);
					expect(last?.row, at).not.toBe("above");
					expect(last?.oneSize, at).toBe(true);
					await page.locator(".new-chat-headline button").first().click();
					const menu = page.locator(".project-picker").first();
					await menu.waitFor();
					const placed = await web.until(
						() => menu.boundingBox(),
						(box) =>
							Boolean(
								box &&
									box.x >= 0 &&
									box.x + box.width <= size.width &&
									box.y >= 0 &&
									box.y + box.height <= size.height,
							),
						5_000,
					);
					await web.keepEvidence(`first-screen-menu-${at}`);
					expect(placed.ok, `${at}: ${JSON.stringify(placed.last)}`).toBe(true);
					await page.keyboard.press("Escape");
				}
			} finally {
				await web.close();
			}
		},
		{ repos: ["shop-app"] },
	));
