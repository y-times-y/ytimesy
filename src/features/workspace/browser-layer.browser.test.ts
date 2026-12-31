import { existsSync } from "node:fs";
import { join } from "node:path";
import { build } from "esbuild";
import { type Browser, chromium, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * The owner's report of 2026-12-23: with the built-in browser open, Settings
 * and other chats lay under its page and could not be closed. The page is a
 * native view over the window, so these tests watch what the panel asks the
 * app for, in a real Chrome. Skipped where none is installed (set CHROME_PATH).
 */
const CHROME = [
	process.env.CHROME_PATH,
	"/usr/bin/google-chrome",
	"/usr/bin/chromium",
	"/usr/bin/chromium-browser",
	"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find((path): path is string => Boolean(path) && existsSync(path as string));

const HTML = `<!doctype html><html><body style="margin:0">
<main style="position:fixed;inset:0 500px 0 0">chat</main>
<aside id="panel" style="position:fixed;top:0;right:0;width:500px;height:800px">
<div id="area" style="position:absolute;inset:40px 8px 8px;border-radius:8px;overflow:hidden"></div></aside></body></html>`;

let browser: Browser;
let script = "";

/** The panel with a page open; `window.calls` is what the app was asked, `shown()` whether the page is up. */
async function open() {
	const page = await browser.newPage({
		viewport: { width: 1200, height: 800 },
	});
	await page.setContent(HTML);
	await page.addScriptTag({ content: script });
	await page.evaluate(() => {
		const w = window as never as Record<string, unknown> & {
			layer: typeof import("./browser-layer");
		};
		const calls: (string | object)[] = [];
		w.calls = calls;
		w.stop = w.layer.layPageOver(
			document.querySelector("#area") as HTMLElement,
			{
				show: (bounds) => calls.push(bounds),
				hide: () => calls.push("hide"),
			},
		);
	});
	return page;
}
const shown = (page: Page) =>
	page.evaluate(() => {
		const { calls } = window as never as { calls: unknown[] };
		return calls.at(-1) !== "hide";
	});
const settle = (page: Page) => page.waitForTimeout(450);
const add = (page: Page, style: string, parent = "body") =>
	page.evaluate(
		([css, into]) => {
			const cover = document.createElement("section");
			cover.id = "cover";
			cover.style.cssText = css as string;
			document.querySelector(into as string)?.appendChild(cover);
		},
		[style, parent],
	);
const uncover = (page: Page) =>
	page.evaluate(() => document.querySelector("#cover")?.remove());

describe.skipIf(!CHROME)(
	"the browser's page over the panel",
	{ timeout: 60_000 },
	() => {
		beforeAll(async () => {
			const bundled = await build({
				entryPoints: [join(import.meta.dirname, "browser-layer.ts")],
				bundle: true,
				write: false,
				format: "iife",
				globalName: "layer",
				target: "chrome120",
			});
			// A page's `var layer` must be a property of window for the tests above.
			script = `${bundled.outputFiles[0]?.text ?? ""};window.layer = layer;`;
			browser = await chromium.launch({
				executablePath: CHROME,
				args: ["--no-sandbox"],
			});
		}, 60_000);
		afterAll(() => browser?.close());

		it("shows at the area's place, and follows it when it moves", async () => {
			const page = await open();
			const last = () =>
				page.evaluate(() =>
					(window as never as { calls: unknown[] }).calls.at(-1),
				);
			expect(await last()).toEqual({ x: 708, y: 40, width: 484, height: 752 });
			await page.evaluate(() => {
				(document.querySelector("#panel") as HTMLElement).style.width = "400px";
			});
			await settle(page);
			expect(await last()).toEqual({ x: 808, y: 40, width: 384, height: 752 });
			await page.close();
		});

		it.each([
			["Settings: a plain section over the window", "position:fixed;inset:0"],
			[
				"a small menu over part of it",
				"position:fixed;top:300px;right:120px;width:80px;height:80px",
			],
			[
				"a toast in the corner",
				"position:fixed;bottom:16px;right:16px;width:300px;height:56px",
			],
		])(
			"hides under %s, whatever it is called, and comes back after",
			async (_name, style) => {
				const page = await open();
				expect(await shown(page)).toBe(true);
				await add(page, style);
				await settle(page);
				expect(await shown(page)).toBe(false);
				await uncover(page);
				await settle(page);
				expect(await shown(page)).toBe(true);
				await page.close();
			},
		);

		it("hides within a frame or two of the cover, before the next tick", async () => {
			const page = await open();
			const hidden = await page.evaluate(async () => {
				const cover = document.createElement("section");
				cover.style.cssText = "position:fixed;inset:0";
				document.body.appendChild(cover);
				for (let frame = 0; frame < 3; frame++)
					await new Promise((next) => requestAnimationFrame(next));
				return (
					(window as never as { calls: unknown[] }).calls.at(-1) === "hide"
				);
			});
			expect(hidden).toBe(true);
			await page.close();
		});

		it("hides while a modal menu takes the page's clicks, and while the panel is off screen or gone", async () => {
			const page = await open();
			const set = (js: string) => page.evaluate(js);
			await set("document.body.style.pointerEvents = 'none'");
			await settle(page);
			expect(await shown(page)).toBe(false);
			await set("document.body.style.pointerEvents = ''");
			await settle(page);
			expect(await shown(page)).toBe(true);
			await set("document.querySelector('#panel').style.right = '-300px'");
			await settle(page);
			expect(await shown(page)).toBe(false);
			await set("document.querySelector('#panel').style.right = '0'");
			await settle(page);
			expect(await shown(page)).toBe(true);
			await set("document.querySelector('#panel').style.display = 'none'");
			await settle(page);
			expect(await shown(page)).toBe(false);
			await page.close();
		});

		it("still hides, and looks seldom, while the page changes at every frame", async () => {
			const page = await open();
			await page.evaluate(() => {
				const w = window as never as { looks: number };
				w.looks = 0;
				const area = document.querySelector("#area") as HTMLElement;
				const rect = area.getBoundingClientRect.bind(area);
				area.getBoundingClientRect = () => {
					w.looks++;
					return rect();
				};
				const main = document.querySelector("main") as HTMLElement;
				(function stream() {
					main.appendChild(document.createElement("i"));
					requestAnimationFrame(stream);
				})();
			});
			await page.waitForTimeout(1000);
			// Two reads a look: the tick's (7 a second) and one per pause at most (10), not one per frame (60).
			expect(
				await page.evaluate(() => (window as never as { looks: number }).looks),
			).toBeLessThan(60);
			expect(await shown(page)).toBe(true);
			await add(page, "position:fixed;inset:0");
			await settle(page);
			expect(await shown(page)).toBe(false);
			await uncover(page);
			await settle(page);
			expect(await shown(page)).toBe(true);
			await page.close();
		});

		it("is not hidden by something beside it", async () => {
			const page = await open();
			await add(page, "position:fixed;top:0;left:0;width:600px;height:800px");
			await settle(page);
			expect(await shown(page)).toBe(true);
			await page.close();
		});

		it("hides when it is stopped and when the page goes away, and never shows after", async () => {
			for (const leave of [
				"window.stop()",
				"window.dispatchEvent(new PageTransitionEvent('pagehide'))",
			]) {
				const page = await open();
				await page.evaluate(leave);
				expect(await shown(page)).toBe(false);
				await page.evaluate("window.dispatchEvent(new Event('resize'))");
				await settle(page);
				expect(await shown(page)).toBe(false);
				await page.close();
			}
		});
	},
);
