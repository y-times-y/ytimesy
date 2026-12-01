/**
 * What a very long chat costs in the desktop app's window, measured:
 *
 *   xvfb-run -a node --import tsx packages/desktop/harness/long-chat-serve.mts [items…]
 *
 * Sizes are transcript items (about 7 per turn; default 2000 10000 40000).
 * LIVE_SECONDS (default 120) is how long the live turn streams.
 *
 * For each size it opens the chat (real SessionTimeline, synthetic items),
 * then (1) opens it, (2) scrolls from the end back to the start, and (3) runs
 * a live turn that streams into it, and at each moment records JS heap, DOM
 * nodes, mounted rows, decoded images, compositor layers, frame times and
 * long tasks, as JSON lines and a table. No account, no real data.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import { createServer, type Plugin } from "vite";

const here = path.dirname(fileURLToPath(import.meta.url));
const desktop = path.resolve(here, "..");
const PORT = Number(process.env.HARNESS_PORT ?? 5297);
const LIVE_SECONDS = Number(process.env.LIVE_SECONDS ?? 120);
const LIVE_INTERVAL_MS = 100;
const ITEMS_PER_TURN = 7;
/** RELEASE=0: hold every page read (the app before withoutDistantPages). */
const params = new URLSearchParams();
if (process.env.RELEASE === "0") params.set("release", "0");
/** ALL=1: the chat opens holding every item (the reader scrolled up, as after reading back). */
if (process.env.ALL === "1") params.set("all", "1");
const query = params.size ? `?${params}` : "";
/** The most time the reader spends paging back to the chat's start. */
const SCROLL_BACK_SECONDS = Number(process.env.SCROLL_BACK_SECONDS ?? 420);
const sizes = process.argv.slice(2).map(Number).filter(Boolean);
if (!sizes.length) sizes.push(2000, 10000, 40000);

/** Server functions (`*.fn.ts`) reach server code: the page gets stubs with the same export names. */
const serverFunctionStubs: Plugin = {
	name: "server-function-stubs",
	enforce: "pre",
	load(id) {
		const file = id.split("?")[0] ?? "";
		if (!/\.fn\.tsx?$/.test(file)) return null;
		const names = [
			...fs.readFileSync(file, "utf8").matchAll(/export\s+(?:async\s+)?(?:const|function|let)\s+(\w+)/g),
		].map((match) => match[1]);
		const none = "() => Promise.reject(new Error('Not in the harness.'))";
		return [...new Set(names)].map((name) => `export const ${name} = ${none};`).join("\n") || "export {};";
	},
};

