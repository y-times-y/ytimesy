import type { Desktop } from "./harness";
import { waitUntil } from "./mods";

export async function openUsage(app: Desktop) {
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
export const headline = (app: Desktop) =>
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
