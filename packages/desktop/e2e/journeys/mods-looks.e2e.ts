import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { LOOKS } from "../../../../src/features/mods/looks";
import { type Desktop, journey } from "../harness";
import {
	clickInMods,
	closeSettings,
	openModsSettings,
	shot,
	waitUntil,
	watchProblems,
} from "../mods";

const context = inject("e2e");

const click = (app: Desktop, id: string) =>
	app.c.eval(
		`document.querySelector('[data-mods-look="${id}"]').click()`,
		false,
	);
/** The looks that are on, and the scene that is drawn. */
const state = (app: Desktop) =>
	app.c.eval<{ on: string[]; scenes: string[] }>(
		`({ on: [...document.querySelectorAll('[data-mods-look][aria-pressed=true]')].map(b => b.dataset.modsLook), scenes: [...document.querySelectorAll('.mod-background')].filter(b => b.querySelector('iframe[data-mod-loaded=true]')).map(b => b.dataset.modSlot) })`,
		false,
	);

test(
	"Settings, Mods: every look turns on with one click, one at a time, changes start in a chat, and Classic brings the app's own look back",
	() =>
		journey(
			context,
			"mods-looks",
			async (app) => {
				const problems = await watchProblems(app);
				const chat = await app.startChatInAddedFolder("Add a login form");
				await app.waitForReply(chat.chatId, "Add a login form");
				for (const look of LOOKS) {
					await openModsSettings(app);
					await click(app, look.id);
					await waitUntil(
						async () => {
							const now = await state(app);
							return (
								now.on.join() === look.id &&
								now.scenes.join() === `${look.id}:scene`
							);
						},
						`${look.name} alone, drawn`,
						30_000,
					);
					await delay(1200);
					await shot(app, `look-${look.id}-settings`);
					const faint = await app.c.eval<string | null>(
						`document.querySelector('[data-mods-item="${look.id}"] [data-mods=contrast]')?.title ?? null`,
						false,
					);
					expect(faint, `${look.name}: text that is hard to read`).toBeNull();
					await closeSettings(app);
					await delay(600);
					await shot(app, `look-${look.id}-chat`);
				}

				// "Change something in…" opens a chat with the look named, unsent.
				const last = LOOKS[LOOKS.length - 1] as (typeof LOOKS)[number];
				await openModsSettings(app);
				await clickInMods(app, "change-look");
				await waitUntil(
					() =>
						app.c.eval<boolean>(
							`[...document.querySelectorAll('textarea')].some(t => t.value.startsWith(${JSON.stringify(`Change the ${last.name} look:`)}))`,
							false,
						),
					"the change waiting in the message box",
				);

				// The app's own look comes back, and the look's files stay for next time.
				await openModsSettings(app);
				await click(app, "classic");
				await waitUntil(async () => {
					const now = await state(app);
					return now.on.join() === "classic" && now.scenes.length === 0;
				}, "the built-in look");
				expect(
					await app.c.eval<string[]>(
						"window.ytimesyDesktop.mods.read().then(s => s.mods.map(m => m.folder))",
					),
				).toEqual(expect.arrayContaining(LOOKS.map((look) => look.id)));
				expect(await problems()).toEqual({ toasts: [], pageErrors: [] });
			},
			{ repos: ["shop-app"] },
		),
	240_000,
);
