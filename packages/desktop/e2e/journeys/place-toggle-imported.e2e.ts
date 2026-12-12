import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";

const context = inject("e2e");

/** The place toggle above the composer (chat-place-toggle.tsx). */
const TOGGLE = `document.querySelector('[data-kind=chat-place] [role=radiogroup]')`;
const ACTIVE = `document.querySelector('[data-kind=chat-place] [role=radio][aria-checked=true]')`;

/** Every toast the page shows from now on (until a reload), kept on the page. */
async function watchToasts(app: Desktop) {
	await app.c.eval(
		`(() => {
			if (window.__e2eToasts) return;
			window.__e2eToasts = [];
			const seen = new WeakSet();
			const note = () => {
				for (const toast of document.querySelectorAll('[data-sonner-toast]')) {
					if (seen.has(toast)) continue;
					seen.add(toast);
					window.__e2eToasts.push({ type: toast.getAttribute('data-type') ?? '', text: (toast.textContent ?? '').trim().slice(0, 200) });
				}
			};
			new MutationObserver(note).observe(document.body, { childList: true, subtree: true });
			note();
		})()`,
		false,
	);
}

/** No toast reported an error since the page started watching. */
async function expectNoErrorToast(app: Desktop) {
	const toasts = await app.c.eval<{ type: string; text: string }[]>(
		"window.__e2eToasts ?? []",
		false,
	);
	const errors = toasts.filter(
		(toast) =>
			toast.type === "error" ||
			/could not|couldn't|failed|went wrong|error/i.test(toast.text),
	);
	expect(errors, `toasts: ${JSON.stringify(toasts)}`).toEqual([]);
	expect(await app.errorScreen()).toBeNull();
}

/**
 * The sidebar row of the chat carries the computer mark, and the toggle above
 * the composer has "This computer" active, as soon as it shows and for a few
 * seconds after (a cached Cloud that fixes itself later is still the bug).
 */
async function expectOnThisComputer(
	app: Desktop,
	chatId: string,
	when: string,
) {
	await app.openSidebar();
	const row = `document.querySelector('li.sidebar-chat-row[data-chat-id="${chatId}"]')`;
	const rowEnd = Date.now() + 20_000;
	while (!(await app.c.eval<boolean>(`Boolean(${row})`, false))) {
		if (Date.now() > rowEnd)
			throw new Error(`${when}: the chat's sidebar row never showed`);
		await delay(200);
	}
	const mark = await app.c.eval<boolean>(
		`Boolean((${row})?.querySelector('[data-meta=computer]'))`,
		false,
	);
	expect(mark, `${when}: the row's computer mark`).toBe(true);
	const end = Date.now() + 20_000;
	while (!(await app.c.eval<boolean>(`Boolean(${TOGGLE})`, false))) {
		if (Date.now() > end)
			throw new Error(`${when}: the place toggle never showed`);
		await delay(100);
	}
	for (let sample = 0; sample < 6; sample++) {
		const active = await app.c.eval<string>(
			`(${ACTIVE})?.textContent.trim() ?? ''`,
			false,
		);
		expect(active, `${when}: the toggle's active option`).toBe("This computer");
		await delay(500);
	}
}

/** Opens a new chat's composer (away from the open chat), as the sidebar's + does. */
async function switchAway(app: Desktop, chatId: string) {
	await app.openSidebar();
	await app.c.eval(
		`document.querySelector('.sidebar-section-add')?.click()`,
		false,
	);
	const end = Date.now() + 20_000;
	while (
		(await app.path()).endsWith(chatId) ||
		(await app.c.eval<boolean>(`Boolean(${TOGGLE})`, false))
	) {
		if (Date.now() > end) throw new Error("The chat stayed open");
		await delay(100);
	}
	await delay(800);
}

test("an imported session runs on this computer: its row and its place toggle agree, from the first open", () =>
	journey(
		context,
		"place-toggle-imported",
		async (app) => {
			await watchToasts(app);
			// The session's folder is one of their projects on this computer
			// (local-only mode): the store lists the imported chat under it.
			await app.addProjectFromFolder();
			await app.importSessions(1);
			const imported = (await app.chats()).find((chat) =>
				chat.title?.includes("Wire the settings page"),
			);
			expect(imported, "the imported chat").toBeTruthy();
			const chatId = imported?.id as string;

			// Opened at once after the import.
			await app.openThread(chatId);
			await expectOnThisComputer(app, chatId, "first open");

			await switchAway(app, chatId);
			await app.openThread(chatId);
			await expectOnThisComputer(app, chatId, "after switching back");

			await app.reload();
			await watchToasts(app);
			if (!(await app.path()).endsWith(chatId)) await app.openThread(chatId);
			await expectOnThisComputer(app, chatId, "after a reload");

			await app.pickModel(0);
			await app.send("Keep going");
			await app.waitForReply(chatId, "Keep going");
			await expectOnThisComputer(app, chatId, "after the first send");
			await expectNoErrorToast(app);
		},
		{
			repos: ["settings-app"],
			sessions: [
				{
					id: "place-toggle-imported-1",
					repo: "settings-app",
					firstMessage: "Wire the settings page",
				},
			],
		},
	));

test("a chat started on this computer stays on this computer in its place toggle", () =>
	journey(
		context,
		"place-toggle-started-here",
		async (app) => {
			await watchToasts(app);
			await app.addProjectFromFolder();
			const { chatId } = await app.startChat("What is in this folder?");
			await app.waitForReply(chatId, "What is in this folder?");
			await expectOnThisComputer(app, chatId, "after the first reply");

			await switchAway(app, chatId);
			await app.openThread(chatId);
			await expectOnThisComputer(app, chatId, "after switching back");

			await app.reload();
			await watchToasts(app);
			if (!(await app.path()).endsWith(chatId)) await app.openThread(chatId);
			await expectOnThisComputer(app, chatId, "after a reload");
			await expectNoErrorToast(app);
		},
		{ repos: ["notes-app"] },
	));
