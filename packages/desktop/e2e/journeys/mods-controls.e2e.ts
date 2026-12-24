import { expect, inject, test } from "vitest";
import { UI_CONTROLS } from "../../../../src/domain/ui-regions";
import { type Desktop, journey } from "../harness";
import { shot, WebTab, waitUntil, watchProblems } from "../mods";

/**
 * Single controls have stable names (data-control), and a style can move
 * them: the common ask "put the model picker next to Send" is one rule.
 */
const context = inject("e2e");

const MOVE_PICKER = `[data-control="model-picker"] { order: 2; }`;

/** The left edges of the new-chat toolbar's picker, Stop/Send, and the right edge of the picker. */
const layout = (app: Desktop) =>
	app.c.eval<{
		picker: { left: number; right: number } | null;
		send: { left: number } | null;
		attach: { left: number } | null;
	}>(
		`(() => {
			const box = (s) => { const e = document.querySelector('.session-launcher[data-layout="empty"] ' + s); if (!e) return null; const r = e.getBoundingClientRect(); return { left: r.left, right: r.right }; };
			return { picker: box('[data-control="model-picker"]'), send: box('[data-control="send"]'), attach: box('[data-control="attach"]') };
		})()`,
		false,
	);

test("every control has its stable name, and one style moves the model picker next to Send", () =>
	journey(
		context,
		"mods-controls",
		async (app) => {
			const problems = await watchProblems(app);
			const chat = await app.startChatInAddedFolder("Name the controls");
			await app.waitForReply(chat.chatId, "Name the controls");
			const present = await app.c.eval<string[]>(
				`[...new Set([...document.querySelectorAll('[data-control]')].map(e => e.getAttribute('data-control')))]`,
				false,
			);
			// The ones an open chat shows (Stop or Send by whether a turn runs; the expand button only with the panel open; Settled only with older threads, checked right after). Send is checked in the new chat below.
			for (const control of Object.keys(UI_CONTROLS).filter(
				(name) =>
					![
						"stop",
						"send",
						"right-panel-expand",
						"right-panel-overview",
						"right-panel-new-tab",
						"place-toggle",
						"thread-badge",
						"settled-toggle",
					].includes(name),
			))
				expect(present, control).toContain(control);
			// Whether there are older threads depends on the journeys before this one.
			expect(
				await app.c.eval<number>(
					`document.querySelectorAll('.sidebar-settled-toggle:not([data-control="settled-toggle"])').length`,
					false,
				),
				"a Settled button without its name",
			).toBe(0);

			// A new chat: the picker sits at the left, Send at the right.
			await app.openSidebar();
			await app.c.eval(
				`document.querySelector('.sidebar-section-add')?.click()`,
				false,
			);
			await waitUntil(
				async () =>
					Boolean((await layout(app)).picker && (await layout(app)).send),
				"the new chat's toolbar",
			);
			const before = await layout(app);
			expect(
				before.picker &&
					before.send &&
					before.picker.right < before.send.left - 100,
			).toBe(true);
			await shot(app, "controls-01-before");

			// One rule in a theme, live, through the same path any mod takes.
			await app.c.eval(
				`window.ytimesyDesktop.mods.add("move-picker", ${JSON.stringify({
					"mod.json": JSON.stringify({
						id: "move-picker",
						name: "Picker by Send",
						version: "1.0.0",
						api: 1,
						slots: [
							{
								type: "theme",
								id: "css",
								title: "Picker by Send",
								entry: "move.css",
							},
						],
					}),
					"move.css": MOVE_PICKER,
				})})`,
			);
			await waitUntil(async () => {
				const after = await layout(app);
				return Boolean(
					after.picker &&
						after.send &&
						after.send.left - after.picker.right < 16 &&
						after.send.left > after.picker.right,
				);
			}, "the picker right before Send");
			await shot(app, "controls-02-picker-next-to-send");
			expect((await layout(app)).attach?.left).toBeLessThan(
				(await layout(app)).picker?.left ?? 0,
			);

			// The web has the same names.
			const web = await WebTab.open(context);
			try {
				await web.page.waitForSelector('[data-control="model-picker"]', {
					timeout: 30_000,
				});
				expect(await web.problems()).toEqual({ toasts: [], pageErrors: [] });
			} finally {
				await web.close();
			}
			expect(await problems()).toEqual({ toasts: [], pageErrors: [] });
		},
		{ repos: ["shop-app"] },
	));
