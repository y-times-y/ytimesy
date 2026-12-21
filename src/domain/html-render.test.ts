import { describe, expect, it } from "vitest";
import { applyApiProgress } from "./api-progress";
import { chatCanvases, latestCanvasRevision } from "./canvas";
import {
	CANVAS_KIT_VARIABLES,
	type CanvasTheme,
	canvasKitHead,
} from "./canvas-kit";
import {
	clampRenderHeight,
	HTML_LAYOUT_GUIDE,
	HTML_PREVIEW_DESCRIPTION,
	HTML_PREVIEW_TOOL,
	HTML_RENDER_DESCRIPTION,
	HTML_RENDER_LIMIT,
	HTML_RENDER_TOOL,
	HTML_RULES_GUIDE,
	HTML_THEME_GUIDE,
	type HtmlPreviewResult,
	htmlPreviewText,
	htmlRenderDocument,
	htmlRenderInstructions,
	htmlRenderRefusal,
	nextInlineHeight,
	renderedPage,
} from "./html-render";
import type { CanvasItem } from "./session-item";

/** `--yt-c1 to --yt-c6` in prose names the six series variables. */
function namedVariables(text: string) {
	const names = new Set<string>();
	for (const match of text.matchAll(/--yt-([a-z0-9-]+)/g))
		names.add(`--yt-${match[1]}`);
	if (/--yt-c1 to --yt-c6/.test(text))
		for (let i = 1; i <= 6; i++) names.add(`--yt-c${i}`);
	return [...names];
}

describe("the guides", () => {
	it("name only variables the kit sets in the frame", () => {
		for (const guide of [
			HTML_THEME_GUIDE,
			HTML_LAYOUT_GUIDE,
			HTML_RULES_GUIDE,
		]) {
			for (const name of namedVariables(guide))
				expect(CANVAS_KIT_VARIABLES, `${name} in the guide`).toContain(name);
		}
	});

	it("name every colour variable the kit has", () => {
		const named = namedVariables(HTML_THEME_GUIDE);
		for (const name of CANVAS_KIT_VARIABLES) expect(named).toContain(name);
	});

	it("name variables that the kit really defines, dark and light", () => {
		for (const mode of ["dark", "light"] as const) {
			const head = canvasKitHead({ mode } satisfies CanvasTheme, {
				inline: true,
			});
			for (const name of namedVariables(HTML_THEME_GUIDE))
				expect(head, `${name} in ${mode}`).toContain(`${name}:`);
		}
	});

	it("carry the layout rules", () => {
		for (const rule of [
			"no outer card",
			"16px",
			"var(--yt-radius)",
			"fixed pixel height",
			"overflow-x:auto",
			"vh",
		])
			expect(HTML_LAYOUT_GUIDE).toContain(rule);
	});

	it("are in both tool descriptions, with the limit", () => {
		for (const description of [
			HTML_PREVIEW_DESCRIPTION,
			HTML_RENDER_DESCRIPTION,
		]) {
			expect(description).toContain(HTML_THEME_GUIDE);
			expect(description).toContain(HTML_LAYOUT_GUIDE);
			expect(description).toContain("512 KB");
		}
	});

	it("name the same tools the instructions do", () => {
		const text = htmlRenderInstructions();
		expect(text).toContain(HTML_PREVIEW_TOOL);
		expect(text).toContain(HTML_RENDER_TOOL);
		expect(htmlRenderInstructions({ preview: "p", render: "r" })).toContain(
			"p, then show it with r",
		);
	});
});

describe("limits and refusal", () => {
	it("clamps the height to 80..2000", () => {
		expect(clampRenderHeight(10)).toBe(80);
		expect(clampRenderHeight(300.2)).toBe(301);
		expect(clampRenderHeight(9000)).toBe(2000);
	});

	it("accepts a normal page and the page at exactly the limit", () => {
		expect(htmlRenderRefusal("<p>hi</p>")).toBeNull();
		expect(htmlRenderRefusal("a".repeat(HTML_RENDER_LIMIT))).toBeNull();
	});

	it("refuses an empty or oversized page with the numbers", () => {
		expect(htmlRenderRefusal("  ")).toMatch(/empty/);
		const message = htmlRenderRefusal("a".repeat(HTML_RENDER_LIMIT + 1));
		expect(message).toContain("524,288");
		expect(message).toContain("512 KB");
	});

	it.each([
		[
			'<script src="https://cdn.example.com/x.js"></script>',
			/script from the network/,
		],
		[
			'<script src="//cdn.example.com/x.js"></script>',
			/script from the network/,
		],
		["<script>fetch('/api')</script>", /network requests/],
		["<script>new WebSocket('wss://x')</script>", /network requests/],
		["<script>import('https://x/y.js')</script>", /network requests/],
		['<iframe src="data:text/html,x"></iframe>', /embeds another page/],
	])("refuses %s", (html, message) => {
		expect(htmlRenderRefusal(html)).toMatch(message);
	});

	it("does not refuse a page that only mentions fetching in text", () => {
		expect(
			htmlRenderRefusal("<p>Prefetching helps; we fetch data nightly.</p>"),
		).toBeNull();
	});
});

