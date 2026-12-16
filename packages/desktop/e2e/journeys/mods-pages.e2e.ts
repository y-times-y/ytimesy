import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { EXAMPLE_MODS } from "../../../../src/features/mods/examples";
import { type Desktop, journey } from "../harness";
import {
	clickInFrameOn,
	clickInMods,
	closeSettings,
	openModsSettings,
	shot,
	WebTab,
	waitUntil,
	watchProblems,
} from "../mods";

const context = inject("e2e");

const ENTRY = '[data-mod-page-entry="notebook:notebook"]';
const FRAME = 'iframe[data-mod-slot="notebook:notebook"]';

const notebook = () => {
	const example = EXAMPLE_MODS.find((candidate) => candidate.id === "notebook");
	if (!example) throw new Error("No notebook example");
	return example.files;
};

/** A page whose code throws as it loads. */
const BROKEN_PAGE = {
	"mod.json": JSON.stringify({
		id: "broken-page",
		name: "Broken page",
		version: "1.0.0",
		api: 2,
		slots: [
			{
				type: "page",
				id: "page",
				title: "Broken",
				entry: "page.html",
				icon: "bolt",
			},
		],
	}),
	"page.html": `<script>throw new Error("broken on purpose")</script>`,
};

const shows = (app: Desktop, expression: string) =>
	app.c.eval<boolean>(`Boolean(${expression})`, false);

const badge = (app: Desktop) =>
	app.c.eval<string>(
		`document.querySelector('${ENTRY} .sidebar-nav-badge')?.textContent ?? ''`,
		false,
	);

