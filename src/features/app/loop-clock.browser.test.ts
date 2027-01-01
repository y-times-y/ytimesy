import { existsSync } from "node:fs";
import { join } from "node:path";
import { build } from "esbuild";
import { type Browser, chromium, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/** The loops in a real browser. Skipped where no Chrome is installed (set CHROME_PATH). */
const CHROME = [
	process.env.CHROME_PATH,
	"/usr/bin/google-chrome",
	"/usr/bin/chromium",
	"/usr/bin/chromium-browser",
	"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find((path): path is string => Boolean(path) && existsSync(path as string));

const PAGE = `<!doctype html><style>
@keyframes session-shimmer { to { background-position: -20% 0; } }
@keyframes spin { to { transform: rotate(360deg); } }
@keyframes enter { from { opacity: 0; } }
.shimmer { animation: session-shimmer 1.5s linear infinite; }
.spin { animation: spin 1s linear infinite; }
.enter { animation: enter 100ms linear; }
.pseudo::before { content: "x"; display: block; animation: spin 1s linear infinite; }
</style><p id="a" class="shimmer">a</p><p id="b" class="spin">b</p>`;

let browser: Browser;
let script = "";

async function open(): Promise<Page> {
	const page = await browser.newPage();
	await page.setContent(PAGE);
	await page.addScriptTag({ content: script });
	await page.evaluate("window.stop = loops.startLoopClock()");
	return page;
}
const seen = (page: Page, value: boolean) =>
	page.evaluate(
		value
			? "delete document.documentElement.dataset.windowSeen"
			: "document.documentElement.dataset.windowSeen = 'no'",
	);
/** How far the animation of `selector` moved in 200 ms, and its state. */
const moved = (page: Page, selector: string, subtree = false) =>
	page.evaluate(`(async () => {
		const [animation] = document.querySelector(${JSON.stringify(selector)}).getAnimations({ subtree: ${subtree} });
		if (!animation) return null;
		const from = animation.currentTime;
		await new Promise((done) => setTimeout(done, 200));
		return { by: animation.currentTime - from, state: animation.playState };
	})()`) as Promise<{ by: number; state: string } | null>;
const add = (page: Page, html: string) =>
	page.evaluate(
		`document.body.insertAdjacentHTML("beforeend", ${JSON.stringify(html)}); new Promise((done) => setTimeout(done, 80))`,
	);

describe.skipIf(!CHROME)("the app's endless animations", () => {
	beforeAll(async () => {
		const out = await build({
			entryPoints: [join(__dirname, "loop-clock.ts")],
			bundle: true,
			write: false,
			format: "iife",
			globalName: "loops",
		});
		script = out.outputFiles[0]?.text ?? "";
		browser = await chromium.launch({ executablePath: CHROME });
	}, 60_000);
	afterAll(() => browser?.close());

	it("steps the working signs in real time, new ones too, and leaves the rest to the browser", async () => {
		const page = await open();
		await add(page, '<p id="c" class="shimmer">c</p>');
		for (const id of ["#a", "#c"]) {
			const sign = await moved(page, id);
			expect(sign?.state, id).toBe("paused");
			expect(sign?.by, id).toBeGreaterThan(130);
			expect(sign?.by, id).toBeLessThan(290);
		}
		expect((await moved(page, "#b"))?.state).toBe("running");
		await page.close();
	}, 60_000);

	// 2026-12-31: 90 signs cost 2,800 style updates a second, which typing waited for.
	it("moves all the signs in one style update a step, however many there are", async () => {
		const page = await open();
		await add(page, '<p class="shimmer">s</p>'.repeat(60));
		const cdp = await page.context().newCDPSession(page);
		await cdp.send("Performance.enable");
		const updates = async () =>
			(await cdp.send("Performance.getMetrics")).metrics.find(
				(metric) => metric.name === "RecalcStyleCount",
			)?.value ?? 0;
		const before = await updates();
		await page.waitForTimeout(500);
		// 15 steps, and the frames they are drawn in.
		expect((await updates()) - before).toBeLessThan(80);
		await page.close();
	}, 60_000);

	it("stands still while the window is unseen and goes on from the same place", async () => {
		const page = await open();
		await seen(page, false);
		await add(
			page,
			'<p id="d" class="pseudo">d</p><p id="e" class="shimmer">e</p>',
		);
		for (const [id, subtree] of [
			["#a", false],
			["#b", false],
			["#d", true],
			["#e", false],
		] as const)
			expect((await moved(page, id, subtree))?.by, id).toBe(0);
		await seen(page, true);
		for (const [id, subtree] of [
			["#a", false],
			["#b", false],
			["#d", true],
			["#e", false],
		] as const) {
			const now = await moved(page, id, subtree);
			expect(now?.by, id).toBeGreaterThan(130);
			expect(now?.by, id).toBeLessThan(290);
		}
		await page.close();
	});

	it("lets a short animation finish while unseen, so a dialog is there on return", async () => {
		const page = await open();
		await seen(page, false);
		await add(page, '<p id="f" class="enter">f</p>');
		await page.waitForTimeout(150);
		expect(await moved(page, "#f")).toBeNull();
		await page.close();
	});

	it("still hears it after the page replaced its root", async () => {
		const page = await open();
		await page.evaluate(
			"document.documentElement.replaceWith(document.documentElement.cloneNode(true)); new Promise((done) => setTimeout(done, 100))",
		);
		await seen(page, false);
		await page.waitForTimeout(50);
		expect((await moved(page, "#b"))?.by).toBe(0);
		await page.close();
	});

	it("keeps no timer once the last sign is gone, and restores all on stop", async () => {
		const page = await open();
		await page.evaluate(
			"document.querySelector('#a').remove(); window.sets = 0; const s = window.setInterval; window.setInterval = (...x) => { window.sets++; return s(...x); };",
		);
		await page.waitForTimeout(120);
		await add(page, '<p id="g" class="shimmer">g</p>');
		expect(await page.evaluate("window.sets")).toBe(1);
		await page.evaluate("window.stop()");
		expect((await moved(page, "#g"))?.state).toBe("running");
		await page.close();
	});
});
