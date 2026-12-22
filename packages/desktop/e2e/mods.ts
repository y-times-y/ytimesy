/**
 * Helpers for the customization journeys (mods-*.e2e.ts): Settings, Mods as a
 * person uses it, what the page shows, the problems it reported, and the web
 * app in a browser signed in as the same person.
 */
import { existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { type Browser, chromium, type Page } from "playwright-core";
import {
	SCENE_LAYERS_EXPRESSION,
	type SceneLayers,
} from "../../../src/domain/mod-scene-check";
import { EXAMPLE_MODS } from "../../../src/features/mods/examples";
import type { Desktop, E2eContext } from "./harness";

const CHROME =
	process.env.E2E_CHROME ??
	(process.platform === "darwin"
		? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
		: "/usr/bin/google-chrome");

/** Records every toast's type and text into `window.__e2eToasts`, kept after it fades. */
export const TOAST_RECORDER = `(() => {
	if (window.__e2eToasts) return;
	const seen = (window.__e2eToasts = []);
	const known = new WeakSet();
	const record = () => {
		for (const toast of document.querySelectorAll('[data-sonner-toast]')) {
			if (known.has(toast)) continue;
			const text = (toast.textContent || '').trim();
			if (!text) continue;
			known.add(toast);
			seen.push({ type: toast.getAttribute('data-type') || '', text: text.slice(0, 200) });
		}
	};
	new MutationObserver(record).observe(document, { childList: true, subtree: true, characterData: true });
})()`;

/** A toast that says something went wrong. */
export const PROBLEM_TOAST =
	/couldn'?t|could not|can'?t|cannot|failed|went wrong|error|try again|refused|not available/i;

/** React #418 (a hydration text mismatch) during load is known on main; set aside load-time only. */
const KNOWN_LOAD_ERROR = /Minified React error #418/;

export async function waitUntil(
	read: () => Promise<boolean>,
	what: string,
	timeoutMs = 30_000,
) {
	const end = Date.now() + timeoutMs;
	for (;;) {
		if (await read().catch(() => false)) return;
		if (Date.now() > end)
			throw new Error(
				`Timed out after ${timeoutMs / 1000} s waiting for ${what}`,
			);
		await delay(150);
	}
}

/**
 * The page's problems from now on: error toasts and the app's own exceptions
 * (React #418 at load set aside). A mod frame's errors (about:srcdoc) are the
 * mod's, handled by going back to its last working version, not the app's.
 */
export async function watchProblems(app: Desktop) {
	await app.c.send("Page.addScriptToEvaluateOnNewDocument", {
		source: TOAST_RECORDER,
	});
	await app.c.eval(TOAST_RECORDER, false);
	const pageErrors: string[] = [];
	app.c.on(
		"Runtime.exceptionThrown",
		(p: {
			exceptionDetails?: {
				url?: string;
				text?: string;
				exception?: { description?: string };
			};
		}) => {
			const details = p.exceptionDetails ?? {};
			if ((details.url ?? "").startsWith("about:srcdoc")) return;
			const text = String(
				details.exception?.description ?? details.text ?? "",
			).slice(0, 300);
			if (/about:srcdoc/.test(text)) return;
			pageErrors.push(text);
		},
	);
	return async () => {
		const toasts = await app.c
			.eval<{ type: string; text: string }[]>("window.__e2eToasts || []", false)
			.catch(() => []);
		return {
			toasts: toasts
				.filter(
					(toast) => toast.type === "error" || PROBLEM_TOAST.test(toast.text),
				)
				.map((toast) => toast.text),
			pageErrors: pageErrors.filter((error) => !KNOWN_LOAD_ERROR.test(error)),
		};
	};
}

/** Every toast so far (any type), for journeys that expect a calm notice. */
export function toastsSoFar(app: Desktop) {
	return app.c
		.eval<{ type: string; text: string }[]>("window.__e2eToasts || []", false)
		.then((toasts) => toasts.map((toast) => toast.text));
}

/** Whether a mod's frame for this slot is on the page and loaded. */
export function modLoaded(app: Desktop, slotKey: string) {
	return app.c.eval<boolean>(
		`Boolean(document.querySelector('iframe[data-mod-slot=${JSON.stringify(slotKey)}][data-mod-loaded=true]'))`,
		false,
	);
}

/** The home composer set to this computer and the key's first model, as a person who uses it. */
export async function useKeyModelHere(app: Desktop) {
	await app.openSidebar();
	await app.c.eval(
		`document.querySelector('.sidebar-section-add')?.click()`,
		false,
	);
	await delay(800);
	const place = await app.c.eval<string>(
		`document.querySelector('[data-kind=where-it-runs] button')?.textContent ?? ''`,
		false,
	);
	if (place && !place.includes("This computer")) {
		await app.c.eval(
			`document.querySelector('[data-kind=where-it-runs] button')?.click()`,
			false,
		);
		const option = `[...document.querySelectorAll('[role=option]')].find(e => e.textContent.includes('This computer'))`;
		await waitUntil(
			() => app.c.eval<boolean>(`Boolean(${option})`, false),
			'"This computer"',
		);
		await app.c.eval(`${option}?.click()`, false);
		await delay(400);
	}
	return app.pickModel(0);
}

/** Settings, then Mods, as a person clicks them (no reload: the composer keeps its model). */
export async function openModsSettings(app: Desktop) {
	await app.c.eval(TOAST_RECORDER, false);
	const open = await app.c.eval<boolean>(
		`Boolean(document.querySelector('[data-mods=settings]'))`,
		false,
	);
	if (open) return;
	await app.openSidebar();
	await app.c.eval(
		`document.querySelector('[data-slot=sidebar] button.sidebar-account')?.click()`,
		false,
	);
	await waitUntil(
		() =>
			app.c.eval<boolean>(
				`Boolean(document.querySelector('.settings-nav'))`,
				false,
			),
		"Settings",
	);
	await app.c.eval(
		`[...document.querySelectorAll('.settings-nav button')].find(b => b.textContent.trim() === 'Mods')?.click()`,
		false,
	);
	await waitUntil(
		() =>
			app.c.eval<boolean>(
				`Boolean(document.querySelector('[data-mods=settings]'))`,
				false,
			),
		"Settings, Mods",
	);
}

export async function closeSettings(app: Desktop) {
	await app.c.send("Input.dispatchKeyEvent", {
		type: "rawKeyDown",
		key: "Escape",
		code: "Escape",
		windowsVirtualKeyCode: 27,
	});
	await app.c.send("Input.dispatchKeyEvent", {
		type: "keyUp",
		key: "Escape",
		code: "Escape",
		windowsVirtualKeyCode: 27,
	});
	await delay(400);
}

/** Adds one of the ready-made mods the journeys use (the app does not list them). */
export async function addExample(app: Desktop, id: string) {
	const example = EXAMPLE_MODS.find((candidate) => candidate.id === id);
	if (!example) throw new Error(`No example mod "${id}"`);
	await app.c.eval(
		`window.ytimesyDesktop.mods.add(${JSON.stringify(id)}, ${JSON.stringify(example.files)})`,
	);
}

/** Starts a Customize chat with the request sent. Settings has no prompt box. */
export async function askCustomize(app: Desktop, text: string) {
	app.model.sent.add(text);
	const started = await app.c.eval<boolean>(
		`(() => { const detail = { request: ${JSON.stringify(text)}, handled: false, send: true }; window.dispatchEvent(new CustomEvent("ytimesy:open-customize", { detail })); return detail.handled; })()`,
		false,
	);
	if (!started) throw new Error("Customize did not start");
}

/** Clicks a button of Settings, Mods by its text (or data-mods name). */
export async function clickInMods(app: Desktop, label: string) {
	const found = await app.c.eval<boolean>(
		`(() => { const b = [...document.querySelectorAll('[data-mods=settings] button')].find(e => e.textContent.trim() === ${JSON.stringify(label)} || e.getAttribute('data-mods') === ${JSON.stringify(label)} || e.getAttribute('aria-label') === ${JSON.stringify(label)}); if (!b) return false; b.click(); return true; })()`,
		false,
	);
	if (!found) throw new Error(`No "${label}" in Settings, Mods`);
}

export function computed(app: Desktop, selector: string, property: string) {
	return app.c.eval<string | null>(
		`(() => { const e = document.querySelector(${JSON.stringify(selector)}); return e ? getComputedStyle(e).getPropertyValue(${JSON.stringify(property)}).trim() : null; })()`,
		false,
	);
}

/** The web app in a headless Chrome, signed in as the journey's person. */
export class WebTab {
	readonly pageErrors: string[] = [];
	private constructor(
		private readonly browser: Browser,
		readonly page: Page,
	) {}
	static async open(context: E2eContext, path = "/") {
		if (!existsSync(CHROME))
			throw new Error(`No Chrome at ${CHROME}: set E2E_CHROME`);
		const browser = await chromium.launch({
			executablePath: CHROME,
			headless: true,
		});
		const browserContext = await browser.newContext({
			viewport: { width: 1440, height: 900 },
		});
		await browserContext.addCookies([
			{
				name: "better-auth.session_token",
				value: context.cookie,
				url: context.origin,
				httpOnly: true,
			},
		]);
		await browserContext.addInitScript(TOAST_RECORDER);
		const page = await browserContext.newPage();
		const tab = new WebTab(browser, page);
		page.on("pageerror", (error) =>
			tab.pageErrors.push(String(error).slice(0, 300)),
		);
		await page.goto(`${context.origin}${path}`, {
			waitUntil: "domcontentloaded",
		});
		await page
			.getByRole("button", { name: "Reject all" })
			.click({ timeout: 4000 })
			.catch(() => undefined);
		await page.evaluate(() => {
			if (document.documentElement.dataset.sidebar !== "open")
				(
					document.querySelector(".left-sidebar-toggle") as HTMLElement | null
				)?.click();
		});
		return tab;
	}
	computed(selector: string, property: string) {
		return this.page.evaluate(
			([s, p]) => {
				const e = document.querySelector(s as string);
				return e
					? getComputedStyle(e)
							.getPropertyValue(p as string)
							.trim()
					: null;
			},
			[selector, property],
		);
	}
	async problems() {
		const toasts = await this.page
			.evaluate(
				() =>
					(
						window as unknown as {
							__e2eToasts?: { type: string; text: string }[];
						}
					).__e2eToasts ?? [],
			)
			.catch(() => []);
		return {
			toasts: toasts
				.filter(
					(toast) => toast.type === "error" || PROBLEM_TOAST.test(toast.text),
				)
				.map((toast) => toast.text),
			pageErrors: this.pageErrors.filter(
				(error) => !KNOWN_LOAD_ERROR.test(error),
			),
		};
	}
	async screenshot(path: string) {
		await this.page.screenshot({ path });
	}
	close() {
		return this.browser.close();
	}
}

/** A picture of the app's window for the proof folder (E2E_SHOTS), when set. */
export async function shot(app: Desktop, name: string) {
	const dir = process.env.E2E_SHOTS;
	if (!dir) return;
	const { mkdirSync, writeFileSync } = await import("node:fs");
	mkdirSync(dir, { recursive: true });
	const { data } = await app.c.send<{ data: string }>(
		"Page.captureScreenshot",
		{
			format: "png",
		},
	);
	writeFileSync(`${dir}/${name}.png`, Buffer.from(data, "base64"));
}

/**
 * Clicks a point of a mod's frame (x, y in the frame's own CSS pixels), as a
 * person's mouse does: the frame is sandboxed in its own process, so the test
 * cannot reach into it; what the click changed is read where the app keeps it.
 */
type DomNode = {
	nodeId: number;
	children?: DomNode[];
	contentDocument?: DomNode;
};

/**
 * Where an element inside a mod's frame is, relative to the frame, found
 * through the DOM domain (a page's layout differs between machines, so a
 * fixed point can miss it); null when the frame's document is not reachable.
 */
async function pointInFrame(
	app: Desktop,
	selector: string,
	inner: string,
): Promise<{ x: number; y: number } | null> {
	const { root } = await app.c.send<{ root: DomNode }>("DOM.getDocument", {
		depth: -1,
		pierce: true,
	});
	const { nodeId: frameId } = await app.c.send<{ nodeId: number }>(
		"DOM.querySelector",
		{ nodeId: root.nodeId, selector },
	);
	const find = (node: DomNode): DomNode | null => {
		if (node.nodeId === frameId) return node;
		for (const child of [
			...(node.children ?? []),
			...(node.contentDocument ? [node.contentDocument] : []),
		]) {
			const found = find(child);
			if (found) return found;
		}
		return null;
	};
	const document = find(root)?.contentDocument;
	if (!frameId || !document) return null;
	const { nodeId } = await app.c.send<{ nodeId: number }>("DOM.querySelector", {
		nodeId: document.nodeId,
		selector: inner,
	});
	if (!nodeId) return null;
	const [frameBox, box] = await Promise.all(
		[frameId, nodeId].map((id) =>
			app.c.send<{ model: { border: number[] } }>("DOM.getBoxModel", {
				nodeId: id,
			}),
		),
	);
	const center = (quad: number[]) => ({
		x: ((quad[0] ?? 0) + (quad[4] ?? 0)) / 2,
		y: ((quad[1] ?? 0) + (quad[5] ?? 0)) / 2,
	});
	const element = center(box.model.border);
	return {
		x: element.x - (frameBox.model.border[0] ?? 0),
		y: element.y - (frameBox.model.border[1] ?? 0),
	};
}

/** A click on an element inside a mod's frame, as a person clicks it; the point is the fallback. */
export async function clickInFrameOn(
	app: Desktop,
	selector: string,
	inner: string,
	fallback: { x: number; y: number },
) {
	// A frame that has not laid its content out yet has nothing to click: wait
	// for the element, and only then fall back to the point.
	let at = null;
	for (const end = Date.now() + 10_000; !at && Date.now() < end; ) {
		at = await pointInFrame(app, selector, inner).catch(() => null);
		if (!at) await delay(200);
	}
	await clickInFrame(app, selector, at?.x ?? fallback.x, at?.y ?? fallback.y);
}

export async function clickInFrame(
	app: Desktop,
	selector: string,
	x: number,
	y: number,
) {
	const box = await app.c.eval<{
		x: number;
		y: number;
		hit: string | null;
	} | null>(
		`(() => { const f = document.querySelector(${JSON.stringify(selector)}); const r = f?.getBoundingClientRect(); if (!r) return null; const at = document.elementFromPoint(r.x + ${x}, r.y + ${y}); return { x: r.x, y: r.y, hit: at === f ? null : at ? at.tagName.toLowerCase() + (at.className && typeof at.className === 'string' ? '.' + at.className.trim().split(/\\s+/).join('.') : '') : 'nothing' }; })()`,
		false,
	);
	if (!box) throw new Error(`No frame ${selector}`);
	if (box.hit)
		throw new Error(
			`The click at (${x}, ${y}) in ${selector} would land on ${box.hit}, not the frame`,
		);
	const at = { x: box.x + x, y: box.y + y };
	// A small move first, so the pointer enters the frame.
	for (const dx of [-6, 0])
		await app.c.send("Input.dispatchMouseEvent", {
			type: "mouseMoved",
			x: at.x + dx,
			y: at.y,
		});
	for (const type of ["mousePressed", "mouseReleased"])
		await app.c.send("Input.dispatchMouseEvent", {
			type,
			...at,
			button: "left",
			clickCount: 1,
		});
}

/**
 * How much a scene reads: the picture's luminance spread (brightest minus
 * darkest sample), how saturated its colour is, and how many distinct
 * colours it has, over the page behind the chat (the right three fifths).
 * A near-flat scene has a small spread and low saturation.
 */
export async function sceneMetrics(app: Desktop) {
	const { data } = await app.c.send<{ data: string }>(
		"Page.captureScreenshot",
		{ format: "png" },
	);
	return app.c.eval<{
		spread: number;
		saturation: number;
		distinct: number;
		blueOverRed: number;
	}>(
		`(async () => {
			const bin = atob(${JSON.stringify(data)});
			const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
			const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
			const canvas = document.createElement("canvas");
			canvas.width = bitmap.width;
			canvas.height = bitmap.height;
			const ctx = canvas.getContext("2d");
			ctx.drawImage(bitmap, 0, 0);
			const seen = new Set();
			let lo = 255, hi = 0, sat = 0, red = 0, blue = 0, n = 0;
			for (let i = 0; i < 12; i++) for (let j = 0; j < 12; j++) {
				const x = Math.floor(bitmap.width * (0.4 + 0.55 * (i + 0.5) / 12));
				const y = Math.floor(bitmap.height * (0.08 + 0.8 * (j + 0.5) / 12));
				const [r, g, b] = ctx.getImageData(x, y, 1, 1).data;
				const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
				lo = Math.min(lo, lum); hi = Math.max(hi, lum);
				sat += Math.max(r, g, b) - Math.min(r, g, b);
				red += r; blue += b; n++;
				seen.add((r >> 3) + "," + (g >> 3) + "," + (b >> 3));
			}
			return { spread: hi - lo, saturation: sat / n, distinct: seen.size, blueOverRed: (blue - red) / n };
		})()`,
		true,
	);
}

/**
 * The background mod's page read from its own debugging target (a sandboxed
 * srcdoc frame is its own target, not reachable through the page's DOM).
 */
export async function sceneTargetState(app: Desktop): Promise<string> {
	try {
		const port = app.debugPort;
		const list = (await (
			await fetch(`http://127.0.0.1:${port}/json/list`)
		).json()) as { type: string; url: string; webSocketDebuggerUrl?: string }[];
		const frames = list.filter(
			(target) => target.type === "iframe" && target.webSocketDebuggerUrl,
		);
		const out: string[] = [`targets: ${list.map((t) => t.type).join(",")}`];
		for (const frame of frames) {
			const socket = new WebSocket(frame.webSocketDebuggerUrl ?? "");
			const value = await new Promise<string>((resolve) => {
				const timer = setTimeout(() => resolve("no answer in 10 s"), 10_000);
				socket.onopen = () =>
					socket.send(
						JSON.stringify({
							id: 1,
							method: "Runtime.evaluate",
							params: {
								returnByValue: true,
								expression:
									"JSON.stringify({ url: location.href.slice(0, 40), html: document.documentElement.outerHTML.length, state: document.readyState, size: innerWidth + 'x' + innerHeight, ids: [...document.querySelectorAll('[id]')].map(e => e.id), seaBg: (document.getElementById('sea') ? getComputedStyle(document.getElementById('sea')).backgroundImage.slice(0, 60) : null), canvas: (document.getElementById('fx') ? document.getElementById('fx').width + 'x' + document.getElementById('fx').height : null), hidden: document.hidden, visibility: document.visibilityState, scripts: document.scripts.length })",
							},
						}),
					);
				socket.onmessage = (event) => {
					clearTimeout(timer);
					resolve(String(event.data).slice(0, 700));
				};
				socket.onerror = () => resolve("socket error");
			});
			socket.close();
			out.push(value);
		}
		return out.join(" | ");
	} catch (error) {
		return `unreadable: ${String(error)}`;
	}
}

/**
 * The scene page's layers (gradients, canvas) read from inside its frame, by
 * its own debugging target: no picture needed, so it works where a screenshot
 * of a sandboxed frame is not reliable (a Linux runner under xvfb).
 */
export async function sceneLayers(app: Desktop): Promise<SceneLayers | null> {
	const { targetInfos } = await app.c.send<{
		targetInfos: { targetId: string; type: string }[];
	}>("Target.getTargets");
	for (const target of targetInfos.filter((t) => t.type === "iframe")) {
		const { sessionId } = await app.c.send<{ sessionId: string }>(
			"Target.attachToTarget",
			{ targetId: target.targetId, flatten: true },
		);
		try {
			const result = await app.c.send<{ result: { value?: SceneLayers } }>(
				"Runtime.evaluate",
				{ expression: SCENE_LAYERS_EXPRESSION, returnByValue: true },
				sessionId,
			);
			if (
				result.result.value?.canvasWidth !== undefined &&
				result.result.value.sea
			)
				return result.result.value;
		} finally {
			await app.c.send("Target.detachFromTarget", { sessionId });
		}
	}
	return null;
}

/**
 * Watches the page while the agent works, for the calm-changes journey: what
 * moves on screen that the person did not move. Sampled in the page every
 * 40 ms (the right panel, the sidebar, the window's width, the chat's scroll,
 * the focused element, the regions' boxes, the mod frames), plus every layout
 * shift the browser reports and every mod frame that is added or reloaded.
 */
export const CALM_RECORDER = `(() => {
	if (window.__calm) return;
	const calm = { start: performance.now(), samples: [], shifts: [], frames: [], last: '' };
	window.__calm = calm;
	const box = (selector) => {
		const el = document.querySelector(selector);
		if (!el) return null;
		const r = el.getBoundingClientRect();
		return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)];
	};
	const snap = () => {
		const toggle = document.querySelector('.workspace-inspector-toggle');
		const inspector = document.querySelector('#workspace-inspector');
		const messages = document.querySelector('[data-slot=messages]');
		const scroller = messages && (messages.scrollHeight > messages.clientHeight ? messages : messages.querySelector('[data-slot=messages-scroll]') || messages);
		const active = document.activeElement;
		return {
			t: Math.round(performance.now() - calm.start),
			width: innerWidth,
			panelOpen: toggle ? toggle.getAttribute('aria-expanded') === 'true' : null,
			panelHidden: inspector ? inspector.getAttribute('aria-hidden') : null,
			panelTab: document.querySelector('[data-slot=right-panel-tab][aria-selected=true], [data-slot=right-panel-tab][data-active=true]')?.textContent?.trim() ?? null,
			sidebar: document.documentElement.dataset.sidebar ?? null,
			settings: Boolean(document.querySelector('[data-slot=settings]')),
			focus: active ? active.tagName.toLowerCase() + (active.getAttribute('data-slot') ? '[' + active.getAttribute('data-slot') + ']' : '') + (active.className && typeof active.className === 'string' ? '.' + active.className.split(' ')[0] : '') : null,
			scroll: scroller ? Math.round(scroller.scrollTop) : null,
			sidebarBox: box('[data-slot=sidebar]'),
			messagesBox: box('[data-slot=messages]'),
			composerBox: box('[data-slot=composer]'),
			panelBox: box('#workspace-inspector'),
			frames: document.querySelectorAll('iframe[data-mod-slot]:not([data-mod-pending])').length,
			loaded: document.querySelectorAll('iframe[data-mod-slot][data-mod-loaded=true]:not([data-mod-pending])').length,
		};
	};
	setInterval(() => {
		const s = snap();
		const key = JSON.stringify({ ...s, t: 0 });
		if (key !== calm.last) { calm.last = key; calm.samples.push(s); }
	}, 40);
	new PerformanceObserver((list) => {
		for (const e of list.getEntries())
			if (!e.hadRecentInput) calm.shifts.push({ t: Math.round(e.startTime - calm.start), value: e.value });
	}).observe({ type: 'layout-shift', buffered: true });
	new MutationObserver((records) => {
		for (const r of records) {
			if (r.type === 'childList') {
				for (const n of r.addedNodes) if (n.nodeType === 1 && (n.matches?.('iframe') || n.querySelector?.('iframe'))) { const f = n.matches('iframe') ? n : n.querySelector('iframe'); const b = f.getBoundingClientRect(); calm.frames.push({ t: Math.round(performance.now() - calm.start), what: 'added', slot: f.getAttribute('data-mod-slot'), mod: f.getAttribute('data-mod-frame'), visible: b.width > 0 && b.height > 0 }); }
				for (const n of r.removedNodes) if (n.nodeType === 1 && (n.matches?.('iframe') || n.querySelector?.('iframe'))) { const f = n.matches('iframe') ? n : n.querySelector('iframe'); calm.frames.push({ t: Math.round(performance.now() - calm.start), what: 'removed', slot: f.getAttribute('data-mod-slot'), mod: f.getAttribute('data-mod-frame'), visible: false }); }
			} else if (r.target.matches?.('iframe') && (r.attributeName === 'srcdoc' || r.attributeName === 'src' || (r.attributeName === 'data-mod-loaded' && r.target.getAttribute('data-mod-loaded') !== 'true')))
				calm.frames.push({ t: Math.round(performance.now() - calm.start), what: r.attributeName === 'data-mod-loaded' ? 'unloaded' : r.attributeName + ' changed' });
		}
	}).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['srcdoc', 'src', 'data-mod-loaded'] });
})()`;

/** The recorder's clock (ms since it started) at a wall-clock time (Date.now()). */
export function calmClock(app: Desktop, wallMs: number) {
	return app.c
		.eval<number>("performance.timeOrigin + window.__calm.start", false)
		.then((start) => Math.round(wallMs - start));
}

/** The app's page targets: the person's window (a page of the app without the probe flag) and any hidden probe windows. */
export async function pageWindows(app: Desktop) {
	const { targetInfos } = await app.c.send<{
		targetInfos: { targetId: string; type: string; url: string }[];
	}>("Target.getTargets");
	const pages = targetInfos.filter(
		(target) => target.type === "page" && /^https?:/.test(target.url),
	);
	return {
		visible: pages.filter((target) => !/[?&]probe=1/.test(target.url)).length,
		probes: pages.filter((target) => /[?&]probe=1/.test(target.url)),
	};
}

/** The probe window's address and the calls its bridge refused (diagnostics). */
export async function probeInfo(app: Desktop, targetId: string) {
	const { sessionId } = await app.c.send<{ sessionId: string }>(
		"Target.attachToTarget",
		{ targetId, flatten: true },
	);
	try {
		const result = await app.c.send<{ result: { value?: unknown } }>(
			"Runtime.evaluate",
			{
				expression:
					"JSON.stringify({ href: location.href, refused: window.ytimesyDesktop?.probeRefused?.() ?? null, slots: [...document.querySelectorAll('[data-slot]')].map((e) => e.getAttribute('data-slot')).slice(0, 40) })",
				returnByValue: true,
			},
			sessionId,
		);
		return String(result.result.value);
	} finally {
		await app.c
			.send("Target.detachFromTarget", { sessionId })
			.catch(() => undefined);
	}
}

/** A picture of a hidden probe window (what the agent's pictures are made from), as JPEG base64. */
export async function probePicture(app: Desktop, targetId: string) {
	const { sessionId } = await app.c.send<{ sessionId: string }>(
		"Target.attachToTarget",
		{ targetId, flatten: true },
	);
	try {
		const shot = await app.c.send<{ data: string }>(
			"Page.captureScreenshot",
			{ format: "jpeg", quality: 60 },
			sessionId,
		);
		return shot.data;
	} finally {
		await app.c
			.send("Target.detachFromTarget", { sessionId })
			.catch(() => undefined);
	}
}

export type CalmSummary = {
	shiftSum: number;
	panelChanges: number;
	sidebarChanges: number;
	settingsChanges: number;
	widthChanges: number;
	frameEvents: number;
	focusChanges: number;
	scrollJumps: number;
	samples: Record<string, unknown>[];
	shifts: { t: number; value: number }[];
	frames: {
		t: number;
		what: string;
		slot?: string | null;
		mod?: string | null;
		visible?: boolean;
	}[];
};

/** What the recorder saw, summed up (a value is counted each time it changes between samples). */
export async function calmReport(
	app: Desktop,
	/** Only what happened after this many ms on the recorder's clock (the sample before it is the baseline). */
	since = 0,
): Promise<CalmSummary> {
	const all = await app.c.eval<{
		samples: Record<string, unknown>[];
		shifts: { t: number; value: number }[];
		frames: {
			t: number;
			what: string;
			slot?: string | null;
			mod?: string | null;
			visible?: boolean;
		}[];
	}>("window.__calm", false);
	const first = all.samples.findIndex((s) => (s.t as number) > since);
	const raw = {
		samples: all.samples.slice(
			Math.max(0, (first < 0 ? all.samples.length : first) - 1),
		),
		shifts: all.shifts.filter((s) => s.t >= since),
		frames: all.frames.filter((f) => f.t >= since),
	};
	const changes = (field: string) => {
		let count = 0;
		for (let i = 1; i < raw.samples.length; i++)
			if (raw.samples[i]?.[field] !== raw.samples[i - 1]?.[field]) count++;
		return count;
	};
	let scrollJumps = 0;
	for (let i = 1; i < raw.samples.length; i++) {
		const a = raw.samples[i - 1]?.scroll;
		const b = raw.samples[i]?.scroll;
		if (typeof a === "number" && typeof b === "number" && b < a - 40)
			scrollJumps++;
	}
	return {
		shiftSum:
			Math.round(
				raw.shifts
					.filter((s) => s.t >= 0)
					.reduce((sum, s) => sum + s.value, 0) * 1000,
			) / 1000,
		panelChanges: changes("panelOpen"),
		sidebarChanges: changes("sidebar"),
		settingsChanges: changes("settings"),
		widthChanges: changes("width"),
		frameEvents: raw.frames.length,
		focusChanges: changes("focus"),
		scrollJumps,
		...raw,
	};
}
