import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";
import { WebPage } from "../web";

const context = inject("e2e");

// The owner's report of 2026-12-14: in the app, a click on Issues in the left
// sidebar (under New project, above Pull requests and Memory) did nothing.
// The three pages had no address of their own: the page still named the open
// chat, so after a load on a computer chat's address the page's own opener of
// that address (and the address's chat still waiting to open) opened the chat
// again over the click once the computer's list came in, and a reload always
// went back to the chat. Each page now has its own address (/issues,
// /pull-requests, /memory): a click opens it, the address follows, a reload
// keeps it, and nothing opens over it.

const LINKS = [
	{ label: "Issues", path: "/issues", page: ".work-page h1" },
	{ label: "Pull requests", path: "/pull-requests", page: ".work-page h1" },
	{ label: "Memory", path: "/memory", page: ".memory-page" },
] as const;
type Link = (typeof LINKS)[number];

/** What the page shows now: its address, the full page on screen, and the sidebar entry marked current. */
const SHOWN = `(() => {
	const heading = document.querySelector('.work-page h1');
	return {
		path: location.pathname,
		page: heading ? heading.textContent.trim() : document.querySelector('.memory-page') ? 'Memory' : null,
		current: [...document.querySelectorAll('nav.sidebar-nav .sidebar-nav-item[aria-current=page]')].map((b) => b.textContent.trim()),
	};
})()`;
type Shown = { path: string; page: string | null; current: string[] };

const opened = (link: Link) => (shown: Shown | undefined) =>
	shown?.path === link.path &&
	shown.page === link.label &&
	shown.current.some((text) => text.startsWith(link.label));

const describe = (shown: Shown | undefined) =>
	`address ${shown?.path}, page ${shown?.page ?? "none"}, current ${JSON.stringify(shown?.current)}`;

/** Waits until `read` answers something `ok` takes (`ms` at most); the last answer either way. */
async function until<T>(
	read: () => Promise<T>,
	ok: (value: T) => boolean,
	ms: number,
) {
	const end = Date.now() + ms;
	let last = await read().catch(() => undefined as T);
	while (!ok(last) && Date.now() < end) {
		await delay(250);
		last = await read().catch(() => undefined as T);
	}
	return last;
}

/** A person's click on a sidebar link in the app: a real pointer at its centre (whatever lies over it takes the click). */
async function clickInApp(app: Desktop, link: Link) {
	await app.openSidebar();
	const at = await until(
		() =>
			app.c.eval<{ x: number; y: number } | null>(
				`(() => {
					const link = [...document.querySelectorAll('nav.sidebar-nav .sidebar-nav-item')].find((b) => b.textContent.trim().startsWith(${JSON.stringify(link.label)}));
					if (!link) return null;
					const r = link.getBoundingClientRect();
					return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
				})()`,
				false,
			),
		(value) => Boolean(value),
		20_000,
	);
	if (!at) throw new Error(`the sidebar shows no ${link.label} link`);
	for (const type of ["mousePressed", "mouseReleased"] as const)
		await app.c.send("Input.dispatchMouseEvent", {
			type,
			x: at.x,
			y: at.y,
			button: "left",
			clickCount: 1,
		});
}

/** Clicks each link in the app and checks its page opens, then stays open (and again after a reload). */
async function eachLinkInApp(app: Desktop, from: string) {
	for (const link of LINKS) {
		await clickInApp(app, link);
		const shown = await until(
			() => app.c.eval<Shown>(SHOWN, false),
			opened(link),
			20_000,
		);
		expect(describe(shown), `${link.label} from ${from}`).toBe(
			describe({ path: link.path, page: link.label, current: [link.label] }),
		);
		// Nothing opens over it a moment later (a chat waiting to open, say).
		await delay(3000);
		const still = await app.c.eval<Shown>(SHOWN, false);
		expect(describe(still), `${link.label} from ${from}, 3 s on`).toBe(
			describe(shown),
		);
	}
	// A reload on the last page's address shows that page again.
	await app.reload();
	const last = LINKS[LINKS.length - 1] as Link;
	const reloaded = await until(
		() => app.c.eval<Shown>(SHOWN, false),
		opened(last),
		30_000,
	);
	expect(describe(reloaded), `${last.label} after a reload`).toBe(
		describe({ path: last.path, page: last.label, current: [last.label] }),
	);
}

