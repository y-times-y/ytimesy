// Perf and freeze proof for the "Continue a session" dialog, in a HIDDEN
// unpackaged Electron with its own profile and the REAL home (read only: only
// counts, sizes and timings are printed, never a title, prompt or content).
//
//   ADEMARK_APP=<electron binary> ADEMARK_APP_DIR=packages/desktop \
//   node --import tsx scripts/ademark/session-dialog-perf.ts --out <dir> --label before|after \
//        [--port 9981] [--inspect 9982] [--mode all|freeze|open|type|choose|idle]
//
// Needs stack.ts and `measure.ts --tests setup` in the same --out. The app
// is started with --inspect so the main process can be sampled (event loop
// delay, CPU, worker threads started). Page screenshots are never taken here:
// rows carry titles.
import { execFileSync } from "node:child_process";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import WebSocket from "ws";
import {
	discoverTool,
	opaqueSessionId,
} from "../../packages/desktop/src/local/agent-sessions";
import { AGENT_TOOLS } from "../../src/local-sessions/index";
import {
	Cdp,
	copyProfile,
	cpuSeconds,
	launch,
	ownPorts,
	pageTarget,
	stats,
} from "./lib";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		port: { type: "string", default: "9981" },
		inspect: { type: "string", default: "9982" },
		label: { type: "string", default: "run" },
		mode: { type: "string", default: "all" },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
const label = values.label as string;
const mode = values.mode as string;
const port = Number(values.port);
const inspectPort = Number(values.inspect);
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	modelUrl: string;
};
const REAL_HOME = os.homedir();
const round = (n: number) => Math.round(n * 10) / 10;

// ---- the main process, through its inspector ------------------------------------
class MainProbe {
	private id = 0;
	private waiting = new Map<number, (v: any) => void>();
	private constructor(private ws: WebSocket) {
		ws.on("message", (d) => {
			const m = JSON.parse(String(d));
			const w = this.waiting.get(m.id);
			if (w) {
				this.waiting.delete(m.id);
				w(m);
			}
		});
	}
	static async connect(port: number, pid: number) {
		const end = Date.now() + 30_000;
		for (;;) {
			try {
				const owner = execFileSync(
					"lsof",
					["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"],
					{
						encoding: "utf8",
						stdio: ["ignore", "pipe", "ignore"],
					},
				)
					.split("\n")
					.map((x) => x.trim());
				if (!owner.includes(String(pid))) throw new Error("not ours");
				const list = (await (
					await fetch(`http://127.0.0.1:${port}/json`)
				).json()) as {
					webSocketDebuggerUrl: string;
				}[];
				const ws = new WebSocket(list[0]!.webSocketDebuggerUrl, {
					perMessageDeflate: false,
				});
				await new Promise<void>((res, rej) => {
					ws.once("open", () => res());
					ws.once("error", rej);
				});
				return new MainProbe(ws);
			} catch {
				if (Date.now() > end) throw new Error("main inspector never came up");
				await delay(200);
			}
		}
	}
	async eval<T = any>(expression: string): Promise<T> {
		const id = ++this.id;
		const reply = await new Promise<any>((res) => {
			this.waiting.set(id, res);
			this.ws.send(
				JSON.stringify({
					id,
					method: "Runtime.evaluate",
					params: { expression, returnByValue: true },
				}),
			);
		});
		if (reply.result?.exceptionDetails)
			throw new Error(`main eval: ${reply.result.exceptionDetails.text}`);
		return reply.result?.result?.value as T;
	}
	close() {
		this.ws.close();
	}
}

