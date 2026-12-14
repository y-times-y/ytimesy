import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildPreviewCss } from "../../../scripts/previews/build-css";
import { StarPromptCard } from "./star-prompt-card";

/**
 * The "Star on GitHub" card in a real browser with the app's stylesheet, in
 * both themes: every label and button reads at WCAG AA (4.5:1) against what
 * is painted behind it. Skipped where no Chrome is installed (set CHROME_PATH).
 */
const CHROME = [
	process.env.CHROME_PATH,
	"/usr/bin/google-chrome",
	"/usr/bin/chromium",
	"/usr/bin/chromium-browser",
	"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
	"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
].find((path): path is string => Boolean(path) && existsSync(path as string));

const noop = () => {};

const CARDS = {
	"the star button": renderToStaticMarkup(
		<StarPromptCard state="ask" onStar={noop} onDismiss={noop} />,
	),
	"the repository link": renderToStaticMarkup(
		<StarPromptCard
			state="ask"
			href="https://github.com/y-times-y/ytimesy"
			onStar={noop}
			onDismiss={noop}
		/>,
	),
	"the thanks": renderToStaticMarkup(
		<StarPromptCard state="thanks" onStar={noop} onDismiss={noop} />,
	),
};

describe.skipIf(!CHROME)("the star card is readable", () => {
	let work = "";
	let css = "";
	beforeAll(() => {
		work = mkdtempSync(join(tmpdir(), "ytimesy-star-contrast-"));
		css = buildPreviewCss(join(work, "css"), []);
	}, 180_000);
	afterAll(() => rmSync(work, { recursive: true, force: true }));

	for (const theme of ["dark", "light"] as const) {
		for (const [name, markup] of Object.entries(CARDS)) {
			it(`${name}, ${theme} theme: text and buttons at 4.5:1 or more`, async () => {
				const browser = await chromium.launch({
					executablePath: CHROME,
					args: ["--no-sandbox"],
				});
				try {
					const view = await browser.newPage({
						viewport: { width: 1000, height: 600 },
					});
					await view.setContent(
						`<!doctype html><html lang="en" class="${theme === "dark" ? "dark" : ""}"><head><meta charset="utf-8"><style>${css}</style></head><body><main>${markup}</main></body></html>`,
					);
					const checks = await view.evaluate(() => {
						const canvas = document.createElement("canvas");
						canvas.width = canvas.height = 1;
						const context = canvas.getContext("2d", {
							willReadFrequently: true,
						}) as CanvasRenderingContext2D;
						const rgba = (color: string) => {
							context.clearRect(0, 0, 1, 1);
							context.fillStyle = color;
							context.fillRect(0, 0, 1, 1);
							const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
							return [r, g, b, (a as number) / 255] as const;
						};
						const backdrop = (element: Element) => {
							for (
								let node: Element | null = element;
								node;
								node = node.parentElement
							) {
								const color = rgba(getComputedStyle(node).backgroundColor);
								if (color[3] > 0.5) return color;
							}
							return rgba(getComputedStyle(document.body).backgroundColor);
						};
						const luminance = ([r, g, b]: readonly number[]) => {
							const [R, G, B] = [r, g, b].map((v) => {
								const c = (v as number) / 255;
								return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
							});
							return (
								0.2126 * (R as number) +
								0.7152 * (G as number) +
								0.0722 * (B as number)
							);
						};
						const ratio = (a: readonly number[], b: readonly number[]) => {
							const [hi, lo] = [luminance(a), luminance(b)].sort(
								(x, y) => y - x,
							);
							return ((hi as number) + 0.05) / ((lo as number) + 0.05);
						};
						const card = document.querySelector("[data-star-prompt]");
						const targets = [
							card?.querySelector("span.font-medium"),
							...(card?.querySelectorAll("[data-slot=button]") ?? []),
						].filter((node): node is Element => Boolean(node));
						return targets.map((node) => ({
							label:
								node.getAttribute("aria-label") ??
								node.textContent?.trim() ??
								"",
							text: getComputedStyle(node).color,
							ratio:
								Math.round(
									ratio(rgba(getComputedStyle(node).color), backdrop(node)) *
										100,
								) / 100,
						}));
					});
					expect(checks.length).toBeGreaterThan(0);
					for (const check of checks)
						expect(
							check.ratio,
							`${check.label} (${check.text})`,
						).toBeGreaterThanOrEqual(4.5);
				} finally {
					await browser.close();
				}
			}, 60_000);
		}
	}
});
