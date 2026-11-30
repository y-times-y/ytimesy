/**
 * What a very long chat costs in the desktop app's window, measured:
 *
 *   xvfb-run -a node --import tsx packages/desktop/harness/long-chat-serve.mts [turns…]
 *
 * For each size it opens the chat (real SessionTimeline, synthetic items),
 * then (1) opens it, (2) scrolls from the end back to the start, and (3) runs
 * a live turn that streams into it, and prints heap, DOM nodes, mounted rows
 * and the time the page spent, as JSON lines and a table. No account needed.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import { createServer, type Plugin } from "vite";

const here = path.dirname(fileURLToPath(import.meta.url));
const desktop = path.resolve(here, "..");
const PORT = Number(process.env.HARNESS_PORT ?? 5297);
const sizes = process.argv.slice(2).map(Number).filter(Boolean);
if (!sizes.length) sizes.push(250, 1250, 5000);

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

const vite = await createServer({
	configFile: false,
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
	args: [desktop, `--app-url=http://127.0.0.1:${PORT}/long-chat.html`, "--no-sandbox", "--enable-precise-memory-info", "--js-flags=--expose-gc"],
	env: { ...process.env, XDG_CONFIG_HOME: `/tmp/long-chat-${Date.now()}` },
	timeout: 60_000,
});
const page = await app.firstWindow();
page.on("console", (m) => { if (["error", "warning"].includes(m.type())) console.log(`[page ${m.type()}]`, m.text().slice(0, 300)); });
page.on("pageerror", (e) => console.log("[pageerror]", e.message.slice(0, 500)));
page.on("response", (r) => { if (r.status() >= 400) console.log(`[http ${r.status()}]`, r.url().slice(0, 160)); });
await page.setViewportSize({ width: 1280, height: 800 }).catch(() => undefined);
// tsx adds a __name helper to functions sent to the page: it defines it.
await page.addInitScript("window.__name = (f) => f;");
// The app opens the server's origin; this page is a path on it.
await page.goto(`http://127.0.0.1:${PORT}/long-chat.html`, { waitUntil: "commit", timeout: 240_000 });
await page.waitForFunction(() => Boolean((window as unknown as { harness?: unknown }).harness), null, { timeout: 240_000 });

type Sample = { heapMB: number; nodes: number; rows: number };
const sample = (): Promise<Sample> =>
	page.evaluate(async () => {
		(window as unknown as { gc?: () => void }).gc?.();
		await new Promise((resolve) => setTimeout(resolve, 100));
		const h = (window as unknown as { harness: { nodes(): number; mountedRows(): number } }).harness;
		const memory = (performance as unknown as { memory: { usedJSHeapSize: number } }).memory;
		return { heapMB: Math.round(memory.usedJSHeapSize / 1048576), nodes: h.nodes(), rows: h.mountedRows() };
	});

const results: Record<string, unknown>[] = [];
for (const turns of sizes) {
	// Fresh page state for each size.
	await page.reload();
	await page.waitForFunction(() => Boolean((window as unknown as { harness?: unknown }).harness), null, { timeout: 120_000 });
	const base = await sample();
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
	const items = await page.evaluate(() => (window as unknown as { harness: { itemCount(): number } }).harness.itemCount());
	const opened = await sample();

	// (2) Scroll from the end to the start in steps, as a person scrolling back.
	const scroll = await page.evaluate(async () => {
		const h = (window as unknown as { harness: { scroller(): HTMLElement | null; nodes(): number } }).harness;
		const el = h.scroller();
		if (!el) return { error: "no scroller" };
		const frames: number[] = [];
		let last = performance.now();
		let running = true;
		const tick = () => {
			const now = performance.now();
			frames.push(now - last);
			last = now;
			if (running) requestAnimationFrame(tick);
		};
		requestAnimationFrame(tick);
		let maxNodes = 0;
		const total = el.scrollHeight - el.clientHeight;
		const steps = 120;
		for (let i = 0; i <= steps; i++) {
			el.scrollTop = total - (total * i) / steps;
			await new Promise((resolve) => setTimeout(resolve, 40));
			maxNodes = Math.max(maxNodes, h.nodes());
		}
		running = false;
		frames.sort((a, b) => a - b);
		return {
			scrollHeightPx: el.scrollHeight,
			p95FrameMs: Math.round(frames[Math.floor(frames.length * 0.95)] ?? 0),
			worstFrameMs: Math.round(frames.at(-1) ?? 0),
			maxNodes,
		};
	});
	const scrolled = await sample();

	const cdp = await page.context().newCDPSession(page);
	if (process.env.HARNESS_PROFILE) await cdp.send("Profiler.enable").then(() => cdp.send("Profiler.start"));
	// (3) A live turn: 60 snapshots a few hundred characters apart, new objects each.
	const live = await page.evaluate(async () => {
		const h = (window as unknown as { harness: { stream(chunk: string): number; scroller(): HTMLElement | null } }).harness;
		const el = h.scroller();
		if (el) el.scrollTop = el.scrollHeight;
		const times: number[] = [];
		for (let i = 0; i < 60; i++) {
			times.push(h.stream("Another few words of the streaming reply, with `code` and more. "));
			await new Promise((resolve) => setTimeout(resolve, 50));
		}
		times.sort((a, b) => a - b);
		const sum = times.reduce((a, b) => a + b, 0);
		return { meanUpdateMs: Math.round(sum / times.length), p95UpdateMs: Math.round(times[Math.floor(times.length * 0.95)] ?? 0), worstUpdateMs: Math.round(times.at(-1) ?? 0) };
	});
	let hot: string[] = [];
	if (process.env.HARNESS_PROFILE) {
		const { profile } = (await cdp.send("Profiler.stop")) as unknown as { profile: { nodes: { id: number; callFrame: { functionName: string; url: string; lineNumber: number }; }[]; samples: number[]; timeDeltas: number[] } };
		const self = new Map<number, number>();
		profile.samples.forEach((id, i) => self.set(id, (self.get(id) ?? 0) + (profile.timeDeltas[i] ?? 0)));
		const byName = new Map<string, number>();
		for (const node of profile.nodes) {
			const label = `${node.callFrame.functionName || "(anon)"} ${node.callFrame.url.split("/").slice(-2).join("/")}:${node.callFrame.lineNumber}`;
			byName.set(label, (byName.get(label) ?? 0) + (self.get(node.id) ?? 0));
		}
		hot = [...byName.entries()].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([name, us]) => `${Math.round(us / 1000)} ms  ${name}`);
		console.log(`hot spots while streaming (${turns} turns):\n  ` + hot.join("\n  "));
	}
	const streamed = await sample();

	const row = { turns, items, baselineHeapMB: base.heapMB, mountMs, opened, scroll, afterScroll: scrolled, live, afterLive: streamed };
	results.push(row);
	console.log(JSON.stringify(row));
}
console.log("\nitems | open: heap MB, nodes, rows | scroll back: p95/worst frame ms, max nodes | live: mean/p95 update ms | heap after");
for (const r of results as any[])
	console.log(`${String(r.items).padStart(6)} | ${r.opened.heapMB} MB ${r.opened.nodes} n ${r.opened.rows} r (mount ${r.mountMs} ms) | ${r.scroll.p95FrameMs}/${r.scroll.worstFrameMs} ms, ${r.scroll.maxNodes} n | ${r.live.meanUpdateMs}/${r.live.p95UpdateMs} ms | ${r.afterLive.heapMB} MB`);
await app.close();
await vite.close();
process.exit(0);
