import { join } from "node:path";
import { expect, inject, test } from "vitest";
import { journey } from "../harness";

const context = inject("e2e");

// 2026-12-31: a person on Stable read "beta" in the app's version, and the only
// way to early access was a menu few people open.
test("without early access nothing says beta, and Settings turns early access on and off", () =>
	journey(
		context,
		"early-access-switch",
		async (app) => {
			const { c } = app;
			const text = () =>
				c.eval<string>(
					`document.querySelector('[data-kind="app-updates"]')?.innerText ?? ""`,
				);
			const channel = () =>
				c.eval<string>(
					"window.ytimesyDesktop.about().then((about) => about.channel)",
				);
			const on = () =>
				c.eval<string | null>(
					`document.querySelector('[role="switch"][aria-label="Early access"]')?.getAttribute("aria-checked") ?? null`,
				);
			const flip = () =>
				c.eval(
					`document.querySelector('[role="switch"][aria-label="Early access"]').click()`,
				);
			await expect
				.poll(() => c.eval<string>("document.body.innerText"), {
					timeout: 60_000,
				})
				.toContain("Update ready: ytimesy 9.9.9");
			expect(await c.eval<string>("document.body.innerText")).not.toMatch(
				/beta/i,
			);
			await c.eval(`void window.location.assign("/?settings=computer")`);
			await expect
				.poll(text, { timeout: 60_000 })
				.toContain("Update ready: 9.9.9");
			expect(await channel()).toBe("stable");
			expect(await on()).toBe("false");
			expect(await text()).not.toMatch(/beta/i);

			await flip();
			await expect.poll(channel).toBe("beta");
			await expect.poll(on).toBe("true");
			await expect.poll(text).toContain("early access");

			await flip();
			await expect.poll(channel).toBe("stable");
			await expect.poll(on).toBe("false");
			await expect.poll(text).not.toMatch(/beta|\(early access/i);
		},
		{
			env: (dir) => ({
				YTIMESY_DEV_UPDATE_READY: "9.9.9-beta.4",
				YTIMESY_DEV_UPDATE_LOG: join(dir, "update.log"),
			}),
		},
	));
