import { existsSync } from "node:fs";
import { join } from "node:path";
import { build } from "esbuild";
import { type Browser, chromium, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * What one key and one streamed word cost the page, in a real browser.
 * Skipped where no Chrome is installed (set CHROME_PATH).
 */
const CHROME = [
	process.env.CHROME_PATH,
	"/usr/bin/google-chrome",
	"/usr/bin/chromium",
	"/usr/bin/chromium-browser",
	"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find((path): path is string => Boolean(path) && existsSync(path as string));

const ENTRY = `
import { createElement, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { TaskInput } from "./task-input";
import { fitDraftHeight } from "./fit-draft-height";
import { useSmoothText } from "./smooth-text";

const mount = (element) => {
	const root = createRoot(document.body.appendChild(document.createElement("div")));
	flushSync(() => root.render(element));
};
export const fit = fitDraftHeight;
export let setDraft;
export function composer() {
	const Box = () => {
		const [value, set] = useState("");
		setDraft = (next) => flushSync(() => set(next));
		return createElement(TaskInput, { value, onChange: set, onSubmit() {} });
	};
	mount(createElement(Box));
	return document.querySelector("textarea");
}
export let setReply;
export const shown = [];
export function reply() {
	const Reply = () => {
		const [text, set] = useState("");
		setReply = (next) => flushSync(() => set(next));
		const visible = useSmoothText(text, true);
		if (shown.at(-1) !== visible) shown.push(visible);
		return visible;
	};
	mount(createElement(Reply));
}`;

let browser: Browser;
let script = "";

async function open(): Promise<Page> {
	const page = await browser.newPage();
	await page.setContent(
		`<!doctype html><style>textarea { display: block; width: 220px; min-height: 20px; max-height: 120px; padding: 0 4px; border: 0; font: 13px/18px monospace; overflow-wrap: anywhere; overflow-y: auto; }</style>`,
	);
	await page.addScriptTag({ content: script });
	return page;
}

describe.skipIf(!CHROME)("typing while a reply streams", () => {
	beforeAll(async () => {
		const out = await build({
			stdin: { contents: ENTRY, resolveDir: join(__dirname), loader: "js" },
			bundle: true,
			write: false,
			format: "iife",
			globalName: "app",
			jsx: "automatic",
			define: { "process.env.NODE_ENV": '"production"' },
		});
		script = out.outputFiles[0]?.text ?? "";
		browser = await chromium.launch({ executablePath: CHROME });
	}, 60_000);
	afterAll(() => browser?.close());

	it("does not collapse and lay out the message box again for a key that fits its line", async () => {
		const page = await open();
		const writes = await page.evaluate(`(async () => {
			const box = app.composer();
			app.setDraft("hello");
			await new Promise((done) => setTimeout(done, 50));
			let writes = 0;
			const watch = new MutationObserver((list) => { writes += list.length; });
			watch.observe(box, { attributeFilter: ["style"] });
			for (const text of ["hello ", "hello t", "hello th"]) {
				app.setDraft(text);
				await new Promise((done) => setTimeout(done, 20));
			}
			return writes;
		})()`);
		expect(writes).toBe(0);
		await page.close();
	}, 60_000);

	it("keeps the message box exactly as tall as its text, whatever changed it", async () => {
		const page = await open();
		const wrong = await page.evaluate(`(async () => {
			const box = app.composer();
			const long = "one two three four five six seven eight nine ten eleven twelve";
			const steps = [];
			for (let end = 1; end <= long.length; end++) steps.push(long.slice(0, end));
			steps.push(long + "\\n", long + "\\n\\nmore", long.slice(0, 30), "x", "", "a", "a\\nb\\nc", "zz",
				"word " + "l".repeat(40), "word l " + "l".repeat(39), Array(20).fill("line").join("\\n"), "end", "");
			const wrong = [];
			for (const text of steps) {
				app.setDraft(text);
				await new Promise((done) => setTimeout(done, 0));
				const is = [box.style.height, box.dataset.expanded].join();
				app.fit(box);
				const should = [box.style.height, box.dataset.expanded].join();
				if (is !== should) wrong.push([text, is, should]);
			}
			return wrong;
		})()`);
		expect(wrong).toEqual([]);
		await page.close();
	}, 60_000);

	it("shows a streamed reply's words 60 times a second on a 120 Hz screen, and all of them", async () => {
		const page = await open();
		const seen = (await page.evaluate(`(async () => {
			let queue = new Map(), id = 0, now = performance.now();
			window.requestAnimationFrame = (call) => { queue.set(++id, call); return id; };
			window.cancelAnimationFrame = (which) => queue.delete(which);
			const frame = async () => {
				now += 1000 / 120;
				const calls = [...queue.values()];
				queue = new Map();
				for (const call of calls) call(now);
				await new Promise((done) => setTimeout(done, 0));
			};
			app.reply();
			const text = "word ".repeat(400);
			app.setReply(text);
			await frame();
			const first = app.shown.length;
			for (let i = 0; i < 24; i++) await frame();
			const in24 = app.shown.length - first;
			for (let i = 0; i < 400; i++) await frame();
			return { first, in24, all: app.shown.at(-1) === text };
		})()`)) as { first: number; in24: number; all: boolean };
		// The empty reply, then the first words at the very first frame.
		expect(seen.first).toBe(2);
		expect(seen.in24).toBeGreaterThanOrEqual(11);
		expect(seen.in24).toBeLessThanOrEqual(13);
		expect(seen.all).toBe(true);
		await page.close();
	}, 60_000);
});