describe("the preview's words", () => {
	const base: HtmlPreviewResult = {
		previewed: true,
		drawn: true,
		mode: "dark",
		width: 720,
		height: 412,
		sizeKb: 3.2,
		problems: [],
		consoleErrors: [],
	};

	it("reports the height and asks for a render when clean", () => {
		const text = htmlPreviewText(base);
		expect(text).toContain("Content height: 412px");
		expect(text).toContain("no errors");
		expect(text).toContain(
			`${HTML_RENDER_TOOL} with the same html and height 412`,
		);
	});

	it("lists console errors and asks for a fix", () => {
		const text = htmlPreviewText({
			...base,
			consoleErrors: ["ReferenceError: x is not defined"],
		});
		expect(text).toContain("Console errors (1)");
		expect(text).toContain("ReferenceError: x is not defined");
		expect(text).toContain("Fix these");
		expect(text).not.toContain("with the same html and height");
	});

	it("says plainly when nothing could be drawn", () => {
		const text = htmlPreviewText({
			...base,
			drawn: false,
			height: null,
			problems: ["A <svg> is never closed."],
		});
		expect(text).toContain("no way to draw the page");
		expect(text).toContain("no picture and no measured height");
		expect(text).toContain("A <svg> is never closed.");
		expect(text).toContain("Console: not available.");
	});
});

describe("the frame's document", () => {
	it("starts with the policy and the kit, in the inline mode, with no network", () => {
		const document = htmlRenderDocument("<p>hi</p>");
		expect(document.indexOf("Content-Security-Policy")).toBeLessThan(
			document.indexOf("<p>hi</p>"),
		);
		expect(document).toContain("connect-src 'none'");
		expect(document).toContain("ytimesy-canvas:height");
	});

	it("takes the app's theme tokens", () => {
		const light = htmlRenderDocument("<p>x</p>", {
			mode: "light",
			vars: { accent: "#ff0000" },
		});
		expect(light).toContain("--yt-accent:#ff0000");
		expect(light).toContain("--yt-bg:#ffffff");
		expect(htmlRenderDocument("<p>x</p>")).toContain("--yt-bg:#080808");
	});
});

describe("the chat's item", () => {
	const shown = (html: string, height?: number) => ({
		shown: true,
		inline: true,
		title: "Sales",
		html,
		...(height === undefined ? {} : { height }),
	});

	it("reads a rendered page and clamps what it was given", () => {
		expect(renderedPage(shown("<p>a</p>", 5000), false)?.height).toBe(2000);
		expect(renderedPage(shown("<p>a</p>"), false)?.height).toBe(360);
		expect(renderedPage(shown("   "), false)).toBeNull();
		expect(renderedPage(shown("<p>a</p>"), true)).toBeNull();
		expect(renderedPage({ shown: true, html: "<p>a</p>" }, false)).toBeNull();
	});

	it("becomes an inline canvas item that persists the html and the height", () => {
		const items = applyApiProgress([], "t1", {
			type: "tool-result",
			id: "c1",
			name: HTML_RENDER_TOOL,
			output: shown("<p>chart</p>", 412),
		});
		expect(items).toHaveLength(1);
		const item = items[0] as CanvasItem;
		expect(item).toMatchObject({
			kind: "canvas",
			html: "<p>chart</p>",
			inline: { height: 412 },
			title: "Sales",
		});
		// JSON is all the chat stores: it survives a round trip with no new field type.
		expect(JSON.parse(JSON.stringify(item))).toEqual(item);
	});

	it("replaces its in-progress card, and a failed render stays a failed tool call", () => {
		const started = applyApiProgress([], "t1", {
			type: "tool-call",
			id: "c1",
			name: HTML_RENDER_TOOL,
			input: { html: "x".repeat(300_000), title: "Sales" },
		});
		expect(started[0]).toMatchObject({
			kind: "dynamicToolCall",
			tool: HTML_RENDER_TOOL,
		});
		// The call card never carries the page.
		expect(JSON.stringify(started[0]).length).toBeLessThan(1000);
		const done = applyApiProgress(started, "t1", {
			type: "tool-result",
			id: "c1",
			name: HTML_RENDER_TOOL,
			output: shown("<p>a</p>", 200),
		});
		expect(done).toHaveLength(1);
		expect(done[0]?.kind).toBe("canvas");
		const failed = applyApiProgress(started, "t1", {
			type: "tool-result",
			id: "c1",
			name: HTML_RENDER_TOOL,
			output: "The page is empty.",
			failed: true,
		});
		expect(failed[0]).toMatchObject({
			kind: "dynamicToolCall",
			status: "failed",
		});
	});

	it("keeps the picture out of what a preview stores", () => {
		const items = applyApiProgress([], "t1", {
			type: "tool-result",
			id: "p1",
			name: HTML_PREVIEW_TOOL,
			output: {
				previewed: true,
				drawn: true,
				height: 300,
				base64: "A".repeat(400_000),
			},
		});
		expect(JSON.stringify(items)).not.toContain("AAAAAAAA");
	});

	it("is not a canvas of the panel: no revision, not listed", () => {
		const items = applyApiProgress([], "t1", {
			type: "tool-result",
			id: "c1",
			name: HTML_RENDER_TOOL,
			output: shown("<p>a</p>", 200),
		});
		expect(chatCanvases(items)).toEqual([]);
		expect(latestCanvasRevision(items, "Sales")).toBe(0);
	});
});

describe("the inline frame's height", () => {
	it("starts at the previewed height and ignores a report from a document that is not laid out", () => {
		expect(nextInlineHeight(328, 0, false)).toBe(328);
		expect(nextInlineHeight(328, 12, false)).toBe(328);
	});

	it("follows a real report and leaves room for a sideways bar", () => {
		expect(nextInlineHeight(328, 412, false)).toBe(412);
		expect(nextInlineHeight(328, 412, true)).toBe(428);
		expect(nextInlineHeight(328, 3000, false)).toBe(2000);
	});
});