// Production React (DEV=1 for the development build): the development build's
// checks and render logging cost several times what users' pages pay.
const production = !process.env.DEV;
if (production) process.env.NODE_ENV = "production";
const vite = await createServer({
	configFile: false,
	mode: production ? "production" : "development",
	define: production ? { "process.env.NODE_ENV": '"production"' } : {},
	esbuild: { jsx: "automatic", jsxDev: !production },
	optimizeDeps: { esbuildOptions: { define: { "process.env.NODE_ENV": production ? '"production"' : '"development"' } } },
	root: here,
	server: { port: PORT, strictPort: true, host: "127.0.0.1", fs: { allow: [path.resolve(here, "../../..")] } },
	resolve: {
		alias: [
			{ find: /^#\/(.*)$/, replacement: path.resolve(here, "../../../src/$1") },
			{ find: "@tanstack/react-start", replacement: path.join(here, "react-start.ts") },
		],
	},
	plugins: [serverFunctionStubs],
	logLevel: "warn",
});
await vite.listen();

const playwright = await import("playwright-core");
const app = await playwright._electron.launch({
	executablePath: path.join(desktop, "node_modules", "electron", "dist", "electron"),
	args: [desktop, `--app-url=http://127.0.0.1:${PORT}/long-chat.html${query}`, "--no-sandbox", "--enable-precise-memory-info", "--js-flags=--expose-gc"],
	env: { ...process.env, XDG_CONFIG_HOME: `/tmp/long-chat-${Date.now()}` },
	timeout: 60_000,
});
const page = await app.firstWindow();
page.on("console", (m) => { if (m.type() === "error") console.log(`[page ${m.type()}]`, m.text().slice(0, 300)); });
page.on("pageerror", (e) => console.log("[pageerror]", e.message.slice(0, 500)));
await page.setViewportSize({ width: 1280, height: 800 }).catch(() => undefined);
// tsx adds a __name helper to functions sent to the page: it defines it.
await page.addInitScript("window.__name = (f) => f;");
// Long tasks and frame times, collected from the start; each phase reads and resets them.
await page.addInitScript(`
	window.__perf = { longTasks: [], frames: [] };
	try { new PerformanceObserver((list) => { for (const e of list.getEntries()) window.__perf.longTasks.push(e.duration); }).observe({ type: "longtask", buffered: true }); } catch {}
	let last = performance.now();
	const tick = (now) => { window.__perf.frames.push(now - last); last = now; requestAnimationFrame(tick); };
	requestAnimationFrame(tick);
`);
// The app opens the server's origin; this page is a path on it.
await page.goto(`http://127.0.0.1:${PORT}/long-chat.html${query}`, { waitUntil: "commit", timeout: 240_000 });
await page.waitForFunction(() => Boolean((window as unknown as { harness?: unknown }).harness), null, { timeout: 240_000 });

// Compositor layers, from the DevTools protocol.
const cdp = await page.context().newCDPSession(page);
let layerCount = 0;
cdp.on("LayerTree.layerTreeDidChange", (event: { layers?: unknown[] }) => {
	if (event.layers) layerCount = event.layers.length;
});
await cdp.send("LayerTree.enable").catch((error) => console.log("[layers unavailable]", String(error)));

type Sample = {
	heapMB: number;
	nodes: number;
	rows: number;
	images: number;
	layers: number;
	p95FrameMs: number;
	worstFrameMs: number;
	longTasks: number;
	longTaskMs: number;
};
/** Resets the frame and long-task counters (the start of a phase). */
const resetPerf = () =>
	page.evaluate(() => {
		const perf = (window as unknown as { __perf: { longTasks: number[]; frames: number[] } }).__perf;
		perf.longTasks.length = 0;
		perf.frames.length = 0;
	});
const sample = async (): Promise<Sample> => {
	const perf = await page.evaluate(() => {
		const perf = (window as unknown as { __perf: { longTasks: number[]; frames: number[] } }).__perf;
		const frames = [...perf.frames].sort((a, b) => a - b);
		const out = {
			p95FrameMs: Math.round(frames[Math.floor(frames.length * 0.95)] ?? 0),
			worstFrameMs: Math.round(frames.at(-1) ?? 0),
			longTasks: perf.longTasks.length,
			longTaskMs: Math.round(perf.longTasks.reduce((a, b) => a + b, 0)),
		};
		return out;
	});
	// A frame after any change, so the layer tree is current.
	await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
	await page.waitForTimeout(200);
	// A full collection (twice: the first frees what holds the rest), so the heap is what is held.
	await cdp.send("HeapProfiler.collectGarbage");
	await cdp.send("HeapProfiler.collectGarbage");
	const counts = await page.evaluate(async () => {
		const h = (window as unknown as { harness: { nodes(): number; mountedRows(): number } }).harness;
		const memory = (performance as unknown as { memory: { usedJSHeapSize: number } }).memory;
		const images = [...document.images].filter((image) => image.complete && image.naturalWidth > 0).length;
		return { heapMB: Math.round(memory.usedJSHeapSize / 1048576), nodes: h.nodes(), rows: h.mountedRows(), images };
	});
	return { ...counts, layers: layerCount, ...perf };
};

// Warm-up: the first render makes Vite discover and bundle the rest of the
// app's dependencies, and it reloads the page once it has: let it settle.
await page.evaluate(() => (window as unknown as { harness: { mount(n: number): number } }).harness.mount(3));
await page.waitForTimeout(15_000);

const results: Record<string, unknown>[] = [];
for (const size of sizes) {
	const turns = Math.ceil(size / ITEMS_PER_TURN);
	// Fresh page state for each size.
	await page.reload();
	await page.waitForFunction(() => Boolean((window as unknown as { harness?: unknown }).harness), null, { timeout: 120_000 });
	await cdp.send("LayerTree.disable").catch(() => undefined);
	await cdp.send("LayerTree.enable").catch(() => undefined);
	await resetPerf();
	const mountMs = await page.evaluate(
		async (n) => {
			const h = (window as unknown as { harness: { mount(n: number): number } }).harness;
			const t = h.mount(n);
			await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
			return Math.round(t);
		},
		turns,
	);
	await page.waitForTimeout(1500);
	const items: number = await page.evaluate(() => (window as unknown as { harness: { itemCount(): number } }).harness.itemCount());
	const opened = await sample();

	// (2) Scroll back to the chat's start, page by page, as a person reading back,
	// then return to the end.
	await resetPerf();
	const scroll = await page.evaluate(async (seconds) => {
		type H = { scroller(): HTMLElement | null; nodes(): number; mountedRows(): number; held(): { items: number; hasOlder: boolean; loading: boolean } };
		const h = (window as unknown as { harness: H }).harness;
		const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
		let maxNodes = 0;
		let maxRows = 0;
		let maxHeld = 0;
		let pages = 0;
		const end = performance.now() + seconds * 1000;
		while (performance.now() < end) {
			const el = h.scroller();
			if (!el) return { error: "no scroller" };
			const before = h.held().items;
			// Up through what is held, in screens, then at the top.
			el.scrollTop = Math.max(0, el.scrollTop - el.clientHeight * 3);
			await wait(30);
			if (el.scrollTop > 0) continue;
			await wait(60);
			const held = h.held();
			maxNodes = Math.max(maxNodes, h.nodes());
			maxRows = Math.max(maxRows, h.mountedRows());
			maxHeld = Math.max(maxHeld, held.items);
			if (held.items > before) pages++;
			if (!held.hasOlder && !held.loading) break;
		}
		const reachedStart = !h.held().hasOlder;
		return { pages, maxHeld, maxNodes, maxRows, reachedStart };
	}, SCROLL_BACK_SECONDS);
	const scrolledBack = await sample();
	await page.evaluate(async () => {
		const h = (window as unknown as { harness: { scroller(): HTMLElement | null } }).harness;
		for (let i = 0; i < 5; i++) {
			const el = h.scroller();
			if (el) el.scrollTop = el.scrollHeight;
			await new Promise((resolve) => setTimeout(resolve, 200));
		}
	});
	await page.waitForTimeout(1000);
	const heldAtEnd = await page.evaluate(() => (window as unknown as { harness: { held(): { items: number } } }).harness.held().items);
	const scrolled = await sample();

	// (3) A live turn: snapshots every 100 ms, new objects each, the last reply growing.
	await page.evaluate(() => {
		const el = (window as unknown as { harness: { scroller(): HTMLElement | null } }).harness.scroller();
		if (el) el.scrollTop = el.scrollHeight;
	});
	await resetPerf();
	const live = await page.evaluate(
		async ({ seconds, interval }) => {
			const h = (window as unknown as { harness: { stream(chunk: string): number } }).harness;
			const times: number[] = [];
			const end = performance.now() + seconds * 1000;
			while (performance.now() < end) {
				times.push(h.stream("Another few words of the streaming reply, with `code` and more. "));
				await new Promise((resolve) => setTimeout(resolve, interval));
			}
			times.sort((a, b) => a - b);
			const sum = times.reduce((a, b) => a + b, 0);
			return {
				updates: times.length,
				meanUpdateMs: Math.round((sum / times.length) * 10) / 10,
				p95UpdateMs: Math.round(times[Math.floor(times.length * 0.95)] ?? 0),
				worstUpdateMs: Math.round(times.at(-1) ?? 0),
			};
		},
		{ seconds: LIVE_SECONDS, interval: LIVE_INTERVAL_MS },
	);
	const streamed = await sample();

	// PROFILE=1: where a stream update's time goes (self time by function).
	if (process.env.PROFILE) {
		await cdp.send("Profiler.enable");
		await cdp.send("Profiler.setSamplingInterval", { interval: 200 });
		await cdp.send("Profiler.start");
		await page.evaluate(async () => {
			const h = (window as unknown as { harness: { stream(chunk: string): number } }).harness;
			for (let i = 0; i < 20; i++) {
				h.stream("More words. ");
				await new Promise((resolve) => setTimeout(resolve, 100));
			}
		});
		const { profile } = (await cdp.send("Profiler.stop")) as { profile: { nodes: { id: number; callFrame: { functionName: string; url: string; lineNumber: number }; hitCount?: number }[] } };
		const self = new Map<string, number>();
		let total = 0;
		for (const node of profile.nodes) {
			const f = node.callFrame;
			const key = `${f.functionName || "(anon)"} ${f.url.split("/").slice(-1)[0]?.split("?")[0]}:${f.lineNumber + 1}`;
			self.set(key, (self.get(key) ?? 0) + (node.hitCount ?? 0));
			total += node.hitCount ?? 0;
		}
		console.log(`PROFILE ${size} items (self %):`);
		for (const [key, hits] of [...self].sort((a, b) => b[1] - a[1]).slice(0, 30))
			console.log(`  ${((hits / total) * 100).toFixed(1)}%  ${key}`);
	}

	const heldAfterLive = await page.evaluate(() => (window as unknown as { harness: { held(): { items: number } } }).harness.held().items);
	const row = { items, turns, release: process.env.RELEASE !== "0", mountMs, opened, scroll, scrolledBack, heldAtEnd, backAtEnd: scrolled, live, heldAfterLive, afterLive: streamed };
	results.push(row);
	console.log(JSON.stringify(row));
}
const fmt = (s: Sample) =>
	`${s.heapMB}MB ${s.nodes}n ${s.rows}r ${s.images}img ${s.layers}L p95 ${s.p95FrameMs}/max ${s.worstFrameMs}ms LT ${s.longTasks}(${s.longTaskMs}ms)`;
console.log(`\nrelease ${process.env.RELEASE !== "0"} all ${process.env.ALL === "1"} | items | open | scrolled back (pages, held) | back at end (held) | live 2 min (held)`);
for (const r of results as any[])
	console.log(`${r.items} | ${fmt(r.opened)} | ${r.scroll.pages}p ${r.scroll.maxHeld}h start=${r.scroll.reachedStart} ${fmt(r.scrolledBack)} | ${r.heldAtEnd}h ${fmt(r.backAtEnd)} | ${r.heldAfterLive}h ${fmt(r.afterLive)} upd mean ${r.live.meanUpdateMs} p95 ${r.live.p95UpdateMs} max ${r.live.worstUpdateMs} ms`);
await app.close();
await vite.close();
process.exit(0);
