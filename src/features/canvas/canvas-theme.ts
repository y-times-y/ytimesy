import { type CanvasTheme, canvasThemeMessage } from "#/domain/canvas-kit";
import { onThemeChanged } from "../mods/frame-theme";
import { resolveColor } from "../mods/resolve-color";

/**
 * The app's active theme as a canvas's kit variables, read from the page's
 * computed styles (the same tokens the chat is drawn with). A token the page
 * does not define is left out, so the kit's own value stays.
 */
export function hostCanvasTheme(
	root: HTMLElement = document.documentElement,
): CanvasTheme {
	const style = getComputedStyle(root);
	const token = (name: string) => style.getPropertyValue(name).trim();
	const vars: Record<string, string> = {};
	const set = (name: string, value: string | undefined) => {
		if (value) vars[name] = value;
	};
	// Plain rgb, however the theme wrote it (color-mix() and oklab stay as written otherwise).
	set("bg", resolveColor(style.backgroundColor) ?? style.backgroundColor);
	set("text", resolveColor(style.color) ?? style.color);
	set("surface", token("--surface"));
	set("muted", token("--text-muted"));
	set("text-2", token("--list-text-secondary"));
	set("border", token("--menu-border"));
	set("accent", token("--accent-blue"));
	set("good", token("--diff-added-fg"));
	set("bad", token("--diff-removed-fg"));
	return {
		mode: style.colorScheme.includes("light") ? "light" : "dark",
		vars,
	};
}

const frames = new Set<HTMLIFrameElement>();
let observer: MutationObserver | null = null;

/** Sends the current theme to one canvas frame (it applies it live). */
export function sendCanvasTheme(frame: HTMLIFrameElement) {
	try {
		frame.contentWindow?.postMessage(
			canvasThemeMessage(hostCanvasTheme()),
			"*",
		);
	} catch {
		// A frame that is gone has nothing to theme.
	}
}

/**
 * Keeps a frame in step with the app's theme: it is told on every change of
 * the page's root (class, style or data-theme). One observer serves all frames.
 */
export function followCanvasTheme(frame: HTMLIFrameElement): () => void {
	frames.add(frame);
	if (!observer && typeof MutationObserver !== "undefined") {
		observer = new MutationObserver(() => {
			for (const each of frames) sendCanvasTheme(each);
		});
		observer.observe(document.documentElement, {
			attributes: true,
			attributeFilter: ["class", "style", "data-theme", "data-app-scheme"],
		});
	}
	// A theme the customizations apply (a stylesheet, not an attribute) changes the colours too.
	const stop = onThemeChanged(() => sendCanvasTheme(frame));
	return () => {
		stop();
		frames.delete(frame);
		if (!frames.size) {
			observer?.disconnect();
			observer = null;
		}
	};
}
