import { existsSync } from "node:fs";
import { type Browser, chromium } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { modPageDocument } from "./mod-frame";

/** How often a mod's page draws, on screens of any speed. Skipped where no Chrome is installed (set CHROME_PATH). */
const CHROME = [
	process.env.CHROME_PATH,
	"/usr/bin/google-chrome",
	"/usr/bin/chromium",
	"/usr/bin/chromium-browser",
	"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find((path): path is string => Boolean(path) && existsSync(path as string));

/** The screen's frames come when the test says so. */
const SCREEN = `
let waiting = new Map(), id = 0, at = 1000;
window.requestAnimationFrame = (callback) => (waiting.set(++id, callback), id);
window.cancelAnimationFrame = (id) => waiting.delete(id);
window.screenRuns = (hz, frames) => { for (let i = 0; i < frames; i++) { at += 1000 / hz; const due = waiting; waiting = new Map(); for (const callback of due.values()) callback(at); } };
`;
const PAGE = `<script>
window.drawn = [];
(function draw(t) { drawn.push(t); requestAnimationFrame(draw); })(0);
</script>`;

let browser: Browser;
async function open(page = PAGE) {
	const tab = await browser.newPage();
	await tab.addInitScript(SCREEN);
	await tab.route("http://app.test/", (route) =>
		route.fulfill({
			contentType: "text/html",
			body: modPageDocument(page, {}),
		}),
	);
	await tab.goto("http://app.test/");
	const say = async (message: object) => {
		await tab.evaluate(
			(message) =>
				postMessage({ ytimesyMod: 1, type: "seen", seen: true, ...message }),
			message,
		);
		await tab.waitForTimeout(30);
	};
	/** The gaps between the pictures of `frames` screen frames. */
	const gaps = (hz: number, frames = hz) =>
		tab.evaluate(
			([hz, frames]) => {
				const w = window as unknown as {
					drawn: number[];
					screenRuns(hz: number, frames: number): void;
				};
				w.screenRuns(hz as number, 5);
				w.drawn = w.drawn.slice(-1);
				w.screenRuns(hz as number, frames as number);
				return w.drawn
					.slice(1)
					.map((t, i) => Math.round(t - (w.drawn[i] as number)));
			},
			[hz, frames],
		);
	return { tab, say, gaps };
}

describe.skipIf(!CHROME)("the pace of a scene", () => {
	beforeAll(async () => {
		browser = await chromium.launch({ executablePath: CHROME });
	}, 60_000);
	afterAll(() => browser?.close());

	it("60 a second on a fast screen and all of a 60 Hz one, then 30, always evenly", async () => {
		const { tab, say, gaps } = await open();
		await say({ scene: true, pace: 60 });
		for (const [hz, gap] of [
			[60, 17],
			[120, 17],
			[240, 17],
		] as const) {
			const seen = await gaps(hz);
			expect(new Set(seen).size, `${hz} Hz`).toBeLessThanOrEqual(2);
			for (const one of seen)
				expect(Math.abs(one - gap)).toBeLessThanOrEqual(1);
		}
		await say({ scene: true, pace: 30 });
		for (const hz of [60, 120]) {
			const seen = await gaps(hz);
			for (const one of seen) expect(Math.abs(one - 33)).toBeLessThanOrEqual(1);
		}
		await tab.close();
	});

	it("moves by the real time: as far in a second at 30 as at 120", async () => {
		const { tab, say, gaps } = await open();
		await say({ scene: true, pace: 30 });
		const slow = (await gaps(120)).reduce((a, b) => a + b, 0);
		expect(slow).toBeGreaterThan(950);
		expect(slow).toBeLessThan(1050);
		await tab.close();
	});

	it("a panel, a game or any other page keeps the screen's own rate", async () => {
		const { tab, say, gaps } = await open();
		expect((await gaps(120)).length).toBe(120);
		await say({ scene: false });
		expect((await gaps(120)).length).toBe(120);
		await tab.close();
	});

	it("callbacks of one picture run together; a cancelled one never, a failing one stops no other", async () => {
		const { tab, say } = await open("<p>");
		await say({ scene: true, pace: 30 });
		const ran = await tab.evaluate(() => {
			const w = window as unknown as {
				screenRuns(hz: number, n: number): void;
			};
			const ran: string[] = [];
			let third = 0;
			requestAnimationFrame(() => {
				ran.push("one");
				cancelAnimationFrame(third);
			});
			requestAnimationFrame(() => {
				throw new Error("mine");
			});
			third = requestAnimationFrame(() => void ran.push("cancelled"));
			requestAnimationFrame(() => void ran.push("last"));
			w.screenRuns(120, 8);
			return ran;
		});
		expect(ran).toEqual(["one", "last"]);
		await tab.close();
	});
});
