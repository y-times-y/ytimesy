import { canvasDocument } from "./canvas";
import { canvasProblems } from "./canvas-check";
import type { CanvasTheme } from "./canvas-kit";

/**
 * Showing a finished HTML page inline in the chat (a chart, a diagram, a
 * mockup, a small interactive explainer), in two steps: `html_preview`
 * draws the page where the agent can see it (a picture, the content height,
 * the console's errors), and `html_render` shows it in the thread above the
 * reply, in the canvas's sandboxed frame (canvas.ts: no network, an opaque
 * origin) with the app's theme tokens (canvas-kit.ts).
 *
 * The page is kept with the chat's item (a canvas item marked `inline`), so
 * it shows again on reload and on other devices and needs no new storage.
 */
export const HTML_PREVIEW_TOOL = "html_preview";
export const HTML_RENDER_TOOL = "html_render";

/** The most characters of one page (512 KB). */
export const HTML_RENDER_LIMIT = 512 * 1024;
export const HTML_RENDER_TITLE_LIMIT = 80;
/** The inline frame's height in pixels: what a page may ask for, and what it falls back to. */
export const HTML_RENDER_HEIGHT = {
	min: 80,
	max: 2000,
	fallback: 360,
} as const;
/** The widths a preview is drawn at: the chat's column, and a narrow window. */
export const HTML_PREVIEW_WIDTHS = { wide: 720, narrow: 360 } as const;
/** The most console messages a preview reports. */
export const HTML_PREVIEW_ERROR_LIMIT = 8;

export const clampRenderHeight = (height: number) =>
	Math.min(
		HTML_RENDER_HEIGHT.max,
		Math.max(HTML_RENDER_HEIGHT.min, Math.ceil(height)),
	);

/** A report below this is a document that is not laid out (hidden, or not built yet), not a page. */
const UNLAID_HEIGHT = 40;

/**
 * The inline frame's next height: it starts at the previewed height and
 * follows the page's own reports, but never takes one from a document that
 * is not laid out, so it cannot collapse and jump back.
 */
export function nextInlineHeight(
	current: number,
	reported: number,
	overflow: boolean,
) {
	if (!(reported >= UNLAID_HEIGHT)) return current;
	// A page wider than the frame scrolls sideways: room for that bar.
	return clampRenderHeight(reported + (overflow ? 16 : 0));
}

/**
 * How a page picks its colors. Every name here is a variable the kit sets in
 * the frame (canvas-kit.ts), and a domain test keeps the two in step.
 */
export const HTML_THEME_GUIDE = `Theme: the page is drawn in the app's own colors, dark or light, and follows the app when it changes. Use these CSS variables, never fixed colors: --yt-bg (page background), --yt-text (main text), --yt-text-2 (secondary text), --yt-muted (captions and axes), --yt-surface and --yt-surface-2 (boxes), --yt-border, --yt-accent (the one highlight), --yt-good, --yt-warn, --yt-bad, --yt-info (status), --yt-c1 to --yt-c6 (chart series, in order), --yt-radius (corners), --yt-font and --yt-mono (fonts). The page already sets the background, the text color and the font; do not set them again. In SVG use fill="var(--yt-c1)" or style="fill:var(--yt-text)". A color that is not a variable breaks in the other mode.`;

/** How a page lays itself out in the thread. */
export const HTML_LAYOUT_GUIDE = `Layout: the page is the content only, drawn inside the chat message. No page title, no outer card, border or shadow, no own background: the message is the frame. The frame is up to ${HTML_PREVIEW_WIDTHS.wide}px wide and about ${HTML_PREVIEW_WIDTHS.narrow}px in a narrow window, and already has 16px of padding. Use fluid widths (width:100%, grid with repeat(auto-fit,minmax(min(220px,100%),1fr)), flex-wrap), never a fixed width wider than ${HTML_PREVIEW_WIDTHS.narrow}px. Boxes inside it use 16px padding and var(--yt-radius). Give a chart or canvas a fixed pixel height (for example height:240px) so it does not grow with its width. A wide table goes in a div with overflow-x:auto. Do not use vh or vw units: the frame is as tall as the content. Keep it under about ${HTML_RENDER_HEIGHT.max}px tall, short labels, no paragraphs, no emoji.`;

