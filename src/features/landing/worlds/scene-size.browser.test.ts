import { existsSync, readdirSync, readFileSync } from "node:fs";
import { type Browser, chromium } from "playwright-core";
import { afterAll, beforeAll, describe, it } from "vitest";
import { sceneDocument } from "./scene-document";

/**
 * A scene's page can open before its frame has a size, and no resize event
 * follows. A scene that only listens for one draws a single dot, stretched
 * over the whole page. Every look has to draw at full size by itself, with
 * and without motion. Skipped where no Chrome is installed (set CHROME_PATH).
 */
const CHROME = [
	process.env.CHROME_PATH,
	"/usr/bin/google-chrome",
	"/usr/bin/chromium",
	"/usr/bin/chromium-browser",
	"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find((path): path is string => Boolean(path) && existsSync(path as string));

const LOOKS = new URL("../../../../mod-looks/", import.meta.url);

/** The window has no size for the first moment, and never says when it gets one. */
const LATE_SIZE = `(() => {
	let late = false;
	setTimeout(() => { late = true; }, 300);
	for (const name of ["innerWidth", "innerHeight"]) {
		const real = Object.getOwnPropertyDescriptor(window, name).get;
		Object.defineProperty(window, name, { get: () => (late ? real.call(window) : 0) });
	}
	addEventListener("resize", (event) => event.stopImmediatePropagation(), true);
})()`;

let browser: Browser;

describe.skipIf(!CHROME)("a look's scene opened before it has a size", () => {
	beforeAll(async () => {
		browser = await chromium.launch({
			executablePath: CHROME,
			args: ["--no-sandbox", "--enable-unsafe-swiftshader"],
		});
	}, 60_000);
	afterAll(() => browser?.close());

	const cases = readdirSync(LOOKS).flatMap((id) => [
		{ id, reducedMotion: "no-preference" as const },
		{ id, reducedMotion: "reduce" as const },
	]);
	it.each(cases)(
		"$id draws at full size (motion: $reducedMotion)",
		async ({ id, reducedMotion }) => {
			const folder = new URL(`${id}/`, LOOKS);
			const files = Object.fromEntries(
				readdirSync(folder).map((name) => [
					name,
					readFileSync(new URL(name, folder), "utf8"),
				]),
			);
			const page = await browser.newPage({
				viewport: { width: 900, height: 600 },
				reducedMotion,
			});
			try {
				await page.setContent(
					sceneDocument(files).replace(
						"<head>",
						() => `<head><script>${LATE_SIZE}</script>`,
					),
				);
				// The pixel scenes draw small and scale up: a dot is 0 or 1 wide.
				await page.waitForFunction(
					() =>
						[...document.querySelectorAll("canvas")].every(
							(canvas) => canvas.width > 100 && canvas.height > 60,
						),
					undefined,
					{ timeout: 15_000 },
				);
			} finally {
				await page.close();
			}
		},
		30_000,
	);
});
