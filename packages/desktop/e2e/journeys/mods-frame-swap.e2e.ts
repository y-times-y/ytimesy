import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { journey } from "../harness";
import { CALM_RECORDER, calmReport, modLoaded, waitUntil } from "../mods";

const context = inject("e2e");

// A mod's panel the person has open keeps showing while the agent (or they)
// change its page: the frame is not removed, not blanked (no "not loaded"
// moment) and does not shift the layout. The new page replaces the old one
// only once it is ready.

const TAB = "cost-panel:cost";
const MANIFEST = JSON.stringify({
	id: "cost-panel",
	name: "Cost panel",
	version: "1.0.0",
	api: 1,
	description: "What this chat cost.",
	slots: [
		{ type: "panel.tab", id: "cost", title: "Cost", entry: "panel.html" },
	],
});
const page = (text: string) =>
	`<body style="margin:0;font:14px system-ui"><p>${text}</p></body>`;

test("an open mod panel is not blanked, removed or reloaded in view when its page changes", () =>
	journey(
		context,
		"mods-frame-swap",
		async (app) => {
			await app.addProjectFromFolder();
			const chat = await app.startChat("Hello", { folder: "shop-app" });
			await app.waitForState(chat.chatId, "idle");
			const folder = join(app.profile, "mods", "cost-panel");
			mkdirSync(folder, { recursive: true });
			writeFileSync(join(folder, "mod.json"), MANIFEST);
			writeFileSync(join(folder, "panel.html"), page("Cost: $0.12"));
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						`Boolean(document.querySelector('[data-mod-tab=${JSON.stringify(TAB)}]'))`,
						false,
					),
				"the panel tab",
				60_000,
			);
			await app.c.eval(
				`(() => { const b = document.querySelector('[data-mod-tab=${JSON.stringify(TAB)}] button'); if (document.querySelector('#workspace-inspector')?.getAttribute('aria-hidden') === 'true') document.querySelector('.workspace-inspector-toggle')?.click(); b?.click(); })()`,
				false,
			);
			await waitUntil(() => modLoaded(app, TAB), "the panel to load", 20_000);
			await delay(800);
			await app.c.eval(CALM_RECORDER, false);
			await delay(500);
			const since = await app.c.eval<number>(
				"performance.now() - window.__calm.start",
				false,
			);
			for (const text of ["Cost: $0.31", "Cost: $0.58"]) {
				writeFileSync(join(folder, "panel.html"), page(text));
				await delay(1500);
			}
			const report = await calmReport(app, since);
			const { samples, shifts: _s, ...numbers } = report;
			console.error(
				`[frame-swap] ${JSON.stringify({ ...numbers, loadedSeries: samples.map((s) => `${s.t}:${s.loaded}/${s.frames}`) })}`,
			);
			const text = await app.c.eval<string>(
				"document.querySelector('iframe[data-mod-slot]')?.getAttribute('srcdoc') ?? ''",
				false,
			);
			expect(text).toContain("$0.58");
			expect(
				samples.every((s) => s.loaded === s.frames),
				"the open panel's frame was not loaded at some moment",
			).toBe(true);
			expect(report.shiftSum, "layout shift").toBeLessThan(0.02);
		},
		{ repos: ["shop-app"] },
	));

const SKY_MANIFEST = JSON.stringify({
	id: "deep-sea",
	name: "Deep sea",
	version: "1.0.0",
	api: 1,
	description: "A scene behind the app.",
	slots: [{ type: "background", id: "sea", title: "Sea", entry: "sea.html" }],
});
const sea = (color: string) =>
	`<body style="margin:0;background:${color}"></body>`;

test("a background scene is not blanked or reloaded in view when the agent rewrites it", () =>
	journey(context, "mods-frame-swap-background", async (app) => {
		const folder = join(app.profile, "mods", "deep-sea");
		mkdirSync(folder, { recursive: true });
		writeFileSync(join(folder, "mod.json"), SKY_MANIFEST);
		writeFileSync(join(folder, "sea.html"), sea("#06203a"));
		await waitUntil(
			() =>
				app.c.eval<boolean>(
					"Boolean(document.querySelector('.mod-background iframe[data-mod-loaded=true]'))",
					false,
				),
			"the background to load",
			60_000,
		);
		await delay(800);
		await app.c.eval(
			`(() => { const log = (window.__bg = []); setInterval(() => { const f = [...document.querySelectorAll('.mod-background iframe:not([data-mod-pending])')]; log.push([f.length, f.filter((x) => x.getAttribute('data-mod-loaded') === 'true').length]); }, 20); })()`,
			false,
		);
		await delay(300);
		for (const color of ["#0a4a6e", "#0e6b8f", "#021018"]) {
			writeFileSync(join(folder, "sea.html"), sea(color));
			await delay(1500);
		}
		const log = await app.c.eval<[number, number][]>("window.__bg", false);
		const blank = log.filter(
			([frames, loaded]) => frames < 1 || loaded < frames,
		);
		console.error(
			`[frame-swap-bg] samples=${log.length} blank=${blank.length}`,
		);
		expect(
			blank,
			"the background was blank or not loaded at some moment",
		).toEqual([]);
	}));
