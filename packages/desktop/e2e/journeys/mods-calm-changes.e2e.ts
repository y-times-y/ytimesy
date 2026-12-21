import { mkdirSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { journey } from "../harness";
import {
	askCustomize,
	CALM_RECORDER,
	calmReport,
	openModsSettings,
	shot,
	useKeyModelHere,
	waitUntil,
} from "../mods";

const context = inject("e2e");

// While the agent changes the app, nothing the person did not touch may move:
// the right panel, the sidebar and Settings keep their state, the window does
// not change width (the narrow look is an emulated page, not the visible one),
// the focus stays where it is, the chat does not jump, nothing shifts, and a
// mod's frame is not reloaded without a change to it.

const MANIFEST = JSON.stringify({
	id: "pr-checklist",
	name: "PR checklist",
	version: "1.0.0",
	api: 1,
	description: "Checks before a pull request.",
	capabilities: ["storage"],
	slots: [
		{ type: "panel.tab", id: "list", title: "Checklist", entry: "panel.html" },
	],
});
const PAGE = `<ul><li><label><input type="checkbox"> Tests pass</label></li></ul>`;
const THEME = `:root { --app-accent: #6cc4b8; --app-radius: 8px; --app-gap: 8px; }\n`;

type Step = { tool: { name: string; input: unknown } } | { text: string };
const write = (path: string, content: string): Step => ({
	tool: { name: "write", input: { path, content } },
});
const look = (screens: string[]): Step => ({
	tool: { name: "look", input: { screens } },
});

const ASK = "Make a calm theme and a PR checklist tab";

for (const [name, screens] of [
	["chat", ["chat"]],
	["every screen", ["chat", "sidebar", "right-panel", "settings", "narrow"]],
] as const) {
	test(`a Customize turn that writes three files and looks (${name}) changes nothing the person did not ask to change`, () =>
		journey(
			context,
			`mods-calm-changes-${name.replace(" ", "-")}`,
			async (app) => {
				const steps: Step[] = [
					write("styles/calm.css", THEME),
					write("pr-checklist/mod.json", MANIFEST),
					write("pr-checklist/panel.html", PAGE),
					look([...screens]),
					{ text: "Done." },
				];
				let requests = 0;
				app.model.script = (request) => {
					if (!request.tools.includes("look")) return undefined;
					if (!request.allUserText.includes(ASK)) return undefined;
					requests++;
					return steps.shift() ?? { text: "Done." };
				};
				await useKeyModelHere(app);
				await openModsSettings(app);
				await app.c.eval(CALM_RECORDER, false);
				await askCustomize(app, ASK);
				await waitUntil(
					() =>
						app.c.eval<boolean>(
							"location.pathname.includes('/thread/')",
							false,
						),
					"the Customize chat to open",
				);
				await waitUntil(async () => requests > 0, "the agent to start", 60_000);
				const chatId =
					(await app.chats()).find((chat) => chat.title?.includes(ASK))?.id ??
					(await app.path()).split("/thread/")[1] ??
					"";
				await app.waitForState(chatId, "idle", 150_000);
				await delay(1200);
				const report = await calmReport(app);
				const dir = process.env.E2E_SHOTS;
				if (dir) {
					mkdirSync(dir, { recursive: true });
					writeFileSync(
						`${dir}/timeline-${name.replace(" ", "-")}-${Date.now()}.json`,
						JSON.stringify(report, null, 1),
					);
				}
				await shot(app, `calm-end-${name.replace(" ", "-")}`);
				const { samples: _s, shifts: _h, ...numbers } = report;
				console.error(`[calm] ${name}: ${JSON.stringify(numbers)}`);
				// The window is squeezed to the narrow width (an emulated viewport) at most once, as the turn ends: never after each file written.
				// (Asking to see the narrow screen is a second one.)
				const squeezes = name === "chat" ? 2 : 4;
				expect(
					report.widthChanges,
					"the window's width changed",
				).toBeLessThanOrEqual(squeezes);
				expect(
					report.sidebarChanges,
					"the sidebar opened or closed",
				).toBeLessThanOrEqual(squeezes);
				expect(report.shiftSum, "layout shift").toBeLessThan(0.5);
				expect(report.scrollJumps, "the chat jumped").toBe(0);
				if (name === "chat")
					expect(report.panelChanges, "the right panel opened or closed").toBe(
						0,
					);
				// A screen the agent asked to see opens once and goes back; a panel is never left open.
				else
					expect(
						report.panelChanges,
						"the right panel opened or closed",
					).toBeLessThanOrEqual(2);
			},
		));
}
