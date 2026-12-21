import {
	clampRenderHeight,
	HTML_PREVIEW_ERROR_LIMIT,
	HTML_RENDER_HEIGHT,
	type HtmlPreviewCapture,
	type HtmlPreviewPort,
	htmlRenderDocument,
} from "../../../../src/domain/html-render.ts";

/**
 * Draws an inline page for the agent's html_preview (src/domain/html-render.ts):
 * the page in a hidden window of its own, never the app's window, then its
 * content height, console errors and a picture. The window is behind this
 * interface (electron-page.ts); a test replaces it with a fake.
 */
export interface PreviewPage {
	/** Loads the document at this content width; resolves when it has loaded or failed to. */
	load(document: string, width: number): Promise<void>;
	/** Console errors and warnings, uncaught exceptions included, in order. */
	consoleErrors(): readonly string[];
	/** The document's content height at the loaded width, after it settled. */
	contentHeight(): Promise<number>;
	/** The page's picture at this height, as base64 PNG; null when none could be taken. */
	capture(height: number): Promise<string | null>;
	close(): void;
}

/** How long a page may take to load and settle (ms). */
export const PREVIEW_TIMEOUT_MS = 15_000;
/** A message longer than this is cut. */
const MESSAGE_LIMIT = 300;

const withTimeout = async <T>(work: Promise<T>, what: string): Promise<T> => {
	let timer: NodeJS.Timeout | undefined;
	try {
		return await Promise.race([
			work,
			new Promise<never>((_, reject) => {
				timer = setTimeout(
					() => reject(new Error(`The page did not ${what} in time.`)),
					PREVIEW_TIMEOUT_MS,
				);
				timer.unref?.();
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
};

/** The preview port the app offers its chats, over a way to open a hidden page. */
export function createHtmlPreview(open: () => PreviewPage): HtmlPreviewPort {
	return async ({ html, mode, width }): Promise<HtmlPreviewCapture> => {
		const page = open();
		try {
			await withTimeout(
				page.load(htmlRenderDocument(html, { mode }), width),
				"load",
			);
			const measured = await withTimeout(page.contentHeight(), "settle");
			// Taller than the limit: drawn to the limit, the frame scrolls beyond it.
			const height = Number.isFinite(measured)
				? clampRenderHeight(measured)
				: HTML_RENDER_HEIGHT.fallback;
			const image = await withTimeout(page.capture(height), "draw").catch(
				() => null,
			);
			return {
				height,
				image,
				mediaType: "image/png",
				consoleErrors: page
					.consoleErrors()
					.map((line) =>
						line.replace(/\s+/g, " ").trim().slice(0, MESSAGE_LIMIT),
					)
					.filter(Boolean)
					.slice(0, HTML_PREVIEW_ERROR_LIMIT),
			};
		} finally {
			page.close();
		}
	};
}
