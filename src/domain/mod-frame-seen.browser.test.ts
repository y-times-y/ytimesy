import { existsSync } from "node:fs";
import { type Browser, chromium } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MOD_SANDBOX, modPageDocument } from "./mod-frame";

/** A mod's page while nobody can see the window, in a real browser. Skipped where no Chrome is installed (set CHROME_PATH). */
const CHROME = [
	process.env.CHROME_PATH,
	"/usr/bin/google-chrome",
	"/usr/bin/chromium",
	"/usr/bin/chromium-browser",
	"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find((path): path is string => Boolean(path) && existsSync(path as string));

const SCENE = `<!doctype html><style>@keyframes go { to { left: 90%; } } #dot { position: fixed; left: 0; bottom: 0; width: 20px; height: 20px; background: #0f0; animation: go 4s linear infinite; }</style>
<canvas id="c" style="position:fixed;inset:0"></canvas><i id="dot"></i><script>
const c = document.getElementById("c"), g = c.getContext("2d");
let frames = 0, ticks = 0, time = 0;
setInterval(() => ticks++, 50);
(function draw(t) { frames++; time = t || 0; c.width = innerWidth; c.height = innerHeight; g.fillStyle = "#246"; g.fillRect(0, 0, c.width, c.height); g.fillStyle = "#fc3"; g.fillRect(20 + time / 20, 40, 60, 60); requestAnimationFrame(draw); })();
addEventListener("message", (e) => { if (e.data === "report") parent.postMessage({ report: { frames, ticks, time, now: performance.now() } }, "*"); });
</script>`;

let browser: Browser;
type Report = { frames: number; ticks: number; time: number; now: number };

async function open() {
	const page = await browser.newPage({ viewport: { width: 500, height: 300 } });
	// A real address: a sandboxed frame inside about:blank crashes Chrome itself.
	await page.route("http://app.test/", (route) =>
		route.fulfill({
			contentType: "text/html",
			body: '<body style="margin:0"><iframe style="border:0;width:500px;height:300px"></iframe>',
		}),
	);
	await page.goto("http://app.test/");
	await page.evaluate(
		([html, sandbox]) =>
			new Promise<void>((done) => {
				const frame = document.querySelector("iframe") as HTMLIFrameElement;
				frame.setAttribute("sandbox", sandbox as string);
				frame.onload = () => done();
				frame.srcdoc = html as string;
			}),
		[modPageDocument(SCENE, {}), MOD_SANDBOX],
	);
	await page.waitForTimeout(400);
	const post = (message: unknown) =>
		page.evaluate(
			(message) =>
				document
					.querySelector("iframe")
					?.contentWindow?.postMessage(message, "*"),
			message,
		);
	return {
		page,
		seen: (seen: boolean, scene = true) =>
			post({ ytimesyMod: 1, type: "seen", seen, scene }),
		report: () =>
			page.evaluate(
				() =>
					new Promise((done) => {
						addEventListener("message", function hear(event) {
							if (!event.data?.report) return;
							removeEventListener("message", hear);
							done(event.data.report);
						});
						document
							.querySelector("iframe")
							?.contentWindow?.postMessage("report", "*");
					}),
			) as Promise<Report>,
	};
}

describe.skipIf(!CHROME)("a mod's page while the window is unseen", () => {
	beforeAll(async () => {
		browser = await chromium.launch({ executablePath: CHROME });
	}, 60_000);
	afterAll(() => browser?.close());

	it("draws nothing and keeps its picture; its timers go on", async () => {
		const { page, seen, report } = await open();
		await seen(false);
		await page.waitForTimeout(100);
		const before = await report();
		const picture = await page.screenshot();
		await page.waitForTimeout(600);
		const after = await report();
		expect(after.frames).toBe(before.frames);
		expect(after.ticks).toBeGreaterThan(before.ticks + 5);
		expect((await page.screenshot()).equals(picture)).toBe(true);
		await page.close();
	}, 60_000);

	it("goes on from the same place, without a jump by the time away", async () => {
		const { page, seen, report } = await open();
		await seen(false);
		await page.waitForTimeout(100);
		const before = await report();
		await page.waitForTimeout(1500);
		await seen(true);
		await page.waitForTimeout(100);
		const after = await report();
		expect(after.frames).toBeGreaterThan(before.frames);
		expect(after.time - before.time).toBeLessThan(700);
		expect(after.time).toBeGreaterThan(before.time);
		expect(Math.abs(after.now - after.time)).toBeLessThan(100);
		await page.close();
	});

	it("only a scene's clock stops: a panel that measures time stays right", async () => {
		const { page, seen, report } = await open();
		await seen(false, false);
		await page.waitForTimeout(50);
		const before = await report();
		await page.waitForTimeout(800);
		const after = await report();
		expect(after.frames).toBe(before.frames);
		expect(after.now - before.now).toBeGreaterThan(750);
		await page.close();
	});

	it("a frame cancelled while waiting is never drawn", async () => {
		const { page, seen } = await open();
		const frame = page.frames()[1];
		await seen(false);
		await page.waitForTimeout(60);
		await frame?.evaluate(
			"window.ran = 0; const id = requestAnimationFrame(() => ran++); requestAnimationFrame(() => ran += 10); cancelAnimationFrame(id);",
		);
		await seen(true);
		await page.waitForTimeout(150);
		expect(await frame?.evaluate("ran")).toBe(10);
		await page.close();
	});
});
