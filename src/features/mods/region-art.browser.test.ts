import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type Browser, chromium } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	appSheets,
	LIGHT_SCHEME_PATH,
} from "../../../scripts/generate-light-scheme";

/**
 * A user style on a region's documented selector draws on that region: the
 * app's own sheets, in the order the page has them, with the style adopted
 * after them. (The Mac app's own sidebar rule used to outrank
 * `[data-slot="sidebar"]`, so a picture set there never showed.)
 * Skipped where no Chrome is installed (set CHROME_PATH).
 */
const CHROME = [
	process.env.CHROME_PATH,
	"/usr/bin/google-chrome",
	"/usr/bin/chromium",
	"/usr/bin/chromium-browser",
	"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find((path): path is string => Boolean(path) && existsSync(path as string));

const REGIONS = {
	sidebar: '[data-slot="sidebar"]',
	"right panel": '[data-slot="right-panel"]',
	composer: '[data-slot="composer"] .session-composer',
} as const;
const BODY = `<div class="workspace-shell">
<aside id="project-sidebar" class="project-sidebar" data-slot="sidebar"></aside>
<div class="session-launcher" data-layout="chat"><div data-slot="composer"><div class="session-composer"></div></div></div>
<aside class="workspace-inspector" data-slot="right-panel"></aside></div>`;

let browser: Browser;

/** Each region's computed background with `style` as the person's own sheet. */
async function backgrounds(html: string, light: boolean, style: string) {
	const page = await browser.newPage({
		viewport: { width: 1200, height: 800 },
	});
	try {
		await page.setContent(
			`<!doctype html><html class="dark" data-sidebar="open" ${html}><head></head><body>${BODY}</body></html>`,
		);
		for (const path of appSheets())
			await page.addStyleTag({
				content: readFileSync(path, "utf8").replace(/@import[^;]+;/g, ""),
			});
		return await page.evaluate(
			({ sheets, regions }) => {
				document.adoptedStyleSheets = sheets.map((css) => {
					const sheet = new CSSStyleSheet();
					sheet.replaceSync(css);
					return sheet;
				});
				return Object.fromEntries(
					Object.entries(regions).map(([name, selector]) => {
						const element = document.querySelector(selector);
						if (!element) throw new Error(`no ${name}`);
						const { backgroundColor, backgroundImage } =
							getComputedStyle(element);
						return [name, { backgroundColor, backgroundImage }];
					}),
				);
			},
			{
				sheets: [
					...(light ? [readFileSync(LIGHT_SCHEME_PATH, "utf8")] : []),
					style,
				],
				regions: REGIONS,
			},
		);
	} finally {
		await page.close();
	}
}

const ART = Object.values(REGIONS)
	.map(
		(selector) =>
			`${selector} { background-color: rgb(1, 2, 3); background-image: linear-gradient(red, blue); }`,
	)
	.join("\n");

describe.skipIf(!CHROME)("art on a region's documented selector", () => {
	beforeAll(async () => {
		browser = await chromium.launch({
			executablePath: CHROME,
			args: ["--no-sandbox"],
		});
	});
	afterAll(async () => {
		await browser?.close();
	});

	for (const platform of ["darwin", "win32"])
		for (const light of [false, true])
			it(`shows on ${platform}, ${light ? "light" : "dark"}`, async () => {
				const seen = await backgrounds(
					`data-customization="on" data-desktop-platform="${platform}" ${light ? 'data-app-scheme="light"' : ""}`,
					light,
					ART,
				);
				for (const name of Object.keys(REGIONS))
					expect(seen[name], name).toEqual({
						backgroundColor: "rgb(1, 2, 3)",
						backgroundImage: "linear-gradient(rgb(255, 0, 0), rgb(0, 0, 255))",
					});
			}, 30_000);

	it("leaves the built-in look alone, with and without a token", async () => {
		const look = async (html: string, light: boolean, style = "") =>
			Object.fromEntries(
				Object.entries(await backgrounds(html, light, style)).map(
					([name, { backgroundColor }]) => [name, backgroundColor],
				),
			);
		const seen: Record<string, unknown> = {};
		for (const platform of ["darwin", "win32"])
			for (const on of ["on", "off"])
				for (const light of [false, true])
					seen[`${platform} ${on} ${light ? "light" : "dark"}`] = await look(
						`data-customization="${on}" data-desktop-platform="${platform}" ${light ? 'data-app-scheme="light"' : ""}`,
						light,
					);
		seen.token = await look(
			'data-customization="on" data-desktop-platform="darwin"',
			false,
			":root { --app-sidebar-bg: rgb(9, 9, 9); --app-panel-bg: rgb(8, 8, 8); --app-composer-bg: rgb(7, 7, 7); }",
		);
		expect(seen).toMatchInlineSnapshot(`
			{
			  "darwin off dark": {
			    "composer": "rgb(26, 26, 26)",
			    "right panel": "rgb(10, 10, 10)",
			    "sidebar": "rgba(10, 10, 10, 0.55)",
			  },
			  "darwin off light": {
			    "composer": "rgb(243, 243, 243)",
			    "right panel": "rgb(251, 251, 251)",
			    "sidebar": "rgba(0, 0, 0, 0.55)",
			  },
			  "darwin on dark": {
			    "composer": "rgb(26, 26, 26)",
			    "right panel": "rgb(10, 10, 10)",
			    "sidebar": "rgba(10, 10, 10, 0.55)",
			  },
			  "darwin on light": {
			    "composer": "rgb(243, 243, 243)",
			    "right panel": "rgb(251, 251, 251)",
			    "sidebar": "rgba(0, 0, 0, 0.55)",
			  },
			  "token": {
			    "composer": "rgb(7, 7, 7)",
			    "right panel": "rgb(8, 8, 8)",
			    "sidebar": "rgb(9, 9, 9)",
			  },
			  "win32 off dark": {
			    "composer": "rgb(26, 26, 26)",
			    "right panel": "rgb(10, 10, 10)",
			    "sidebar": "rgb(10, 10, 10)",
			  },
			  "win32 off light": {
			    "composer": "rgb(243, 243, 243)",
			    "right panel": "rgb(251, 251, 251)",
			    "sidebar": "rgb(251, 251, 251)",
			  },
			  "win32 on dark": {
			    "composer": "rgb(26, 26, 26)",
			    "right panel": "rgb(10, 10, 10)",
			    "sidebar": "rgb(10, 10, 10)",
			  },
			  "win32 on light": {
			    "composer": "rgb(243, 243, 243)",
			    "right panel": "rgb(251, 251, 251)",
			    "sidebar": "rgb(251, 251, 251)",
			  },
			}
		`);
	}, 60_000);
});
