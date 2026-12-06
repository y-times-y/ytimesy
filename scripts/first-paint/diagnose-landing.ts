// Diagnostics only: repeated landing loads against a Worker started with
// `run.ts --serve`, listing each layout shift's sources (node, rects, time).
//   node --import tsx scripts/first-paint/diagnose-landing.ts --port 8841 --runs 20
// Options make a flaky shift deterministic: --cpu (throttle), --slow (network),
// --delay (ms added to fonts), --jitter (random ms added to every subresource),
// --cold (no warm-up load first).
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { chromium } from "playwright-core";

const { values } = parseArgs({
	options: {
		port: { type: "string", default: "8841" },
		runs: { type: "string", default: "10" },
		slow: { type: "boolean", default: false },
		cold: { type: "boolean", default: false },
		delay: { type: "string", default: "0" },
		jitter: { type: "string", default: "0" },
		cpu: { type: "string", default: "4" },
		sizes: { type: "string", default: "desktop,phone,mid" },
	},
});
const chrome = [
	process.env.CHROME_PATH,
	"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find((path) => path && existsSync(path));
const SIZES: Record<string, { width: number; height: number }> = {
	desktop: { width: 1440, height: 900 },
	phone: { width: 390, height: 844 },
	mid: { width: 900, height: 700 },
};
// A string: the TypeScript loader's helpers (__name) do not exist in the page.
const OBSERVER = `
try { localStorage.setItem("ytimesy.replay-consent", "declined"); } catch (e) {}
window.__shifts = [];
new PerformanceObserver((list) => {
	for (const entry of list.getEntries()) {
		if (entry.hadRecentInput) continue;
		const box = (r) => [r.x, r.y, r.width, r.height].map(Math.round).join(",");
		window.__shifts.push({
			value: entry.value,
			at: Math.round(entry.startTime),
			sources: entry.sources.map((s) => ({
				node: s.node instanceof Element
					? s.node.tagName.toLowerCase() + "." + String(s.node.className).slice(0, 40) + " " + JSON.stringify((s.node.textContent || "").slice(0, 30))
					: String(s.node && s.node.nodeName),
				from: box(s.previousRect),
				to: box(s.currentRect),
			})),
		});
	}
}).observe({ type: "layout-shift", buffered: true });
`;
const HYDRATION =
	/hydrat|did not match|didn't match|#418|#419|#421|#422|#423|#425|server rendered|switched to client rendering/i;
let bad = 0;
let warnings = 0;
for (const name of String(values.sizes).split(",")) {
	const viewport = SIZES[name];
	const results: number[] = [];
	for (let run = 0; run < Number(values.runs); run++) {
		const browser = await chromium.launch({
			executablePath: chrome,
			headless: true,
		});
		const context = await browser.newContext({ viewport });
		await context.addInitScript(OBSERVER);
		const url = `http://127.0.0.1:${values.port}/`;
		if (!values.cold) {
			const warm = await context.newPage();
			await warm.goto(url, { waitUntil: "load" });
			await warm.close();
		}
		const page = await context.newPage();
		page.on("console", (message) => {
			if (HYDRATION.test(message.text())) warnings++;
		});
		page.on("pageerror", (error) => {
			if (HYDRATION.test(error.message)) warnings++;
		});
		const cdp = await context.newCDPSession(page);
		await cdp.send("Emulation.setCPUThrottlingRate", {
			rate: Number(values.cpu),
		});
		if (values.slow) {
			await cdp.send("Network.enable");
			await cdp.send("Network.emulateNetworkConditions", {
				offline: false,
				latency: 150,
				downloadThroughput: (1.5 * 1024 * 1024) / 8,
				uploadThroughput: (750 * 1024) / 8,
			});
		}
		if (Number(values.delay))
			await page.route(/\.woff2?(\?|$)/, async (route) => {
				await new Promise((r) => setTimeout(r, Number(values.delay)));
				await route.continue();
			});
		if (Number(values.jitter))
			await page.route("**/*", async (route) => {
				if (route.request().resourceType() !== "document")
					await new Promise((r) =>
						setTimeout(r, Math.random() * Number(values.jitter)),
					);
				await route.continue();
			});
		await page.goto(url, { waitUntil: "load", timeout: 120_000 });
		await page.waitForTimeout(3000);
		const shifts = (await page.evaluate(
			() => (window as unknown as { __shifts: { value: number }[] }).__shifts,
		)) as { value: number }[];
		const cls = shifts.reduce((sum, s) => sum + s.value, 0);
		results.push(Math.round(cls * 10000) / 10000);
		if (cls > 0) {
			bad++;
			console.log(name, `run ${run}`, JSON.stringify(shifts));
		}
		await browser.close();
	}
	console.log(name, results.join(" "));
}
console.log(
	bad ? `${bad} runs shifted` : "all runs 0",
	`hydration warnings ${warnings}`,
);