async function eachLinkOnWeb(
	web: WebPage,
	from: string,
	options: { reloadEach: boolean },
) {
	for (const link of LINKS) {
		await web.openSidebar();
		await web.page
			.locator("nav.sidebar-nav .sidebar-nav-item", { hasText: link.label })
			.first()
			.click({ timeout: 20_000 });
		const shown = await web.until(
			() => web.page.evaluate(SHOWN) as Promise<Shown>,
			opened(link),
			20_000,
		);
		expect(describe(shown.last), `${link.label} from ${from}`).toBe(
			describe({ path: link.path, page: link.label, current: [link.label] }),
		);
		await delay(3000);
		const still = (await web.page.evaluate(SHOWN)) as Shown;
		expect(describe(still), `${link.label} from ${from}, 3 s on`).toBe(
			describe(shown.last),
		);
		if (!options.reloadEach) continue;
		await web.reload();
		const reloaded = await web.until(
			() => web.page.evaluate(SHOWN) as Promise<Shown>,
			opened(link),
			30_000,
		);
		expect(describe(reloaded.last), `${link.label} after a reload`).toBe(
			describe({ path: link.path, page: link.label, current: [link.label] }),
		);
	}
}

test("in the app, Issues, Pull requests and Memory each open from a cloud chat and from a chat on this computer, keep their address, and a reload keeps the page", () =>
	journey(
		context,
		"sidebar-nav-links-app",
		async (app) => {
			const cloud = await app.threadByTitle("Long thread");
			await app.openThread(cloud);
			await eachLinkInApp(app, "a cloud chat");

			await app.addProjectFromFolder();
			const chat = await app.startChat("Explain the build", {
				folder: "shop-app",
			});
			await app.waitForReply(chat.chatId, "Explain the build");
			await app.openThread(chat.chatId);
			await eachLinkInApp(app, "a chat on this computer");

			// A reload on the computer chat's own address, then a click at once.
			await app.openThread(chat.chatId);
			await app.reload();
			await eachLinkInApp(app, "a chat on this computer, after a reload");
		},
		{ repos: ["shop-app"] },
	));

test("on the web, Issues, Pull requests and Memory each open from a cloud chat and from a chat on the computer (also right after a reload on its address, before the computer's list is in), and a reload keeps the page", () =>
	journey(
		context,
		"sidebar-nav-links-web",
		async (app) => {
			await app.addProjectFromFolder();
			const chat = await app.startChat("Explain the build", {
				folder: "shop-app",
			});
			await app.waitForReply(chat.chatId, "Explain the build");
			let web: WebPage | null = null;
			try {
				web = await WebPage.open(context);
				await web.openThreadByTitle("Long thread");
				await eachLinkOnWeb(web, "a cloud chat", { reloadEach: true });

				await web.openComputerChat(chat.chatId, "Explain the build");
				await eachLinkOnWeb(web, "a chat on the computer", {
					reloadEach: false,
				});

				// Reload on the computer chat's address; the computer's list comes
				// in late (and the browser kept none), so the person's click lands
				// while that chat still waits to open.
				await web.openComputerChat(chat.chatId, "Explain the build");
				let slowList = true;
				await web.page.route("**/api/local-live/computer", async (route) => {
					const body = route.request().postData() ?? "";
					if (slowList && body.includes('"op":"list"')) await delay(8000);
					await route.continue().catch(() => undefined);
				});
				await web.page.evaluate(() => {
					for (const key of Object.keys(localStorage))
						if (key.startsWith("ytimesy:computer-list:"))
							localStorage.removeItem(key);
				});
				await web.reload();
				await eachLinkOnWeb(
					web,
					"a chat on the computer, right after a reload",
					{
						reloadEach: false,
					},
				);
				// The list came in meanwhile: the page is still the last one clicked.
				await delay(9000);
				slowList = false;
				const last = LINKS[LINKS.length - 1] as Link;
				const after = (await web.page.evaluate(SHOWN)) as Shown;
				expect(describe(after), "once the computer's list came in").toBe(
					describe({
						path: last.path,
						page: last.label,
						current: [last.label],
					}),
				);
				expect(await web.problems(), "nothing went wrong on the page").toEqual({
					toasts: [],
					pageErrors: [],
					models: [],
					places: [],
				});
			} catch (error) {
				await web?.keepEvidence("sidebar-nav-links-web");
				throw error;
			} finally {
				await web?.close();
			}
		},
		{ repos: ["shop-app"] },
	));
