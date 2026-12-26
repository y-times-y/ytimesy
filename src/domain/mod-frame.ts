import { CANVAS_SANDBOX } from "./canvas";
import { type FrameTheme, frameThemeStyle } from "./frame-theme";
import { modBuiltinFiles } from "./mod-builtins";
import { MOD_DATA_MESSAGES } from "./mod-data";
import { isModFilePath, MOD_API_VERSION } from "./mod-manifest";

/**
 * What a mod's code runs in: a sandboxed frame like the canvas's
 * (`sandbox="allow-scripts"`, so an opaque origin of its own: no cookies,
 * storage or API of the app, no reaching the parent page), with a strict
 * policy first in the document. The policy blocks every way out of the frame
 * (fetch, sockets, forms, frames, remote scripts, images and fonts), so the
 * only door is the app's bridge (mod-bridge-protocol.ts), and through it only
 * what the manifest declares.
 */
export const MOD_SANDBOX = CANVAS_SANDBOX;

export const MOD_CSP = [
	"default-src 'none'",
	"script-src 'unsafe-inline'",
	"style-src 'unsafe-inline'",
	"img-src data: blob:",
	"font-src data:",
	"media-src data: blob:",
	"connect-src 'none'",
	"form-action 'none'",
	"base-uri 'none'",
	"frame-src 'none'",
	"worker-src 'none'",
].join("; ");

/**
 * The frame's side of the bridge: `window.ytimesy`. Every method returns a
 * promise; a call the manifest does not allow rejects with the reason.
 * Uncaught errors and the load are reported to the app (crash handling).
 */
