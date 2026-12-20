import { BrowserWindow } from "electron";
import type { PreviewPage } from "./html-preview.ts";

/** Taller than any page is kept (html-render.ts); the window never needs more. */
const MAX_WINDOW_HEIGHT = 2000;

/**
 * A hidden window for one preview: sandboxed, no Node, an in-memory session
 * that blocks every request but the page's own data (the frame it will really
 * run in has no network either), no pop-ups and no navigation away. Pictures
 * are the window's own (capturePage), so the person's windows never move.
 */
export function openElectronPreviewPage(): PreviewPage {
	const window = new BrowserWindow({
		show: false,
		frame: false,
		width: 720,
		height: 800,
		useContentSize: true,
		skipTaskbar: true,
		focusable: false,
		webPreferences: {
			sandbox: true,
			contextIsolation: true,
			nodeIntegration: false,
			// A fresh in-memory session: nothing of the app's cookies or storage.
			partition: `html-preview-${Math.random().toString(36).slice(2)}`,
			backgroundThrottling: false,
			spellcheck: false,
		},
	});
	const contents = window.webContents;
	contents.session.webRequest.onBeforeRequest((details, answer) => {
		answer({ cancel: !/^(?:data|blob|about):/i.test(details.url) });
	});
	contents.setWindowOpenHandler(() => ({ action: "deny" }));
	contents.on("will-navigate", (event) => event.preventDefault());
	const errors: string[] = [];
	contents.on("console-message", (event) => {
		// Electron's own notice about the policy (shown only unpackaged) is not the page's.
		if (/^Electron Security Warning/.test(event.message)) return;
		if (event.level === "error" || event.level === "warning")
			errors.push(event.message);
	});
	const settle = () =>
		contents.executeJavaScript(
			"new Promise((done) => { const wait = () => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 60))); document.fonts && document.fonts.ready ? document.fonts.ready.then(wait, wait) : wait(); })",
			true,
		);
	return {
		load: async (document, width) => {
			window.setContentSize(width, 800);
			await new Promise<void>((resolve) => {
				contents.once("did-finish-load", () => resolve());
				contents.once("did-fail-load", (_event, _code, description) => {
					errors.push(`The page failed to load: ${description}`);
					resolve();
				});
				void contents.loadURL(
					`data:text/html;charset=utf-8;base64,${Buffer.from(document, "utf8").toString("base64")}`,
				);
			});
			await settle();
		},
		consoleErrors: () => errors,
		contentHeight: async () => {
			// A short window, so a page that fills its viewport (a document with no doctype does) reports its content, not the window.
			const [width = 720] = window.getContentSize();
			window.setContentSize(width, 100);
			await settle();
			const height = (await contents.executeJavaScript(
				// The frame's own measure (canvas-kit.ts): the page's height, not the window's.
				"(() => { const d = document.documentElement; return Math.ceil(Math.max(d.getBoundingClientRect().height, d.scrollHeight > d.clientHeight + 1 ? d.scrollHeight : 0)); })()",
				true,
			)) as number;
			return height;
		},
		capture: async (height) => {
			if (contents.isDestroyed()) return null;
			const [width = 720] = window.getContentSize();
			window.setContentSize(width, Math.min(MAX_WINDOW_HEIGHT, height));
			await settle();
			const image = await contents.capturePage(undefined, {
				stayHidden: true,
				stayAwake: true,
			});
			return image.isEmpty() ? null : image.toPNG().toString("base64");
		},
		close: () => {
			if (!window.isDestroyed()) window.destroy();
		},
	};
}
