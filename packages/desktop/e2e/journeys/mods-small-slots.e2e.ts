import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { EXAMPLE_MODS } from "../../../../src/features/mods/examples";
import { type Desktop, journey } from "../harness";
import {
	clickInMods,
	closeSettings,
	openModsSettings,
	shot,
	toastsSoFar,
	WebTab,
	waitUntil,
	watchProblems,
} from "../mods";

const context = inject("e2e");

const filesOf = (id: string) => {
	const example = EXAMPLE_MODS.find((candidate) => candidate.id === id);
	if (!example) throw new Error(`No example ${id}`);
	return example.files;
};

/** Badges every thread, so the row surface shows whatever the threads' age. */
const ROW_MARKS = {
	"mod.json": JSON.stringify({
		id: "row-marks",
		name: "Row marks",
		version: "1.0.0",
		api: 2,
		capabilities: ["threads.read"],
		main: "main.js",
		slots: [{ type: "thread.badge", id: "mark", title: "Mark" }],
	}),
	"main.js": `ytimesy.threads.list().then((threads) => Promise.all(threads.map((t) => ytimesy.threads.badge("mark", t.id, "Review", "accent"))));`,
};

/** Every small slot, from a logic file that throws as it loads. */
const BROKEN_SLOTS = {
	"mod.json": JSON.stringify({
		id: "broken-slots",
		name: "Broken slots",
		version: "1.0.0",
		api: 2,
		main: "main.js",
		slots: [
			{ type: "composer.menu", id: "menu", title: "Broken entry" },
			{ type: "thread.action", id: "row", title: "Broken row entry" },
			{ type: "command.palette", id: "cmd", title: "Broken command" },
		],
	}),
	"main.js": `throw new Error("broken on purpose")`,
};

const COMPOSER = `document.querySelector('textarea')`;
const composerText = (app: Desktop) =>
	app.c.eval<string>(`${COMPOSER}?.value ?? ''`, false);
const exists = (app: Desktop, selector: string) =>
	app.c.eval<boolean>(
		`Boolean(document.querySelector(${JSON.stringify(selector)}))`,
		false,
	);
const click = (app: Desktop, selector: string) =>
	app.c.eval(
		`document.querySelector(${JSON.stringify(selector)}).click()`,
		false,
	);

async function pressKey(
	app: Desktop,
	key: string,
	modifiers: number,
	code = `Key${key.toUpperCase()}`,
) {
	for (const type of ["rawKeyDown", "keyUp"])
		await app.c.send("Input.dispatchKeyEvent", {
			type,
			key,
			code,
			windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0),
			modifiers,
		});
}
const MOD = process.platform === "darwin" ? 4 : 2;
const SHIFT = 8;

async function composerGets(app: Desktop, start: string, what: string) {
	await waitUntil(
		async () => (await composerText(app)).includes(start),
		what,
		15_000,
	);
	await app.clearComposer();
}