test("a mod's page has a sidebar entry with a count, opens full width in place of the chat, keeps its notes across a reload, shows on the web, and a broken page leaves the app as it was", () =>
	journey(
		context,
		"mods-pages",
		async (app) => {
			const problems = await watchProblems(app);
			const chat = await app.startChatInAddedFolder("Plan the next release");
			await app.waitForReply(chat.chatId, "Plan the next release");
			await app.c.eval(
				`window.ytimesyDesktop.mods.add('notebook', ${JSON.stringify(notebook())})`,
			);
			await app.openSidebar();
			await waitUntil(
				() => shows(app, `document.querySelector('${ENTRY}')`),
				"the page's sidebar entry",
			);

			// Opens full width, in place of the chat.
			await app.c.eval(`document.querySelector('${ENTRY}').click()`, false);
			await waitUntil(
				() =>
					shows(
						app,
						`document.querySelector('.workspace-main[data-mod-page=true] ${FRAME}[data-mod-loaded=true]')`,
					),
				"the page in the main area",
			);
			expect(
				await app.c.eval<boolean>(
					`(() => { const f = document.querySelector('${FRAME}').getBoundingClientRect(); const m = document.querySelector('.workspace-main').getBoundingClientRect(); return f.width >= m.width - 2 && f.height >= m.height - 2; })()`,
					false,
				),
				"the page fills the main area",
			).toBe(true);
			expect(
				await shows(
					app,
					`[...document.querySelectorAll('[data-role=assistant]')].some(e => e.offsetParent)`,
				),
				"the chat is hidden behind it",
			).toBe(false);
			expect(
				await app.c.eval<string | null>(
					`document.querySelector('${ENTRY}').getAttribute('aria-current')`,
					false,
				),
			).toBe("page");

			// A note with two open to-dos: the entry counts them.
			// "New note" (top of the page's list), then typed as a person types.
			// The page's list is 260px wide, 190px in a frame under 620px (its own CSS).
			const frameWidth = await app.c.eval<number>(
				`document.querySelector('${FRAME}').getBoundingClientRect().width`,
				false,
			);
			await clickInFrameOn(app, FRAME, "#new", {
				x: frameWidth <= 620 ? 140 : 205,
				y: 30,
			});
			await delay(400);
			// A new note focuses its title; Tab goes on to the note itself.
			await app.c.send("Input.insertText", { text: "Release 2.4" });
			for (const type of ["keyDown", "keyUp"])
				await app.c.send("Input.dispatchKeyEvent", {
					type,
					key: "Tab",
					code: "Tab",
					windowsVirtualKeyCode: 9,
				});
			await delay(200);
			await app.c.send("Input.insertText", {
				text: "Ship on Thursday.\n\n[ ] Tag the version\n[ ] Write the notes\n[x] Freeze main",
			});
			await waitUntil(async () => (await badge(app)) === "2", "the count of 2");
			await delay(600);
			await shot(app, "pages-01-notebook");

			// Back to the chat from the sidebar: the page closes.
			await app.c.eval(
				`document.querySelector('li.sidebar-chat-row[data-chat-id="${chat.chatId}"] button.sidebar-chat')?.click()`,
				false,
			);
			await waitUntil(
				async () =>
					!(await shows(
						app,
						`document.querySelector('.workspace-main[data-mod-page=true]')`,
					)) &&
					(await shows(
						app,
						`[...document.querySelectorAll('[data-role=assistant]')].some(e => e.offsetParent)`,
					)),
				"the chat back in place of the page",
			);

			// A reload keeps the note and the count (the page counts again as it loads).
			await app.reload();
			await app.openSidebar();
			await waitUntil(
				async () => (await badge(app)) === "2",
				"the count after a reload",
			);
			await app.c.eval(`document.querySelector('${ENTRY}').click()`, false);
			await waitUntil(
				() =>
					shows(
						app,
						`document.querySelector('${FRAME}[data-mod-loaded=true]')`,
					),
				"the page after a reload",
			);
			const kept = await app.c.eval<string>(
				`localStorage.getItem('ytimesy.mod-storage.notebook') ?? ''`,
				false,
			);
			expect(kept, "the note kept in the mod's storage").toContain(
				"Release 2.4",
			);

			// A page that breaks as it loads: its entry goes, the app stays as it was.
			await app.c.eval(
				`window.ytimesyDesktop.mods.add('broken-page', ${JSON.stringify(BROKEN_PAGE)})`,
			);
			await waitUntil(
				async () =>
					!(await shows(
						app,
						`document.querySelector('[data-mod-page-entry="broken-page:page"]')`,
					)),
				"the broken page's entry gone",
				30_000,
			);
			expect(
				await shows(
					app,
					`document.querySelector('${FRAME}[data-mod-loaded=true]')`,
				),
				"the other mod's page keeps working",
			).toBe(true);

			// The web: the same entry and page (a mod's storage stays in each browser).
			await delay(1500);
			const web = await WebTab.open(context);
			try {
				await web.page.waitForSelector(ENTRY, { timeout: 30_000 });
				await web.page.click(ENTRY);
				await web.page.waitForSelector(`${FRAME}[data-mod-loaded="true"]`, {
					timeout: 30_000,
				});
				await delay(800);
				if (process.env.E2E_SHOTS)
					await web.screenshot(`${process.env.E2E_SHOTS}/pages-02-on-web.png`);
				expect(await web.problems()).toEqual({ toasts: [], pageErrors: [] });
			} finally {
				await web.close();
			}

			// Safe mode takes the entry and the page away; the chat is back.
			await openModsSettings(app);
			await clickInMods(app, "safe-mode");
			await closeSettings(app);
			await waitUntil(
				async () =>
					!(await shows(app, `document.querySelector('${ENTRY}')`)) &&
					!(await shows(
						app,
						`document.querySelector('.workspace-main[data-mod-page=true]')`,
					)),
				"safe mode to take the page away",
			);
			await openModsSettings(app);
			await clickInMods(app, "safe-mode");
			await closeSettings(app);
			expect(await problems()).toEqual({ toasts: [], pageErrors: [] });
		},
		{ repos: ["shop-app"] },
	));
