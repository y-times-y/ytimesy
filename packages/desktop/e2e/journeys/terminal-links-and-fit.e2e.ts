import { existsSync, readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";

const context = inject("e2e");

// The owner's report of 2026-12-15, in the app's Terminal tab: running
// `npm publish` printed "Press ENTER to open in the browser" and Enter opened
// nothing, the address could only be used by selecting it, and the prompt on
// the last line was cut off at the bottom of the panel. Now a program that
// opens a page through $BROWSER reaches the browser through the app, a click
// on an address in the output opens it, and the terminal keeps its last line
// in view.

const FRAME = ".terminal-inspector-frame";

const opened = (app: Desktop) =>
	existsSync(app.openedLinksFile)
		? readFileSync(app.openedLinksFile, "utf8").split("\n").filter(Boolean)
		: [];

async function until<T>(
	read: () => Promise<T>,
	ok: (v: T) => boolean,
	ms = 20_000,
) {
	const end = Date.now() + ms;
	let last = await read().catch(() => undefined as T);
	while (!ok(last) && Date.now() < end) {
		await delay(250);
		last = await read().catch(() => undefined as T);
	}
	return last;
}

/** Opens the side panel on Terminal, as a person picks it from the + menu. */
async function openTerminalTab(app: Desktop) {
	if (
		!(await app.c.eval<boolean>(
			`document.querySelector('.workspace-inspector-toggle')?.getAttribute('aria-expanded') === 'true'`,
			false,
		))
	)
		await app.c.eval(
			`document.querySelector('.workspace-inspector-toggle')?.click()`,
			false,
		);
	await delay(400);
	await app.c.eval(
		`(() => { const t = document.querySelector('.inspector-new-tab'); t.focus(); t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`,
		false,
	);
	await delay(400);
	await app.c.eval(
		`[...document.querySelectorAll('.inspector-view-menu [role="menuitem"]')].find(e => e.textContent.trim().startsWith('Terminal'))?.click()`,
		false,
	);
	await until(
		() =>
			app.c.eval<boolean>(
				`!!document.querySelector('${FRAME} .xterm-screen')`,
				false,
			),
		Boolean,
	);
}

/** Types a command in the terminal and presses Enter. */
async function run(app: Desktop, command: string) {
	await app.c.eval(
		`document.querySelector('${FRAME} textarea')?.focus()`,
		false,
	);
	await app.c.send("Input.insertText", { text: command });
	await delay(200);
	for (const type of ["keyDown", "keyUp"] as const)
		await app.c.send("Input.dispatchKeyEvent", {
			type,
			key: "Enter",
			code: "Enter",
			windowsVirtualKeyCode: 13,
			...(type === "keyDown" ? { text: "\r" } : {}),
		});
}

const LAYOUT = `(() => {
	const frame = document.querySelector('${FRAME}').getBoundingClientRect();
	const screen = document.querySelector('${FRAME} .xterm-screen').getBoundingClientRect();
	const rows = document.querySelectorAll('${FRAME} .xterm-rows > div');
	const last = rows[rows.length - 1].getBoundingClientRect();
	const viewport = document.querySelector('${FRAME} .xterm-viewport');
	return {
		screenBottom: screen.bottom, frameBottom: frame.bottom, lastBottom: last.bottom,
		atBottom: viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < 2,
	};
})()`;

test("in the Terminal tab, an address in the output opens in the browser on a click, a program using $BROWSER reaches it through the app, and the last line stays in view", () =>
	journey(
		context,
		"terminal-links-and-fit",
		async (app) => {
			await app.addProjectFromFolder();
			const chat = await app.startChat("Open a terminal", {
				folder: "shop-app",
			});
			await app.waitForReply(chat.chatId, "Open a terminal");
			await openTerminalTab(app);
			await delay(2500);

			// More lines than fit: the last line (the prompt) stays inside the panel.
			await run(app, "seq 1 300");
			await delay(2000);
			const layout = await app.c.eval<{
				screenBottom: number;
				frameBottom: number;
				lastBottom: number;
				atBottom: boolean;
			}>(LAYOUT, false);
			expect(
				layout.lastBottom,
				"last row inside the panel",
			).toBeLessThanOrEqual(layout.frameBottom + 0.5);
			expect(layout.screenBottom).toBeLessThanOrEqual(layout.frameBottom + 0.5);
			expect(layout.atBottom, "scrolled to the last line").toBe(true);

			// A program that opens a page through $BROWSER (npm's login does): handed over once, exact.
			const npmUrl =
				"https://www.npmjs.com/auth/cli/9a480f33-6f69-47d5-984a-b7528b4041ad";
			await run(app, `"$BROWSER" ${npmUrl}`);
			await until(
				async () => opened(app),
				(list) => list.length > 0,
			);
			await delay(1500);
			expect(opened(app)).toEqual([npmUrl]);

			// A click on an address in the output (plain click, underlined on hover).
			const url = "https://example.com/terminal-click";
			await run(app, `echo ${url}`);
			await delay(1500);
			const at = await app.c.eval<{ x: number; y: number } | null>(
				`(() => {
					const row = [...document.querySelectorAll('${FRAME} .xterm-rows > div')].find((r) => r.textContent.trim() === ${JSON.stringify(url)});
					if (!row) return null;
					const r = row.getBoundingClientRect();
					return { x: r.left + 60, y: r.top + r.height / 2 };
				})()`,
				false,
			);
			if (!at) throw new Error("the terminal shows no address line");
			await app.c.send("Input.dispatchMouseEvent", {
				type: "mouseMoved",
				x: at.x,
				y: at.y,
			});
			await delay(300);
			for (const type of ["mousePressed", "mouseReleased"] as const)
				await app.c.send("Input.dispatchMouseEvent", {
					type,
					x: at.x,
					y: at.y,
					button: "left",
					clickCount: 1,
				});
			await until(
				async () => opened(app),
				(list) => list.length > 1,
			);
			await delay(1500);
			expect(opened(app)).toEqual([npmUrl, url]);
		},
		{ repos: ["shop-app"] },
	));
