import { existsSync } from "node:fs";
import { type Browser, chromium, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadModBuiltins } from "./mod-builtins";
import { modPageDocument } from "./mod-frame";
import { DITHER_EXAMPLE } from "./mods-drawing";

/**
 * `ytimesyShaders.dither` in a real browser, inside a mod page as the app
 * builds it: the agent's own moving canvas, drawn as dots in its colours.
 * Skipped where no Chrome is installed (set CHROME_PATH).
 */
const CHROME = [
	process.env.CHROME_PATH,
	"/usr/bin/google-chrome",
	"/usr/bin/chromium",
	"/usr/bin/chromium-browser",
	"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find((path): path is string => Boolean(path) && existsSync(path as string));

let browser: Browser;

/** A mod page 400x200 whose script runs after shaders.js. */
async function open(script: string, setup = "") {
	const html = script.includes("<script")
		? script
		: `<!doctype html><html><body style="margin:0"><div id="art" style="position:fixed;inset:0"></div><script src="ytimesy/shaders.js"></script><script>${script}</script></body></html>`;
	await loadModBuiltins(html);
	const page = await browser.newPage({
		viewport: { width: 400, height: 200 },
	});
	const errors: string[] = [];
	page.on("pageerror", (error) => errors.push(error.message));
	if (setup) await page.addInitScript(setup);
	await page.goto("about:blank");
	await page.setContent(modPageDocument(html, {}));
	await page.waitForTimeout(300);
	return { page, errors };
}

/** What is on screen: how much of each half every colour covers. */
async function colours(page: Page) {
	const png = (await page.screenshot()).toString("base64");
	const reader = await browser.newPage();
	const halves = await reader.evaluate(async (png) => {
		const image = new Image();
		image.src = `data:image/png;base64,${png}`;
		await image.decode();
		const canvas = document.createElement("canvas");
		canvas.width = image.width;
		canvas.height = image.height;
		const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
		ctx.drawImage(image, 0, 0);
		const half = image.width / 2;
		return [0, half].map((x) => {
			const { data } = ctx.getImageData(x, 0, half, image.height);
			const seen: Record<string, number> = {};
			for (let i = 0; i < data.length; i += 4) {
				const hex = `#${[data[i], data[i + 1], data[i + 2]].map((v) => (v ?? 0).toString(16).padStart(2, "0")).join("")}`;
				seen[hex] = (seen[hex] ?? 0) + 4 / data.length;
			}
			return seen;
		});
	}, png);
	await reader.close();
	return halves as [Record<string, number>, Record<string, number>];
}

const SCENE = `
const scene = document.createElement("canvas");
scene.width = 400; scene.height = 200;
const ctx = scene.getContext("2d");
const paint = (left, right) => { ctx.fillStyle = left; ctx.fillRect(0, 0, 200, 200); ctx.fillStyle = right; ctx.fillRect(200, 0, 200, 200); };
const art = document.getElementById("art");
`;

describe.skipIf(!CHROME)("ytimesyShaders.dither", () => {
	beforeAll(async () => {
		browser = await chromium.launch({ executablePath: CHROME });
	}, 60_000);
	afterAll(() => browser?.close());

	it("draws the canvas in the given colours only: solid where it is black or white, dots between", async () => {
		const { page, errors } = await open(
			`${SCENE} paint("#000", "#808080"); ytimesyShaders.dither(scene, art, { colors: ["#102030", "#f0e0d0"], size: 2 });`,
		);
		const [left, right] = await colours(page);
		expect(errors).toEqual([]);
		expect(Object.keys(left)).toEqual(["#102030"]);
		expect(Object.keys(right).sort()).toEqual(["#102030", "#f0e0d0"]);
		expect(right["#f0e0d0"]).toBeGreaterThan(0.4);
		expect(right["#f0e0d0"]).toBeLessThan(0.6);
		await page.close();
	});

	it("follows the canvas as it moves, and stops on dispose", async () => {
		const { page } = await open(
			`${SCENE} paint("#000", "#000"); window.paint = paint; window.on = ytimesyShaders.dither(scene, art, { colors: ["#000000", "#ffffff"] });`,
		);
		expect(Object.keys((await colours(page))[0])).toEqual(["#000000"]);
		await page.evaluate("paint('#fff', '#000')");
		await page.waitForTimeout(200);
		expect(Object.keys((await colours(page))[0])).toEqual(["#ffffff"]);
		await page.evaluate("on.dispose()");
		expect(
			await page.evaluate("document.querySelectorAll('#art canvas').length"),
		).toBe(0);
		await page.close();
	});

	it("shades through three and four colours from dark to light", async () => {
		const { page } = await open(
			`${SCENE} paint("#808080", "#fff"); ytimesyShaders.dither(scene, art, { colors: ["#000000", "#ff0000", "#ffff00"], type: "4x4" });`,
		);
		const [left, right] = await colours(page);
		expect(left["#ff0000"]).toBeGreaterThan(0.85);
		expect(Object.keys(right)).toEqual(["#ffff00"]);
		await page.close();
	});

	it("draws printed dots with type halftone", async () => {
		const { page } = await open(
			`${SCENE} paint("#404040", "#c0c0c0"); ytimesyShaders.dither(scene, art, { colors: ["#000000", "#ffffff"], type: "halftone", size: 2 });`,
		);
		const [left, right] = await colours(page);
		expect(left["#ffffff"]).toBeGreaterThan(0.1);
		expect(left["#ffffff"]).toBeLessThan(0.4);
		expect(right["#ffffff"]).toBeGreaterThan(0.6);
		expect(right["#ffffff"]).toBeLessThan(0.9);
		await page.close();
	});

	it("takes a WebGL canvas that is on the page itself, even when it is read before the page draws", async () => {
		const { page, errors } = await open(`
const scene = document.createElement("canvas"); scene.width = 400; scene.height = 200;
document.body.prepend(scene);
const gl = scene.getContext("webgl2");
ytimesyShaders.dither(scene, document.getElementById("art"), { colors: ["#000000", "#ffffff"] });
(function loop() { gl.clearColor(1, 1, 1, 1); gl.clear(gl.COLOR_BUFFER_BIT); requestAnimationFrame(loop); })();`);
		expect(errors).toEqual([]);
		expect(Object.keys((await colours(page))[0])).toEqual(["#ffffff"]);
		await page.close();
	});

	it("fills its element again after the window changes size", async () => {
		const { page } = await open(
			`${SCENE} paint("#fff", "#fff"); ytimesyShaders.dither(scene, art, { colors: ["#000000", "#ffffff"] });`,
		);
		await page.setViewportSize({ width: 700, height: 300 });
		await page.waitForTimeout(300);
		for (const half of await colours(page))
			expect(Object.keys(half)).toEqual(["#ffffff"]);
		await page.close();
	});

	it("without WebGL shows the canvas itself, and says so", async () => {
		const { page, errors } = await open(
			`${SCENE} paint("#00ff00", "#00ff00"); ytimesyShaders.dither(scene, art, { colors: ["#000", "#fff"] });`,
			`const get = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (kind, ...rest) { return /webgl/.test(kind) ? null : get.call(this, kind, ...rest); };`,
		);
		expect(errors).toEqual([]);
		expect(Object.keys((await colours(page))[0])).toEqual(["#00ff00"]);
		expect(
			await page.evaluate(
				"document.getElementById('art').dataset.shaderFallback",
			),
		).toBe("true");
		await page.close();
	});

	it("a scene painted once is back after the graphics process restarts, dithered or not", async () => {
		for (const script of [
			`${SCENE} const build = () => { scene.width = 400; paint("#fff", "#fff"); }; build(); addEventListener("resize", build); ytimesyShaders.dither(scene, art, { colors: ["#000000", "#ffffff"] });`,
			`art.append(Object.assign(document.createElement("canvas"), { width: 400, height: 200, style: "display:block" })); const c = document.querySelector("canvas"); const build = () => { c.width = 400; const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, 400, 200); }; build(); addEventListener("resize", build);`,
		]) {
			const { page, errors } = await open(script);
			expect(Object.keys((await colours(page))[0])).toEqual(["#ffffff"]);
			const cdp = await browser.newBrowserCDPSession();
			const graphicsProcess = async () =>
				(await cdp.send("SystemInfo.getProcessInfo")).processInfo.find(
					(process) => process.type === "GPU",
				)?.id;
			const before = await graphicsProcess();
			await cdp.send("Browser.crashGpuProcess").catch(() => undefined);
			// The new process first, so the picture from before the restart never counts.
			// How long both take is the machine's: 1 to 2 seconds here, more on a busy one.
			await expect
				.poll(
					async () => {
						const now = await graphicsProcess();
						return now !== undefined && now !== before;
					},
					{ timeout: 10_000 },
				)
				.toBe(true);
			await expect
				.poll(async () => Object.keys((await colours(page))[0]), {
					timeout: 10_000,
				})
				.toEqual(["#ffffff"]);
			expect(errors).toEqual([]);
			await page.close();
		}
	}, 60_000);

	it("draws one pixel for each dot, and stays under a ceiling for printed dots on a huge window", async () => {
		const { page } = await open(
			`${SCENE} ytimesyShaders.dither(scene, art, { size: 4 });`,
		);
		const size = () =>
			page.evaluate(
				"[document.querySelector('#art canvas').width, document.querySelector('#art canvas').height]",
			) as Promise<[number, number]>;
		expect(await size()).toEqual([100, 50]);
		await page.close();
		const { page: big } = await open(
			`${SCENE} Object.defineProperty(window, "devicePixelRatio", { value: 2 }); art.style.cssText = "position:fixed;left:0;top:0;width:3000px;height:1700px"; ytimesyShaders.dither(scene, art, { type: "halftone" });`,
		);
		const [width, height] = (await big.evaluate(
			"[document.querySelector('#art canvas').width, document.querySelector('#art canvas').height]",
		)) as [number, number];
		expect(width * height).toBeLessThanOrEqual(2_600_000);
		expect(width / height).toBeCloseTo(3000 / 1700, 1);
		await big.close();
	});

	it("the page's own frames come at most 30 times a second once it dithers, and can be cancelled", async () => {
		const { page, errors } = await open(
			`${SCENE} ytimesyShaders.dither(scene, art); window.n = 0; (function loop() { n++; requestAnimationFrame(loop); })(); window.ran = false; cancelAnimationFrame(requestAnimationFrame(() => { ran = true; }));`,
		);
		await page.evaluate("n = 0");
		await page.waitForTimeout(1000);
		const drawn = (await page.evaluate("n")) as number;
		expect(drawn).toBeGreaterThan(15);
		expect(drawn).toBeLessThanOrEqual(34);
		expect(await page.evaluate("ran")).toBe(false);
		expect(errors).toEqual([]);
		await page.close();
	});

	it("explains a wrong call in plain words", async () => {
		const { page } = await open(`${SCENE} window.scene = scene;`);
		const said = (call: string) =>
			page.evaluate(
				`(() => { try { ${call}; return ""; } catch (e) { return e.message; } })()`,
			);
		expect(await said("ytimesyShaders.dither(null, art)")).toMatch(/canvas/);
		expect(
			await said("ytimesyShaders.dither(scene, art, { colors: ['#000'] })"),
		).toMatch(/2 to 4/);
		expect(
			await said("ytimesyShaders.dither(scene, art, { type: 'cube' })"),
		).toMatch(/type "cube".*halftone/);
		await page.close();
	});

	it("runs the guide's own example: edge to edge, in its colours, moving", async () => {
		const { page, errors } = await open(DITHER_EXAMPLE);
		const first = await colours(page);
		await page.waitForTimeout(900);
		const second = await colours(page);
		expect(errors).toEqual([]);
		const seen = new Set([...first, ...second].flatMap(Object.keys));
		expect(seen.size).toBeGreaterThanOrEqual(2);
		expect(seen.size).toBeLessThanOrEqual(4);
		expect(second).not.toEqual(first);
		await page.close();
	});
});
