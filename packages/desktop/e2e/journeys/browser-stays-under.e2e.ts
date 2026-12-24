import { execFileSync } from "node:child_process";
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
			const id = BrowserWindow.getAllWindows()[0]?.getMediaSourceId().split(":")[1];
			fs.writeFileSync(${JSON.stringify(`${file}.new`)}, JSON.stringify({ id, views }));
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
					(
						JSON.parse(readFileSync(file, "utf8")) as { views: Views }
					).views.filter(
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
				const openPlusMenu = () =>
					app.c.eval(
						`(() => { const t = document.querySelector('.inspector-new-tab'); t.focus(); t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`,
						false,
					);
				/** On request, a picture and where the native page is: a hidden window is not drawn with it. */
				const shot = (name: string) => {
					const folder = process.env.BROWSER_UNDER_SHOTS;
					if (!folder) return;
					const { id } = JSON.parse(readFileSync(file, "utf8")) as {
						id?: string;
					};
					writeFileSync(join(folder, `${name}.json`), JSON.stringify(views()));
					try {
						execFileSync("screencapture", [
							"-x",
							"-o",
							`-l${id}`,
							join(folder, `${name}.png`),
						]);
					} catch (error) {
						console.log(`no picture of ${name}: ${error}`);
					}
				};
				/** The Browser tab, as a person opens it: its tab, or the + menu. A chat opens on its Overview. */
				const openBrowserTab = async () => {
					await app.c.eval(
						`(() => { const t = document.querySelector('.workspace-inspector-toggle'); if (t?.getAttribute('aria-expanded') !== 'true') t?.click(); })()`,
						false,
					);
					await delay(400);
					const tab =
						"document.querySelector('.inspector-side-tab[data-tab=browser] button')";
					if (await app.c.eval(`Boolean(${tab})`, false))
						await app.c.eval(`${tab}.click()`, false);
					else {
						await openPlusMenu();
						await delay(400);
						await app.c.eval(
							`[...document.querySelectorAll('.inspector-view-menu [role="menuitem"]')].find((e) => e.textContent.trim().startsWith('Browser'))?.click()`,
							false,
						);
					}
					await delay(600);
				};
				/** Back in the chat with its page up: what follows says something only then. */
				const backToThePage = async (when: string) => {
					await app.openThread(chatId);
					await openBrowserTab();
					await expectPage(true, when);
				};
				const settings = () =>
					app.c.eval<boolean>(
						"Boolean(document.querySelector('[data-slot=settings]'))",
						false,
					);

				await app.addProjectFromFolder();
				const other = await app.startChat("Write the release notes");
				await app.waitForReply(other.chatId, "Write the release notes", 90_000);
				const { chatId } = await app.startChat("Hello");
				await app.waitForReply(chatId, "Hello", 90_000);
				// The person opens the Browser tab from the + menu and types an address.
				await openBrowserTab();
				await clickAt(
					app,
					"document.querySelector('.browser-inspector input[aria-label=Address]')",
				);
				await app.c.send("Input.insertText", { text: page.url });
				await delay(200);
				// Enter with its text: without it the form is not submitted.
				for (const type of ["keyDown", "keyUp"])
					await app.c.send("Input.dispatchKeyEvent", {
						type,
						key: "Enter",
						code: "Enter",
						windowsVirtualKeyCode: 13,
						...(type === "keyDown" ? { text: "\r" } : {}),
					});
				const [open] = await expectPage(true, "the browser opened");
				// Without a page on top nothing below says anything.
				if (!open) {
					shot("not-open");
					const panel = await app.c.eval<string>(
						"JSON.stringify({ text: document.querySelector('.browser-inspector')?.innerText, address: document.querySelector('.browser-inspector input')?.value, focus: document.activeElement?.outerHTML.slice(0, 120) })",
						false,
					);
					throw new Error(
						`the browser's page never opened: ${panel}, views ${readFileSync(file, "utf8")}`,
					);
				}
				shot("browser");
				const area = await app.c.eval<{ x: number; width: number }>(
					"(() => { const r = document.querySelector('.browser-area').getBoundingClientRect(); return { x: Math.round(r.x), width: Math.round(r.width) }; })()",
					false,
				);
				if (open.x !== area.x || open.width !== area.width)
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
				shot("settings");
				await press(
					"document.querySelector('.settings-close')",
					"Settings' close button",
				);
				await delay(400);
				if (await settings()) wrong.push("Settings did not close");
				await expectPage(true, "Settings closed");

				// A menu of the app over the area: the panel's own + menu.
				await openPlusMenu();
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
				await backToThePage("back in the chat");

				// New chat and Issues.
				await app.c.eval(
					"document.querySelector('.sidebar-section-add')?.click()",
					false,
				);
				await expectPage(false, "New chat");
				await backToThePage("back from New chat");
				await press(
					"[...document.querySelectorAll('.sidebar-nav-item')].find((e) => e.textContent.trim().startsWith('Issues'))",
					"Issues",
				);
				await expectPage(false, "Issues");
				await backToThePage("back from Issues");

				// The site was updated: the next chat opens with a full page load, no cleanup.
				await app.reload(`/thread/${other.chatId}`);
				await expectPage(false, "another chat by a full page load");
				shot("other-chat");
				await backToThePage("back after the page load");

				// A reload with the page up opens the chat on its Overview: nothing may lie over that.
				await app.reload();
				await expectPage(false, "a reload of its own chat");
				await openBrowserTab();
				await expectPage(true, "the Browser tab after the reload");
				expect(wrong).toEqual([]);
			},
			{
				repos: ["build-app"],
				env: (dir) => {
					file = join(dir, "native-views.json");
					const code = join(dir, "native-views.cjs");
					writeFileSync(file, '{"views":[]}');
					writeFileSync(code, VIEWS_CODE(file));
					return { NODE_OPTIONS: `--require=${JSON.stringify(code)}` };
				},
			},
		);
	} finally {
		page.server.close();
	}
});
