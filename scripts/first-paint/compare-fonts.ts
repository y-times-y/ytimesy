// Diagnostics only: lays the landing page out with and without the webfont
// (blocked) and lists every element whose box differs: those are the boxes
// that move when the font swaps in late.
//   node --import tsx scripts/first-paint/compare-fonts.ts --port 8841
import { parseArgs } from "node:util";
import { chromium } from "playwright-core";

const { values } = parseArgs({
	options: { port: { type: "string", default: "8841" } },
});
const chrome =
	process.env.CHROME_PATH ??
	"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const browser = await chromium.launch({
	executablePath: chrome,
	headless: true,
});
for (const viewport of [
	{ width: 1440, height: 900 },
	{ width: 390, height: 844 },
	{ width: 900, height: 700 },
]) {
	const out: Record<string, string[]> = {};
	for (const mode of ["font", "nofont"]) {
		const context = await browser.newContext({ viewport });
		const page = await context.newPage();
		if (mode === "nofont") await page.route(/\.woff2?/, (r) => r.abort());
		await page.goto(`http://127.0.0.1:${values.port}/`, {
			waitUntil: "networkidle",
		});
		await page.waitForTimeout(800);
		out[mode] = await page.evaluate(() =>
			[...document.querySelectorAll("main *")].map((e, i) => {
				const r = e.getBoundingClientRect();
				return `${i}:${e.tagName.toLowerCase()}.${String(e.className).slice(0, 30)} ${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.width)},${Math.round(r.height)}`;
			}),
		);
		await context.close();
	}
	const a = out.font;
	const c = out.nofont;
	const vertical = (box: string) => {
		const [, y, , h] = box.split(" ")[1].split(",");
		return `${y},${h}`;
	};
	const diffs = a
		.map((x, i) => [x, c[i]])
		.filter(([x, y]) => vertical(x) !== vertical(y));
	console.log(
		viewport.width,
		"boxes differing in y or height:",
		diffs.length,
		"of",
		a.length,
	);
	for (const [x, y] of diffs.slice(0, 40))
		console.log("  font  ", x, "\n  nofont", y);
}
await browser.close();
