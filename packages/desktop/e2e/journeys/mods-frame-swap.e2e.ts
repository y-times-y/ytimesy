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
