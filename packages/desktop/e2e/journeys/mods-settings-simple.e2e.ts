import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { journey } from "../harness";
import {
	clickInMods,
	closeSettings,
	openModsSettings,
	shot,
	waitUntil,
	watchProblems,
} from "../mods";

const context = inject("e2e");

const SKY = {
	"mod.json": JSON.stringify({
		id: "night-sky",
		name: "Night sky",
		version: "1.0.0",
		api: 1,
		description: "A sky behind the app.",
		capabilities: [],
		main: "main.js",
		slots: [{ type: "background", id: "sky", title: "Sky", entry: "sky.html" }],
	}),
	"sky.html": "<canvas></canvas>",
	"main.js": "",
};

/** The section's width, whether it overflows sideways, and its height. */
const MEASURE = `(() => {
	const s = document.querySelector('[data-mods=settings]');
	const r = s.getBoundingClientRect();
	let over = s.scrollWidth > s.clientWidth + 1;
	for (let e = s; e; e = e.parentElement) if (e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX === 'visible' && e === document.documentElement) over = true;
	return { width: Math.round(r.width), height: Math.round(r.height), over, rows: s.querySelectorAll('.settings-row').length, imgs: [...s.querySelectorAll('img')].filter((i) => !i.closest('[data-mods-look]')).length };
})()`;

test("Settings, Mods is rows only: a style, a theme, a background, a plugin and a part mod fit at 480 px and at full width, and nothing shifts", () =>
	journey(context, "mods-settings-simple", async (app) => {
		const problems = await watchProblems(app);
		const folder = (
			await app.c.eval<{ folder: string }>(
				"window.ytimesyDesktop.mods.prepareCustomize()",
			)
		).folder;
		mkdirSync(path.join(folder, "styles"), { recursive: true });
		writeFileSync(
			path.join(folder, "styles", "tidy.css"),
			":root { --app-row-height: 26px; }\n",
		);
		const { EXAMPLE_MODS } = await import(
			"../../../../src/features/mods/examples"
		);
		const { PART_EXAMPLE_MODS } = await import(
			"../../../../src/features/mods/part-examples"
		);
		const { PLUGIN_EXAMPLES } = await import(
			"../../../../src/features/mods/plugin-examples"
		);
		const pick = (
			list: readonly { id: string; files: unknown }[],
			id: string,
		) => list.find((example) => example.id === id)?.files;
		for (const [id, files] of [
			["calm-light", pick(EXAMPLE_MODS, "calm-light")],
			["focus-list", pick(PART_EXAMPLE_MODS, "focus-list")],
			["test-runner", pick(PLUGIN_EXAMPLES, "test-runner")],
			["night-sky", SKY],
		] as const)
			await app.c.eval(
				`window.ytimesyDesktop.mods.add(${JSON.stringify(id)}, ${JSON.stringify(files)})`,
			);

		await openModsSettings(app);
		await waitUntil(
			() =>
				app.c.eval<boolean>(
					`['tidy.css','calm-light','focus-list','test-runner','night-sky'].every(k => document.querySelector('[data-mods=settings]').textContent.includes(k === 'tidy.css' ? 'tidy' : k === 'calm-light' ? 'Calm' : k === 'focus-list' ? 'Focus' : k === 'test-runner' ? 'Test' : 'Night'))`,
					false,
				),
			"every customization in the list",
		);
		await shot(app, "simple-01-light-full");
		const shortLines = await app.c.eval<boolean>(
			`[...document.querySelectorAll('[data-mods=settings] .settings-row-meta')].every(e => e.textContent.length <= 90)`,
			false,
		);
		expect(shortLines).toBe(true);

		for (const width of [480, 1280]) {
			await app.c.send("Emulation.setDeviceMetricsOverride", {
				width,
				height: 900,
				deviceScaleFactor: 1,
				mobile: false,
			});
			await delay(600);
			const first = await app.c.eval<{
				height: number;
				over: boolean;
				imgs: number;
			}>(MEASURE, false);
			await delay(900);
			const later = await app.c.eval<{ height: number; over: boolean }>(
				MEASURE,
				false,
			);
			expect(first.over, `overflow at ${width}`).toBe(false);
			expect(first.imgs).toBe(0);
			expect(later.height, `shift at ${width}`).toBe(first.height);
			await shot(app, `simple-02-${width}`);
		}
		await app.c.send("Emulation.clearDeviceMetricsOverride", {});

		// The menu holds Versions, Reset and Remove; Remove takes the mod out.
		await app.c.eval(
			`document.querySelector('[data-mods-item="night-sky"] button[aria-label^="More"]').click()`,
			false,
		);
		await waitUntil(
			() =>
				app.c.eval<boolean>(
					`Boolean(document.querySelector('[data-mods-remove="night-sky"]'))`,
					false,
				),
			"the row menu",
		);
		await app.c.eval(
			`document.querySelector('[data-mods-remove="night-sky"]').click()`,
			false,
		);
		await waitUntil(
			() =>
				app.c.eval<boolean>(
					`!document.querySelector('[data-mods-item="night-sky"]')`,
					false,
				),
			"the mod gone",
		);

		// Dark: the theme off through its switch.
		await app.c.eval(
			`document.querySelector('[data-mods-switch="calm-light"]').click()`,
			false,
		);
		await delay(800);
		await shot(app, "simple-03-dark");
		await clickInMods(app, "safe-mode");
		await waitUntil(
			() =>
				app.c.eval<boolean>(
					`document.querySelector('[data-mods=safe-mode]')?.getAttribute('aria-checked') === 'true'`,
					false,
				),
			"safe mode on",
		);
		await clickInMods(app, "safe-mode");
		await closeSettings(app);
		expect(await problems()).toEqual({ toasts: [], pageErrors: [] });
	}));
