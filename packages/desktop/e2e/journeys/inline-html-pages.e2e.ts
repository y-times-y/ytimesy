import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { EXAMPLE_MODS } from "../../../../src/features/mods/examples";
import { type Desktop, journey } from "../harness";
import { shot, waitUntil, watchProblems } from "../mods";

const context = inject("e2e");

const ASK = "Chart the builds this week as a page";
const ERROR_ASK = "Show a page with a bug in it";
const REFUSE_ASK = "Show a huge page and a page that loads from the net";

/** A chart page in the app's own variables, with a fixed-height chart so its height does not depend on the width. */
const CHART = `<div class="yt-card" style="padding:16px;border-radius:var(--yt-radius)">
<div style="font-weight:600;color:var(--yt-text);margin-bottom:8px">Builds this week</div>
<svg id="chart" viewBox="0 0 400 200" style="display:block;width:100%;height:200px">
<rect id="bar" x="20" y="60" width="60" height="140" fill="var(--yt-c1)"/>
<rect x="100" y="90" width="60" height="110" fill="var(--yt-c2)"/>
<text x="20" y="50" style="fill:var(--yt-muted);font:11px var(--yt-font)">Mon</text>
</svg>
<div style="display:flex;gap:8px;margin-top:8px"><div style="flex:1;height:24px;background:var(--yt-text)"></div><div style="flex:1;height:24px;background:var(--yt-c1)"></div></div></div>`;
const BROKEN = `<p id="x">A page with a bug</p><script>throw new Error("boom on purpose")</script>`;

const toolResultsOf = (app: Desktop, message: string) =>
	app.model.requestsFor(message).map((request) => request.lastToolResult);

/**
 * The colours the frame really shows, counted from a picture of it: the frame
 * is sandboxed, so no script reaches into it, and a picture is what a person sees.
 */
async function frameColors(app: Desktop, frame: string) {
	const rect = await app.c.eval<{
		x: number;
		y: number;
		width: number;
		height: number;
	}>(
		`(() => { const r = document.querySelector(${JSON.stringify(frame)}).getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`,
		false,
	);
	const { data } = await app.c.send<{ data: string }>(
		"Page.captureScreenshot",
		{ format: "png", clip: { ...rect, scale: 1 } },
	);
	return app.c.eval<Record<string, number>>(
		`new Promise((done) => { const image = new Image(); image.onload = () => { const canvas = document.createElement("canvas"); canvas.width = image.width; canvas.height = image.height; const context = canvas.getContext("2d"); context.drawImage(image, 0, 0); const pixels = context.getImageData(0, 0, image.width, image.height).data; const counts = {}; for (let at = 0; at < pixels.length; at += 4) { const key = "rgb(" + pixels[at] + ", " + pixels[at + 1] + ", " + pixels[at + 2] + ")"; counts[key] = (counts[key] || 0) + 1; } done(counts); }; image.src = "data:image/png;base64,${data}"; })`,
	);
}
/** How many pixels are this colour, give or take 2 a channel (a picture is not exact to the digit). */
const pixelsOf = (counts: Record<string, number>, color: string) => {
	const want = (color.match(/\d+/g) ?? []).map(Number);
	let total = 0;
	for (const [key, count] of Object.entries(counts)) {
		const have = (key.match(/\d+/g) ?? []).map(Number);
		if (have.every((value, at) => Math.abs(value - (want[at] ?? 0)) <= 2))
			total += count;
	}
	return total;
};

type FrameColors = { bg: string; text: string; series: string };

/**
 * Whether the frame shows the app's colours: its background, its text colour
 * (the page's first swatch) and a series colour (the chart's first bar).
 * On macOS this counts pixels of a picture of the frame. On Linux CI the
 * window is drawn by xvfb without a compositor that answers: a screenshot of it
 * stays pending for tens of seconds (measured: every other Page.captureScreenshot,
 * with or without bringToFront, focus emulation or page activity), so there the
 * same colours are read from the frame's computed styles through its own target,
 * which needs no picture. What the picture adds (that they are drawn)
 * is checked on the Mac.
 */
async function frameShows(
	app: Desktop,
	frame: string,
	want: FrameColors,
): Promise<boolean> {
	if (process.platform === "darwin" && !process.env.E2E_FRAME_STYLES) {
		const colors = await frameColors(app, frame);
		return (
			pixelsOf(colors, want.bg) > 300 &&
			pixelsOf(colors, want.text) > 300 &&
			pixelsOf(colors, want.series) > 300
		);
	}
	const styles = await frameStyles(app);
	const same = (have: string | undefined, color: string) => {
		const a = (have?.match(/\d+/g) ?? []).map(Number);
		const b = (color.match(/\d+/g) ?? []).map(Number);
		return a.length >= 3 && b.every((v, i) => Math.abs((a[i] ?? 0) - v) <= 2);
	};
	return (
		[styles.html, styles.body, styles.card].some((have) =>
			same(have, want.bg),
		) &&
		same(styles.swatch, want.text) &&
		same(styles.bar, want.series)
	);
}

/**
 * Computed colours of the frame's page. The frame is sandboxed, so it lives in
 * its own process: its document is not in the page's DOM tree, and it is
 * reached as its own target.
 */
