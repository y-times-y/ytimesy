import { BUILD_ID } from "#/lib/build-id";
import { diagnosticSwitchOn } from "./diagnostic-switches";

/**
 * Chrome's "Aw, Snap! Error code: 5" means the tab's renderer was killed; the
 * page cannot report its own death. So a small forensic record (route, build,
 * uptime, heap used and limit, DOM size, transcript rows, frames, images,
 * canvases, sockets, last user action) is kept in localStorage every 30 s
 * while the tab is visible and when it is hidden, and removed on pagehide. A
 * later load that finds a record that was never removed reports it once to
 * /api/client-error (Worker logs, message "client.error", kind
 * "renderer-lost"). Numbers and the route only, never page content.
 */
export const HEAP_SAMPLE_MS = 30_000;
const KEY_PREFIX = "ytimesy-forensics:";
const TAB_KEY = "ytimesy-forensics-tab";
const OTHER_TAB_STALE_MS = 3 * HEAP_SAMPLE_MS;

export type HeapRecord = {
	readonly heapMB: number;
	readonly peakMB: number;
	readonly at: number;
	readonly clean: boolean;
	readonly limitMB?: number;
	readonly route?: string;
	readonly build?: string;
	readonly uptimeS?: number;
	readonly domNodes?: number;
	readonly rows?: number;
	readonly frames?: number;
	readonly images?: number;
	readonly canvases?: number;
	readonly sockets?: number;
	readonly animations?: number;
	readonly deviceMemoryGB?: number;
	readonly lastActionMsAgo?: number;
	readonly hidden?: boolean;
	readonly dpr?: number;
	readonly windowW?: number;
	readonly windowH?: number;
	readonly screenW?: number;
	readonly screenH?: number;
	readonly cores?: number;
	readonly foreground?: boolean;
	readonly lite?: boolean;
	readonly gpu?: string;
	readonly chrome?: string;
	readonly platform?: string;
	/** The last five route changes and user actions: "kind:tag:secondsBeforeSample". */
	readonly recent?: string;
};

const megabytes = (bytes: unknown) =>
	typeof bytes === "number" && Number.isFinite(bytes)
		? Math.round(bytes / 1_048_576)
		: null;

export function heapMegabytes(source: {
	memory?: { usedJSHeapSize?: number };
}): number | null {
	return megabytes(source.memory?.usedJSHeapSize);
}

export function heapLimitMegabytes(source: {
	memory?: { jsHeapSizeLimit?: number };
}): number | null {
	return megabytes(source.memory?.jsHeapSizeLimit);
}

export function nextHeapRecord(
	previous: HeapRecord | null,
	sample: { heapMB: number; at: number } & Partial<HeapRecord>,
): HeapRecord {
	return {
		...sample,
		heapMB: sample.heapMB,
		peakMB: Math.max(previous?.peakMB ?? 0, sample.heapMB),
		at: sample.at,
		clean: false,
	};
}

const REPORTED_NUMBERS = [
	"heapMB",
	"limitMB",
	"uptimeS",
	"domNodes",
	"rows",
	"frames",
	"images",
	"canvases",
	"sockets",
	"animations",
	"deviceMemoryGB",
	"dpr",
	"windowW",
	"windowH",
	"screenW",
	"screenH",
	"cores",
	"lastActionMsAgo",
] as const;

const REPORTED_TEXT = ["gpu", "chrome", "platform", "recent"] as const;
const REPORTED_FLAGS = ["foreground", "lite"] as const;