/** Rules of the frame the page runs in. */
export const HTML_RULES_GUIDE = `Rules: one self-contained page, HTML fragment or full document, up to ${Math.round(HTML_RENDER_LIMIT / 1024)} KB. All CSS, script and data are inline; images are data: URIs or inline SVG. The frame is sandboxed and offline: no network (no CDN, web fonts, remote images, fetch, forms), no storage. Script runs, so a small interactive explainer works. The kit has helpers: <div data-yt-chart='{"type":"bar","x":["A","B"],"series":[{"name":"Sales","y":[3,5]}]}'></div> draws a bar, line or donut chart, <div data-yt-spark='[3,5,4]'></div> a sparkline; classes yt-card, yt-grid, yt-row, yt-stack, yt-stat, yt-table, yt-pill, yt-kv, yt-scroll.`;

/** The description of html_preview. */
export const HTML_PREVIEW_DESCRIPTION = `Draw a finished HTML page where you can check it before showing it to the person. Use it for a chart, diagram, mockup or small interactive explainer that a message cannot say in text. It returns the page's content height in pixels, the console's errors and warnings, and, when this chat can draw pages, a picture of the page in the app's current mode. Look at the picture, fix what is wrong (clipped text, overflow, a chart too small, colors that do not follow the theme) and preview again. When it looks right, call ${HTML_RENDER_TOOL} with the same html. Where no picture can be drawn the result says so and carries the structure checks only.
${HTML_THEME_GUIDE}
${HTML_LAYOUT_GUIDE}
${HTML_RULES_GUIDE}`;

/** The description of html_render. */
export const HTML_RENDER_DESCRIPTION = `Show a page in the conversation, above your reply: it stays in the chat, on reload and on the person's other devices. Preview it first (${HTML_PREVIEW_TOOL}) and pass the same html. Pass the content height the preview reported as height so the frame fits with no scrolling and nothing shifts; without it the frame starts at ${HTML_RENDER_HEIGHT.fallback}px and then fits itself. Show once; your reply says what to look at in a line and does not repeat the page. A refused page says why: fix it and call again.
${HTML_THEME_GUIDE}
${HTML_LAYOUT_GUIDE}
${HTML_RULES_GUIDE}`;

/** The few lines of system guidance; the descriptions have the rules. */
export function htmlRenderInstructions(
	names: { preview: string; render: string } = {
		preview: HTML_PREVIEW_TOOL,
		render: HTML_RENDER_TOOL,
	},
): string {
	return `Inline pages: for a chart, diagram, mockup or small interactive explainer that is more than a typed artifact says, write one HTML page, check it with ${names.preview}, then show it with ${names.render}, above a one-line reply. The rules (theme variables, layout, size) are in the tools' descriptions. Plain text for anything a sentence says better.`;
}

/**
 * A page the frame must not run: the frame would block it anyway (its policy
 * has no network), so the agent is told before the person sees a broken page.
 * Null when the page may be shown.
 */