const MAIN_INSTALL = `(() => {
	const g = globalThis;
	if (g.__sp) return true;
	const ph = process.getBuiltinModule('perf_hooks');
	const wt = process.getBuiltinModule('worker_threads');
	const h = ph.monitorEventLoopDelay({ resolution: 5 });
	h.enable();
	g.__sp = { h, workers: [], cpu0: process.cpuUsage(), t0: Date.now() };
	const W = wt.Worker;
	wt.Worker = class extends W {
		constructor(file, ...rest) {
			super(file, ...rest);
			g.__sp.workers.push([Date.now(), String(file).split('/').pop()]);
		}
	};
	return true;
})()`;
const MAIN_READ = `(() => {
	const s = globalThis.__sp;
	const h = s.h;
	const cpu = process.cpuUsage(s.cpu0);
	const r = {
		loopMaxMs: h.max / 1e6, loopP99Ms: h.percentile(99) / 1e6, loopMeanMs: h.mean / 1e6,
		cpuMs: (cpu.user + cpu.system) / 1000, wallMs: Date.now() - s.t0,
		workers: s.workers.slice(),
	};
	h.reset(); s.cpu0 = process.cpuUsage(); s.t0 = Date.now(); s.workers = [];
	return r;
})()`;

// ---- the page -----------------------------------------------------------------
const INSTRUMENT = `(() => {
	if (window.__perf) return;
	const P = (window.__perf = { long: [], loaf: [], marks: {}, keys: [] });
	try { new PerformanceObserver((l) => { for (const e of l.getEntries()) P.long.push([e.startTime, e.duration]); }).observe({ type: 'longtask', buffered: true }); } catch {}
	try { new PerformanceObserver((l) => { for (const e of l.getEntries()) P.loaf.push({ s: e.startTime, d: e.duration, b: e.blockingDuration, r: e.renderStart, sl: e.styleAndLayoutStart }); }).observe({ type: 'long-animation-frame', buffered: true }); } catch {}
	addEventListener('click', (e) => { P.click = e.timeStamp; }, true);
	window.__afterPaint = (cb) => requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = () => cb(performance.now()); c.port2.postMessage(0); });
	window.__dom = () => {
		const a = document.activeElement;
		const ta = document.querySelector('textarea');
		return {
			t: performance.now(),
			path: location.pathname,
			bodyPE: document.body.style.pointerEvents || 'unset',
			scrollLocked: document.body.hasAttribute('data-scroll-locked'),
			dialogs: document.querySelectorAll('[role=dialog]').length,
			overlays: document.querySelectorAll('[class*=overlay]').length,
			hiddenRoots: [...document.body.children].filter((e) => e.getAttribute('aria-hidden') === 'true' || e.hasAttribute('inert')).length,
			focus: a ? a.tagName + (a === document.body ? '' : '.' + String(a.className).slice(0, 30)) : null,
			composer: ta ? { disabled: ta.disabled, readOnly: ta.readOnly } : null,
			chip: Boolean(document.querySelector('.continuing-chip')), path: location.pathname, dialog: Boolean(document.querySelector('.agent-session-dialog')),
			reading: /Reading the session/.test(document.body.innerText),
			vis: document.visibilityState,
		};
	};
	window.__watch = (name, test) => {
		const mark = () => { if (P.marks[name] === undefined && test()) { P.marks[name] = performance.now(); window.__afterPaint((t) => { P.marks[name + 'Paint'] = t; }); return true; } return false; };
		if (mark()) return;
		const mo = new MutationObserver(() => { if (mark()) mo.disconnect(); });
		mo.observe(document, { childList: true, subtree: true, characterData: true });
	};
})()`;

async function waitFor(c: Cdp, expression: string, timeoutMs = 30_000) {
	const end = Date.now() + timeoutMs;
	for (;;) {
		try {
			if (await c.eval<boolean>(`Boolean(${expression})`, false)) return true;
		} catch {
			// navigating
		}
		if (Date.now() > end) return false;
		await delay(50);
	}
}

async function realClick(c: Cdp, selector: string, textMatch?: string) {
	const box = await c.eval<{ x: number; y: number } | null>(
		`(() => {
			const els = [...document.querySelectorAll(${JSON.stringify(selector)})];
			const el = ${textMatch ? `els.find((e) => e.textContent.includes(${JSON.stringify(textMatch)}))` : "els[0]"};
			if (!el) return null;
			el.scrollIntoView({ block: 'nearest' });
			const r = el.getBoundingClientRect();
			return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
		})()`,
		false,
	);
	if (!box) throw new Error(`no element ${selector}`);
	await c.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...box });
	await c.send("Input.dispatchMouseEvent", {
		type: "mousePressed",
		...box,
		button: "left",
		clickCount: 1,
	});
	await c.send("Input.dispatchMouseEvent", {
		type: "mouseReleased",
		...box,
		button: "left",
		clickCount: 1,
	});
}