async function frameStyles(app: Desktop) {
	const { targetInfos } = await app.c.send<{
		targetInfos: { targetId: string; type: string }[];
	}>("Target.getTargets");
	for (const target of targetInfos.filter((t) => t.type === "iframe")) {
		const { sessionId } = await app.c.send<{ sessionId: string }>(
			"Target.attachToTarget",
			{ targetId: target.targetId, flatten: true },
		);
		const result = await app.c.send<{
			result: { value?: Record<string, string> };
		}>(
			"Runtime.evaluate",
			{
				expression: `(() => { const bar = document.querySelector("#bar"); if (!bar) return null; const bg = (selector) => { const e = document.querySelector(selector); return e ? getComputedStyle(e).backgroundColor : ""; }; return { html: bg("html"), body: bg("body"), card: bg(".yt-card"), swatch: bg(".yt-card > div:last-child > div"), bar: getComputedStyle(bar).fill }; })()`,
				returnByValue: true,
			},
			sessionId,
		);
		await app.c.send("Target.detachFromTarget", { sessionId });
		if (result.result.value) return result.result.value;
	}
	return {} as Record<string, string>;
}
const FRAME = "[data-inline-html] iframe";
const FIGURE = "[data-inline-html]";
const figureHeight = (app: Desktop) =>
	app.c.eval<number>(
		`document.querySelector(${JSON.stringify(FIGURE)})?.getBoundingClientRect().height ?? 0`,
		false,
	);
/** The page's own colours: the kit takes them from the app. */
const appColors = (app: Desktop) =>
	app.c.eval<{ bg: string; text: string }>(
		`(() => { const c = document.createElement("canvas"); c.width = c.height = 1; const x = c.getContext("2d"); const rgb = (v) => { x.fillStyle = v; x.fillRect(0, 0, 1, 1); const [r, g, b] = x.getImageData(0, 0, 1, 1).data; return "rgb(" + r + ", " + g + ", " + b + ")"; }; const s = getComputedStyle(document.documentElement); return { bg: rgb(s.backgroundColor), text: rgb(s.color) }; })()`,
		false,
	);