export function htmlRenderRefusal(html: string): string | null {
	if (!html.trim()) return "The page is empty. Pass the HTML.";
	if (html.length > HTML_RENDER_LIMIT)
		return `The page has ${html.length.toLocaleString("en-US")} characters; the limit is ${HTML_RENDER_LIMIT.toLocaleString("en-US")} (${Math.round(HTML_RENDER_LIMIT / 1024)} KB). Inline less (smaller images, minified code) or split it into two pages.`;
	if (/<script\b[^>]*\bsrc\s*=\s*["']?(?:https?:)?\/\//i.test(html))
		return "The page loads a script from the network (<script src=...>). The frame is offline: inline the script, or draw with the kit's charts (data-yt-chart) or inline SVG.";
	if (
		/\b(?:fetch\s*\(|new\s+XMLHttpRequest|new\s+WebSocket|new\s+EventSource|navigator\.sendBeacon|import\s*\(\s*["']https?:)/.test(
			html,
		)
	)
		return "The page makes network requests (fetch, XHR, WebSocket, a remote import). The frame has no network: put the data in the page.";
	if (/<(?:iframe|embed|object)\b/i.test(html))
		return "The page embeds another page (iframe, embed, object). The frame allows none: draw it in this page.";
	return null;
}

/** What a preview found without drawing the page: the static self-check. */
export function htmlStructureProblems(html: string): string[] {
	return canvasProblems(html);
}

/** What a drawn preview measured (the desktop's offscreen window). */
export type HtmlPreviewCapture = {
	/** The page's content height at the width it was drawn. */
	readonly height: number;
	/** The picture, as base64 PNG or JPEG; null when the engine drew none. */
	readonly image: string | null;
	readonly mediaType: "image/png" | "image/jpeg";
	readonly consoleErrors: readonly string[];
};

/** Draws a page and measures it; a chat without one previews structure only. */
export type HtmlPreviewPort = (input: {
	readonly html: string;
	readonly mode: "dark" | "light";
	readonly width: number;
}) => Promise<HtmlPreviewCapture>;

/** What html_preview returns (the model reads `toModelOutput`; the chat stores only the facts). */
export type HtmlPreviewResult = {
	readonly previewed: true;
	/** Whether a picture was drawn (false: the checks below are all there is). */
	readonly drawn: boolean;
	readonly mode: "dark" | "light";
	readonly width: number;
	readonly height: number | null;
	readonly sizeKb: number;
	readonly problems: readonly string[];
	readonly consoleErrors: readonly string[];
	/** The picture (base64); api-progress.ts keeps it out of the chat's stored copy. */
	readonly base64?: string;
	readonly mediaType?: "image/png" | "image/jpeg";
};

/** The words the model reads next to the picture. */
export function htmlPreviewText(result: HtmlPreviewResult): string {
	const lines = [
		result.drawn
			? `Previewed at ${result.width}px wide, ${result.mode} mode. Content height: ${result.height}px. Size: ${result.sizeKb} KB.`
			: `Checked only: this chat has no way to draw the page, so there is no picture and no measured height. Size: ${result.sizeKb} KB. The structure checks follow; ${HTML_RENDER_TOOL} still works, and the frame fits its height once it is shown.`,
	];
	lines.push(
		result.consoleErrors.length
			? `Console errors (${result.consoleErrors.length}):\n${result.consoleErrors.map((line) => `- ${line}`).join("\n")}`
			: result.drawn
				? "Console: no errors."
				: "Console: not available.",
	);
	if (result.problems.length)
		lines.push(
			`Problems:\n${result.problems.map((line) => `- ${line}`).join("\n")}`,
		);
	if (result.drawn && !result.consoleErrors.length && !result.problems.length)
		lines.push(
			`If the picture looks right, call ${HTML_RENDER_TOOL} with the same html and height ${result.height}.`,
		);
	else if (result.consoleErrors.length || result.problems.length)
		lines.push(`Fix these, then preview again.`);
	return lines.join("\n");
}

/** What html_render returns, and the chat's item is made from. */
export type HtmlRenderResult = {
	readonly shown: true;
	readonly inline: true;
	readonly title: string;
	readonly html: string;
	readonly height: number;
};

/** The inline page a tool result shows, or null for a failed or malformed one. */
export function renderedPage(
	value: unknown,
	failed: boolean | undefined,
): HtmlRenderResult | null {
	const output = value as Partial<HtmlRenderResult> | null;
	if (failed || output?.shown !== true || output.inline !== true) return null;
	if (typeof output.html !== "string" || !output.html.trim()) return null;
	const height =
		typeof output.height === "number" && Number.isFinite(output.height)
			? clampRenderHeight(output.height)
			: HTML_RENDER_HEIGHT.fallback;
	const title =
		typeof output.title === "string"
			? output.title
					.trim()
					.replace(/\s+/g, " ")
					.slice(0, HTML_RENDER_TITLE_LIMIT)
			: "";
	return {
		shown: true,
		inline: true,
		title: title || "Page",
		html: output.html.slice(0, HTML_RENDER_LIMIT),
		height,
	};
}

/** The model's short confirmation: never the page back. */
export function htmlRenderConfirmation(shown: HtmlRenderResult): string {
	return `Shown inline in the chat as "${shown.title}" (${Math.round((shown.html.length / 1024) * 10) / 10} KB, ${shown.height}px tall). It stays in the conversation. Say in one line what to look at; do not repeat the page.`;
}

/**
 * The document the inline frame (and a desktop preview) draws: the canvas's
 * policy and kit, in the chat's inline mode (padding, nothing wider than the
 * frame, the content height reported).
 */
export function htmlRenderDocument(html: string, theme?: CanvasTheme): string {
	return canvasDocument(html, theme, { inline: true });
}