type Win = {
	long: [number, number][];
	loaf: { s: number; d: number; b: number; r: number; sl: number }[];
};
const inWindow = (w: Win, from: number, to: number) => ({
	longtasks: w.long
		.filter(([s, d]) => s + d >= from && s <= to)
		.map(([, d]) => Math.round(d)),
	loaf: w.loaf
		.filter((e) => e.s + e.d >= from && e.s <= to)
		.map((e) => ({
			ms: Math.round(e.d),
			blockMs: Math.round(e.b),
			layoutMs: e.sl ? Math.round(e.s + e.d - e.sl) : null,
		})),
});
const getWin = (c: Cdp) =>
	c.eval<Win>(`({ long: __perf.long, loaf: __perf.loaf })`, false);

/** The listed sessions with their sizes on disk (file stats only: no content is read, nothing but sizes is kept). */
async function sessionSizes() {
	const sizes = new Map<string, { agent: string; bytes: number | null }>();
	for (const tool of AGENT_TOOLS) {
		const found = discoverTool(REAL_HOME, tool);
		for (const s of found.sessions) {
			let bytes: number | null = null;
			try {
				if (/\.(jsonl|json)$/.test(s.ref.location))
					bytes = statSync(s.ref.location).size;
			} catch {
				// gone
			}
			sizes.set(opaqueSessionId(s.ref), { agent: tool, bytes });
		}
	}
	return sizes;
}

