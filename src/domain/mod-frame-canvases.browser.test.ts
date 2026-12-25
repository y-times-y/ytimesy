import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
import { expect, it } from "vitest";
import { modPageDocument } from "./mod-frame";

/**
 * A graphics restart (sleep, a driver reset) empties every canvas: the page
 * tells the app, which loads a scene again, and hears a resize, when pages
 * draw anew. Skipped where no Chrome is installed (set CHROME_PATH).
 */
const CHROME = [
	process.env.CHROME_PATH,
	"/usr/bin/google-chrome",
	"/usr/bin/chromium",
	"/usr/bin/chromium-browser",
	"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find((path): path is string => Boolean(path) && existsSync(path as string));

it.skipIf(!CHROME)(
	"a mod's page says so when a graphics restart emptied its canvases, and draws again",
	async () => {
		const browser = await chromium.launch({ executablePath: CHROME });
		try {
			const page = await browser.newPage();
			await page.addInitScript(
				"window.heard = []; addEventListener('message', (e) => heard.push(e.data && e.data.type)); window.drawn = 0;",
			);
			await page.route("http://app.test/", (route) =>
				route.fulfill({
					contentType: "text/html",
					body: modPageDocument(
						`<canvas width="400" height="200"></canvas><script>const c = document.querySelector("canvas"); const draw = () => { drawn++; const g = c.getContext("2d"); g.fillStyle = "#123456"; g.fillRect(0, 0, 400, 200); }; draw(); addEventListener("resize", draw);</script>`,
						{},
					),
				}),
			);
			await page.goto("http://app.test/");
			await page.waitForTimeout(300);
			expect(await page.evaluate("drawn")).toBe(1);
			const cdp = await browser.newBrowserCDPSession();
			await cdp.send("Browser.crashGpuProcess").catch(() => undefined);
			await expect
				.poll(() => page.evaluate("heard"), { timeout: 10_000 })
				.toContain("canvases-lost");
			expect(await page.evaluate("drawn")).toBe(2);
		} finally {
			await browser.close();
		}
	},
	30_000,
);
