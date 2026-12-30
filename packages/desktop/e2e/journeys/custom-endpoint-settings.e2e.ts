import { expect, inject, test } from "vitest";
import { journey } from "../harness";
import { WebPage } from "../web";

const context = inject("e2e");

// 2026-12-29: a person added their own model endpoint, and each message to it
// failed as "This API key can't use the selected model". Settings now says at
// once when cloud chats cannot call an address, and why.
test("Settings says why an endpoint's address cannot work, and lets a public one be saved", () =>
	journey(context, "custom-endpoint-settings", async () => {
		const web = await WebPage.open({ ...context });
		try {
			const { page } = web;
			for (const size of [
				{ width: 1440, height: 900 },
				{ width: 390, height: 844 },
			]) {
				const at = `${size.width}x${size.height}`;
				await page.setViewportSize(size);
				await page.reload({ waitUntil: "domcontentloaded" });
				await web.openSidebar();
				await page.locator("button.sidebar-account:visible").first().click();
				await page
					.locator(".settings-nav button", { hasText: /agents/i })
					.first()
					.click();
				await page.getByRole("button", { name: "Add API key" }).click();
				await page.getByRole("button", { name: "Custom endpoint" }).click();
				const address = page.getByPlaceholder("https://gateway.example.com/v1");
				const save = page.getByRole("button", { name: "Save key" });
				await page.locator('input[type="password"]').fill("sk-test-key-1");
				const form = page.locator("form.settings-form-grid");
				for (const [typed, said] of [
					["http://localhost:11434/v1", /can't reach your computer/],
					["https://8.8.8.8/v1", /domain name/],
					["https://edge.ytimesy.com/v1", /ytimesy's own/],
				] as const) {
					await address.fill(typed);
					await expect
						.poll(() => form.getByRole("alert").innerText(), at)
						.toMatch(said);
					expect(await save.isDisabled(), `${at} ${typed}`).toBe(true);
				}
				expect(
					await form
						.locator('.provider-choice[aria-pressed="true"]')
						.allInnerTexts(),
				).toEqual(["Custom endpoint"]);
				// The outline of the choice before fades out.
				await page.waitForTimeout(300);
				if (process.env.E2E_SHOTS)
					await page.screenshot({
						path: `${process.env.E2E_SHOTS}/custom-endpoint-${size.width}.png`,
					});
				await address.fill("https://gateway.example.com/v1");
				await expect.poll(() => form.getByRole("alert").count(), at).toBe(0);
				expect(await save.isEnabled(), at).toBe(true);
			}
		} finally {
			await web.close();
		}
	}));