const profile = join(out, `profile-real-${label}`);
copyProfile(join(out, "profile-base"), profile);
const results: Record<string, any> = { label, mode };
const app = launch({
	profile,
	origin: stack.origin,
	port,
	home: REAL_HOME,
	modelUrl: stack.modelUrl,
	extraArgs: [`--inspect=${inspectPort}`],
	extraEnv: { YTIMESY_LOCAL_FIRST: "*", YTIMESY_DEV_HIDE_WINDOW: "1" },
});
const sampler: { t: number; cpu: number }[] = [];
try {
	const started = Date.now();
	const mainProbe = await MainProbe.connect(inspectPort, app.pid);
	await mainProbe.eval(MAIN_INSTALL);
	const target = await pageTarget(port, 90_000);
	const c = await Cdp.connect(target.webSocketDebuggerUrl);
	await c.send("Runtime.enable");
	await c.send("Page.enable");
	await c.send("Page.addScriptToEvaluateOnNewDocument", { source: INSTRUMENT });
	await c.eval(INSTRUMENT, false);
	await waitFor(
		c,
		`document.querySelector('textarea[placeholder^="What would you like"]')`,
		60_000,
	);
	results.startupToComposerMs = Date.now() - started;
	const startup = await mainProbe.eval<any>(MAIN_READ);
	results.startup = {
		mainCpuMs: Math.round(startup.cpuMs),
		wallMs: startup.wallMs,
		loopMaxMs: round(startup.loopMaxMs),
		workersStarted: startup.workers.map((w: any) => w[1]),
	};
	// The first look at the composer: the setup modal (if offered) is skipped once, so it never covers the chip later.
	// (The freeze mode skips nothing: the setup modal must not be there after a choice.)
	if (mode !== "freeze") {
		await c.send("Page.navigate", { url: `${stack.origin}/` });
		await waitFor(c, `document.querySelector('textarea')`, 40_000);
		await delay(4000);
		await c.key("O", { key: "O", code: "KeyO", vk: 79, modifiers: 12 });
		if (await waitFor(c, `document.querySelector('.sic-modal')`, 15_000)) {
			await c.key("Escape", { key: "Escape", code: "Escape", vk: 27 });
			await delay(500);
		}
	}
	// Idle: CPU of the whole tree, in 2 s windows (a sync tick, a scan or a leak shows as a peak).
	const idleMs = mode === "all" || mode === "idle" ? 130_000 : 10_000;
	const cpuStart = cpuSeconds(app.pid);
	let lastCpu = cpuStart;
	const peaks: number[] = [];
	for (let t = 0; t < idleMs; t += 2000) {
		await delay(2000);
		const now = cpuSeconds(app.pid);
		peaks.push((now - lastCpu) / 2);
		lastCpu = now;
	}
	const idle = await mainProbe.eval<any>(MAIN_READ);
	results.idle = {
		seconds: idleMs / 1000,
		treeCpuS: round(lastCpu - cpuStart),
		peakTreeCpuPct: round(Math.max(...peaks) * 100),
		peakAfter40sPct: round(Math.max(0, ...peaks.slice(20)) * 100),
		treeCpuAfter40sS: round(peaks.slice(20).reduce((a, b) => a + b * 2, 0)),
		mainCpuMs: Math.round(idle.cpuMs),
		loopMaxMs: round(idle.loopMaxMs),
		workersStarted: idle.workers.map((w: any) => w[1]),
	};
	const base = await c.eval<string>("location.origin", false);

	const open = async (via: "settings-all" | "settings-claude") => {
		await c.send("Page.navigate", { url: `${base}/?settings=import` });
		await waitFor(
			c,
			`document.querySelector('.settings-row[data-agent] button')`,
			40_000,
		);
		await delay(300);
		await c.eval(`__perf.marks = {}`, false);
		await c.eval(
			`__watch('dialog', () => document.querySelector('.agent-session-dialog')); __watch('rows', () => document.querySelector('.agent-sessions-row'))`,
			false,
		);
		const before = await getWin(c);
		void before;
		if (via === "settings-all") await realClick(c, ".sic-link");
		else await realClick(c, `.settings-row[data-agent="claude"] button`);
	};

	if (mode === "all" || mode === "freeze") {
		// The owner's path: Settings > Import > Browse > click a session.
		const freeze: Record<string, any> = {};
		await open("settings-claude");
		await waitFor(c, `document.querySelector('.agent-sessions-row')`, 60_000);
		await delay(500);
		await mainProbe.eval(MAIN_READ);
		const clickAt = await c.eval<number>(`performance.now()`, false);
		await realClick(c, ".agent-session-dialog .agent-sessions-row");
		const samples: any[] = [];
		const until = Date.now() + 12_000;
		while (Date.now() < until) {
			samples.push(await c.eval(`__dom()`, false));
			await delay(100);
		}
		const win = await getWin(c);
		const main = await mainProbe.eval<any>(MAIN_READ);
		freeze.click = { atMs: Math.round(clickAt) };
		freeze.timeline = samples
			.filter(
				(s, i) =>
					i === 0 ||
					JSON.stringify({ ...s, t: 0 }) !==
						JSON.stringify({ ...samples[i - 1], t: 0 }),
			)
			.map((s) => ({ afterMs: Math.round(s.t - clickAt), ...s, t: undefined }));
		freeze.final = samples.at(-1);
		freeze.page = inWindow(win, clickAt, clickAt + 12_000);
		freeze.main = {
			loopMaxMs: round(main.loopMaxMs),
			loopP99Ms: round(main.loopP99Ms),
			cpuMs: Math.round(main.cpuMs),
			workersStarted: main.workers.map((w: any) => w[1]),
		};
		// Is the UI alive: a real click on the composer and a key reach it.
		await realClick(
			c,
			`textarea[placeholder^="What would you like"], textarea`,
		);
		await c.key("x");
		freeze.composerAcceptsKey = await c.eval<boolean>(
			`(() => { const t = document.querySelector('textarea'); return Boolean(t && t.value.includes('x')); })()`,
			false,
		);
		results.freeze = freeze;
	}

	const openFromChip = async (fast = false) => {
		await c.send("Page.navigate", { url: `${base}/` });
		await waitFor(c, `document.querySelector('textarea')`, 40_000);
		if (fast) {
			// The page's own read has just started when the click comes: the main process cache is cold.
			await waitFor(c, `document.querySelector('.local-folder-chip')`, 3_000);
			await delay(400);
		}
		if (
			!fast ||
			!(await c.eval<boolean>(
				`Boolean(document.querySelector('.local-folder-chip'))`,
				false,
			))
		) {
			await delay(4000);
			await c.key("O", { key: "O", code: "KeyO", vk: 79, modifiers: 12 });
			await waitFor(
				c,
				`document.querySelector('textarea[placeholder^="What would you like"]')`,
				20_000,
			);
			await waitFor(c, `document.querySelector('.local-folder-chip')`, 6_000);
		}
		if (
			!(await c.eval<boolean>(
				`Boolean(document.querySelector('.local-folder-chip'))`,
				false,
			))
		)
			throw new Error(
				`no folder chip: ${JSON.stringify(await c.eval(`({ path: location.pathname, text: document.body.innerText.slice(0, 200).replace(/\\s+/g, ' '), chips: [...document.querySelectorAll('[class*=chip],[aria-label*=older]')].map((e) => e.className + '|' + e.getAttribute('aria-label')).slice(0, 8), slots: [...document.querySelectorAll('[data-slot]')].map((e) => e.dataset.slot).slice(0, 20) })`, false))}`,
			);
		await c.eval(`__perf.marks = {}`, false);
		await c.eval(
			`__watch('dialog', () => document.querySelector('.agent-session-dialog')); __watch('rows', () => document.querySelector('.agent-sessions-row'));
			 if (!window.__keyHook) { window.__keyHook = true; document.addEventListener('input', (e) => { const t0 = e.timeStamp; __afterPaint((t) => __perf.keys.push(t - t0)); }, true); }`,
			false,
		);
		await realClick(c, '.local-folder-chip [data-slot="menu-select-trigger"]');
		await waitFor(
			c,
			`[...document.querySelectorAll('[role=option], .project-picker-new')].some((e) => e.textContent.includes('Continue a session'))`,
			5000,
		);
		const seen = await c.eval<any>(
			`({ options: [...document.querySelectorAll('[role=option]')].map((e) => e.textContent.slice(0, 30)), modal: Boolean(document.querySelector('.sic-modal')), triggers: document.querySelectorAll('.local-folder-chip [data-slot="menu-select-trigger"]').length, path: location.pathname })`,
			false,
		);
		if (!seen.options.some((o: string) => o.includes("Continue a session")))
			throw new Error(`no Continue a session option: ${JSON.stringify(seen)}`);
		// A person takes a moment between opening the menu and choosing.
		await delay(400);
		await realClick(c, ".project-picker-new", "Continue a session");
		const t0 = await c.eval<number>(`__perf.click`, false);
		return t0;
	};
	const readOpen = async (t0: number) => {
		await waitFor(c, `__perf.marks.rowsPaint !== undefined`, 60_000);
		await delay(400);
		const m = await c.eval<Record<string, number>>(`__perf.marks`, false);
		const win = await getWin(c);
		const end = (m.rowsPaint ?? m.dialogPaint ?? t0) + 300;
		const dom = await c.eval<any>(
			`({ nodes: document.querySelectorAll('.agent-session-dialog *').length, rows: document.querySelectorAll('.agent-sessions-row').length, rowEls: document.querySelectorAll('.agent-sessions-row').length, panelTextLen: (document.querySelector('.agent-session-dialog')?.innerText || '').length })`,
			false,
		);
		const resources = await c.eval<unknown[]>(
			`performance.getEntriesByType('resource').filter((e) => e.startTime > ${t0} - 1500).map((e) => [e.name.split('/').pop().slice(0, 40), Math.round(e.startTime - ${t0}), Math.round(e.duration), e.transferSize])`,
			false,
		);
		return {
			domMs: m.dialog === undefined ? null : round(m.dialog - t0),
			firstPaintMs:
				m.dialogPaint === undefined ? null : round(m.dialogPaint - t0),
			listInteractiveMs:
				m.rowsPaint === undefined ? null : round(m.rowsPaint - t0),
			...dom,
			...inWindow(win, t0, end),
		};
	};
	const closeDialog = async () => {
		await c.key("Escape", { key: "Escape", code: "Escape", vk: 27 });
		await waitFor(c, `!document.querySelector('.agent-session-dialog')`, 5000);
	};

	if (mode === "all" || mode === "open" || mode === "cold") {
		await mainProbe.eval(MAIN_READ);
		const bridge = await c.eval<any>(
			`(async () => { const l = window.ytimesyDesktop.local.agentSessions.list; const a = performance.now(); const r = await l({ refresh: true }); const b = performance.now(); const r2 = await l(); const c2 = performance.now(); return { refreshMs: b - a, warmMs: c2 - b, n: r.sessions.length, bytes: JSON.stringify(r).length }; })()`,
		);
		const scanMain = await mainProbe.eval<any>(MAIN_READ);
		results.bridge = {
			refreshMs: Math.round(bridge.refreshMs),
			warmMs: round(bridge.warmMs),
			sessions: bridge.n,
			jsonBytes: bridge.bytes,
			scanMainCpuMs: Math.round(scanMain.cpuMs),
			scanLoopMaxMs: round(scanMain.loopMaxMs),
		};
		// Cold: the main process cache has expired (the TTL is 120 s); a page just loaded starts its own read.
		await delay(mode === "all" || mode === "cold" ? 125_000 : 0);
		await mainProbe.eval(MAIN_READ);
		const t0 = await openFromChip(true);
		results.coldOpen = await readOpen(t0);
		results.coldOpen.main = await mainProbe.eval<any>(MAIN_READ).then((m) => ({
			loopMaxMs: round(m.loopMaxMs),
			cpuMs: Math.round(m.cpuMs),
		}));
		await closeDialog();
		await delay(500);
		// Warm: the same page, a second open a moment later.
		await c.eval(`__perf.marks = {}`, false);
		await c.eval(
			`__watch('dialog', () => document.querySelector('.agent-session-dialog')); __watch('rows', () => document.querySelector('.agent-sessions-row'))`,
			false,
		);
		await realClick(c, '.local-folder-chip [data-slot="menu-select-trigger"]');
		await waitFor(
			c,
			`[...document.querySelectorAll('[role=option], .project-picker-new')].some((e) => e.textContent.includes('Continue a session'))`,
			5000,
		);
		await delay(400);
		await realClick(c, ".project-picker-new", "Continue a session");
		const w0 = await c.eval<number>(`__perf.click`, false);
		results.warmOpen = await readOpen(w0);
		// Typing: 10 real keystrokes, 150 ms apart; time to the next paint after each.
		await c.eval(
			`document.querySelector('.agent-session-dialog-search').focus(); __perf.keys = []`,
			false,
		);
		const k0 = await c.eval<number>(`performance.now()`, false);
		for (const ch of "the fix app") {
			await c.key(ch, ch === " " ? { key: " ", code: "Space", vk: 32 } : {});
			await delay(150);
		}
		const kw = await getWin(c);
		const keys = await c.eval<number[]>(`__perf.keys`, false);
		const rowsAfter = await c.eval<number>(
			`document.querySelectorAll('.agent-sessions-row').length`,
			false,
		);
		results.typing = {
			keystrokes: keys.length,
			keyToPaintMs: keys.map((k) => round(k)),
			...stats(keys),
			rowsAfter,
			...inWindow(kw, k0, k0 + 2500),
		};
		await closeDialog();
	}

	if (mode === "all" || mode === "choose") {
		const sizes = await sessionSizes();
		const listed = await c.eval<{ id: string; agent: string }[]>(
			`window.ytimesyDesktop.local.agentSessions.list().then((r) => r.sessions.map((s) => ({ id: s.id, agent: s.agent })))`,
		);
		const withSize = listed
			.map((s) => ({ ...s, bytes: sizes.get(s.id)?.bytes ?? null }))
			.filter(
				(s): s is { id: string; agent: string; bytes: number } =>
					s.bytes !== null && s.bytes > 0,
			)
			.sort((a, b) => a.bytes - b.bytes);
		results.chooseCandidates = {
			listed: listed.length,
			withFileSize: withSize.length,
			bytesMin: withSize[0]?.bytes,
			bytesMedian: withSize[withSize.length >> 1]?.bytes,
			bytesMax: withSize.at(-1)?.bytes,
		};
		const picks = [
			["small", withSize[0]],
			["median", withSize[withSize.length >> 1]],
			["large", withSize.at(-1)],
		] as const;
		results.choose = {};
		for (const [name, pick] of picks) {
			if (!pick) continue;
			await openFromChip();
			await waitFor(c, `__perf.marks.rowsPaint !== undefined`, 60_000);
			await delay(300);
			// Narrow the list to the session by its title (read in the page, never printed), then click its row.
			const found = await c.eval<boolean>(
				`(async () => {
					const r = await window.ytimesyDesktop.local.agentSessions.list();
					const s = r.sessions.find((x) => x.id === ${JSON.stringify(pick.id)});
					if (!s) return false;
					const input = document.querySelector('.agent-session-dialog-search');
					Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, s.title || s.folder);
					input.dispatchEvent(new Event('input', { bubbles: true }));
					return true;
				})()`,
			);
			if (!found) {
				results.choose[name] = { error: "not in the list" };
				continue;
			}
			await waitFor(
				c,
				`document.querySelector('[data-session-id="${pick.id}"]')`,
				10_000,
			);
			await delay(300);
			await c.eval(
				`__perf.marks = {}; __watch('reading', () => /Reading the session/.test(document.body.innerText)); __watch('chip', () => document.querySelector('.continuing-chip'))`,
				false,
			);
			await mainProbe.eval(MAIN_READ);
			await realClick(c, `[data-session-id="${pick.id}"]`);
			const c0 = await c.eval<number>(`__perf.click`, false);
			const done = await waitFor(
				c,
				`__perf.marks.chipPaint !== undefined`,
				90_000,
			);
			await delay(500);
			const m = await c.eval<Record<string, number>>(`__perf.marks`, false);
			const win = await getWin(c);
			const main = await mainProbe.eval<any>(MAIN_READ);
			const row: Record<string, any> = {
				bytes: pick.bytes,
				agent: pick.agent,
				readingShownMs:
					m.readingPaint === undefined ? null : round(m.readingPaint - c0),
				chipMs:
					done && m.chipPaint !== undefined ? round(m.chipPaint - c0) : null,
				...inWindow(win, c0, (m.chipPaint ?? c0 + 90_000) + 500),
				mainLoopMaxMs: round(main.loopMaxMs),
				mainCpuMs: Math.round(main.cpuMs),
				workersStarted: main.workers.map((w: any) => w[1]),
			};
			if (!done) row.state = await c.eval(`__dom()`, false);
			results.choose[name] = row;
		}
	}

	if (mode === "big") {
		// Pick the largest Claude Code and Codex sessions and a short one; for 90 s after the choice sample the layout every second.
		const sizes = await sessionSizes();
		const listed = await c.eval<{ id: string; agent: string }[]>(
			`window.ytimesyDesktop.local.agentSessions.list().then((r) => r.sessions.map((s) => ({ id: s.id, agent: s.agent })))`,
		);
		const withSize = listed
			.map((s) => ({ ...s, bytes: sizes.get(s.id)?.bytes ?? null }))
			.filter(
				(s): s is { id: string; agent: string; bytes: number } =>
					s.bytes !== null && s.bytes > 0,
			)
			.sort((a, b) => a.bytes - b.bytes);
		const largest = (agent: string) =>
			withSize.filter((s) => s.agent === agent).at(-1);
		const only = process.env.BIG_ONLY;
		const picks = [
			["short", withSize.find((s) => s.bytes > 8_000)],
			["claudeLargest", largest("claude")],
			["codexLargest", largest("codex")],
		].filter(([n]) => !only || only === n) as [
			string,
			(typeof withSize)[number] | undefined,
		][];
		results.big = {};
		for (const [name, pick] of picks) {
			if (!pick) continue;
			await openFromChip();
			await waitFor(c, `__perf.marks.rowsPaint !== undefined`, 60_000);
			await delay(300);
			await c.eval(
				`(async () => {
					const r = await window.ytimesyDesktop.local.agentSessions.list();
					const s = r.sessions.find((x) => x.id === ${JSON.stringify(pick.id)});
					const input = document.querySelector('.agent-session-dialog-search');
					Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, s.title || s.folder);
					input.dispatchEvent(new Event('input', { bubbles: true }));
				})()`,
			);
			await waitFor(
				c,
				`document.querySelector('[data-session-id="${pick.id}"]')`,
				10_000,
			);
			await delay(300);
			const SAMPLER = `window.__samp = []; window.__sampT = performance.now();
				 window.__sample = () => { const p = document.querySelector('.welcome-panel'); const ta = document.querySelector('textarea'); const r = ta ? ta.getBoundingClientRect() : null; const tl = document.querySelector('.session-timeline');
				 return { t: Math.round(performance.now() - window.__sampT), layout: p ? p.dataset.layout : null, scrollH: p ? p.scrollHeight : null, rows: document.querySelectorAll('li[data-index]').length, domNodes: document.querySelectorAll('*').length, composerInView: Boolean(r && r.top >= 0 && r.bottom <= innerHeight), composerY: r ? Math.round(r.top) : null, chip: Boolean(document.querySelector('.continuing-chip')), path: location.pathname, dialog: Boolean(document.querySelector('.agent-session-dialog')), focused: document.activeElement === ta, textLen: (p ? p.innerText : '').length, reading: /Reading the session/.test(document.body.innerText) }; };`;
			await c.send("Page.addScriptToEvaluateOnNewDocument", {
				source: SAMPLER,
			});
			await c.eval(SAMPLER, false);
			await mainProbe.eval(MAIN_READ);
			await realClick(c, `[data-session-id="${pick.id}"]`);
			const c0 = await c.eval<number>(`__perf.click`, false);
			const samples: any[] = [];
			const until = Date.now() + 90_000;
			let settled = 0;
			while (Date.now() < until && settled < 6) {
				const sm = await c.eval<any>(`__sample()`, false).catch(() => null);
				if (sm) {
					samples.push(sm);
					const done =
						(sm.chip || sm.path.startsWith("/thread")) &&
						!sm.dialog &&
						sm.composerInView &&
						sm.rows > 0;
					settled = done ? settled + 1 : 0;
				}
				await delay(1000);
			}
			const win = await getWin(c);
			const main = await mainProbe.eval<any>(MAIN_READ);
			const long = inWindow(win, c0, c0 + 95_000).longtasks;
			const shotAt = samples.find((x) => x.textLen < 20 && !x.reading);
			let blankShot: string | null = null;
			if (shotAt) {
				const shot = await c.send("Page.captureScreenshot", { format: "png" });
				blankShot = join(out, `big-${label}-${name}-blank.png`);
				writeFileSync(blankShot, Buffer.from((shot as any).data, "base64"));
			}
			// Scroll up: load earlier items; rows stay bounded?
			await c.eval(
				`(() => { const l = document.querySelector('.session-timeline'); if (l) l.scrollTop = 0; })()`,
				false,
			);
			await delay(2500);
			const afterUp = await c.eval<any>(`__sample()`, false);
			results.big[name] = {
				agent: pick.agent,
				bytes: pick.bytes,
				sampleCount: samples.length,
				timeline: samples
					.filter(
						(x, i) =>
							i === 0 ||
							i === samples.length - 1 ||
							JSON.stringify({ ...x, t: 0 }) !==
								JSON.stringify({ ...samples[i - 1], t: 0 }),
					)
					.slice(0, 40),
				maxRows: Math.max(0, ...samples.map((x) => x.rows)),
				maxScrollH: Math.max(0, ...samples.map((x) => x.scrollH ?? 0)),
				firstComposerInViewMs:
					samples.find(
						(x) =>
							(x.chip || x.path.startsWith("/thread")) &&
							!x.dialog &&
							x.composerInView &&
							x.rows > 0,
					)?.t ?? null,
				blankSamples: samples.filter((x) => x.textLen < 20 && !x.reading)
					.length,
				blankShot,
				longtasks: long.filter((d) => d > 50),
				maxLongMs: Math.max(0, ...long),
				afterScrollUp: afterUp,
				mainLoopMaxMs: round(main.loopMaxMs),
			};
			void c0;
		}
	}

	writeFileSync(
		join(out, `dialog-perf-${label}-${mode}.json`),
		JSON.stringify(results, null, 2),
	);
	console.log(JSON.stringify(results, null, 2));
	mainProbe.close();
	c.close();
} finally {
	app.kill();
	void sampler;
	void stats;
	void ownPorts;
}
