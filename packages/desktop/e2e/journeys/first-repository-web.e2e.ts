import { expect, inject, test } from "vitest";
import { journey } from "../harness";
import { WebPage } from "../web";

const context = inject("e2e");

// 2026-12-28: on the web, a new person's repository list opened under a
// message box at the bottom of the screen and had no height, so nobody could
// choose one; and Send stayed grey, with no word of why.
test("on the web, a new person sees and can choose a repository, and Send says what is missing", () =>
	journey(context, "first-repository-web", async () => {
		const web = await WebPage.open({ ...context, cookie: context.cookieNew });
		try {
			const { page } = web;
			// GitHub's answer (the stack has no GitHub): an account with two repositories.
			await page.route("**/api/github/repositories", (route) =>
				route.request().method() === "GET"
					? route.fulfill({
							json: {
								installationUrl: "https://github.com/apps/ytimesy",
								repositories: [
									"maya/shop-app",
									"maya/docs",
									// Enough to scroll on a phone.
									...Array.from(
										{ length: 20 },
										(_, n) => `maya/tool-${n + 10}`,
									),
								].map((fullName, index) => ({
									installationId: 1,
									repositoryId: index + 1,
									fullName,
									owner: "maya",
									name: fullName.split("/")[1],
									defaultBranch: "main",
									private: false,
								})),
							},
						})
					: route.continue(),
			);
			for (const size of [
				{ width: 1440, height: 900 },
				{ width: 390, height: 844 },
			]) {
				const at = `${size.width}x${size.height}`;
				await page.setViewportSize(size);
				await page.reload({ waitUntil: "domcontentloaded" });
				await web.openSidebar();
				await page.getByRole("button", { name: "New project" }).first().click();
				const row = page
					.locator(".project-picker-choice", { hasText: "shop-app" })
					.first();
				const { ok } = await web.until(
					// What a finger or the mouse would hit in the middle of the row.
					() =>
						row.evaluate((element) => {
							const box = element.getBoundingClientRect();
							const x = box.x + box.width / 2;
							const y = box.y + box.height / 2;
							return (
								box.x >= 0 &&
								box.right <= window.innerWidth &&
								element.contains(document.elementFromPoint(x, y))
							);
						}),
					Boolean,
					20_000,
				);
				await web.keepEvidence(`first-repository-${at}`);
				expect(ok, `the repository can be pressed at ${at}`).toBe(true);
				// The cookie banner over the bottom of the page: the last one is
				// reachable too. It shows by region, so its place is taken here.
				await page.evaluate(() => {
					document.querySelector("[data-consent-banner]")?.remove();
					const wide = window.innerWidth >= 1024;
					const banner = document.createElement("div");
					banner.id = "test-banner";
					banner.style.cssText = `position:fixed;z-index:260;bottom:16px;height:120px;right:16px;${wide ? "width:340px" : "left:16px"}`;
					document.body.append(banner);
					document.documentElement.style.setProperty(
						"--consent-banner-height",
						wide ? "0px" : "136px",
					);
				});
				const last = page
					.locator(".project-picker-choice", { hasText: "tool-29" })
					.first();
				const reached = await web.until(
					() =>
						last.evaluate((element) => {
							element.scrollIntoView({ block: "nearest" });
							const box = element.getBoundingClientRect();
							return element.contains(
								document.elementFromPoint(
									box.x + box.width / 2,
									box.y + box.height / 2,
								),
							);
						}),
					Boolean,
					10_000,
				);
				await web.keepEvidence(`last-repository-${at}`);
				expect(reached.ok, `the last repository can be pressed at ${at}`).toBe(
					true,
				);
				await page.evaluate(() => {
					document.getElementById("test-banner")?.remove();
					document.documentElement.style.removeProperty(
						"--consent-banner-height",
					);
				});
				await page.keyboard.press("Escape");

				await page.locator("textarea").first().fill("Fix the login button");
				const send = page.locator('[data-control="send"]').first();
				const pressable = await web.until(
					() => send.isEnabled(),
					Boolean,
					10_000,
				);
				expect(pressable.ok, `Send takes a press at ${at}`).toBe(true);
				await send.click();
				expect(
					await web.shows("Choose a repository and I"),
					`Send says what is missing at ${at}`,
				).toBe(true);
				expect(await page.locator("textarea").first().inputValue()).toBe(
					"Fix the login button",
				);
				// What it waits for is still said after a reload, and only that.
				await page.reload({ waitUntil: "domcontentloaded" });
				expect(
					await web.shows("Choose a repository and I"),
					`still said after a reload at ${at}`,
				).toBe(true);
				expect(
					await page.getByText("Connect a plan to run it").count(),
					"one step at a time",
				).toBe(0);
				await page.evaluate(() => window.sessionStorage.clear());
			}
		} catch (error) {
			await web.keepEvidence("first-repository-web");
			throw error;
		} finally {
			await web.close();
		}
	}));