export const MOD_SDK_SCRIPT = `<script>(() => {
	const pending = new Map();
	const handlers = {};
	const last = {};
	let next = 1;
	const post = (message) => parent.postMessage(Object.assign({ ytimesyMod: 1 }, message), "*");
	const call = (method, params) => new Promise((resolve, reject) => {
		const id = next++;
		pending.set(id, { resolve, reject });
		post({ id, method, params: params || {} });
	});
	// Nobody can see the window: frames wait and endless animations pause, with the last picture left in place.
	// For a scene the clock it draws by (performance.now and a frame's time) stops too, so it goes on without a jump.
	// A scene is also drawn at a pace the app sets (scene-pace.ts), always a whole number of the screen's frames apart.
	const frame = window.requestAnimationFrame.bind(window), clock = performance.now.bind(performance);
	const asked = new Map(), paused = new Set();
	let seen = true, away = 0, since = null, turn = 0, pace = 0, drawn = -Infinity, waiting = false;
	performance.now = () => (since === null ? clock() : since) - away;
	const wake = () => { if (!waiting && seen && asked.size) { waiting = true; frame(tick); } };
	const tick = (time) => {
		waiting = false;
		if (!seen) return;
		// 4 ms covers a screen that is not a multiple of the pace.
		if (!pace || time - drawn >= 1000 / pace - 4) {
			drawn = time;
			for (const [id, callback] of [...asked]) {
				// Cancelled by a callback before it.
				if (!asked.delete(id)) continue;
				try { callback(Math.max(0, time - away)); } catch (error) { reportError(error); }
			}
		}
		wake();
	};
	window.requestAnimationFrame = (callback) => { asked.set(++turn, callback); wake(); return turn; };
	window.cancelAnimationFrame = (id) => { asked.delete(id); };
	const rest = () => {
		for (const animation of document.getAnimations ? document.getAnimations() : []) {
			if (animation.playState !== "running" || !animation.effect || animation.effect.getComputedTiming().iterations !== Infinity) continue;
			animation.pause();
			paused.add(animation);
		}
	};
	addEventListener("animationstart", () => { if (!seen) rest(); }, true);
	const setSeen = (next, scene) => {
		if (next === seen) return;
		seen = next;
		if (!seen) { if (scene) since = clock(); rest(); return; }
		if (since !== null) { away += clock() - since; since = null; }
		wake();
		for (const animation of paused) if (animation.playState === "paused") animation.play();
		paused.clear();
	};
	// The graphics process restarted (sleep, a driver reset) and every canvas lost its picture. The app loads a scene
	// again; another page keeps its state and hears a resize, when pages draw their canvases anew.
	const known = new WeakSet();
	let redraw = 0;
	const back = () => { clearTimeout(redraw); redraw = setTimeout(() => { post({ type: "canvases-lost" }); dispatchEvent(new Event("resize")); }, 50); };
	const context = HTMLCanvasElement.prototype.getContext;
	HTMLCanvasElement.prototype.getContext = function (...asked) {
		if (!known.has(this)) {
			known.add(this);
			this.addEventListener("contextrestored", back);
			this.addEventListener("webglcontextrestored", back);
		}
		return context.apply(this, asked);
	};
	const crash = (error) => post({ type: "crash", message: String((error && error.message) || error || "error").slice(0, 300) });
	// The browser's "ResizeObserver loop" notice is not the mod's error: a page that sizes itself raises it.
	addEventListener("error", (event) => {
		if (/ResizeObserver loop/.test(String(event.message || ""))) return;
		crash(event.error || event.message);
	});
	addEventListener("unhandledrejection", (event) => crash(event.reason));
	addEventListener("message", (event) => {
		if (event.source !== parent) return;
		const message = event.data;
		if (!message || message.ytimesyMod !== 1) return;
		if (message.type === "are-you-ready") {
			// The page did not hear this frame load (a slow page load).
			if (document.readyState === "complete") post({ type: "ready" });
			return;
		}
		if (message.type === "theme") {
			const root = document.documentElement;
			const tokens = message.tokens && typeof message.tokens === "object" ? message.tokens : {};
			root.style.colorScheme = message.scheme === "light" ? "light" : "dark";
			for (const name of Object.keys(tokens))
				if (/^--app-[a-z-]+$/.test(name) && typeof tokens[name] === "string" && !/url|[;{}<]/i.test(tokens[name]))
					root.style.setProperty(name, tokens[name]);
			for (const handler of handlers.theme || []) {
				try { handler(Object.assign({}, tokens)); } catch (error) { crash(error); }
			}
			return;
		}
		if (message.type === "seen") pace = message.scene === true && message.pace > 0 ? message.pace : 0;
		if (message.type === "seen") return setSeen(message.seen !== false, message.scene === true);
		if (message.type === "event" && message.name === "data") {
			const update = message.data || {};
			for (const watcher of dataWatchers.slice()) {
				if (watcher.plugin !== update.plugin || watcher.key !== update.key) continue;
				try {
					watcher.handler(update.data
						? { ok: true, value: update.data.value, at: update.data.at }
						: { ok: false, code: update.code, message: DATA_TEXT[update.code] || "No data." });
				} catch (error) { crash(error); }
			}
			return;
		}
		if (message.type === "event") {
			last[message.name] = message.data;
			for (const handler of handlers[message.name] || []) {
				try {
					const result = handler(message.data);
					if (result && typeof result.catch === "function") result.catch(crash);
				} catch (error) { crash(error); }
			}
			return;
		}
		const waiting = pending.get(message.id);
		if (!waiting) return;
		pending.delete(message.id);
		if (message.error) {
			const failure = new Error(message.error);
			if (message.code) failure.code = message.code;
			waiting.reject(failure);
		}
		else waiting.resolve(message.result);
	});
	addEventListener("load", () => {
		post({ type: "ready" });
		const size = () => post({ type: "resize", height: document.documentElement.scrollHeight });
		size();
		if (typeof ResizeObserver === "function") new ResizeObserver(size).observe(document.documentElement);
	});
	const dataWatchers = [];
	const DATA_TEXT = ${JSON.stringify(MOD_DATA_MESSAGES)};
	const dataCall = (method, params) => call(method, params);
	const dataStart = (watcher) => dataCall("data.subscribe", { plugin: watcher.plugin, key: watcher.key }).then(
		(current) => watcher.handler(current
			? { ok: true, value: current.value, at: current.at }
			: { ok: false, code: "no-data", message: DATA_TEXT["no-data"] }),
		(error) => watcher.handler({ ok: false, code: error.code || "plugin-error", message: error.message }),
	);
	window.ytimesy = Object.freeze({
		api: ${MOD_API_VERSION},
		on: (name, handler) => { (handlers[name] = handlers[name] || []).push(handler); },
		chat: Object.freeze({
			read: () => call("chat.read"),
			send: (text) => call("chat.send", { text }),
		}),
		composer: Object.freeze({ insert: (text) => call("composer.insert", { text }) }),
		storage: Object.freeze({
			get: (key) => call("storage.get", { key }),
			set: (key, value) => call("storage.set", { key, value: String(value) }),
			remove: (key) => call("storage.remove", { key }),
		}),
		net: Object.freeze({ fetch: (url, init) => call("net.fetch", Object.assign({ url }, init || {})) }),
		status: Object.freeze({ set: (slot, text) => call("status.set", { slot, text }) }),
		block: window.__ytimesyBlock ? Object.freeze(window.__ytimesyBlock) : null,
		badge: Object.freeze({ set: (slot, count) => call("badge.set", { slot, count }) }),
		threads: Object.freeze({
			list: () => call("threads.list"),
			badge: (slot, thread, text, tone) => call("threads.badge", { slot, thread, text, tone }),
		}),
		overlay: Object.freeze({
			show: (slot) => call("overlay.show", { slot }),
			hide: (slot) => call("overlay.hide", { slot }),
		}),
		part: Object.freeze({
			onInput: (handler) => {
				(handlers["part.input"] = handlers["part.input"] || []).push(handler);
				if ("part.input" in last) handler(last["part.input"]);
			},
		}),
		data: Object.freeze({
			get: (plugin, key) => dataCall("data.get", { plugin, key }),
			call: (plugin, name, args) => dataCall("data.call", { plugin, name, args: args === undefined ? null : args }),
			subscribe: (plugin, key, handler) => {
				const watcher = { plugin, key, handler };
				dataWatchers.push(watcher);
				dataStart(watcher);
				return () => {
					const at = dataWatchers.indexOf(watcher);
					if (at >= 0) dataWatchers.splice(at, 1);
					if (!dataWatchers.some((other) => other.plugin === plugin && other.key === key))
						dataCall("data.unsubscribe", { plugin, key }).catch(() => undefined);
				};
			},
		}),
		app: Object.freeze({
			openThread: (id) => call("app.openThread", { id }),
			openFile: (path) => call("app.openFile", { path }),
		}),
	});
})();</script>`;

