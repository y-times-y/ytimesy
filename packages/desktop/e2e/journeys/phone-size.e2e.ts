import { expect, inject, test } from "vitest";
import { journey } from "../harness";
import { WebPage } from "../web";

const context = inject("e2e");

// 2026-12-28, the first walk of the web app at a phone's size: the sidebar
// stayed over the chat it had just opened, and the menus above the composer
// ran off the right edge.
test("on a phone-sized screen a chat opened from the sidebar is in view, and the menus stay on the screen", () =>
	journey(
		context,
		"phone-size",
		async (app) => {
			let web: WebPage | null = null;
			try {
				await app.addProjectFromFolder();
				const chat = await app.startChat("Write the release notes", {
					folder: "shop-app",
				});
				await app.waitForReply(chat.chatId, "Write the release notes");
				web = await WebPage.open(context);
				const { page } = web;
				await page.setViewportSize({ width: 390, height: 844 });
				const sidebar = () =>
					page.evaluate(() => document.documentElement.dataset.sidebar ?? "");
				const closes = async (what: string) =>
					expect(
						(await web?.until(sidebar, (state) => state !== "open", 10_000))
							?.last,
						`the sidebar after ${what}`,
					).not.toBe("open");

				await web.openSidebar();
				expect(await web.row(chat.chatId)).not.toBeNull();
				await page
					.locator(`li.sidebar-chat-row[data-chat-id="${chat.chatId}"]`)
					.first()
					.click();
				await closes("opening a chat");
				expect(await web.shows("Echo: Write the release notes")).toBe(true);

				await web.openSidebar();
				await page
					.getByRole("button", { name: /^New (chat|thread)/ })
					.first()
					.click();
				await closes("New chat");

				for (const menu of [".project-select", ".base-branch-select"]) {
					const button = page.locator(menu).first();
					if (!(await button.isVisible().catch(() => false))) {
						expect(menu, "only the branch menu may be absent").toBe(
							".base-branch-select",
						);
						continue;
					}
					await button.click();
					const list = page.locator(".project-picker").first();
					await list.waitFor();
					const { ok, last } = await web.until(
						() => list.boundingBox(),
						(box) => Boolean(box && box.x >= 0 && box.x + box.width <= 390),
						5_000,
					);
					expect(ok, `${menu} on the screen: ${JSON.stringify(last)}`).toBe(
						true,
					);
					await page.keyboard.press("Escape");
					await list.waitFor({ state: "hidden" });
				}
			} catch (error) {
				await web?.keepEvidence("phone-size");
				throw error;
			} finally {
				await web?.close();
			}
		},
		{ repos: ["shop-app"] },
	));
