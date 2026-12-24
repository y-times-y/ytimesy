import { readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";

const context = inject("e2e");

// The owner's report of 2026-12-23: "if I keep the browser open and switch to
// something else, another chat or open Settings, it overlays and then I can't
// close it". The browser's page is a native view over the whole window, so the
// page's DOM looks right while a person sees and clicks something else. This
// journey reads the native views from the app's main process.

type Views = {
	visible: boolean;
	url: string;
	x: number;
	y: number;
	width: number;
	height: number;
}[];

/** Runs inside the app's main process: writes every window's native views to a file, ten times a second. */
const VIEWS_CODE = (file: string) => `
if (process.type === "browser") {
	const fs = require("node:fs");
	setInterval(() => {
		try {
			const { BrowserWindow } = require("electron");
			const views = BrowserWindow.getAllWindows().flatMap((w) => w.contentView.children
				.filter((v) => v.webContents && v.webContents !== w.webContents)
				.map((v) => ({ visible: v.getVisible(), url: v.webContents.getURL(), ...v.getBounds() })));
			fs.writeFileSync(${JSON.stringify(`${file}.new`)}, JSON.stringify(views));
			fs.renameSync(${JSON.stringify(`${file}.new`)}, ${JSON.stringify(file)});
		} catch {}
	}, 100);
}`;

async function startPage(): Promise<{ url: string; server: Server }> {
	const server = createServer((_request, response) => {
		response.writeHead(200, { "content-type": "text/html" });
		response.end(
			"<!doctype html><title>Pricing</title><body style='background:#ffd34d'><h1>Pricing</h1>",
		);
	});
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	const { port } = server.address() as AddressInfo;
	return { url: `http://127.0.0.1:${port}/`, server };
}

/** A person's click: the middle of the element, in the window's own coordinates. */
async function clickAt(app: Desktop, find: string) {
	const at = await app.c.eval<{ x: number; y: number } | null>(
		`(() => { const e = ${find}; if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
		false,
	);
	if (!at) throw new Error(`nothing to click: ${find}`);
	for (const type of ["mouseMoved", "mousePressed", "mouseReleased"])
		await app.c.send("Input.dispatchMouseEvent", {
			type,
			...at,
			button: type === "mouseMoved" ? "none" : "left",
			clickCount: type === "mouseMoved" ? 0 : 1,
		});
	return at;
}

test("@mac the browser's page never lies over Settings, another chat, a menu or a reloaded page, and comes back with its chat", async () => {
	const page = await startPage();
	let file = "";
	try {
		await journey(
			context,
			"browser-stays-under",
			async (app) => {
				const wrong: string[] = [];
				const views = () =>
					(JSON.parse(readFileSync(file, "utf8")) as Views).filter(
						(view) => view.visible && view.width > 0 && view.height > 0,
					);
				/** Waits up to 3 s for the native page to be up (or not), and says so when it is not as wanted. */
				const expectPage = async (up: boolean, when: string) => {
					const end = Date.now() + 3000;
					while (views().length > 0 !== up && Date.now() < end)
						await delay(100);
					if (up) await delay(200);
					const now = views();
					if (now.length > 0 !== up || now.length > 1)
						wrong.push(
							`${when}: ${now.length ? `the browser's page is on top (${JSON.stringify(now)})` : "the browser's page is not shown"}`,
						);
					return now;
				};
				/** A click on a control whose place no native view covers. */
				const press = async (find: string, name: string) => {
					const at = await clickAt(app, find);
					const over = views().find(
						(v) =>
							at.x >= v.x &&
							at.x <= v.x + v.width &&
							at.y >= v.y &&
							at.y <= v.y + v.height,
					);
					if (over) wrong.push(`${name} lies under the browser's page`);
				};
				const settings = () =>
					app.c.eval<boolean>(
						"Boolean(document.querySelector('[data-slot=settings]'))",
						false,
					);

				await app.addProjectFromFolder();
				const other = await app.startChat("Write the release notes");
				await app.waitForReply(other.chatId, "Write the release notes", 90_000);
				const ask = "Check the pricing page renders";
				app.model.script = (request) =>
					request.lastUser.includes(ask) && request.toolsSince === 0
						? { tool: { name: "browser_open", input: { url: page.url } } }
						: undefined;
				const { chatId } = await app.startChat(ask);
				await app.waitForReply(chatId, ask, 90_000);
				const [open] = await expectPage(true, "the browser opened");
				const area = await app.c.eval<{ x: number; width: number }>(
					"(() => { const r = document.querySelector('.browser-area').getBoundingClientRect(); return { x: Math.round(r.x), width: Math.round(r.width) }; })()",
					false,
				);
				if (open && (open.x !== area.x || open.width !== area.width))
					wrong.push(
						`the page is not on its area: ${JSON.stringify({ open, area })}`,
					);

				// Settings, closed by its own button at the place a person clicks.
				await press(
					"document.querySelector('[data-slot=sidebar] button.sidebar-account')",
					"the account button",
				);
				await delay(600);
				if (!(await settings())) wrong.push("Settings did not open");
				await expectPage(false, "Settings open");
				if (process.env.BROWSER_UNDER_SHOT) {
					const { data } = await app.c.send<{ data: string }>(
						"Page.captureScreenshot",
						{ format: "png" },
					);
					writeFileSync(
						process.env.BROWSER_UNDER_SHOT,
						Buffer.from(data, "base64"),
					);
				}
				await press(
					"document.querySelector('.settings-close')",
					"Settings' close button",
				);
				await delay(400);
				if (await settings()) wrong.push("Settings did not close");
				await expectPage(true, "Settings closed");

				// A menu of the app over the area: the panel's own + menu.
				await app.c.eval(
					`(() => { const t = document.querySelector('.inspector-new-tab'); t.focus(); t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`,
					false,
				);
				await expectPage(false, "a menu open");
				for (const type of ["rawKeyDown", "keyUp"])
					await app.c.send("Input.dispatchKeyEvent", {
						type,
						key: "Escape",
						code: "Escape",
						windowsVirtualKeyCode: 27,
					});
				await expectPage(true, "the menu closed");

				// Another chat, and back.
				await app.openThread(other.chatId);
				await expectPage(false, "another chat");
				await app.openThread(chatId);
				await expectPage(true, "back in the chat");

				// New chat and Issues.
				await app.c.eval(
					"document.querySelector('.sidebar-section-add')?.click()",
					false,
				);
				await expectPage(false, "New chat");
				await app.openThread(chatId);
				await expectPage(true, "back from New chat");
				await press(
					"[...document.querySelectorAll('.sidebar-nav-item')].find((e) => e.textContent.trim().startsWith('Issues'))",
					"Issues",
				);
				await expectPage(false, "Issues");
				await app.openThread(chatId);
				await expectPage(true, "back from Issues");

				// The site was updated: the next chat opens with a full page load, no cleanup.
				await app.c.eval(
					`location.assign(${JSON.stringify(`/thread/${other.chatId}`)})`,
					false,
				);
				await delay(2500);
				await expectPage(false, "another chat by a full page load");
				await app.openThread(chatId);
				await expectPage(true, "back after the page load");

				// A reload of the chat itself shows it once, at its place.
				await app.reload();
				await expectPage(true, "a reload of its own chat");
				expect(wrong).toEqual([]);
			},
			{
				repos: ["build-app"],
				env: (dir) => {
					file = join(dir, "native-views.json");
					const code = join(dir, "native-views.cjs");
					writeFileSync(file, "[]");
					writeFileSync(code, VIEWS_CODE(file));
					return { NODE_OPTIONS: `--require=${JSON.stringify(code)}` };
				},
			},
		);
	} finally {
		page.server.close();
	}
});