export function lostRunReport(stored: unknown, now: number) {
	if (!stored || typeof stored !== "object") return null;
	const record = stored as Partial<HeapRecord>;
	if (record.clean !== false || typeof record.heapMB !== "number") return null;
	const numbers: Record<string, number> = {};
	for (const name of REPORTED_NUMBERS) {
		const value = record[name];
		if (typeof value === "number" && Number.isFinite(value) && value >= 0)
			numbers[name] = value;
	}
	const text: Record<string, string> = {};
	for (const name of REPORTED_TEXT) {
		const value = record[name];
		if (typeof value === "string") text[name] = value.slice(0, 200);
	}
	const flags: Record<string, boolean> = {};
	for (const name of REPORTED_FLAGS)
		if (typeof record[name] === "boolean")
			flags[name] = record[name] as boolean;
	return {
		kind: "renderer-lost" as const,
		...numbers,
		...text,
		...flags,
		heapMB: record.peakMB ?? record.heapMB,
		lastHeapMB: record.heapMB,
		lastSeenMsAgo: Math.max(0, now - (record.at ?? now)),
		route: typeof record.route === "string" ? record.route : undefined,
		lostBuild: typeof record.build === "string" ? record.build : undefined,
		hiddenAtEnd: record.hidden === true,
	};
}

/** Whether a stored record from this tab or another one is evidence of a lost run. */
export function isLostRun(
	record: Partial<HeapRecord> | null,
	own: boolean,
	now: number,
) {
	if (!record || record.clean !== false) return false;
	if (record.hidden && (record.uptimeS ?? 0) < 10) return false;
	if (own) return true;
	if (record.hidden) return false;
	return now - (record.at ?? now) > OTHER_TAB_STALE_MS;
}

/**
 * Counts open sockets without changing them: the constructor is wrapped in a
 * Proxy that returns the browser's own WebSocket objects. (A subclass changes
 * their immediate prototype, and noVNC refuses such a channel: "Raw channel
 * missing property: send", which broke the Desktop viewer.)
 */
export function openSocketCounter(target: { WebSocket: typeof WebSocket }) {
	const live = new Set<WebSocket>();
	try {
		target.WebSocket = new Proxy(target.WebSocket, {
			construct(Native, args, newTarget) {
				const socket = Reflect.construct(
					Native,
					args,
					newTarget === target.WebSocket ? Native : newTarget,
				) as WebSocket;
				live.add(socket);
				socket.addEventListener("close", () => live.delete(socket));
				return socket;
			},
		});
	} catch {}
	return () => live.size;
}

function gpuRenderer() {
	try {
		const gl = document.createElement("canvas").getContext("webgl");
		const info = gl?.getExtension("WEBGL_debug_renderer_info");
		const renderer = info
			? String(gl?.getParameter(info.UNMASKED_RENDERER_WEBGL))
			: undefined;
		gl?.getExtension("WEBGL_lose_context")?.loseContext();
		return renderer?.slice(0, 120);
	} catch {
		return undefined;
	}
}

function chromeVersion() {
	const brands = (
		navigator as {
			userAgentData?: { brands?: { brand: string; version: string }[] };
		}
	).userAgentData?.brands;
	const chrome = brands?.find((entry) => /chrom/i.test(entry.brand));
	return chrome
		? chrome.version
		: /Chrome\/(\d+)/.exec(navigator.userAgent)?.[1];
}

/** The last five route changes and user actions, newest last; tags only, never content. */
function recentEvents() {
	const events: { kind: string; at: number }[] = [];
	const add = (kind: string) => {
		events.push({ kind, at: Date.now() });
		if (events.length > 5) events.shift();
	};
	const target = (event: Event) => {
		const element = event.target instanceof Element ? event.target : null;
		const control = element?.closest("button,a,input,textarea,[role]");
		return (control?.tagName ?? element?.tagName ?? "?").toLowerCase();
	};
	for (const name of ["pointerdown", "keydown"])
		window.addEventListener(name, (event) => add(`${name}:${target(event)}`), {
			passive: true,
			capture: true,
		});
	let route = window.location.pathname;
	const routeChanged = () => {
		if (window.location.pathname === route) return;
		route = window.location.pathname;
		add(`route:${route.replace(/[0-9a-f-]{16,}/gi, ":id")}`);
	};
	window.addEventListener("popstate", routeChanged);
	setInterval(routeChanged, 1000);
	return (now: number) =>
		events
			.map((e) => `${e.kind}:${Math.round((now - e.at) / 1000)}s`)
			.join(" ");
}