/**
 * The app's look, so a mod's page matches without loading anything. The app
 * then sends its live theme tokens (a user style's colours and fonts), which
 * replace these defaults; `ytimesy.on("theme", tokens => ...)` hears them too.
 */
const MOD_BASE_STYLE = `<style>:root{color-scheme:dark;--app-bg:#0a0a0a;--app-text:#ededed;--app-text-muted:#939393;--app-accent:#3b82f6;--app-surface:#141414;--app-border:#242424;--app-font:ui-sans-serif,-apple-system,"Inter",sans-serif;--app-font-mono:ui-monospace,SFMono-Regular,Menlo,monospace;font:13px/1.45 var(--app-font);color:var(--app-text);background:transparent}code,pre,kbd{font-family:var(--app-font-mono)}body{margin:0;padding:10px 12px}button{font:inherit;color:inherit;background:var(--app-surface);border:1px solid var(--app-border);border-radius:6px;padding:4px 10px;cursor:pointer}input,textarea{font:inherit;color:inherit;background:var(--app-surface);border:1px solid var(--app-border);border-radius:6px;padding:4px 8px}a{color:var(--app-accent)}</style>`;

const HEAD = `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${MOD_CSP}">${MOD_SDK_SCRIPT}${MOD_BASE_STYLE}`;
const headWith = (theme?: FrameTheme) =>
	theme ? `${HEAD}${frameThemeStyle(theme)}` : HEAD;

/**
 * What a reply block's frame is given before its own code runs
 * (`ytimesy.block`): the block's text and where it is. JSON with every `<`
 * escaped, so the text cannot end the script element.
 */
export type ModBlockBoot = {
	readonly via: "fence" | "directive";
	readonly name: string;
	readonly text: string;
	readonly attributes: Readonly<Record<string, string>>;
	/** Stable across reloads: the reply's id and the block's place in it. */
	readonly key: string;
};
function bootScript(block: ModBlockBoot) {
	const json = JSON.stringify(block)
		.replace(/</g, "\\u003c")
		.replace(/\u2028/g, "\\u2028")
		.replace(/\u2029/g, "\\u2029");
	return `<script>window.__ytimesyBlock=${json};</script>`;
}
const LEADING_DOCTYPE = /^(?:\s|<!--[\s\S]*?-->)*<!doctype[^>]*>/i;

/** Text placed inside a script element cannot end it early. */
function scriptSafe(code: string) {
	return code.replace(/<\/(script)/gi, "<\\/$1");
}

/**
 * The mod's own files are inlined where its page names them (`<script
 * src="x.js">`, `<link rel="stylesheet" href="x.css">`): the frame loads
 * nothing from anywhere.
 */
function inlineOwnFiles(html: string, files: Readonly<Record<string, string>>) {
	return html
		.replace(
			/<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>\s*<\/script>/gi,
			(tag, src: string) =>
				isModFilePath(src) && files[src] !== undefined
					? `<script>${scriptSafe(files[src] as string)}</script>`
					: tag,
		)
		.replace(
			/<link\b[^>]*\bhref=["']([^"']+)["'][^>]*>/gi,
			(tag, href: string) =>
				/stylesheet/i.test(tag) &&
				isModFilePath(href) &&
				files[href] !== undefined
					? `<style>${(files[href] as string).replace(/<\/(style)/gi, "<\\/$1")}</style>`
					: tag,
		);
}

/**
 * A page slot's document: the policy and the bridge first, then the app's
 * look (the person's theme, when given: frame-theme.ts), then the mod's page.
 */
export function modPageDocument(
	html: string,
	files: Readonly<Record<string, string>>,
	theme?: FrameTheme,
	block?: ModBlockBoot,
) {
	// The app's own files (mod-builtins.ts) are named like the mod's: they win, so a mod cannot shadow them.
	const page = inlineOwnFiles(html, { ...files, ...modBuiltinFiles() });
	const themed = headWith(theme);
	const head = block
		? themed.replace(
				MOD_SDK_SCRIPT,
				() => `${bootScript(block)}${MOD_SDK_SCRIPT}`,
			)
		: themed;
	const doctype = LEADING_DOCTYPE.exec(page);
	if (!doctype)
		return `<!doctype html><html><head>${head}</head><body>${page}</body></html>`;
	const end = doctype[0].length;
	return `${page.slice(0, end)}${head}${page.slice(end)}`;
}

/** The hidden frame that runs a mod's logic file (`main`). */
export function modLogicDocument(code: string, theme?: FrameTheme) {
	return `<!doctype html><html><head>${headWith(theme)}</head><body><script>${scriptSafe(code)}</script></body></html>`;
}
