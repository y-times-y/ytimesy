import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
import { describe, expect, it } from "vitest";
import { modPageDocument } from "#/domain/mod-frame";

/**
 * A mod's frame can load before the page listens to it (a slow page load), so
 * its one "ready" is lost: it answers again when the page asks, once loaded.
 * Skipped where no Chrome is installed (set CHROME_PATH).
 */
const CHROME = [
	process.env.CHROME_PATH,
	"/usr/bin/google-chrome",
	"/usr/bin/chromium",
	"/usr/bin/chromium-browser",
	"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find((path): path is string => Boolean(path) && existsSync(path as string));

describe.skipIf(!CHROME)("a mod's frame that loaded unheard", () => {
	it("says ready again when asked", async () => {
		const browser = await chromium.launch({
			executablePath: CHROME,
			headless: true,
		});
		try {
			const page = await browser.newPage();
			// A real address: Chrome aborts on a sandboxed frame in a blank page.
			await page.route("http://app.test/", (route) =>
				route.fulfill({
					contentType: "text/html",
					body: '<iframe sandbox="allow-scripts"></iframe>',
				}),
			);
			await page.goto("http://app.test/");
			const heard = await page.evaluate(
				async (html) => {
					const frame = document.querySelector("iframe") as HTMLIFrameElement;
					await new Promise((done) => {
						frame.addEventListener("load", done, { once: true });
						frame.srcdoc = html;
					});
					await new Promise((done) => setTimeout(done, 300));
					// Only now does the page listen.
					return new Promise((done) => {
						addEventListener("message", (event) => {
							if (event.data?.type === "ready") done("ready");
						});
						setTimeout(() => done("silent"), 2000);
						frame.contentWindow?.postMessage(
							{ ytimesyMod: 1, type: "are-you-ready" },
							"*",
						);
					});
				},
				modPageDocument("<p>Chart</p>", {}),
			);
			expect(heard).toBe("ready");
		} finally {
			await browser.close();
		}
	}, 30_000);
});
