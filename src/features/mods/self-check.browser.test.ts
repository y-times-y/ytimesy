import { existsSync } from "node:fs";
import { join } from "node:path";
import { build } from "esbuild";
import { type Browser, chromium, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { boxFontFace } from "./box-font";
import type { SelfCheckProblem, SelfCheckResult } from "./self-check";

/**
 * The self-check's checks in a real browser, on a small page with the app's
 * stable hooks: each bad change is caught, a good one passes. Skipped where
 * no Chrome is installed (set CHROME_PATH).
 */
const CHROME = [
	process.env.CHROME_PATH,
	"/usr/bin/google-chrome",
	"/usr/bin/chromium",
	"/usr/bin/chromium-browser",
	"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find((path): path is string => Boolean(path) && existsSync(path as string));

/** A tiny app: sidebar, header, messages and a composer with the key controls. */
const APP = `<!doctype html><html><head><meta charset="utf-8"><style>
body { margin: 0; background: #111; color: #eee; font: 14px -apple-system, Helvetica, Arial, sans-serif; display: flex; height: 100vh; }
[data-slot=sidebar] { width: 220px; background: #0a0a0a; padding: 12px; }
main { flex: 1; display: flex; flex-direction: column; min-width: 0; }
[data-slot=header] { padding: 12px; border-bottom: 1px solid #333; }
[data-slot=messages] { flex: 1; padding: 12px; }
[data-slot=composer] { display: flex; align-items: center; gap: 8px; padding: 8px; border-top: 1px solid #333; }
[data-slot=composer] textarea { flex: 1; background: #222; color: #eee; border: 0; }
button { background: #333; color: #fff; border: 0; padding: 6px 10px; font: inherit; }
#session-harness-select { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
</style><style id="change"></style></head><body>
<aside data-slot="sidebar"><button class="sidebar-brand-toggle" aria-label="Close left sidebar">||</button><p>Threads</p><button class="sidebar-account">Settings</button></aside>
<main><div data-slot="header">Plan a login form</div>
<div data-slot="messages"><div data-slot="message" data-role="user">Make the sidebar blue</div><div data-slot="message" data-role="assistant">Done: the sidebar is blue.</div></div>
<div data-slot="composer"><div data-kind="where-it-runs"><button>This computer</button></div><textarea placeholder="Follow up"></textarea><button id="session-harness-select">Claude Opus 5.5</button><button class="session-send" aria-label="Send">Send</button></div>
</main></body></html>`;

let browser: Browser;
let script = "";

async function open(): Promise<Page> {
	const page = await browser.newPage({
		viewport: { width: 1000, height: 640 },
	});
	await page.setContent(APP);
	await page.addScriptTag({ content: script });
	return page;
}

/** Runs the check of a change (CSS) against the page as it was. */
function checkChange(page: Page, css: string) {
	return page.evaluate(
		async ({ css }) => {
			const sheet = document.getElementById("change") as HTMLStyleElement;
			// Fonts in the change load first, as they do once a style is saved.
			sheet.textContent = css;
			await document.fonts.ready;
			const check = (
				window as unknown as {
					selfCheck: typeof import("./self-check");
				}
			).selfCheck;
			return check.checkChange(window, {
				apply: (next) => {
					sheet.textContent = next;
				},
				beforeCss: "",
				afterCss: css,
			});
		},
		{ css },
	) as Promise<SelfCheckResult>;
}

const kinds = (result: SelfCheckResult) =>
	result.problems.map((problem: SelfCheckProblem) => problem.kind);

describe.skipIf(!CHROME)("the Customize self-check", () => {
	beforeAll(async () => {
		const bundled = await build({
			entryPoints: [join(import.meta.dirname, "self-check.ts")],
			bundle: true,
			write: false,
			format: "iife",
			globalName: "selfCheck",
			target: "chrome120",
		});
		script = bundled.outputFiles[0]?.text ?? "";
		browser = await chromium.launch({
			executablePath: CHROME,
			args: ["--no-sandbox"],
		});
	}, 60_000);
	afterAll(() => browser?.close());

	it("a good change passes, having looked at the controls and the text", async () => {
		const page = await open();
		const result = await checkChange(
			page,
			"[data-slot=sidebar] { background: rgb(16, 32, 64); }",
		);
		expect(result.problems).toEqual([]);
		expect(result.ok).toBe(true);
		expect(result.looked.controls).toBeGreaterThanOrEqual(4);
		expect(result.looked.texts).toBeGreaterThanOrEqual(5);
	});

	it("white text on white fails contrast", async () => {
		const page = await open();
		const result = await checkChange(
			page,
			"body, [data-slot=sidebar], [data-slot=composer] textarea, button { background: #fff !important; color: #fff !important; }",
		);
		expect(result.ok).toBe(false);
		expect(kinds(result)).toContain("contrast");
		expect(result.problems.find((p) => p.kind === "contrast")?.detail).toMatch(
			/reads at 1:1 \(needs 4\.5:1\)/,
		);
	});

	it("text over a gradient is handed to the app to judge on the real pixels, not judged against the CSS colour behind the picture", async () => {
		const page = await open();
		const result = await checkChange(
			page,
			// The CSS colour says dark; the gradient on top is pale.
			"[data-slot=sidebar] { background-color: #0a0a0a; background-image: linear-gradient(#e6f4ff, #cfe8ff); } [data-slot=sidebar] p { color: #ababab; }",
		);
		expect(result.problems.filter((p) => p.kind === "contrast")).toEqual([]);
		const labels = result.pixels?.items.map((item) => item.label) ?? [];
		expect(labels.some((label) => label.startsWith("sidebar p"))).toBe(true);
		expect(result.pixels?.viewport.width).toBe(1000);
	});

	it("a hidden Send button fails", async () => {
		const page = await open();
		const result = await checkChange(
			page,
			"[data-slot=composer] .session-send { display: none; }",
		);
		expect(result.problems).toContainEqual(
			expect.objectContaining({
				kind: "control",
				detail: "the Send/Stop button is hidden.",
			}),
		);
	});

	it("a button covered by something else fails (it cannot be clicked)", async () => {
		const page = await open();
		const result = await checkChange(
			page,
			"[data-slot=composer] { position: relative; } [data-slot=composer]::after { content: ''; position: absolute; inset: 0; background: rgba(0,0,0,0.01); }",
		);
		expect(
			result.problems.some(
				(p) => p.kind === "control" && /is covered by/.test(p.detail),
			),
		).toBe(true);
	});

	it("a squeezed composer fails: controls cut down and the model label no longer reads", async () => {
		const page = await open();
		const result = await checkChange(
			page,
			"[data-slot=composer] { width: 60px; overflow: hidden; } [data-slot=composer] > * { flex-shrink: 1; min-width: 0; }",
		);
		expect(result.ok).toBe(false);
		expect(kinds(result)).toContain("control");
	});

	it("a model picker squeezed to a letter fails", async () => {
		const page = await open();
		const result = await checkChange(
			page,
			"#session-harness-select { width: 18px; padding: 0; }",
		);
		expect(result.problems).toContainEqual(
			expect.objectContaining({
				kind: "control",
				detail: expect.stringMatching(/the model picker is squeezed/),
			}),
		);
	});

	it("a font with missing glyphs fails", async () => {
		const page = await open();
		const result = await checkChange(
			page,
			`${boxFontFace("Boxes")} body, button, textarea { font-family: "Boxes", monospace !important; }`,
		);
		expect(result.problems).toContainEqual(
			expect.objectContaining({
				kind: "glyphs",
				detail: expect.stringMatching(/the same box/),
			}),
		);
	});

	it("text cut off in a fixed box fails; an ellipsis does not", async () => {
		const page = await open();
		const cut = await checkChange(
			page,
			"[data-slot=header] { height: 4px; overflow: hidden; white-space: nowrap; }",
		);
		expect(kinds(cut)).toContain("clipped");
		const page2 = await open();
		const ellipsis = await checkChange(
			page2,
			"[data-slot=header] { width: 60px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }",
		);
		expect(kinds(ellipsis)).not.toContain("clipped");
	});

	it("text drawn over other text fails", async () => {
		const page = await open();
		const result = await checkChange(
			page,
			"[data-slot=message][data-role=assistant] { margin-top: -18px; }",
		);
		expect(kinds(result)).toContain("overlap");
	});

	it("a list row scrolled out of sight behind the account button is not over it", async () => {
		const page = await open();
		const rows = Array.from({ length: 12 }, (_, i) => `<p>Row ${i}</p>`).join(
			"",
		);
		await page.evaluate((rows) => {
			const account = document.querySelector(".sidebar-account");
			account?.insertAdjacentHTML(
				"beforebegin",
				`<div id="rows" style="height: 100px; overflow-y: auto">${rows}</div>`,
			);
		}, rows);
		const scrolled = await checkChange(page, "#rows p { margin: 6px 0; }");
		expect(kinds(scrolled)).not.toContain("overlap");
		// A row that really shows there still counts.
		const page2 = await open();
		await page2.evaluate((rows) => {
			document
				.querySelector(".sidebar-account")
				?.insertAdjacentHTML("beforebegin", `<div id="rows">${rows}</div>`);
		}, rows);
		const drawn = await checkChange(
			page2,
			"#rows { height: 100px; overflow: visible; } #rows p { margin: 6px 0; }",
		);
		expect(kinds(drawn)).toContain("overlap");
	});

	it("display: none on the whole app fails", async () => {
		const page = await open();
		const result = await checkChange(
			page,
			"body { display: none !important; }",
		);
		expect(result.problems[0]).toEqual(
			expect.objectContaining({ kind: "visible", key: "visible:app" }),
		);
	});

	it("an error screen fails, and page errors are reported", async () => {
		const page = await open();
		const result = await page.evaluate(() => {
			document.body.insertAdjacentHTML(
				"beforeend",
				"<div data-route-error>Something went wrong</div>",
			);
			const check = (
				window as unknown as { selfCheck: typeof import("./self-check") }
			).selfCheck;
			return check.checkChange(window, {
				apply: () => undefined,
				beforeCss: "",
				afterCss: "",
				pageErrors: ["TypeError: x is undefined"],
			});
		});
		expect(kinds(result)).toEqual(expect.arrayContaining(["errors"]));
		expect(result.problems.map((p) => p.detail)).toContain(
			"The page threw: TypeError: x is undefined",
		);
	});

	it("at a narrow width: a layout that spills sideways fails", async () => {
		const page = await open();
		await page.setViewportSize({ width: 700, height: 640 });
		const result = await page.evaluate(() => {
			const sheet = document.getElementById("change") as HTMLStyleElement;
			const check = (
				window as unknown as { selfCheck: typeof import("./self-check") }
			).selfCheck;
			return check.checkChange(window, {
				apply: (css) => {
					sheet.textContent = css;
				},
				beforeCss: "",
				afterCss: "main { min-width: 1200px; }",
				inspect: check.inspectNarrow,
			});
		});
		expect(result.problems).toContainEqual(
			expect.objectContaining({ kind: "narrow", key: "narrow:spill" }),
		);
	});

	it("problems the app already had before the change do not count", async () => {
		const page = await open();
		const result = await page.evaluate(() => {
			const sheet = document.getElementById("change") as HTMLStyleElement;
			const check = (
				window as unknown as { selfCheck: typeof import("./self-check") }
			).selfCheck;
			const lowContrast = "[data-slot=header] { color: #222; }";
			return check.checkChange(window, {
				apply: (css) => {
					sheet.textContent = css;
				},
				beforeCss: lowContrast,
				afterCss: `${lowContrast} [data-slot=sidebar] { background: #102040; }`,
			});
		});
		expect(result.problems).toEqual([]);
	});
});
