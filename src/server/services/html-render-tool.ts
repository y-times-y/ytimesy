import { type ToolSet, tool } from "ai";
import { z } from "zod";
import {
	clampRenderHeight,
	HTML_PREVIEW_DESCRIPTION,
	HTML_PREVIEW_ERROR_LIMIT,
	HTML_PREVIEW_TOOL,
	HTML_PREVIEW_WIDTHS,
	HTML_RENDER_DESCRIPTION,
	HTML_RENDER_HEIGHT,
	HTML_RENDER_TITLE_LIMIT,
	HTML_RENDER_TOOL,
	type HtmlPreviewPort,
	type HtmlPreviewResult,
	type HtmlRenderResult,
	htmlPreviewText,
	htmlRenderConfirmation,
	htmlRenderRefusal,
	htmlStructureProblems,
} from "#/domain/html-render";
import { redactToolText } from "#/domain/tool-detail";

/** A page's identity within a turn: its length and a hash of its text. */
function pageKey(html: string) {
	let hash = 2166136261;
	for (let i = 0; i < html.length; i++)
		hash = Math.imul(hash ^ html.charCodeAt(i), 16777619);
	return `${html.length}:${hash >>> 0}`;
}

const pageInput = {
	html: z.string().describe("The page: an HTML fragment or one full document."),
};

/**
 * The two inline-page tools (src/domain/html-render.ts). `preview` is given
 * a port where this chat can draw pages (the desktop app's offscreen
 * window); without one it returns the structure checks only and says so, so
 * a cloud chat still shows pages. The chat's item is made from html_render's
 * result (applyApiProgress); the model reads a short confirmation, never the
 * page back, and the picture reaches only the model.
 */
export function htmlRenderTools(input: {
	readonly preview?: HtmlPreviewPort;
}): ToolSet {
	// Heights the preview measured this turn, by page: render's default.
	const measured = new Map<string, number>();
	return {
		[HTML_PREVIEW_TOOL]: tool({
			description: HTML_PREVIEW_DESCRIPTION,
			inputSchema: z.object({
				...pageInput,
				mode: z
					.enum(["dark", "light"])
					.optional()
					.describe("The app mode to draw in; default dark. Check both."),
				width: z
					.enum(["wide", "narrow"])
					.optional()
					.describe(
						`wide (${HTML_PREVIEW_WIDTHS.wide}px, the chat's column; default) or narrow (${HTML_PREVIEW_WIDTHS.narrow}px, a small window).`,
					),
			}),
			execute: async ({ html, mode, width }): Promise<HtmlPreviewResult> => {
				const refusal = htmlRenderRefusal(html);
				if (refusal) throw new Error(refusal);
				const drawnMode = mode ?? "dark";
				const pixels = HTML_PREVIEW_WIDTHS[width ?? "wide"];
				const problems = htmlStructureProblems(html);
				const sizeKb = Math.round((html.length / 1024) * 10) / 10;
				let capture: Awaited<ReturnType<HtmlPreviewPort>> | null = null;
				if (input.preview)
					try {
						capture = await input.preview({
							html,
							mode: drawnMode,
							width: pixels,
						});
					} catch {
						// The window could not draw it: structure checks only, said plainly.
						capture = null;
					}
				if (capture)
					measured.set(pageKey(html), clampRenderHeight(capture.height));
				return {
					previewed: true,
					drawn: capture !== null,
					mode: drawnMode,
					width: pixels,
					height: capture ? clampRenderHeight(capture.height) : null,
					sizeKb,
					problems,
					consoleErrors: (capture?.consoleErrors ?? []).slice(
						0,
						HTML_PREVIEW_ERROR_LIMIT,
					),
					...(capture?.image
						? { base64: capture.image, mediaType: capture.mediaType }
						: {}),
				};
			},
			toModelOutput: ({ output }) => {
				const result = output as HtmlPreviewResult;
				const content: (
					| { type: "text"; text: string }
					| {
							type: "file";
							data: { type: "data"; data: string };
							mediaType: string;
					  }
				)[] = [{ type: "text", text: htmlPreviewText(result) }];
				if (result.base64)
					content.push({
						type: "file",
						data: { type: "data", data: result.base64 },
						mediaType: result.mediaType ?? "image/png",
					});
				return { type: "content", value: content };
			},
		}),
		[HTML_RENDER_TOOL]: tool({
			description: HTML_RENDER_DESCRIPTION,
			inputSchema: z.object({
				...pageInput,
				title: z
					.string()
					.max(HTML_RENDER_TITLE_LIMIT)
					.optional()
					.describe("A short name for the page, for screen readers."),
				height: z
					.number()
					.optional()
					.describe(
						`The content height the preview reported, in pixels (${HTML_RENDER_HEIGHT.min} to ${HTML_RENDER_HEIGHT.max}).`,
					),
			}),
			execute: async ({ html, title, height }): Promise<HtmlRenderResult> => {
				const refusal = htmlRenderRefusal(html);
				if (refusal) throw new Error(refusal);
				const fitted =
					height !== undefined && Number.isFinite(height)
						? clampRenderHeight(height)
						: (measured.get(pageKey(html)) ?? HTML_RENDER_HEIGHT.fallback);
				return {
					shown: true,
					inline: true,
					title: title?.trim() || "Page",
					// Project secret values are redacted by the turn's wrapper.
					html: redactToolText(html),
					height: fitted,
				};
			},
			toModelOutput: ({ output }) => ({
				type: "text",
				value: htmlRenderConfirmation(output as HtmlRenderResult),
			}),
		}),
	};
}
