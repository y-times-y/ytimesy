import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";
import { waitUntil } from "../mods";

const context = inject("e2e");

// The owner's decision (2026-12-20): the Usage tab shows what the person spent
// in total, in the cloud and on their computer. A chat only this computer
// holds has no server record, so the app reads its tokens from its own store
// and the tab merges them in, without sending anything off the computer.

async function openUsage(app: Desktop) {
	await app.openSidebar();
	await app.c.eval(
		`document.querySelector('[data-slot=sidebar] button.sidebar-account')?.click()`,
		false,
	);
	await waitUntil(
		() =>
			app.c.eval<boolean>(
				`Boolean(document.querySelector('.settings-nav'))`,
				false,
			),
		"Settings",
	);
	await app.c.eval(
		`[...document.querySelectorAll('.settings-nav button')].find(b => /^usage$/i.test(b.textContent.trim()))?.click()`,
		false,
	);
	await waitUntil(
		() =>
			app.c.eval<boolean>(
				`Boolean(document.querySelector('.usage-report-figures'))`,
				false,
			),
		"the token report",
	);
}

/** The report's headline: tokens spent and turns, as shown. */
const headline = (app: Desktop) =>
	app.c.eval<{ tokens: string; turns: number; text: string }>(
		`(() => {
			const figures = [...document.querySelectorAll('.usage-report-figures > div')];
			const of = (label) => figures.find((f) => f.textContent.includes(label))?.querySelector('strong')?.textContent ?? '';
			return {
				tokens: of('tokens spent'),
				turns: Number(of('turns')),
				text: document.querySelector('.usage-report')?.textContent ?? '',
			};
		})()`,
		false,
	);

test("a chat kept only on this computer is counted in the Usage tab, once, with the total in one number", () =>
	journey(
		context,
		"usage-local-chats",
		async (app) => {
			await app.addProjectFromFolder();
			const first = await app.startChat("Usage local one", { model: 0 });
			await app.waitForReply(first.chatId, "Usage local one");
			await app.send("Usage local two");
			await app.waitForReply(first.chatId, "Usage local two");

			await openUsage(app);
			// The two sends, and whatever else ran on the computer (the project's Super agent may wake).
			await waitUntil(async () => (await headline(app)).turns >= 2, "turns");
			// Let the Super agent's wake-ups (their own turns, counted too) finish.
			await delay(8000);
			await app.reload();
			await openUsage(app);
			await waitUntil(async () => (await headline(app)).turns >= 2, "turns");
			const shown = await headline(app);
			expect(shown.tokens, "tokens are counted").not.toBe("0");
			expect(shown.text).toContain("This computer");
			expect(shown.text).not.toContain("By where it ran");
			expect(shown.text).toContain("on your computer");

			// The tab reopened after a reload reads the same history: nothing counts twice.
			await app.reload();
			await openUsage(app);
			await waitUntil(
				async () => (await headline(app)).turns === shown.turns,
				`the same ${shown.turns} turns after a reload`,
			);
			expect((await headline(app)).tokens).toBe(shown.tokens);
		},
		{ repos: ["stick-app"] },
	));
