import { existsSync } from "node:fs";
import { join } from "node:path";
import { build } from "esbuild";
import { type Browser, chromium, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DRAWING_SECTION } from "#/domain/mods-drawing";
import { type InspectReport, inspectText } from "../../domain/mods-self-check";
import { GROUP_BY_PROJECT_CSS } from "../../domain/ui-regions";

/**
 * The inspect tool in a real browser, on a small page shaped like the app:
 * a scene fixed behind everything, a sidebar that paints an opaque layer over
 * it. Skipped where no Chrome is installed (set CHROME_PATH).
 */
const CHROME = [
	process.env.CHROME_PATH,
	"/usr/bin/google-chrome",
	"/usr/bin/chromium",
	"/usr/bin/chromium-browser",
	"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find((path): path is string => Boolean(path) && existsSync(path as string));

const APP = `<!doctype html><html data-mod-background="scene"><head><meta charset="utf-8"><style>
:root { --app-sidebar-bg: #1a1033; }
html { background: #080808; }
body { margin: 0; display: flex; height: 100vh; font: 14px sans-serif; color: #eee; }
.mod-background { position: fixed; inset: 0; z-index: -1; background: linear-gradient(#0af, #04a); }
[data-slot=sidebar] { width: 220px; background: var(--app-sidebar-bg); }
.sidebar-nav { padding: 8px; }
.sidebar-nav-item { display: block; padding: 6px; color: #ababab; }
.workspace-main { flex: 1; background: transparent; }
</style></head><body>
<div class="mod-background" aria-hidden="true"></div>
<aside data-slot="sidebar"><nav class="sidebar-nav"><a class="sidebar-nav-item" aria-current="page">Chats</a></nav><div data-slot="sidebar-lists"><section><h3>Super agent</h3><ul><li data-slot="super-agent-row" style="--project-order:1">Shop agent</li><li data-slot="super-agent-row" style="--project-order:2">App agent</li></ul></section><section data-slot="thread-list"><h3>Threads</h3><div><h4>Finished</h4><ul><li data-slot="thread-row" style="--project-order:2">App one</li><li data-slot="thread-row" style="--project-order:1">Shop one</li><li data-slot="thread-row" style="--project-order:2">App two</li></ul></div><div><button data-control="settled-toggle">Settled</button></div></section></div></aside>
<main class="workspace-main"><div data-slot="messages">hello</div></main>
</body></html>`;

let browser: Browser;
let script = "";

async function open(): Promise<Page> {
	const page = await browser.newPage({
		viewport: { width: 800, height: 500 },
	});
	await page.setContent(APP);
	await page.addScriptTag({ content: script });
	return page;
}

const inspect = (page: Page, input: object) =>
	page.evaluate(
		(input) =>
			(
				window as unknown as {
					inspectBundle: {
						inspectPage: (win: Window, input: object) => unknown;
					};
				}
			).inspectBundle.inspectPage(window, input),
		input,
	) as Promise<InspectReport>;

describe.skipIf(!CHROME)("the inspect tool", () => {
	it("says when the element is in a closed sidebar, and how to see it open", async () => {
		const page = await open();
		const text = async () =>
			inspectText(await inspect(page, { selector: ".sidebar-nav-item" }));
		await page.evaluate(() => {
			document.documentElement.dataset.sidebar = "closed";
		});
		expect(await text()).toContain(
			'The sidebar is closed now, so this is not on screen; screen: "sidebar" opens it.',
		);
		await page.evaluate(() => {
			document.documentElement.dataset.sidebar = "open";
		});
		expect(await text()).not.toContain("closed");
		await page.close();
	});

	beforeAll(async () => {
		const bundled = await build({
			entryPoints: [join(import.meta.dirname, "inspect-page.ts")],
			bundle: true,
			write: false,
			format: "iife",
			globalName: "inspectBundle",
			target: "chrome120",
		});
		script = bundled.outputFiles[0]?.text ?? "";
		browser = await chromium.launch({
			executablePath: CHROME,
			args: ["--no-sandbox"],
		});
	}, 60_000);
	afterAll(() => browser?.close());

	it("tells how the sidebar's rows say their project, and the style it gives groups them", async () => {
		const page = await open();
		const rows = inspectText(
			await inspect(page, { selector: '[data-slot="thread-row"]' }),
		);
		const nav = inspectText(
			await inspect(page, { selector: ".sidebar-nav-item" }),
		);
		expect(rows).toContain(GROUP_BY_PROJECT_CSS);
		expect(nav).not.toContain("--project-order");
		await page.addStyleTag({ content: GROUP_BY_PROJECT_CSS });
		const seen = await page.evaluate(() =>
			[
				...document.querySelectorAll(
					'[data-slot="sidebar-lists"] :is(h3, h4, li, button)',
				),
			]
				.map((e) => ({ y: e.getBoundingClientRect(), text: e.textContent }))
				.filter((e) => e.y.height > 0)
				.sort((a, b) => a.y.top - b.y.top)
				.map((e) => e.text),
		);
		await page.close();
		expect(seen).toEqual([
			"Super agent",
			"Threads",
			"Shop agent",
			"Shop one",
			"App agent",
			"App one",
			"App two",
			"Settled",
		]);
	});

	it("lists the element stack at a point, top to bottom, with the opaque sidebar layer and its token", async () => {
		const page = await open();
		const report = await inspect(page, { point: { x: 150, y: 470 } });
		await page.close();
		expect(report.kind).toBe("point");
		expect(report.scene).toBe(true);
		const tags = report.elements.map((element) => element.tag);
		// Sidebar, then body and html under it; the scene sits below the sidebar (z-index -1).
		expect(tags[0]).toBe("aside");
		const sidebar = report.elements[0];
		expect(sidebar?.data).toMatchObject({ slot: "sidebar" });
		expect(sidebar?.opaque).toBe(true);
		expect(sidebar?.token).toBe("--app-sidebar-bg");
		expect(sidebar?.backgroundColor).toBe("rgba(26, 16, 51, 1)");
		const text = inspectText(report);
		expect(text).toContain("OPAQUE LAYER");
		expect(text).toContain("The topmost is 1.");
	});

	it("reports a see-through layer as such, so the scene shows there", async () => {
		const page = await open();
		const report = await inspect(page, { point: { x: 500, y: 300 } });
		await page.close();
		const main = report.elements.find((element) =>
			element.classes.includes("workspace-main"),
		);
		expect(main?.opaque).toBe(false);
		expect(main?.paint).toContain("see-through");
		const scene = report.elements.find((element) =>
			element.classes.includes("mod-background"),
		);
		expect(scene?.opaque).toBe(true);
	});

	it("the app map says what there is to draw with, for an app whose own guide is older", async () => {
		const page = await open();
		expect(inspectText(await inspect(page, {}))).toContain(DRAWING_SECTION);
		expect(
			inspectText(await inspect(page, { selector: ".sidebar-nav-item" })),
		).not.toContain("What you have to draw with");
		await page.close();
	});

	it("returns matches with computed styles for a selector, and the app map without input", async () => {
		const page = await open();
		const matches = await inspect(page, { selector: ".sidebar-nav-item" });
		const map = await inspect(page, {});
		const bad = await inspect(page, { selector: "[[" });
		await page.close();
		expect(matches.elements).toHaveLength(1);
		expect(matches.elements[0]?.color).toBe("rgb(171, 171, 171)");
		expect(map.kind).toBe("map");
		const names = (map.regions ?? []).map((region) => region.name);
		expect(names).toEqual(
			expect.arrayContaining(["sidebar", "sidebar nav items", "chat page"]),
		);
		const sidebar = map.regions?.find((region) => region.name === "sidebar");
		expect(sidebar?.element?.token).toBe("--app-sidebar-bg");
		expect(inspectText(map)).toContain("--list-text-secondary");
		expect(bad.note).toContain("not a valid CSS selector");
	});
});