test("palette rows and shortcuts, thread badges and menus, selection actions, an overlay and the message box menu each do their job, crash safely, and go with safe mode", () =>
	journey(
		context,
		"mods-small-slots",
		async (app) => {
			const problems = await watchProblems(app);
			const chat = await app.startChatInAddedFolder(
				"Summarize the auth flow in two lines",
			);
			await app.waitForReply(
				chat.chatId,
				"Summarize the auth flow in two lines",
			);
			for (const id of [
				"review-shortcuts",
				"thread-reference",
				"quote-selection",
				"focus-timer",
				"prompt-templates",
			])
				await app.c.eval(
					`window.ytimesyDesktop.mods.add(${JSON.stringify(id)}, ${JSON.stringify(filesOf(id))})`,
				);
			await app.c.eval(
				`window.ytimesyDesktop.mods.add('row-marks', ${JSON.stringify(ROW_MARKS)})`,
			);
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						`document.querySelectorAll('iframe[data-mod-frame][data-mod-loaded=true]').length >= 6`,
						false,
					),
				"the mods' logic to load",
			);

			// Command palette: the mods' rows, with their keys.
			await pressKey(app, "k", MOD);
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						`[...document.querySelectorAll('.command-palette-heading')].some(h => h.textContent === 'Mods')`,
						false,
					),
				"the palette's Mods group",
			);
			const row = await app.c.eval<string>(
				`[...document.querySelectorAll('.command-palette-item')].find(b => b.textContent.includes('Ask for a code review'))?.textContent ?? ''`,
				false,
			);
			expect(row).toContain("Review shortcuts");
			await app.c.send("Input.insertText", { text: "ask" });
			await delay(400);
			await shot(app, "slots-01-palette");
			await app.c.eval(
				`[...document.querySelectorAll('.command-palette-item')].find(b => b.textContent.includes('Ask for a code review')).click()`,
				false,
			);
			await composerGets(
				app,
				"Review the change you just made",
				"the palette row's text",
			);
			// Its shortcut, from the page.
			await app.c.eval(`document.activeElement?.blur()`, false);
			await pressKey(app, "l", MOD | SHIFT);
			await composerGets(
				app,
				"Before you write any code",
				"the shortcut's text",
			);

			// Thread rows: a badge, and the row's menu.
			await app.openSidebar();
			const rowSelector = `li.sidebar-chat-row[data-chat-id="${chat.chatId}"]`;
			await waitUntil(
				() => exists(app, `${rowSelector} .mod-thread-badge[data-tone=accent]`),
				"the thread's badge",
			);
			await click(app, `${rowSelector} [data-mod-thread-menu]`);
			await waitUntil(
				() =>
					exists(app, '.mod-menu [data-mod-slot="thread-reference:reference"]'),
				"the thread's menu",
			);
			await delay(400);
			await shot(app, "slots-02-thread-row");
			await click(
				app,
				'.mod-menu [data-mod-slot="thread-reference:reference"]',
			);
			await composerGets(
				app,
				"Read the thread",
				"the thread menu entry's text",
			);

			// Selected text in a reply: Quote.
			await app.c.eval(
				`(() => { const m = [...document.querySelectorAll('[data-role=assistant]')].at(-1); const r = document.createRange(); r.selectNodeContents(m.querySelector('p') ?? m); const s = getSelection(); s.removeAllRanges(); s.addRange(r); document.dispatchEvent(new Event('selectionchange')); })()`,
				false,
			);
			await waitUntil(
				() =>
					exists(
						app,
						'.mod-selection-actions [data-mod-slot="quote-selection:quote"]',
					),
				"the selection's actions",
			);
			await delay(400);
			await shot(app, "slots-03-selection");
			await click(
				app,
				'.mod-selection-actions [data-mod-slot="quote-selection:quote"]',
			);
			await composerGets(app, "> Echo:", "the quoted text");

			// The overlay: shown, closed, and back from the palette.
			const overlay = '[data-mod-overlay="focus-timer:timer"]';
			await waitUntil(
				() => exists(app, `${overlay} iframe[data-mod-loaded=true]`),
				"the focus timer",
			);
			await shot(app, "slots-04-overlay");
			await click(app, `${overlay} .mod-overlay-close`);
			await waitUntil(
				async () => !(await exists(app, overlay)),
				"the timer closed",
			);
			await pressKey(app, "k", MOD);
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						`[...document.querySelectorAll('.command-palette-item')].some(b => b.textContent.includes('Show focus timer'))`,
						false,
					),
				"the palette's timer row",
			);
			await app.c.eval(
				`[...document.querySelectorAll('.command-palette-item')].find(b => b.textContent.includes('Show focus timer')).click()`,
				false,
			);
			await waitUntil(() => exists(app, overlay), "the timer back");

			// The message box's menu.
			await click(app, "[data-mod-composer-menu]");
			await waitUntil(
				() => exists(app, '.mod-menu [data-mod-slot="prompt-templates:bug"]'),
				"the message box's menu",
			);
			await delay(400);
			await shot(app, "slots-05-composer-menu");
			await click(app, '.mod-menu [data-mod-slot="prompt-templates:bug"]');
			await composerGets(app, "Bug: ", "the template");

			// A mod whose logic breaks: its entries go, everything else stays.
			await app.c.eval(
				`window.ytimesyDesktop.mods.add('broken-slots', ${JSON.stringify(BROKEN_SLOTS)})`,
			);
			await waitUntil(
				async () =>
					(await toastsSoFar(app)).some((text) =>
						text.includes("Broken slots"),
					),
				"the calm notice that it is off",
				30_000,
			);
			await waitUntil(
				async () => !(await exists(app, '[data-mod-slot^="broken-slots:"]')),
				"the broken mod's entries gone",
			);
			await click(app, "[data-mod-composer-menu]");
			await waitUntil(
				() => exists(app, '.mod-menu [data-mod-slot="prompt-templates:bug"]'),
				"the other mods' entries still there",
			);
			await app.c.eval(
				`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`,
				false,
			);
			await delay(300);

			// The web: the same rows, badges and menu.
			await delay(1500);
			const web = await WebTab.open(context);
			try {
				await web.page.waitForSelector(".mod-thread-badge[data-tone=accent]", {
					timeout: 30_000,
				});
				await web.page.waitForSelector(
					'[data-mod-overlay="focus-timer:timer"]',
					{
						timeout: 30_000,
					},
				);
				expect(await web.problems()).toEqual({ toasts: [], pageErrors: [] });
			} finally {
				await web.close();
			}

			// Safe mode: every one of them is gone.
			await openModsSettings(app);
			await clickInMods(app, "safe-mode");
			await closeSettings(app);
			await waitUntil(
				async () =>
					!(await exists(app, ".mod-thread-badge")) &&
					!(await exists(app, "[data-mod-overlay]")) &&
					!(await exists(app, "[data-mod-composer-menu]")) &&
					!(await exists(app, "[data-mod-thread-menu]")),
				"safe mode to take the slots away",
			);
			await openModsSettings(app);
			await clickInMods(app, "safe-mode");
			await closeSettings(app);
			expect(await problems()).toEqual({ toasts: [], pageErrors: [] });
		},
		{ repos: ["shop-app"] },
	));
