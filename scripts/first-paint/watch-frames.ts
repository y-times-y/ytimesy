// Diagnostics only: every animation frame while the landing page loads, log
// when the preview's key boxes, the number of stylesheets, the font state or
// the ready state change. Run with the throttle and jitter that reproduce the
// shift, until one run shows it.
//   node --import tsx scripts/first-paint/watch-frames.ts --port 8841 --runs 8
import { parseArgs } from "node:util";
import { chromium } from "playwright-core";

const { values } = parseArgs({
	options: {
		port: { type: "string", default: "8841" },
		width: { type: "string", default: "1440" },
		height: { type: "string", default: "900" },
		cpu: { type: "string", default: "6" },
		jitter: { type: "string", default: "600" },
		runs: { type: "string", default: "6" },
	},
});
const browser = await chromium.launch({
	executablePath:
		process.env.CHROME_PATH ??
		"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
	headless: true,
});
// A string: the TypeScript loader's helpers (__name) do not exist in the page.
const SCRIPT = `
window.__frames = [];
window.__shifted = 0;
let last = "";
const rect = (selector) => {
	const el = document.querySelector(selector);
	if (!el) return "-";
	const r = el.getBoundingClientRect();
	return [r.x, r.y, r.width, r.height].map(Math.round).join(",");
};
const tick = () => {
	const sheets = [...document.querySelectorAll("link[rel=stylesheet]")];
	const state = JSON.stringify({
		ready: document.readyState,
		links: sheets.length,
		loaded: sheets.filter((l) => l.sheet).length,
		adopted: document.adoptedStyleSheets.length,
		fonts: document.fonts.status + ":" + [...document.fonts].filter((f) => f.status === "loaded").length,
		htmlSidebar: document.documentElement.dataset.sidebar,
		shell: rect(".landing-preview > .workspace-shell"),
		sidebar: rect(".landing-preview .project-sidebar-frame"),
		main: rect(".landing-preview .workspace-main"),
		body: rect(".landing-preview .workspace-body"),
		li: rect(".landing-preview .session-timeline > li:nth-child(3)"),
		hydrated: !!document.querySelector("main")?.closest("[data-reactroot], body") && !!window.__TSR_ROUTER__,
	});
	if (state !== last) {
		window.__frames.push(Math.round(performance.now()) + "ms " + state);
		last = state;
	}
	if (performance.now() < 4000) requestAnimationFrame(tick);
};
requestAnimationFrame(tick);
new PerformanceObserver((list) => {
	for (const entry of list.getEntries()) {
		window.__shifted += entry.value;
		window.__frames.push(Math.round(entry.startTime) + "ms LAYOUT SHIFT " + entry.value);
	}
}).observe({ type: "layout-shift", buffered: true });
`;
for (let run = 0; run < Number(values.runs); run++) {
	const context = await browser.newContext({
		viewport: { width: Number(values.width), height: Number(values.height) },
	});
	await context.addInitScript(SCRIPT);
	const page = await context.newPage();
	const cdp = await context.newCDPSession(page);
	await cdp.send("Emulation.setCPUThrottlingRate", {
		rate: Number(values.cpu),
	});
	const started = Date.now();
	const fetched: string[] = [];
	await page.route("**/*", async (route) => {
		const request = route.request();
		if (request.resourceType() !== "document")
			await new Promise((r) =>
				setTimeout(r, Math.random() * Number(values.jitter)),
			);
		if (["stylesheet", "font", "image"].includes(request.resourceType()))
			fetched.push(
				`${Date.now() - started}ms ${request.resourceType()} ${request.url().replace(/^.*\//, "").slice(0, 40)}`,
			);
		await route.continue();
	});
	await page.goto(`http://127.0.0.1:${values.port}/`, { waitUntil: "load" });
	await page.waitForTimeout(3500);
	const frames = (await page.evaluate(
		() => (window as unknown as { __frames: string[] }).__frames,
	)) as string[];
	const shifted = frames.some((line) => line.includes("LAYOUT SHIFT"));
	console.log(`run ${run}: ${shifted ? "SHIFTED" : "ok"}`);
	if (shifted) {
		for (const line of fetched) console.log("  fetch", line);
		for (const line of frames) console.log("  ", line.slice(0, 600));
		await context.close();
		break;
	}
	await context.close();
}
await browser.close();
