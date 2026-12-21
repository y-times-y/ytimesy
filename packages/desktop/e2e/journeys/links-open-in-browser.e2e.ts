import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";

const context = inject("e2e");

// The owner's report of 2026-12-15: a click on a link in the app made their
// browser come forward, but the link did not appear. The app handed the link
// over with `void shell.openExternal(url)`, so a hand-off the system refused
// was dropped without a word, and a link the app would not open vanished the
// same way. Now a clicked link is handed over once with its exact address,
// and a refused or dropped link shows a toast with the link, Copy and Open.

const URL_TEXT = "https://example.com/links-open/page?x=1&y=2#top";
const REPLY_LINK = 'a[href^="https://example.com/links-open/"]';

const opened = (app: Desktop) =>
	existsSync(app.openedLinksFile)
		? readFileSync(app.openedLinksFile, "utf8").split("\n").filter(Boolean)
		: [];

async function until<T>(
	read: () => Promise<T>,
	ok: (v: T) => boolean,
	ms = 15_000,
) {
	const end = Date.now() + ms;
	let last = await read().catch(() => undefined as T);
	while (!ok(last) && Date.now() < end) {
		await delay(250);
		last = await read().catch(() => undefined as T);
	}
	return last;
}

/** A person's click on the link in the chat's reply: a real pointer at its centre. */
async function clickLink(app: Desktop) {
	const at = await until(
		() =>
			app.c.eval<{ x: number; y: number } | null>(
				`(() => {
					const link = document.querySelector('[data-role=assistant] ${REPLY_LINK}');
					if (!link) return null;
					link.scrollIntoView({ block: "center" });
					const r = link.getBoundingClientRect();
					return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
				})()`,
				false,
			),
		(value) => Boolean(value),
	);
	if (!at) throw new Error("the reply shows no link");
	for (const type of ["mousePressed", "mouseReleased"] as const)
		await app.c.send("Input.dispatchMouseEvent", {
			type,
			x: at.x,
			y: at.y,
			button: "left",
			clickCount: 1,
		});
}

const TOAST = `(() => {
	const toast = document.querySelector('[data-sonner-toast][data-type="error"]');
	return toast ? { text: toast.innerText, buttons: [...toast.querySelectorAll('button')].map((b) => b.textContent.trim()) } : null;
})()`;

async function clickToastButton(app: Desktop, label: string) {
	await app.c.eval(
		`[...document.querySelectorAll('[data-sonner-toast] button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})?.click()`,
		false,
	);
}

test("a clicked link reaches the browser once with its exact address; a refused hand-off shows the link with Copy and Open", () =>
	journey(
		context,
		"links-open-in-browser",
		async (app) => {
			await app.addProjectFromFolder();
			const text = `See ${URL_TEXT} please`;
			const chat = await app.startChat(text, { folder: "shop-app" });
			await until(
				() =>
					app.c.eval<boolean>(
						`!!document.querySelector('[data-role=assistant] ${REPLY_LINK}')`,
						false,
					),
				Boolean,
				60_000,
			);

			// Working: one hand-off, the exact address, no toast.
			await clickLink(app);
			await until(
				async () => opened(app),
				(list) => list.length > 0,
			);
			await delay(1500);
			expect(opened(app)).toEqual([URL_TEXT]);
			expect(await app.c.eval(TOAST, false)).toBeNull();

			// Refused: the same click shows the link with Copy and Open.
			writeFileSync(app.refuseLinksFile, "");
			await clickLink(app);
			const shown = await until(
				() =>
					app.c.eval<{ text: string; buttons: string[] } | null>(TOAST, false),
				Boolean,
			);
			expect(shown?.text).toContain("example.com/links-open/page");
			expect(shown?.buttons).toEqual(expect.arrayContaining(["Copy", "Open"]));
			expect(opened(app)).toEqual([URL_TEXT, URL_TEXT]);

			// Open tries again: still refused, so the toast stays or returns; once allowed, it opens.
			rmSync(app.refuseLinksFile);
			await clickToastButton(app, "Open");
			await until(
				async () => opened(app),
				(list) => list.length >= 3,
			);
			expect(opened(app)).toEqual([URL_TEXT, URL_TEXT, URL_TEXT]);
			// The toast leaves on its own removal timer (200 ms in sonner, measured
			// 208 ms on CI); a loaded runner can hold that timer past any fixed
			// wait, so wait for the toast to be gone, then check it stays gone.
			await until(
				() => app.c.eval<unknown>(TOAST, false),
				(toast) => toast === null,
			);
			await delay(1000);
			expect(await app.c.eval(TOAST, false)).toBeNull();
			void chat;
		},
		{ repos: ["shop-app"], expectedToasts: [/Link didn't open/] },
	));