test("a page the agent previews and renders shows inline in the chat in the app's colours, dark and light, fits its height, survives a reload, and a page with a console error, a huge page and a page that loads from the network are reported or refused", () =>
	journey(
		context,
		"inline-html-pages",
		async (app) => {
			const problems = await watchProblems(app);
			await app.addProjectFromFolder();
			let measured = 0;
			app.model.script = (request) => {
				if (request.lastUser.includes(ASK)) {
					if (request.toolsSince === 0)
						return {
							tool: {
								name: "html_preview",
								input: { html: CHART, mode: "dark" },
							},
						};
					if (request.toolsSince === 1) {
						measured = Number(
							/Content height: (\d+)px/.exec(request.lastToolResult)?.[1] ?? 0,
						);
						return {
							tool: {
								name: "html_render",
								input: { html: CHART, title: "Builds", height: measured },
							},
						};
					}
					return { text: `Echo: ${ASK}. The chart is above.` };
				}
				if (request.lastUser.includes(ERROR_ASK))
					return request.toolsSince === 0
						? { tool: { name: "html_preview", input: { html: BROKEN } } }
						: { text: `Echo: ${ERROR_ASK}. It threw.` };
				if (request.lastUser.includes(REFUSE_ASK)) {
					if (request.toolsSince === 0)
						return {
							tool: {
								name: "html_render",
								input: { html: `<p>${"a".repeat(600_000)}</p>` },
							},
						};
					if (request.toolsSince === 1)
						return {
							tool: {
								name: "html_render",
								input: {
									html: `<script src="https://cdn.example.com/chart.js"></script><p>x</p>`,
								},
							},
						};
					return { text: `Echo: ${REFUSE_ASK}. Both were refused.` };
				}
				return undefined;
			};

			// 1. Preview then render: the preview drew the page (a height came back), the page shows inline.
			const chat = await app.startChat(ASK);
			await app.waitForReply(chat.chatId, ASK);
			const previewResult = toolResultsOf(app, ASK)[1] ?? "";
			expect(previewResult, "the preview drew the page").toContain(
				"Previewed at 720px wide, dark mode",
			);
			expect(measured, "the preview's content height").toBeGreaterThan(200);
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						`document.querySelector(${JSON.stringify(FRAME)})?.closest("[data-inline-html]")?.getAttribute("data-state") === "ready"`,
						false,
					),
				"the inline page to load",
				30_000,
			);
			await app.c.eval(
				`[...document.querySelectorAll("button,summary,[role=button]")].find((e) => e.innerText.startsWith("Worked for"))?.click()`,
				false,
			);
			await delay(600);
			// The preview's step in the thread is a plain row, never its raw call or a picture's bytes.
			const thread = await app.c.eval<string>(
				"document.body.innerText.slice(document.body.innerText.indexOf('Session'))",
				false,
			);
			expect(thread).toContain("Html preview");
			expect(thread, "no raw tool call").not.toMatch(
				/html_preview|"mode"|"html"|<svg|base64|iVBOR/,
			);
			await shot(app, "inline-html-00-expanded");
			// The frame is the previewed height, and stays it once the page has loaded (no shift).
			const first = await figureHeight(app);
			await delay(1200);
			const later = await figureHeight(app);
			console.log("[inline-html] heights", {
				measured,
				first,
				later,
				preview: previewResult.slice(0, 200),
			});
			expect(
				Math.abs(later - first),
				"no height change after load",
			).toBeLessThanOrEqual(1);
			expect(
				Math.abs(later - measured),
				"the frame fits the preview",
			).toBeLessThanOrEqual(4);
			// The page sits above the closing reply.
			expect(
				await app.c.eval<boolean>(
					`(() => { const f = document.querySelector(${JSON.stringify(FIGURE)}); const a = [...document.querySelectorAll('[data-role=assistant]')].find(e => e.innerText.includes("The chart is above")); return Boolean(f && a && (f.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING)); })()`,
					false,
				),
				"the page is above the reply",
			).toBe(true);

			await app.c.eval(
				`document.querySelector(${JSON.stringify(FIGURE)}).scrollIntoView({ block: 'center' })`,
				false,
			);
			await delay(800);
			// The right colours, dark: the page's background and text are the app's, the swatch is the first series colour.
			const dark = await appColors(app);
			expect(
				await frameShows(app, FRAME, {
					bg: dark.bg,
					text: dark.text,
					series: "rgb(91, 156, 245)",
				}),
				"the page shows the app's background, its text colour and the first series colour",
			).toBe(true);
			await app.c.eval(
				`document.querySelector(${JSON.stringify(FIGURE)}).scrollIntoView({ block: 'center' })`,
				false,
			);
			await delay(500);
			await shot(app, "inline-html-01-dark");

			// A reload: the page is in the chat again, at the same height.
			await app.reload();
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						`document.querySelector(${JSON.stringify(FIGURE)})?.getAttribute("data-state") === "ready"`,
						false,
					),
				"the inline page after a reload",
				30_000,
			);
			expect(
				Math.abs((await figureHeight(app)) - measured),
			).toBeLessThanOrEqual(4);

			// Light: the page follows the app.
			const calm = EXAMPLE_MODS.find((example) => example.id === "calm-light");
			if (!calm) throw new Error("No example calm-light");
			await app.c.eval(
				`window.ytimesyDesktop.mods.add("calm-light", ${JSON.stringify(calm.files)})`,
			);
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						`document.documentElement.getAttribute("data-app-scheme") === "light"`,
						false,
					),
				"the light look",
				30_000,
			);
			await waitUntil(
				async () => {
					const light = await appColors(app);
					if (light.bg === dark.bg) return false;
					return frameShows(app, FRAME, {
						bg: light.bg,
						text: light.text,
						series: "rgb(37, 99, 235)",
					});
				},
				"the page in the light colours",
				8_000,
			).catch(async (error) => {
				const colors =
					process.platform === "darwin"
						? await frameColors(app, FRAME)
						: await frameStyles(app);
				console.log(
					"[inline-html] light debug",
					JSON.stringify(await appColors(app)),
					JSON.stringify(
						Object.entries(colors)
							.sort((x, y) => y[1] - x[1])
							.slice(0, 6),
					),
					await app.c.eval<string>(
						`JSON.stringify({ scheme: getComputedStyle(document.documentElement).colorScheme, bg: getComputedStyle(document.documentElement).backgroundColor, text: getComputedStyle(document.documentElement).color })`,
						false,
					),
				);
				throw error;
			});
			await app.c.eval(
				`document.querySelector(${JSON.stringify(FIGURE)}).scrollIntoView({ block: 'center' })`,
				false,
			);
			await delay(500);
			await shot(app, "inline-html-02-light");

			// 2. A page with a console error: the preview's result names it, and nothing is shown.
			const second = await app.startChat(ERROR_ASK);
			await app.waitForReply(second.chatId, ERROR_ASK);
			const broken = toolResultsOf(app, ERROR_ASK)[1] ?? "";
			expect(broken).toContain("Console errors");
			expect(broken).toContain("boom on purpose");
			expect(
				await app.c.eval<number>(
					`document.querySelectorAll(${JSON.stringify(FIGURE)}).length`,
					false,
				),
				"a previewed page is not shown",
			).toBe(0);

			// 3. A huge page and a page that loads from the network are refused with a clear message.
			const third = await app.startChat(REFUSE_ASK);
			await app.waitForReply(third.chatId, REFUSE_ASK);
			const refused = toolResultsOf(app, REFUSE_ASK);
			expect(refused[1] ?? "", "the huge page").toContain("512 KB");
			expect(refused[2] ?? "", "the network page").toContain(
				"script from the network",
			);
			expect(
				await app.c.eval<number>(
					`document.querySelectorAll(${JSON.stringify(FIGURE)}).length`,
					false,
				),
				"a refused page is not shown",
			).toBe(0);

			const found = await problems();
			expect(found.toasts).toEqual([]);
			expect(found.pageErrors).toEqual([]);
		},
		{ repos: ["pages-app"] },
	));
