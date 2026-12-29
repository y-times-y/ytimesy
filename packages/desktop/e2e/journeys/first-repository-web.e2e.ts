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
								repositories: ["maya/shop-app", "maya/docs"].map(
									(fullName, index) => ({
										installationId: 1,
										repositoryId: index + 1,
										fullName,
										owner: "maya",
										name: fullName.split("/")[1],
										defaultBranch: "main",
										private: false,
									}),
								),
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
				const open = page.locator(".project-select").first();
				await open.waitFor();
				const row = page
					.locator(".project-picker-choice", { hasText: "shop-app" })
					.first();
				const { ok } = await web.until(
					async () => {
						if (!(await page.locator(".project-picker").count()))
							await open.click();
						// What a finger or the mouse would hit in the middle of the row.
						return row.evaluate((element) => {
							const box = element.getBoundingClientRect();
							const x = box.x + box.width / 2;
							const y = box.y + box.height / 2;
							return (
								box.x >= 0 &&
								box.right <= window.innerWidth &&
								element.contains(document.elementFromPoint(x, y))
							);
						});
					},
					Boolean,
					20_000,
				);
				await web.keepEvidence(`first-repository-${at}`);
				expect(ok, `the repository can be pressed at ${at}`).toBe(true);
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