function ownTabId() {
	try {
		let id = sessionStorage.getItem(TAB_KEY);
		if (!id) {
			id = Math.random().toString(36).slice(2, 10);
			sessionStorage.setItem(TAB_KEY, id);
		}
		return id;
	} catch {
		return "tab";
	}
}

function send(body: Record<string, unknown>) {
	try {
		const text = JSON.stringify({
			...body,
			path: window.location.pathname,
			build: BUILD_ID,
		});
		navigator.sendBeacon?.(
			"/api/client-error",
			new Blob([text], { type: "application/json" }),
		);
	} catch {}
}

function reportLostRuns(ownKey: string) {
	try {
		const now = Date.now();
		const keys: string[] = [];
		for (let i = 0; i < localStorage.length; i++) {
			const key = localStorage.key(i);
			if (key?.startsWith(KEY_PREFIX)) keys.push(key);
		}
		let sent = 0;
		for (const key of keys) {
			let record: Partial<HeapRecord> | null = null;
			try {
				record = JSON.parse(localStorage.getItem(key) ?? "null");
			} catch {}
			if (!isLostRun(record, key === ownKey, now)) continue;
			localStorage.removeItem(key);
			const lost = lostRunReport(record, now);
			if (lost && sent++ < 1)
				send({ message: "previous session ended abnormally", ...lost });
		}
	} catch {}
}

/** Install once, after hydration. No-op where Chrome's heap size is not offered. */
export function startHeapWatch() {
	if (heapMegabytes(performance as never) === null) return;
	const ownKey = KEY_PREFIX + ownTabId();
	reportLostRuns(ownKey);
	const startedAt = Date.now();
	const sockets = openSocketCounter(window);
	let lastAction = startedAt;
	const touch = () => {
		lastAction = Date.now();
	};
	for (const name of ["pointerdown", "keydown", "wheel"])
		window.addEventListener(name, touch, { passive: true, capture: true });
	const recent = recentEvents();
	const gpu = gpuRenderer();
	let record: HeapRecord | null = null;
	const sample = (hidden: boolean) => {
		const heapMB = heapMegabytes(performance as never);
		if (heapMB === null) return;
		const now = Date.now();
		const count = (selector: string) =>
			document.querySelectorAll(selector).length;
		record = nextHeapRecord(record, {
			heapMB,
			at: now,
			limitMB: heapLimitMegabytes(performance as never) ?? undefined,
			route: window.location.pathname.replace(/[0-9a-f-]{16,}/gi, ":id"),
			build: BUILD_ID,
			uptimeS: Math.round((now - startedAt) / 1000),
			domNodes: count("*"),
			rows: count("[data-row]"),
			frames: count("iframe"),
			images: count("img"),
			canvases: count("canvas"),
			sockets: sockets(),
			animations: document.getAnimations?.().length,
			deviceMemoryGB: (navigator as { deviceMemory?: number }).deviceMemory,
			lastActionMsAgo: now - lastAction,
			hidden,
			dpr: window.devicePixelRatio,
			windowW: window.innerWidth,
			windowH: window.innerHeight,
			screenW: screen.width,
			screenH: screen.height,
			cores: navigator.hardwareConcurrency,
			foreground: document.visibilityState === "visible" && document.hasFocus(),
			lite: diagnosticSwitchOn("lite"),
			gpu,
			chrome: chromeVersion(),
			platform: navigator.platform?.slice(0, 40),
			recent: recent(now),
		});
		try {
			localStorage.setItem(ownKey, JSON.stringify(record));
		} catch {}
	};
	sample(document.visibilityState === "hidden");
	setInterval(() => {
		if (document.visibilityState !== "hidden") sample(false);
	}, HEAP_SAMPLE_MS);
	document.addEventListener("visibilitychange", () =>
		sample(document.visibilityState === "hidden"),
	);
	window.addEventListener("pagehide", (event) => {
		if (event.persisted) return sample(true);
		try {
			localStorage.removeItem(ownKey);
		} catch {}
	});
	window.addEventListener("pageshow", (event) => {
		if (event.persisted) sample(false);
	});
}
